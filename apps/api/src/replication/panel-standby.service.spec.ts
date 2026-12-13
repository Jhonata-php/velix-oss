/** Self-check: npx ts-node src/replication/panel-standby.service.spec.ts */
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'velix-standby-'));
writeFileSync(join(dir, '.env'), 'POSTGRES_PASSWORD=p\nVELIX_LOCAL_SERVER_ID=ns1\nVELIX_LOCAL_NAME=NS1\n');
process.env.VELIX_HOST_DIR = dir;
process.env.VELIX_CREDENTIAL_SECRET = '0123456789abcdef0123456789abcdef';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PanelStandbyService } = require('./panel-standby.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { encryptCredential } = require('../ssh/crypto.util');

const srv = (id: string, name: string, ip: string, isLocal: boolean) => ({ id, name, publicIp: ip, hostname: ip, sshUser: 'root', sshPort: 22, authMethod: 'PRIVATE_KEY', credentialEnc: encryptCredential('k'), isLocal });
const NS1 = srv('ns1', 'NS1', '163.176.72.46', true);
const NS2 = srv('ns2', 'NS2', '157.151.9.80', false);

function setup(opts: { mirror: boolean; ready?: string; foreignUpdater?: boolean; peerVersion?: string }) {
  const cmds: string[] = [];
  const writes: string[] = [];
  const prisma: any = {
    server: { findFirst: async () => NS1, findUnique: async ({ where }: any) => (where.id === 'ns2' ? NS2 : NS1) },
    serverMirror: { findUnique: async () => (opts.mirror ? { targetServerId: 'ns2', promotedAt: null } : null) },
  };
  const ssh: any = {
    runCommand: async (o: any, c: string) => {
      cmds.push(`${o.host}: ${c}`);
      if (c.includes("grep -q 'painel reserva do cluster'")) return { ok: !opts.foreignUpdater, stdout: '', stderr: '' };
      if (c.includes('apps/api/VERSION')) return { ok: true, stdout: `${opts.peerVersion ?? '1.40.14'}\n`, stderr: '' };
      return { ok: true, stdout: c.includes('.panel-ready') ? opts.ready ?? '' : 'ok', stderr: '' };
    },
    uploadFile: async (o: any, local: string, remote: string) => {
      cmds.push(`upload ${local} -> ${o.host}:${remote}`);
      return { ok: true };
    },
    writeRemoteFile: async (o: any, path: string, content: string) => {
      writes.push(`${o.host}:${path}`);
      if (path.endsWith('.panel-ready')) opts.ready = content;
      return { ok: true };
    },
  };
  const version: any = { getVersion: () => '1.40.14' };
  return { svc: new PanelStandbyService(prisma, ssh, version), cmds, writes, opts };
}

(async () => {
  // sem cluster: nada acontece
  let t = setup({ mirror: false });
  assert.equal((await t.svc.prepare({ full: false }, () => undefined)).ok, false);
  assert.equal(t.cmds.length, 0);

  // primeira vez: completo, na ordem
  t = setup({ mirror: true });
  const r = await t.svc.prepare({ full: false }, () => undefined);
  assert.equal(r.ok, true, r.error);
  const seq = t.cmds.join('\n');
  const at = (s: string) => seq.indexOf(s);
  assert.ok(at('163.176.72.46: cd /opt/velix && tar') >= 0, 'empacota o código no host do painel');
  assert.ok(at('docker save velix-system-api:latest velix-system-web:latest') > at('tar'), 'depois as imagens');
  assert.ok(at(`upload ${join(dir, '.panel-images.tgz')} -> 157.151.9.80:/tmp/velix-panel-images.tgz`) > 0, 'envia do /host/velix pro par');
  assert.ok(at('rm -f /opt/velix/.panel-code.tgz /opt/velix/.panel-images.tgz') > at('upload'), 'limpa os pacotes no painel');
  assert.ok(at('docker load') > at('upload'), 'carrega as imagens no par');
  assert.ok(at('docker compose -p velix-system config -q') > at('docker load'), 'confere o compose');
  assert.deepEqual(t.writes, [
    '157.151.9.80:/opt/velix/.env',
    '157.151.9.80:/opt/velix/docker-compose.override.yml',
    '157.151.9.80:/usr/local/sbin/velix-self-update',
    '157.151.9.80:/etc/systemd/system/velix-updater.path',
    '157.151.9.80:/etc/systemd/system/velix-updater.service',
    '157.151.9.80:/opt/velix/.panel-ready',
  ]);
  assert.ok(at('systemctl enable --now velix-updater.path') > 0, 'liga o atualizador do reserva');
  assert.ok(!/up -d|compose.*start/.test(seq), 'não liga nada no par');

  // de novo, mesma versão e mesma configuração: não faz nada
  const t2 = setup({ mirror: true, ready: t.opts.ready });
  assert.equal((await t2.svc.prepare({ full: false }, () => undefined)).skipped, true);
  assert.ok(!t2.cmds.some((c) => c.includes('docker save')));

  // versão mudou: completo de novo
  const t3 = setup({ mirror: true, ready: t.opts.ready!.replace('1.40.14', '1.40.13') });
  await t3.svc.prepare({ full: false }, () => undefined);
  assert.ok(t3.cmds.some((c) => c.includes('docker save')), 'versão diferente → completo');
  // atualizador de uma instalação completa no par: não mexe nele
  const t4 = setup({ mirror: true, foreignUpdater: true });
  assert.equal((await t4.svc.prepare({ full: false }, () => undefined)).ok, true);
  assert.ok(!t4.writes.some((w) => w.includes('velix-self-update') || w.includes('velix-updater')), 'não sobrescreve o atualizador do install.sh');

  // devolução: origem em outra versão recebe código e imagens desta; mesma versão, nada
  const t5 = setup({ mirror: true, peerVersion: '1.40.13' });
  assert.equal(await t5.svc.originBehind(NS2), true);
  await t5.svc.syncToOrigin(NS2, () => undefined);
  assert.ok(t5.cmds.some((c) => c.includes('docker save')) && t5.cmds.some((c) => c.startsWith('157.151.9.80:') && c.includes('docker load')), 'leva a versão pra origem');
  const t6 = setup({ mirror: true, peerVersion: '1.40.14' });
  await t6.svc.syncToOrigin(NS2, () => undefined);
  assert.ok(!t6.cmds.some((c) => c.includes('docker save')), 'mesma versão: não manda nada');
  console.log('panel-standby.service self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

/** Self-check: npx ts-node src/replication/readiness.service.spec.ts */
import assert from 'node:assert';
process.env.VELIX_CREDENTIAL_SECRET = '0123456789abcdef0123456789abcdef';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ReadinessService } = require('./readiness.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { encryptCredential } = require('../ssh/crypto.util');

const G = 1024 ** 3;
const srv = (id: string, name: string, ip: string, isLocal: boolean) => ({ id, name, publicIp: ip, hostname: ip, sshUser: 'root', sshPort: 22, authMethod: 'PRIVATE_KEY', credentialEnc: encryptCredential('k'), isLocal });
const NS1 = srv('ns1', 'NS1', '10.0.0.1', true);
const NS2 = srv('ns2', 'NS2', '10.0.0.2', false);

function probe(updater: string) {
  return [`##cap`, `VELIX_CAP ${40 * G} ${20 * G} ${60 * G} ${100 * G}`, '##timer', 'active', '##boot', 'enabled', '##hash', 'h', '##peer', 'up 1', '##updater', updater, '##nocow', '##end', ''].join('\n');
}

function setup() {
  const calls: string[] = [];
  const recent = new Date(Date.now() - 60_000);
  const prisma: any = {
    serverMirror: {
      findMany: async () => [
        { sourceServerId: 'ns1', targetServerId: 'ns2', status: 'ACTIVE', lastSyncAt: recent, lastSyncError: null, snapshotIntervalSec: 60, promotedAt: null },
        { sourceServerId: 'ns2', targetServerId: 'ns1', status: 'ACTIVE', lastSyncAt: recent, lastSyncError: null, snapshotIntervalSec: 60, promotedAt: null },
      ],
    },
    server: { findFirst: async () => ({ id: 'ns1' }) },
  };
  const ssh: any = {
    runCommand: async (o: any, c: string) => {
      calls.push(o.host);
      assert.ok(c.includes('##end'));
      return { ok: true, stdout: probe(o.host === '10.0.0.2' ? 'inactive' : 'active'), stderr: '' };
    },
  };
  const replication: any = { databaseVolumes: async () => [] };
  const agents: any = { pairs: async () => [[NS1, NS2]], expectedHash: new Map([['ns1', 'h'], ['ns2', 'h']]), syncErrors: new Map(), panelHomeGone: async () => false };
  const standby: any = { status: async () => ({ peer: 'NS2', ready: true, version: '1.0.0', panelVersion: '1.0.0', preparedAt: null, error: null, running: false }) };
  return { svc: new ReadinessService(prisma, ssh, replication, agents, standby), calls };
}

(async () => {
  delete process.env.VELIX_PANEL_STANDBY;
  const t = setup();
  const r = await t.svc.get();
  assert.equal(r.pairs.length, 1);
  const pair = r.pairs[0];
  assert.deepEqual(pair.nodes.map((n: any) => n.name), ['NS1', 'NS2']);
  const up = pair.items.find((i: any) => i.key === 'updater');
  assert.equal(up.level, 'fail', 'reserva sem atualizador');
  assert.match(up.details[0].text, /NS1 \(servidor do painel\)/);
  assert.match(up.details[1].text, /NS2 \(reserva\)/);
  assert.equal(pair.items.find((i: any) => i.key === 'panel-standby').level, 'ok');
  assert.equal(t.calls.length, 2, 'uma ida SSH por nó');

  // cache: a tela não abre SSH de novo; "conferir agora" logo em seguida também não
  await t.svc.get();
  await t.svc.get(true);
  assert.equal(t.calls.length, 2);

  // painel rodando no reserva: NS1 (local) é o reserva agora
  process.env.VELIX_PANEL_STANDBY = 'true';
  const s = setup();
  const p2 = (await s.svc.get()).pairs[0];
  const up2 = p2.items.find((i: any) => i.key === 'updater');
  assert.match(up2.details[0].text, /NS1 \(reserva\)/);
  assert.match(up2.details[1].text, /NS2 \(servidor do painel\)/);
  assert.equal(p2.items.find((i: any) => i.key === 'panel-standby').level, 'warn');
  delete process.env.VELIX_PANEL_STANDBY;
  console.log('readiness.service self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

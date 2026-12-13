/** Self-check da volta do painel: npx ts-node src/replication/panel-home.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeAgentService } from './node-agent.service';
import { renderNodeRpc } from './node-agent.template';

const min = 60_000;
async function run(o: { noInstall?: boolean; alive: boolean; fencedMinAgo?: number | null; detail?: string; appsAway?: number; standby?: boolean; uptimeLocalHome?: boolean }) {
  process.env.VELIX_PANEL_STANDBY = o.standby === false ? 'false' : 'true';
  const updates: any[] = [];
  const cmds: string[] = [];
  const ev = { id: 'e1', kind: 'panel-failover', fromServerId: 'ns1', toServerId: 'ns2', detail: o.detail ?? null, fencedAt: o.fencedMinAgo == null ? null : new Date(Date.now() - o.fencedMinAgo * min), createdAt: new Date() };
  const prisma: any = {
    clusterEvent: {
      findFirst: async () => ev,
      update: async ({ data }: any) => updates.push(data),
      count: async () => o.appsAway ?? 0,
    },
    clusterSettings: { findUnique: async () => ({ failbackAfterMin: 15 }) },
    server: {
      findUnique: async ({ where }: any) => ({ id: where.id, name: where.id.toUpperCase() }),
      findFirst: async () => ({ id: o.uptimeLocalHome ? 'ns1' : 'ns2', name: 'X' }),
    },
    serverMirror: { findUnique: async () => ({ lastSyncAt: new Date(), lastSyncError: null, snapshotIntervalSec: 60 }) },
  };
  const ssh: any = {
    runCommand: async (_o: any, c: string) => {
      cmds.push(c);
      return { ok: c === 'echo ok' ? o.alive : true, stdout: c.includes('docker-compose.yml') ? (o.noInstall ? 'nao' : 'sim') : '', stderr: '' };
    },
  };
  const svc = new NodeAgentService(prisma, ssh, {} as any);
  (svc as any).opts = () => ({});
  await svc.panelHome();
  return { updates, devolveu: cmds.some((c) => c.includes('devolver-painel')) };
}

(async () => {
  let r = await run({ alive: false, fencedMinAgo: null });
  assert.equal(r.updates.length, 0, 'origem fora: nada');
  r = await run({ alive: true, fencedMinAgo: null });
  assert.ok(r.updates[0].fencedAt instanceof Date, 'origem voltou: marca a hora');
  assert.equal(r.devolveu, false);
  r = await run({ alive: true, fencedMinAgo: 5 });
  assert.equal(r.devolveu, false, 'antes dos 15 min: espera');
  r = await run({ alive: true, fencedMinAgo: 20, appsAway: 2 });
  assert.equal(r.devolveu, false, 'projetos ainda fora: painel espera eles');
  r = await run({ alive: true, fencedMinAgo: 20, detail: 'manter' });
  assert.equal(r.devolveu, false, 'manter: não volta sozinho');
  r = await run({ alive: true, fencedMinAgo: 20 });
  assert.equal(r.devolveu, true, 'tudo certo: devolve');
  r = await run({ alive: true, fencedMinAgo: 20, noInstall: true });
  assert.equal(r.devolveu, false, 'servidor novo no lugar da origem, sem o painel: não devolve (derrubava o painel)');
  r = await run({ alive: false, fencedMinAgo: 20 });
  assert.equal(r.updates[0].fencedAt, null, 'origem caiu de novo: zera a contagem');

  // painel já de volta na origem, mas o DNS ficou no outro nó: corrige antes de fechar o evento
  {
    process.env.VELIX_PANEL_STANDBY = 'false';
    process.env.VELIX_DOMAIN = 'painel.ex.com';
    const up = process.uptime;
    (process as any).uptime = () => 999;
    const closed: any[] = [];
    const patched: any[] = [];
    const prisma: any = {
      clusterEvent: { findFirst: async () => ({ id: 'e1', fromServerId: 'ns1', toServerId: 'ns2' }), update: async ({ data }: any) => closed.push(data) },
      server: { findFirst: async () => ({ id: 'ns1', publicIp: '1.1.1.1' }) },
    };
    const cf: any = {
      hasAccount: async () => true,
      listZones: async () => [{ id: 'z', name: 'ex.com' }],
      listRecords: async () => [{ id: 'r', name: 'painel.ex.com', type: 'A', content: '2.2.2.2' }],
      updateRecord: async (...a: any[]) => patched.push(a),
    };
    await new NodeAgentService(prisma, {} as any, {} as any, cf).panelHome();
    (process as any).uptime = up;
    assert.deepEqual(patched, [['z', 'r', { content: '1.1.1.1' }]], 'DNS do painel volta pra origem');
    assert.ok(closed[0]?.failedBackAt instanceof Date, 'e fecha o evento');
  }

  // comando restrito (bash de verdade): pausa e pedido de devolução viram arquivos na inbox
  const d = mkdtempSync(join(tmpdir(), 'rpc-'));
  mkdirSync(join(d, 'inbox'));
  const rpc = renderNodeRpc().replace(/\/var\/lib\/velix\/node/g, d);
  writeFileSync(join(d, 'rpc.sh'), rpc);
  execFileSync('bash', [join(d, 'rpc.sh')], { env: { ...process.env, SSH_ORIGINAL_COMMAND: 'pausa' } });
  const until = Number(readFileSync(join(d, 'inbox', 'pausa'), 'utf8'));
  assert.ok(until > Date.now() / 1000 + 590 && until < Date.now() / 1000 + 610, 'pausa de 10 min');
  execFileSync('bash', [join(d, 'rpc.sh')], { env: { ...process.env, SSH_ORIGINAL_COMMAND: 'painel-assumir' } });
  assert.ok(existsSync(join(d, 'inbox', 'painel-assumir')));
  assert.throws(() => execFileSync('bash', [join(d, 'rpc.sh')], { env: { ...process.env, SSH_ORIGINAL_COMMAND: 'rm -rf /' }, stdio: 'pipe' }), 'qualquer outro comando é recusado');
  console.log('panel-home self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

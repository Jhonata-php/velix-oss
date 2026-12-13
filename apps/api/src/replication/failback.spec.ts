/** Self-check da volta automática: npx ts-node src/replication/failback.spec.ts */
import assert from 'node:assert';
import { NodeAgentService } from './node-agent.service';

const min = 60_000;
async function run(opts: { appServer: string; mirrorAgeMin: number; alive?: boolean; newer?: boolean; fencedMinAgo?: number; setting?: number }) {
  const moved: string[] = [];
  const marked: string[] = [];
  const prisma: any = {
    clusterSettings: { findUnique: async () => ({ failbackAfterMin: opts.setting ?? 30, switchDns: true }) },
    clusterEvent: {
      findMany: async ({ where }: any) => {
        const fenced = new Date(Date.now() - (opts.fencedMinAgo ?? 40) * min);
        return fenced < where.fencedAt.lt ? [{ id: 'e1', applicationId: 'a1', fromServerId: 'ns1', toServerId: 'ns2', createdAt: new Date(Date.now() - 60 * min), fencedAt: fenced }] : [];
      },
      findFirst: async () => (opts.newer ? { id: 'e2' } : null),
      update: async ({ where }: any) => marked.push(where.id),
    },
    application: { findUnique: async () => ({ id: 'a1', name: 'Orion', serverId: opts.appServer }) },
    server: { findUnique: async ({ where }: any) => ({ id: where.id, name: where.id.toUpperCase() }) },
    serverMirror: {
      findUnique: async () => ({ targetServerId: 'ns1', promotedAt: null, lastSyncError: null, snapshotIntervalSec: 60, lastSyncAt: new Date(Date.now() - opts.mirrorAgeMin * min) }),
    },
  };
  const ssh: any = { runCommand: async () => ({ ok: opts.alive !== false }) };
  const replication: any = { moveAppGroup: async (id: string, to: string) => moved.push(`${id}->${to}`) };
  const svc = new NodeAgentService(prisma, ssh, replication);
  (svc as any).opts = () => ({});
  await svc.failBack();
  return { moved, marked };
}

(async () => {
  let r = await run({ appServer: 'ns2', mirrorAgeMin: 1 });
  assert.deepEqual(r.moved, ['a1->ns1'], 'origem de volta há 40 min, cópia em dia: volta');
  assert.deepEqual(r.marked, ['e1']);

  r = await run({ appServer: 'ns2', mirrorAgeMin: 1, fencedMinAgo: 10 });
  assert.deepEqual(r.moved, [], 'origem voltou há só 10 min: espera');

  r = await run({ appServer: 'ns2', mirrorAgeMin: 30 });
  assert.deepEqual(r.moved, [], 'cópia de volta atrasada: não arrisca');

  r = await run({ appServer: 'ns2', mirrorAgeMin: 1, alive: false });
  assert.deepEqual(r.moved, [], 'origem não responde: não volta');

  r = await run({ appServer: 'ns1', mirrorAgeMin: 1 });
  assert.deepEqual(r.moved, [], 'já voltou à mão');
  assert.deepEqual(r.marked, ['e1'], 'evento encerrado');

  r = await run({ appServer: 'ns2', mirrorAgeMin: 1, newer: true });
  assert.deepEqual(r.moved, [], 'mudou de novo depois do failover: respeita');

  r = await run({ appServer: 'ns2', mirrorAgeMin: 1, setting: 0 });
  assert.deepEqual(r.moved, [], 'volta automática desligada');
  console.log('failback self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

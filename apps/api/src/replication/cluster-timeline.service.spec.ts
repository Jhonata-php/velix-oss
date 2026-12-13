/** Self-check da coleta da linha do tempo e do detalhe do evento: npx ts-node src/replication/cluster-timeline.service.spec.ts */
import assert from 'node:assert';
import { NodeAgentService } from './node-agent.service';
import { ClusterService } from './cluster.service';

(async () => {
  // coleta: lê o timeline.jsonl dos dois nós, guarda com chave (sem duplicar) e só o que é novo
  const saved: any[] = [];
  const ns1 = { id: 'ns1', name: 'NS1' };
  const ns2 = { id: 'ns2', name: 'NS2' };
  const prisma: any = {
    serverMirror: { findMany: async () => [{ sourceServerId: 'ns1', targetServerId: 'ns2', sourceServer: ns1, targetServer: ns2 }] },
    clusterTimelineEntry: {
      createMany: async ({ data, skipDuplicates }: any) => {
        assert.equal(skipDuplicates, true);
        for (const d of data) if (!saved.some((s) => s.key === d.key)) saved.push(d);
      },
    },
  };
  const files: Record<string, string> = {
    ns1: '{"ts":"2026-10-17T22:38:47Z","node":"NS1","type":"reboot","app":"","detail":""}\n',
    ns2: '{"ts":"2026-10-17T22:38:55Z","node":"NS2","type":"pause-start","app":"","detail":"592"}\nlixo\n',
  };
  const ssh: any = { runCommand: async (o: any, cmd: string) => (assert.ok(cmd.includes('timeline.jsonl')), { ok: true, stdout: files[o.id] }) };
  const svc = new NodeAgentService(prisma, ssh, { onClusterChange: null } as any);
  (svc as any).opts = (s: any) => ({ id: s.id });
  await svc.collectTimelines();
  assert.deepEqual(saved.map((s) => [s.serverId, s.type, s.detail]), [['ns1', 'reboot', ''], ['ns2', 'pause-start', '592']]);
  files.ns2 += '{"ts":"2026-10-17T22:48:50Z","node":"NS2","type":"pause-end","app":"","detail":""}\n';
  await svc.collectTimelines();
  assert.equal(saved.length, 3, 'lida de novo: só a linha nova entra');
  assert.ok(saved.every((s) => s.ts instanceof Date && /^[0-9a-f]{64}$/.test(s.key)));

  // detalhe: monta com as linhas dos dois nós do evento
  const cprisma: any = {
    clusterEvent: {
      findUnique: async () => ({ id: 'e1', kind: 'agent-failover', applicationId: 'a1', appName: 'Orion', fromServerId: 'ns1', toServerId: 'ns2', createdAt: new Date('2026-10-17T22:50:57Z'), fencedAt: null, failedBackAt: null, detail: null }),
    },
    server: { findUnique: async ({ where }: any) => ({ id: where.id, name: where.id.toUpperCase() }) },
    application: {
      findUnique: async () => ({ slug: 'orion' }),
      findMany: async () => [{ slug: 'orion', name: 'Orion' }],
    },
    clusterTimelineEntry: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.serverId.in, ['ns1', 'ns2']);
        return [
          ...saved,
          { serverId: 'ns2', ts: new Date('2026-10-17T22:49:31Z'), type: 'peer-down', app: '', detail: 'auto 30' },
          { serverId: 'ns2', ts: new Date('2026-10-17T22:50:21Z'), type: 'takeover-start', app: 'orion', detail: '' },
          { serverId: 'ns2', ts: new Date('2026-10-17T22:50:57Z'), type: 'takeover-done', app: 'orion', detail: 'dns_ok=1 dns_fail=0' },
        ];
      },
    },
  };
  const cluster = new ClusterService(cprisma, {} as any);
  const r = await cluster.eventTimeline('e1');
  assert.equal(r.event.appName, 'Orion');
  assert.equal(r.downMs, 730_000, '12 min 10 s fora');
  assert.equal(r.apps[0].name, 'Orion');
  console.log('cluster-timeline.service self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

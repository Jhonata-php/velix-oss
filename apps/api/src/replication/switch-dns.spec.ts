/** Self-check da troca de DNS na mudança de servidor: npx ts-node src/replication/switch-dns.spec.ts */
import assert from 'node:assert';
import { ReplicationService } from './replication.service';

const updates: string[] = [];
const prisma: any = {
  domain: {
    findMany: async () => [
      { id: 'd1', hostname: 'app.velix.com', createDnsRecord: true, proxied: false, cloudflareZoneId: 'z1', cloudflareRecordId: 'r1' },
      { id: 'd2', hostname: 'orion.example.com', createDnsRecord: false, proxied: true },
      { id: 'd3', hostname: 'outro.example.com', createDnsRecord: false, proxied: false },
    ],
    update: async () => ({}),
  },
};
const cloudflare: any = {
  hasAccount: async () => true,
  listZones: async () => [{ id: 'zn', name: 'example.com' }],
  listRecords: async () => [
    { id: 'ro', name: 'orion.example.com', type: 'A', content: '157.151.9.80' }, // aponta pro nó de origem
    { id: 'rx', name: 'outro.example.com', type: 'A', content: '9.9.9.9' }, // aponta pra outro lugar
  ],
  updateRecord: async (zone: string, id: string, data: any) => {
    updates.push(`${zone}/${id}->${data.content}`);
    return { id };
  },
};
const svc = new ReplicationService({} as any, prisma, cloudflare);

(async () => {
  const done = await svc.switchDns(['a1'], '163.176.72.46', () => undefined, () => undefined, '157.151.9.80');
  assert.deepEqual(done.sort(), ['app.velix.com', 'orion.example.com']);
  assert.ok(updates.includes('z1/r1->163.176.72.46'), 'domínio do Velix troca como antes');
  assert.ok(updates.includes('zn/ro->163.176.72.46'), 'domínio de fora apontando pra origem também troca');
  assert.ok(!updates.some((u) => u.includes('/rx')), 'domínio de fora apontando pra outro lugar fica como está');

  updates.length = 0;
  await svc.switchDns(['a1'], '163.176.72.46', () => undefined, () => undefined);
  assert.ok(!updates.some((u) => u.includes('/ro')), 'sem IP de origem, não mexe em domínio de fora');
  console.log('switch-dns self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

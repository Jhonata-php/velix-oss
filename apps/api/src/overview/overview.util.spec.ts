/** Self-check: npx ts-node src/overview/overview.util.spec.ts */
import assert from 'node:assert';
import { buildAttention, overallHealth, auditLabel, diskNumber } from './overview.util';

const items = buildAttention({
  servers: [
    { id: 's1', name: 'NS1', status: 'ONLINE', metrics: { diskPercent: '91%' } },
    { id: 's2', name: 'NS2', status: 'OFFLINE', metrics: { diskPercent: '99%' } },
    { id: 's3', name: 'NS3', status: 'ONLINE', metrics: { diskPercent: '40%' } },
  ],
  projects: [{ id: 'p1', name: 'Loja', status: 'ERROR', lastError: 'boom' }, { id: 'p2', name: 'Blog', status: 'RUNNING', lastError: null }],
  domains: [
    { hostname: 'a.com', status: 'ERROR', lastError: 'cert', applicationId: 'p1' },
    { hostname: 'b.com', status: 'ACTIVE', lastError: null, applicationId: 'p1', probeFailures: 3, lastProbeError: 'HTTP 502', downSince: null },
  ],
  mirrors: [{ sourceServerId: 's1', sourceName: 'NS1', targetName: 'NS2', health: 'DEGRADED', lastSyncError: 'x', lastSyncAt: null }],
  failedBackups: [],
  failedDeploys: [],
});
assert.equal(items[0].severity, 'critical', 'críticos primeiro');
assert.ok(items.some((i) => i.kind === 'server' && i.href === '/servers/s2'));
assert.ok(!items.some((i) => i.kind === 'disk' && i.href === '/servers/s2'), 'offline não vira alerta de disco com métrica velha');
assert.ok(items.some((i) => i.kind === 'disk' && i.severity === 'warning' && i.title.includes('91%')));
assert.ok(items.some((i) => i.kind === 'replication'));
assert.ok(items.some((i) => i.kind === 'project' && i.href === '/projects/p1'));
assert.ok(!items.some((i) => i.title.includes('Blog')));
assert.ok(items.some((i) => i.title === 'Site fora do ar: b.com' && i.severity === 'critical'));
assert.equal(overallHealth(items), 'critical');
assert.equal(overallHealth([]), 'ok');
assert.equal(auditLabel('OPERATION', { op: 'server-mirror-promote' }), 'Promoveu o standby (failover)');
assert.equal(auditLabel('LOGIN_SUCCESS', null), 'Entrou no painel');
assert.equal(diskNumber('85%'), 85);
assert.equal(diskNumber(null), null);
console.log('overview.util self-check OK');

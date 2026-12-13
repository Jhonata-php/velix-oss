/** Self-check: npx ts-node src/control/control-status.util.spec.ts */
import assert from 'node:assert';
import { buildControlStatus } from './control-status.util';

const s = buildControlStatus({
  version: '1.24.92',
  snapshot: { cpuPercent: 12, memUsedMb: 3400, memTotalMb: 11927, diskPercent: 38, projectsRunning: 9, projectsStopped: 1, projectsError: 0 },
  uptimeSec: 1555200,
  mirror: { status: 'SYNCING', lastSyncAt: new Date('2026-08-28T10:00:00Z') },
  servers: [{ id: 's1', name: 'NS1', status: 'ONLINE' }],
});
assert.equal(s.version, '1.24.92');
assert.equal(s.host.cpuPercent, 12);
assert.equal(s.host.uptimeSec, 1555200);
assert.deepEqual(s.projects, { running: 9, stopped: 1, error: 0 });
assert.deepEqual(s.mirror, { configured: true, status: 'SYNCING', lastSyncAt: '2026-08-28T10:00:00.000Z' });
assert.deepEqual(s.servers, [{ id: 's1', name: 'NS1', status: 'ONLINE' }]);

assert.deepEqual(s.mirrors, [], 'sem lista: vazio');

const withMirrors = buildControlStatus({
  version: 'v',
  snapshot: { cpuPercent: null, memUsedMb: null, memTotalMb: null, diskPercent: null, projectsRunning: 0, projectsStopped: 0, projectsError: 0 },
  uptimeSec: null,
  mirror: { status: 'HEALTHY', lastSyncAt: null },
  mirrors: [{
    sourceServerId: 's1', sourceServerName: 'NS1', targetServerId: 's2', targetServerName: 'NS2', status: 'DEGRADED',
    lastSyncAt: new Date('2026-10-11T12:00:00Z'), lastSyncError: 'x'.repeat(500), snapshotIntervalSec: 60, promotedAt: null, replicatedServices: 3,
  }],
  servers: [],
});
assert.equal(withMirrors.mirrors[0].targetServerName, 'NS2');
assert.equal(withMirrors.mirrors[0].lastSyncAt, '2026-10-11T12:00:00.000Z');
assert.equal(withMirrors.mirrors[0].lastSyncError?.length, 300, 'erro cortado — o frame tem teto de tamanho');

const noMirror = buildControlStatus({ version: 'v', snapshot: { cpuPercent: null, memUsedMb: null, memTotalMb: null, diskPercent: null, projectsRunning: 0, projectsStopped: 0, projectsError: 0 }, uptimeSec: null, mirror: null, servers: [] });
assert.equal(noMirror.mirror, null);

console.log('control-status.util self-check OK');

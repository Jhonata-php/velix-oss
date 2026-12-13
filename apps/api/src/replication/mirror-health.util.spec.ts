/** Self-check: npx ts-node src/replication/mirror-health.util.spec.ts */
import assert from 'node:assert';
import { deriveMirrorHealth } from './mirror-health.util';

const now = Date.parse('2026-10-11T12:00:00Z');
const base = { status: 'SYNCING', lastSyncAt: new Date(now - 30_000), lastSyncError: null, snapshotIntervalSec: 60 };
assert.equal(deriveMirrorHealth(base, now), 'HEALTHY');
assert.equal(deriveMirrorHealth({ ...base, lastSyncError: 'envio falhou' }, now), 'DEGRADED');
assert.equal(deriveMirrorHealth({ ...base, lastSyncAt: new Date(now - 10 * 60_000) }, now), 'DEGRADED', 'sem ciclo há 10 min');
assert.equal(deriveMirrorHealth({ ...base, lastSyncAt: new Date(now - 5 * 60_000) }, now), 'HEALTHY', 'folga do mínimo de 5 min');
assert.equal(deriveMirrorHealth({ ...base, lastSyncAt: null }, now), 'SYNCING');
assert.equal(deriveMirrorHealth({ ...base, status: 'ERROR' }, now), 'ERROR', 'provisionamento tem precedência');
assert.equal(deriveMirrorHealth({ ...base, status: 'PREPARING' }, now), 'PREPARING');
assert.equal(deriveMirrorHealth({ ...base, promotedAt: new Date(now) }, now), 'PROMOTED');
console.log('mirror-health.util self-check OK');

/** Self-check: npx ts-node src/replication/replication-health.util.spec.ts */
import assert from 'node:assert';
import { samplesFromStatus, lagNow, downsample, replicationConditions, formatLag } from './replication-health.util';

const ranAt = new Date('2026-10-19T14:05:00Z');
const rows = samplesFromStatus('s1', ranAt, [
  { sub: 'loja', ts: '20261019T140430Z', lastOk: '20261019T140430Z', error: '', kind: 'incremental', bytes: '524288', secs: '3' },
  { sub: 'blog', ts: '20261019T140431Z', lastOk: '20261019T135000Z', error: 'envio completo falhou: Connection refused', kind: 'completo', bytes: '0', secs: '20' },
  { sub: 'semdados', ts: '', lastOk: '', error: '', note: 'sem-dados' },
  { sub: 'nuncafoi', ts: 'x', lastOk: '', error: 'snapshot falhou' },
]);
assert.equal(rows.length, 3, 'projeto sem dados/de outro servidor não vira amostra');
assert.deepEqual(
  rows.map((r) => [r.sub, r.lagSec, Number(r.bytes), r.ok]),
  [
    ['loja', 30, 524288, true],
    ['blog', 900, 0, false],
    ['nuncafoi', -1, 0, false],
  ],
);
assert.equal(lagNow({ at: ranAt, lagSec: 30 }, ranAt.getTime() + 60_000), 90, 'ciclo parado também atrasa');
assert.equal(lagNow({ at: ranAt, lagSec: -1 }), null);
assert.equal(lagNow(null), null);

const t0 = Date.UTC(2026, 9, 19, 8, 0, 0);
const many = Array.from({ length: 360 }, (_, i) => ({ at: new Date(t0 + i * 60_000), lagSec: i === 200 ? 900 : 40, bytes: BigInt(1000) }));
const ds = downsample(many, 72, t0, t0 + 6 * 3_600_000);
assert.equal(ds.length, 72, '6 h de ciclos de 1 min viram 72 barras');
assert.equal(Math.max(...ds.map((p) => p.lagSec)), 900, 'pico não some na média: vale o pior atraso da fatia');
assert.equal(ds.reduce((n, p) => n + p.bytes, 0), 360_000, 'bytes somados');

const now = ranAt.getTime() + 10 * 60_000;
const conds = replicationConditions({
  now,
  mirrors: [
    { sourceServerId: 's1', sourceName: 'NS1', targetName: 'NS2', lagAlertSec: 300, sourceOnline: true, promoted: false },
    { sourceServerId: 's2', sourceName: 'NS2', targetName: 'NS1', lagAlertSec: 300, sourceOnline: false, promoted: false },
  ],
  latest: [
    { sourceServerId: 's1', sub: 'loja', at: new Date(now - 30_000), lagSec: 20 },
    { sourceServerId: 's1', sub: 'blog', at: ranAt, lagSec: 900 },
    { sourceServerId: 's2', sub: 'api', at: ranAt, lagSec: 9000 },
  ],
  appNames: new Map([['blog', 'Blog'], ['a1', 'Loja']]),
  checks: [
    { applicationId: 'a1', serviceName: 'db', ok: false, detail: 'o banco parou (exited)', targetName: 'NS2' },
    { applicationId: 'a2', serviceName: 'db', ok: true, detail: '', targetName: 'NS2' },
  ],
});
assert.deepEqual(conds.map((c) => c.fingerprint), ['repl-lag:s1:blog', 'repl-verify:a1:db'], 'só o atrasado (com origem no ar) e a verificação que falhou');
assert.ok(conds[0].body.includes('25 min') && conds[0].title === 'Cópia atrasada: Blog', conds[0].body);
assert.ok(conds[1].title.includes('Loja / db') && conds[1].body.includes('NS2'));
assert.equal(replicationConditions({ mirrors: [{ sourceServerId: 's1', sourceName: 'a', targetName: 'b', lagAlertSec: 0, sourceOnline: true, promoted: false }], latest: [{ sourceServerId: 's1', sub: 'x', at: new Date(0), lagSec: 1 }], appNames: new Map(), checks: [] }).length, 0, 'limite 0 = não avisar');
assert.equal(formatLag(45), '45 s');
assert.equal(formatLag(600), '10 min');
assert.equal(formatLag(7200), '2 h');
console.log('replication-health.util self-check OK');

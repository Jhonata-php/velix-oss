/** Self-check: npx ts-node src/replication/routes-reconcile.util.spec.ts */
import assert from 'node:assert';
import { planRouteReconcile, parseRouteListing, sha256 } from './routes-reconcile.util';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';
const D = '44444444-4444-4444-4444-444444444444';

const listing = [`${A}.yml ${sha256('rota-a')}  -`, `${B}.yml ${sha256('velha')}  -`, `${C}.yml ${sha256('x')}  -`, `${D}.yml ${sha256('avulso')}  -`, `velix-system-pages.yml abc  -`].join('\n');
const existing = parseRouteListing(listing);
assert.equal(existing.size, 4, 'só arquivos com id de domínio');

const plan = planRouteReconcile({
  existing,
  expected: new Map([
    [A, 'rota-a'], // igual: não regrava
    [B, 'nova'], // mudou: regrava
    ['55555555-5555-5555-5555-555555555555', 'faltando'], // falta: grava
  ]),
  standalone: new Set([D]),
});
assert.deepEqual(plan.write.sort(), [B, '55555555-5555-5555-5555-555555555555'].sort());
assert.deepEqual(plan.remove, [C], 'C é de domínio apagado ou de projeto no outro servidor; D é avulso e fica');
console.log('routes-reconcile.util self-check OK');

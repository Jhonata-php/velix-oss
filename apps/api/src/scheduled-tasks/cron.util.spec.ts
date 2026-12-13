/** Self-check: npx ts-node src/scheduled-tasks/cron.util.spec.ts */
import assert from 'node:assert';
import { parseCron, cronMatches, nextRun, describeCron } from './cron.util';

const at = (s: string) => new Date(s); // horário local
const daily = parseCron('0 3 * * *')!;
assert.ok(cronMatches(daily, at('2026-10-12T03:00:00')));
assert.ok(!cronMatches(daily, at('2026-10-12T03:01:00')));

const every15 = parseCron('*/15 * * * *')!;
assert.ok(cronMatches(every15, at('2026-10-12T10:45:00')));
assert.ok(!cronMatches(every15, at('2026-10-12T10:46:00')));

const weekdays = parseCron('30 9 * * 1-5')!;
assert.ok(cronMatches(weekdays, at('2026-10-12T09:30:00')), 'segunda');
assert.ok(!cronMatches(weekdays, at('2026-10-11T09:30:00')), 'domingo não');

assert.ok(cronMatches(parseCron('0 0 * * 7')!, at('2026-10-11T00:00:00')), '7 = domingo');
assert.ok(cronMatches(parseCron('0 8,20 * * *')!, at('2026-10-12T20:00:00')), 'lista');

assert.equal(parseCron('0 3 * *'), null, '4 campos');
assert.equal(parseCron('60 * * * *'), null, 'minuto fora do intervalo');
assert.equal(parseCron('*/0 * * * *'), null, 'passo zero');
assert.equal(parseCron('a b c d e'), null);

assert.equal(nextRun(daily, at('2026-10-12T03:00:30'))?.getTime(), at('2026-10-13T03:00:00').getTime());
assert.equal(describeCron('0 3 * * *'), 'todo dia às 03:00');
assert.equal(describeCron('*/15 * * * *'), 'a cada 15 minutos');
assert.equal(describeCron('30 9 * * 1-5'), 'dias úteis às 09:30');
console.log('cron.util self-check OK');

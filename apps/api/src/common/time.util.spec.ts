/** Self-check: npx ts-node src/common/time.util.spec.ts */
import assert from 'node:assert';
import { applyTimeZone, formatDateTime, formatDuration, formatTime, isValidTimeZone } from './time.util';

process.env.VELIX_TIMEZONE = 'America/Sao_Paulo';
const d = new Date('2026-10-12T19:38:09Z'); // 16:38 em Brasília
assert.equal(formatTime(d), '16:38', 'UTC 19:38 = 16:38 em Brasília');
assert.match(formatDateTime(d), /12\/10.*16:38/);
assert.equal(formatDuration(30_000), '1 min');
assert.equal(formatDuration(12 * 60_000), '12 min');
assert.equal(formatDuration(65 * 60_000), '1 h 05 min');
assert.equal(formatDuration(120 * 60_000), '2 h');
assert.equal(isValidTimeZone('America/Manaus'), true);
assert.equal(isValidTimeZone('Lua/Base'), false);
applyTimeZone('America/Manaus');
assert.equal(new Date('2026-10-12T19:38:09Z').getHours(), 15, 'getHours segue o fuso escolhido (Manaus = UTC-4)');
applyTimeZone('Lua/Base');
assert.equal(process.env.TZ, 'America/Manaus', 'fuso inválido não troca');
console.log('time.util self-check OK');

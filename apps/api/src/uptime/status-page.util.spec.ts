/** Self-check: npx ts-node src/uptime/status-page.util.spec.ts */
import assert from 'node:assert';
import { combineDayBars, combinedStatus, isAllowedPushEndpoint, transitionMessage } from './status-page.util';

assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true, 'Chrome/Android');
assert.equal(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'), true, 'Firefox');
assert.equal(isAllowedPushEndpoint('https://web.push.apple.com/QK1'), true, 'Safari/iPhone');
assert.equal(isAllowedPushEndpoint('https://wns2-by3p.notify.windows.com/w/?token=1'), true, 'Edge');
assert.equal(isAllowedPushEndpoint('https://evil.com/fcm.googleapis.com'), false, 'host diferente');
assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.com/x'), false, 'sufixo falso');
assert.equal(isAllowedPushEndpoint('http://fcm.googleapis.com/x'), false, 'sem https');
assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x'), false, 'porta');
assert.equal(isAllowedPushEndpoint('https://169.254.169.254/latest'), false, 'metadata');
assert.equal(isAllowedPushEndpoint(42), false);

const now = new Date('2026-10-12T12:00:00Z');
assert.match(transitionMessage('loja.com', true, null, now).title, /fora do ar/);
assert.match(transitionMessage('loja.com', false, new Date('2026-10-12T11:48:00Z'), now).body, /12 min/);
assert.match(transitionMessage('loja.com', false, new Date('2026-10-12T09:00:00Z'), now).body, /3 h/);

// pasta: pior serviço de cada dia
const a = [{ day: 'd1', percent: 100 }, { day: 'd2', percent: 99 }, { day: 'd3', percent: null }];
const b = [{ day: 'd1', percent: 97 }, { day: 'd2', percent: null }, { day: 'd3', percent: null }];
assert.deepEqual(combineDayBars([a, b]), [
  { day: 'd1', percent: 97 },
  { day: 'd2', percent: 99 },
  { day: 'd3', percent: null },
]);
assert.deepEqual(combineDayBars([]), []);
assert.equal(combinedStatus(['up', 'maintenance']), 'maintenance');
assert.equal(combinedStatus(['up', 'down', 'maintenance']), 'down');
console.log('status-page.util self-check OK');

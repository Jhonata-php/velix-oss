/**
 * Self-check do que o check-in manda pro aviso de "sem sinal" do Velix Cloud:
 *   npx ts-node src/license/checkin-payload.util.spec.ts
 */
import assert from 'node:assert';
import { CHECKIN_EVERY_SEC, checkinNodeName, checkinPushTokens } from './checkin-payload.util';

// O Cloud dá o alarme depois de 2 check-ins perdidos + 30 s, com mínimo de 3
// min: com check-in de 2 em 2 min o aviso só saía com 4,5 min de queda.
assert.ok(CHECKIN_EVERY_SEC * 2 + 30 <= 180);

assert.deepEqual(checkinPushTokens([' a:b_c-1 ', 'a:b_c-1', '', 'com espaço', 'x<y', 'd']), ['a:b_c-1', 'd']);
assert.deepEqual(checkinPushTokens([]), []);
assert.equal(checkinPushTokens(Array.from({ length: 600 }, (_, i) => `t${i}`)).length, 500);

// Painel principal: o servidor local.
assert.equal(checkinNodeName({ standby: false, byIdName: null, localName: 'NS1', envName: 'ns1' }), 'NS1');
// Painel reserva: o banco é a cópia do principal — isLocal ainda aponta pro NS1.
assert.equal(checkinNodeName({ standby: true, byIdName: 'NS2', localName: 'NS1', envName: 'NS2' }), 'NS2');
assert.equal(checkinNodeName({ standby: true, byIdName: null, localName: 'NS1', envName: ' NS2 ' }), 'NS2');
assert.equal(checkinNodeName({ standby: false, byIdName: null, localName: null, envName: undefined }), '');
assert.equal(checkinNodeName({ standby: false, byIdName: 'x'.repeat(200), localName: null, envName: undefined }).length, 80);

console.log('checkin-payload.util: ok');

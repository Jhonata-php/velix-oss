/** Self-check: npx ts-node src/control/frame.spec.ts */
import assert from 'node:assert';
import { canonicalJson } from './frame';

assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
assert.equal(canonicalJson({ z: { y: 1, x: 2 }, a: [3, { c: 1, b: 2 }] }), '{"a":[3,{"b":2,"c":1}],"z":{"x":2,"y":1}}');
assert.equal(canonicalJson('texto'), '"texto"');
assert.equal(canonicalJson(42), '42');
assert.equal(canonicalJson(null), 'null');
assert.equal(canonicalJson({ t: 'welcome', controlPublicKey: 'K', sig: 'X' }), '{"controlPublicKey":"K","sig":"X","t":"welcome"}');
// mesma entrada, ordens de chave diferentes → mesma saída
assert.equal(
  canonicalJson({ instanceId: 'i', licenseKey: 'k', t: 'hello', version: 'v' }),
  canonicalJson({ version: 'v', t: 'hello', licenseKey: 'k', instanceId: 'i' }),
);

console.log('frame self-check OK');

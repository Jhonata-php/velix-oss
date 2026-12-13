/** Self-check: npx ts-node src/control/control-signature.util.spec.ts */
import assert from 'node:assert';
import { verifyFrameSig, signFrameForTest, generateKeyPairPem } from './control-signature.util';

const { publicKeyPem, privateKeyPem } = generateKeyPairPem();
const { publicKeyPem: otherPub } = generateKeyPairPem();

const base = { t: 'welcome', controlPublicKey: 'ABC' };
const signed = signFrameForTest(base, privateKeyPem);
assert.ok(typeof signed.sig === 'string' && signed.sig.length > 0);
assert.equal(verifyFrameSig(signed, publicKeyPem), true, 'assinatura válida passa');
assert.equal(verifyFrameSig(signed, otherPub), false, 'chave errada falha');
assert.equal(verifyFrameSig({ ...signed, controlPublicKey: 'MEXIDO' }, publicKeyPem), false, 'frame adulterado falha');
assert.equal(verifyFrameSig({ ...base }, publicKeyPem), false, 'sem sig falha');
assert.equal(verifyFrameSig({ ...base, sig: 'bm90LWJhc2U2NA==' }, publicKeyPem), false, 'sig lixo falha');
// a ordem das chaves no objeto não muda o resultado
assert.equal(verifyFrameSig({ sig: signed.sig, controlPublicKey: 'ABC', t: 'welcome' }, publicKeyPem), true);

console.log('control-signature.util self-check OK');

/**
 * Self-check da licença assinada que vem no check-in:
 *   npx ts-node src/license/license-state.util.spec.ts
 */
import assert from 'node:assert';
import { generateKeyPairPem, signFrameForTest } from '../control/control-signature.util';
import {
  FREE_STATE,
  canAdd,
  cloudPublicKeys,
  featureBlockedBody,
  hasFeature,
  limitBlockedBody,
  licenseCanonical,
  parseCachedState,
  verifyLicenseBlock,
} from './license-state.util';

// Vetor gerado pelo velix-admin (internal/license, chave de semente zero):
// prova que o canônico e a assinatura do Go batem com a verificação daqui.
const GO_PUB = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAO2onvM62pC1io6jQKm8Nc2UyFXcd4kOmOsBIoYtZ2ik=\n-----END PUBLIC KEY-----\n';
const GO_BLOCK = {
  currentPeriodEnd: null,
  features: ['offsite_backup', 'alert_channels', 'mcp'],
  graceEndsAt: null,
  instanceId: 'abc',
  issuedAt: '2026-10-19T12:00:00.000Z',
  limits: { maxServers: 5, maxUsers: 3 },
  plan: 'pro',
  planName: 'Pro',
  sig: 'okmJGb8LEKpapIGSVLKFuW2FdZzPn2uhODs9X4KNwMV7UiU8lMeU1gHeRUpMGxBERdj9NOacC9CjlApuE6a8Bw==',
  status: 'active',
  trialEndsAt: null,
};
assert.equal(
  licenseCanonical(GO_BLOCK),
  '{"currentPeriodEnd":null,"features":["offsite_backup","alert_channels","mcp"],"graceEndsAt":null,"instanceId":"abc","issuedAt":"2026-10-19T12:00:00.000Z","limits":{"maxServers":5,"maxUsers":3},"plan":"pro","planName":"Pro","status":"active","trialEndsAt":null}',
);

const ok = verifyLicenseBlock(GO_BLOCK, { publicKeys: [GO_PUB], instanceId: 'abc', lastIssuedAt: null });
assert.ok(ok.ok, 'licença assinada pelo Go deveria valer');
if (ok.ok) {
  assert.equal(ok.state.plan, 'pro');
  assert.deepEqual(ok.state.limits, { maxServers: 5, maxUsers: 3 });
  assert.ok(hasFeature(ok.state, 'mcp') && !hasFeature(ok.state, 'cluster'));
  assert.ok(canAdd(ok.state, 'maxServers', 4) && !canAdd(ok.state, 'maxServers', 5));
}

const reason = (r: ReturnType<typeof verifyLicenseBlock>) => (r.ok ? 'ok' : r.reason);

// Adulterada (alguém editou o plano no banco ou no caminho): recusa.
assert.equal(reason(verifyLicenseBlock({ ...GO_BLOCK, plan: 'business' }, { publicKeys: [GO_PUB], instanceId: 'abc', lastIssuedAt: null })), 'assinatura inválida');
// Chave errada / sem chave configurada.
const other = generateKeyPairPem();
assert.equal(reason(verifyLicenseBlock(GO_BLOCK, { publicKeys: [other.publicKeyPem], instanceId: 'abc', lastIssuedAt: null })), 'assinatura inválida');
assert.match(reason(verifyLicenseBlock(GO_BLOCK, { publicKeys: [], instanceId: 'abc', lastIssuedAt: null })), /nenhuma chave/);
// Rotação: qualquer chave da lista serve.
assert.ok(verifyLicenseBlock(GO_BLOCK, { publicKeys: [other.publicKeyPem, GO_PUB], instanceId: 'abc', lastIssuedAt: null }).ok);
// Licença de outra instalação, reapresentada.
assert.equal(reason(verifyLicenseBlock(GO_BLOCK, { publicKeys: [GO_PUB], instanceId: 'xyz', lastIssuedAt: null })), 'licença de outra instalação');
// Mais antiga (ou a mesma) que a guardada: não volta no tempo.
assert.match(reason(verifyLicenseBlock(GO_BLOCK, { publicKeys: [GO_PUB], instanceId: 'abc', lastIssuedAt: '2026-10-19T12:00:00.000Z' })), /mais antiga/);
assert.ok(verifyLicenseBlock(GO_BLOCK, { publicKeys: [GO_PUB], instanceId: 'abc', lastIssuedAt: '2026-10-19T11:59:59.000Z' }).ok);
assert.equal(reason(verifyLicenseBlock(null, { publicKeys: [GO_PUB], instanceId: 'abc', lastIssuedAt: null })), 'sem bloco de licença');

// Ilimitado (null), recurso de versão futura ignorado, status desconhecido vira ativo.
const keys = generateKeyPairPem();
const future = signFrameForTest(
  { instanceId: 'abc', plan: 'business', planName: 'Business', status: 'novo', limits: { maxServers: null }, features: ['cluster', 'teletransporte'], issuedAt: '2026-10-20T00:00:00.000Z' },
  keys.privateKeyPem,
);
const fut = verifyLicenseBlock(future, { publicKeys: [keys.publicKeyPem], instanceId: 'abc', lastIssuedAt: null });
assert.ok(fut.ok);
if (fut.ok) {
  assert.deepEqual(fut.state.limits, { maxServers: null, maxUsers: null });
  assert.deepEqual(fut.state.features, ['cluster']);
  assert.equal(fut.state.status, 'active');
  assert.ok(canAdd(fut.state, 'maxServers', 1000));
}

// Grátis: 1 servidor (o local) e 1 usuário; nenhum recurso pago.
assert.ok(!canAdd(FREE_STATE, 'maxServers', 1) && canAdd(FREE_STATE, 'maxServers', 0));
assert.ok(!hasFeature(FREE_STATE, 'offsite_backup'));
// Instalação antiga acima do limite: só não adiciona — nada aqui remove.
assert.ok(!canAdd(FREE_STATE, 'maxServers', 4));

// Cache: lixo ou vazio vira Grátis; estado válido volta igual.
assert.equal(parseCachedState(null), FREE_STATE);
assert.equal(parseCachedState('{quebrado'), FREE_STATE);
assert.equal(parseCachedState('{"plan":"pro"}'), FREE_STATE);
if (ok.ok) assert.deepEqual(parseCachedState(JSON.stringify(ok.state)), ok.state);

// Mensagens do 402 (viram cartão de upgrade na tela).
const fb = featureBlockedBody(FREE_STATE, 'cluster');
assert.equal(fb.statusCode, 402);
assert.equal(fb.code, 'PLAN_LIMIT');
assert.equal(fb.upgradeTo, 'Business');
assert.equal(featureBlockedBody(FREE_STATE, 'mcp').upgradeTo, 'Pro');
const lb = limitBlockedBody(FREE_STATE, 'maxServers', 1);
assert.equal(lb.max, 1);
assert.match(lb.message, /até 1 servidor\b/);
assert.match(lb.message, /nada do que já existe é desligado/);
if (ok.ok) assert.equal(limitBlockedBody(ok.state, 'maxUsers', 3).upgradeTo, 'Business');

// VELIX_CLOUD_PUBLIC_KEY com \n escapado (vindo de .env) vira PEM de verdade.
assert.ok(cloudPublicKeys(GO_PUB.replace(/\n/g, '\\n')).includes(GO_PUB.trim()));
assert.deepEqual(cloudPublicKeys(''), cloudPublicKeys(undefined));

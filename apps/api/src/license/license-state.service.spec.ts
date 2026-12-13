/**
 * Self-check do LicenseStateService (cache, bloqueio só de adicionar):
 *   npx ts-node src/license/license-state.service.spec.ts
 */
import assert from 'node:assert';
import { createHash } from 'crypto';
import { HttpException } from '@nestjs/common';
import { generateKeyPairPem, signFrameForTest } from '../control/control-signature.util';

process.env.JWT_SECRET = 'segredo-de-teste';
const instanceId = createHash('sha256').update('segredo-de-teste').digest('hex').slice(0, 32);
const keys = generateKeyPairPem();
process.env.VELIX_CLOUD_PUBLIC_KEY = keys.publicKeyPem;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { LicenseStateService } = require('./license-state.service') as typeof import('./license-state.service');

function fakePrisma(counts: { servers: number; users: number }) {
  const settings = new Map<string, string>();
  return {
    settings,
    counts,
    setting: {
      findUnique: async ({ where }: { where: { key: string } }) => (settings.has(where.key) ? { key: where.key, value: settings.get(where.key)! } : null),
      upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
        settings.set(where.key, create.value);
      },
    },
    server: { count: async () => counts.servers },
    user: { count: async () => counts.users },
  };
}

const block = (over: Record<string, unknown>) =>
  signFrameForTest({ instanceId, plan: 'pro', planName: 'Pro', status: 'active', limits: { maxServers: 5, maxUsers: 3 }, features: ['mcp'], issuedAt: '2026-10-19T12:00:00.000Z', ...over }, keys.privateKeyPem);

async function blocked(fn: () => unknown): Promise<Record<string, unknown> | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    assert.ok(err instanceof HttpException, `esperava HttpException, veio ${err}`);
    assert.equal(err.getStatus(), 402);
    return err.getResponse() as Record<string, unknown>;
  }
}

(async () => {
  // Nunca recebeu licença verificada (chave do Cloud ainda não fixada): mostra
  // Grátis, mas não bloqueia nada — rede de segurança da implantação.
  const prisma = fakePrisma({ servers: 3, users: 1 });
  const svc = new LicenseStateService(prisma as never);
  await svc.onModuleInit();
  assert.equal(svc.get().plan, 'free');
  assert.equal(svc.isVerified(), false);
  assert.equal(await blocked(() => svc.assertCanAdd('maxServers')), null);
  assert.equal(await blocked(() => svc.assertFeature('cluster')), null);
  // Bloco que não confere também não liga o bloqueio.
  assert.equal(await svc.apply({ instanceId, plan: 'free', issuedAt: '2026-10-19T00:00:00.000Z', sig: 'x' }), false);
  assert.equal(await blocked(() => svc.assertFeature('cluster')), null);

  // Chega o Pro assinado: libera e grava o cache.
  assert.equal(await svc.apply(block({})), true);
  assert.equal(svc.get().plan, 'pro');
  assert.equal(await blocked(() => svc.assertCanAdd('maxServers')), null);
  assert.equal(await blocked(() => svc.assertFeature('mcp')), null);
  assert.ok(await blocked(() => svc.assertFeature('cluster')));
  assert.ok(prisma.settings.get('license.state')?.includes('"plan":"pro"'));

  // Reinício sem Cloud: o cache vale (nunca rebaixa por falta de sinal).
  const svc2 = new LicenseStateService(prisma as never);
  await svc2.onModuleInit();
  assert.equal(svc2.get().plan, 'pro');
  assert.equal(await svc2.apply(undefined), false);
  assert.equal(svc2.get().plan, 'pro');

  // Bloco forjado ou antigo não mexe no plano.
  assert.equal(await svc2.apply({ ...block({ issuedAt: '2026-10-20T00:00:00.000Z' }), plan: 'business' }), false);
  assert.equal(svc2.rejectReason(), 'assinatura inválida');
  assert.equal(await svc2.apply(block({ plan: 'free', issuedAt: '2026-10-18T00:00:00.000Z' })), false);
  assert.equal(svc2.get().plan, 'pro');

  // No limite do Pro (5): o sexto é bloqueado, os 5 continuam lá.
  prisma.counts.servers = 5;
  assert.equal((await blocked(() => svc2.assertCanAdd('maxServers')))?.upgradeTo, 'Business');

  // Rebaixado pelo Cloud (assinado, mais novo): só bloqueia adicionar.
  assert.equal(await svc2.apply(block({ plan: 'free', planName: 'Grátis', status: 'free', limits: { maxServers: 1, maxUsers: 1 }, features: [], issuedAt: '2026-10-21T00:00:00.000Z' })), true);
  assert.equal(svc2.get().plan, 'free');
  assert.deepEqual(await svc2.usage(), { maxServers: 5, maxUsers: 1 });
  // Acima do limite depois de verificada: tudo fica, só não adiciona.
  const b = await blocked(() => svc2.assertCanAdd('maxServers'));
  assert.equal(b?.code, 'PLAN_LIMIT');
  assert.equal(b?.current, 5);
  assert.ok(await blocked(() => svc2.assertFeature('mcp')));

  // Business: ilimitado.
  await svc2.apply(block({ plan: 'business', limits: { maxServers: null, maxUsers: null }, features: ['cluster'], issuedAt: '2026-10-22T00:00:00.000Z' }));
  prisma.counts.servers = 500;
  assert.equal(await blocked(() => svc2.assertCanAdd('maxServers')), null);
  assert.equal(await blocked(() => svc2.assertFeature('cluster')), null);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

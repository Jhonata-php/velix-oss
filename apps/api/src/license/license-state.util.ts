import { canonicalJson } from '../control/frame';
import { verifyFrameSig } from '../control/control-signature.util';

/**
 * Plano e direitos desta instalação, como o Velix Cloud manda no check-in
 * (bloco `license`, assinado — ver internal/license no velix-admin e o spec
 * 2026-10-19-planos-limites-pagamento-design.md). Regra de ouro: isso só
 * decide se dá pra ADICIONAR algo; nada que já roda é desligado por licença.
 */

export const LICENSE_FEATURES = ['offsite_backup', 'alert_channels', 'mcp', 'cluster'] as const;
export type LicenseFeature = (typeof LICENSE_FEATURES)[number];

export const LIMIT_KEYS = ['maxServers', 'maxUsers'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export type LicenseStatus = 'free' | 'active' | 'trialing' | 'past_due' | 'canceled';
const STATUSES: LicenseStatus[] = ['free', 'active', 'trialing', 'past_due', 'canceled'];

export interface LicenseState {
  plan: string;
  planName: string;
  status: LicenseStatus;
  /** null = ilimitado. */
  limits: Record<LimitKey, number | null>;
  features: LicenseFeature[];
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  currentPeriodEnd: string | null;
  /** Quando o Cloud emitiu — null só no Grátis embutido (nunca recebeu licença). */
  issuedAt: string | null;
}

/** Sem licença recebida (instalação nova, sem Cloud): Grátis. */
export const FREE_STATE: LicenseState = Object.freeze({
  plan: 'free',
  planName: 'Grátis',
  status: 'free',
  limits: { maxServers: 1, maxUsers: 1 },
  features: [],
  trialEndsAt: null,
  graceEndsAt: null,
  currentPeriodEnd: null,
  issuedAt: null,
}) as LicenseState;

/**
 * Chave pública do Velix Cloud oficial (CONTROL_SIGNING_KEY do velix-admin em
 * velix.needbr.com). Fixada aqui de propósito: a chave que chega no `welcome`
 * do canal de controle não pode autenticar a si mesma. Lista pra permitir
 * rotação (a nova entra numa versão antes de o Cloud trocar).
 * VELIX_CLOUD_PUBLIC_KEY acrescenta uma (velix-admin próprio / teste).
 */
export const CLOUD_PUBLIC_KEYS: string[] = [];

export function cloudPublicKeys(env: string | undefined = process.env.VELIX_CLOUD_PUBLIC_KEY): string[] {
  const extra = (env ?? '').replace(/\\n/g, '\n').trim();
  return extra ? [...CLOUD_PUBLIC_KEYS, extra] : CLOUD_PUBLIC_KEYS;
}

const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isoOrNull = (v: unknown) => (isIso(v) ? v : null);

export type VerifyResult = { ok: true; state: LicenseState } | { ok: false; reason: string };

/**
 * Confere o bloco do check-in: assinatura com uma das chaves fixadas, mesma
 * instalação e emitido depois do que já temos (não aceita licença antiga
 * reapresentada). Campos desconhecidos são ignorados; recurso desconhecido
 * (de versão nova do Cloud) também.
 */
export function verifyLicenseBlock(
  block: unknown,
  opts: { publicKeys: string[]; instanceId: string; lastIssuedAt: string | null },
): VerifyResult {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return { ok: false, reason: 'sem bloco de licença' };
  const b = block as Record<string, unknown> & { sig?: string };
  if (!opts.publicKeys.length) return { ok: false, reason: 'nenhuma chave pública do Velix Cloud configurada' };
  if (!opts.publicKeys.some((k) => verifyFrameSig(b, k))) return { ok: false, reason: 'assinatura inválida' };
  if (b.instanceId !== opts.instanceId) return { ok: false, reason: 'licença de outra instalação' };
  if (!isIso(b.issuedAt)) return { ok: false, reason: 'data de emissão inválida' };
  if (opts.lastIssuedAt && Date.parse(b.issuedAt) <= Date.parse(opts.lastIssuedAt)) return { ok: false, reason: 'licença mais antiga que a guardada' };
  if (typeof b.plan !== 'string' || !b.plan) return { ok: false, reason: 'plano ausente' };

  const rawLimits = (b.limits && typeof b.limits === 'object' ? b.limits : {}) as Record<string, unknown>;
  const limits = {} as Record<LimitKey, number | null>;
  for (const k of LIMIT_KEYS) {
    const v = rawLimits[k];
    limits[k] = typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
  }
  const features = (Array.isArray(b.features) ? b.features : []).filter((f): f is LicenseFeature =>
    (LICENSE_FEATURES as readonly unknown[]).includes(f),
  );

  return {
    ok: true,
    state: {
      plan: b.plan,
      planName: typeof b.planName === 'string' && b.planName ? b.planName : b.plan,
      status: STATUSES.includes(b.status as LicenseStatus) ? (b.status as LicenseStatus) : 'active',
      limits,
      features,
      trialEndsAt: isoOrNull(b.trialEndsAt),
      graceEndsAt: isoOrNull(b.graceEndsAt),
      currentPeriodEnd: isoOrNull(b.currentPeriodEnd),
      issuedAt: b.issuedAt,
    },
  };
}

/** Lê o cache gravado (JSON de LicenseState); qualquer coisa estranha vira Grátis. */
export function parseCachedState(raw: string | null | undefined): LicenseState {
  if (!raw) return FREE_STATE;
  try {
    const s = JSON.parse(raw) as LicenseState;
    if (!s || typeof s.plan !== 'string' || !s.limits || !Array.isArray(s.features)) return FREE_STATE;
    return s;
  } catch {
    return FREE_STATE;
  }
}

export function hasFeature(state: LicenseState, feature: LicenseFeature): boolean {
  return state.features.includes(feature);
}

/** Dá pra ter mais um? `current` é quanto já existe. */
export function canAdd(state: LicenseState, key: LimitKey, current: number): boolean {
  const max = state.limits[key];
  return max == null || current < max;
}

/** Qual plano libera o recurso / comporta mais um — pro texto "Disponível no X". */
export function upgradeTarget(feature: LicenseFeature | null): 'Pro' | 'Business' {
  return feature === 'cluster' ? 'Business' : 'Pro';
}

export const FEATURE_LABELS: Record<LicenseFeature, string> = {
  offsite_backup: 'Backup fora do servidor',
  alert_channels: 'Alertas por canal',
  mcp: 'Assistentes de IA (MCP)',
  cluster: 'Cluster com failover automático',
};

export const LIMIT_LABELS: Record<LimitKey, { one: string; many: string }> = {
  maxServers: { one: 'servidor', many: 'servidores' },
  maxUsers: { one: 'usuário', many: 'usuários' },
};

/** Corpo do 402 que a tela transforma em cartão de upgrade (não em erro vermelho). */
export interface PlanLimitBody {
  statusCode: 402;
  code: 'PLAN_LIMIT';
  message: string;
  plan: string;
  planName: string;
  upgradeTo: 'Pro' | 'Business';
  feature?: LicenseFeature;
  limit?: LimitKey;
  current?: number;
  max?: number;
}

export function featureBlockedBody(state: LicenseState, feature: LicenseFeature): PlanLimitBody {
  const upgradeTo = upgradeTarget(feature);
  return {
    statusCode: 402,
    code: 'PLAN_LIMIT',
    message: `${FEATURE_LABELS[feature]} faz parte do plano ${upgradeTo}. O que você já tem continua funcionando.`,
    plan: state.plan,
    planName: state.planName,
    upgradeTo,
    feature,
  };
}

export function limitBlockedBody(state: LicenseState, limit: LimitKey, current: number): PlanLimitBody {
  const max = state.limits[limit] ?? 0;
  const l = LIMIT_LABELS[limit];
  const upgradeTo = state.plan === 'pro' ? 'Business' : 'Pro';
  return {
    statusCode: 402,
    code: 'PLAN_LIMIT',
    message: `O plano ${state.planName} vai até ${max} ${max === 1 ? l.one : l.many}. Para adicionar mais, mude para o ${upgradeTo} — nada do que já existe é desligado.`,
    plan: state.plan,
    planName: state.planName,
    upgradeTo,
    limit,
    current,
    max,
  };
}

/** Pra testes e pra ver no log o que foi assinado. */
export function licenseCanonical(block: Record<string, unknown>): string {
  const { sig: _sig, ...rest } = block;
  return canonicalJson(rest);
}

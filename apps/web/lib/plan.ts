'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from './api';

/**
 * Plano desta instalação (GET /license/plan) — mesmas chaves do
 * license-state.util da API e do velix-admin. Licença só bloqueia ADICIONAR;
 * os textos daqui sempre deixam claro que nada que já roda é desligado.
 */

export type LimitKey = 'maxServers' | 'maxUsers';
export type FeatureKey = 'offsite_backup' | 'alert_channels' | 'mcp' | 'cluster';
export type PlanStatus = 'free' | 'active' | 'trialing' | 'past_due' | 'canceled';

export interface PlanInfo {
  plan: string;
  planName: string;
  status: PlanStatus;
  limits: Record<LimitKey, number | null>;
  features: FeatureKey[];
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  currentPeriodEnd: string | null;
  issuedAt: string | null;
  usage: Record<LimitKey, number>;
  connected: boolean;
  /** Já recebeu licença conferida do Cloud? Antes disso nada é bloqueado. */
  verified: boolean;
  rejectReason: string | null;
  pricingUrl: string;
  accountUrl: string;
}

/** Corpo do 402 da API quando algo não cabe no plano. */
export interface PlanLimitError {
  code: 'PLAN_LIMIT';
  message: string;
  plan: string;
  planName: string;
  upgradeTo: 'Pro' | 'Business';
  feature?: FeatureKey;
  limit?: LimitKey;
  current?: number;
  max?: number;
}

export const PLAN_LIMIT_EVENT = 'velix:plan-limit';

export const LIMITS: { key: LimitKey; label: string; one: string; many: string }[] = [
  { key: 'maxServers', label: 'Servidores', one: 'servidor', many: 'servidores' },
  { key: 'maxUsers', label: 'Usuários', one: 'usuário', many: 'usuários' },
];

export const FEATURES: { key: FeatureKey; label: string; hint: string; plan: 'Pro' | 'Business' }[] = [
  { key: 'offsite_backup', label: 'Backup fora do servidor', hint: 'S3, SFTP e FTP', plan: 'Pro' },
  { key: 'alert_channels', label: 'Alertas por canal', hint: 'Telegram, Discord e webhook', plan: 'Pro' },
  { key: 'mcp', label: 'Assistentes de IA (MCP)', hint: 'Claude, ChatGPT e outros', plan: 'Pro' },
  { key: 'cluster', label: 'Cluster com failover automático', hint: 'O outro servidor assume sozinho', plan: 'Business' },
];

/** O que cada plano pago traz — pro cartão de upgrade. */
export const UPGRADE_PITCH: Record<'Pro' | 'Business', string[]> = {
  Pro: ['Até 5 servidores e 3 usuários', 'Backup fora do servidor', 'Alertas por Telegram, Discord e webhook', 'Assistentes de IA (MCP)'],
  Business: ['Servidores e usuários ilimitados', 'Cluster com failover automático', 'Tudo do Pro', 'Suporte prioritário'],
};

export const STATUS_LABEL: Record<PlanStatus, string> = {
  free: 'Grátis',
  active: 'Ativo',
  trialing: 'Em teste',
  past_due: 'Pagamento pendente',
  canceled: 'Cancelado',
};

export function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
}

/** 0..1 do uso; null quando ilimitado. */
export function usageRatio(info: Pick<PlanInfo, 'limits' | 'usage'>, key: LimitKey): number | null {
  const max = info.limits[key];
  if (max == null) return null;
  if (max === 0) return 1;
  return info.usage[key] / max;
}

/**
 * Aviso que vale a faixa no topo, ou null. Grátis não ganha faixa de uso (1 de
 * 1 é o normal dele, seria uma faixa eterna); só os pagos, a partir de 80%.
 */
export function bannerFor(info: PlanInfo): { key: string; tone: 'amber' | 'indigo'; title: string; text: string } | null {
  if (info.status === 'past_due') {
    const d = daysUntil(info.graceEndsAt);
    return {
      key: `past_due:${info.graceEndsAt ?? ''}`,
      tone: 'amber',
      title: 'Pagamento do plano pendente',
      text: `Regularize${d != null ? ` em até ${d} ${d === 1 ? 'dia' : 'dias'}` : ''} para continuar no ${info.planName}. Nada foi desligado.`,
    };
  }
  if (info.status === 'trialing') {
    const d = daysUntil(info.trialEndsAt);
    if (d != null && d <= 3) {
      return {
        key: `trial:${info.trialEndsAt}`,
        tone: 'indigo',
        title: d === 0 ? 'Seu teste termina hoje' : `Faltam ${d} ${d === 1 ? 'dia' : 'dias'} de teste do ${info.planName}`,
        text: 'Assine para continuar adicionando. Se não assinar, tudo o que você já tem segue funcionando.',
      };
    }
  }
  if (info.plan !== 'free') {
    for (const l of LIMITS) {
      const r = usageRatio(info, l.key);
      if (r != null && r >= 0.8) {
        const max = info.limits[l.key]!;
        return {
          key: `usage:${l.key}:${max}`,
          tone: 'indigo',
          title: r >= 1 ? `Você chegou ao limite de ${l.many} do ${info.planName}` : `Você está usando ${info.usage[l.key]} de ${max} ${l.many}`,
          text: 'Para ter mais, mude de plano. O que já existe continua funcionando.',
        };
      }
    }
  }
  return null;
}

/** Plano atual; recarrega quando algo dispara `velix:plan-changed`. */
export function usePlan() {
  const [info, setInfo] = useState<PlanInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      apiFetch<PlanInfo>('/license/plan')
        .then((i) => alive && (setInfo(i), setError(null)))
        .catch((e) => alive && setError(e instanceof Error ? e.message : 'Falha ao carregar o plano'));
    load();
    window.addEventListener('velix:plan-changed', load);
    return () => {
      alive = false;
      window.removeEventListener('velix:plan-changed', load);
    };
  }, []);
  return { info, error };
}

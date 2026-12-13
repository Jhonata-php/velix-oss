'use client';

import { FEATURES, LIMITS, STATUS_LABEL, daysUntil, usageRatio, usePlan, type PlanInfo } from '@/lib/plan';
import { fmtDate } from '@/lib/time';
import { Alert } from './Alert';
import { SettingsSkeleton } from './SettingsSection';
import { IconCheck, IconExternalLink, IconLock, IconZap } from './icons';

const PLAN_GRADIENT: Record<string, string> = {
  free: 'from-slate-600 via-slate-700 to-slate-800',
  pro: 'from-indigo-500 via-indigo-600 to-violet-600',
  business: 'from-violet-600 via-fuchsia-600 to-rose-500',
};

function statusLine(info: PlanInfo): string {
  if (info.status === 'trialing') {
    const d = daysUntil(info.trialEndsAt);
    return d == null ? 'Período de teste' : d === 0 ? 'Teste termina hoje' : `Teste — faltam ${d} ${d === 1 ? 'dia' : 'dias'}`;
  }
  if (info.status === 'past_due') {
    return info.graceEndsAt ? `Pagamento pendente — regularize até ${fmtDate(info.graceEndsAt)}` : 'Pagamento pendente';
  }
  if (info.status === 'canceled') return info.currentPeriodEnd ? `Cancelado — vale até ${fmtDate(info.currentPeriodEnd)}` : 'Cancelado';
  if (info.status === 'active' && info.currentPeriodEnd) return `Renova em ${fmtDate(info.currentPeriodEnd)}`;
  return info.plan === 'free' ? 'Para sempre, sem cartão' : STATUS_LABEL[info.status];
}

function UsageBar({ label, used, max, calm }: { label: string; used: number; max: number | null; calm?: boolean }) {
  const ratio = max == null ? null : max === 0 ? 1 : Math.min(1, used / max);
  // No Grátis, 1 de 1 é o normal — não pinta de alerta.
  const tone = ratio == null ? 'bg-emerald-500' : calm && ratio <= 1 ? 'bg-indigo-500' : ratio >= 1 ? 'bg-amber-500' : ratio >= 0.8 ? 'bg-amber-400' : 'bg-indigo-500';
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-slate-700 dark:text-slate-200">{label}</span>
        <span className="tabular-nums text-slate-500 dark:text-slate-400">
          {used} {max == null ? <span className="text-xs">· ilimitado</span> : `de ${max}`}
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
        <div className={`h-full rounded-full transition-all duration-700 ${tone}`} style={{ width: `${ratio == null ? 100 : Math.max(4, ratio * 100)}%`, opacity: ratio == null ? 0.35 : 1 }} />
      </div>
    </div>
  );
}

/**
 * "Plano e licença": plano em vigor, uso contra o limite, recursos liberados
 * e os caminhos pra mudar de plano / ver faturas (no Velix Cloud).
 */
export function PlanCard() {
  const { info, error } = usePlan();

  if (error) return <Alert variant="error">{error}</Alert>;
  if (!info) {
    return (
      <section className="settings-card p-5">
        <SettingsSkeleton rows={3} />
      </section>
    );
  }

  const overLimit = LIMITS.some((l) => (usageRatio(info, l.key) ?? 0) > 1);
  const top = info.plan === 'business';
  const nextPlan = info.plan === 'free' ? 'Pro' : 'Business';

  return (
    <section className="settings-card overflow-hidden">
      <div className={`relative bg-gradient-to-br ${PLAN_GRADIENT[info.plan] ?? PLAN_GRADIENT.pro} px-5 py-6 text-white sm:px-6`}>
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-white/10 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute bottom-0 right-24 h-24 w-24 rounded-full bg-white/5 blur-2xl" aria-hidden />
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-white/70">Seu plano</p>
            <p className="mt-1 text-3xl font-bold tracking-tight">{info.planName}</p>
            <p className="mt-1 text-sm text-white/80">{statusLine(info)}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!top && (
              <a href={info.pricingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-indigo-700 shadow-sm transition hover:bg-white/90">
                <IconZap className="h-4 w-4" aria-hidden />
                {info.plan === 'free' ? 'Fazer upgrade' : `Mudar para o ${nextPlan}`}
              </a>
            )}
            {info.plan !== 'free' && (
              <a href={info.accountUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-4 py-2 text-sm font-medium text-white ring-1 ring-white/25 transition hover:bg-white/25">
                Assinatura e faturas
                <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-6 p-5 sm:p-6 md:grid-cols-2">
        <div className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Uso</h3>
          {LIMITS.map((l) => (
            <UsageBar key={l.key} label={l.label} used={info.usage[l.key]} max={info.limits[l.key]} calm={info.plan === 'free'} />
          ))}
          {overLimit && (
            <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
              Você tem mais do que o plano permite — tudo continua funcionando, só não dá para adicionar mais.
            </p>
          )}
        </div>

        <div>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Recursos</h3>
          <ul className="space-y-2.5">
            {FEATURES.map((f) => {
              const on = info.features.includes(f.key);
              return (
                <li key={f.key} className="flex items-start gap-2.5">
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                      on ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-slate-100 text-slate-400 dark:bg-white/[0.06] dark:text-slate-500'
                    }`}
                  >
                    {on ? <IconCheck className="h-3 w-3" aria-hidden /> : <IconLock className="h-3 w-3" aria-hidden />}
                  </span>
                  <span className="min-w-0">
                    <span className={`block text-sm ${on ? 'font-medium text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>{f.label}</span>
                    <span className="block text-xs text-slate-400">{on ? f.hint : `No plano ${f.plan}`}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {(!info.connected || !info.verified || info.rejectReason) && (
        <div className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400 sm:px-6">
          {!info.connected
            ? 'Esta instalação ainda não fala com o Velix Cloud. Enquanto o plano não for confirmado, nada é bloqueado.'
            : !info.verified
              ? 'O plano ainda não foi confirmado pelo Velix Cloud. Enquanto isso, nada é bloqueado.'
              : `O último aviso do Velix Cloud não foi aceito (${info.rejectReason}). O plano acima continua valendo.`}
        </div>
      )}
    </section>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { FEATURES, LIMITS, PLAN_LIMIT_EVENT, UPGRADE_PITCH, type PlanLimitError } from '@/lib/plan';
import { IconCheck, IconLock, IconX } from './icons';

/**
 * Cartão "Disponível no Pro/Business" — aparece em qualquer tela quando a API
 * responde 402 PLAN_LIMIT (lib/api.ts dispara o evento). Montado uma vez no
 * layout. Nunca é um erro vermelho: é um convite, e sempre lembra que nada do
 * que já existe foi ou será desligado.
 */
export function PlanLimitDialog() {
  const [limit, setLimit] = useState<PlanLimitError | null>(null);
  const [pricingUrl, setPricingUrl] = useState<string | null>(null);

  useEffect(() => {
    const onLimit = (e: Event) => {
      setLimit((e as CustomEvent<PlanLimitError>).detail);
      apiFetch<{ pricingUrl: string }>('/license/plan')
        .then((p) => setPricingUrl(p.pricingUrl))
        .catch(() => undefined);
    };
    window.addEventListener(PLAN_LIMIT_EVENT, onLimit);
    return () => window.removeEventListener(PLAN_LIMIT_EVENT, onLimit);
  }, []);

  useEffect(() => {
    if (!limit) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setLimit(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [limit]);

  if (!limit) return null;

  const feature = FEATURES.find((f) => f.key === limit.feature);
  const lim = LIMITS.find((l) => l.key === limit.limit);
  const title = feature
    ? `${feature.label} faz parte do ${limit.upgradeTo}`
    : `Seu plano ${limit.planName} vai até ${limit.max} ${limit.max === 1 ? lim?.one : lim?.many}`;
  const lead = feature
    ? `${feature.hint}. Mude de plano para liberar.`
    : `Você já tem ${limit.current}. Para adicionar mais, mude para o ${limit.upgradeTo}.`;

  return (
    <div className="overlay-fade fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-md" onClick={() => setLimit(null)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-limit-title"
        onClick={(e) => e.stopPropagation()}
        className="modal-pop card relative w-full max-w-md overflow-hidden p-0"
      >
        <div className="relative bg-gradient-to-br from-indigo-500 via-indigo-600 to-violet-600 px-6 pb-6 pt-7 text-white">
          <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" aria-hidden />
          <button onClick={() => setLimit(null)} aria-label="Fechar" className="absolute right-3 top-3 rounded-lg p-1.5 text-white/70 transition hover:bg-white/10 hover:text-white">
            <IconX className="h-4 w-4" />
          </button>
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/25">
            <IconLock className="h-5 w-5" aria-hidden />
          </span>
          <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-white/70">Plano {limit.upgradeTo}</p>
          <h2 id="plan-limit-title" className="mt-1 text-lg font-semibold leading-snug">
            {title}
          </h2>
          <p className="mt-1.5 text-sm text-white/80">{lead}</p>
        </div>

        <div className="space-y-4 px-6 py-5">
          <ul className="space-y-2">
            {UPGRADE_PITCH[limit.upgradeTo].map((item) => (
              <li key={item} className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-200">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <IconCheck className="h-3 w-3" aria-hidden />
                </span>
                {item}
              </li>
            ))}
          </ul>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
            Nada do que você já tem foi desligado — o limite só vale para adicionar coisas novas.
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <button onClick={() => setLimit(null)} className="btn-ghost flex-1 px-4 py-2.5 text-sm">
              Agora não
            </button>
            <a
              href={pricingUrl ?? '#'}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setLimit(null)}
              className="btn-primary flex-1 px-4 py-2.5 text-center text-sm"
            >
              Conhecer o {limit.upgradeTo}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

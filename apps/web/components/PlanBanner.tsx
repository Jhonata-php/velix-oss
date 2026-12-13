'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { bannerFor, usePlan } from '@/lib/plan';
import { IconAlertTriangle, IconX, IconZap } from './icons';

const DISMISS_PREFIX = 'velix.planBanner.';
const DISMISS_MS = 7 * 86_400_000;

function dismissedRecently(key: string): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_PREFIX + key));
    return Number.isFinite(at) && Date.now() - at < DISMISS_MS;
  } catch {
    return false;
  }
}

/**
 * Faixa discreta no topo: pagamento pendente, teste acabando ou perto do
 * limite. Fecha por 7 dias (por navegador); some sozinha quando o motivo some.
 */
export function PlanBanner() {
  const { info } = usePlan();
  const [hidden, setHidden] = useState<string | null>(null);
  const banner = info ? bannerFor(info) : null;

  useEffect(() => {
    if (banner && dismissedRecently(banner.key)) setHidden(banner.key);
  }, [banner?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!banner || hidden === banner.key) return null;

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_PREFIX + banner!.key, String(Date.now()));
    } catch {
      /* sem storage: fecha só nesta visita */
    }
    setHidden(banner!.key);
  }

  const amber = banner.tone === 'amber';
  return (
    <div
      className={`mb-4 flex items-center gap-3 rounded-xl border p-3 pr-2 sm:p-4 sm:pr-3 ${
        amber ? 'border-amber-300/60 bg-amber-50 dark:border-amber-700/50 dark:bg-amber-900/15' : 'border-indigo-200/70 bg-indigo-50/70 dark:border-indigo-500/25 dark:bg-indigo-500/[0.08]'
      }`}
    >
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
          amber ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
        }`}
      >
        {amber ? <IconAlertTriangle className="h-4 w-4" /> : <IconZap className="h-4 w-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-semibold ${amber ? 'text-amber-900 dark:text-amber-200' : 'text-slate-900 dark:text-white'}`}>{banner.title}</p>
        <p className={`text-xs ${amber ? 'text-amber-800/80 dark:text-amber-300/70' : 'text-slate-500 dark:text-slate-400'}`}>{banner.text}</p>
      </div>
      <Link href="/settings?tab=license" className="btn-primary hidden shrink-0 px-3 py-1.5 text-xs sm:inline-flex">
        Ver plano
      </Link>
      <button onClick={dismiss} aria-label="Fechar aviso por 7 dias" className="icon-btn shrink-0 p-1.5">
        <IconX className="h-4 w-4" />
      </button>
    </div>
  );
}

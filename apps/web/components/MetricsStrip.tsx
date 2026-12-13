'use client';

import { Sparkline } from './Sparkline';

export interface StripMetric {
  label: string;
  value: string;
  /** Linha pequena abaixo do valor (ex.: "3,3 / 11,9 GB"). */
  detail?: string | null;
  /** Série recente pro mini-gráfico; vazia = linha tracejada de "sem dados". */
  data?: number[];
  tone?: 'violet' | 'amber' | 'teal' | 'sky' | 'rose';
  /** Percentual de uso — colore o valor (âmbar ≥ 75, vermelho ≥ 90). */
  percent?: number | null;
}

const TONE: Record<NonNullable<StripMetric['tone']>, string> = {
  violet: 'text-violet-500 dark:text-violet-400',
  amber: 'text-amber-500 dark:text-amber-400',
  teal: 'text-teal-500 dark:text-teal-400',
  sky: 'text-sky-500 dark:text-sky-400',
  rose: 'text-rose-500 dark:text-rose-400',
};

function valueColor(p?: number | null) {
  if (p == null) return 'text-slate-900 dark:text-white';
  if (p >= 90) return 'text-red-600 dark:text-red-400';
  if (p >= 75) return 'text-amber-600 dark:text-amber-400';
  return 'text-slate-900 dark:text-white';
}

/**
 * Faixa única de métricas (estilo EasyPanel): um cartão dividido em colunas
 * de MESMA altura, cada uma com rótulo, valor, detalhe e um mini-gráfico
 * alinhado no rodapé. Antes eram cartões soltos, cada um de uma altura
 * (os com gráfico cresciam, os sem gráfico não) — parecia bagunçado.
 */
export function MetricsStrip({ items, className = '' }: { items: StripMetric[]; className?: string }) {
  const cols = items.length;
  return (
    <div
      className={`card grid grid-cols-2 divide-slate-200 overflow-hidden dark:divide-slate-800 sm:divide-x ${
        cols >= 5 ? 'lg:grid-cols-5' : cols === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
      } ${className}`}
    >
      {items.map((m, i) => (
        <div
          key={m.label}
          className={`flex min-w-0 flex-col px-4 pb-3 pt-3.5 ${
            // no celular (2 colunas) a divisão vira linhas: borda em cima a partir da 2ª linha
            i >= 2 ? 'border-t border-slate-200 dark:border-slate-800 lg:border-t-0' : ''
          } ${i % 2 === 1 ? 'border-l border-slate-200 dark:border-slate-800 sm:border-l-0' : ''}`}
        >
          <span className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">{m.label}</span>
          <span className={`mt-1 truncate text-lg font-semibold tabular-nums tracking-tight ${valueColor(m.percent)}`}>{m.value}</span>
          <span className="truncate text-[11px] text-slate-400">{m.detail || ' '}</span>
          <div className="mt-2 h-9">
            {m.data && m.data.length > 1 ? (
              <Sparkline data={m.data} className={`h-9 w-full ${TONE[m.tone ?? 'violet']}`} />
            ) : (
              <div className="flex h-full items-end">
                <div className="w-full border-t border-dashed border-slate-200 dark:border-slate-800" />
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

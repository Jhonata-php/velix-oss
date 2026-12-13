'use client';

import { useState } from 'react';

export interface UptimeDay {
  day: string;
  percent: number | null;
}

function tone(p: number | null) {
  if (p == null) return 'bg-slate-200 dark:bg-slate-800';
  if (p >= 99.5) return 'bg-emerald-500';
  if (p >= 95) return 'bg-amber-400';
  return 'bg-red-500';
}

function fmtDay(day: string) {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}

export function formatUptime(p: number | null) {
  return p == null ? '—' : `${p.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
}

/** Uma barrinha por dia (verde ≥ 99,5%, âmbar ≥ 95%, vermelho abaixo, cinza
 * sem dados) — o padrão das páginas de status conhecidas. Passando o mouse,
 * mostra a data e o % daquele dia. */
export function UptimeBars({
  days,
  className = 'h-7',
  mobileDays,
}: {
  days: UptimeDay[];
  className?: string;
  /** No celular, mostra só os últimos N dias (90 barras não cabem em 375 px). */
  mobileDays?: number;
}) {
  const hideBefore = mobileDays ? days.length - mobileDays : 0;
  const [hover, setHover] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const h = hover != null ? days[hover] : null;
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <div className={`flex items-stretch gap-[2px] ${className}`}>
        {days.map((d, i) => (
          <span
            key={d.day}
            onMouseEnter={(e) => {
              const el = e.currentTarget;
              const parent = el.parentElement!;
              setLeft(((el.offsetLeft + el.offsetWidth / 2) / parent.clientWidth) * 100);
              setHover(i);
            }}
            aria-label={`${fmtDay(d.day)}: ${d.percent == null ? 'sem dados' : `${formatUptime(d.percent)} no ar`}`}
            className={`min-w-[2px] flex-1 rounded-[3px] transition-opacity ${i < hideBefore ? 'hidden sm:block' : ''} ${tone(d.percent)} ${hover != null && hover !== i ? 'opacity-60' : ''}`}
          />
        ))}
      </div>
      {h && hover != null && (
        <div
          className="pointer-events-none absolute bottom-full z-10 mb-2 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1.5 text-[11px] text-white shadow-lg dark:bg-slate-700"
          style={{ left: `${Math.min(85, Math.max(15, left))}%` }}
        >
          <span className="font-medium">{fmtDay(h.day)}</span>
          <span className="ml-1.5 text-slate-300">{h.percent == null ? 'sem dados' : `${formatUptime(h.percent)} no ar`}</span>
        </div>
      )}
    </div>
  );
}

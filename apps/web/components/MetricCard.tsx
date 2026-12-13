import type { ReactNode } from 'react';
import { IconTrend } from './icons';

export function MetricCard({
  icon,
  label,
  chipClassName = 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
  onClick,
  children,
}: {
  icon: ReactNode;
  label: string;
  chipClassName?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={`card flex min-w-0 flex-col gap-2 p-3 sm:gap-2.5 sm:p-4 ${onClick ? 'card-hover cursor-pointer' : ''}`}
      onClick={onClick}
    >
      <div className="flex items-center gap-2">
        <span className={`hidden h-6 w-6 shrink-0 items-center justify-center rounded-md sm:flex ${chipClassName}`}>{icon}</span>
        <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[11px]">{label}</span>
      </div>
      {children}
    </div>
  );
}

export function MetricValue({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`truncate text-base font-bold tracking-tight sm:text-xl ${className}`}>{children}</p>;
}

/** Cor do valor quando ele representa um percentual de uso (memória/disco) —
 * mesmos limiares nos dois lugares que já mostram esse tipo de número, pra
 * não inventar uma escala nova por card. */
export function usageColor(percent: number): string {
  if (percent >= 90) return 'text-red-500 dark:text-red-400';
  if (percent >= 75) return 'text-amber-500 dark:text-amber-400';
  return '';
}

/** Seta de tendência comparando as duas últimas amostras do histórico —
 * `worseWhenRising` inverte o sentido "bom/ruim" pra métricas onde subir é
 * positivo (não há nenhuma hoje, mas evita reescrever o componente se
 * aparecer uma). Sem pelo menos 2 amostras, ou variação abaixo de 1 ponto
 * percentual, não mostra nada — ruído de amostragem não é tendência. */
export function MetricTrend({ history, worseWhenRising = true }: { history: number[]; worseWhenRising?: boolean }) {
  if (history.length < 2) return null;
  const delta = history[history.length - 1] - history[history.length - 2];
  if (Math.abs(delta) < 1) return null;

  const rising = delta > 0;
  const isWorse = rising === worseWhenRising;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium ${isWorse ? 'text-red-500 dark:text-red-400' : 'text-emerald-500 dark:text-emerald-400'}`}
    >
      <IconTrend className={`h-3 w-3 ${rising ? '' : '-scale-y-100'}`} />
      {Math.round(Math.abs(delta))}
    </span>
  );
}

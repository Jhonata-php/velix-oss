'use client';

import type { ComponentType, ReactNode } from 'react';
import { Skeleton } from './Skeleton';

export type Tone = 'indigo' | 'sky' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';

/** Classes inteiras (não montadas por template) pro Tailwind enxergar. */
export const TONE: Record<Tone, { soft: string; solid: string }> = {
  indigo: { soft: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400', solid: 'bg-indigo-500 text-white' },
  sky: { soft: 'bg-sky-500/10 text-sky-600 dark:text-sky-400', solid: 'bg-sky-500 text-white' },
  emerald: { soft: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400', solid: 'bg-emerald-500 text-white' },
  amber: { soft: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', solid: 'bg-amber-500 text-white' },
  rose: { soft: 'bg-rose-500/10 text-rose-600 dark:text-rose-400', solid: 'bg-rose-500 text-white' },
  violet: { soft: 'bg-violet-500/10 text-violet-600 dark:text-violet-400', solid: 'bg-violet-500 text-white' },
  slate: { soft: 'bg-slate-500/10 text-slate-600 dark:text-slate-300', solid: 'bg-slate-600 text-white' },
};

/**
 * Casca única dos blocos de Configurações: cabeçalho (ícone, título,
 * descrição, ações no canto), corpo e rodapé opcional com os botões de salvar.
 * `flush` deixa o corpo sem respiro lateral — pra listas de SettingsRow que
 * vão de borda a borda, no estilo dos Ajustes do iPhone.
 */
export function SettingsSection({
  icon: Icon,
  tone = 'indigo',
  title,
  description,
  badge,
  actions,
  footer,
  flush,
  children,
}: {
  icon?: ComponentType<{ className?: string }>;
  tone?: Tone;
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="settings-card">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-3 px-4 pt-4 sm:px-5 sm:pt-5">
        {Icon && (
          <span className={`icon-chip hidden rounded-xl sm:flex ${TONE[tone].soft}`}>
            <Icon className="h-[18px] w-[18px]" />
          </span>
        )}
        <div className="min-w-0 flex-1 basis-48">
          <h2 className="flex flex-wrap items-center gap-2 section-title">
            {title}
            {badge}
          </h2>
          {description && <p className="mt-1 text-[13px] leading-relaxed text-slate-500 dark:text-slate-400">{description}</p>}
        </div>
        {actions && <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">{actions}</div>}
      </header>
      {children == null || children === false ? (
        <div className="pb-4 sm:pb-5" />
      ) : flush ? (
        <div className="mt-4 divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">{children}</div>
      ) : (
        <div className="space-y-4 p-4 sm:p-5">{children}</div>
      )}
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-white/[0.02] sm:px-5">
          {footer}
        </div>
      )}
    </section>
  );
}

/** Linha de ajuste: título + descrição à esquerda, controle à direita (empilha no celular quando `stack`). */
export function SettingsRow({
  title,
  description,
  children,
  stack,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
}) {
  return (
    <div
      className={`flex gap-3 px-4 py-3.5 sm:px-5 ${stack ? 'flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-6' : 'items-center justify-between gap-4'}`}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{title}</p>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{description}</p>}
      </div>
      {children && <div className={`flex shrink-0 items-center gap-2 ${stack ? 'w-full sm:w-auto' : ''}`}>{children}</div>}
    </div>
  );
}

/** Interruptor estilo iOS. */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`focus-ring relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50 ${
        on ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
      }`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${on ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
    </button>
  );
}

/** Estado vazio dentro de uma seção (sem o card próprio do EmptyState). */
export function SettingsEmpty({ icon: Icon, title, description }: { icon?: ComponentType<{ className?: string }>; title: string; description?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center dark:border-slate-700">
      {Icon && (
        <span className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
          <Icon className="h-5 w-5" />
        </span>
      )}
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{title}</p>
      {description && <p className="max-w-sm text-xs leading-relaxed text-slate-500 dark:text-slate-400">{description}</p>}
    </div>
  );
}

/** Carregando: algumas linhas fantasma no lugar do "Carregando...". */
export function SettingsSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Carregando">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

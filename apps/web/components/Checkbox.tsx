'use client';

import type { ReactNode } from 'react';

/** Checkbox com cara própria (quadrado arredondado, preenche de indigo com
 * check animado) — o app inteiro usava só `<input type="checkbox">` cru até
 * aqui, sem nenhum estilo (contraste ruim, tamanho inconsistente com o resto
 * da UI). `peer` + SVG sobreposto em vez de `accent-color` porque
 * `accent-color` não dá controle sobre o tamanho/raio do quadrado nem sobre
 * a animação do check — só a cor. */
export function Checkbox({
  checked,
  onChange,
  label,
  hint,
  disabled,
  className = '',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={`flex cursor-pointer items-start gap-2.5 text-sm ${disabled ? 'cursor-not-allowed opacity-60' : ''} ${className}`}>
      <span className="relative mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="peer absolute inset-0 h-full w-full cursor-pointer appearance-none rounded-md border border-slate-300 bg-white transition checked:border-indigo-600 checked:bg-indigo-600 disabled:cursor-not-allowed dark:border-slate-600 dark:bg-slate-800 dark:checked:border-indigo-500 dark:checked:bg-indigo-500"
        />
        <svg viewBox="0 0 16 16" fill="none" className="pointer-events-none relative h-3 w-3 scale-75 text-white opacity-0 transition peer-checked:scale-100 peer-checked:opacity-100">
          <path d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">
        {label}
        {hint && <span className="ml-1 text-xs text-slate-400">{hint}</span>}
      </span>
    </label>
  );
}

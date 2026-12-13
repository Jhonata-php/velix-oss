'use client';

import type { ReactNode } from 'react';

export interface TabBarItem {
  key: string;
  label: string;
  icon?: ReactNode;
}

/**
 * Abas horizontais com sublinhado (estilo EasyPanel/Vercel) — no lugar do
 * menu vertical dentro da página, que somado ao menu lateral virava dois
 * menus lado a lado. Rola na horizontal quando não cabe (celular).
 */
export function TabBar({ items, active, onSelect, className = '' }: { items: TabBarItem[]; active: string; onSelect: (key: string) => void; className?: string }) {
  return (
    <div className={`-mx-4 border-b border-slate-200 px-4 dark:border-slate-800 sm:mx-0 sm:px-0 ${className}`}>
      <nav className="-mb-px flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
        {items.map((t) => {
          const isActive = active === t.key;
          return (
            <button
              key={t.key}
              role="tab"
              aria-selected={isActive}
              onClick={() => onSelect(t.key)}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 pb-2.5 pt-2 text-[13px] font-medium transition-colors ${
                isActive
                  ? 'border-indigo-500 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:text-slate-400 dark:hover:border-slate-700 dark:hover:text-slate-200'
              }`}
            >
              {t.icon && <span className={`shrink-0 [&>svg]:h-4 [&>svg]:w-4 ${isActive ? 'text-indigo-500' : ''}`}>{t.icon}</span>}
              {t.label}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

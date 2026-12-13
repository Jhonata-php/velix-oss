'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ProjectService } from '@/lib/types';
import { IconChevronLeft, IconPlus, IconShield } from './icons';

const DOT: Record<ProjectService['status'], string> = {
  RUNNING: 'bg-emerald-500',
  DEPLOYING: 'bg-sky-400 animate-pulse',
  STOPPED: 'bg-slate-400',
  ERROR: 'bg-red-500',
};

export interface SideTab {
  key: string;
  label: string;
  icon: React.ReactNode;
}

/**
 * Coluna da esquerda da tela de serviço (no computador): os serviços do
 * projeto — troca de um pro outro num clique, com o status de cada — e, logo
 * abaixo, as seções do serviço aberto. No celular vira o seletor + abas.
 */
export function ServiceSideNav({
  projectId,
  projectName,
  services,
  current,
  tabs,
  activeTab,
  onSelectTab,
}: {
  projectId: string;
  projectName: string;
  services: ProjectService[];
  current: string;
  tabs: SideTab[];
  activeTab: string;
  onSelectTab: (key: string) => void;
}) {
  const sorted = [...services].sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name, 'pt-BR'));
  return (
    <aside className="hidden w-56 shrink-0 lg:block">
      <div className="sticky top-20 space-y-5">
        <Link
          href={`/projects/${projectId}`}
          className="flex items-center gap-1.5 truncate text-xs font-medium text-slate-500 transition hover:text-indigo-600 dark:text-slate-400"
        >
          <IconChevronLeft className="h-3.5 w-3.5" />
          <span className="truncate">{projectName}</span>
        </Link>

        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Serviços</span>
            <Link href={`/projects/${projectId}`} title="Adicionar serviço" className="rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800">
              <IconPlus className="h-3.5 w-3.5" />
            </Link>
          </div>
          <nav className="space-y-0.5">
            {sorted.map((s) => {
              const active = s.name === current;
              return (
                <Link
                  key={s.name}
                  href={`/projects/${projectId}/services/${encodeURIComponent(s.name)}`}
                  className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition ${
                    active
                      ? 'bg-slate-100 font-medium text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
                  }`}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[s.status]}`} />
                  <span className="flex-1 truncate">{s.displayName || s.name}</span>
                  {s.replicationEnabled && <IconShield className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
          <nav className="space-y-0.5">
            {tabs.map((t) => {
              const active = t.key === activeTab;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => onSelectTab(t.key)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] transition ${
                    active
                      ? 'bg-indigo-500/10 font-medium text-indigo-700 dark:text-indigo-300'
                      : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
                  }`}
                >
                  <span className={active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'}>{t.icon}</span>
                  {t.label}
                </button>
              );
            })}
          </nav>
        </div>
      </div>
    </aside>
  );
}

/** No celular: troca de serviço do projeto num seletor. */
export function ServiceSwitcher({ projectId, services, current }: { projectId: string; services: ProjectService[]; current: string }) {
  const router = useRouter();
  if (services.length < 2) return null;
  return (
    <select
      value={current}
      onChange={(e) => router.push(`/projects/${projectId}/services/${encodeURIComponent(e.target.value)}`)}
      className="input mb-3 lg:hidden"
      aria-label="Trocar de serviço"
    >
      {services.map((s) => (
        <option key={s.name} value={s.name}>
          {s.displayName || s.name}
        </option>
      ))}
    </select>
  );
}

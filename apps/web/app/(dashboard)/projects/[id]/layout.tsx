'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams, usePathname } from 'next/navigation';
import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { Skeleton } from '@/components/Skeleton';
import { IconPlus, IconLayoutGrid, IconChevronDown } from '@/components/icons';
import type { ProjectDetail, ProjectService } from '@/lib/types';

interface ProjectOption {
  id: string;
  name: string;
}

const SERVICE_DOT: Record<ProjectService['status'], string> = {
  DEPLOYING: 'bg-sky-500',
  RUNNING: 'bg-emerald-500',
  STOPPED: 'bg-slate-300 dark:bg-slate-600',
  ERROR: 'bg-red-500',
};

/**
 * Troca de projeto/serviço sempre visível no topo, como abas — antes era uma
 * lista vertical na lateral (estilo EasyPanel/Coolify), mas com só 1-2
 * serviços por projeto ela ficava um bloco vazio e pesado; abas horizontais
 * ocupam espaço proporcional ao que existe e cabem no fluxo normal da
 * página. `page.tsx` (visão geral) e `services/[name]/page.tsx` (detalhe)
 * são os dois `children` possíveis deste layout.
 */
export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [allProjects, setAllProjects] = useState<ProjectOption[] | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);

  function load() {
    apiFetch<ProjectDetail>(`/applications/${params.id}`)
      .then(setProject)
      .catch(() => {});
  }

  useEffect(load, [params.id]);
  useAutoRefresh(load, 15_000);

  // Lista completa só é buscada quando o seletor abre pela primeira vez —
  // a maior parte das visitas nunca troca de projeto por aqui.
  useEffect(() => {
    if (!switcherOpen || allProjects) return;
    apiFetch<ProjectOption[]>('/applications')
      .then(setAllProjects)
      .catch(() => {});
  }, [switcherOpen, allProjects]);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (!switcherRef.current?.contains(e.target as Node)) setSwitcherOpen(false);
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const overviewHref = `/projects/${params.id}`;
  const overviewActive = pathname === overviewHref;

  return (
    <div className="space-y-4">
      {/* Flex externo SEM overflow: o menu do seletor de projeto é `absolute` e
          um `overflow-x-auto` no ancestral o cortava. Só as abas de serviço
          rolam, dentro do <nav> interno. */}
      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-700">
        <Link
          href={overviewHref}
          className={`flex shrink-0 items-center gap-2 rounded-t-lg px-3 py-2 text-sm font-medium transition ${
            overviewActive
              ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800/60 dark:hover:text-slate-200'
          }`}
        >
          <IconLayoutGrid className="h-4 w-4 shrink-0" aria-hidden />
          {project?.name ?? '…'}
        </Link>

        <div ref={switcherRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setSwitcherOpen((v) => !v)}
            title="Trocar de projeto"
            aria-label="Trocar de projeto"
            aria-haspopup="menu"
            aria-expanded={switcherOpen}
            className="flex h-8 w-6 shrink-0 items-center justify-center rounded-t-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800/60 dark:hover:text-slate-200"
          >
            <IconChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </button>
          {switcherOpen && (
            <div className="absolute left-0 top-full z-10 mt-1 max-h-72 w-56 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-800">
              {allProjects === null ? (
                <div className="px-3 py-2 text-sm text-slate-400">Carregando…</div>
              ) : (
                allProjects.map((p) => (
                  <Link
                    key={p.id}
                    href={`/projects/${p.id}`}
                    onClick={() => setSwitcherOpen(false)}
                    className={`block truncate px-3 py-2 text-sm ${
                      p.id === params.id
                        ? 'text-indigo-600 dark:text-indigo-400'
                        : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700/60'
                    }`}
                  >
                    {p.name}
                  </Link>
                ))
              )}
            </div>
          )}
        </div>

        <nav className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {!project ? (
          <div className="flex gap-1 px-2">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-24" />
          </div>
        ) : (
          project.services.map((s) => {
            const href = `/projects/${params.id}/services/${encodeURIComponent(s.name)}`;
            const active = pathname === href;
            return (
              <Link
                key={s.id}
                href={href}
                title={s.status}
                className={`flex shrink-0 items-center gap-2 rounded-t-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800/60 dark:hover:text-slate-200'
                }`}
              >
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${SERVICE_DOT[s.status]}`} aria-hidden />
                <span className="whitespace-nowrap">{s.displayName ?? s.name}</span>
              </Link>
            );
          })
        )}

        <Link
          href={overviewHref}
          title="Adicionar serviço"
          className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800/60 dark:hover:text-indigo-400"
        >
          <IconPlus className="h-4 w-4" aria-hidden />
        </Link>
        </nav>
      </div>

      <div className="min-w-0">{children}</div>
    </div>
  );
}

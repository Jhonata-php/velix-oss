'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import type { ActivityItem } from '@/lib/overview';
import { ActivityList } from '@/components/ActivityList';
import { Skeleton } from '@/components/Skeleton';
import { IconRefresh } from '@/components/icons';
import { fmtDate } from '@/lib/time';

const FILTERS = [
  { key: '', label: 'Tudo' },
  { key: 'operation', label: 'Operações' },
  { key: 'deploy', label: 'Deploys' },
  { key: 'backup', label: 'Backups' },
  { key: 'autoheal', label: 'Auto-correção' },
  { key: 'auth', label: 'Acessos' },
] as const;

/** Histórico: o que aconteceu nos servidores e no painel, e quem fez. */
export default function ActivityPage() {
  const [kind, setKind] = useState<string>('');
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load() {
    setRefreshing(true);
    apiFetch<ActivityItem[]>(`/activity?limit=200${kind ? `&kind=${kind}` : ''}`)
      .then((r) => {
        setItems(r);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'))
      .finally(() => setRefreshing(false));
  }

  useEffect(() => {
    setItems(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  useAutoRefresh(load, 30_000);

  const visible = (items ?? []).filter((i) => !onlyErrors || i.ok === false);
  // agrupa por dia ("Hoje", "Ontem", data)
  const groups = new Map<string, ActivityItem[]>();
  for (const it of visible) {
    const d = new Date(it.at);
    const today = new Date();
    const yesterday = new Date(Date.now() - 86_400_000);
    const key =
      d.toDateString() === today.toDateString()
        ? 'Hoje'
        : d.toDateString() === yesterday.toDateString()
          ? 'Ontem'
          : fmtDate(d, { weekday: 'long', day: '2-digit', month: 'long' });
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Histórico</h1>
          <p className="mt-0.5 text-sm text-slate-500">Operações nos servidores, deploys, backups e acessos — com quem fez cada um.</p>
        </div>
        <button onClick={load} className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs">
          <IconRefresh className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="-mx-4 flex max-w-[calc(100%+2rem)] gap-1 overflow-x-auto px-4 sm:mx-0 sm:max-w-none sm:px-0"><div className="flex shrink-0 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/60">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setKind(f.key)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition ${
                kind === f.key ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div></div>
        <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-slate-500">
          <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" />
          Só falhas
        </label>
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}

      {items === null ? (
        <div className="card space-y-3 p-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="card px-4 py-12 text-center text-sm text-slate-500">
          {onlyErrors ? 'Nenhuma falha registrada.' : 'Nada registrado ainda — as operações feitas pelo painel aparecem aqui.'}
        </div>
      ) : (
        Array.from(groups.entries()).map(([day, list]) => (
          <section key={day}>
            <h2 className="section-label mb-2 capitalize">{day}</h2>
            <div className="card overflow-hidden py-1">
              <ActivityList items={list} />
            </div>
          </section>
        ))
      )}
    </div>
  );
}

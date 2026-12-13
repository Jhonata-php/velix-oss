'use client';

import Link from 'next/link';
import type { ActivityItem } from '@/lib/overview';
import { relativeTime } from '@/lib/relativeTime';
import { IconServer, IconUser, IconPlay, IconDatabase, IconWrench } from './icons';
import { fmtDateTime } from '@/lib/time';

const KIND_ICON = {
  operation: IconServer,
  auth: IconUser,
  deploy: IconPlay,
  backup: IconDatabase,
  autoheal: IconWrench,
} as const;

function dot(ok: boolean | null) {
  if (ok === true) return 'bg-emerald-500';
  if (ok === false) return 'bg-red-500';
  return 'bg-sky-400 animate-pulse';
}

/** Linha do tempo (operações, deploys, backups, acessos) — usada no
 * dashboard (compacta) e na página Atividade (completa). */
export function ActivityList({ items, compact = false }: { items: ActivityItem[]; compact?: boolean }) {
  if (items.length === 0) {
    return <p className="px-4 py-6 text-center text-xs text-slate-400">Nada registrado ainda.</p>;
  }
  return (
    <ol className="relative">
      {items.map((item, i) => {
        const Icon = KIND_ICON[item.kind] ?? IconServer;
        const body = (
          <div className={`flex gap-3 px-4 ${compact ? 'py-2.5' : 'py-3'} transition-colors ${item.href ? 'hover:bg-slate-50 dark:hover:bg-slate-800/40' : ''}`}>
            <div className="relative flex flex-col items-center">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                <Icon className="h-3.5 w-3.5" aria-hidden />
              </span>
              <span className={`absolute -right-0.5 top-0 h-2 w-2 rounded-full ring-2 ring-white dark:ring-slate-900 ${dot(item.ok)}`} />
              {i < items.length - 1 && <span className="mt-1 w-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden />}
            </div>
            <div className="min-w-0 flex-1 pb-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{item.title}</p>
                <time className="shrink-0 text-[11px] text-slate-400" dateTime={item.at} title={fmtDateTime(item.at)}>
                  {relativeTime(item.at)}
                </time>
              </div>
              {(item.detail || item.actor) && (
                <p className={`mt-0.5 text-xs ${item.ok === false ? 'text-red-500/90' : 'text-slate-400'} ${compact ? 'truncate' : 'break-words'}`}>
                  {[item.actor, item.detail].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
          </div>
        );
        return <li key={item.id}>{item.href ? <Link href={item.href}>{body}</Link> : body}</li>;
      })}
    </ol>
  );
}

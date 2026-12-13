'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { IconArrowRightLeft, IconChevronRight } from './icons';

interface Summary {
  nodes: { id: string; name: string; status: string; copiesTo: { name: string; health: string } | null }[];
  apps: { replicated: number; unprotectedData: string[] }[];
  settings: { failoverMode: string };
}

/**
 * Atalho do cluster no topo da tela Servidores — no app (celular) a tela de
 * Cluster ficava escondida dentro de "Mais". Mostra num relance se os
 * servidores se cobrem e se o failover é automático.
 */
export function ClusterSummaryCard() {
  const [data, setData] = useState<Summary | null>(null);
  useEffect(() => {
    apiFetch<Summary>('/cluster')
      .then(setData)
      .catch(() => undefined);
  }, []);
  if (!data || data.nodes.length < 2) return null;

  const covered = data.nodes.filter((n) => n.copiesTo).length;
  const down = data.nodes.filter((n) => n.status !== 'ONLINE');
  const problems = data.nodes.filter((n) => n.copiesTo && n.copiesTo.health !== 'HEALTHY' && n.copiesTo.health !== 'SYNCING').length;
  const protectedApps = data.apps.filter((a) => a.replicated > 0 && a.unprotectedData.length === 0).length;
  const on = covered >= 2;
  const tone = down.length || problems ? 'amber' : on ? 'emerald' : 'slate';
  const text = !on
    ? 'Cluster desligado — se um servidor cair, os projetos dele param.'
    : down.length
      ? `${down.map((n) => n.name).join(', ')} fora do ar`
      : problems
        ? 'Cópia com falhas — toque para ver'
        : `${data.nodes.map((n) => n.name).join(' ⇄ ')} · ${protectedApps}/${data.apps.length} projetos protegidos · failover ${data.settings.failoverMode === 'auto' ? 'automático' : 'com confirmação'}`;

  const cls = {
    emerald: 'border-emerald-200 bg-emerald-500/5 text-emerald-800 dark:border-emerald-500/30 dark:text-emerald-300',
    amber: 'border-amber-200 bg-amber-500/5 text-amber-800 dark:border-amber-500/30 dark:text-amber-300',
    slate: 'border-slate-200 bg-slate-500/5 text-slate-700 dark:border-slate-700 dark:text-slate-300',
  }[tone];

  return (
    <Link href="/cluster" className={`mb-4 flex items-center gap-3 rounded-xl border px-4 py-3 text-sm transition hover:opacity-90 ${cls}`}>
      <IconArrowRightLeft className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="font-semibold">Cluster</span>
        <span className="block truncate text-xs opacity-80 sm:inline sm:pl-2">{text}</span>
      </span>
      <IconChevronRight className="h-4 w-4 shrink-0 opacity-60" />
    </Link>
  );
}

'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch, getUser } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import type { OverviewData, ActivityItem, AttentionItem } from '@/lib/overview';
import { ActivityList } from '@/components/ActivityList';
import { ProjectGroup, ProjectGrid, type ProjectGroupData } from '@/components/ProjectGroup';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge, type StatusTone } from '@/components/StatusBadge';
import {
  IconServer,
  IconLayoutGrid,
  IconShield,
  IconGlobe,
  IconRefresh,
  IconAlertTriangle,
  IconCheckCircle,
  IconChevronRight,
  IconInbox,
  IconPlus,
} from '@/components/icons';

const MIRROR_LABEL: Record<string, { label: string; tone: StatusTone }> = {
  HEALTHY: { label: 'Protegido', tone: 'success' },
  SYNCING: { label: 'Sincronizando', tone: 'info' },
  PREPARING: { label: 'Preparando', tone: 'info' },
  DEGRADED: { label: 'Com falhas', tone: 'warning' },
  ERROR: { label: 'Erro', tone: 'danger' },
  PROMOTED: { label: 'Standby assumiu', tone: 'neutral' },
};

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

function Meter({ value: raw, label, dim = false }: { value: number | null; label: string; dim?: boolean }) {
  if (raw === null || !Number.isFinite(raw)) return <span className="text-xs text-slate-300 dark:text-slate-600 sm:w-24">—</span>;
  // A CPU chega com várias casas decimais (41.80486…) — sem arredondar o
  // número transbordava por cima da coluna vizinha no celular.
  const value = Math.round(raw);
  const color = value >= 90 ? 'bg-red-500' : value >= 75 ? 'bg-amber-400' : 'bg-indigo-500';
  return (
    <span className={`flex min-w-0 items-center gap-1.5 sm:w-24 ${dim ? 'opacity-35' : ''}`} title={dim ? `${label}: ${value}% (última leitura antes de ficar offline)` : `${label}: ${value}%`}>
      <span className="w-8 shrink-0 text-[10px] font-medium uppercase tracking-wide text-slate-400 sm:hidden">{label === 'Memória' ? 'Mem' : label}</span>
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <span className={`block h-full rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </span>
      <span className="w-9 shrink-0 text-right text-xs tabular-nums text-slate-500">{value}%</span>
    </span>
  );
}

function Kpi({
  href,
  icon,
  label,
  value,
  sub,
  progress,
  tone = 'indigo',
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  sub: React.ReactNode;
  progress?: number | null;
  tone?: 'indigo' | 'emerald' | 'amber' | 'red' | 'sky';
}) {
  const chip = {
    indigo: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
    emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
    red: 'bg-red-500/10 text-red-600 dark:text-red-400',
    sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  }[tone];
  const bar = { indigo: 'bg-indigo-500', emerald: 'bg-emerald-500', amber: 'bg-amber-400', red: 'bg-red-500', sky: 'bg-sky-400' }[tone];
  return (
    <Link href={href} className="card card-hover group flex flex-col p-4">
      <div className="flex items-center justify-between">
        <span className="section-label">{label}</span>
        <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${chip}`}>{icon}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-white">{value}</div>
      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{sub}</div>
      {progress != null && (
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div className={`h-full rounded-full ${bar} transition-all`} style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
        </div>
      )}
    </Link>
  );
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const critical = item.severity === 'critical';
  return (
    <Link href={item.href} className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
      <span
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
          critical ? 'bg-red-500/10 text-red-600 dark:text-red-400' : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
        }`}
      >
        <IconAlertTriangle className="h-3.5 w-3.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">{item.title}</span>
        {item.detail && <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">{item.detail}</span>}
      </span>
      {item.at && <span className="shrink-0 text-[11px] text-slate-400">{relativeTime(item.at)}</span>}
      <IconChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-slate-500 dark:text-slate-600" aria-hidden />
    </Link>
  );
}

/**
 * Painel de saúde: uma olhada e dá pra saber se está tudo bem, e se não
 * estiver, o que é e onde resolver. Tudo vem de GET /overview (banco, sem SSH)
 * — carrega rápido mesmo com servidor fora do ar.
 */
export default function DashboardPage() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [activity, setActivity] = useState<ActivityItem[] | null>(null);
  const [projects, setProjects] = useState<ProjectGroupData[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [name, setName] = useState<string | null>(null);

  useEffect(() => setName(getUser()?.name?.split(' ')[0] ?? null), []);

  function load() {
    setRefreshing(true);
    Promise.all([
      apiFetch<OverviewData>('/overview'),
      apiFetch<ActivityItem[]>('/activity?limit=8').catch(() => []),
      apiFetch<ProjectGroupData[]>('/applications').catch(() => []),
    ])
      .then(([o, a, p]) => {
        setData(o);
        setActivity(a);
        setProjects([...p].sort((x, y) => x.name.localeCompare(y.name, 'pt-BR')));
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'))
      .finally(() => setRefreshing(false));
  }

  useEffect(load, []);
  useAutoRefresh(load, 15_000);

  const health = data?.health ?? 'ok';
  const banner = {
    ok: {
      cls: 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-500/20 dark:bg-emerald-500/[0.06]',
      icon: <IconCheckCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />,
      title: 'Tudo funcionando',
      text: 'Nenhum servidor, app, domínio ou replicação precisa de atenção agora.',
    },
    warning: {
      cls: 'border-amber-200 bg-amber-50/70 dark:border-amber-500/20 dark:bg-amber-500/[0.06]',
      icon: <IconAlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />,
      title: `${data?.attention.length ?? 0} ${data?.attention.length === 1 ? 'item precisa' : 'itens precisam'} de atenção`,
      text: 'Nada fora do ar, mas vale olhar antes que vire problema.',
    },
    critical: {
      cls: 'border-red-200 bg-red-50/70 dark:border-red-500/20 dark:bg-red-500/[0.06]',
      icon: <IconAlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />,
      title: `${data?.attention.filter((a) => a.severity === 'critical').length ?? 0} problema(s) crítico(s)`,
      text: 'Algo está fora do ar ou com erro — veja abaixo onde resolver.',
    },
  }[health];

  if (data && data.servers.total === 0) {
    return (
      <div>
        <h1 className="page-title mb-1">{greeting()}{name ? `, ${name}` : ''}</h1>
        <p className="mb-6 text-sm text-slate-500">Vamos colocar seu primeiro servidor no Velix.</p>
        <EmptyState
          icon={<IconInbox className="h-5 w-5" />}
          title="Nenhum servidor cadastrado ainda"
          description="Cadastre um servidor Linux com acesso SSH — o Velix instala Docker e o proxy, e você já pode implantar apps."
          action={
            <Link href="/servers" className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-sm">
              <IconPlus className="h-4 w-4" /> Adicionar servidor
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">
            {greeting()}
            {name ? `, ${name}` : ''}
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">Visão geral da sua infraestrutura</p>
        </div>
        <button onClick={load} className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs">
          <IconRefresh className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      {error && !data && <p className="text-sm text-red-500">{error}</p>}

      {!data ? (
        <div className="space-y-4">
          <Skeleton className="h-16" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32" />
            ))}
          </div>
          <Skeleton className="h-64" />
        </div>
      ) : (
        <>
          <div className={`flex items-center gap-3 rounded-xl border px-4 py-3.5 ${banner.cls}`}>
            {banner.icon}
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">{banner.title}</p>
              <p className="text-xs text-slate-600 dark:text-slate-400">{banner.text}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi
              href="/servers"
              icon={<IconServer className="h-3.5 w-3.5" />}
              label="Servidores"
              value={
                <>
                  {data.servers.online}
                  <span className="text-base font-normal text-slate-400">/{data.servers.total}</span>
                </>
              }
              sub={data.servers.offline > 0 ? `${data.servers.offline} fora do ar` : 'todos online'}
              progress={data.servers.total ? (data.servers.online / data.servers.total) * 100 : null}
              tone={data.servers.offline > 0 ? 'red' : 'emerald'}
            />
            <Kpi
              href="/projects"
              icon={<IconLayoutGrid className="h-3.5 w-3.5" />}
              label="Projetos"
              value={data.projects.total}
              sub={
                data.projects.error > 0
                  ? `${data.projects.error} com erro · ${data.projects.services} serviços`
                  : `${data.projects.running} rodando · ${data.projects.services} serviços`
              }
              progress={data.projects.total ? (data.projects.running / data.projects.total) * 100 : null}
              tone={data.projects.error > 0 ? 'red' : 'indigo'}
            />
            <Kpi
              href={data.replication[0] ? `/servers/${data.replication[0].sourceServerId}` : '/servers'}
              icon={<IconShield className="h-3.5 w-3.5" />}
              label="Replicação"
              value={data.projects.replicatedServices}
              sub={
                data.replication.length === 0
                  ? 'nenhum standby configurado'
                  : `serviço${data.projects.replicatedServices === 1 ? '' : 's'} com cópia em standby`
              }
              tone={data.replication.some((r) => r.health === 'ERROR' || r.health === 'DEGRADED') ? 'amber' : 'sky'}
            />
            <Kpi
              href="/projects"
              icon={<IconGlobe className="h-3.5 w-3.5" />}
              label="Domínios"
              value={data.domains.total}
              sub={
                (data.domains.down ?? 0) > 0
                  ? `${data.domains.down} fora do ar agora`
                  : data.domains.error > 0
                    ? `${data.domains.error} com problema`
                    : data.domains.monitoredUp != null && data.domains.total > 0
                      ? `${data.domains.monitoredUp} respondendo agora`
                      : `${data.domains.active} com HTTPS ativo`
              }
              progress={data.domains.total ? (((data.domains.monitoredUp ?? data.domains.active) / data.domains.total) * 100) : null}
              tone={(data.domains.down ?? 0) > 0 ? 'red' : data.domains.error > 0 ? 'amber' : 'emerald'}
            />
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="space-y-5 lg:col-span-2">
              {data.attention.length > 0 && (
                <section className="card overflow-hidden">
                  <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                    <h2 className="section-title">Precisa de atenção</h2>
                    <span className="text-xs text-slate-400">{data.attention.length}</span>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.attention.slice(0, 8).map((a, i) => (
                      <AttentionRow key={`${a.kind}-${a.href}-${i}`} item={a} />
                    ))}
                  </div>
                </section>
              )}

              {projects && projects.length > 0 && (
                <section>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">Projetos</h2>
                    <Link href="/projects" className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                      Ver todos ({projects.length})
                    </Link>
                  </div>
                  <ProjectGrid compact>
                    {projects.slice(0, 6).map((p) => (
                      <ProjectGroup key={p.id} project={p} />
                    ))}
                  </ProjectGrid>
                </section>
              )}

              <section className="card overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                  <h2 className="section-title">Servidores</h2>
                  <Link href="/servers" className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                    Ver todos
                  </Link>
                </div>
                <div className="hidden grid-cols-[1fr_auto_auto_auto] gap-4 border-b border-slate-100 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:border-slate-800 sm:grid">
                  <span>Servidor</span>
                  <span className="w-24">CPU</span>
                  <span className="w-24">Memória</span>
                  <span className="w-24">Disco</span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.servers.list.map((s) => {
                    const online = s.status === 'ONLINE';
                    return (
                      <Link
                        key={s.id}
                        href={`/servers/${s.id}`}
                        className="grid grid-cols-1 items-center gap-2 px-4 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40 sm:grid-cols-[1fr_auto_auto_auto] sm:gap-4"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${online ? 'bg-emerald-500' : s.status === 'ERROR' ? 'bg-red-500' : 'bg-slate-400'}`} />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100">{s.name}</span>
                            <span className="block text-[11px] text-slate-400">
                              {online ? `${s.projects} projeto${s.projects === 1 ? '' : 's'}` : s.status === 'OFFLINE' ? 'offline' : s.status.toLowerCase()}
                              {s.isLocal ? ' · painel' : ''}
                            </span>
                          </span>
                        </span>
                        <span className="grid grid-cols-3 gap-3 sm:contents">
                          <Meter value={s.cpuPercent} label="CPU" dim={!online} />
                          <Meter value={s.memPercent} label="Memória" dim={!online} />
                          <Meter value={s.diskPercent} label="Disco" dim={!online} />
                        </span>
                      </Link>
                    );
                  })}
                </div>
              </section>
            </div>

            <div className="space-y-5">
              <section className="card overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                  <h2 className="section-title">Replicação</h2>
                </div>
                {data.replication.length === 0 ? (
                  <div className="px-4 py-5 text-center">
                    <p className="text-xs text-slate-500">Nenhum servidor tem standby ainda.</p>
                    <Link href="/servers" className="mt-2 inline-block text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                      Configurar num servidor →
                    </Link>
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.replication.map((r) => {
                      const st = MIRROR_LABEL[r.health] ?? MIRROR_LABEL.SYNCING;
                      return (
                        <li key={r.sourceServerId}>
                          <Link href={`/servers/${r.sourceServerId}`} className="block px-4 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate text-sm font-medium">
                                {r.sourceName} <span className="text-slate-400">→</span> {r.targetName}
                              </span>
                              <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                            </div>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {r.promotedAt ? `standby assumiu ${relativeTime(r.promotedAt)}` : r.lastSyncAt ? `sincronizado ${relativeTime(r.lastSyncAt)}` : 'aguardando a primeira sincronização'}
                            </p>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="card overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
                  <h2 className="section-title">Atividade recente</h2>
                  <Link href="/activity" className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400">
                    Ver histórico
                  </Link>
                </div>
                {activity === null ? <Skeleton className="m-4 h-24" /> : <ActivityList items={activity} compact />}
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

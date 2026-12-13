'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch, getUser } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from '@/components/Alert';
import { Skeleton } from '@/components/Skeleton';
import { InstallLogModal, type Op } from '@/components/InstallLogModal';
import { Modal } from '@/components/Modal';
import { ClusterTimelineModal } from '@/components/ClusterTimeline';
import { FailoverReadiness, READINESS_LEVEL, ReadinessIcon, useReadiness, type ReadinessAction, type ReadinessLevel } from '@/components/FailoverReadiness';
import { PanelStandbyCard } from '@/components/PanelStandbyCard';
import { TabBar } from '@/components/TabBar';
import { ReplicationHealth } from '@/components/ReplicationHealth';
import { TimeMachineModal } from '@/components/TimeMachineModal';
import { IconArrowRightLeft, IconServer, IconShield } from '@/components/icons';

interface ClusterNode {
  id: string;
  name: string;
  address: string | null;
  status: string;
  isPanel: boolean;
  ready: boolean;
  cpuPercent: number | null;
  memPercent: number | null;
  diskPercent: number | null;
  projects: number;
  services: number;
  running: number;
  protected: number;
  copiesTo: { serverId: string; name: string; health: string; lastSyncAt: string | null; promotedAt: string | null } | null;
  receivesFrom: { serverId: string; name: string }[];
}

interface ClusterApp {
  id: string;
  name: string;
  status: string;
  nodeId: string;
  nodeName: string;
  copyNodeName: string | null;
  services: number;
  replicated: number;
  /** "serviço/volume" marcado como protegido mas com os dados fora da cópia. */
  unprotectedData: string[];
  serviceNames: { name: string; replicated: boolean }[];
  canMoveTo: { serverId: string; name: string } | null;
  /** Projetos que usam o mesmo banco e mudam junto. */
  movesWith: string[];
  /** App instalado no host (UniFi OS Server): a cópia é o standby morno no outro nó. */
  hostApp?: { kind: string; standbyBackupAt: string | null };
}

interface ClusterEvent {
  id: string;
  kind: 'move' | 'failover' | 'agent-failover' | 'panel-failover';
  appName: string;
  from: string;
  to: string;
  at: string;
  fencedAt: string | null;
  durationMs: number | null;
  detail: string | null;
}

interface ClusterData {
  settings: { failoverMode: 'auto' | 'confirm'; failoverAfterSec: number; switchDns: boolean; autoProtect: boolean; failbackAfterMin: number };
  nodes: ClusterNode[];
  apps: ClusterApp[];
  events: ClusterEvent[];
}

interface AgentState {
  serverId: string;
  installed: boolean;
  peerState: string;
  peerDownSince: string | null;
  taken: string[];
  lastLog: string[];
  reachable: boolean;
}

type RunningOp = { serverId: string; op: Op; params?: Record<string, unknown>; title: string };

const EVENT_LABEL: Record<ClusterEvent['kind'], string> = {
  move: 'mudou de servidor',
  failover: 'assumido (painel)',
  'agent-failover': 'assumido sozinho pelo vigia',
  'panel-failover': 'painel assumido pelo vigia',
};

const HEALTH: Record<string, { label: string; cls: string }> = {
  HEALTHY: { label: 'protegido', cls: 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-400' },
  SYNCING: { label: 'sincronizando', cls: 'text-sky-700 bg-sky-500/10 dark:text-sky-400' },
  PREPARING: { label: 'preparando', cls: 'text-sky-700 bg-sky-500/10 dark:text-sky-400' },
  DEGRADED: { label: 'com falhas', cls: 'text-amber-700 bg-amber-500/10 dark:text-amber-400' },
  ERROR: { label: 'erro', cls: 'text-red-700 bg-red-500/10 dark:text-red-400' },
  PROMOTED: { label: 'assumido', cls: 'text-slate-600 bg-slate-500/10' },
};

function Meter({ label, value }: { label: string; value: number | null }) {
  const v = value == null ? null : Math.round(value);
  const color = v == null ? '' : v >= 90 ? 'bg-red-500' : v >= 75 ? 'bg-amber-400' : 'bg-indigo-500';
  return (
    <div className="min-w-0">
      <div className="mb-1 flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span>{label}</span>
        <span className="tabular-nums">{v == null ? '—' : `${v}%`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        {v != null && <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, v)}%` }} />}
      </div>
    </div>
  );
}

function AgentLine({ agent, peerName }: { agent: AgentState | undefined; peerName: string | null }) {
  if (!peerName) return null;
  if (!agent) return <p className="text-slate-400">Vigia: verificando…</p>;
  if (!agent.reachable) return <p className="text-slate-400">Vigia: sem acesso a este servidor agora.</p>;
  if (!agent.installed) return <p className="text-amber-700 dark:text-amber-400">Vigia não instalado — use “Atualizar vigias”.</p>;
  const map: Record<string, { t: string; c: string }> = {
    up: { t: `vendo ${peerName} ✓`, c: 'text-emerald-700 dark:text-emerald-400' },
    'ssh-down': { t: `${peerName} sem SSH, mas o site responde — não assume`, c: 'text-amber-700 dark:text-amber-400' },
    down: { t: `${peerName} NÃO responde${agent.peerDownSince ? ` desde ${relativeTime(agent.peerDownSince)}` : ''}`, c: 'text-red-700 dark:text-red-400' },
    isolated: { t: 'sem internet neste servidor — não assume nada', c: 'text-amber-700 dark:text-amber-400' },
    unknown: { t: 'iniciando…', c: 'text-slate-400' },
  };
  const m = map[agent.peerState] ?? map.unknown;
  return (
    <p className={m.c}>
      Vigia: {m.t}
      {agent.taken.length > 0 && <span className="text-slate-500 dark:text-slate-400"> · assumiu {agent.taken.join(', ')}</span>}
    </p>
  );
}

function NodeCard({
  node,
  agent,
  onProtect,
  onTakeover,
}: {
  node: ClusterNode;
  agent: AgentState | undefined;
  onProtect: () => void;
  onTakeover: (() => void) | null;
}) {
  const online = node.status === 'ONLINE';
  const health = node.copiesTo ? HEALTH[node.copiesTo.health] ?? HEALTH.SYNCING : null;
  const unprotected = node.services - node.protected;
  return (
    <section className="card flex flex-col p-5">
      <div className="flex items-start gap-3">
        <span className={`icon-chip ${online ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-600'}`}>
          <IconServer className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/servers/${node.id}`} className="truncate text-base font-semibold text-slate-900 hover:text-indigo-600 dark:text-white">
              {node.name}
            </Link>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${online ? 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-400' : 'text-red-700 bg-red-500/10 dark:text-red-400'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-emerald-500' : 'bg-red-500'}`} />
              {online ? 'online' : 'fora do ar'}
            </span>
            {node.isPanel && <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">PRINCIPAL</span>}
          </div>
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">{node.address ?? '—'}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {node.projects} projeto(s) · {node.running}/{node.services} serviços rodando
          </p>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-3">
        <Meter label="CPU" value={node.cpuPercent} />
        <Meter label="Memória" value={node.memPercent} />
        <Meter label="Disco" value={node.diskPercent} />
      </div>

      <div className="mt-5 space-y-1.5 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
        {node.copiesTo ? (
          <div className="flex flex-wrap items-center gap-2">
            <IconShield className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="text-slate-600 dark:text-slate-300">
              Cópia em <strong className="font-semibold">{node.copiesTo.name}</strong> · {node.protected}/{node.services} protegidos
            </span>
            {health && <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${health.cls}`}>{health.label}</span>}
            {node.copiesTo.lastSyncAt && <span className="text-slate-400">{relativeTime(node.copiesTo.lastSyncAt)}</span>}
          </div>
        ) : (
          <p className="text-amber-700 dark:text-amber-400">
            Sem cópia em outro servidor.{' '}
            <Link href={`/servers/${node.id}`} className="font-medium underline">
              Escolher servidor de cópia
            </Link>
          </p>
        )}
        <AgentLine agent={agent} peerName={node.copiesTo?.name ?? node.receivesFrom[0]?.name ?? null} />
      </div>

      {((!online && onTakeover && node.copiesTo) || (node.copiesTo && unprotected > 0)) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {!online && onTakeover && node.copiesTo && (
            <button type="button" onClick={onTakeover} className="btn-danger px-3 py-1.5 text-xs">
              Assumir os projetos de {node.name} em {node.copiesTo.name}
            </button>
          )}
          {node.copiesTo && unprotected > 0 && (
            <button type="button" onClick={onProtect} className="btn-secondary px-3 py-1.5 text-xs">
              Proteger os {unprotected} serviço(s) que faltam
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Topo da página: quem é o principal, se está pronto para failover e o que está pendente. */
function ClusterSummary({
  nodes,
  readiness,
  isAdmin,
  onAction,
  onDetails,
}: {
  nodes: ClusterNode[];
  readiness: ReturnType<typeof useReadiness>;
  isAdmin: boolean;
  onAction: (a: ReadinessAction) => void;
  onDetails: () => void;
}) {
  const principal = nodes.find((n) => n.isPanel);
  const pairs = readiness.pairs ?? [];
  const level: ReadinessLevel | null = pairs.length ? (pairs.some((p) => p.level === 'fail') ? 'fail' : pairs.some((p) => p.level === 'warn') ? 'warn' : 'ok') : null;
  const pending = pairs.flatMap((p) => p.items.filter((i) => i.level !== 'ok').map((i) => ({ pair: p, item: i })));
  const checkedAt = pairs[0]?.checkedAt;
  return (
    <section className="card">
      <div className="grid grid-cols-1 divide-y divide-slate-100 dark:divide-slate-800 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <div className="p-5">
          <p className="section-label">Servidor principal</p>
          <p className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white">{principal?.name ?? '—'}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">o painel roda aqui</p>
        </div>
        <div className="p-5">
          <p className="section-label">Pronto para failover?</p>
          {level ? (
            <span className={`mt-1.5 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-sm font-medium ${READINESS_LEVEL[level].badge}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${READINESS_LEVEL[level].dot}`} />
              {level === 'ok' ? 'Sim' : level === 'warn' ? 'Com ressalvas' : 'Não'}
            </span>
          ) : (
            <p className="mt-1.5 text-sm text-slate-400">{readiness.pairs ? 'Ative o cluster' : 'Conferindo…'}</p>
          )}
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{checkedAt ? `conferido ${relativeTime(checkedAt)}` : ' '}</p>
        </div>
        <div className="p-5">
          <p className="section-label">Pendências</p>
          <p className={`mt-1.5 text-base font-semibold ${pending.length ? 'text-amber-700 dark:text-amber-400' : 'text-slate-900 dark:text-white'}`}>
            {readiness.pairs ? (pending.length ? `${pending.length} item(ns)` : 'Nenhuma') : '—'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">{pending.length ? 'veja abaixo' : 'nada para fazer'}</p>
        </div>
      </div>

      {pending.length > 0 && (
        <ul className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
          {pending.map(({ pair, item }) => {
            const detail = item.details.find((d) => d.level === item.level) ?? item.details[0];
            return (
              <li key={`${pair.nodes.map((n) => n.id).join(':')}:${item.key}`} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-5 py-3">
                <span className="mt-0.5">
                  <ReadinessIcon level={item.level} />
                </span>
                <div className="w-[calc(100%-1.75rem)] min-w-0 sm:w-auto sm:flex-1">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{item.title}</p>
                  {detail && <p className="text-xs text-slate-500 dark:text-slate-400">{detail.text}</p>}
                </div>
                {isAdmin && item.actions[0] && item.actions[0].kind !== 'move-panel' && (
                  <button type="button" onClick={() => onAction(item.actions[0])} className="btn-secondary ml-7 px-3 py-1.5 text-xs sm:ml-0">
                    {item.actions[0].label}
                  </button>
                )}
              </li>
            );
          })}
          <li className="px-5 py-2.5">
            <button type="button" onClick={onDetails} className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
              Ver o checklist completo
            </button>
          </li>
        </ul>
      )}
      {readiness.error && <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-red-600 dark:border-slate-800 dark:text-red-400">{readiness.error}</p>}
    </section>
  );
}

type Tab = 'projects' | 'standby' | 'replication' | 'failover' | 'history';

/**
 * Cluster (docs/cluster.md): no topo o essencial — quem é o principal, se
 * está pronto para failover, o que está pendente e os nós. Os detalhes
 * (projetos, painel reserva, replicação, failover, histórico) ficam em abas.
 */
export default function ClusterPage() {
  const [data, setData] = useState<ClusterData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [protectNode, setProtectNode] = useState<ClusterNode | null>(null);
  const [agents, setAgents] = useState<AgentState[]>([]);
  const [running, setRunning] = useState<RunningOp | null>(null);
  const [moving, setMoving] = useState<ClusterApp | null>(null);
  const [timelineOf, setTimelineOf] = useState<string | null>(null);
  const [moveDns, setMoveDns] = useState(true);
  const [syncingAgents, setSyncingAgents] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [mode, setMode] = useState<'auto' | 'confirm'>('confirm');
  const [after, setAfter] = useState(120);
  const [switchDns, setSwitchDns] = useState(true);
  const [autoProtect, setAutoProtect] = useState(true);
  const [failback, setFailback] = useState(0);
  const [pair, setPair] = useState<[string, string]>(['', '']);
  const [protectNow, setProtectNow] = useState(false);
  const [timeMachine, setTimeMachine] = useState<{ id: string; name: string } | null>(null);
  const [tab, setTab] = useState<Tab>('projects');
  const readiness = useReadiness();
  const isAdmin = getUser()?.role === 'admin';
  const canOperate = isAdmin || getUser()?.role === 'operator';

  function apply(d: ClusterData) {
    setData(d);
    setMode(d.settings.failoverMode);
    setAfter(d.settings.failoverAfterSec);
    setSwitchDns(d.settings.switchDns);
    setAutoProtect(d.settings.autoProtect);
    setFailback(d.settings.failbackAfterMin ?? 0);
    if (d.nodes.length >= 2) setPair((p) => (p[0] ? p : [d.nodes.find((n) => n.isPanel)?.id ?? d.nodes[0].id, d.nodes.find((n) => !n.isPanel)?.id ?? d.nodes[1].id]));
  }
  function load() {
    apiFetch<ClusterData>('/cluster')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar o cluster'));
  }
  useEffect(() => {
    apiFetch<ClusterData>('/cluster')
      .then(apply)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar o cluster'));
  }, []);
  useAutoRefresh(load, 30_000);
  function loadAgents() {
    apiFetch<AgentState[]>('/cluster/agents')
      .then(setAgents)
      .catch(() => undefined);
  }
  useEffect(loadAgents, []);
  useAutoRefresh(loadAgents, 30_000);

  async function syncAgents() {
    setSyncingAgents(true);
    try {
      const r = await apiFetch<{ synced: string[]; errors: string[] }>('/cluster/agents/sync', { method: 'POST' });
      if (r.errors.length) setError(`Vigia: ${r.errors.join(' · ')}`);
      loadAgents();
      readiness.load(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao atualizar os vigias');
    } finally {
      setSyncingAgents(false);
    }
  }

  async function movePanel(label: string) {
    if (!confirm(`${label}? O painel fica fora por 1 a 2 minutos e abre de novo neste mesmo endereço; este servidor passa a guardar a cópia reserva. Se o outro não subir, o painel volta a rodar aqui sozinho.`)) return;
    try {
      const r = await apiFetch<{ ok: boolean; error?: string; to?: string }>('/cluster/panel-move', { method: 'POST' });
      if (r.ok) setNotice(`Movendo o painel para ${r.to ?? 'o outro servidor'} — ele fica fora por 1 a 2 minutos e abre de novo neste mesmo endereço.`);
      else setError(r.error ?? 'Não deu pra mover o painel.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não deu pra mover o painel.');
    }
  }

  const principalId = data?.nodes.find((n) => n.isPanel)?.id ?? '';
  function prepareStandby() {
    setRunning({ serverId: principalId, op: 'panel-standby-prepare', title: 'Preparando o painel reserva' });
  }

  function readinessAction(a: ReadinessAction) {
    if (a.kind === 'sync-agents') void syncAgents();
    else if (a.kind === 'move-panel') void movePanel(a.label);
    else if (a.kind === 'optimize-databases') setRunning({ serverId: a.serverId, op: 'server-optimize-databases', title: 'Ajustando os bancos de dados' });
    else setRunning({ serverId: a.serverId, op: 'panel-standby-prepare', title: 'Preparando o painel reserva' });
  }

  async function fixData(app: ClusterApp) {
    // reaplica a proteção nos serviços com dados fora da cópia
    const names = Array.from(new Set(app.unprotectedData.map((x) => x.split('/')[0])));
    try {
      const r = await apiFetch<{ op: Op; serverId: string; params: Record<string, unknown> }>(
        `/applications/${app.id}/services/${encodeURIComponent(names[0])}/replication`,
        { method: 'POST', body: JSON.stringify({ enabled: true }) },
      );
      setRunning({ serverId: r.serverId, op: r.op, params: r.params, title: `Protegendo os dados de ${app.name}` });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao iniciar');
    }
  }

  async function save() {
    setSaving(true);
    setSaved(false);
    try {
      apply(await apiFetch<ClusterData>('/cluster/settings', { method: 'PATCH', body: JSON.stringify({ failoverMode: mode, failoverAfterSec: after, switchDns, autoProtect, failbackAfterMin: failback }) }));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  const bothWays = data ? data.nodes.filter((n) => n.copiesTo).length : 0;
  const agentOf = (id: string) => agents.find((a) => a.serverId === id);
  const clustered = !!data && data.nodes.length > 1 && bothWays > 0;
  const tabs: { key: Tab; label: string }[] = [
    { key: 'projects', label: 'Projetos' },
    { key: 'standby', label: 'Painel reserva' },
    { key: 'replication', label: 'Replicação' },
    { key: 'failover', label: 'Failover' },
    { key: 'history', label: data?.events.length ? `Histórico (${data.events.length})` : 'Histórico' },
  ];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="page-title">Cluster</h1>
        <p className="text-xs text-slate-400">Cada servidor roda os próprios projetos e guarda a cópia do outro.</p>
      </div>

      {(error || notice) && (
        <div className="space-y-3">
          {error && <Alert variant="error">{error}</Alert>}
          {notice && <Alert variant="info">{notice}</Alert>}
        </div>
      )}

      {!data ? (
        <div className="space-y-6">
          <Skeleton className="h-28" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Skeleton className="h-56" />
            <Skeleton className="h-56" />
          </div>
        </div>
      ) : (
        <>
          {data.nodes.length > 1 && bothWays < 2 && (
            <section className="card border-indigo-200 p-5 dark:border-indigo-500/30">
              <h2 className="section-title">Ativar o cluster</h2>
              <p className="mt-1 max-w-2xl text-xs text-slate-500 dark:text-slate-400">Cada servidor passa a guardar a cópia do outro e os vigias são ligados. Se um cair, o outro assume.</p>
              <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
                <select className="input h-9 w-auto py-0" value={pair[0]} onChange={(e) => setPair([e.target.value, pair[1]])} disabled={!isAdmin}>
                  {data.nodes.map((n) => (
                    <option key={n.id} value={n.id}>{n.name}</option>
                  ))}
                </select>
                <IconArrowRightLeft className="h-4 w-4 text-indigo-600" />
                <select className="input h-9 w-auto py-0" value={pair[1]} onChange={(e) => setPair([pair[0], e.target.value])} disabled={!isAdmin}>
                  {data.nodes.map((n) => (
                    <option key={n.id} value={n.id}>{n.name}</option>
                  ))}
                </select>
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={protectNow} onChange={(e) => setProtectNow(e.target.checked)} className="accent-indigo-600" disabled={!isAdmin} />
                  Proteger já todos os serviços (cada um para alguns segundos)
                </label>
                {isAdmin && (
                  <button
                    type="button"
                    className="btn-primary ml-auto px-4 py-2 text-sm"
                    disabled={!pair[0] || pair[0] === pair[1]}
                    onClick={() => {
                      const [a, b] = pair;
                      const na = data.nodes.find((n) => n.id === a)?.name;
                      const nb = data.nodes.find((n) => n.id === b)?.name;
                      setRunning({ serverId: a, op: 'cluster-enable', params: { peerServerId: b, protect: protectNow }, title: `Ativando o cluster ${na} ⇄ ${nb}` });
                    }}
                  >
                    Ativar cluster
                  </button>
                )}
              </div>
            </section>
          )}

          {clustered && <ClusterSummary nodes={data.nodes} readiness={readiness} isAdmin={isAdmin} onAction={readinessAction} onDetails={() => setTab('failover')} />}

          <div>
            <h2 className="section-label mb-3 px-1">Servidores</h2>
            <div className="relative grid grid-cols-1 gap-4 lg:grid-cols-2">
              {data.nodes.map((n) => (
                <NodeCard
                  key={n.id}
                  node={n}
                  agent={agentOf(n.id)}
                  onProtect={() => setProtectNode(n)}
                  onTakeover={
                    isAdmin
                      ? () =>
                          setRunning({
                            serverId: n.id,
                            op: 'server-mirror-promote',
                            params: { updateDns: data.settings.switchDns },
                            title: `${n.copiesTo?.name ?? 'Standby'} assumindo os projetos de ${n.name}`,
                          })
                      : null
                  }
                />
              ))}
              {data.nodes.length === 2 && bothWays === 2 && (
                <span className="pointer-events-none absolute left-1/2 top-1/2 hidden -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-200 bg-white p-2 text-indigo-600 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:block" title="Um cobre o outro">
                  <IconArrowRightLeft className="h-4 w-4" />
                </span>
              )}
            </div>
          </div>

          <div className="space-y-5">
            <TabBar items={tabs} active={tab} onSelect={(k) => setTab(k as Tab)} />

            {tab === 'projects' && (
              <section className="card overflow-hidden">
                <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                  <h2 className="section-title">Onde cada projeto roda</h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">“Mover” leva o projeto para o servidor da cópia sem perder dados; a cópia passa a correr ao contrário.</p>
                </div>
                {data.apps.length === 0 ? (
                  <p className="px-5 py-6 text-sm text-slate-400">Nenhum projeto ainda.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.apps.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-3 text-sm">
                        <Link href={`/projects/${a.id}`} className="min-w-0 flex-1 truncate font-medium text-slate-800 hover:text-indigo-600 dark:text-slate-100">
                          {a.name}
                        </Link>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          em <strong className="font-semibold text-slate-700 dark:text-slate-200">{a.nodeName}</strong>
                        </span>
                        {a.unprotectedData.length > 0 ? (
                          <span className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
                            dados fora da cópia ({a.unprotectedData.join(', ')})
                            {isAdmin && (
                              <button type="button" onClick={() => fixData(a)} className="font-medium underline">
                                Corrigir
                              </button>
                            )}
                          </span>
                        ) : (
                          <span className={`text-xs ${a.copyNodeName ? 'text-emerald-700 dark:text-emerald-400' : a.hostApp ? 'text-amber-700 dark:text-amber-400' : 'text-slate-400'}`}>
                            {a.hostApp
                              ? a.copyNodeName
                                ? `standby em ${a.copyNodeName}${a.hostApp.standbyBackupAt ? '' : ' (sem backup copiado ainda)'}`
                                : 'sem standby — prepare na tela do projeto'
                              : a.copyNodeName
                                ? `cópia em ${a.copyNodeName} (${a.replicated}/${a.services})`
                                : 'sem cópia'}
                          </span>
                        )}
                        {isAdmin && a.canMoveTo && a.unprotectedData.length === 0 && (
                          <button type="button" onClick={() => setMoving(a)} className="btn-secondary px-2.5 py-1 text-xs">
                            Mover para {a.canMoveTo.name}
                            {a.movesWith.length > 0 && <span className="ml-1 text-slate-400">+{a.movesWith.length}</span>}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {tab === 'standby' && <PanelStandbyCard isAdmin={isAdmin} onPrepare={prepareStandby} onMove={(peer) => void movePanel(`Mover o painel para ${peer}`)} />}

            {tab === 'replication' &&
              (clustered ? (
                <ReplicationHealth isAdmin={isAdmin} canOperate={canOperate} onTimeMachine={(id, name) => setTimeMachine({ id, name })} />
              ) : (
                <p className="card px-5 py-6 text-sm text-slate-400">Ative o cluster para ver a replicação.</p>
              ))}

            {tab === 'failover' && (
              <div className="space-y-6">
                {clustered && <FailoverReadiness readiness={readiness} isAdmin={isAdmin} onAction={readinessAction} />}

                <section className="card p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="section-title">Se um servidor cair</h2>
                      <p className="mt-1 max-w-2xl text-xs text-slate-500 dark:text-slate-400">
                        O vigia de cada servidor confere o outro a cada 15 s. Quem ficou de pé sobe as cópias, troca o DNS e avisa no celular — inclusive se quem caiu for o principal.
                      </p>
                    </div>
                    {isAdmin && (
                      <button type="button" onClick={syncAgents} disabled={syncingAgents} className="btn-secondary px-3 py-1.5 text-xs">
                        {syncingAgents ? 'Atualizando…' : 'Atualizar vigias'}
                      </button>
                    )}
                  </div>
                  <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
                    {(
                      [
                        ['confirm', 'Avisar e esperar minha confirmação', 'Você assume pelo botão no servidor fora do ar (ou com velix-node assumir, se o painel caiu junto).'],
                        ['auto', 'Assumir sozinho (recomendado)', 'Depois do tempo abaixo, o outro assume e avisa. Quando o que caiu voltar, ele vira a cópia.'],
                      ] as const
                    ).map(([k, title, hint]) => (
                      <button
                        key={k}
                        type="button"
                        disabled={!isAdmin}
                        onClick={() => setMode(k)}
                        className={`rounded-xl border p-3 text-left transition ${
                          mode === k ? 'border-indigo-500 bg-indigo-500/5 ring-1 ring-indigo-500' : 'border-slate-200 hover:border-slate-300 dark:border-slate-800'
                        }`}
                      >
                        <p className="text-sm font-medium text-slate-900 dark:text-white">{title}</p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{hint}</p>
                      </button>
                    ))}
                  </div>
                  <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <label className="flex flex-col gap-1.5 text-sm text-slate-700 dark:text-slate-200">
                      Considerar fora do ar depois de
                      <select value={after} onChange={(e) => setAfter(Number(e.target.value))} className="input h-9 py-0" disabled={!isAdmin}>
                        {[30, 60, 120, 300, 600, 900].map((s) => (
                          <option key={s} value={s}>
                            {s < 60 ? `${s} s` : `${s / 60} min`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1.5 text-sm text-slate-700 dark:text-slate-200" title="Depois de um failover, quando o servidor de origem estiver de volta há esse tempo e com a cópia em dia, os projetos voltam pra ele numa mudança planejada (sem perder dados).">
                      Voltar para o servidor de origem
                      <select value={failback} onChange={(e) => setFailback(Number(e.target.value))} className="input h-9 py-0" disabled={!isAdmin}>
                        <option value={0}>à mão</option>
                        {[15, 30, 60, 120].map((m) => (
                          <option key={m} value={m}>
                            {m < 60 ? `${m} min` : `${m / 60} h`} depois que ele voltar
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
                    <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                      <input type="checkbox" checked={switchDns} onChange={(e) => setSwitchDns(e.target.checked)} className="accent-indigo-600" disabled={!isAdmin} />
                      Trocar o DNS na Cloudflare
                    </label>
                    <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                      <input type="checkbox" checked={autoProtect} onChange={(e) => setAutoProtect(e.target.checked)} className="accent-indigo-600" disabled={!isAdmin} />
                      Proteger automaticamente os projetos novos
                    </label>
                    {isAdmin && (
                      <button type="button" onClick={save} disabled={saving} className="btn-primary ml-auto px-4 py-2 text-sm">
                        {saving ? 'Salvando…' : saved ? 'Salvo' : 'Salvar'}
                      </button>
                    )}
                  </div>
                </section>
              </div>
            )}

            {tab === 'history' && (
              <section className="card overflow-hidden">
                {data.events.length === 0 ? (
                  <p className="px-5 py-6 text-sm text-slate-400">Nenhuma mudança de servidor ou failover ainda.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                    {data.events.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
                        <span className="font-medium text-slate-800 dark:text-slate-100">{e.appName}</span>
                        <span className={e.kind === 'move' ? 'text-slate-500 dark:text-slate-400' : 'text-amber-700 dark:text-amber-400'}>{EVENT_LABEL[e.kind] ?? e.kind}</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {e.from} → {e.to}
                          {e.durationMs ? ` em ${Math.max(1, Math.round(e.durationMs / 1000))} s` : ''}
                        </span>
                        {e.kind !== 'move' && (
                          <span className={e.fencedAt ? 'text-slate-400' : 'text-amber-700 dark:text-amber-400'}>
                            {e.fencedAt ? `${e.from} cercado` : `aguardando ${e.from} voltar para parar o projeto lá`}
                          </span>
                        )}
                        <span className="ml-auto text-slate-400">{relativeTime(e.at)}</span>
                        {e.kind !== 'move' && (
                          <button type="button" onClick={() => setTimelineOf(e.id)} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                            Linha do tempo
                          </button>
                        )}
                        {e.detail && <p className="w-full truncate text-slate-400" title={e.detail}>{e.detail}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </>
      )}

      {timeMachine && (
        <TimeMachineModal applicationId={timeMachine.id} name={timeMachine.name} isAdmin={isAdmin} canOperate={canOperate} onClose={() => setTimeMachine(null)} />
      )}

      {timelineOf && <ClusterTimelineModal eventId={timelineOf} onClose={() => setTimelineOf(null)} />}

      {moving && moving.canMoveTo && (
        <Modal title={`Mover ${moving.name}`} onClose={() => setMoving(null)}>
          {moving.hostApp ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              De <strong>{moving.nodeName}</strong> para <strong>{moving.canMoveTo.name}</strong>. O Velix copia o backup mais novo do UniFi, para ele aqui e liga o standby
              lá. Depois é preciso restaurar esse backup no UniFi (a tela do projeto avisa e oferece o arquivo); os aparelhos voltam sozinhos pelo domínio de adoção.
            </p>
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              De <strong>{moving.nodeName}</strong> para <strong>{moving.canMoveTo.name}</strong>. Os serviços param aqui por alguns segundos enquanto a
              última diferença é copiada, e sobem lá. Nada se perde; se algo falhar no caminho, o projeto volta a rodar em {moving.nodeName}.
            </p>
          )}
          {moving.movesWith.length > 0 && (
            <Alert variant="info">
              Vai junto, porque usa o mesmo banco: <strong>{moving.movesWith.join(', ')}</strong>. Os bancos mudam primeiro; se algo falhar no meio, todos
              voltam para {moving.nodeName}.
            </Alert>
          )}
          {moving.replicated < moving.services && (
            <Alert variant="warning">
              {moving.services - moving.replicated} serviço(s) deste projeto não estão protegidos e não vão junto.
            </Alert>
          )}
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={moveDns} onChange={(e) => setMoveDns(e.target.checked)} className="accent-indigo-600" />
            Apontar o DNS (Cloudflare) para {moving.canMoveTo.name}
          </label>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn-secondary px-4 py-2 text-sm" onClick={() => setMoving(null)}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn-primary px-4 py-2 text-sm"
              onClick={() => {
                setRunning({
                  serverId: moving.nodeId,
                  op: 'cluster-move-app',
                  params: { applicationId: moving.id, targetServerId: moving.canMoveTo!.serverId, updateDns: moveDns },
                  title: `Movendo ${moving.name} para ${moving.canMoveTo!.name}`,
                });
                setMoving(null);
              }}
            >
              Mover agora
            </button>
          </div>
        </Modal>
      )}

      {running && (
        <InstallLogModal
          serverId={running.serverId}
          op={running.op}
          params={running.params}
          title={running.title}
          onDone={load}
          onClose={() => {
            setRunning(null);
            load();
            loadAgents();
          }}
        />
      )}

      {protectNode && (
        <InstallLogModal
          serverId={protectNode.id}
          op="server-protect-all"
          title={`Protegendo os serviços de ${protectNode.name}`}
          onDone={load}
          onClose={() => {
            setProtectNode(null);
            load();
          }}
        />
      )}
    </div>
  );
}

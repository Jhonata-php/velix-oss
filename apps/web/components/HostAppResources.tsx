'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { StatusBadge } from './StatusBadge';
import { IconRefresh } from './icons';

interface Stats {
  active: string;
  since: string | null;
  restarts: number;
  version: string | null;
  autoUpdate: boolean;
  containers: { name: string; cpuPercent: number | null; memMb: number | null; memLimitMb: number | null; memPercent: number | null }[];
  host: { memTotalMb: number | null; memUsedMb: number | null; load: number[]; cpus: number | null };
  dataDisk: string | null;
  checkedAt: string;
}

const gb = (mb: number | null) => (mb == null ? '—' : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);

function Meter({ label, value, max, text, tone }: { label: string; value: number | null; max: number; text: string; tone?: 'warning' | 'danger' }) {
  const pct = value == null || !max ? 0 : Math.min(100, (value / max) * 100);
  const bar = tone === 'danger' ? 'bg-red-500' : tone === 'warning' ? 'bg-amber-500' : 'bg-indigo-500';
  return (
    <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[11px] uppercase tracking-wide text-slate-400">{label}</p>
        <p className="text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">{text}</p>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function since(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso.replace(/^\w{3} /, '').replace(' UTC', 'Z').replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** Aba "Recursos": estado do serviço, CPU e memória do container do UniFi e do servidor, lidos ao vivo por SSH. */
export function HostAppResources({ projectId }: { projectId: string }) {
  const [s, setS] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function load() {
    setLoading(true);
    apiFetch<Stats>(`/host-apps/${projectId}/stats`, {}, 70_000)
      .then((r) => {
        setS(r);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao ler'))
      .finally(() => setLoading(false));
  }
  useEffect(load, [projectId]);
  useAutoRefresh(load, 30_000);

  if (!s) return error ? <Alert variant="error">{error}</Alert> : <Skeleton className="h-48" />;

  const cpu = s.containers.reduce((n, c) => n + (c.cpuPercent ?? 0), 0);
  const mem = s.containers.reduce((n, c) => n + (c.memMb ?? 0), 0);
  const cores = s.host.cpus ?? 1;
  const active = s.active === 'active';
  return (
    <div className="space-y-4">
      {error && <Alert variant="error">{error}</Alert>}
      <section className="card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Serviço uosserver</h3>
            <StatusBadge tone={active ? 'success' : s.active === 'failed' ? 'danger' : 'neutral'}>{active ? 'ativo' : s.active === 'failed' ? 'falhou' : s.active}</StatusBadge>
          </div>
          <button onClick={load} disabled={loading} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs disabled:opacity-50">
            <IconRefresh className="h-3.5 w-3.5" aria-hidden />
            {loading ? 'Lendo…' : 'Atualizar'}
          </button>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-400">Versão</dt>
            <dd className="text-slate-800 dark:text-slate-100">{s.version ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-400">No ar desde</dt>
            <dd className="text-slate-800 dark:text-slate-100">{since(s.since)}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-400">Reinícios</dt>
            <dd className={s.restarts > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-800 dark:text-slate-100'}>{s.restarts}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-400">Atualização automática</dt>
            <dd className="text-slate-800 dark:text-slate-100">{s.autoUpdate ? 'ligada (Ubiquiti)' : 'desligada'}</dd>
          </div>
        </dl>
      </section>

      <section className="card p-4">
        <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">Uso do UniFi</h3>
        {s.containers.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum container do UniFi rodando agora.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            <Meter label="Processamento" value={cpu} max={100 * cores} text={`${cpu.toFixed(1)}%${cores > 1 ? ` de ${cores * 100}%` : ''}`} tone={cpu > 80 * cores ? 'danger' : cpu > 50 * cores ? 'warning' : undefined} />
            <Meter
              label="Memória"
              value={mem}
              max={s.host.memTotalMb ?? 0}
              text={`${gb(mem)}${s.host.memTotalMb ? ` de ${gb(s.host.memTotalMb)}` : ''}`}
              tone={s.host.memTotalMb && mem / s.host.memTotalMb > 0.6 ? 'warning' : undefined}
            />
          </div>
        )}
        {s.containers.length > 1 && (
          <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 text-xs dark:divide-slate-800 dark:border-slate-700">
            {s.containers.map((c) => (
              <li key={c.name} className="flex justify-between gap-2 px-3 py-1.5">
                <span className="truncate font-mono">{c.name}</span>
                <span className="tabular-nums text-slate-500">
                  {c.cpuPercent?.toFixed(1) ?? '—'}% · {gb(c.memMb)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11px] text-slate-400">
          Dados do UniFi no disco: {s.dataDisk ?? '—'} · lido ao vivo, de 30 em 30 s enquanto esta aba estiver aberta.
        </p>
      </section>

      <section className="card p-4">
        <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">Servidor</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <Meter
            label="Memória do servidor"
            value={s.host.memUsedMb}
            max={s.host.memTotalMb ?? 0}
            text={`${gb(s.host.memUsedMb)} de ${gb(s.host.memTotalMb)}`}
            tone={s.host.memUsedMb && s.host.memTotalMb && s.host.memUsedMb / s.host.memTotalMb > 0.9 ? 'danger' : undefined}
          />
          <Meter
            label="Carga (1 min)"
            value={s.host.load[0] ?? null}
            max={cores}
            text={`${s.host.load.map((n) => n.toFixed(2)).join(' · ') || '—'} (${cores} vCPU)`}
            tone={(s.host.load[0] ?? 0) > cores ? 'warning' : undefined}
          />
        </div>
      </section>
    </div>
  );
}

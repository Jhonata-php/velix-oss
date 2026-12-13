'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { fmtDateTime, panelTimeZone } from '@/lib/time';
import { Modal } from './Modal';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { IconClock } from './icons';

type Tone = 'down' | 'wait' | 'ok' | 'info' | 'fail';

interface Step {
  at: string;
  node: string;
  tone: Tone;
  title: string;
  detail?: string;
  sinceStartMs: number;
  mine?: boolean;
}

interface TimelineApp {
  slug: string;
  name: string;
  startAt: string | null;
  doneAt: string | null;
  failed: string | null;
  dnsOk: number;
  dnsFail: number;
  downMs: number | null;
  takeoverMs: number | null;
}

interface TimelineData {
  event: { id: string; kind: string; appName: string; from: string; to: string; at: string; detail: string | null };
  hasAgentData: boolean;
  startedAt: string | null;
  startExact: boolean;
  detectedAt: string | null;
  apps: TimelineApp[];
  backAt: string | null;
  downMs: number | null;
  totalMs: number | null;
  waits: { ms: number; reason: string }[];
  steps: Step[];
}

/** "12 min 08 s", "45 s", "1 h 02 min" — igual ao da API (cluster-timeline.util). */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

const hms = (d: string) => fmtDateTime(d, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const day = (d: string) => fmtDateTime(d, { day: '2-digit', month: '2-digit', year: 'numeric' });

const DOT: Record<Tone, string> = {
  down: 'bg-red-500 ring-red-500/20',
  fail: 'bg-red-500 ring-red-500/20',
  wait: 'bg-amber-400 ring-amber-400/20',
  ok: 'bg-emerald-500 ring-emerald-500/20',
  info: 'bg-slate-400 ring-slate-400/20 dark:bg-slate-500',
};

/** Detalhe de um failover/volta: etapas que os vigias gravaram, com as esperas e o tempo fora do ar. */
export function ClusterTimelineModal({ eventId, onClose }: { eventId: string; onClose: () => void }) {
  const [data, setData] = useState<TimelineData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    apiFetch<TimelineData>(`/cluster/events/${encodeURIComponent(eventId)}/timeline`)
      .then((r) => alive && setData(r))
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Não foi possível carregar a linha do tempo.'));
    return () => {
      alive = false;
    };
  }, [eventId]);

  const ev = data?.event;
  const headline = data?.downMs != null ? data.downMs : data?.totalMs ?? null;
  let lastDay = '';

  return (
    <Modal
      title={ev ? `${ev.appName}: ${ev.from} → ${ev.to}` : 'Linha do tempo'}
      description={data?.startedAt ? `Horários em ${panelTimeZone().replace(/_/g, ' ')}` : undefined}
      icon={<IconClock className="h-5 w-5" />}
      maxWidth="max-w-xl"
      onClose={onClose}
    >
      {error && <Alert variant="error">{error}</Alert>}
      {!data && !error && (
        <div className="space-y-3">
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {data && !data.hasAgentData && (
        <Alert variant="info">
          Sem registro dos vigias para este evento — ele foi feito pelo painel ou antes dos vigias gravarem a linha do tempo.
        </Alert>
      )}
      {data && data.hasAgentData && (
        // rola por dentro: o modal centralizado cortaria o topo numa tela baixa
        <div className="-mr-2 max-h-[70vh] space-y-5 overflow-y-auto pr-2">
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 dark:border-red-500/20 dark:bg-red-500/10">
            {headline != null ? (
              <>
                <p className="text-xs font-medium uppercase tracking-wide text-red-700/80 dark:text-red-300/80">
                  {data.downMs != null ? `${ev!.appName} ficou fora` : 'Fora do ar, até o último projeto'}
                </p>
                <p className="mt-0.5 text-2xl font-semibold tabular-nums text-red-700 dark:text-red-300">{fmtDuration(headline)}</p>
                <p className="mt-1 text-xs text-red-700/80 dark:text-red-300/80">
                  {data.startExact ? `Desde que ${ev!.from} saiu do ar` : `Desde que ${ev!.to} notou a queda`}
                  {data.startedAt ? ` (${hms(data.startedAt)})` : ''} até o DNS apontar para {ev!.to}.
                  {data.totalMs != null && data.downMs != null && data.totalMs !== data.downMs && ` Todos os projetos: ${fmtDuration(data.totalMs)}.`}
                </p>
              </>
            ) : (
              <p className="text-sm text-red-700 dark:text-red-300">{ev!.to} não chegou a assumir {ev!.appName} nesta queda.</p>
            )}
          </div>

          {data.waits.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Para onde foi o tempo</h3>
              <ul className="space-y-1 text-sm">
                {data.waits.map((w, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="w-20 shrink-0 text-right font-medium tabular-nums text-slate-900 dark:text-white">{fmtDuration(w.ms)}</span>
                    <span className="text-slate-600 dark:text-slate-300">{w.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {data.apps.length > 1 && (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Por projeto</h3>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
                {data.apps.map((a) => (
                  <li key={a.slug} className="flex flex-wrap items-center gap-x-3 px-3 py-1.5">
                    <span className="font-medium text-slate-800 dark:text-slate-100">{a.name}</span>
                    {a.failed ? (
                      <span className="text-red-600 dark:text-red-400">não assumiu — {a.failed}</span>
                    ) : (
                      <span className="text-slate-500 dark:text-slate-400">
                        {a.downMs != null ? `fora ${fmtDuration(a.downMs)}` : 'em andamento'}
                        {a.takeoverMs != null ? ` · assumido em ${fmtDuration(a.takeoverMs)}` : ''}
                        {a.dnsFail ? ` · ${a.dnsFail} DNS sem troca` : ''}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <ol className="relative ml-1 border-l border-slate-200 dark:border-slate-700">
            {data.steps.map((s, i) => {
              const d = day(s.at);
              const showDay = d !== lastDay;
              lastDay = d;
              return (
                <li key={i} className="relative pb-3 pl-5 last:pb-0">
                  <span className={`absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ${DOT[s.tone]}`} />
                  {showDay && <p className="mb-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">{d}</p>}
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <time className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">{hms(s.at)}</time>
                    <span className={`text-sm ${s.mine ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-700 dark:text-slate-200'}`}>{s.title}</span>
                    {i > 0 && <span className="text-[11px] tabular-nums text-slate-400">+{fmtDuration(s.sinceStartMs)}</span>}
                  </div>
                  {s.detail && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{s.detail}</p>}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </Modal>
  );
}

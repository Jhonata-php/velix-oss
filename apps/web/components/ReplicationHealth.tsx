'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { fmtDateTime } from '@/lib/time';
import { Modal } from './Modal';
import { Alert } from './Alert';
import { IconAlertTriangle, IconCheckCircle, IconClock, IconDatabase, IconRefresh, IconSettings } from './icons';

export interface LagPoint {
  at: string;
  lagSec: number;
  bytes: number;
}

interface DbCheck {
  name: string;
  lastCheck: { ok: boolean; detail: string; at: string; snapshot: string; durationMs: number } | null;
}

interface HealthProject {
  sub: string;
  applicationId: string | null;
  name: string;
  lagSec: number | null;
  lastCycleAt: string | null;
  lastBytes: number | null;
  lastSecs: number | null;
  lastKind: string | null;
  lastOk: boolean | null;
  bytesLastHour: number;
  cyclesLastHour: number;
  failuresLastHour: number;
  series: LagPoint[];
  databases: DbCheck[];
}

interface Settings {
  keepMinutes: number;
  keepHours: number;
  keepDays: number;
  lagAlertSec: number;
  verifyEveryHours: number;
}

interface HealthMirror {
  sourceServerId: string;
  sourceName: string;
  targetName: string;
  promoted: boolean;
  intervalSec: number;
  settings: Settings;
  projects: HealthProject[];
}

interface HealthData {
  mirrors: HealthMirror[];
  windowHours: number;
}

export function formatBytes(n: number | null): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

export function formatLag(sec: number | null): string {
  if (sec == null) return '—';
  if (sec < 90) return `${sec} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86_400)} dias`;
}

function hhmm(iso: string) {
  return fmtDateTime(iso, { hour: '2-digit', minute: '2-digit' });
}

/**
 * Barras do atraso nas últimas horas (pior atraso de cada fatia). Uma série
 * só: a cor diz o estado (acima do limite = âmbar), com a linha tracejada do
 * limite e o valor no tooltip — nunca só a cor.
 */
function LagBars({ series, limit, windowHours }: { series: LagPoint[]; limit: number; windowHours: number }) {
  const [hover, setHover] = useState<number | null>(null);
  if (series.length === 0) {
    return <div className="flex h-10 items-center text-[11px] text-slate-400">sem ciclos registrados nas últimas {windowHours} h</div>;
  }
  const n = 72;
  const now = Date.now();
  const from = now - windowHours * 3_600_000;
  const max = Math.max(limit > 0 ? limit * 1.25 : 0, ...series.map((p) => p.lagSec), 10);
  const bw = 100 / n;
  const slot = (p: LagPoint) => Math.min(n - 1, Math.max(0, Math.floor(((new Date(p.at).getTime() - from) / (now - from)) * n)));
  const hp = hover != null ? series[hover] : null;
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-10 w-full" role="img" aria-label="Atraso da cópia nas últimas horas">
        {series.map((p, i) => {
          const h = Math.max(1.5, (p.lagSec / max) * 38);
          const over = limit > 0 && p.lagSec > limit;
          return (
            <rect
              key={p.at}
              x={slot(p) * bw + bw * 0.15}
              y={40 - h}
              width={bw * 0.7}
              height={h}
              rx={0.6}
              className={over ? 'fill-amber-500' : hover === i ? 'fill-indigo-600 dark:fill-indigo-300' : 'fill-indigo-400/80 dark:fill-indigo-400/70'}
            />
          );
        })}
        {limit > 0 && limit < max && (
          <line x1="0" x2="100" y1={40 - (limit / max) * 38} y2={40 - (limit / max) * 38} strokeDasharray="1.5 1.5" vectorEffect="non-scaling-stroke" className="stroke-amber-500/70" strokeWidth={1} />
        )}
      </svg>
      {/* alvos de hover maiores que as barras */}
      <div className="absolute inset-0 flex">
        {Array.from({ length: n }, (_, k) => {
          const i = series.findIndex((p) => slot(p) === k);
          return <div key={k} className="h-full flex-1" onMouseEnter={() => setHover(i >= 0 ? i : null)} />;
        })}
      </div>
      {hp && (
        <div
          className="pointer-events-none absolute bottom-full z-10 mb-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] shadow-lg dark:border-slate-700 dark:bg-slate-800"
          style={{ left: `${(slot(hp) / n) * 100}%`, transform: `translateX(${slot(hp) > n * 0.8 ? '-95%' : slot(hp) < n * 0.2 ? '-5%' : '-50%'})` }}
        >
          <p className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">atraso {formatLag(hp.lagSec)}</p>
          <p className="text-slate-500 dark:text-slate-400">
            {hhmm(hp.at)} · enviado {formatBytes(hp.bytes)}
          </p>
        </div>
      )}
    </div>
  );
}

function CheckBadge({ db }: { db: DbCheck }) {
  const c = db.lastCheck;
  if (!c) return <span className="text-slate-400">{db.name}: ainda não conferida</span>;
  return (
    <span className={`inline-flex items-center gap-1 ${c.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`} title={c.detail}>
      {c.ok ? <IconCheckCircle className="h-3.5 w-3.5" /> : <IconAlertTriangle className="h-3.5 w-3.5" />}
      {db.name}: {c.ok ? 'cópia conferida' : 'cópia NÃO subiu'} {relativeTime(c.at)}
    </span>
  );
}

function SettingsModal({ mirror, onClose, onSaved }: { mirror: HealthMirror; onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState<Settings>(mirror.settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (k: keyof Settings, label: string, hint: string, opts: [number, string][]) => (
    <label className="block">
      <span className="text-sm font-medium text-slate-800 dark:text-slate-100">{label}</span>
      <select className="input mt-1 h-9 w-full py-0" value={s[k]} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })}>
        {!opts.some(([v]) => v === s[k]) && <option value={s[k]}>{s[k]}</option>}
        {opts.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">{hint}</span>
    </label>
  );
  async function save() {
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/cluster/replication/${mirror.sourceServerId}/settings`, { method: 'PATCH', body: JSON.stringify(s) }, 60_000);
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title={`Replicação de ${mirror.sourceName}`} description="Máquina do tempo, alerta de atraso e verificação da cópia." onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Máquina do tempo — quanto histórico guardar</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {field('keepMinutes', 'Um por minuto', 'na última…', [[15, '15 min'], [30, '30 min'], [60, '1 hora'], [120, '2 horas'], [360, '6 horas']])}
          {field('keepHours', 'Um por hora', 'nas últimas…', [[0, 'nenhum'], [12, '12 h'], [24, '24 h'], [48, '48 h'], [72, '3 dias']])}
          {field('keepDays', 'Um por dia', 'nos últimos…', [[0, 'nenhum'], [3, '3 dias'], [7, '7 dias'], [14, '14 dias'], [30, '30 dias']])}
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Os pontos ficam em {mirror.sourceName} e só ocupam o que mudou entre eles. Se o armazenamento replicado passar de 90%, ficam só os últimos 15
          minutos até ele crescer.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field('lagAlertSec', 'Avisar se a cópia atrasar mais de', 'Telegram, Discord, webhook e celular.', [[0, 'não avisar'], [120, '2 min'], [300, '5 min'], [900, '15 min'], [3600, '1 hora']])}
          {field('verifyEveryHours', 'Conferir a cópia dos bancos', `Sobe cada banco da cópia em ${mirror.targetName}, isolado, e consulta.`, [[0, 'nunca'], [6, 'a cada 6 h'], [12, 'a cada 12 h'], [24, '1× por dia'], [168, '1× por semana']])}
        </div>
        {error && <Alert variant="error">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary px-4 py-2 text-sm" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="btn-primary px-4 py-2 text-sm" onClick={save} disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Saúde da replicação (tela Cluster): atraso de cada projeto, quanto vai por
 * ciclo, gráfico das últimas horas, cópia conferida dos bancos e a entrada
 * da máquina do tempo.
 */
export function ReplicationHealth({ isAdmin, canOperate, onTimeMachine }: { isAdmin: boolean; canOperate: boolean; onTimeMachine: (applicationId: string, name: string) => void }) {
  const [data, setData] = useState<HealthData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<HealthMirror | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function load() {
    apiFetch<HealthData>('/cluster/replication/health')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar a replicação'));
  }
  useEffect(load, []);
  useAutoRefresh(load, 30_000);

  async function verify(m: HealthMirror) {
    setVerifying(m.sourceServerId);
    setNotice(null);
    try {
      const r = await apiFetch<{ checked: number; failed: number }>(`/cluster/replication/${m.sourceServerId}/verify`, { method: 'POST' }, 15 * 60_000);
      setNotice(r.checked === 0 ? 'Nenhum banco protegido para conferir.' : r.failed ? `${r.failed} de ${r.checked} banco(s) não subiram na cópia — veja abaixo.` : `${r.checked} banco(s) conferido(s): a cópia sobe e responde.`);
      load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Falha ao conferir');
    } finally {
      setVerifying(null);
    }
  }

  const mirrors = data?.mirrors.filter((m) => !m.promoted) ?? [];
  if (data && mirrors.length === 0) return null;

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 px-5 py-3 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Replicação e máquina do tempo</h2>
          <p className="max-w-2xl text-xs text-slate-500 dark:text-slate-400">
            Quanto cada cópia está atrás, o que vai por ciclo e se o banco da cópia realmente abre. Pela máquina do tempo dá pra consultar ou voltar um
            projeto para qualquer minuto guardado.
          </p>
        </div>
      </div>
      {error && (
        <div className="px-5 pt-3">
          <Alert variant="error">{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="px-5 pt-3">
          <Alert variant="info">{notice}</Alert>
        </div>
      )}
      {!data ? (
        <div className="space-y-2 p-5">
          <div className="h-12 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
          <div className="h-12 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
        </div>
      ) : (
        mirrors.map((m) => {
          const worst = Math.max(-1, ...m.projects.map((p) => p.lagSec ?? -1));
          const over = m.settings.lagAlertSec > 0 && worst > m.settings.lagAlertSec;
          const sentHour = m.projects.reduce((n, p) => n + p.bytesLastHour, 0);
          const dbs = m.projects.flatMap((p) => p.databases);
          const dbOk = dbs.filter((d) => d.lastCheck?.ok).length;
          const dbBad = dbs.filter((d) => d.lastCheck && !d.lastCheck.ok).length;
          return (
            <div key={m.sourceServerId} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-slate-50/60 px-5 py-3 dark:bg-slate-800/20">
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {m.sourceName} <span className="font-normal text-slate-400">→</span> {m.targetName}
                </p>
                <Stat label="pior atraso agora" value={formatLag(worst < 0 ? null : worst)} tone={over ? 'warn' : 'ok'} />
                <Stat label="enviado na última hora" value={formatBytes(sentHour)} />
                <Stat label="bancos conferidos" value={dbs.length ? `${dbOk}/${dbs.length}` : '—'} tone={dbBad ? 'bad' : 'ok'} />
                <Stat label="histórico" value={`${m.settings.keepMinutes} min · ${m.settings.keepHours} h · ${m.settings.keepDays} d`} />
                <div className="ml-auto flex gap-2">
                  {canOperate && dbs.length > 0 && (
                    <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => verify(m)} disabled={verifying != null}>
                      <IconRefresh className={`mr-1 inline h-3.5 w-3.5 ${verifying === m.sourceServerId ? 'animate-spin' : ''}`} />
                      {verifying === m.sourceServerId ? 'Conferindo…' : 'Conferir cópia agora'}
                    </button>
                  )}
                  {isAdmin && (
                    <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setEditing(m)} aria-label="Ajustes da replicação">
                      <IconSettings className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {m.projects.map((p) => {
                  const late = m.settings.lagAlertSec > 0 && (p.lagSec ?? 0) > m.settings.lagAlertSec;
                  return (
                    <li key={p.sub} className="grid grid-cols-1 items-center gap-x-4 gap-y-2 px-5 py-3 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)_auto]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{p.name}</p>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                              p.lagSec == null ? 'bg-slate-500/10 text-slate-500' : late ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                            }`}
                            title="Quanto a cópia está atrás dos dados de produção"
                          >
                            {p.lagSec == null ? 'sem dados' : `${formatLag(p.lagSec)} atrás`}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {p.lastCycleAt ? (
                            <>
                              último ciclo {relativeTime(p.lastCycleAt)} · {formatBytes(p.lastBytes)} em {p.lastSecs ?? 0} s
                              {p.lastKind === 'completo' && ' (cópia completa)'}
                              {p.failuresLastHour > 0 && <span className="text-amber-700 dark:text-amber-400"> · {p.failuresLastHour} falha(s) na última hora</span>}
                            </>
                          ) : (
                            'nenhum ciclo registrado ainda'
                          )}
                        </p>
                        {p.databases.length > 0 && (
                          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
                            {p.databases.map((d) => (
                              <CheckBadge key={d.name} db={d} />
                            ))}
                          </p>
                        )}
                      </div>
                      <LagBars series={p.series} limit={m.settings.lagAlertSec} windowHours={data.windowHours} />
                      <div className="flex justify-end">
                        {p.applicationId && (
                          <button type="button" className="btn-secondary whitespace-nowrap px-2.5 py-1 text-xs" onClick={() => onTimeMachine(p.applicationId!, p.name)}>
                            <IconClock className="mr-1 inline h-3.5 w-3.5" />
                            Máquina do tempo
                          </button>
                        )}
                        {!p.applicationId && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <IconDatabase className="h-3.5 w-3.5" /> só replicação
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
                {m.projects.length === 0 && <li className="px-5 py-3 text-xs text-slate-400">Nenhum projeto protegido neste servidor.</li>}
              </ul>
            </div>
          );
        })
      )}
      {editing && <SettingsModal mirror={editing} onClose={() => setEditing(null)} onSaved={load} />}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const cls = tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : tone === 'bad' ? 'text-red-700 dark:text-red-400' : 'text-slate-900 dark:text-white';
  return (
    <div className="leading-tight">
      <p className={`text-sm font-semibold tabular-nums ${cls}`}>{value}</p>
      <p className="text-[10px] text-slate-500 dark:text-slate-400">{label}</p>
    </div>
  );
}

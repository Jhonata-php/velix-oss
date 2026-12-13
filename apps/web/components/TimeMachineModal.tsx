'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { relativeTime } from '@/lib/relativeTime';
import { fmtDateTime, panelTimeZone } from '@/lib/time';
import { Modal } from './Modal';
import { Alert } from './Alert';
import { InstallLogModal } from './InstallLogModal';
import { IconClock, IconDatabase, IconRefresh, IconTerminal, IconTrash } from './icons';

interface Point {
  ts: string;
  at: string;
  tier?: 'minute' | 'hour' | 'day' | 'older';
}

interface Sandbox {
  id: string;
  container: string;
  service: string;
  point: string;
  at: string | null;
  expiresAt: string | null;
  state: string;
  engine: string;
}

interface Timeline {
  app: { id: string; name: string; slug: string };
  server: { id: string; name: string };
  copyServer: { id: string; name: string } | null;
  own: boolean;
  keep: { minutes: number; hours: number; days: number };
  points: Point[];
  undo: Point[];
  sandboxes: Sandbox[];
  databases: { name: string; engine: string; lastCheck: { ok: boolean; detail: string; checkedAt: string } | null }[];
}

const TTL: [number, string][] = [
  [30, '30 min'],
  [120, '2 horas'],
  [480, '8 horas'],
  [1440, '24 horas'],
];

/** "2026-10-19 14:03" no fuso do painel — comparável como texto. */
function minuteKey(iso: string | Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: panelTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

function hm(iso: string) {
  return fmtDateTime(iso, { hour: '2-digit', minute: '2-digit' });
}

function full(iso: string) {
  return fmtDateTime(iso, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function untilText(iso: string | null) {
  if (!iso) return '';
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  if (min <= 0) return 'expirando';
  return min < 90 ? `some em ${min} min` : `some em ${Math.round(min / 60)} h`;
}

function Chip({ p, label, selected, onClick }: { p: Point; label: string; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={full(p.at)}
      className={`rounded-md border px-2 py-1 text-xs tabular-nums transition ${
        selected
          ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
          : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-500/60'
      }`}
    >
      {label}
    </button>
  );
}

function QueryBox({ appId, sb }: { appId: string; sb: Sandbox }) {
  const [sql, setSql] = useState(sb.engine === 'mysql' ? 'SHOW DATABASES;' : 'SELECT datname FROM pg_database WHERE NOT datistemplate;');
  const [db, setDb] = useState('');
  const [out, setOut] = useState<{ ok: boolean; output: string; ms: number } | null>(null);
  const [running, setRunning] = useState(false);
  async function run() {
    setRunning(true);
    try {
      setOut(await apiFetch(`/cluster/time-machine/${appId}/sandboxes/${sb.id}/query`, { method: 'POST', body: JSON.stringify({ sql, database: db }) }, 90_000));
    } catch (e) {
      setOut({ ok: false, output: e instanceof Error ? e.message : 'Falha', ms: 0 });
    } finally {
      setRunning(false);
    }
  }
  if (sb.engine !== 'postgres' && sb.engine !== 'mysql') {
    return <p className="mt-2 text-xs text-slate-500">Consulta pela tela só para PostgreSQL e MySQL/MariaDB. A cópia está de pé no container {sb.container} (sem rede).</p>;
  }
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input h-8 w-44 py-0 text-xs" placeholder="banco (opcional)" value={db} onChange={(e) => setDb(e.target.value)} />
        <span className="text-[11px] text-slate-400">É uma cópia descartável: pode consultar e até alterar à vontade, nada chega em produção.</span>
      </div>
      <textarea
        className="input min-h-[84px] w-full font-mono text-xs"
        value={sql}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void run();
        }}
        spellCheck={false}
      />
      <div className="flex items-center gap-2">
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={run} disabled={running || !sql.trim()}>
          {running ? 'Executando…' : 'Executar'}
        </button>
        <span className="text-[11px] text-slate-400">⌘/Ctrl + Enter</span>
        {out && <span className={`ml-auto text-[11px] ${out.ok ? 'text-slate-400' : 'text-red-600 dark:text-red-400'}`}>{out.ok ? `${out.ms} ms` : 'erro'}</span>}
      </div>
      {out && (
        <pre className="max-h-72 overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">{out.output.trim() || '(sem resultado)'}</pre>
      )}
    </div>
  );
}

/**
 * Máquina do tempo de um projeto: os pontos guardados pela replicação (um por
 * minuto, por hora, por dia), abrir uma cópia isolada de um ponto pra
 * consultar e restaurar o projeto inteiro — sempre guardando o estado atual
 * antes, pra poder desfazer.
 */
export function TimeMachineModal({ applicationId, name, isAdmin, canOperate, onClose }: { applicationId: string; name: string; isAdmin: boolean; canOperate: boolean; onClose: () => void }) {
  const [data, setData] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [service, setService] = useState('');
  const [ttl, setTtl] = useState(120);
  const [opening, setOpening] = useState(false);
  const [openMsg, setOpenMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [queryOf, setQueryOf] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ point: string; at: string; undo: boolean } | null>(null);
  const [restoring, setRestoring] = useState<{ point: string } | null>(null);
  const [jump, setJump] = useState('');

  function load() {
    apiFetch<Timeline>(`/cluster/time-machine/${applicationId}`, {}, 45_000)
      .then((d) => {
        setData(d);
        setError(null);
        setService((s) => s || d.databases[0]?.name || '');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar a máquina do tempo'));
  }
  useEffect(load, [applicationId]);

  const groups = useMemo(() => {
    const pts = data?.points ?? [];
    return [
      { key: 'minute', title: `Última ${data && data.keep.minutes >= 120 ? `${Math.round(data.keep.minutes / 60)} h` : 'hora'} — um por minuto`, items: pts.filter((p) => p.tier === 'minute'), label: (p: Point) => hm(p.at) },
      { key: 'hour', title: `Últimas ${data?.keep.hours ?? 24} h — um por hora`, items: pts.filter((p) => p.tier === 'hour'), label: (p: Point) => hm(p.at) },
      {
        key: 'day',
        title: `Dias anteriores — um por dia`,
        items: pts.filter((p) => p.tier === 'day' || p.tier === 'older'),
        label: (p: Point) => fmtDateTime(p.at, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
      },
    ].filter((g) => g.items.length > 0);
  }, [data]);

  const selected = data?.points.find((p) => p.ts === sel) ?? null;

  /** "Antes de 14:03": o ponto mais novo de um minuto anterior a esse horário (hoje, ou ontem se ainda não chegou). */
  function jumpTo(hhmm: string) {
    setJump(hhmm);
    if (!data || !/^\d{2}:\d{2}$/.test(hhmm)) return;
    const nowKey = minuteKey(new Date());
    let target = `${nowKey.slice(0, 10)} ${hhmm}`;
    if (target > nowKey) target = `${minuteKey(new Date(Date.now() - 86_400_000)).slice(0, 10)} ${hhmm}`;
    const p = data.points.find((x) => minuteKey(x.at) < target);
    setSel(p?.ts ?? null);
  }

  async function openCopy() {
    if (!sel) return;
    setOpening(true);
    setOpenMsg(null);
    try {
      const r = await apiFetch<{ id: string; ready: boolean; detail: string }>(
        `/cluster/time-machine/${applicationId}/sandboxes`,
        { method: 'POST', body: JSON.stringify({ point: sel, service, ttlMin: ttl }) },
        240_000,
      );
      setOpenMsg({ ok: r.ready, text: r.ready ? `Cópia aberta e respondendo (${r.detail}).` : `A cópia subiu, mas ainda não respondeu: ${r.detail}` });
      setQueryOf(r.id);
      load();
    } catch (e) {
      setOpenMsg({ ok: false, text: e instanceof Error ? e.message : 'Falha ao abrir a cópia' });
    } finally {
      setOpening(false);
    }
  }

  async function closeCopy(id: string) {
    try {
      await apiFetch(`/cluster/time-machine/${applicationId}/sandboxes/${id}`, { method: 'DELETE' }, 60_000);
      if (queryOf === id) setQueryOf(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao encerrar a cópia');
    }
  }

  if (restoring && data) {
    return (
      <InstallLogModal
        serverId={data.server.id}
        op="replication-restore"
        params={{ applicationId, point: restoring.point }}
        title={`Restaurando ${data.app.name}`}
        onDone={load}
        onClose={() => {
          setRestoring(null);
          setSel(null);
          load();
        }}
      />
    );
  }

  return (
    <Modal title={`Máquina do tempo · ${name}`} icon={<IconClock className="h-5 w-5" />} description={data ? `Pontos guardados em ${data.server.name}${data.copyServer ? `, com cópia em ${data.copyServer.name}` : ''}.` : undefined} onClose={onClose} maxWidth="max-w-3xl">
      {error && <Alert variant="error">{error}</Alert>}
      {!data && !error && <div className="h-40 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />}
      {data && (
        <div className="space-y-5">
          {!data.own && (
            <Alert variant="warning">
              {data.server.name} não está marcado como o servidor onde {data.app.name} roda agora (cercado depois de uma queda, ou mudança em andamento). Dá
              pra consultar os pontos, mas restaurar só no servidor que serve o projeto.
            </Alert>
          )}

          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-500/5 px-3 py-2.5 text-sm ring-1 ring-indigo-500/15">
            <IconClock className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span className="text-slate-700 dark:text-slate-200">Algo deu errado às</span>
            <input type="time" className="input h-8 w-28 py-0 text-sm" value={jump} onChange={(e) => jumpTo(e.target.value)} aria-label="Horário do problema" />
            <span className="text-xs text-slate-500 dark:text-slate-400">→ escolho o último ponto do minuto anterior.</span>
            {jump && !sel && <span className="text-xs text-amber-700 dark:text-amber-400">Nenhum ponto guardado antes desse horário.</span>}
          </div>

          {data.points.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhum ponto guardado ainda — o primeiro aparece no próximo ciclo da replicação.</p>
          ) : (
            <div className="space-y-3">
              {groups.map((g) => (
                <div key={g.key}>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {g.title} <span className="font-normal normal-case">({g.items.length})</span>
                  </p>
                  <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto pr-1">
                    {g.items.map((p) => (
                      <Chip key={p.ts} p={p} label={g.label(p)} selected={sel === p.ts} onClick={() => setSel(sel === p.ts ? null : p.ts)} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {selected && (
            <div className="rounded-xl border border-indigo-200 p-4 dark:border-indigo-500/30">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {full(selected.at)} <span className="font-normal text-slate-400">· {relativeTime(selected.at)}</span>
              </p>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/40">
                  <p className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-100">
                    <IconDatabase className="h-4 w-4 text-indigo-600 dark:text-indigo-400" /> Abrir uma cópia para consultar
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Sobe o banco desse ponto num container à parte, sem rede. Produção nem percebe.</p>
                  {data.databases.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-400">Este projeto não tem banco protegido.</p>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {data.databases.length > 1 && (
                        <select className="input h-8 w-auto py-0 text-xs" value={service} onChange={(e) => setService(e.target.value)}>
                          {data.databases.map((d) => (
                            <option key={d.name} value={d.name}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <select className="input h-8 w-auto py-0 text-xs" value={ttl} onChange={(e) => setTtl(Number(e.target.value))} aria-label="Some depois de">
                        {TTL.map(([v, l]) => (
                          <option key={v} value={v}>
                            some em {l}
                          </option>
                        ))}
                      </select>
                      <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={!canOperate || opening} onClick={openCopy}>
                        {opening ? 'Subindo a cópia…' : 'Abrir cópia'}
                      </button>
                    </div>
                  )}
                </div>
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/40">
                  <p className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-100">
                    <IconRefresh className="h-4 w-4 text-amber-600" /> Voltar o projeto para este ponto
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Todos os dados do projeto (banco e arquivos). Para por uns segundos; o estado de agora fica guardado para desfazer.
                  </p>
                  <button
                    type="button"
                    className="btn-danger mt-2 px-3 py-1.5 text-xs"
                    disabled={!isAdmin || !data.own}
                    title={!isAdmin ? 'Só administradores' : !data.own ? 'Restaure no servidor onde o projeto roda' : undefined}
                    onClick={() => setConfirm({ point: selected.ts, at: selected.at, undo: false })}
                  >
                    Restaurar para {hm(selected.at)}
                  </button>
                </div>
              </div>
              {openMsg && (
                <div className="mt-3">
                  <Alert variant={openMsg.ok ? 'success' : 'warning'}>{openMsg.text}</Alert>
                </div>
              )}
            </div>
          )}

          {data.sandboxes.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Cópias abertas</p>
              <ul className="space-y-2">
                {data.sandboxes.map((sb) => (
                  <li key={sb.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className={`h-2 w-2 rounded-full ${sb.state === 'running' ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      <span className="font-medium text-slate-800 dark:text-slate-100">{sb.service}</span>
                      <span className="text-slate-500 dark:text-slate-400">como estava em {sb.at ? full(sb.at) : sb.point}</span>
                      <span className="text-slate-400">· {untilText(sb.expiresAt)}</span>
                      <div className="ml-auto flex gap-2">
                        <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setQueryOf(queryOf === sb.id ? null : sb.id)} disabled={!canOperate}>
                          <IconTerminal className="mr-1 inline h-3.5 w-3.5" />
                          {queryOf === sb.id ? 'Fechar consulta' : 'Consultar'}
                        </button>
                        <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => closeCopy(sb.id)} disabled={!canOperate} aria-label="Encerrar cópia">
                          <IconTrash className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {queryOf === sb.id && <QueryBox appId={applicationId} sb={sb} />}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {data.undo.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Desfazer uma restauração</p>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs dark:divide-slate-800 dark:border-slate-700">
                {data.undo.map((u) => (
                  <li key={u.ts} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className="text-slate-700 dark:text-slate-200">Estado guardado antes da restauração de {full(u.at)}</span>
                    <span className="text-slate-400">· {relativeTime(u.at)}</span>
                    {isAdmin && data.own && (
                      <button type="button" className="ml-auto font-medium text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => setConfirm({ point: `undo-${u.ts}`, at: u.at, undo: true })}>
                        Voltar para este estado
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-[11px] text-slate-400">
            Guardando {data.keep.minutes} min minuto a minuto, {data.keep.hours} h de hora em hora e {data.keep.days} dias, um por dia. Ajuste na engrenagem do
            painel de replicação.
          </p>
        </div>
      )}

      {confirm && data && (
        <Modal title={confirm.undo ? 'Desfazer a restauração?' : `Voltar ${data.app.name} no tempo?`} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {confirm.undo ? (
              <>Os dados de {data.app.name} voltam para o estado guardado antes da restauração de {full(confirm.at)}.</>
            ) : (
              <>
                Todos os dados de <strong>{data.app.name}</strong> (bancos e arquivos protegidos) voltam para <strong>{full(confirm.at)}</strong>. O que foi
                gravado depois disso sai de produção.
              </>
            )}
          </p>
          <ul className="mt-3 space-y-1 text-xs text-slate-500 dark:text-slate-400">
            <li>• O projeto para por alguns segundos em {data.server.name} e sobe de novo.</li>
            <li>• Antes da troca, o estado de agora é guardado — aparece em “Desfazer uma restauração” por 7 dias.</li>
            <li>• Se o projeto não subir com os dados desse ponto, ele volta sozinho para o estado de antes.</li>
            <li>• A cópia em {data.copyServer?.name ?? 'outro servidor'} acompanha no próximo ciclo.</li>
          </ul>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn-secondary px-4 py-2 text-sm" onClick={() => setConfirm(null)}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn-danger px-4 py-2 text-sm"
              onClick={() => {
                setRestoring({ point: confirm.point });
                setConfirm(null);
              }}
            >
              {confirm.undo ? 'Desfazer' : 'Restaurar agora'}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

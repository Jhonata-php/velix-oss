'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from './Alert';

export interface PanelStandbyStatus {
  peer: string | null;
  reachable: boolean;
  ready: boolean;
  version: string | null;
  panelVersion: string;
  preparedAt: string | null;
  error: string | null;
  errorAt: string | null;
  running: boolean;
  /** O que falta (versão, imagens, marcador) — null quando pronto. */
  issue: string | null;
  /** O preparo automático ainda vai tentar (em até 5 min). */
  autoPending: boolean;
  /** Regra panel-standby da auto-correção, quando ela está cuidando dele. */
  autoHeal: { attempts: number; nextAttemptAt: string | null; gaveUpAt: string | null; lastError: string | null; waiting: string | null } | null;
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
      <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="text-sm text-slate-800 dark:text-slate-100">{children}</dd>
    </div>
  );
}

/**
 * Painel reserva: a cópia do painel no outro nó, que o vigia sobe se o
 * servidor do painel cair. Ele se prepara sozinho depois de cada atualização;
 * aqui aparece o estado, e o motivo quando o preparo falhou.
 */
export function PanelStandbyCard({ isAdmin, onPrepare, onMove }: { isAdmin: boolean; onPrepare: () => void; onMove: (peer: string) => void }) {
  const [st, setSt] = useState<PanelStandbyStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    apiFetch<PanelStandbyStatus>('/cluster/panel-standby')
      .then((d) => {
        setSt(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao ler o painel reserva'));
  }
  useEffect(load, []);
  useAutoRefresh(load, 30_000);

  if (error) return <Alert variant="error">{error}</Alert>;
  if (!st) return <div className="card h-40 animate-pulse" />;
  if (!st.peer) {
    return (
      <section className="card p-5">
        <h2 className="section-title">Painel reserva</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Ative o cluster para o painel ter uma cópia pronta no outro servidor.</p>
      </section>
    );
  }

  const heal = st.autoHeal;
  const state = st.running
    ? { label: 'preparando agora', cls: 'text-sky-700 bg-sky-500/10 dark:text-sky-400' }
    : st.ready && !st.error
      ? { label: 'pronto', cls: 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-400' }
      : st.autoPending
        ? { label: 'atualizando sozinho', cls: 'text-sky-700 bg-sky-500/10 dark:text-sky-400' }
        : { label: 'precisa de atenção', cls: 'text-red-700 bg-red-500/10 dark:text-red-400' };

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="section-title">Painel reserva em {st.peer}</h2>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${state.cls}`}>{state.label}</span>
          </div>
          <p className="mt-1 max-w-2xl text-xs text-slate-500 dark:text-slate-400">
            Se o servidor do painel cair, o vigia sobe esta cópia. Depois de cada atualização ela se prepara sozinha — nada roda lá até uma queda.
          </p>
        </div>
        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            {st.ready && !st.running && (
              <button type="button" onClick={() => onMove(st.peer!)} className="btn-secondary px-3 py-1.5 text-xs">
                Mover o painel para {st.peer}
              </button>
            )}
            <button type="button" onClick={onPrepare} disabled={st.running} className="btn-secondary px-3 py-1.5 text-xs">
              {st.running ? 'Preparando…' : 'Preparar agora'}
            </button>
          </div>
        )}
      </div>

      {(st.error || st.issue || !st.reachable) && !st.running && (
        <div className="mt-4">
          {st.autoPending && st.issue ? (
            <Alert variant="info">
              {st.issue[0].toUpperCase() + st.issue.slice(1)}. O Velix prepara sozinho em até 5 minutos.
            </Alert>
          ) : !st.reachable ? (
            <Alert variant="warning">Sem acesso a {st.peer} agora — não deu pra conferir o painel reserva.</Alert>
          ) : st.error ? (
            <Alert variant="error" title="O último preparo falhou">
              <p>{st.error}</p>
              <p className="mt-1 text-xs opacity-90">
                {heal?.gaveUpAt
                  ? `A auto-correção tentou ${heal.attempts} vez(es) e parou — o alerta está aberto. Corrija o motivo e use “Preparar agora”.`
                  : heal?.nextAttemptAt
                    ? `A auto-correção tenta de novo às ${hhmm(heal.nextAttemptAt)} (${heal.attempts} tentativa(s) até agora).`
                    : heal?.waiting
                      ? `Auto-correção: ${heal.waiting}.`
                      : 'A auto-correção tenta de novo algumas vezes e abre um alerta se não resolver.'}
              </p>
            </Alert>
          ) : (
            <Alert variant="warning">{st.issue![0].toUpperCase() + st.issue!.slice(1)}.</Alert>
          )}
        </div>
      )}

      <dl className="mt-4 divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
        <Row label="Versão">
          {st.version ?? '—'}
          {st.version && st.version !== st.panelVersion && <span className="text-slate-400"> (painel na {st.panelVersion})</span>}
        </Row>
        <Row label="Preparado">{st.preparedAt ? relativeTime(st.preparedAt) : 'nunca'}</Row>
        {st.errorAt && <Row label="Última falha">{relativeTime(st.errorAt)}</Row>}
      </dl>
    </section>
  );
}

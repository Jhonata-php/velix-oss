'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { IconAlertTriangle, IconCheckCircle, IconChevronDown, IconRefresh, IconX } from './icons';

type Level = 'ok' | 'warn' | 'fail';

export type ReadinessAction =
  | { kind: 'optimize-databases'; serverId: string; label: string }
  | { kind: 'prepare-standby'; serverId: string; label: string }
  | { kind: 'move-panel'; serverId: string; label: string }
  | { kind: 'sync-agents'; label: string };

interface ReadinessItem {
  key: string;
  title: string;
  level: Level;
  details: { level: Level; text: string }[];
  why: string;
  fix: string | null;
  actions: ReadinessAction[];
}

interface PairReadiness {
  nodes: { id: string; name: string }[];
  level: Level;
  items: ReadinessItem[];
  checkedAt: string;
}

const LEVEL: Record<Level, { dot: string; text: string; badge: string; label: string }> = {
  ok: { dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400', badge: 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-400', label: 'Pronto' },
  warn: { dot: 'bg-amber-400', text: 'text-amber-700 dark:text-amber-400', badge: 'text-amber-700 bg-amber-500/10 dark:text-amber-400', label: 'Atenção' },
  fail: { dot: 'bg-red-500', text: 'text-red-700 dark:text-red-400', badge: 'text-red-700 bg-red-500/10 dark:text-red-400', label: 'Não está pronto' },
};

function LevelIcon({ level }: { level: Level }) {
  const cls = `h-4 w-4 shrink-0 ${LEVEL[level].text}`;
  if (level === 'ok') return <IconCheckCircle className={cls} />;
  if (level === 'warn') return <IconAlertTriangle className={cls} />;
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-500 text-white">
      <IconX className="h-2.5 w-2.5" />
    </span>
  );
}

function Item({ item, isAdmin, onAction }: { item: ReadinessItem; isAdmin: boolean; onAction: (a: ReadinessAction) => void }) {
  const [open, setOpen] = useState(item.level !== 'ok');
  return (
    <li className="py-2.5">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2.5 text-left">
        <LevelIcon level={item.level} />
        <span className="flex-1 text-sm font-medium text-slate-800 dark:text-slate-100">{item.title}</span>
        <IconChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="mt-1.5 space-y-1.5 pl-[26px] text-xs">
          <ul className="space-y-0.5">
            {item.details.map((d, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${LEVEL[d.level].dot}`} />
                <span className={d.level === 'ok' ? 'text-slate-600 dark:text-slate-300' : LEVEL[d.level].text}>{d.text}</span>
              </li>
            ))}
          </ul>
          <p className="text-slate-500 dark:text-slate-400">
            <span className="font-medium">Por quê: </span>
            {item.why}
          </p>
          {item.fix && (
            <p className="text-slate-600 dark:text-slate-300">
              <span className="font-medium">O que fazer: </span>
              {item.fix}
            </p>
          )}
          {isAdmin && item.actions.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {item.actions.map((a, i) => (
                <button key={i} type="button" onClick={() => onAction(a)} className="btn-secondary px-3 py-1.5 text-xs">
                  {a.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export type { PairReadiness, ReadinessItem, Level as ReadinessLevel };
export { LEVEL as READINESS_LEVEL, LevelIcon as ReadinessIcon };

/** Leitura do "Pronto para failover?" — a página usa no resumo do topo e no checklist. */
export function useReadiness() {
  const [pairs, setPairs] = useState<PairReadiness[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  function load(refresh = false) {
    if (refresh) setChecking(true);
    apiFetch<{ pairs: PairReadiness[] }>(`/cluster/readiness${refresh ? '?refresh=1' : ''}`)
      .then((r) => {
        setPairs(r.pairs);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao conferir'))
      .finally(() => setChecking(false));
  }
  useEffect(() => load(), []);
  useAutoRefresh(() => load(), 60_000);
  return { pairs, error, checking, load };
}

/**
 * "Pronto para failover?" por par do cluster: a API confere sozinha a cada
 * 3 min (espaço, bancos, vigia, painel reserva…) e aqui só mostra o resultado.
 */
export function FailoverReadiness({
  readiness: { pairs, error, checking, load },
  isAdmin,
  onAction,
}: {
  readiness: ReturnType<typeof useReadiness>;
  isAdmin: boolean;
  onAction: (a: ReadinessAction) => void;
}) {
  if (pairs && pairs.length === 0) return null;

  return (
    <>
      {(pairs ?? [null]).map((p, idx) => (
        <section key={p ? p.nodes.map((n) => n.id).join(':') : idx} className="card p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Pronto para failover?{p && <span className="font-normal text-slate-500 dark:text-slate-400"> · {p.nodes.map((n) => n.name).join(' ⇄ ')}</span>}
                </h2>
                {p && (
                  <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${LEVEL[p.level].badge}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${LEVEL[p.level].dot}`} />
                    {LEVEL[p.level].label}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                O que precisa estar certo antes de uma queda — conferido sozinho a cada 3 min
                {p ? `, última vez ${relativeTime(p.checkedAt)}` : ''}.
              </p>
            </div>
            <button type="button" onClick={() => load(true)} disabled={checking || !pairs} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <IconRefresh className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
              {checking ? 'Conferindo…' : 'Conferir agora'}
            </button>
          </div>
          {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
          {!p ? (
            !error && <p className="mt-3 text-xs text-slate-400">Conferindo os dois nós…</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
              {p.items.map((it) => (
                <Item key={it.key} item={it} isAdmin={isAdmin} onAction={onAction} />
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  );
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { IconRefresh, IconSearch } from './icons';

type Source = 'service' | 'container' | 'network';
type Level = 'error' | 'warn' | 'info';

interface LogsResponse {
  source: Source;
  lines: { text: string; level: Level }[];
  errors: number;
  warnings: number;
  readAt: string;
}

const SOURCES: { key: Source; label: string; hint: string }[] = [
  { key: 'network', label: 'UniFi Network', hint: 'server.log do app Network: adoção, aparelhos, inform.' },
  { key: 'container', label: 'Container', hint: 'Saída do container do UniFi OS (Podman).' },
  { key: 'service', label: 'Serviço', hint: 'Journal do uosserver.service e do atualizador (systemd): subidas, quedas, atualizações.' },
];

const LEVEL_CLASS: Record<Level, string> = {
  error: 'text-red-400',
  warn: 'text-amber-300',
  info: 'text-slate-300',
};

/** Aba "Logs": as três fontes de log do UniFi, com filtro de erros e busca. */
export function HostAppLogs({ projectId }: { projectId: string }) {
  const [source, setSource] = useState<Source>('network');
  const [lines, setLines] = useState(300);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [query, setQuery] = useState('');
  const [data, setData] = useState<LogsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function load() {
    setLoading(true);
    setError(null);
    apiFetch<LogsResponse>(`/host-apps/${projectId}/logs?source=${source}&lines=${lines}`, {}, 70_000)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao ler os logs'))
      .finally(() => setLoading(false));
  }
  useEffect(load, [projectId, source, lines]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.lines ?? []).filter((l) => (!onlyProblems || l.level !== 'info') && (!q || l.text.toLowerCase().includes(q)));
  }, [data, onlyProblems, query]);

  return (
    <section className="card space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-slate-200 p-0.5 dark:border-slate-700" role="tablist">
          {SOURCES.map((s) => (
            <button
              key={s.key}
              role="tab"
              aria-selected={source === s.key}
              onClick={() => setSource(s.key)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium ${source === s.key ? 'bg-indigo-500 text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <select value={lines} onChange={(e) => setLines(Number(e.target.value))} className="input w-auto py-1 text-xs" aria-label="Quantidade de linhas">
          {[100, 300, 1000, 2000].map((n) => (
            <option key={n} value={n}>
              {n} linhas
            </option>
          ))}
        </select>
        <button onClick={load} disabled={loading} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs disabled:opacity-50">
          <IconRefresh className="h-3.5 w-3.5" aria-hidden />
          {loading ? 'Lendo…' : 'Atualizar'}
        </button>
      </div>
      <p className="text-xs text-slate-400">{SOURCES.find((s) => s.key === source)?.hint}</p>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
          Só erros e avisos
        </label>
        {data && (
          <span className="text-xs">
            <span className={data.errors ? 'text-red-500' : 'text-slate-400'}>{data.errors} erro(s)</span>
            <span className="text-slate-400"> · </span>
            <span className={data.warnings ? 'text-amber-500' : 'text-slate-400'}>{data.warnings} aviso(s)</span>
          </span>
        )}
        <div className="relative ml-auto min-w-[10rem] flex-1 sm:max-w-xs">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} className="input py-1 pl-8 text-xs" placeholder="Filtrar…" aria-label="Filtrar linhas" />
        </div>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {!data && !error ? (
        <Skeleton className="h-72" />
      ) : (
        <pre className="max-h-[60vh] min-h-[12rem] overflow-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] leading-relaxed">
          {shown.length === 0 ? (
            <span className="text-slate-500">{onlyProblems || query ? 'Nenhuma linha com esse filtro.' : 'Sem linhas.'}</span>
          ) : (
            shown.map((l, i) => (
              <div key={i} className={`whitespace-pre-wrap break-all ${LEVEL_CLASS[l.level]}`}>
                {l.text}
              </div>
            ))
          )}
        </pre>
      )}
    </section>
  );
}

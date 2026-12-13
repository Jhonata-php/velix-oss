'use client';

import { useState } from 'react';
import { IconChevronDown } from '@/components/icons';

type Data = Record<string, unknown>;
interface Server {
  name: string;
  status: string;
  isLocal?: boolean;
  cpu?: number | null;
  memory?: number | null;
  disk?: number | null;
}

/** Uma linha que diz, em português, o que cada parte do diagnóstico contém. */
export function summarize(key: string, data: Data): string {
  const part = data[key] as Record<string, unknown> | unknown[] | undefined;
  if (!part) return 'Nada coletado.';
  if (!Array.isArray(part) && typeof part === 'object' && 'error' in part) return String(part.error);
  switch (key) {
    case 'version': {
      const v = part as { installed?: string; latest?: string | null; updateAvailable?: boolean };
      const panel = data.panel as { runningOn?: string | null; onStandby?: boolean } | undefined;
      return [
        `Velix ${v.installed ?? '?'}`,
        v.updateAvailable && v.latest ? `(tem a ${v.latest})` : null,
        panel?.runningOn ? `· painel em ${panel.runningOn}${panel.onStandby ? ' (reserva)' : ''}` : null,
      ]
        .filter(Boolean)
        .join(' ');
    }
    case 'servers': {
      const list = part as Server[];
      const off = list.filter((s) => s.status !== 'ONLINE').length;
      return `${list.length} servidor(es)${off ? `, ${off} fora do ar` : ', todos no ar'}: ${list.map((s) => s.name).join(', ')}`;
    }
    case 'cluster': {
      const c = part as { replication?: unknown[]; events?: unknown[] };
      const r = c.replication?.length ?? 0;
      return r ? `${r} cópia(s) entre servidores, ${c.events?.length ?? 0} evento(s) recente(s)` : 'Sem replicação configurada';
    }
    case 'alerts': {
      const a = part as { open?: unknown[]; recent?: unknown[] };
      return `${a.open?.length ?? 0} alerta(s) aberto(s), ${a.recent?.length ?? 0} aviso(s) recente(s)`;
    }
    case 'logs': {
      const l = part as { lines?: string };
      const n = l.lines ? l.lines.split('\n').length : 0;
      return n ? `${n} linhas do log da API, com senhas e tokens removidos` : 'Log vazio';
    }
  }
  return '';
}

function raw(key: string, data: Data) {
  if (key === 'logs') return ((data.logs as { lines?: string } | undefined)?.lines ?? '').trim() || '(vazio)';
  const value = key === 'version' ? { ...(data.version as object), panel: data.panel } : data[key];
  return JSON.stringify(value, null, 2);
}

export function DiagnosticsSection({
  sectionKey,
  label,
  hint,
  data,
  checked,
  onToggle,
}: {
  sectionKey: string;
  label: string;
  hint: string;
  data: Data | null;
  checked?: boolean;
  onToggle?: (v: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const selectable = onToggle !== undefined;
  return (
    <div className={`transition ${selectable && !checked ? 'opacity-60' : ''}`}>
      <div className="flex items-start gap-3 px-4 py-3">
        {selectable && (
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onToggle?.(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 rounded accent-indigo-600"
            aria-label={`Enviar ${label}`}
          />
        )}
        <button type="button" onClick={() => setOpen(!open)} className="min-w-0 flex-1 text-left" disabled={!data}>
          <span className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-800 dark:text-slate-100">{label}</span>
            {data && <IconChevronDown className={`h-3.5 w-3.5 text-slate-400 transition ${open ? '' : '-rotate-90'}`} />}
          </span>
          <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">
            {data ? summarize(sectionKey, data) : <span className="inline-block h-3 w-48 animate-pulse rounded bg-slate-200 align-middle dark:bg-slate-700" />}
          </span>
          {!data && <span className="sr-only">{hint}</span>}
        </button>
      </div>
      {open && data && (
        <pre className="mx-4 mb-3 max-h-72 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-300">{raw(sectionKey, data)}</pre>
      )}
    </div>
  );
}

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { apiFetch, ApiError } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { CATEGORY_META, PRIORITY_META, shortTime, STATUS_META, SUPPORT_CHANGED_EVENT, type SupportList, type SupportTicketRow, type TicketStatus } from '@/lib/support';
import { Alert } from '@/components/Alert';
import { IconAlertTriangle, IconChevronRight, IconInbox, IconKey, IconPlus } from '@/components/icons';

type Filter = 'active' | 'resolved' | 'all';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'active', label: 'Em andamento' },
  { key: 'resolved', label: 'Resolvidos' },
  { key: 'all', label: 'Todos' },
];

export default function SupportPage() {
  const [data, setData] = useState<SupportList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('active');

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<SupportList>('/support/tickets', {}, 30_000));
      setError(null);
      window.dispatchEvent(new Event(SUPPORT_CHANGED_EVENT));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível carregar os chamados.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useAutoRefresh(load, 30_000);

  const tickets = useMemo(() => {
    const all = data?.tickets ?? [];
    if (filter === 'active') return all.filter((t) => t.status !== 'resolved');
    if (filter === 'resolved') return all.filter((t) => t.status === 'resolved');
    return all;
  }, [data, filter]);

  const counts = useMemo(() => {
    const all = data?.tickets ?? [];
    return { active: all.filter((t) => t.status !== 'resolved').length, resolved: all.filter((t) => t.status === 'resolved').length, all: all.length };
  }, [data]);
  const waiting = (data?.tickets ?? []).filter((t) => t.status === 'waiting_customer').length;

  return (
    <div className="mx-auto w-full max-w-4xl">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="page-title text-2xl">Suporte</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Fale com a equipe do Velix. A resposta chega aqui, no app e no seu e-mail.</p>
        </div>
        {data?.connected !== false && (
          <Link href="/support/new" className="btn-primary flex items-center gap-2 px-4 py-2 text-sm">
            <IconPlus className="h-4 w-4" />
            Abrir chamado
          </Link>
        )}
      </div>

      {error && (
        <div className="mb-4">
          <Alert variant="error">{error}</Alert>
        </div>
      )}

      {data && !data.connected && <NotConnected />}

      {data?.offline && (
        <div className="mb-4">
          <Alert variant="warning">O Velix Cloud não respondeu agora — mostrando o que este painel já sabia. Novas respostas aparecem assim que ele voltar.</Alert>
        </div>
      )}

      {waiting > 0 && filter !== 'resolved' && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <IconAlertTriangle className="h-4 w-4 shrink-0" />
          {waiting === 1 ? 'Um chamado está aguardando uma resposta sua.' : `${waiting} chamados estão aguardando uma resposta sua.`}
        </div>
      )}

      {data && data.tickets.length > 0 && (
        <div className="mb-3 flex gap-1">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" onClick={() => setFilter(f.key)} className={`tab-pill flex items-center gap-1.5 py-1.5 ${filter === f.key ? 'tab-pill-active' : ''}`}>
              {f.label}
              <span className={`text-xs tabular-nums ${filter === f.key ? 'text-white/70' : 'text-slate-400'}`}>{counts[f.key]}</span>
            </button>
          ))}
        </div>
      )}

      {!data && !error && <ListSkeleton />}

      {data && data.connected && data.tickets.length === 0 && <Empty />}

      {data && data.tickets.length > 0 && tickets.length === 0 && (
        <div className="card px-6 py-12 text-center text-sm text-slate-500">{filter === 'active' ? 'Nenhum chamado em andamento. 🎉' : 'Nenhum chamado resolvido ainda.'}</div>
      )}

      {tickets.length > 0 && (
        <ul className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
          {tickets.map((t) => (
            <TicketRow key={t.id} t={t} />
          ))}
        </ul>
      )}
    </div>
  );
}

function StatusChip({ status }: { status: TicketStatus }) {
  const s = STATUS_META[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${s.chip}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}

function TicketRow({ t }: { t: SupportTicketRow }) {
  return (
    <li>
      <Link href={`/support/${t.id}`} className="row-hover flex items-center gap-3 px-4 py-3.5 sm:px-5">
        <span className="flex w-2 shrink-0 justify-center self-start pt-2">{t.unread && <span className="h-2 w-2 rounded-full bg-indigo-500 shadow-[0_0_0_3px_rgba(99,102,241,0.18)]" />}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`min-w-0 flex-1 truncate text-[15px] ${t.unread ? 'font-semibold text-slate-900 dark:text-white' : 'font-medium text-slate-800 dark:text-slate-100'}`}>{t.subject}</span>
            <span className="shrink-0 text-xs tabular-nums text-slate-400">{shortTime(t.lastMessageAt)}</span>
          </span>
          {t.preview && <span className="mt-0.5 line-clamp-1 text-[13px] text-slate-500 dark:text-slate-400">{t.preview}</span>}
          <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusChip status={t.status} />
            {(t.priority === 'high' || t.priority === 'urgent') && (
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PRIORITY_META[t.priority].chip}`}>{PRIORITY_META[t.priority].label}</span>
            )}
            <span className="text-[11px] text-slate-400">
              #{t.number} · {CATEGORY_META[t.category]?.label ?? t.category}
              {t.requesterName && ` · ${t.requesterName}`}
            </span>
          </span>
        </span>
        <IconChevronRight className="h-4 w-4 shrink-0 text-slate-300 dark:text-slate-600" />
      </Link>
    </li>
  );
}

function ListSkeleton() {
  return (
    <div className="card divide-y divide-slate-100 dark:divide-slate-800">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="space-y-2.5 px-5 py-4">
          <div className="h-3.5 w-1/2 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-3 w-3/4 animate-pulse rounded bg-slate-100 dark:bg-slate-800/60" />
          <div className="h-4 w-24 animate-pulse rounded-full bg-slate-100 dark:bg-slate-800/60" />
        </div>
      ))}
    </div>
  );
}

function Empty() {
  return (
    <div className="card flex flex-col items-center px-6 py-14 text-center">
      <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
        <IconInbox className="h-7 w-7" />
      </span>
      <p className="text-base font-semibold text-slate-900 dark:text-white">Nenhum chamado ainda</p>
      <p className="mt-1.5 max-w-sm text-sm text-slate-500 dark:text-slate-400">
        Algo não funciona, ficou com dúvida ou tem uma ideia? Abra um chamado — vai junto um diagnóstico do painel (você vê e escolhe o que mandar) pra equipe entender sem precisar de print de tudo.
      </p>
      <Link href="/support/new" className="btn-primary mt-5 flex items-center gap-2 px-4 py-2 text-sm">
        <IconPlus className="h-4 w-4" />
        Abrir chamado
      </Link>
    </div>
  );
}

function NotConnected() {
  return (
    <div className="card flex flex-col items-center px-6 py-14 text-center">
      <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
        <IconKey className="h-7 w-7" />
      </span>
      <p className="text-base font-semibold text-slate-900 dark:text-white">Conecte ao Velix Cloud pra falar com o suporte</p>
      <p className="mt-1.5 max-w-sm text-sm text-slate-500 dark:text-slate-400">O chamado chega na equipe pela licença deste painel. Leva um minuto: é só vincular à sua conta.</p>
      <Link href="/settings?tab=license" className="btn-primary mt-5 px-4 py-2 text-sm">
        Abrir Licença
      </Link>
    </div>
  );
}

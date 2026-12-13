'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { fmtDateTime } from '@/lib/time';
import { CATEGORY_META, PRIORITY_META, STATUS_META, SUPPORT_CHANGED_EVENT, type SupportTicketDetail } from '@/lib/support';
import { Alert } from '@/components/Alert';
import { SupportComposer, SupportMessages } from '@/components/support/SupportChat';
import { DiagnosticsSection } from '@/components/support/DiagnosticsPreview';
import { IconCheck, IconCheckCircle, IconChevronDown, IconChevronLeft, IconRefresh, IconShield } from '@/components/icons';

const SECTION_LABEL: Record<string, string> = {
  version: 'Versão do Velix',
  servers: 'Servidores',
  cluster: 'Cluster e replicação',
  alerts: 'Alertas recentes',
  logs: 'Logs da API',
};

export default function SupportTicketPage() {
  const { id } = useParams<{ id: string }>();
  const justCreated = useSearchParams().get('novo') === '1';
  const [t, setT] = useState<SupportTicketDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDiag, setShowDiag] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);

  const load = useCallback(async () => {
    try {
      const d = await apiFetch<SupportTicketDetail>(`/support/tickets/${id}`, {}, 30_000);
      setT(d);
      setError(null);
      window.dispatchEvent(new Event(SUPPORT_CHANGED_EVENT));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível abrir o chamado.');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);
  // Conversa aberta: confere a cada 15 s (a resposta também chega por push).
  useAutoRefresh(() => document.visibilityState === 'visible' && void load(), 15_000);

  useEffect(() => {
    const n = t?.messages.length ?? 0;
    if (n !== lastCount.current) {
      const first = lastCount.current === 0;
      lastCount.current = n;
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: first ? 'auto' : 'smooth', block: 'end' }));
    }
  }, [t?.messages.length]);

  async function send(body: string, files: File[]) {
    const form = new FormData();
    form.set('body', body);
    files.forEach((f) => form.append('files', f, f.name));
    try {
      setT(await apiFetch<SupportTicketDetail>(`/support/tickets/${id}/messages`, { method: 'POST', body: form }, 120_000));
    } catch (err) {
      throw new Error(err instanceof ApiError ? err.message : 'Não foi possível enviar.');
    }
  }

  async function setStatus(status: 'resolved' | 'open') {
    setBusy(true);
    try {
      setT(await apiFetch<SupportTicketDetail>(`/support/tickets/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }));
      window.dispatchEvent(new Event(SUPPORT_CHANGED_EVENT));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível mudar o estado.');
    } finally {
      setBusy(false);
    }
  }

  if (!t) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <BackLink />
        {error ? (
          <Alert variant="error">{error}</Alert>
        ) : (
          <div className="space-y-4">
            <div className="h-7 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
            <div className="h-24 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-800/60" />
          </div>
        )}
      </div>
    );
  }

  const st = STATUS_META[t.status];
  const resolved = t.status === 'resolved';
  const diag = t.diagnostics && Object.keys(SECTION_LABEL).filter((k) => k in t.diagnostics!);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col">
      <BackLink />

      <header className="mb-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-slate-400">
              Chamado #{t.number} · {CATEGORY_META[t.category]?.label} · aberto {fmtDateTime(t.createdAt, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
            </p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-900 dark:text-white sm:text-2xl">{t.subject}</h1>
          </div>
          {resolved ? (
            <button type="button" disabled={busy} onClick={() => void setStatus('open')} className="btn-secondary px-3 py-1.5 text-sm">
              Reabrir
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void setStatus('resolved')}
              className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-sm"
              title="Resolveu? Marque e o chamado fecha — dá pra reabrir depois"
            >
              {busy ? <IconRefresh className="h-4 w-4 animate-spin" /> : <IconCheck className="h-4 w-4 text-emerald-500" />}
              Marcar como resolvido
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${st.chip}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
            {st.label}
          </span>
          <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${PRIORITY_META[t.priority].chip}`}>Prioridade {PRIORITY_META[t.priority].label.toLowerCase()}</span>
          <span className="text-xs text-slate-400">{st.hint}</span>
        </div>
      </header>

      {justCreated && t.messages.length <= 1 && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
          <IconCheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Chamado enviado. A equipe do Velix já foi avisada — você recebe a resposta aqui, no app e por e-mail.</span>
        </div>
      )}

      {error && (
        <div className="mb-4">
          <Alert variant="error">{error}</Alert>
        </div>
      )}

      <div className="pb-4">
        <SupportMessages messages={t.messages} />
        <div ref={bottomRef} />
      </div>

      {diag && diag.length > 0 && (
        <div className="mb-4 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
          <button type="button" onClick={() => setShowDiag(!showDiag)} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs text-slate-500 transition hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-900">
            <IconShield className="h-3.5 w-3.5 text-emerald-500" />
            <span className="flex-1">Diagnóstico enviado junto: {diag.map((k, i) => (i === 0 ? SECTION_LABEL[k] : SECTION_LABEL[k].charAt(0).toLowerCase() + SECTION_LABEL[k].slice(1))).join(', ')}</span>
            <IconChevronDown className={`h-3.5 w-3.5 transition ${showDiag ? '' : '-rotate-90'}`} />
          </button>
          {showDiag && (
            <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
              {diag.map((k) => (
                <DiagnosticsSection key={k} sectionKey={k} label={SECTION_LABEL[k]} hint="" data={t.diagnostics ?? null} />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-[5] -mx-1 bg-gradient-to-t from-slate-50 via-slate-50 to-transparent px-1 pb-1 pt-4 dark:from-slate-950 dark:via-slate-950 md:bottom-0 md:pb-4">
        {resolved && (
          <p className="mb-2 text-center text-xs text-slate-500 dark:text-slate-400">Chamado resolvido. Se escrever de novo, ele reabre.</p>
        )}
        <SupportComposer onSend={send} placeholder={resolved ? 'Escrever reabre o chamado…' : 'Responder ao suporte…'} />
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/support" className="-ml-1.5 mb-3 inline-flex w-fit items-center gap-0.5 rounded-lg px-1.5 py-1 text-sm font-medium text-indigo-600 transition hover:bg-indigo-500/10 dark:text-indigo-400">
      <IconChevronLeft className="h-4 w-4" />
      Suporte
    </Link>
  );
}

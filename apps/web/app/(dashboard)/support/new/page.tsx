'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import {
  ACCEPT_ATTACHMENTS,
  addPendingFiles,
  CATEGORY_META,
  PRIORITY_META,
  SUPPORT_CHANGED_EVENT,
  type PendingFile,
  type SupportTicketDetail,
  type TicketCategory,
  type TicketPriority,
} from '@/lib/support';
import { Alert } from '@/components/Alert';
import { PendingFiles } from '@/components/support/SupportChat';
import { DiagnosticsSection } from '@/components/support/DiagnosticsPreview';
import { IconAlertTriangle, IconChevronLeft, IconFileText, IconPlus, IconRefresh, IconShield, IconZap, IconInbox } from '@/components/icons';

interface DiagnosticsResponse {
  sections: { key: string; label: string; hint: string }[];
  data: Record<string, unknown>;
}

const CATEGORY_ICON: Record<TicketCategory, React.ComponentType<{ className?: string }>> = {
  problem: IconAlertTriangle,
  question: IconInbox,
  billing: IconFileText,
  suggestion: IconZap,
};

// Cobrança e sugestão quase nunca precisam de log nem de servidor.
const DEFAULT_SECTIONS: Record<TicketCategory, string[]> = {
  problem: ['version', 'servers', 'cluster', 'alerts', 'logs'],
  question: ['version', 'servers'],
  billing: ['version'],
  suggestion: ['version'],
};

export default function NewSupportTicketPage() {
  const router = useRouter();
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<TicketCategory>('problem');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [diag, setDiag] = useState<DiagnosticsResponse | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [sections, setSections] = useState<Set<string>>(new Set(DEFAULT_SECTIONS.problem));
  const [touchedSections, setTouchedSections] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    apiFetch<DiagnosticsResponse>('/support/diagnostics', {}, 45_000)
      .then(setDiag)
      .catch((err) => setDiagError(err instanceof ApiError ? err.message : 'Não foi possível montar o diagnóstico.'));
  }, []);

  function pickCategory(c: TicketCategory) {
    setCategory(c);
    // Enquanto a pessoa não mexeu nas caixinhas, acompanha a categoria.
    if (!touchedSections) setSections(new Set(DEFAULT_SECTIONS[c]));
  }

  function addFiles(list: FileList | File[]) {
    const r = addPendingFiles(files, list);
    setFiles(r.files);
    if (r.error) setError(r.error);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (subject.trim().length < 3) return setError('Escreva um assunto.');
    if (!body.trim()) return setError('Descreva o que está acontecendo.');
    setSending(true);
    try {
      const form = new FormData();
      form.set('subject', subject.trim());
      form.set('category', category);
      form.set('priority', priority);
      form.set('body', body.trim());
      form.set('sections', JSON.stringify([...sections]));
      files.forEach((f) => form.append('files', f.file, f.file.name));
      const t = await apiFetch<SupportTicketDetail>('/support/tickets', { method: 'POST', body: form }, 120_000);
      window.dispatchEvent(new Event(SUPPORT_CHANGED_EVENT));
      router.replace(`/support/${t.id}?novo=1`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível abrir o chamado.');
      setSending(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl">
      <Link href="/support" className="-ml-1.5 mb-3 inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-sm font-medium text-indigo-600 transition hover:bg-indigo-500/10 dark:text-indigo-400">
        <IconChevronLeft className="h-4 w-4" />
        Suporte
      </Link>
      <h1 className="page-title text-2xl">Abrir chamado</h1>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Conte o que aconteceu. A equipe do Velix responde por aqui, no app e no seu e-mail.</p>

      <form onSubmit={submit} className="mt-6 space-y-6">
        <section>
          <p className="field-label">Sobre o que é?</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(Object.keys(CATEGORY_META) as TicketCategory[]).map((c) => {
              const Icon = CATEGORY_ICON[c];
              const on = category === c;
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => pickCategory(c)}
                  aria-pressed={on}
                  className={`focus-ring flex flex-col items-start gap-2 rounded-xl border p-3 text-left transition ${
                    on
                      ? 'border-indigo-500 bg-indigo-50/70 ring-1 ring-indigo-500 dark:bg-indigo-500/10'
                      : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-slate-600'
                  }`}
                >
                  <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${on ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>
                    <Icon className="h-4 w-4" />
                  </span>
                  <span>
                    <span className="block text-sm font-medium text-slate-900 dark:text-white">{CATEGORY_META[c].label}</span>
                    <span className="block text-[11px] leading-snug text-slate-500 dark:text-slate-400">{CATEGORY_META[c].hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section>
          <label htmlFor="subject" className="field-label">
            Assunto
          </label>
          <input
            id="subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={160}
            className="input"
            placeholder={category === 'problem' ? 'Ex.: Site fora do ar depois do deploy' : category === 'billing' ? 'Ex.: Nota fiscal de outubro' : 'Resuma em uma frase'}
            autoFocus
          />
        </section>

        <section>
          <p className="field-label">Prioridade</p>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/70 sm:grid-cols-4">
            {(Object.keys(PRIORITY_META) as TicketPriority[]).map((p) => {
              const on = priority === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriority(p)}
                  aria-pressed={on}
                  className={`rounded-lg px-3 py-2 text-left transition ${on ? 'bg-white shadow-sm ring-1 ring-indigo-500/60 dark:bg-slate-950 dark:ring-indigo-400/60' : 'hover:bg-white/50 dark:hover:bg-slate-900/40'}`}
                >
                  <span className={`block text-sm font-medium ${on ? (p === 'urgent' ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white') : 'text-slate-600 dark:text-slate-300'}`}>
                    {PRIORITY_META[p].label}
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">{PRIORITY_META[p].hint}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section>
          <label htmlFor="body" className="field-label">
            Descrição
          </label>
          <div
            className={`rounded-xl border bg-white transition dark:bg-slate-900 ${
              dragging ? 'border-indigo-400 ring-4 ring-indigo-500/10' : 'border-slate-300 focus-within:border-indigo-500 focus-within:ring-4 focus-within:ring-indigo-500/10 dark:border-slate-700'
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
            }}
          >
            <textarea
              id="body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData.files);
                if (pasted.length) {
                  e.preventDefault();
                  addFiles(pasted);
                }
              }}
              rows={7}
              maxLength={20000}
              placeholder={'O que você fez, o que esperava e o que aconteceu.\nCole prints aqui com Ctrl/⌘+V ou arraste arquivos.'}
              className="block w-full resize-y rounded-t-xl bg-transparent px-3.5 py-3 text-base outline-none placeholder:text-slate-400 sm:text-sm"
            />
            <div className="space-y-3 border-t border-slate-100 px-3 py-2.5 dark:border-slate-800">
              <PendingFiles files={files} onRemove={(k) => setFiles(files.filter((f) => f.key !== k))} />
              <div className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => fileRef.current?.click()} className="btn-ghost flex items-center gap-1.5 px-2 py-1.5 text-xs">
                  <IconPlus className="h-4 w-4" />
                  Anexar prints ou arquivos
                </button>
                <span className="text-[11px] text-slate-400">Até 6 · 8 MB cada · imagem, PDF ou texto</span>
              </div>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept={ACCEPT_ATTACHMENTS}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </section>

        <section>
          <div className="mb-2 flex items-end justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-slate-800 dark:text-slate-100">Diagnóstico do painel</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Vai junto pra equipe entender sem pedir print. Toque numa parte pra ver exatamente o que será enviado.</p>
            </div>
            <span className="shrink-0 text-xs tabular-nums text-slate-400">
              {sections.size}/{diag?.sections.length ?? 5}
            </span>
          </div>
          <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
            {diagError ? (
              <div className="p-4">
                <Alert variant="warning">{diagError} O chamado pode ser aberto mesmo assim.</Alert>
              </div>
            ) : (
              (diag?.sections ?? FALLBACK_SECTIONS).map((s) => (
                <DiagnosticsSection
                  key={s.key}
                  sectionKey={s.key}
                  label={s.label}
                  hint={s.hint}
                  data={diag?.data ?? null}
                  checked={sections.has(s.key)}
                  onToggle={(v) => {
                    setTouchedSections(true);
                    const next = new Set(sections);
                    if (v) next.add(s.key);
                    else next.delete(s.key);
                    setSections(next);
                  }}
                />
              ))
            )}
            <p className="flex items-start gap-2 bg-slate-50/80 px-4 py-2.5 text-[11px] leading-relaxed text-slate-500 dark:bg-white/[0.02] dark:text-slate-400">
              <IconShield className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-500" />
              Nunca vai .env, senhas, chaves SSH nem tokens — e o que aparecer parecido com isso nos logs é apagado antes de sair do servidor.
            </p>
          </div>
        </section>

        {error && <Alert variant="error">{error}</Alert>}

        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[5] -mx-4 flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/90 px-4 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90 sm:mx-0 sm:rounded-xl sm:border md:bottom-4">
          <Link href="/support" className="btn-secondary px-4 py-2 text-sm">
            Cancelar
          </Link>
          <button type="submit" disabled={sending} className="btn-primary flex items-center gap-2 px-5 py-2 text-sm">
            {sending && <IconRefresh className="h-4 w-4 animate-spin" />}
            {sending ? 'Enviando…' : 'Enviar chamado'}
          </button>
        </div>
      </form>
    </div>
  );
}

const FALLBACK_SECTIONS = [
  { key: 'version', label: 'Versão do Velix', hint: '' },
  { key: 'servers', label: 'Servidores', hint: '' },
  { key: 'cluster', label: 'Cluster e replicação', hint: '' },
  { key: 'alerts', label: 'Alertas recentes', hint: '' },
  { key: 'logs', label: 'Logs da API', hint: '' },
];

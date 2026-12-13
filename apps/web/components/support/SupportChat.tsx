'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ACCEPT_ATTACHMENTS,
  addPendingFiles,
  attachmentURL,
  clockTime,
  formatBytes,
  type PendingFile,
  type SupportAttachment,
  type SupportMessage,
} from '@/lib/support';
import { fmtDate, fmtDateTime } from '@/lib/time';
import { IconCheck, IconDownload, IconFileText, IconPlus, IconRefresh, IconX } from '@/components/icons';

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function dayLabel(iso: string) {
  const d = new Date(iso).toDateString();
  if (d === new Date().toDateString()) return 'Hoje';
  if (d === new Date(Date.now() - 86_400_000).toDateString()) return 'Ontem';
  return fmtDate(iso, { weekday: 'long', day: '2-digit', month: 'long' });
}

/** Marca do suporte: o "V" do Velix num círculo. */
function TeamAvatar() {
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 ring-1 ring-slate-900/10 dark:bg-white">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-white.png" alt="" className="h-4 w-4 dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo.png" alt="" className="hidden h-4 w-4 dark:block" />
    </span>
  );
}

function Attachment({ a, mine, onOpen }: { a: SupportAttachment; mine: boolean; onOpen: (url: string, a: SupportAttachment) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const image = a.contentType.startsWith('image/');

  useEffect(() => {
    if (!image) return;
    let alive = true;
    attachmentURL(a.id)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [a.id, image]);

  async function download() {
    const u = url ?? (await attachmentURL(a.id).catch(() => null));
    if (!u) return;
    const link = document.createElement('a');
    link.href = u;
    link.download = a.filename;
    link.click();
  }

  if (image && !failed) {
    return (
      <button
        type="button"
        onClick={() => url && onOpen(url, a)}
        title={a.filename}
        className="group relative block h-32 w-44 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800"
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={a.filename} className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]" />
        ) : (
          <span className="block h-full w-full animate-pulse bg-slate-200 dark:bg-slate-700" />
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={download}
      className={`flex max-w-[17rem] items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs transition ${
        mine ? 'border-indigo-200 bg-indigo-50 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10' : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700'
      }`}
    >
      <IconFileText className="h-5 w-5 shrink-0 text-slate-400" />
      <span className="min-w-0">
        <span className="block truncate font-medium text-slate-700 dark:text-slate-200">{a.filename}</span>
        <span className="block text-slate-400">{formatBytes(a.size)}</span>
      </span>
      <IconDownload className="h-3.5 w-3.5 shrink-0 text-slate-400" />
    </button>
  );
}

function Lightbox({ image, onClose }: { image: { url: string; a: SupportAttachment } | null; onClose: () => void }) {
  useEffect(() => {
    if (!image) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [image, onClose]);
  if (!image) return null;
  return (
    <div className="overlay-fade fixed inset-0 z-40 flex flex-col bg-slate-950/90 backdrop-blur-sm" onClick={onClose}>
      <div className="flex items-center justify-between gap-3 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-sm text-slate-300">
        <span className="truncate">{image.a.filename}</span>
        <div className="flex items-center gap-1">
          <a href={image.url} download={image.a.filename} onClick={(e) => e.stopPropagation()} className="rounded-lg p-2.5 hover:bg-white/10" aria-label="Baixar">
            <IconDownload className="h-4 w-4" />
          </a>
          <button type="button" onClick={onClose} className="rounded-lg p-2.5 hover:bg-white/10" aria-label="Fechar">
            <IconX className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.url} alt={image.a.filename} className="max-h-full max-w-full rounded-lg shadow-2xl" onClick={(e) => e.stopPropagation()} />
      </div>
    </div>
  );
}

export function SupportMessages({ messages }: { messages: SupportMessage[] }) {
  const [image, setImage] = useState<{ url: string; a: SupportAttachment } | null>(null);
  let lastDay = '';

  return (
    <div className="space-y-5">
      {messages.map((m, i) => {
        const day = new Date(m.createdAt).toDateString();
        const divider =
          day !== lastDay ? (
            <div className="flex items-center gap-3 pb-1">
              <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              <span className="text-[11px] font-medium capitalize text-slate-400">{dayLabel(m.createdAt)}</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
            </div>
          ) : null;
        lastDay = day;

        if (m.authorKind === 'system') {
          return (
            <div key={m.id} className="space-y-3">
              {divider}
              <p className="mx-auto max-w-md px-6 text-center text-xs leading-relaxed text-slate-400">
                <IconCheck className="-mt-0.5 mr-1 inline h-3.5 w-3.5 text-emerald-500" />
                {m.body} <span className="whitespace-nowrap text-slate-300 dark:text-slate-600">· {clockTime(m.createdAt)}</span>
              </p>
            </div>
          );
        }

        const mine = m.authorKind === 'customer';
        const sameAsPrev = i > 0 && messages[i - 1].authorKind === m.authorKind && messages[i - 1].authorName === m.authorName && !divider;
        return (
          <div key={m.id} className="space-y-3">
            {divider}
            <div className={`flex items-end gap-2.5 ${mine ? 'flex-row-reverse' : ''} ${sameAsPrev ? '-mt-3' : ''}`}>
              {mine ? (
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-indigo-700 text-[11px] font-semibold text-white ${sameAsPrev ? 'invisible' : ''}`}
                  title={m.authorName}
                >
                  {initials(m.authorName || 'Você')}
                </span>
              ) : (
                <span className={sameAsPrev ? 'invisible' : ''}>
                  <TeamAvatar />
                </span>
              )}
              <div className={`flex min-w-0 max-w-[min(40rem,84%)] flex-col ${mine ? 'items-end' : 'items-start'}`}>
                {!sameAsPrev && (
                  <span className="mb-1 px-1 text-[11px] text-slate-400">
                    <span className="font-medium text-slate-600 dark:text-slate-300">{mine ? m.authorName || 'Você' : m.authorName || 'Suporte Velix'}</span>
                    {!mine && <span className="ml-1 rounded bg-indigo-500/10 px-1 py-px text-[9.5px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-300">Suporte</span>}
                    <span title={fmtDateTime(m.createdAt)}> · {clockTime(m.createdAt)}</span>
                  </span>
                )}
                {m.body && (
                  <div
                    className={`whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-[14px] leading-relaxed ${
                      mine
                        ? 'rounded-br-md bg-indigo-600 text-white'
                        : 'rounded-bl-md border border-slate-200 bg-white text-slate-800 shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
                    }`}
                  >
                    {m.body}
                  </div>
                )}
                {m.attachments.length > 0 && (
                  <div className={`mt-2 flex flex-wrap gap-2 ${mine ? 'justify-end' : ''}`}>
                    {m.attachments.map((a) => (
                      <Attachment key={a.id} a={a} mine={mine} onOpen={(url) => setImage({ url, a })} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
      <Lightbox image={image} onClose={() => setImage(null)} />
    </div>
  );
}

/** Fila de anexos com prévia e "tirar". Usada no chamado novo e na resposta. */
export function PendingFiles({ files, onRemove }: { files: PendingFile[]; onRemove: (key: string) => void }) {
  useEffect(() => () => files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), [files]);
  if (files.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {files.map((f) => (
        <div key={f.key} className="relative">
          {f.preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={f.preview} alt={f.file.name} className="h-16 w-16 rounded-lg border border-slate-200 object-cover dark:border-slate-700" />
          ) : (
            <div className="flex h-16 w-32 flex-col justify-center rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
              <span className="truncate font-medium text-slate-700 dark:text-slate-200">{f.file.name}</span>
              <span className="text-slate-400">{formatBytes(f.file.size)}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => onRemove(f.key)}
            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-white shadow ring-2 ring-white dark:bg-slate-100 dark:text-slate-900 dark:ring-slate-900"
            aria-label={`Tirar ${f.file.name}`}
          >
            <IconX className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function SupportComposer({
  disabledReason,
  placeholder = 'Escreva sua mensagem…',
  onSend,
}: {
  disabledReason?: string | null;
  placeholder?: string;
  onSend: (body: string, files: File[]) => Promise<void>;
}) {
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [body]);

  function add(list: FileList | File[]) {
    const r = addPendingFiles(files, list);
    setFiles(r.files);
    setError(r.error);
  }

  async function send() {
    if (sending || disabledReason) return;
    if (!body.trim() && files.length === 0) {
      textRef.current?.focus();
      return;
    }
    setSending(true);
    setError(null);
    try {
      await onSend(body.trim(), files.map((f) => f.file));
      setBody('');
      setFiles([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className={`rounded-2xl border bg-white p-2 shadow-[0_8px_24px_-16px_rgba(15,23,42,0.35)] transition dark:bg-slate-900 ${
        dragging ? 'border-indigo-400 ring-4 ring-indigo-500/10' : 'border-slate-200 focus-within:border-indigo-400 focus-within:ring-4 focus-within:ring-indigo-500/10 dark:border-slate-700'
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) add(e.dataTransfer.files);
      }}
    >
      {files.length > 0 && (
        <div className="px-2 pb-1 pt-2">
          <PendingFiles files={files} onRemove={(k) => setFiles(files.filter((f) => f.key !== k))} />
        </div>
      )}
      <div className="flex items-end gap-1.5">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={!!disabledReason}
          className="icon-btn mb-0.5"
          aria-label="Anexar print ou arquivo"
          title="Anexar print ou arquivo (ou cole com Ctrl/⌘+V)"
        >
          <IconPlus className="h-5 w-5" />
        </button>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={ACCEPT_ATTACHMENTS}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) add(e.target.files);
            e.target.value = '';
          }}
        />
        <textarea
          ref={textRef}
          value={body}
          rows={1}
          disabled={!!disabledReason}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files);
            if (pasted.length) {
              e.preventDefault();
              add(pasted);
            }
          }}
          placeholder={disabledReason ?? placeholder}
          className="min-h-[40px] flex-1 resize-none bg-transparent px-1 py-2 text-base outline-none placeholder:text-slate-400 disabled:cursor-not-allowed sm:text-sm"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending || !!disabledReason || (!body.trim() && files.length === 0)}
          className="btn-primary mb-0.5 flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-sm"
        >
          {sending ? <IconRefresh className="h-4 w-4 animate-spin" /> : null}
          Enviar
        </button>
      </div>
      {error && <p className="px-2 pb-1 pt-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

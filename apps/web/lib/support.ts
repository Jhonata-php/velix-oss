import { useEffect, useState } from 'react';
import { apiFetch, getToken } from './api';
import { fmtDate, fmtDateTime } from './time';

export type TicketStatus = 'open' | 'answered' | 'waiting_customer' | 'resolved';
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TicketCategory = 'problem' | 'question' | 'billing' | 'suggestion';

export interface SupportAttachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}

export interface SupportMessage {
  id: string;
  authorKind: 'customer' | 'team' | 'system';
  authorName: string;
  body: string;
  createdAt: string;
  attachments: SupportAttachment[];
}

/** Linha da lista (espelho local do painel). */
export interface SupportTicketRow {
  id: string;
  number: number;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  requesterId: string | null;
  requesterName: string;
  preview: string;
  messageCount: number;
  createdAt: string;
  lastMessageAt: string;
  teamUpdatedAt: string | null;
  seenAt: string | null;
  unread: boolean;
}

export interface SupportTicketDetail {
  id: string;
  number: number;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  requesterName: string;
  createdAt: string;
  lastMessageAt: string;
  resolvedAt: string | null;
  diagnostics?: Record<string, unknown>;
  messages: SupportMessage[];
}

export interface SupportList {
  connected: boolean;
  offline: boolean;
  tickets: SupportTicketRow[];
}

export const STATUS_META: Record<TicketStatus, { label: string; hint: string; dot: string; chip: string }> = {
  open: { label: 'Aberto', hint: 'Com a equipe do suporte', dot: 'bg-indigo-500', chip: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300' },
  waiting_customer: { label: 'Aguardando você', hint: 'O suporte precisa de uma resposta sua', dot: 'bg-amber-500', chip: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  answered: { label: 'Respondido', hint: 'O suporte respondeu', dot: 'bg-sky-500', chip: 'bg-sky-500/10 text-sky-700 dark:text-sky-300' },
  resolved: { label: 'Resolvido', hint: 'Chamado encerrado', dot: 'bg-emerald-500', chip: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
};

export const PRIORITY_META: Record<TicketPriority, { label: string; hint: string; chip: string }> = {
  low: { label: 'Baixa', hint: 'Quando der', chip: 'bg-slate-500/10 text-slate-500 dark:text-slate-400' },
  normal: { label: 'Normal', hint: 'Atrapalha, mas dá pra seguir', chip: 'bg-slate-500/10 text-slate-600 dark:text-slate-300' },
  high: { label: 'Alta', hint: 'Algo importante parou', chip: 'bg-orange-500/10 text-orange-700 dark:text-orange-300' },
  urgent: { label: 'Urgente', hint: 'Produção fora do ar', chip: 'bg-red-500/10 text-red-600 dark:text-red-400' },
};

export const CATEGORY_META: Record<TicketCategory, { label: string; hint: string }> = {
  problem: { label: 'Problema', hint: 'Algo não funciona como deveria' },
  question: { label: 'Dúvida', hint: 'Como fazer alguma coisa no Velix' },
  billing: { label: 'Cobrança', hint: 'Plano, pagamento e nota fiscal' },
  suggestion: { label: 'Sugestão', hint: 'Ideia pra melhorar o Velix' },
};

export function shortTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d} d`;
  return fmtDate(iso, { day: '2-digit', month: 'short' });
}

export function clockTime(iso: string) {
  return fmtDateTime(iso, { hour: '2-digit', minute: '2-digit' });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const SUPPORT_CHANGED_EVENT = 'velix-support-changed';
export const MAX_ATTACHMENTS = 6;
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const ACCEPT_ATTACHMENTS = 'image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,.log,.txt';

/** Badge do menu: respostas do suporte que ninguém deste painel abriu. */
export function useSupportUnread(intervalMs = 60_000) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () =>
      apiFetch<{ unread: number }>('/support/status')
        .then((s) => alive && setUnread(s.unread))
        .catch(() => {});
    load();
    const id = setInterval(() => document.visibilityState === 'visible' && load(), intervalMs);
    window.addEventListener(SUPPORT_CHANGED_EVENT, load);
    window.addEventListener('focus', load);
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener(SUPPORT_CHANGED_EVENT, load);
      window.removeEventListener('focus', load);
    };
  }, [intervalMs]);
  return unread;
}

/** O anexo exige a sessão (Bearer), então vira blob: URL em vez de <img src> direto. */
const blobs = new Map<string, Promise<string>>();
export function attachmentURL(id: string): Promise<string> {
  let p = blobs.get(id);
  if (!p) {
    p = fetch(`/api/support/attachments/${id}`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } }).then((r) => {
      if (!r.ok) throw new Error('anexo');
      return r.blob().then((b) => URL.createObjectURL(b));
    });
    p.catch(() => blobs.delete(id));
    blobs.set(id, p);
  }
  return p;
}

export interface PendingFile {
  key: string;
  file: File;
  preview: string | null;
}

/** Junta arquivos novos aos que já estão na fila, respeitando limite e tamanho. */
export function addPendingFiles(current: PendingFile[], incoming: FileList | File[]): { files: PendingFile[]; error: string | null } {
  const next = [...current];
  let error: string | null = null;
  for (const file of Array.from(incoming)) {
    if (next.length >= MAX_ATTACHMENTS) {
      error = `No máximo ${MAX_ATTACHMENTS} anexos por mensagem.`;
      break;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      error = `"${file.name}" passa de 8 MB.`;
      continue;
    }
    // Print colado vem como "image.png": dá um nome que diga o que é.
    const named = file.name === 'image.png' ? new File([file], `print-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`, { type: file.type }) : file;
    next.push({ key: `${named.name}-${named.size}-${Math.random()}`, file: named, preview: named.type.startsWith('image/') ? URL.createObjectURL(named) : null });
  }
  return { files: next, error };
}

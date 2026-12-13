import { BadRequestException } from '@nestjs/common';

/** Partes do diagnóstico que a pessoa pode ver e desmarcar antes de enviar. */
export const DIAGNOSTIC_SECTIONS = [
  { key: 'version', label: 'Versão do Velix', hint: 'Versão instalada, a mais nova e onde o painel está rodando' },
  { key: 'servers', label: 'Servidores', hint: 'Nome, estado, sistema, Docker e uso de CPU, memória e disco' },
  { key: 'cluster', label: 'Cluster e replicação', hint: 'Cópias entre servidores, failover e eventos recentes' },
  { key: 'alerts', label: 'Alertas recentes', hint: 'Alertas abertos e os últimos avisos enviados' },
  { key: 'logs', label: 'Logs da API', hint: 'Últimas linhas do log do painel, sem senhas nem tokens' },
] as const;

export type DiagnosticSection = (typeof DIAGNOSTIC_SECTIONS)[number]['key'];

const SECTION_KEYS = new Set<string>(DIAGNOSTIC_SECTIONS.map((s) => s.key));

export function normalizeSections(input: unknown): DiagnosticSection[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((s): s is DiagnosticSection => typeof s === 'string' && SECTION_KEYS.has(s)))];
}

export const TICKET_CATEGORIES = ['problem', 'question', 'billing', 'suggestion'] as const;
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const MAX_ATTACHMENTS = 6;
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export interface AttachmentInput {
  filename: string;
  /** base64, como o Velix Cloud recebe. */
  data: string;
}

export interface UploadedFileLike {
  originalname: string;
  size: number;
  buffer: Buffer;
}

/** Arquivos que chegaram por multipart → anexos pro Velix Cloud (que confere o tipo pelo conteúdo). */
export function attachmentsFromUploads(files: UploadedFileLike[] | undefined): AttachmentInput[] {
  const list = files ?? [];
  if (list.length > MAX_ATTACHMENTS) throw new BadRequestException(`No máximo ${MAX_ATTACHMENTS} anexos por mensagem.`);
  return list.map((f) => {
    if (!f.size) throw new BadRequestException(`"${f.originalname}" está vazio.`);
    if (f.size > MAX_ATTACHMENT_BYTES) throw new BadRequestException(`"${f.originalname}" passa de 8 MB.`);
    // multer entrega o nome em latin1; o navegador mandou UTF-8.
    const filename = Buffer.from(f.originalname, 'latin1').toString('utf8').slice(0, 200) || 'anexo';
    return { filename, data: f.buffer.toString('base64') };
  });
}

/** Seções chegam do formulário como JSON (multipart só tem texto). */
export function parseSectionsField(raw: unknown): DiagnosticSection[] {
  if (Array.isArray(raw)) return normalizeSections(raw);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    return normalizeSections(JSON.parse(raw));
  } catch {
    return [];
  }
}

export interface NewTicketInput {
  subject: string;
  category: (typeof TICKET_CATEGORIES)[number];
  priority: (typeof TICKET_PRIORITIES)[number];
  body: string;
  sections: DiagnosticSection[];
  attachments: AttachmentInput[];
}

export function parseNewTicket(dto: Record<string, unknown>, files?: UploadedFileLike[]): NewTicketInput {
  const subject = String(dto.subject ?? '').trim().replace(/\s+/g, ' ');
  const body = String(dto.body ?? '').trim();
  const category = String(dto.category ?? '');
  const priority = String(dto.priority ?? 'normal');
  if (subject.length < 3) throw new BadRequestException('Escreva um assunto.');
  if (subject.length > 160) throw new BadRequestException('Assunto longo demais (até 160 caracteres).');
  if (!(TICKET_CATEGORIES as readonly string[]).includes(category)) throw new BadRequestException('Escolha a categoria.');
  if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) throw new BadRequestException('Prioridade inválida.');
  if (!body) throw new BadRequestException('Descreva o que está acontecendo.');
  if (body.length > 20_000) throw new BadRequestException('Mensagem longa demais.');
  return {
    subject,
    body,
    category: category as NewTicketInput['category'],
    priority: priority as NewTicketInput['priority'],
    sections: parseSectionsField(dto.sections),
    attachments: attachmentsFromUploads(files),
  };
}

/** Chamado como o Velix Cloud devolve pro painel (ver handlers_support.go). */
export interface CloudTicket {
  id: string;
  number: number;
  subject: string;
  category: string;
  priority: string;
  status: 'open' | 'answered' | 'waiting_customer' | 'resolved';
  requesterName: string;
  requesterRef: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string;
  teamUpdatedAt: string | null;
  resolvedAt: string | null;
  messageCount: number;
  preview: string;
  diagnostics?: unknown;
  messages?: {
    id: string;
    authorKind: 'customer' | 'team' | 'system';
    authorName: string;
    body: string;
    createdAt: string;
    attachments: { id: string; filename: string; contentType: string; size: number }[];
  }[];
}

export interface CachedTicket {
  id: string;
  notifiedTeamAt: Date | null;
}

/**
 * Quais chamados viraram aviso agora: a equipe mexeu (teamUpdatedAt) depois
 * do último aviso. Chamado que este painel nunca viu (ex.: banco restaurado)
 * só avisa se a mudança for da última hora — senão uma sincronização inteira
 * viraria uma enxurrada de notificações velhas.
 */
export function ticketsToNotify(remote: CloudTicket[], cached: Map<string, CachedTicket>, now = new Date()): CloudTicket[] {
  return remote.filter((t) => {
    if (!t.teamUpdatedAt) return false;
    const team = new Date(t.teamUpdatedAt);
    const c = cached.get(t.id);
    if (!c) return now.getTime() - team.getTime() < 60 * 60 * 1000;
    return !c.notifiedTeamAt || team > c.notifiedTeamAt;
  });
}

/** Tem novidade da equipe que ninguém deste painel abriu ainda. */
export function isUnread(teamUpdatedAt: Date | string | null, seenAt: Date | null): boolean {
  if (!teamUpdatedAt) return false;
  return !seenAt || new Date(teamUpdatedAt) > seenAt;
}

export function pushTextFor(t: CloudTicket): { title: string; body: string } {
  const preview = t.preview.replace(/\s+/g, ' ').trim();
  const cut = preview.length > 140 ? `${preview.slice(0, 139)}…` : preview;
  if (t.status === 'resolved') return { title: `Chamado #${t.number} resolvido`, body: t.subject };
  if (t.status === 'waiting_customer') return { title: `Suporte precisa de você · #${t.number}`, body: cut || t.subject };
  return { title: `Suporte respondeu · #${t.number}`, body: cut || t.subject };
}

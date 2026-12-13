import { HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LicenseSettingsService } from '../license/license-settings.service';
import { PushService } from '../push/push.service';
import { DiagnosticsService } from './diagnostics.service';
import {
  DIAGNOSTIC_SECTIONS,
  isUnread,
  parseNewTicket,
  pushTextFor,
  ticketsToNotify,
  type AttachmentInput,
  type CloudTicket,
  type UploadedFileLike,
  attachmentsFromUploads,
} from './support.util';

const CLOUD_TIMEOUT_MS = 20_000;
/** Envio com anexos e diagnóstico pode passar de alguns MB. */
const CLOUD_UPLOAD_TIMEOUT_MS = 90_000;
/** Último `supportUpdatedAt` que o check-in trouxe — muda = tem resposta nova. */
const CLOUD_MARK_KEY = 'support.cloudUpdatedAt';

const NOT_CONNECTED =
  'Este painel ainda não está ligado ao Velix Cloud. Abra Configurações → Licença e conecte — é por lá que o chamado chega na equipe.';
const CLOUD_DOWN = 'Não foi possível falar com o Velix Cloud agora. Tente de novo em instantes.';

export interface SupportUser {
  sub: string;
  email: string;
}

/**
 * Suporte por chamado. O chamado mora no Velix Cloud (velix-admin): daqui
 * sai pelo mesmo canal autenticado por licença do check-in, e a resposta da
 * equipe chega pelo canal de controle (na hora) ou pelo check-in (a cada
 * minuto). O painel guarda um espelho pequeno (SupportTicket) pra badge de
 * não lido, pra saber quem avisar e pra listar quando o Cloud está fora.
 */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);
  private syncing: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly license: LicenseSettingsService,
    private readonly diagnostics: DiagnosticsService,
    private readonly push: PushService,
  ) {}

  // ---------- Velix Cloud ----------

  private async credentials(): Promise<{ url: string; key: string } | null> {
    const { adminUrl, licenseKey } = await this.license.resolve();
    return adminUrl && licenseKey ? { url: adminUrl, key: licenseKey } : null;
  }

  private async cloudFetch(path: string, init: { method?: string; body?: unknown } = {}, timeoutMs = CLOUD_TIMEOUT_MS): Promise<Response> {
    const cred = await this.credentials();
    if (!cred) throw new ServiceUnavailableException({ message: NOT_CONNECTED, reason: 'not_connected' });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${cred.url}/api/v1/support${path}`, {
        method: init.method ?? 'GET',
        signal: controller.signal,
        headers: { Authorization: `Bearer ${cred.key}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    } catch (err) {
      this.logger.warn(`Velix Cloud (suporte ${path}): ${err instanceof Error ? err.message : err}`);
      throw new ServiceUnavailableException({ message: CLOUD_DOWN, reason: 'cloud_down' });
    } finally {
      clearTimeout(timer);
    }

    if (res.ok) return res;
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    if (res.status === 401 || res.status === 403) {
      throw new ServiceUnavailableException({ message: 'O Velix Cloud não aceitou a licença deste painel. Confira em Configurações → Licença.', reason: 'license' });
    }
    if (res.status === 404) throw new NotFoundException(body?.message ?? 'Chamado não encontrado.');
    if (res.status >= 500) throw new ServiceUnavailableException({ message: CLOUD_DOWN, reason: 'cloud_down' });
    // 400/413/429: a mensagem do Cloud já é pra pessoa ler.
    throw new HttpException(body?.message ?? 'O Velix Cloud recusou o pedido.', res.status);
  }

  private async cloudJson<T>(path: string, init: { method?: string; body?: unknown } = {}, timeoutMs?: number): Promise<T> {
    return (await (await this.cloudFetch(path, init, timeoutMs)).json()) as T;
  }

  private async author(user: SupportUser) {
    const u = await this.prisma.user.findUnique({ where: { id: user.sub }, select: { name: true, email: true } });
    return { name: u?.name ?? user.email, email: u?.email ?? user.email, ref: user.sub };
  }

  // ---------- espelho local ----------

  /** Grava o que veio do Cloud sem mexer em seenAt/notifiedTeamAt (são deste painel). */
  private async upsert(t: CloudTicket, extra: { seenAt?: Date; notifiedTeamAt?: Date | null } = {}) {
    const data = {
      number: t.number,
      subject: t.subject,
      category: t.category,
      priority: t.priority,
      status: t.status,
      requesterId: t.requesterRef || null,
      requesterName: t.requesterName,
      preview: t.preview ?? '',
      messageCount: t.messageCount ?? 0,
      createdAt: new Date(t.createdAt),
      lastMessageAt: new Date(t.lastMessageAt),
      teamUpdatedAt: t.teamUpdatedAt ? new Date(t.teamUpdatedAt) : null,
      syncedAt: new Date(),
      ...extra,
    };
    await this.prisma.supportTicket.upsert({ where: { id: t.id }, create: { id: t.id, ...data }, update: data });
  }

  /**
   * Recebe a lista do Cloud: atualiza o espelho e avisa (push) quem abriu
   * cada chamado que a equipe respondeu desde o último aviso.
   */
  private async ingest(remote: CloudTicket[]) {
    const ids = remote.map((t) => t.id);
    const cachedRows = await this.prisma.supportTicket.findMany({ where: { id: { in: ids } }, select: { id: true, notifiedTeamAt: true } });
    const cached = new Map(cachedRows.map((c) => [c.id, c]));
    const notify = new Set(ticketsToNotify(remote, cached).map((t) => t.id));

    for (const t of remote) {
      const team = t.teamUpdatedAt ? new Date(t.teamUpdatedAt) : null;
      if (notify.has(t.id)) {
        await this.upsert(t, { notifiedTeamAt: team });
        await this.notify(t).catch((err) => this.logger.warn(`Aviso do chamado #${t.number}: ${err instanceof Error ? err.message : err}`));
      } else if (!cached.has(t.id)) {
        // Visto pela primeira vez e velho demais pra avisar: marca como avisado.
        await this.upsert(t, { notifiedTeamAt: team });
      } else {
        await this.upsert(t);
      }
    }
  }

  private async notify(t: CloudTicket) {
    const { title, body } = pushTextFor(t);
    const message = { title, body, data: { type: 'support', category: 'support', ticketId: t.id, url: `/support/${t.id}` } };
    const requester = t.requesterRef ? await this.prisma.user.findUnique({ where: { id: t.requesterRef }, select: { id: true, notificationMuted: true } }) : null;
    if (requester) {
      if (!requester.notificationMuted.includes('support')) await this.push.sendToUser(requester.id, message);
      return;
    }
    // Quem abriu não existe mais neste painel (ou abriu pelo reserva antes de
    // um restore): avisa todo mundo que não desligou "Resposta do suporte".
    await this.push.sendToAll(message, 'support');
  }

  private async view(rows?: { id: string }[]) {
    const list = await this.prisma.supportTicket.findMany({
      where: rows ? { id: { in: rows.map((r) => r.id) } } : undefined,
      orderBy: { lastMessageAt: 'desc' },
      take: 200,
    });
    return list.map(({ notifiedTeamAt: _n, syncedAt: _s, ...t }) => ({ ...t, unread: isUnread(t.teamUpdatedAt, t.seenAt) }));
  }

  // ---------- API do painel ----------

  async status() {
    return { connected: !!(await this.credentials()), unread: await this.unreadCount() };
  }

  async unreadCount(): Promise<number> {
    const rows = await this.prisma.supportTicket.findMany({ where: { teamUpdatedAt: { not: null } }, select: { teamUpdatedAt: true, seenAt: true } });
    return rows.filter((r) => isUnread(r.teamUpdatedAt, r.seenAt)).length;
  }

  async list() {
    if (!(await this.credentials())) return { connected: false, offline: false, tickets: await this.view() };
    try {
      await this.ingest(await this.cloudJson<CloudTicket[]>('/tickets'));
      return { connected: true, offline: false, tickets: await this.view() };
    } catch (err) {
      if (err instanceof ServiceUnavailableException) return { connected: true, offline: true, tickets: await this.view() };
      throw err;
    }
  }

  async get(id: string) {
    const t = await this.cloudJson<CloudTicket>(`/tickets/${encodeURIComponent(id)}`);
    // Quem abriu o chamado viu a resposta: lido, e sem push atrasado dela.
    await this.upsert(t, { seenAt: new Date(), notifiedTeamAt: t.teamUpdatedAt ? new Date(t.teamUpdatedAt) : null });
    return { ...t, unread: false };
  }

  async diagnosticsPreview() {
    return { sections: DIAGNOSTIC_SECTIONS, data: await this.diagnostics.build() };
  }

  async create(user: SupportUser, dto: Record<string, unknown>, files?: UploadedFileLike[]) {
    const input = parseNewTicket(dto, files);
    if (!(await this.credentials())) throw new ServiceUnavailableException({ message: NOT_CONNECTED, reason: 'not_connected' });
    const diagnostics = input.sections.length ? await this.diagnostics.build(input.sections) : null;
    const t = await this.cloudJson<CloudTicket>(
      '/tickets',
      {
        method: 'POST',
        body: {
          subject: input.subject,
          category: input.category,
          priority: input.priority,
          body: input.body,
          author: await this.author(user),
          diagnostics,
          attachments: input.attachments,
        },
      },
      CLOUD_UPLOAD_TIMEOUT_MS,
    );
    await this.upsert(t, { seenAt: new Date(), notifiedTeamAt: null });
    return { ...t, unread: false };
  }

  async reply(user: SupportUser, id: string, body: string, files?: UploadedFileLike[]) {
    const attachments: AttachmentInput[] = attachmentsFromUploads(files);
    const text = String(body ?? '').trim();
    if (!text && attachments.length === 0) throw new HttpException('Escreva uma mensagem ou anexe um arquivo.', 400);
    const t = await this.cloudJson<CloudTicket>(
      `/tickets/${encodeURIComponent(id)}/messages`,
      { method: 'POST', body: { body: text, author: await this.author(user), attachments } },
      CLOUD_UPLOAD_TIMEOUT_MS,
    );
    await this.upsert(t, { seenAt: new Date() });
    return { ...t, unread: false };
  }

  async setStatus(user: SupportUser, id: string, status: string) {
    if (status !== 'resolved' && status !== 'open') throw new HttpException('Estado inválido.', 400);
    const t = await this.cloudJson<CloudTicket>(`/tickets/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status, author: await this.author(user) } });
    await this.upsert(t, { seenAt: new Date() });
    return { ...t, unread: false };
  }

  async attachment(id: string): Promise<{ contentType: string; disposition: string; data: Buffer }> {
    const res = await this.cloudFetch(`/attachments/${encodeURIComponent(id)}`, {}, CLOUD_UPLOAD_TIMEOUT_MS);
    return {
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      disposition: res.headers.get('content-disposition') ?? 'attachment',
      data: Buffer.from(await res.arrayBuffer()),
    };
  }

  // ---------- respostas chegando ----------

  /** Busca a lista no Cloud e avisa o que for novo. Uma por vez. */
  sync(reason: string): Promise<void> {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      if (!(await this.credentials())) return;
      const remote = await this.cloudJson<CloudTicket[]>('/tickets');
      await this.ingest(remote);
      this.logger.debug(`Suporte sincronizado (${reason}): ${remote.length} chamado(s).`);
    })()
      .catch((err) => this.logger.warn(`Sincronização do suporte (${reason}) falhou: ${err instanceof Error ? err.message : err}`))
      .finally(() => {
        this.syncing = null;
      });
    return this.syncing;
  }

  /** O check-in devolve `supportUpdatedAt`: mudou desde a última vez → sincroniza. */
  async onCheckin(supportUpdatedAt: string | null | undefined): Promise<void> {
    if (!supportUpdatedAt) return;
    const mark = await this.prisma.setting.findUnique({ where: { key: CLOUD_MARK_KEY } });
    if (mark?.value === supportUpdatedAt) return;
    await this.sync('check-in');
    await this.prisma.setting.upsert({
      where: { key: CLOUD_MARK_KEY },
      create: { key: CLOUD_MARK_KEY, value: supportUpdatedAt },
      update: { value: supportUpdatedAt },
    });
  }
}

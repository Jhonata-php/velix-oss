import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WebPushService } from '../push/web-push.service';
import { MAX_STATUS_SUBSCRIBERS, combineDayBars, combinedStatus, isAllowedPushEndpoint, transitionMessage, type PublicServiceStatus } from './status-page.util';
import { certDaysLeft, isDown, lastDayKeys, uptimePercent } from './uptime.util';
import type { UpdateStatusPageDto } from './dto/update-status-page.dto';

const HISTORY_DAYS = 90;
const PUBLIC_CACHE_MS = 30_000;

type DayRow = { day: string; okCount: number; total: number };

function history(rows: DayRow[], keys: string[]) {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return keys.map((day) => {
    const r = byDay.get(day);
    return { day, percent: r ? uptimePercent([r]) : null };
  });
}

/**
 * Página de status pública: mostra SÓ os domínios marcados, com o histórico
 * diário do monitor de site. Nada de IP, servidor ou erro técnico vai pra
 * fora — o visitante vê nome, "no ar / fora do ar" e o % de cada dia.
 */
@Injectable()
export class StatusPageService {
  private readonly logger = new Logger(StatusPageService.name);
  private cache: { at: number; body: unknown } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly webPush: WebPushService,
  ) {}

  private async requireEnabled() {
    const s = await this.settings();
    if (!s.enabled) throw new NotFoundException('Página de status desativada.');
    return s;
  }

  /** Manifesto próprio: instalar a página de status abre direto nela, com o
   * título que o dono escolheu — não o painel. */
  async manifest() {
    const s = await this.requireEnabled();
    return {
      id: '/status',
      name: s.title,
      short_name: s.title.length > 12 ? 'Status' : s.title,
      description: s.description ?? 'Disponibilidade dos serviços em tempo real.',
      start_url: '/status',
      scope: '/status',
      display: 'standalone',
      background_color: '#0c0c0e',
      theme_color: '#0c0c0e',
      lang: 'pt-BR',
      icons: [
        { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    };
  }

  async pushPublicKey() {
    await this.requireEnabled();
    return { publicKey: await this.webPush.publicKey() };
  }

  async subscribe(sub: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }) {
    await this.requireEnabled();
    const p256dh = sub?.keys?.p256dh;
    const auth = sub?.keys?.auth;
    if (!isAllowedPushEndpoint(sub?.endpoint) || typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) {
      throw new BadRequestException('Inscrição de notificação inválida.');
    }
    const endpoint = sub.endpoint as string;
    const exists = await this.prisma.statusPageSubscriber.findUnique({ where: { endpoint } });
    if (!exists && (await this.prisma.statusPageSubscriber.count()) >= MAX_STATUS_SUBSCRIBERS) {
      throw new BadRequestException('Limite de inscritos atingido.');
    }
    await this.prisma.statusPageSubscriber.upsert({ where: { endpoint }, create: { endpoint, p256dh, auth }, update: { p256dh, auth } });
    return { ok: true };
  }

  async unsubscribe(endpoint: unknown) {
    if (typeof endpoint === 'string') await this.prisma.statusPageSubscriber.deleteMany({ where: { endpoint } });
    return { ok: true };
  }

  /** Chamado pelo monitor de site quando um domínio da página cai ou volta. */
  async notifyTransition(hostname: string, nowDown: boolean, downSince: Date | null) {
    this.cache = null;
    const s = await this.settings();
    if (!s.enabled) return;
    const subs = await this.prisma.statusPageSubscriber.findMany();
    if (subs.length === 0) return;
    const msg = transitionMessage(hostname, nowDown, downSince, new Date());
    await this.webPush
      .deliverTo(subs, { ...msg, data: { url: '/status', fingerprint: `status:${hostname}` } }, (id) =>
        this.prisma.statusPageSubscriber.delete({ where: { id } }).then(() => undefined),
      )
      .catch((err) => this.logger.warn(`aviso da página de status falhou: ${err instanceof Error ? err.message : err}`));
  }

  private async settings() {
    return this.prisma.statusPageSettings.upsert({ where: { id: 'default' }, create: { id: 'default' }, update: {} });
  }

  async publicView() {
    if (this.cache && Date.now() - this.cache.at < PUBLIC_CACHE_MS) return this.cache.body;
    const s = await this.requireEnabled();
    const keys = lastDayKeys(new Date(), HISTORY_DAYS);
    const [groups, domains] = await Promise.all([
      this.prisma.statusPageGroup.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.domain.findMany({
        where: { showOnStatusPage: true },
        orderBy: [{ statusPagePosition: 'asc' }, { hostname: 'asc' }],
        select: {
          hostname: true,
          statusPageName: true,
          statusPageGroupId: true,
          statusPageShowHost: true,
          maintenanceEnabled: true,
          probeFailures: true,
          lastProbeAt: true,
          uptimeDays: { where: { day: { gte: keys[0] } }, select: { day: true, okCount: true, total: true } },
        },
      }),
    ]);

    const toService = (d: (typeof domains)[number]) => {
      const status: PublicServiceStatus = d.maintenanceEnabled ? 'maintenance' : !d.lastProbeAt ? 'unknown' : isDown(d) ? 'down' : 'up';
      const name = d.statusPageName?.trim() || d.hostname;
      return {
        name,
        // Endereço só quando o dono deixou e quando há um nome diferente dele.
        host: d.statusPageShowHost && name !== d.hostname ? d.hostname : null,
        status,
        uptime: uptimePercent(d.uptimeDays),
        days: history(d.uptimeDays, keys),
        rows: d.uptimeDays,
      };
    };
    const strip = ({ rows: _rows, ...rest }: ReturnType<typeof toService>) => rest;

    // Uma lista só, na ordem do editor: pastas (com os serviços dentro) e
    // serviços soltos. Pasta vazia não aparece.
    const items: unknown[] = [];
    for (const g of groups) {
      const members = domains.filter((d) => d.statusPageGroupId === g.id).map(toService);
      if (members.length === 0) continue;
      items.push({
        kind: 'group',
        name: g.name,
        description: g.description,
        expanded: g.expanded,
        status: combinedStatus(members.map((m) => m.status)),
        up: members.filter((m) => m.status === 'up').length,
        uptime: uptimePercent(members.flatMap((m) => m.rows)),
        days: combineDayBars(members.map((m) => m.days)),
        services: members.map(strip),
      });
    }
    const loose = domains.filter((d) => !d.statusPageGroupId || !groups.some((g) => g.id === d.statusPageGroupId)).map(toService);
    for (const svc of loose) items.push({ kind: 'service', ...strip(svc) });

    const all = domains.map(toService);
    const body = {
      title: s.title,
      description: s.description,
      overall: combinedStatus(all.map((x) => x.status)),
      summary: { up: all.filter((x) => x.status === 'up').length, total: all.length, uptime: uptimePercent(all.flatMap((x) => x.rows)) },
      items,
      updatedAt: new Date().toISOString(),
    };
    this.cache = { at: Date.now(), body };
    return body;
  }

  /** Visão do painel: configuração, pastas e todos os domínios com uptime e certificado. */
  async adminView() {
    const s = await this.settings();
    const keys = lastDayKeys(new Date(), 30);
    const [groups, domains] = await Promise.all([
      this.prisma.statusPageGroup.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.domain.findMany({
        where: { applicationId: { not: null } },
        orderBy: [{ statusPagePosition: 'asc' }, { hostname: 'asc' }],
        select: {
          id: true,
          hostname: true,
          showOnStatusPage: true,
          statusPageName: true,
          statusPageGroupId: true,
          statusPageShowHost: true,
          lastProbeAt: true,
          probeFailures: true,
          maintenanceEnabled: true,
          certExpiresAt: true,
          application: { select: { id: true, name: true } },
          uptimeDays: { where: { day: { gte: keys[0] } }, select: { day: true, okCount: true, total: true } },
        },
      }),
    ]);
    return {
      enabled: s.enabled,
      subscribers: await this.prisma.statusPageSubscriber.count(),
      title: s.title,
      description: s.description,
      groups: groups.map((g) => ({ id: g.id, name: g.name, description: g.description, expanded: g.expanded })),
      domains: domains.map((d) => ({
        id: d.id,
        hostname: d.hostname,
        project: d.application,
        showOnStatusPage: d.showOnStatusPage,
        statusPageName: d.statusPageName,
        showHost: d.statusPageShowHost,
        groupId: d.statusPageGroupId,
        status: d.maintenanceEnabled ? 'maintenance' : !d.lastProbeAt ? 'unknown' : isDown(d) ? 'down' : 'up',
        uptime30: uptimePercent(d.uptimeDays),
        days: history(d.uptimeDays, keys),
        certDaysLeft: d.certExpiresAt ? certDaysLeft(d.certExpiresAt, new Date()) : null,
      })),
    };
  }

  async update(dto: UpdateStatusPageDto) {
    await this.settings();
    await this.prisma.statusPageSettings.update({
      where: { id: 'default' },
      data: {
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
        ...(dto.title !== undefined ? { title: dto.title.trim() || 'Status dos serviços' } : {}),
        ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}),
      },
    });
    if (dto.layout) await this.saveLayout(dto.layout);
    this.cache = null;
    return this.adminView();
  }

  /**
   * Grava o layout inteiro do editor numa transação: pastas na ordem enviada
   * (as que sumiram são apagadas — os serviços delas viram soltos), e cada
   * domínio com nome, pasta, ordem e se aparece. `key` liga um domínio a uma
   * pasta recém-criada que ainda não tem id.
   */
  private async saveLayout(layout: NonNullable<UpdateStatusPageDto['layout']>) {
    const existing = new Set((await this.prisma.statusPageGroup.findMany({ select: { id: true } })).map((g) => g.id));
    const keyToId = new Map<string, string>();
    await this.prisma.$transaction(async (tx) => {
      const keep: string[] = [];
      for (const [position, g] of layout.groups.entries()) {
        const data = { name: g.name.trim() || 'Grupo', description: g.description?.trim() || null, expanded: !!g.expanded, position };
        if (g.id && existing.has(g.id)) {
          await tx.statusPageGroup.update({ where: { id: g.id }, data });
          keyToId.set(g.key, g.id);
          keep.push(g.id);
        } else {
          const created = await tx.statusPageGroup.create({ data });
          keyToId.set(g.key, created.id);
          keep.push(created.id);
        }
      }
      await tx.statusPageGroup.deleteMany({ where: { id: { notIn: keep } } });
      for (const [position, d] of layout.domains.entries()) {
        await tx.domain.updateMany({
          where: { id: d.id },
          data: {
            showOnStatusPage: d.show,
            statusPageName: d.name?.trim() || null,
            ...(d.showHost !== undefined ? { statusPageShowHost: d.showHost } : {}),
            statusPageGroupId: d.groupKey ? (keyToId.get(d.groupKey) ?? null) : null,
            statusPagePosition: position,
          },
        });
      }
    });
  }
}

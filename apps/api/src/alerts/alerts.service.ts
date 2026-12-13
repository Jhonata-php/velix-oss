import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { encryptCredential, decryptCredential } from '../ssh/crypto.util';
import { PushService } from '../push/push.service';
import { formatDateTime, formatTime } from '../common/time.util';
import { categoryForFingerprint } from '../push/notification-categories';
import { replicationConditions } from '../replication/replication-health.util';
import { deriveMirrorHealth } from '../replication/mirror-health.util';
import { certDaysLeft, DOMAIN_OWNERSHIP_SELECT, isCertExpiring, isDown, isMonitoredDomain } from '../uptime/uptime.util';
import { LicenseStateService } from '../license/license-state.service';
import { autoHealAlerts } from '../auto-heal/auto-heal.util';
import { unifiAlertConditions, type UnifiSnapshot } from '../host-apps/host-apps.util';

export type ChannelType = 'discord' | 'telegram' | 'webhook';

export interface CreateChannelInput {
  label: string;
  type: ChannelType;
  /** discord/webhook: { url }. telegram: { botToken, chatId }. */
  config: Record<string, string>;
}

interface Condition {
  fingerprint: string;
  title: string;
  body: string;
}

const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * Alertas de infraestrutura.
 *
 * O ponto que decide se um sistema de alerta é útil ou vira ruído é o
 * reenvio. Uma checagem a cada 5 minutos que dispara toda vez que a condição
 * segue verdadeira mandaria "disco cheio" 288 vezes por dia — e a partir do
 * terceiro dia ninguém lê mais o canal, inclusive quando chega algo novo.
 *
 * Por isso o estado de cada condição é guardado: avisa quando abre, avisa de
 * novo só quando fecha, e nada no meio. O "voltou ao normal" não é enfeite —
 * sem ele, quem recebeu o alerta às 3h não tem como saber se ainda está de pé
 * sem abrir o painel.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push?: PushService,
    @Optional() private readonly license?: LicenseStateService,
  ) {}

  // ---- canais ----

  private toPublic(c: { id: string; label: string; type: string; enabled: boolean; createdAt: Date }) {
    return { id: c.id, label: c.label, type: c.type, enabled: c.enabled, createdAt: c.createdAt };
  }

  async listChannels() {
    const channels = await this.prisma.alertChannel.findMany({ orderBy: { createdAt: 'desc' } });
    const recent = await this.prisma.alertDelivery.findMany({ orderBy: { sentAt: 'desc' }, take: 20 });
    return { channels: channels.map((c) => this.toPublic(c)), recent };
  }

  async createChannel(dto: CreateChannelInput) {
    this.license?.assertFeature('alert_channels');
    const label = dto.label?.trim();
    if (!label) throw new BadRequestException('Dê um nome para o destino');

    if (dto.type === 'discord' || dto.type === 'webhook') {
      const url = dto.config?.url?.trim();
      // Só https: um webhook em http mandaria o conteúdo do alerta — nomes de
      // servidor, endereços — em texto puro pela rede.
      if (!url || !/^https:\/\//.test(url)) throw new BadRequestException('Informe uma URL https válida');
    } else if (dto.type === 'telegram') {
      if (!dto.config?.botToken?.trim() || !dto.config?.chatId?.trim()) {
        throw new BadRequestException('Informe o token do bot e o chat ID');
      }
    } else {
      throw new BadRequestException('Tipo de destino inválido');
    }

    const channel = await this.prisma.alertChannel.create({
      data: { label, type: dto.type, configEnc: encryptCredential(JSON.stringify(dto.config)) },
    });
    return this.toPublic(channel);
  }

  async removeChannel(id: string) {
    const channel = await this.prisma.alertChannel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Destino não encontrado');
    await this.prisma.alertChannel.delete({ where: { id } });
    return { ok: true };
  }

  async testChannel(id: string) {
    const channel = await this.prisma.alertChannel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Destino não encontrado');
    return this.deliver(channel, {
      fingerprint: `test:${id}`,
      title: 'Teste do Velix',
      body: 'Se você está lendo isto, os alertas estão configurados corretamente.',
    });
  }

  // ---- envio ----

  private async deliver(
    channel: { id: string; type: string; configEnc: string },
    condition: Condition,
  ): Promise<{ ok: boolean; error?: string }> {
    const config = JSON.parse(decryptCredential(channel.configEnc)) as Record<string, string>;
    const text = `**${condition.title}**\n${condition.body}`;

    let url: string;
    let payload: unknown;

    if (channel.type === 'discord') {
      url = config.url;
      payload = { content: text };
    } else if (channel.type === 'telegram') {
      url = `https://api.telegram.org/bot${config.botToken}/sendMessage`;
      payload = { chat_id: config.chatId, text, parse_mode: 'Markdown' };
    } else {
      url = config.url;
      payload = { title: condition.title, body: condition.body, source: 'velix' };
    }

    try {
      // Timeout curto: o laço de checagem roda a cada 5 minutos, e um destino
      // pendurado não pode segurar os demais.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const ok = res.ok;
      await this.prisma.alertDelivery.create({
        data: {
          channelId: channel.id,
          fingerprint: condition.fingerprint,
          title: condition.title,
          body: condition.body,
          ok,
          error: ok ? null : `HTTP ${res.status}`,
        },
      });
      return ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao enviar';
      await this.prisma.alertDelivery.create({
        data: { channelId: channel.id, fingerprint: condition.fingerprint, title: condition.title, body: condition.body, ok: false, error: message.slice(0, 300) },
      });
      return { ok: false, error: message };
    }
  }

  /** Aviso avulso, sem estado (ex.: "o Velix consertou X") — mesmos destinos dos alertas. */
  async notify(condition: Condition) {
    await this.broadcast(condition).catch((err) => this.logger.warn(`aviso falhou: ${err instanceof Error ? err.message : err}`));
  }

  private async broadcast(condition: Condition) {
    const channels = await this.prisma.alertChannel.findMany({ where: { enabled: true } });
    for (const channel of channels) {
      await this.deliver(channel, condition);
    }
    // App do Velix: o mesmo alerta como notificação no celular — sem precisar
    // configurar Discord/Telegram pra ficar sabendo que algo caiu.
    await this.push
      ?.sendToAll(
        { title: condition.title, body: condition.body, data: { type: 'alert', fingerprint: condition.fingerprint, url: '/dashboard' } },
        categoryForFingerprint(condition.fingerprint) ?? undefined,
      )
      .catch((err) => this.logger.warn(`push do alerta falhou: ${err instanceof Error ? err.message : err}`));
  }

  // ---- checagem ----

  /**
   * A cada 5 minutos. Não menos: as métricas dos servidores são coletadas por
   * polling do próprio painel, então checar mais rápido só olharia os mesmos
   * números de novo.
   */
  @Cron('*/5 * * * *')
  async check() {
    const [channels, devices, browsers] = await Promise.all([
      this.prisma.alertChannel.count({ where: { enabled: true } }),
      this.prisma.deviceToken.count(),
      this.prisma.webPushSubscription.count(),
    ]);
    if (channels === 0 && devices === 0 && browsers === 0) return; // sem destino nenhum, nem vale consultar o banco

    const conditions = await this.collectConditions();
    const active = new Set(conditions.map((c) => c.fingerprint));
    // AlertState é uma tabela compartilhada: o ThresholdAlertService
    // (apps/api/src/monitoring/threshold-alert.service.ts) também guarda
    // estado nela, por usuário, com fingerprints "cpu-high:", "memory-high:"
    // e "temperature-high:". Sem este filtro, collectConditions() (que não
    // sabe dessas fingerprints) trataria toda linha delas como "resolvida" a
    // cada 5 minutos, apagando o estado do outro serviço e vazando a
    // fingerprint crua num "voltou ao normal" pros canais de Discord/
    // Telegram/webhook.
    const known = (
      await this.prisma.alertState.findMany()
    ).filter(
      (k) => !k.fingerprint.startsWith('cpu-high:') && !k.fingerprint.startsWith('memory-high:') && !k.fingerprint.startsWith('temperature-high:'),
    );
    const knownSet = new Set(known.map((k) => k.fingerprint));

    // Abriu agora
    for (const condition of conditions) {
      if (knownSet.has(condition.fingerprint)) continue;
      await this.prisma.alertState.create({ data: { fingerprint: condition.fingerprint, title: condition.title } });
      await this.broadcast(condition);
    }

    // Fechou
    for (const state of known) {
      if (active.has(state.fingerprint)) continue;
      await this.prisma.alertState.delete({ where: { fingerprint: state.fingerprint } });
      const minutes = Math.max(1, Math.round((Date.now() - state.openedAt.getTime()) / 60_000));
      await this.broadcast({
        fingerprint: state.fingerprint,
        title: state.title ? `Resolvido: ${state.title}` : 'Resolvido',
        body: `Voltou ao normal depois de ${minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${minutes} min`}.`,
      });
    }
  }

  private async replicationConditions(
    mirrors: { sourceServerId: string; lagAlertSec?: number; promotedAt: Date | null; sourceServer: { name: string }; targetServer: { name: string } }[],
    servers: { id: string; status: string }[],
  ): Promise<Condition[]> {
    if (mirrors.length === 0) return [];
    const since = new Date(Date.now() - 48 * 3_600_000);
    const [samples, checks, apps] = await Promise.all([
      this.prisma.replicationSample.findMany({ where: { at: { gte: since } }, orderBy: { at: 'desc' }, take: 5000 }),
      this.prisma.replicationCheck.findMany({ orderBy: { checkedAt: 'desc' }, take: 500 }),
      this.prisma.application.findMany({ select: { id: true, slug: true, name: true } }),
    ]);
    const latest = new Map<string, (typeof samples)[number]>();
    for (const s of samples) if (!latest.has(`${s.sourceServerId}/${s.sub}`)) latest.set(`${s.sourceServerId}/${s.sub}`, s);
    const lastCheck = new Map<string, (typeof checks)[number]>();
    for (const c of checks) if (!lastCheck.has(`${c.applicationId}/${c.serviceName}`)) lastCheck.set(`${c.applicationId}/${c.serviceName}`, c);
    const names = new Map<string, string>();
    for (const a of apps) {
      names.set(a.slug, a.name);
      names.set(a.id, a.name);
    }
    names.set('velix-postgres', 'banco do painel');
    const nameOf = new Map(mirrors.map((m) => [m.sourceServerId, m.targetServer.name]));
    return replicationConditions({
      mirrors: mirrors.map((m) => ({
        sourceServerId: m.sourceServerId,
        sourceName: m.sourceServer.name,
        targetName: m.targetServer.name,
        lagAlertSec: m.lagAlertSec ?? 300,
        promoted: m.promotedAt != null,
        sourceOnline: !['ERROR', 'OFFLINE'].includes(servers.find((x) => x.id === m.sourceServerId)?.status ?? 'OFFLINE'),
      })),
      latest: [...latest.values()],
      appNames: names,
      checks: [...lastCheck.values()].map((c) => ({ ...c, targetName: nameOf.get(c.sourceServerId) ?? 'outro servidor' })),
    });
  }

  /** O que está errado agora. Cada item vira (ou deixa de ser) um alerta. */
  private async collectConditions(): Promise<Condition[]> {
    const found: Condition[] = [];

    const servers = await this.prisma.server.findMany();
    for (const server of servers) {
      if (server.status === 'ERROR' || server.status === 'OFFLINE') {
        found.push({
          fingerprint: `server-offline:${server.id}`,
          title: `Servidor fora do ar: ${server.name}`,
          body: `O Velix não consegue se conectar em ${server.publicIp ?? server.hostname ?? server.name}.`,
        });
      }

      const metrics = server.metrics as { diskPercent?: string; memUsedMb?: number; memTotalMb?: number } | null;
      const disk = Number((metrics?.diskPercent ?? '').replace('%', ''));
      if (Number.isFinite(disk) && disk >= 90) {
        found.push({
          fingerprint: `disk-full:${server.id}`,
          title: `Disco quase cheio: ${server.name}`,
          body: `Uso em ${disk}%. Acima de 90% o Docker começa a falhar em builds e gravação de logs.`,
        });
      }
    }

    const brokenApps = await this.prisma.application.findMany({
      where: { status: 'ERROR' },
      include: { server: { select: { name: true } } },
    });
    for (const app of brokenApps) {
      found.push({
        fingerprint: `app-error:${app.id}`,
        title: `Aplicação com erro: ${app.name}`,
        body: `Em ${app.server.name}. ${app.lastError ?? 'Sem detalhe registrado.'}`,
      });
    }

    // Backup é o alerta que mais importa e o que menos se percebe sozinho:
    // ninguém abre a tela de backup todo dia pra conferir.
    const lastGood = await this.prisma.backupRun.findFirst({
      where: { status: 'SUCCESS' },
      orderBy: { startedAt: 'desc' },
    });
    const hasAnyRun = await this.prisma.backupRun.count();
    if (hasAnyRun > 0 && (!lastGood || Date.now() - lastGood.startedAt.getTime() > 2 * 86400_000)) {
      found.push({
        fingerprint: 'backup-stale',
        title: 'Backup sem sucesso há mais de 2 dias',
        body: lastGood
          ? `O último backup concluído foi em ${formatDateTime(lastGood.startedAt)}.`
          : 'Nenhum backup foi concluído com sucesso ainda.',
      });
    }

    // Site fora do ar (monitor de site, 3 falhas seguidas)
    const domains = await this.prisma.domain.findMany({
      where: { probeFailures: { gt: 0 }, maintenanceEnabled: false },
      select: { id: true, hostname: true, probeFailures: true, downSince: true, lastProbeError: true, ...DOMAIN_OWNERSHIP_SELECT },
    });
    for (const d of domains) {
      if (!isDown(d) || !isMonitoredDomain(d)) continue;
      found.push({
        fingerprint: `site-down:${d.id}`,
        title: `Site fora do ar: ${d.hostname}`,
        body: `${d.lastProbeError ?? 'Sem resposta'}${d.downSince ? ` — desde ${formatTime(d.downSince)}` : ''}.`,
      });
    }

    // Certificado HTTPS perto de vencer (a renovação automática falhou)
    const certs = await this.prisma.domain.findMany({
      where: { certExpiresAt: { not: null }, maintenanceEnabled: false, applicationId: { not: null } },
      select: { id: true, hostname: true, certExpiresAt: true, ...DOMAIN_OWNERSHIP_SELECT },
    });
    for (const d of certs) {
      if (!isCertExpiring(d.certExpiresAt, new Date()) || !isMonitoredDomain(d)) continue;
      const left = certDaysLeft(d.certExpiresAt!, new Date());
      found.push({
        fingerprint: `cert-expiring:${d.id}`,
        title: `Certificado HTTPS ${left < 0 ? 'vencido' : 'vencendo'}: ${d.hostname}`,
        body:
          left < 0
            ? `Venceu há ${-left} dia(s) — visitantes veem aviso de site inseguro. Confira o DNS e os logs do Traefik.`
            : `Vence em ${left} dia(s) e não foi renovado. Normalmente o Let's Encrypt renova com 30 dias de antecedência — confira se o DNS ainda aponta para o servidor.`,
      });
    }

    // Replicação com falha (o standby deixou de receber cópias)
    const mirrors = await this.prisma.serverMirror.findMany({
      include: { sourceServer: { select: { name: true } }, targetServer: { select: { name: true } } },
    });
    for (const m of mirrors) {
      const health = deriveMirrorHealth(m);
      if (health !== 'DEGRADED' && health !== 'ERROR') continue;
      found.push({
        fingerprint: `replication:${m.sourceServerId}`,
        title: `Replicação com falha: ${m.sourceServer.name} → ${m.targetServer.name}`,
        body: m.lastSyncError ?? 'O standby não recebe cópia nova há vários ciclos.',
      });
    }

    // Cópia atrasada por projeto e banco da cópia que não subiu no teste isolado
    found.push(...(await this.replicationConditions(mirrors, servers).catch(() => [] as Condition[])));

    // Backup de banco/volume cujo ÚLTIMO run falhou
    const dbConfigs = await this.prisma.databaseBackupConfig.findMany({
      select: {
        projectServiceId: true,
        projectService: { select: { name: true, application: { select: { name: true } } } },
      },
    });
    for (const c of dbConfigs) {
      const last = await this.prisma.databaseBackupRun.findFirst({
        where: { projectServiceId: c.projectServiceId, status: { not: 'RUNNING' } },
        orderBy: { startedAt: 'desc' },
      });
      if (last?.status !== 'ERROR') continue;
      found.push({
        fingerprint: `db-backup:${c.projectServiceId}`,
        title: `Backup de banco falhou: ${c.projectService.application.name} / ${c.projectService.name}`,
        body: last.error ?? 'Veja o histórico de backups do serviço.',
      });
    }
    const volConfigs = await this.prisma.volumeBackupConfig.findMany({
      select: { id: true, projectService: { select: { name: true, application: { select: { name: true } } } } },
    });
    for (const c of volConfigs) {
      const last = await this.prisma.volumeBackupRun.findFirst({
        where: { configId: c.id, status: { not: 'RUNNING' } },
        orderBy: { startedAt: 'desc' },
      });
      if (last?.status !== 'ERROR') continue;
      found.push({
        fingerprint: `volume-backup:${c.id}`,
        title: `Backup de volume falhou: ${c.projectService.application.name} / ${c.projectService.name}`,
        body: last.error ?? 'Veja o histórico de backups do serviço.',
      });
    }

    // Backup do painel sem cópia externa (destino configurado mas o envio falhou)
    const lastPanel = await this.prisma.backupRun.findFirst({ where: { status: 'SUCCESS' }, orderBy: { startedAt: 'desc' } });
    if (lastPanel?.remoteError) {
      found.push({
        fingerprint: 'panel-backup-remote',
        title: 'Backup do painel não chegou ao destino externo',
        body: `O backup ficou só no disco do servidor. ${lastPanel.remoteError}`,
      });
    }

    // Auto-correção: o que ela desistiu de consertar vira alerta; o alerta
    // normal do que ela ainda está tentando fica segurado (ver autoHealAlerts)
    const heal = autoHealAlerts(await this.prisma.autoHealState.findMany().catch(() => []));
    // Aparelhos UniFi (AP/switch/gateway) que caíram — leitura de 2 em 2 min
    // do HostAppsService. O "voltou" é o "Resolvido" do fechamento normal.
    const unifi = await Promise.resolve(
      this.prisma.hostInstall?.findMany({ where: { apiKeyEnc: { not: null }, status: 'RUNNING' }, select: { id: true, snapshotJson: true, snapshotAt: true, snapshotError: true, application: { select: { name: true } } } }),
    ).catch(() => []);
    for (const h of unifi ?? []) {
      let snapshot: UnifiSnapshot | null = null;
      try {
        snapshot = h.snapshotJson ? (JSON.parse(h.snapshotJson) as UnifiSnapshot) : null;
      } catch {
        snapshot = null;
      }
      found.push(...unifiAlertConditions({ id: h.id, projectName: h.application.name, snapshot, snapshotAt: h.snapshotAt, snapshotError: h.snapshotError }));
    }

    // já aberto antes de a auto-correção pegar: segurar agora mandaria um "resolvido" falso
    const open = new Set((await this.prisma.alertState.findMany({ select: { fingerprint: true } })).map((a) => a.fingerprint));
    return found.filter((c) => !heal.held.has(c.fingerprint) || open.has(c.fingerprint)).concat(heal.conditions);
  }
}

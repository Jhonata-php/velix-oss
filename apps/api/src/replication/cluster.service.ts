import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { deriveMirrorHealth } from './mirror-health.util';
import { ReplicationService } from './replication.service';
import { moveGroup } from './app-deps.util';
import { boundSubvolumeNames, serviceVolumeNames } from '../applications/replication-volumes.util';
import { buildTimeline } from './cluster-timeline.util';

/**
 * Visão do cluster (docs/cluster.md): os nós, o que cada um roda, pra onde vai
 * a cópia de cada nó (replicação nos dois sentidos) e a configuração do
 * failover. Só leitura do banco — nada de SSH aqui, a tela abre rápido.
 */
@Injectable()
export class ClusterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly replication: ReplicationService,
  ) {}

  private settings() {
    return this.prisma.clusterSettings.upsert({ where: { id: 'default' }, create: { id: 'default' }, update: {} });
  }

  async overview() {
    const [servers, mirrors, apps, settings] = await Promise.all([
      this.prisma.server.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, status: true, publicIp: true, hostname: true, isLocal: true, metrics: true, platformState: true, dockerInstalled: true },
      }),
      this.prisma.serverMirror.findMany(),
      this.prisma.application.findMany({
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          status: true,
          slug: true,
          serverId: true,
          services: { select: { name: true, status: true, replicationEnabled: true, deployment: { select: { composeRendered: true } } } },
          // App instalado no host (UniFi OS Server): cópia = standby morno no outro nó, não replicação btrfs.
          hostInstall: { select: { kind: true, standbyServerId: true, standbyBackupAt: true } },
        },
      }),
      this.settings(),
    ]);
    const events = await this.prisma.clusterEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 30 });
    // quem muda junto com cada projeto (mesmo banco), por servidor
    const depsByServer = new Map<string, Map<string, Set<string>>>();
    for (const srv of servers) depsByServer.set(srv.id, (await this.replication.dependencyMap(srv.id)).deps);
    const appName = new Map(apps.map((a) => [a.id, a.name]));
    const nameOf = new Map(servers.map((s) => [s.id, s.name]));
    const mirrorFrom = new Map(mirrors.map((m) => [m.sourceServerId, m]));

    const nodes = servers.map((s) => {
      const m = s.metrics as { cpuPercent?: number | null; memUsedMb?: number | null; memTotalMb?: number | null; diskPercent?: string | null } | null;
      const out = mirrorFrom.get(s.id);
      const mine = apps.filter((a) => a.serverId === s.id);
      const services = mine.flatMap((a) => a.services);
      return {
        id: s.id,
        name: s.name,
        address: s.publicIp ?? s.hostname,
        status: s.status,
        isPanel: s.isLocal,
        ready: s.platformState === 'READY' && s.dockerInstalled,
        cpuPercent: typeof m?.cpuPercent === 'number' ? Math.round(m.cpuPercent) : null,
        memPercent: m?.memTotalMb && m.memUsedMb != null ? Math.round((m.memUsedMb / m.memTotalMb) * 100) : null,
        diskPercent: m?.diskPercent ? Number(String(m.diskPercent).replace('%', '')) || null : null,
        projects: mine.length,
        services: services.length,
        running: services.filter((x) => x.status === 'RUNNING').length,
        protected: services.filter((x) => x.replicationEnabled).length,
        copiesTo: out
          ? { serverId: out.targetServerId, name: nameOf.get(out.targetServerId) ?? '?', health: deriveMirrorHealth(out), lastSyncAt: out.lastSyncAt, promotedAt: out.promotedAt }
          : null,
        receivesFrom: mirrors.filter((x) => x.targetServerId === s.id).map((x) => ({ serverId: x.sourceServerId, name: nameOf.get(x.sourceServerId) ?? '?' })),
      };
    });

    return {
      settings: { failoverMode: settings.failoverMode, failoverAfterSec: settings.failoverAfterSec, switchDns: settings.switchDns, autoProtect: settings.autoProtect, failbackAfterMin: settings.failbackAfterMin },
      nodes,
      apps: apps.map((a) => {
        const copy = mirrorFrom.get(a.serverId);
        const replicated = a.services.filter((x) => x.replicationEnabled).length;
        // Marcado como protegido mas com volume FORA do armazenamento
        // replicado: nada daquele volume vai pra cópia (bug antigo deixava assim).
        const unprotectedData = a.services
          .filter((x) => x.replicationEnabled && x.deployment?.composeRendered)
          .flatMap((x) => {
            const compose = x.deployment!.composeRendered;
            const bound = new Set(boundSubvolumeNames(compose, a.slug));
            return serviceVolumeNames(compose, a.slug, x.name)
              .filter((v) => !bound.has(v))
              .map((v) => `${x.name}/${v}`);
          });
        const host = a.hostInstall;
        const standby = host?.standbyServerId ?? null;
        if (host) {
          return {
            id: a.id,
            name: a.name,
            status: a.status,
            nodeId: a.serverId,
            nodeName: nameOf.get(a.serverId) ?? '?',
            copyNodeName: standby ? nameOf.get(standby) ?? null : null,
            services: 1,
            replicated: standby ? 1 : 0,
            unprotectedData: [] as string[],
            serviceNames: [{ name: host.kind, replicated: !!standby }],
            canMoveTo: standby ? { serverId: standby, name: nameOf.get(standby) ?? '?' } : null,
            movesWith: [] as string[],
            hostApp: { kind: host.kind, standbyBackupAt: host.standbyBackupAt },
          };
        }
        return {
          id: a.id,
          name: a.name,
          status: a.status,
          nodeId: a.serverId,
          nodeName: nameOf.get(a.serverId) ?? '?',
          copyNodeName: copy && replicated > 0 ? nameOf.get(copy.targetServerId) ?? null : null,
          services: a.services.length,
          replicated,
          unprotectedData,
          serviceNames: a.services.map((x) => ({ name: x.name, replicated: x.replicationEnabled })),
          canMoveTo: copy && replicated > 0 ? { serverId: copy.targetServerId, name: nameOf.get(copy.targetServerId) ?? '?' } : null,
          movesWith: moveGroup(a.id, depsByServer.get(a.serverId) ?? new Map())
            .filter((id) => id !== a.id)
            .map((id) => appName.get(id) ?? id),
        };
      }),
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        appName: e.appName,
        from: nameOf.get(e.fromServerId) ?? '?',
        to: nameOf.get(e.toServerId) ?? '?',
        at: e.createdAt,
        fencedAt: e.fencedAt,
        durationMs: e.durationMs,
        detail: e.detail,
      })),
    };
  }

  /**
   * Etapas de um failover/volta (detalhe do evento): o que os vigias dos dois
   * nós gravaram em volta da hora do evento, com os tempos de cada espera.
   */
  async eventTimeline(id: string) {
    const ev = await this.prisma.clusterEvent.findUnique({ where: { id } });
    if (!ev) throw new NotFoundException('Evento não encontrado.');
    const [from, to, app] = await Promise.all([
      this.prisma.server.findUnique({ where: { id: ev.fromServerId }, select: { id: true, name: true } }),
      this.prisma.server.findUnique({ where: { id: ev.toServerId }, select: { id: true, name: true } }),
      ev.applicationId ? this.prisma.application.findUnique({ where: { id: ev.applicationId }, select: { slug: true } }) : null,
    ]);
    const DAY = 24 * 3600_000;
    const entries = await this.prisma.clusterTimelineEntry.findMany({
      where: {
        serverId: { in: [ev.fromServerId, ev.toServerId] },
        ts: { gte: new Date(ev.createdAt.getTime() - DAY), lte: new Date(ev.createdAt.getTime() + 3 * DAY) },
      },
      orderBy: { ts: 'asc' },
      take: 5000,
    });
    const slugs = Array.from(new Set(entries.map((e) => e.app).filter(Boolean)));
    const apps = slugs.length ? await this.prisma.application.findMany({ where: { slug: { in: slugs } }, select: { slug: true, name: true } }) : [];
    const timeline = buildTimeline(entries, {
      kind: ev.kind,
      slug: ev.kind === 'panel-failover' ? 'velix-system' : app?.slug ?? null,
      at: ev.createdAt,
      from: { id: ev.fromServerId, name: from?.name ?? '?' },
      to: { id: ev.toServerId, name: to?.name ?? '?' },
      fencedAt: ev.fencedAt,
      failedBackAt: ev.failedBackAt,
      appNames: new Map(apps.map((a) => [a.slug, a.name])),
    });
    return {
      event: { id: ev.id, kind: ev.kind, appName: ev.appName, from: from?.name ?? '?', to: to?.name ?? '?', at: ev.createdAt, detail: ev.detail },
      ...timeline,
    };
  }

  async updateSettings(input: { failoverMode?: unknown; failoverAfterSec?: unknown; switchDns?: unknown; autoProtect?: unknown; failbackAfterMin?: unknown }) {
    const data: { failoverMode?: string; failoverAfterSec?: number; switchDns?: boolean; autoProtect?: boolean; failbackAfterMin?: number } = {};
    if (input.failoverMode !== undefined) {
      if (input.failoverMode !== 'auto' && input.failoverMode !== 'confirm') throw new BadRequestException('Modo de failover inválido.');
      data.failoverMode = input.failoverMode;
    }
    if (input.failoverAfterSec !== undefined) {
      const n = Number(input.failoverAfterSec);
      if (!Number.isInteger(n) || n < 30 || n > 3600) throw new BadRequestException('O tempo até assumir deve ficar entre 30 segundos e 60 minutos.');
      data.failoverAfterSec = n;
    }
    if (input.switchDns !== undefined) data.switchDns = input.switchDns === true;
    if (input.autoProtect !== undefined) data.autoProtect = input.autoProtect === true;
    if (input.failbackAfterMin !== undefined) {
      const n = Number(input.failbackAfterMin);
      if (![0, 15, 30, 60, 120].includes(n)) throw new BadRequestException('Tempo de volta inválido.');
      data.failbackAfterMin = n;
    }
    await this.settings();
    await this.prisma.clusterSettings.update({ where: { id: 'default' }, data });
    return this.overview();
  }
}

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { deriveMirrorHealth } from '../replication/mirror-health.util';
import { buildAttention, overallHealth, auditLabel, diskNumber } from './overview.util';
import { certDaysLeft, DOMAIN_OWNERSHIP_SELECT, isMonitoredDomain } from '../uptime/uptime.util';

const DAY_MS = 24 * 3600_000;

export interface ActivityItem {
  id: string;
  at: string;
  kind: 'operation' | 'auth' | 'deploy' | 'backup' | 'autoheal';
  title: string;
  detail: string | null;
  ok: boolean | null;
  actor: string | null;
  href: string | null;
}

@Injectable()
export class OverviewService {
  constructor(private readonly prisma: PrismaService) {}

  /** Tudo que o painel de saúde precisa numa chamada só — sem SSH, só banco. */
  async overview() {
    const since = new Date(Date.now() - DAY_MS);
    const [servers, projects, services, domains, mirrors, failedDbBackups, failedVolBackups, failedDeploys, recentDeploys] = await Promise.all([
      this.prisma.server.findMany({ select: { id: true, name: true, status: true, isLocal: true, metrics: true, publicIp: true }, orderBy: { name: 'asc' } }),
      this.prisma.application.findMany({ select: { id: true, name: true, status: true, lastError: true, serverId: true } }),
      this.prisma.projectService.findMany({ select: { status: true, replicationEnabled: true } }),
      this.prisma.domain
        .findMany({ select: { hostname: true, status: true, lastError: true, probeFailures: true, lastProbeError: true, downSince: true, lastProbeOk: true, certExpiresAt: true, maintenanceEnabled: true, ...DOMAIN_OWNERSHIP_SELECT } })
        // Só domínio que ainda aponta pra algo (ver isMonitoredDomain).
        .then((list) => list.filter(isMonitoredDomain).map(({ application: _a, serviceName: _s, ...d }) => d)),
      this.prisma.serverMirror.findMany({ include: { sourceServer: { select: { name: true } }, targetServer: { select: { name: true } } } }),
      this.prisma.databaseBackupRun.findMany({
        where: { status: 'ERROR', startedAt: { gte: since } },
        include: { projectService: { select: { name: true, applicationId: true, application: { select: { name: true } } } } },
        orderBy: { startedAt: 'desc' },
        take: 10,
      }),
      this.prisma.volumeBackupRun.findMany({
        where: { status: 'ERROR', startedAt: { gte: since } },
        include: { config: { select: { projectService: { select: { name: true, applicationId: true, application: { select: { name: true } } } } } } },
        orderBy: { startedAt: 'desc' },
        take: 10,
      }),
      this.prisma.projectDeploymentRun.findMany({
        where: { status: 'ERROR', startedAt: { gte: since } },
        include: { application: { select: { name: true } } },
        orderBy: { startedAt: 'desc' },
        take: 10,
      }),
      this.prisma.projectDeploymentRun.count({ where: { startedAt: { gte: since } } }),
    ]);

    // Deploy que falhou mas já teve um com sucesso depois não é mais pendência.
    const okAfter = await this.prisma.projectDeploymentRun.findMany({
      where: { status: 'SUCCESS', applicationId: { in: failedDeploys.map((d) => d.applicationId) } },
      select: { applicationId: true, startedAt: true },
    });
    const stillFailing = failedDeploys.filter(
      (d) => !okAfter.some((o) => o.applicationId === d.applicationId && o.startedAt > d.startedAt),
    );
    const latestFailPerApp = Array.from(new Map(stillFailing.map((d) => [d.applicationId, d])).values());

    const mirrorViews = mirrors.map((m) => ({
      sourceServerId: m.sourceServerId,
      sourceName: m.sourceServer.name,
      targetServerId: m.targetServerId,
      targetName: m.targetServer.name,
      health: deriveMirrorHealth(m),
      lastSyncAt: m.lastSyncAt,
      lastSyncError: m.lastSyncError,
      promotedAt: m.promotedAt,
    }));

    const attention = buildAttention({
      servers: servers.map((s) => ({ id: s.id, name: s.name, status: s.status, metrics: s.metrics as { diskPercent?: string } | null })),
      projects,
      domains: domains.map((d) => ({
        ...d,
        certDaysLeft: d.certExpiresAt && !d.maintenanceEnabled && d.applicationId ? certDaysLeft(d.certExpiresAt, new Date()) : null,
      })),
      mirrors: mirrorViews,
      failedBackups: [
        ...failedDbBackups.map((b) => ({
          label: `${b.projectService.application.name} / ${b.projectService.name}`,
          error: b.error,
          at: b.startedAt,
          href: `/projects/${b.projectService.applicationId}/services/${encodeURIComponent(b.projectService.name)}`,
        })),
        ...failedVolBackups.map((b) => ({
          label: `${b.config.projectService.application.name} / ${b.config.projectService.name} (volume)`,
          error: b.error,
          at: b.startedAt,
          href: `/projects/${b.config.projectService.applicationId}/services/${encodeURIComponent(b.config.projectService.name)}`,
        })),
      ],
      failedDeploys: latestFailPerApp.map((d) => ({ applicationId: d.applicationId, projectName: d.application.name, error: d.error, at: d.startedAt })),
    });

    const count = <T extends { status: string }>(rows: T[], status: string) => rows.filter((r) => r.status === status).length;
    const disks = servers
      .filter((s) => s.status === 'ONLINE')
      .map((s) => diskNumber((s.metrics as { diskPercent?: string } | null)?.diskPercent))
      .filter((n): n is number => n !== null);

    return {
      health: overallHealth(attention),
      attention,
      servers: {
        total: servers.length,
        online: count(servers, 'ONLINE'),
        offline: servers.length - count(servers, 'ONLINE'),
        maxDiskPercent: disks.length ? Math.max(...disks) : null,
        list: servers.map((s) => {
          const m = s.metrics as { cpuPercent?: number | null; memUsedMb?: number | null; memTotalMb?: number | null; diskPercent?: string | null; loadAvg?: number[] | null } | null;
          return {
            id: s.id,
            name: s.name,
            status: s.status,
            isLocal: s.isLocal,
            cpuPercent: typeof m?.cpuPercent === 'number' ? Math.round(m.cpuPercent) : null,
            memPercent: m?.memTotalMb && m.memUsedMb != null ? Math.round((m.memUsedMb / m.memTotalMb) * 100) : null,
            diskPercent: diskNumber(m?.diskPercent),
            projects: projects.filter((p) => p.serverId === s.id).length,
          };
        }),
      },
      projects: {
        total: projects.length,
        running: count(projects, 'RUNNING'),
        stopped: count(projects, 'STOPPED'),
        error: count(projects, 'ERROR'),
        services: services.length,
        replicatedServices: services.filter((s) => s.replicationEnabled).length,
      },
      domains: {
        total: domains.length,
        active: count(domains, 'ACTIVE'),
        error: count(domains, 'ERROR'),
        down: domains.filter((d) => d.probeFailures >= 3).length,
        monitoredUp: domains.filter((d) => d.lastProbeOk === true).length,
      },
      replication: mirrorViews,
      deploysLast24h: recentDeploys,
    };
  }

  /**
   * Linha do tempo: operações nos servidores (canal /ops), deploys, backups e
   * eventos de acesso, tudo junto e em ordem — "o que aconteceu e quem fez".
   */
  async activity(limit = 80, kind?: string): Promise<ActivityItem[]> {
    const take = Math.min(Math.max(limit, 1), 300);
    const want = (k: string) => !kind || kind === k;
    const [audit, deploys, dbBackups, volBackups, users, heals] = await Promise.all([
      want('operation') || want('auth')
        ? this.prisma.auditLog.findMany({
            // MCP_READ (consultas de IA) fica só no registro: seria uma linha por pergunta.
            where:
              kind === 'operation'
                ? { event: { in: ['OPERATION', 'ACTION'] } }
                : kind === 'auth'
                  ? { event: { notIn: ['OPERATION', 'ACTION', 'MCP_READ'] } }
                  : { event: { not: 'MCP_READ' } },
            orderBy: { createdAt: 'desc' },
            take,
          })
        : Promise.resolve([]),
      want('deploy')
        ? this.prisma.projectDeploymentRun.findMany({ include: { application: { select: { name: true } } }, orderBy: { startedAt: 'desc' }, take })
        : Promise.resolve([]),
      want('backup')
        ? this.prisma.databaseBackupRun.findMany({
            include: { projectService: { select: { name: true, applicationId: true, application: { select: { name: true } } } } },
            orderBy: { startedAt: 'desc' },
            take,
          })
        : Promise.resolve([]),
      want('backup')
        ? this.prisma.volumeBackupRun.findMany({
            include: { config: { select: { projectService: { select: { name: true, applicationId: true, application: { select: { name: true } } } } } } },
            orderBy: { startedAt: 'desc' },
            take,
          })
        : Promise.resolve([]),
      this.prisma.user.findMany({ select: { id: true, email: true, name: true } }),
      want('autoheal') ? this.prisma.autoHealEvent.findMany({ orderBy: { at: 'desc' }, take }) : Promise.resolve([]),
    ]);
    const who = (userId: string | null | undefined, email?: string | null) =>
      users.find((u) => u.id === userId)?.name || users.find((u) => u.id === userId)?.email || email || null;

    const items: ActivityItem[] = [];
    for (const a of audit) {
      const md = (a.metadata ?? null) as Record<string, unknown> | null;
      const isOp = a.event === 'OPERATION' || a.event === 'ACTION';
      items.push({
        id: `a-${a.id}`,
        at: a.createdAt.toISOString(),
        kind: isOp ? 'operation' : 'auth',
        title: auditLabel(a.event, md),
        detail: isOp
          ? [md?.serverName ? `em ${md.serverName}` : null, typeof md?.error === 'string' ? md.error : null, typeof md?.durationMs === 'number' ? `${Math.round(md.durationMs / 1000)} s` : null]
              .filter(Boolean)
              .join(' · ') || null
          : a.ip ? `IP ${a.ip}` : null,
        ok: isOp ? md?.ok === true : !(a.event.includes('FAILED') || a.event.includes('LOCKED') || a.event.includes('BLOCKED')),
        actor: who(a.userId, a.email),
        href: isOp && typeof md?.serverId === 'string' ? `/servers/${md.serverId}` : null,
      });
    }
    for (const d of deploys) {
      items.push({
        id: `d-${d.id}`,
        at: d.startedAt.toISOString(),
        kind: 'deploy',
        title: `Deploy de ${d.application.name}${d.status === 'RUNNING' ? ' em andamento' : d.status === 'ERROR' ? ' falhou' : ''}`,
        detail: [d.commitMessage?.split('\n')[0], d.commitSha?.slice(0, 7), d.trigger === 'webhook' ? 'via push' : d.trigger === 'auto-heal' ? 'push sem webhook' : null, d.error].filter(Boolean).join(' · ') || null,
        ok: d.status === 'RUNNING' ? null : d.status === 'SUCCESS',
        actor: who(d.triggeredByUserId) ?? (d.trigger === 'webhook' ? 'GitHub' : d.trigger === 'auto-heal' ? 'auto-correção' : null),
        href: `/projects/${d.applicationId}`,
      });
    }
    for (const b of dbBackups) {
      items.push({
        id: `b-${b.id}`,
        at: b.startedAt.toISOString(),
        kind: 'backup',
        title: `Backup do banco ${b.projectService.application.name} / ${b.projectService.name}`,
        detail: b.error ?? (b.sizeBytes ? `${(b.sizeBytes / 1024 / 1024).toFixed(1)} MB${b.uploadedRemote ? ' · enviado ao destino remoto' : ''}` : null),
        ok: b.status === 'RUNNING' ? null : b.status === 'SUCCESS',
        actor: b.trigger === 'scheduled' ? 'agendado' : null,
        href: `/projects/${b.projectService.applicationId}/services/${encodeURIComponent(b.projectService.name)}`,
      });
    }
    for (const b of volBackups) {
      const ps = b.config.projectService;
      items.push({
        id: `v-${b.id}`,
        at: b.startedAt.toISOString(),
        kind: 'backup',
        title: `Backup de volume ${ps.application.name} / ${ps.name}`,
        detail: b.error ?? (b.sizeBytes ? `${(b.sizeBytes / 1024 / 1024).toFixed(1)} MB` : null),
        ok: b.status === 'RUNNING' ? null : b.status === 'SUCCESS',
        actor: b.trigger === 'scheduled' ? 'agendado' : null,
        href: `/projects/${ps.applicationId}/services/${encodeURIComponent(ps.name)}`,
      });
    }
    for (const h of heals) {
      items.push({
        id: `h-${h.id}`,
        at: h.at.toISOString(),
        kind: 'autoheal',
        title: autoHealTitle(h.outcome, h.title),
        detail: [h.serverName ? `em ${h.serverName}` : null, h.detail || null, h.attempt > 1 ? `tentativa ${h.attempt}` : null].filter(Boolean).join(' · ') || null,
        ok: h.outcome === 'fixed',
        actor: h.trigger === 'manual' ? who(h.userId) : 'Velix',
        href: '/settings?tab=autoheal',
      });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, take);
  }
}

function autoHealTitle(outcome: string, title: string): string {
  switch (outcome) {
    case 'fixed':
      return `Consertado: ${title}`;
    case 'gave-up':
      return `Não conseguiu consertar: ${title}`;
    case 'failed':
      return `Tentativa de conserto falhou: ${title}`;
    default:
      return `Detectado: ${title}`;
  }
}

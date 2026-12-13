import type { PrismaService } from '../prisma/prisma.service';
import type { ClusterService } from '../replication/cluster.service';

/**
 * Dados que o MCP entrega pra IA e que o diagnóstico do Suporte manda junto
 * do chamado — uma montagem só pros dois (ver mcp-tools.ts e
 * support/diagnostics.service.ts).
 */

/** Alertas abertos agora + os últimos avisos enviados (sem repetir o mesmo aviso por destino). */
export async function recentAlertsData(prisma: PrismaService, limit: number) {
  const [open, sent] = await Promise.all([
    prisma.alertState.findMany({ orderBy: { openedAt: 'desc' } }),
    // Um aviso vai pra vários destinos (app, Discord...) — vira várias linhas.
    prisma.alertDelivery.findMany({ orderBy: { sentAt: 'desc' }, take: limit * 6, select: { fingerprint: true, title: true, body: true, sentAt: true } }),
  ]);
  const seen = new Set<string>();
  const recent = sent
    .filter((d) => {
      const key = `${d.fingerprint}|${d.title}|${Math.floor(d.sentAt.getTime() / 60_000)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
  return {
    open: open.map((a) => ({ fingerprint: a.fingerprint, title: a.title, openedAt: a.openedAt, lastSeenAt: a.lastSeenAt })),
    recent,
    // o que o Velix consertou sozinho (detalhe e o que ainda acompanha: auto_heal_log)
    autoHealed: (await autoHealData(prisma, 10)).events.filter((e) => e.outcome === 'fixed'),
  };
}

/** Auto-correção: o que o Velix consertou (ou tentou) e os problemas que ainda acompanha. */
export async function autoHealData(prisma: PrismaService, limit: number) {
  const [events, watching] = await Promise.all([
    prisma.autoHealEvent.findMany({
      orderBy: { at: 'desc' },
      take: limit,
      select: { at: true, rule: true, title: true, outcome: true, detail: true, attempt: true, trigger: true, serverName: true },
    }),
    prisma.autoHealState.findMany({
      orderBy: { firstSeenAt: 'desc' },
      select: { key: true, rule: true, title: true, detail: true, attempts: true, waiting: true, lastError: true, gaveUpAt: true, firstSeenAt: true },
    }),
  ]);
  return { events, watching };
}

/** Cluster/replicação: onde o painel roda, cópias entre servidores e a visão geral do ClusterService. */
export async function clusterStatusData(prisma: PrismaService, cluster: ClusterService) {
  const [overview, mirrors, local, panelAway] = await Promise.all([
    cluster.overview(),
    prisma.serverMirror.findMany({
      select: {
        status: true,
        lastSyncAt: true,
        lastSyncError: true,
        promotedAt: true,
        snapshotIntervalSec: true,
        sourceServer: { select: { name: true } },
        targetServer: { select: { name: true } },
      },
    }),
    prisma.server.findFirst({ where: { isLocal: true }, select: { name: true } }),
    prisma.clusterEvent.findFirst({ where: { kind: 'panel-failover', failedBackAt: null }, orderBy: { createdAt: 'desc' } }),
  ]);
  return {
    panel: {
      runningOn: local?.name ?? null,
      onStandby: process.env.VELIX_PANEL_STANDBY === 'true',
      awaySince: process.env.VELIX_PANEL_STANDBY === 'true' ? (panelAway?.createdAt ?? null) : null,
    },
    replication: mirrors.map(({ sourceServer, targetServer, ...m }) => ({ from: sourceServer.name, to: targetServer.name, ...m })),
    ...overview,
  };
}

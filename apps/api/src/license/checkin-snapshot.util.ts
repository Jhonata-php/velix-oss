import { PrismaService } from '../prisma/prisma.service';
import { deriveMirrorHealth } from '../replication/mirror-health.util';

export interface CheckinSnapshot {
  cpuPercent: number | null;
  memUsedMb: number | null;
  memTotalMb: number | null;
  diskPercent: number | null;
  projectsRunning: number;
  projectsStopped: number;
  projectsError: number;
  /** Servidores que este painel gerencia (o próprio incluso) — o Velix Cloud
   * mostra "2 servidores" no cartão da instalação. */
  serversTotal: number;
  serversOnline: number;
  /** Nome e status de cada servidor (até 50) — o Velix Cloud lista no cartão
   * da instalação, mostrando que um servidor extra é parte deste painel. */
  servers: { name: string; status: string; isLocal: boolean }[];
  /** Pares de replicação (quem copia pra quem) — o Velix Cloud anima no cartão. */
  replication: { from: string; to: string; status: string; lastSyncAt: string | null }[];
}

/**
 * Resumo de host + contagem de projetos desta instalação. Usado tanto pelo
 * check-in de licença (a cada 1min, chamada de saída) quanto pelo canal de
 * controle ao vivo (event.status). Uma implementação só pros dois.
 */
export async function buildCheckinSnapshot(prisma: PrismaService): Promise<CheckinSnapshot> {
  const [localServer, statusCounts, servers, mirrors] = await Promise.all([
    prisma.server.findFirst({ where: { isLocal: true }, select: { metrics: true } }),
    prisma.application.groupBy({ by: ['status'], _count: true }),
    prisma.server.findMany({ select: { name: true, status: true, isLocal: true }, orderBy: [{ isLocal: 'desc' }, { name: 'asc' }] }),
    prisma.serverMirror.findMany({
      include: { sourceServer: { select: { name: true } }, targetServer: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    }),
  ]);

  const metrics = (localServer?.metrics ?? null) as {
    cpuPercent?: number | null;
    memUsedMb?: number | null;
    memTotalMb?: number | null;
    diskPercent?: string | null;
  } | null;

  const countFor = (status: string) => statusCounts.find((s) => s.status === status)?._count ?? 0;

  return {
    cpuPercent: metrics?.cpuPercent ?? null,
    memUsedMb: metrics?.memUsedMb ?? null,
    memTotalMb: metrics?.memTotalMb ?? null,
    diskPercent: metrics?.diskPercent ? Number(metrics.diskPercent.replace('%', '')) || null : null,
    projectsRunning: countFor('RUNNING'),
    projectsStopped: countFor('STOPPED') + countFor('EMPTY'),
    projectsError: countFor('ERROR'),
    serversTotal: servers.length,
    serversOnline: servers.filter((s) => s.status === 'ONLINE').length,
    servers: servers.slice(0, 50).map((s) => ({ name: s.name, status: s.status, isLocal: !!s.isLocal })),
    replication: mirrors.slice(0, 20).map((m) => ({
      from: m.sourceServer.name,
      to: m.targetServer.name,
      status: deriveMirrorHealth(m),
      lastSyncAt: m.lastSyncAt ? m.lastSyncAt.toISOString() : null,
    })),
  };
}

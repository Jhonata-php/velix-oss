export interface ControlStatus {
  version: string;
  host: {
    cpuPercent: number | null;
    memUsedMb: number | null;
    memTotalMb: number | null;
    diskPercent: number | null;
    uptimeSec: number | null;
  };
  projects: { running: number; stopped: number; error: number };
  mirror: { configured: boolean; status: string | null; lastSyncAt: string | null } | null;
  /** Todos os pares primário → standby desta instalação (o `mirror` acima é
   * só o primeiro, mantido por compatibilidade com o velix-admin antigo). */
  mirrors: ControlMirror[];
  servers: { id: string; name: string; status: string }[];
}

export interface ControlMirror {
  sourceServerId: string;
  sourceServerName: string;
  targetServerId: string;
  targetServerName: string;
  /** Já derivado (ver deriveMirrorHealth) — HEALTHY/DEGRADED/... */
  status: string;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  snapshotIntervalSec: number;
  promotedAt: string | null;
  replicatedServices: number;
}

/**
 * Monta o payload de `event.status` do canal de controle a partir de dados
 * já coletados. Função pura — sem Prisma, sem I/O, sem relógio. Quem coleta
 * `snapshot`/`uptimeSec`/`mirror`/`servers` é o ControlChannelService.
 */
export function buildControlStatus(deps: {
  version: string;
  snapshot: {
    cpuPercent: number | null;
    memUsedMb: number | null;
    memTotalMb: number | null;
    diskPercent: number | null;
    projectsRunning: number;
    projectsStopped: number;
    projectsError: number;
  };
  uptimeSec: number | null;
  mirror: { status: string; lastSyncAt: Date | null } | null;
  mirrors?: {
    sourceServerId: string;
    sourceServerName: string;
    targetServerId: string;
    targetServerName: string;
    status: string;
    lastSyncAt: Date | null;
    lastSyncError: string | null;
    snapshotIntervalSec: number;
    promotedAt: Date | null;
    replicatedServices: number;
  }[];
  servers: { id: string; name: string; status: string }[];
}): ControlStatus {
  const { version, snapshot, uptimeSec, mirror, servers } = deps;
  return {
    version,
    host: {
      cpuPercent: snapshot.cpuPercent,
      memUsedMb: snapshot.memUsedMb,
      memTotalMb: snapshot.memTotalMb,
      diskPercent: snapshot.diskPercent,
      uptimeSec,
    },
    projects: {
      running: snapshot.projectsRunning,
      stopped: snapshot.projectsStopped,
      error: snapshot.projectsError,
    },
    mirror: mirror
      ? { configured: true, status: mirror.status, lastSyncAt: mirror.lastSyncAt?.toISOString() ?? null }
      : null,
    mirrors: (deps.mirrors ?? []).map((m) => ({
      sourceServerId: m.sourceServerId,
      sourceServerName: m.sourceServerName,
      targetServerId: m.targetServerId,
      targetServerName: m.targetServerName,
      status: m.status,
      lastSyncAt: m.lastSyncAt?.toISOString() ?? null,
      lastSyncError: m.lastSyncError ? m.lastSyncError.slice(0, 300) : null,
      snapshotIntervalSec: m.snapshotIntervalSec,
      promotedAt: m.promotedAt?.toISOString() ?? null,
      replicatedServices: m.replicatedServices,
    })),
    servers: servers.map((s) => ({ id: s.id, name: s.name, status: s.status })),
  };
}

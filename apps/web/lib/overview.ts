/** Tipos de GET /overview e GET /activity (ver apps/api/src/overview). */
export interface AttentionItem {
  severity: 'critical' | 'warning';
  kind: 'server' | 'disk' | 'project' | 'domain' | 'replication' | 'backup' | 'deploy';
  title: string;
  detail: string | null;
  href: string;
  at: string | null;
}

export interface OverviewData {
  health: 'ok' | 'warning' | 'critical';
  attention: AttentionItem[];
  servers: {
    total: number;
    online: number;
    offline: number;
    maxDiskPercent: number | null;
    list: { id: string; name: string; status: string; isLocal: boolean; cpuPercent: number | null; memPercent: number | null; diskPercent: number | null; projects: number }[];
  };
  projects: { total: number; running: number; stopped: number; error: number; services: number; replicatedServices: number };
  domains: { total: number; active: number; error: number; down?: number; monitoredUp?: number };
  replication: {
    sourceServerId: string;
    sourceName: string;
    targetServerId: string;
    targetName: string;
    health: string;
    lastSyncAt: string | null;
    lastSyncError: string | null;
    promotedAt: string | null;
  }[];
  deploysLast24h: number;
}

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

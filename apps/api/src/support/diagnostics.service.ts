import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ServersService } from '../servers/servers.service';
import { ClusterService } from '../replication/cluster.service';
import { UpdateService } from '../updates/update.service';
import { VersionService } from '../version/version.service';
import { clusterStatusData, recentAlertsData } from '../mcp/mcp-data';
import { redactDeep, tailLogLines } from './redact.util';
import { DIAGNOSTIC_SECTIONS, type DiagnosticSection } from './support.util';

const LOG_LINES = 120;
const API_CONTAINER = 'velix-api';
/** Cada parte tem prazo próprio: um servidor que não responde não segura o chamado. */
const PART_TIMEOUT_MS = 12_000;

const EVENT_LABEL: Record<string, string> = {
  move: 'Mudou de servidor',
  failover: 'Failover',
  'agent-failover': 'Failover automático',
  'panel-failover': 'Painel assumido pelo reserva',
};

function withTimeout<T>(p: Promise<T>, ms = PART_TIMEOUT_MS): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('demorou demais')), ms).unref?.())]);
}

function percent(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  if (typeof v === 'string') {
    const n = Number(v.replace('%', ''));
    return Number.isFinite(n) ? Math.round(n) : null;
  }
  return null;
}

/**
 * Diagnóstico que vai junto do chamado de suporte — o que a equipe precisa
 * pra entender a instalação sem pedir print de cada tela. Nunca lê .env,
 * credenciais de servidor, tokens nem chaves; e tudo passa pelo filtro de
 * segredos no fim (redactDeep), porque erro e log às vezes carregam um.
 */
@Injectable()
export class DiagnosticsService {
  private readonly logger = new Logger(DiagnosticsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly servers: ServersService,
    private readonly cluster: ClusterService,
    private readonly updates: UpdateService,
    private readonly version: VersionService,
  ) {}

  async build(sections: DiagnosticSection[] = DIAGNOSTIC_SECTIONS.map((s) => s.key)): Promise<Record<string, unknown>> {
    const want = new Set(sections);
    const out: Record<string, unknown> = { generatedAt: new Date().toISOString() };
    const part = async (key: DiagnosticSection, fn: () => Promise<unknown>) => {
      if (!want.has(key)) return;
      try {
        out[key] = await withTimeout(fn());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Diagnóstico: parte "${key}" falhou (${msg}).`);
        out[key] = { error: `Não foi possível coletar: ${msg}` };
      }
    };

    await Promise.all([
      part('version', () => this.versionPart()),
      part('servers', () => this.serversPart()),
      part('cluster', () => this.clusterPart()),
      part('alerts', () => this.alertsPart()),
      part('logs', () => this.logsPart()),
    ]);
    // "Onde o painel roda" vem junto da versão, mas fica no topo do diagnóstico.
    const v = out.version as { panel?: unknown } | undefined;
    if (v?.panel) {
      out.panel = v.panel;
      delete v.panel;
    }
    return redactDeep(out);
  }

  private async versionPart() {
    const latest = await this.updates.check({ force: false }).catch(() => null);
    const local = await this.prisma.server.findFirst({ where: { isLocal: true }, select: { name: true } });
    const origin = (process.env.WEB_ORIGIN ?? '').trim().replace(/\/+$/, '');
    return {
      installed: this.version.getVersion(),
      commit: this.version.getInfo().commit,
      latest: latest?.release?.version ?? null,
      updateAvailable: !!latest?.updateAvailable,
      uptimeSec: Math.floor(process.uptime()),
      panel: {
        runningOn: local?.name ?? null,
        onStandby: process.env.VELIX_PANEL_STANDBY === 'true',
        url: /^https?:\/\//.test(origin) ? origin : null,
      },
    };
  }

  private async serversPart() {
    const rows = await this.prisma.server.findMany({
      orderBy: [{ isLocal: 'desc' }, { name: 'asc' }],
      select: {
        name: true,
        status: true,
        isLocal: true,
        osName: true,
        osVersion: true,
        dockerVersion: true,
        platformState: true,
        metrics: true,
        metricsCheckedAt: true,
        lastCheckedAt: true,
        _count: { select: { applications: true } },
      },
    });
    return rows.map((s) => {
      const m = (s.metrics ?? {}) as { cpuPercent?: number; memUsedMb?: number; memTotalMb?: number; diskPercent?: string | number };
      return {
        name: s.name,
        status: s.status,
        isLocal: s.isLocal,
        os: [s.osName, s.osVersion].filter(Boolean).join(' ') || null,
        docker: s.dockerVersion ?? null,
        platform: s.platformState,
        cpu: percent(m.cpuPercent),
        memory: m.memTotalMb && m.memUsedMb != null ? Math.round((m.memUsedMb / m.memTotalMb) * 100) : null,
        disk: percent(m.diskPercent),
        projects: s._count.applications,
        metricsAt: s.metricsCheckedAt,
        checkedAt: s.lastCheckedAt,
      };
    });
  }

  private async clusterPart() {
    const data = await clusterStatusData(this.prisma, this.cluster);
    return {
      panel: data.panel,
      settings: data.settings,
      replication: data.replication.map((r) => ({
        from: r.from,
        to: r.to,
        status: r.status,
        lastSyncAt: r.lastSyncAt,
        lastSyncError: r.lastSyncError,
        promotedAt: r.promotedAt,
        snapshotIntervalSec: r.snapshotIntervalSec,
      })),
      apps: (data.apps ?? []).slice(0, 60).map((a) => ({ name: a.name, status: a.status, on: a.nodeName, replicated: a.replicated, unprotectedData: a.unprotectedData })),
      events: (data.events ?? []).slice(0, 10).map((e) => ({
        kind: e.kind,
        title: `${EVENT_LABEL[e.kind] ?? e.kind} · ${e.appName} (${e.from} → ${e.to})`,
        createdAt: e.at,
        durationMs: e.durationMs,
        detail: e.detail ?? null,
      })),
    };
  }

  private async alertsPart() {
    const { open, recent } = await recentAlertsData(this.prisma, 15);
    return {
      open: open.map((a) => ({ title: a.title, openedAt: a.openedAt, lastSeenAt: a.lastSeenAt })),
      recent: recent.map((a) => ({ title: a.title, body: a.body, sentAt: a.sentAt })),
    };
  }

  /** Log do container da API (o painel), lido pelo servidor local — mesmo caminho do container_logs do MCP. */
  private async logsPart() {
    const local = await this.prisma.server.findFirst({ where: { isLocal: true }, select: { id: true } });
    if (!local) return { source: API_CONTAINER, lines: '', error: 'Servidor local não cadastrado.' };
    const { logs } = await this.servers.containerLogs(local.id, API_CONTAINER, LOG_LINES * 2);
    return { source: API_CONTAINER, lines: tailLogLines(logs, LOG_LINES) };
  }
}

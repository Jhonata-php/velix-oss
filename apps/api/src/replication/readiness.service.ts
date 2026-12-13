import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Server } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SshService } from '../ssh/ssh.service';
import { buildConnectOptions } from '../ssh/connect-options.util';
import { deriveMirrorHealth } from './mirror-health.util';
import { NodeAgentService } from './node-agent.service';
import { PanelStandbyService } from './panel-standby.service';
import { ReplicationService } from './replication.service';
import { buildReadiness, parseReadinessProbe, readinessProbeCommand, type PairReadiness, type ReadinessNodeInput } from './readiness.util';

/** Conferência sozinha a cada 3 min; a tela lê o que ficou guardado. */
const MAX_AGE_MS = 4 * 60_000;
/** "Conferir agora" não abre SSH mais que isso. */
const MIN_REFRESH_MS = 20_000;

/**
 * "Pronto para failover?" por par do cluster (ver readiness.util). Uma leitura
 * SSH por nó, o resto do banco e da memória dos outros serviços.
 */
@Injectable()
export class ReadinessService {
  private readonly logger = new Logger(ReadinessService.name);
  private cache: { at: number; pairs: PairReadiness[] } | null = null;
  private inflight: Promise<PairReadiness[]> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly replication: ReplicationService,
    private readonly agents: NodeAgentService,
    private readonly panelStandby: PanelStandbyService,
  ) {}

  @Cron('*/3 * * * *')
  async scheduled() {
    await this.check().catch((e) => this.logger.warn(`pronto para failover: ${e instanceof Error ? e.message : e}`));
  }

  async get(refresh = false): Promise<{ pairs: PairReadiness[]; checkedAt: string | null }> {
    const age = this.cache ? Date.now() - this.cache.at : Infinity;
    if (!this.cache || age > MAX_AGE_MS || (refresh && age > MIN_REFRESH_MS)) await this.check();
    return { pairs: this.cache?.pairs ?? [], checkedAt: this.cache ? new Date(this.cache.at).toISOString() : null };
  }

  private check(): Promise<PairReadiness[]> {
    this.inflight ??= this.collect()
      .then((pairs) => {
        this.cache = { at: Date.now(), pairs };
        return pairs;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  private async collect(): Promise<PairReadiness[]> {
    const pairs = await this.agents.pairs();
    if (!pairs.length) return [];
    const mirrors = await this.prisma.serverMirror.findMany();
    const local = await this.prisma.server.findFirst({ where: { isLocal: true }, select: { id: true } });
    const onStandby = process.env.VELIX_PANEL_STANDBY === 'true';
    // painel reserva: um SSH só, e só pro par do painel
    const panelPair = pairs.some(([a, b]) => a.id === local?.id || b.id === local?.id);
    const standbyStatus = panelPair && !onStandby ? await this.panelStandby.status().catch(() => null) : null;
    const homeGone = onStandby && (await this.agents.panelHomeGone().catch(() => false));

    const out: PairReadiness[] = [];
    for (const [a, b] of pairs) {
      const hasPanel = !!local && (a.id === local.id || b.id === local.id);
      const role = (s: Server): ReadinessNodeInput['panelRole'] => {
        if (!hasPanel) return null;
        const here = s.id === local!.id;
        // origem excluída ou sem o painel: o outro nó não é a casa do painel
        if (homeGone && !here) return null;
        return here === !onStandby ? 'origin' : 'standby';
      };
      const nodes = (await Promise.all([a, b].map((s) => this.nodeInput(s, role(s))))) as [ReadinessNodeInput, ReadinessNodeInput];
      const names = new Map([a, b].map((s) => [s.id, s.name]));
      out.push(
        buildReadiness({
          nodes,
          mirrors: mirrors
            .filter((m) => names.has(m.sourceServerId) && names.has(m.targetServerId))
            .map((m) => ({
              sourceName: names.get(m.sourceServerId)!,
              targetName: names.get(m.targetServerId)!,
              health: deriveMirrorHealth(m),
              lastSyncAt: m.lastSyncAt,
              lastSyncError: m.lastSyncError,
            })),
          standby: hasPanel ? { runningOnStandby: onStandby, homeGone, panelServerId: local!.id, status: standbyStatus } : null,
        }),
      );
    }
    return out;
  }

  private async nodeInput(s: Server, panelRole: ReadinessNodeInput['panelRole']): Promise<ReadinessNodeInput> {
    const dbs = await this.replication.databaseVolumes(s.id).catch(() => []);
    const r = await this.ssh.runCommand(buildConnectOptions(s), readinessProbeCommand(dbs.flatMap((d) => d.dirs)), 30_000).catch(() => null);
    return {
      id: s.id,
      name: s.name,
      probe: r ? parseReadinessProbe(r.stdout) : null,
      dbs,
      expectedHash: this.agents.expectedHash.get(s.id) ?? null,
      agentSyncError: this.agents.syncErrors.get(s.id) ?? null,
      panelRole,
    };
  }
}

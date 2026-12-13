import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { ClusterService } from './cluster.service';
import { NodeAgentService } from './node-agent.service';
import { PanelStandbyService } from './panel-standby.service';
import { ReadinessService } from './readiness.service';
import { PrismaService } from '../prisma/prisma.service';

@Controller('cluster')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ClusterController {
  constructor(
    private readonly cluster: ClusterService,
    private readonly agents: NodeAgentService,
    private readonly panelStandby: PanelStandbyService,
    private readonly prisma: PrismaService,
    private readonly readiness: ReadinessService,
  ) {}

  @Get()
  overview() {
    return this.cluster.overview();
  }

  /** Linha do tempo de um failover/volta (detalhe do evento no Histórico). */
  @Get('events/:id/timeline')
  eventTimeline(@Param('id') id: string) {
    return this.cluster.eventTimeline(id);
  }

  /** Como o vigia de cada nó está vendo o outro (SSH — fora do GET principal
   * pra tela abrir rápido mesmo com um nó fora do ar). */
  @Get('agents')
  agentStates() {
    return this.agents.states();
  }

  /** "Pronto para failover?" por par — conferido sozinho a cada 3 min (`refresh=1` confere agora). */
  @Get('readiness')
  readinessCheck(@Query('refresh') refresh?: string) {
    return this.readiness.get(refresh === '1');
  }

  /** Onde o painel está rodando: fora do servidor de origem depois de uma queda? (faixa no topo) */
  @Get('panel-location')
  async panelLocation() {
    if (process.env.VELIX_PANEL_STANDBY !== 'true') return { away: false };
    const ev = await this.prisma.clusterEvent.findFirst({ where: { kind: 'panel-failover', failedBackAt: null }, orderBy: { createdAt: 'desc' } });
    const [here, home] = await Promise.all([
      this.prisma.server.findFirst({ where: { isLocal: true }, select: { name: true } }),
      ev ? this.prisma.server.findUnique({ where: { id: ev.fromServerId }, select: { name: true } }) : null,
    ]);
    const settings = await this.prisma.clusterSettings.findUnique({ where: { id: 'default' } });
    const back = ev?.fencedAt ?? null;
    const minutes = settings?.failbackAfterMin ?? 0;
    return {
      away: true,
      here: here?.name ?? null,
      home: home?.name ?? null,
      homeGone: await this.agents.panelHomeGone(),
      since: ev?.createdAt ?? null,
      homeBackAt: back,
      kept: ev?.detail === 'manter',
      returnAt: back && minutes && ev?.detail !== 'manter' ? new Date(back.getTime() + minutes * 60_000) : null,
    };
  }

  @Post('panel-return')
  @MinRole('admin')
  panelReturn() {
    return this.agents.returnPanel();
  }

  @Post('panel-adopt')
  @MinRole('admin')
  panelAdopt() {
    return this.agents.adoptPanelHome();
  }

  @Post('panel-move')
  @MinRole('admin')
  panelMove() {
    return this.agents.movePanel();
  }

  @Post('panel-keep')
  @MinRole('admin')
  panelKeep() {
    return this.agents.keepPanelHere();
  }

  /** Painel reserva no outro nó: pronto, versão, quando foi preparado e o que a auto-correção está fazendo com ele. */
  @Get('panel-standby')
  async panelStandbyStatus() {
    const [status, heal] = await Promise.all([
      this.panelStandby.status(),
      this.prisma.autoHealState
        .findUnique({ where: { key: 'panel-standby' }, select: { attempts: true, nextAttemptAt: true, gaveUpAt: true, lastError: true, waiting: true } })
        .catch(() => null),
    ]);
    return { ...status, autoHeal: heal };
  }

  @Post('agents/sync')
  @MinRole('admin')
  syncAgents() {
    return this.agents.syncAll();
  }

  @Patch('settings')
  @MinRole('admin')
  async update(@Body() body: { failoverMode?: unknown; failoverAfterSec?: unknown; switchDns?: unknown; autoProtect?: unknown; failbackAfterMin?: unknown }) {
    const r = await this.cluster.updateSettings(body ?? {});
    // configuração nova vale nos vigias na hora
    void this.agents.syncAll().catch(() => undefined);
    return r;
  }
}

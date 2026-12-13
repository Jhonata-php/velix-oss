import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { ServersService } from '../servers/servers.service';
import { SshService } from '../ssh/ssh.service';
import { ApplicationsService } from '../applications/applications.service';
import { ServerWatcher } from './server-watcher';
import { ThresholdAlertService } from './threshold-alert.service';
import { RawSample } from './metrics-sample.util';
import { monitoringFlags } from './monitoring-config';
import { ORPHAN_STREAMS_CLEANUP_COMMAND } from '../ssh/stream-command.util';

/** Servidores conferidos ao mesmo tempo (status/métricas) — um servidor lento
 * ou fora do ar não segura os outros, e o painel não abre dezenas de SSH. */
const SERVER_CONCURRENCY = 3;

async function forEachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}

@Injectable()
export class MonitoringService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MonitoringService.name);
  private readonly watchers = new Map<string, ServerWatcher>();
  private readonly sampleQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly servers: ServersService,
    private readonly ssh: SshService,
    private readonly evaluator: ThresholdAlertService,
    private readonly applications: ApplicationsService,
  ) {}

  async onModuleInit() {
    const f = monitoringFlags();
    if (!f.watchers || !f.metrics || !f.appStatus) {
      this.logger.log(
        `Monitoramento automático (modo de manutenção): vigias ${f.watchers ? 'ligados' : 'DESLIGADOS'}, ` +
          `métricas ${f.metrics ? 'ligadas' : 'DESLIGADAS'}, status dos projetos ${f.appStatus ? 'ligado' : 'DESLIGADO'}.`,
      );
    }
    try {
      await this.reconcile();
    } catch (err) {
      // Não derruba o boot da API por uma falha pontual na primeira
      // reconciliação (ex.: banco ainda subindo) — o próprio @Cron tenta de
      // novo no minuto seguinte.
      this.logger.warn(`reconciliação inicial falhou: ${err instanceof Error ? err.message : err}`);
    }
  }

  onModuleDestroy() {
    for (const watcher of this.watchers.values()) watcher.stop();
  }

  /**
   * `ThresholdAlertService.evaluate()` faz um `findUnique` seguido de
   * `create` no `AlertState` sem transação — se duas amostras da MESMA
   * `serverId` chegarem juntas (ex.: várias linhas bufferizadas entregues de
   * uma vez depois de o watcher reconectar) e forem processadas em
   * paralelo, as duas podem ver "não existe" e as duas tentar criar,
   * estourando a constraint única e abortando a avaliação do restante das
   * preferências/métricas daquele instante. Encadear as amostras de um
   * mesmo servidor numa fila serial resolve na raiz, sem mexer em
   * `evaluate()` — amostras de servidores diferentes continuam paralelas.
   */
  private enqueueSample(serverId: string, sample: RawSample): void {
    const previous = this.sampleQueues.get(serverId) ?? Promise.resolve();
    const next = previous
      .then(() => this.evaluator.handleSample(serverId, sample))
      .catch((err) => this.logger.warn(`amostra de ${serverId}: ${err}`));
    this.sampleQueues.set(serverId, next);
  }

  /**
   * Compara servidores cadastrados com watchers rodando e ajusta — cobre
   * servidor criado/removido sem precisar acoplar ServersService a este
   * módulo. Roda a cada minuto: novo servidor cadastrado leva até 1min pra
   * começar a ser monitorado, o que é aceitável (o cadastro em si não é uma
   * operação de alta frequência).
   */
  @Cron('*/1 * * * *')
  async reconcile() {
    // Vigias desligados (MONITORING_WATCHERS_ENABLED=false): para os que já
    // estavam de pé e não abre nenhum novo.
    if (!monitoringFlags().watchers) {
      if (this.watchers.size > 0) {
        for (const watcher of this.watchers.values()) watcher.stop();
        this.logger.log(`Vigias de servidor parados (${this.watchers.size}) — monitoramento em manutenção.`);
        this.watchers.clear();
        this.sampleQueues.clear();
      }
      return;
    }
    const servers = await this.prisma.server.findMany({ select: { id: true } });
    const currentIds = new Set(servers.map((s) => s.id));

    for (const [id, watcher] of this.watchers) {
      if (!currentIds.has(id)) {
        watcher.stop();
        this.watchers.delete(id);
        this.sampleQueues.delete(id);
      }
    }

    for (const id of currentIds) {
      if (this.watchers.has(id)) continue;
      try {
        const { options } = await this.servers.getServerWithConnectOptions(id);
        const watcher = new ServerWatcher(
          id,
          options,
          this.ssh,
          (sample) => this.enqueueSample(id, sample),
          (event) => void this.evaluator.handleDockerEvent(id, event).catch((err) => this.logger.warn(`evento de ${id}: ${err}`)),
        );
        watcher.start();
        this.watchers.set(id, watcher);
      } catch (err) {
        this.logger.warn(`Não foi possível iniciar monitoramento de ${id}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  private readonly metricFailures = new Map<string, number>();
  private collecting = false;

  /**
   * Histórico de métricas (os gráficos da tela do servidor) gravado a cada
   * 2 minutos, com ou sem alguém olhando — antes uma amostra só era gravada
   * quando a tela do servidor era aberta, e o gráfico vinha vazio/com 2
   * pontos. Servidor só vira "fora do ar" depois de 2 falhas seguidas.
   */
  @Cron('*/2 * * * *')
  async collectAllMetrics() {
    if (!monitoringFlags().metrics || this.collecting) return;
    this.collecting = true;
    try {
      // Docker + Traefik já instalados = plataforma pronta. O estado só virava
      // "Pronto" quando alguém abria a aba Proxy do servidor; o do próprio
      // painel ficava "Não preparado" pra sempre.
      await this.prisma.server
        .updateMany({ where: { platformState: 'NOT_PREPARED', dockerInstalled: true, traefikInstalled: true }, data: { platformState: 'READY' } })
        .catch(() => undefined);
      const servers = await this.prisma.server.findMany({ select: { id: true } });
      await forEachLimited(servers, SERVER_CONCURRENCY, async ({ id }) => {
        try {
          const failures = this.metricFailures.get(id) ?? 0;
          const r = await this.servers.collectMetrics(id, { markOffline: failures >= 1 });
          this.metricFailures.set(id, r.online ? 0 : failures + 1);
        } catch (err) {
          this.logger.warn(`Coleta de métricas de ${id} falhou: ${err instanceof Error ? err.message : err}`);
        }
      });
    } finally {
      this.collecting = false;
    }
  }

  /**
   * Faxina de `docker logs -f` / `docker events` órfãos (pai = PID 1) que
   * versões antigas deixavam nos servidores — cada um mantinha o dockerd
   * servindo um stream pra ninguém. Os comandos novos já morrem junto com a
   * conexão; isto limpa o que sobrou e qualquer escape. Não depende do modo
   * de manutenção: é limpeza, não monitoramento.
   */
  private cleaningOrphans = false;

  @Cron('*/10 * * * *')
  async cleanupOrphanStreams() {
    if (this.cleaningOrphans) return;
    this.cleaningOrphans = true;
    try {
      const servers = await this.prisma.server.findMany({ select: { id: true, name: true } });
      await forEachLimited(servers, SERVER_CONCURRENCY, async ({ id, name }) => {
        try {
          const { options } = await this.servers.getServerWithConnectOptions(id);
          const r = await this.ssh.runCommand(options, ORPHAN_STREAMS_CLEANUP_COMMAND, 20_000);
          const killed = Number(/orphans-killed=(\d+)/.exec(r.stdout ?? '')?.[1] ?? 0);
          if (killed > 0) this.logger.log(`${name}: ${killed} stream(s) órfão(s) do Docker encerrado(s).`);
        } catch (err) {
          this.logger.debug(`faxina de streams em ${name}: ${err instanceof Error ? err.message : err}`);
        }
      });
    } finally {
      this.cleaningOrphans = false;
    }
  }

  /**
   * Confere o Docker de verdade e corrige o status de projetos que ficou
   * desatualizado (ver `ApplicationsService.reconcileServerApplications`) —
   * um servidor por vez, pra um erro num não travar a checagem dos outros.
   */
  private reconcilingStatuses = false;

  @Cron('*/2 * * * *')
  async reconcileApplicationStatuses() {
    // Sem sobreposição: com um servidor lento, a rodada anterior ainda pode
    // estar aberta quando o cron dispara de novo.
    if (!monitoringFlags().appStatus || this.reconcilingStatuses) return;
    this.reconcilingStatuses = true;
    try {
      const servers = await this.prisma.server.findMany({ where: { dockerInstalled: true }, select: { id: true } });
      await forEachLimited(servers, SERVER_CONCURRENCY, async ({ id }) => {
        try {
          await this.applications.reconcileServerApplications(id);
        } catch (err) {
          this.logger.warn(`Não foi possível reconciliar status de projetos do servidor ${id}: ${err instanceof Error ? err.message : err}`);
        }
      });
    } finally {
      this.reconcilingStatuses = false;
    }
  }
}

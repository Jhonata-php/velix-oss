import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { resolveThresholdsForServer, ThresholdPreferenceRow } from './threshold-resolver.util';
import { computeCpuPercent, computeMemoryPercent, RawSample } from './metrics-sample.util';
import { NormalizedDockerEvent } from './docker-event.util';
import { VELIX_OWN_CONTAINERS } from '../servers/servers.service';
import { formatDuration, formatTime } from '../common/time.util';
import { isQuiet } from './quiet-containers';
import { SelfUpdateService } from '../updates/self-update.service';

type MetricKey = 'cpu' | 'memory' | 'temperature';

/**
 * Recebe as amostras/eventos que o ServerWatcher produz, resolve o limite de
 * cada usuário interessado naquele servidor e decide se dispara push — abre
 * quando cruza o limite, lembra a cada 15min enquanto continuar ativo,
 * resolve quando volta ao normal (mesma ideia do AlertState de
 * alerts.service.ts, mas por usuário em vez de global).
 * Eventos de container são discretos (o próprio `docker events` só emite
 * cada um uma vez) — não passam pelo padrão abre/resolve, disparam direto.
 */
@Injectable()
export class ThresholdAlertService {
  private readonly logger = new Logger(ThresholdAlertService.name);
  private readonly lastRawSample = new Map<string, RawSample>();
  /** Desde quando a condição está acima (ainda sem alerta aberto) / abaixo
   * (com alerta aberto) — só abre ou fecha depois de SUSTAIN_MS seguidos. */
  private readonly aboveSince = new Map<string, number>();
  private readonly belowSince = new Map<string, number>();
  private readonly serverNames = new Map<string, { name: string; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  // Sem dependências (só lê o arquivo de status no diretório de instalação).
  private readonly selfUpdate = new SelfUpdateService();

  private static readonly BOOT_QUIET_MS = 5 * 60_000;

  /** Folga depois de um deploy/atualização: o container ainda sobe e a CPU desce. */
  private static readonly BUSY_GRACE_MS = 3 * 60_000;

  /**
   * Deploy (manual, webhook ou rollback) rodando ou recém-terminado — build
   * puxa a CPU a 100% e a troca de versão para o container antigo de
   * propósito. Com `containerName`, só conta o deploy do app dono dele.
   */
  private async deploying(serverId: string, containerName?: string): Promise<boolean> {
    const recent = new Date(Date.now() - ThresholdAlertService.BUSY_GRACE_MS);
    const owns = containerName
      ? { OR: [{ containerNames: { has: containerName } }, { services: { some: { containerName } } }] }
      : {};
    const n = await this.prisma.projectDeploymentRun
      .count({ where: { application: { serverId, ...owns }, OR: [{ status: 'RUNNING' }, { finishedAt: { gt: recent } }] } })
      .catch(() => 0);
    return n > 0;
  }

  /** Atualização do próprio Velix no servidor do painel: rebuild das imagens. */
  private async updatingVelix(serverId: string): Promise<boolean> {
    const st = this.selfUpdate.getStatus();
    const busy =
      // A API acabou de subir = provavelmente o fim de uma atualização.
      process.uptime() * 1000 < ThresholdAlertService.BUSY_GRACE_MS ||
      st.state === 'requested' ||
      st.state === 'running' ||
      (st.updatedAt !== null && Date.now() - new Date(st.updatedAt).getTime() < ThresholdAlertService.BUSY_GRACE_MS);
    if (!busy) return false;
    const server = await this.prisma.server.findUnique({ where: { id: serverId }, select: { isLocal: true } }).catch(() => null);
    return !!server?.isLocal;
  }

  async handleSample(serverId: string, sample: RawSample) {
    const prev = this.lastRawSample.get(serverId) ?? null;
    this.lastRawSample.set(serverId, sample);

    const cpuPercent = computeCpuPercent(prev, sample);
    const memoryPercent = computeMemoryPercent(sample);
    const temperatureCelsius = sample.temperatureCelsius;

    const resolved = resolveThresholdsForServer(await this.loadPreferences(serverId), serverId);

    // CPU alta durante build/atualização é esperada: não abre alerta (um já
    // aberto continua e normaliza sozinho) e a contagem de 1 min recomeça depois.
    const cpuBusy = cpuPercent !== null && (await this.deploying(serverId) || (await this.updatingVelix(serverId)));

    for (const pref of resolved) {
      if (cpuBusy) {
        this.aboveSince.delete(`cpu-high:${serverId}:${pref.userId}`);
      } else if (cpuPercent !== null && pref.cpuPercent !== null) {
        await this.evaluate('cpu', serverId, pref.userId, cpuPercent >= pref.cpuPercent, {
          label: 'CPU',
          title: 'CPU alta',
          body: `Uso de CPU em ${Math.round(cpuPercent)}% (seu limite é ${pref.cpuPercent}%).`,
        });
      }
      if (memoryPercent !== null && pref.memoryPercent !== null) {
        await this.evaluate('memory', serverId, pref.userId, memoryPercent >= pref.memoryPercent, {
          label: 'Memória',
          title: 'Memória alta',
          body: `Uso de memória em ${Math.round(memoryPercent)}% (seu limite é ${pref.memoryPercent}%).`,
        });
      }
      if (temperatureCelsius !== null && pref.temperatureCelsius !== null) {
        await this.evaluate('temperature', serverId, pref.userId, temperatureCelsius >= pref.temperatureCelsius, {
          label: 'Temperatura',
          title: 'Temperatura alta',
          body: `Temperatura em ${Math.round(temperatureCelsius)}°C (seu limite é ${pref.temperatureCelsius}°C).`,
        });
      }
    }
  }

  async handleDockerEvent(serverId: string, event: NormalizedDockerEvent) {
    // O host onde o próprio Velix roda também é um Server monitorado
    // (servidor local) — sem este guard, todo self-update (que reinicia
    // velix-api/velix-web) notificaria os usuários como se fosse um
    // problema na infraestrutura deles.
    if (VELIX_OWN_CONTAINERS.has(event.containerName)) return;
    // Cópia isolada da máquina do tempo / verificação da cópia: temporária,
    // sobe e some de propósito (ver time-machine.util).
    if (event.containerName.startsWith('velix-tm-')) return;
    // Painel acabou de subir (servidor ligando, volta de um failover): o que
    // para agora é arrumação — a cerca do cluster parando o que o outro nó
    // assumiu — e o banco ainda nem registrou que o projeto mudou de dono.
    if (process.uptime() * 1000 < ThresholdAlertService.BOOT_QUIET_MS) return;
    // Preparo da cópia ou mudança de servidor em andamento: esperado.
    if (isQuiet(event.containerName)) return;
    // Container de um projeto que é de OUTRO servidor: é a cópia preparada
    // aqui (cluster), que sobe e para de propósito — não é problema.
    const owner = await this.prisma.application
      .findFirst({
        where: { OR: [{ containerNames: { has: event.containerName } }, { services: { some: { containerName: event.containerName } } }] },
        select: { serverId: true },
      })
      .catch(() => null);
    if (owner && owner.serverId !== serverId) return;
    // Deploy do app dono do container: a versão antiga para/é trocada de propósito.
    if (await this.deploying(serverId, event.containerName)) return;
    // Mesmo container travando em loop: um aviso a cada 15 min, com a
    // contagem do que ficou de fora — antes era um por tentativa.
    const key = `${serverId}:${event.containerName}`;
    const now = Date.now();
    const last = this.containerAlertAt.get(key);
    if (last && now - last.at < ThresholdAlertService.CONTAINER_REPEAT_MS) {
      last.skipped++;
      return;
    }
    const skipped = last?.skipped ?? 0;
    this.containerAlertAt.set(key, { at: now, skipped: 0 });

    const resolved = resolveThresholdsForServer(await this.loadPreferences(serverId), serverId);

    for (const pref of resolved) {
      if (!pref.dockerEnabled) continue;

      if (pref.dockerScope === 'managed_apps') {
        const managed = await this.prisma.application.findFirst({
          where: { serverId, containerNames: { has: event.containerName } },
          select: { id: true },
        });
        if (!managed) continue;
      }

      const verb = event.kind === 'restarted' ? 'reiniciou' : event.kind === 'crashed' ? 'travou' : 'parou';
      await this.push
        .sendToUser(pref.userId, {
          title: `Container ${verb} em ${await this.serverName(serverId)}`,
          body:
            `${event.containerName} ${verb} às ${formatTime(new Date())}${event.exitCode !== null ? ` (código de saída ${event.exitCode})` : ''}.` +
            (skipped > 0 ? ` Já tinha acontecido mais ${skipped} vez(es) nos últimos 15 min.` : ''),
          data: { serverId, containerId: event.containerId, url: `/servers/${serverId}`, type: 'container' },
        })
        .catch((err) => this.logger.warn(`push de evento docker falhou: ${err instanceof Error ? err.message : err}`));
    }
  }

  private async loadPreferences(serverId: string): Promise<ThresholdPreferenceRow[]> {
    // ponytail: consulta o banco a cada amostra (a cada 5s por servidor) em
    // vez de cachear em memória — número de servidores/usuários de uma
    // instalação Velix é pequeno o bastante pra isso não pesar. Cachear com
    // invalidação quando a preferência muda vira necessário só se a escala
    // da instalação crescer muito.
    return this.prisma.alertThresholdPreference.findMany({ where: { OR: [{ serverId }, { serverId: null }] } });
  }

  /** Enquanto a condição continuar ativa sem se resolver, reenvia um lembrete
   * a cada 15min — sem isso, quem recebeu o alerta às 3h não tem como saber
   * se ainda está de pé sem abrir o app. `AlertState.lastSeenAt` (já existe,
   * `@updatedAt`) guarda quando foi o último envio: só é tocado quando este
   * método realmente manda um push (abertura ou lembrete), nunca nos ticks
   * em que nada acontece — é isso que faz o intervalo de 15min valer. */
  private static readonly REMINDER_INTERVAL_MS = 30 * 60 * 1000;
  /** Eventos de container (parou/travou): no máximo um aviso por container e
   * servidor a cada 15 min. */
  private static readonly CONTAINER_REPEAT_MS = 15 * 60 * 1000;
  private readonly containerAlertAt = new Map<string, { at: number; skipped: number }>();
  /** Depois disso só avisa quando normalizar — não enche o celular. */
  private static readonly MAX_REMINDERS = 3;
  /** Último envio por alerta, em memória — segunda trava contra repetição. */
  private readonly lastSentAt = new Map<string, number>();
  private readonly remindersSent = new Map<string, number>();

  /** Um pico de poucos segundos não é problema — só abre (ou fecha) depois de
   * 1 minuto seguido acima (ou abaixo) do limite. Antes um pico gerava "CPU
   * alta" e "normalizado" no mesmo minuto. */
  private static readonly SUSTAIN_MS = 60 * 1000;

  private async serverName(serverId: string): Promise<string> {
    const cached = this.serverNames.get(serverId);
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.name;
    const server = await this.prisma.server.findUnique({ where: { id: serverId }, select: { name: true } }).catch(() => null);
    const name = server?.name ?? 'servidor';
    this.serverNames.set(serverId, { name, at: Date.now() });
    return name;
  }

  private async evaluate(
    metric: MetricKey,
    serverId: string,
    userId: string,
    isActive: boolean,
    content: { label: string; title: string; body: string },
  ) {
    // AlertState é compartilhado com alerts.service.ts (o evaluator global,
    // cron-driven). O check() de lá faz `findMany()` sem filtro — se essas
    // fingerprints "cpu-high:"/"memory-high:"/"temperature-high:" não
    // estiverem explicitamente excluídas de lá, ele as trata como
    // "resolvidas" a cada 5 minutos e apaga o estado por baixo deste
    // serviço. Ver o filtro em AlertsService.check() (apps/api/src/alerts/alerts.service.ts).
    const fingerprint = `${metric}-high:${serverId}:${userId}`;
    const now = Date.now();
    if (isActive) {
      this.belowSince.delete(fingerprint);
      if (!this.aboveSince.has(fingerprint)) this.aboveSince.set(fingerprint, now);
    } else {
      this.aboveSince.delete(fingerprint);
      if (!this.belowSince.has(fingerprint)) this.belowSince.set(fingerprint, now);
    }
    const state = await this.prisma.alertState.findUnique({ where: { fingerprint } });
    const data = { serverId, metric, url: `/servers/${serverId}`, type: 'threshold' };

    if (isActive && !state) {
      if (now - (this.aboveSince.get(fingerprint) ?? now) < ThresholdAlertService.SUSTAIN_MS) return;
      const name = await this.serverName(serverId);
      await this.prisma.alertState.create({ data: { fingerprint } });
      this.lastSentAt.set(fingerprint, now);
      this.remindersSent.set(fingerprint, 0);
      await this.push
        .sendToUser(userId, { title: `${content.title} em ${name}`, body: content.body, data })
        .catch((err) => this.logger.warn(`push de ${metric} falhou: ${err instanceof Error ? err.message : err}`));
      return;
    }

    if (isActive && state) {
      const lastSent = Math.max(state.lastSeenAt.getTime(), this.lastSentAt.get(fingerprint) ?? 0);
      if (now - lastSent < ThresholdAlertService.REMINDER_INTERVAL_MS) return;
      const sent = this.remindersSent.get(fingerprint) ?? 0;
      if (sent >= ThresholdAlertService.MAX_REMINDERS) return;
      this.remindersSent.set(fingerprint, sent + 1);
      this.lastSentAt.set(fingerprint, now);
      const name = await this.serverName(serverId);
      // lastSeenAt EXPLÍCITO: `update({ data: {} })` não grava nada no Prisma
      // (o @updatedAt só muda quando algum campo muda), então a hora do último
      // envio nunca andava e o lembrete saía a CADA amostra — dezenas por minuto.
      await this.prisma.alertState.update({ where: { fingerprint }, data: { lastSeenAt: new Date() } });
      await this.push
        .sendToUser(userId, {
          title: `${content.title} em ${name} — continua`,
          body: `${content.body} Há ${formatDuration(now - state.openedAt.getTime())} acima do limite.`,
          data,
        })
        .catch((err) => this.logger.warn(`lembrete de ${metric} falhou: ${err instanceof Error ? err.message : err}`));
      return;
    }

    if (!isActive && state) {
      if (now - (this.belowSince.get(fingerprint) ?? now) < ThresholdAlertService.SUSTAIN_MS) return;
      const name = await this.serverName(serverId);
      await this.prisma.alertState.delete({ where: { fingerprint } });
      this.belowSince.delete(fingerprint);
      this.lastSentAt.delete(fingerprint);
      this.remindersSent.delete(fingerprint);
      await this.push
        .sendToUser(userId, {
          title: `${content.label} de ${name} normalizada`,
          body: `Voltou ao normal às ${formatTime(new Date())}, depois de ${formatDuration(now - state.openedAt.getTime())} acima do limite.`,
          data,
        })
        .catch((err) => this.logger.warn(`push de resolução de ${metric} falhou: ${err instanceof Error ? err.message : err}`));
    }
  }

}

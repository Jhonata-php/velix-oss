import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ModuleRef } from '@nestjs/core';
import type { HostAppsService } from '../host-apps/host-apps.service';
import { gatewayFor } from '../host-apps/host-apps.util';
import type { Server } from '@prisma/client';
import { createHash } from 'crypto';
import * as yaml from 'js-yaml';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { buildConnectOptions } from '../ssh/connect-options.util';
import { shellSingleQuote } from '../database/mysql.util';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { CatalogService } from '../catalog/catalog.service';
import { renderServiceEnvFiles } from '../catalog/catalog.util';
import { decryptCredential } from '../ssh/crypto.util';
import {
  buildPrepSteps,
  restrictedAuthorizedKeysLine,
  RECEIVE_WRAPPER_PATH,
  PrepStep,
  buildGrowImageCommand,
  capacityProbeCommand,
  parseCapacityProbe,
  planCapacity,
  planAutoGrow,
  formatGb,
  HOST_RESERVE_BYTES,
  type CapacityProbe,
} from './btrfs-prep.util';
import { buildPanelPgMigrateSteps } from './panel-postgres.util';
import { deriveMirrorHealth } from './mirror-health.util';
import { samplesFromStatus } from './replication-health.util';
import { directDependencies, moveGroup } from './app-deps.util';
import { quietContainers, releaseQuiet } from '../monitoring/quiet-containers';
import { PushService } from '../push/push.service';
import { planRouteReconcile, parseRouteListing } from './routes-reconcile.util';
import { NOCOW_SCRIPT, NOCOW_SCRIPT_PATH, nocowStatusCommand, slowDirs } from './nocow.util';
import { REPL_MOUNT, REPL_KEY, CYCLE_SCRIPT_PATH, REPL_UNIT, NODE_DIR } from './repl-paths';
import { READ_HOST_KEYS_COMMAND, parseHostKeys, pinHostKeysCommand } from './peer-host-key.util';
import {
  renderCycleScript,
  renderReceiveWrapper,
  renderSystemdUnits,
  standbySshCommand,
  IMAGE_LOAD_COMMAND,
} from './replication-daemon.template';
import {
  subvolumeDirsFor,
  REPL_LIVE_ROOT,
  buildMigrateVolumeCommand,
  buildPrecopyVolumeCommand,
  volumeSizeCommand,
  topLevelVolumes,
  serviceVolumeNames,
  rewriteComposeForReplication,
  boundSubvolumeNames,
} from '../applications/replication-volumes.util';
import {
  PROXY_NETWORK,
  TRAEFIK_DYNAMIC_DIR,
  systemPagesFiles,
  pagesUpCommand,
  renderDynamicRouteToContainer,
  renderDynamicRouteToHostHttps,
  renderForwardRoute,
  forwardRouteFile,
  routerName,
} from '../traefik/traefik.util';
import {
  appDir,
  mergeComposeFragments,
  applyAdvancedConfigsToCompose,
  routeContainerName,
  type AdvancedServiceConfig,
} from '../applications/applications.util';
import { LicenseStateService } from '../license/license-state.service';

const STANDBY_HASH_FILE = '.velix-standby-hash';
const STAGE_VERSION = 2;
/** Intervalos aceitos pro ciclo — abaixo de 30 s o próprio envio incremental
 * começa a se sobrepor; acima de 1 dia já não é "standby". */
export const MIN_SNAPSHOT_INTERVAL_SEC = 30;
export const MAX_SNAPSHOT_INTERVAL_SEC = 86_400;

type LogFn = (s: string) => void;

export interface MirrorAppSummary {
  applicationId: string;
  name: string;
  slug: string;
  services: { name: string; replicated: boolean }[];
}

export interface MirrorStatusView {
  targetServerId: string;
  targetServerName: string;
  status: string;
  lastSyncAt: Date | null;
  lastSyncError: string | null;
  snapshotIntervalSec: number;
  imageSizeGb: number;
  /** `note: 'sem-dados'` = projeto replicado sem volume (nada a copiar, não é falha). */
  subs: { sub: string; ts: string; lastOk?: string; error: string; note?: string }[];
  usage: { usedBytes: number; totalBytes: number } | null;
  lastStageAt: Date | null;
  lastStageError: string | null;
  promotedAt: Date | null;
  apps: MirrorAppSummary[];
  includesPanelDatabase: boolean;
  /** false = o painel não conseguiu ler o status.json no primário agora. */
  sourceReachable: boolean;
  /** Bancos protegidos num modo antigo (com compressão, ou sem CoW) — ver optimizeDatabases. */
  slowDatabases: string[];
}

/** Imagem de banco que grava o tempo todo — volume dele vai sem CoW (ver prepareAppSubvolume). */
export function isDatabaseImage(image: string): boolean {
  return /(^|\/)(mysql|mariadb|postgres(?:ql)?|postgis|timescaledb|mongo|redis|valkey|clickhouse|influxdb|couchdb|cassandra|elasticsearch|opensearch)\b/i.test(image);
}

@Injectable()
export class ReplicationService {
  private readonly logger = new Logger(ReplicationService.name);
  /** Uma operação pesada (sync/preparo/promoção) por espelho de cada vez —
   * o cron de preparo não pode atropelar uma promoção em andamento. */
  private readonly busy = new Set<string>();
  /** Avisado quando o mapa do cluster muda (projeto mudou de servidor, preparo
   * novo) — o NodeAgentService regrava os manifestos dos vigias. */
  onClusterChange?: () => void;

  constructor(
    private readonly ssh: SshService,
    private readonly prisma: PrismaService,
    private readonly cloudflare?: CloudflareService,
    private readonly catalog?: CatalogService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly license?: LicenseStateService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /** Apps instalados no host (UniFi OS Server) — não usam a replicação btrfs:
   * a troca de nó é do HostAppsService (standby morno + DNS). */
  private hostApps(): HostAppsService | null {
    try {
      return (this.moduleRef?.get('HOST_APPS', { strict: false }) as HostAppsService | undefined) ?? null;
    } catch {
      return null;
    }
  }

  /** Nomes dos containers de um projeto (pro silêncio dos alertas). */
  private async containerNamesOf(applicationId: string): Promise<string[]> {
    const svcs = await this.prisma.projectService
      .findMany({ where: { applicationId }, select: { containerName: true } })
      .catch(() => [] as { containerName: string }[]);
    return (svcs ?? []).map((x) => x.containerName).filter(Boolean);
  }

  /**
   * Quem depende de quem entre os projetos de um servidor (ver
   * app-deps.util): o nome do container de um aparece no compose, nas
   * variáveis ou nos segredos do outro.
   */
  async dependencyMap(serverId: string): Promise<{ deps: Map<string, Set<string>>; names: Map<string, string> }> {
    const apps = await this.prisma.application.findMany({
      where: { serverId },
      select: {
        id: true,
        name: true,
        composeRendered: true,
        services: { select: { containerName: true } },
        deployments: { select: { composeRendered: true, variablesJson: true, secretsEnc: true } },
      },
    });
    const list = apps.map((a) => {
      const texts = [a.composeRendered ?? ''];
      for (const d of a.deployments ?? []) {
        texts.push(d.composeRendered ?? '', d.variablesJson ?? '');
        if (d.secretsEnc) {
          try {
            texts.push(decryptCredential(d.secretsEnc));
          } catch {
            // segredo ilegível: fica de fora da busca
          }
        }
      }
      return { id: a.id, texts, containers: (a.services ?? []).map((x) => x.containerName) };
    });
    return { deps: directDependencies(list), names: new Map(apps.map((a) => [a.id, a.name])) };
  }

  /**
   * Garante que cada `secrets/<serviço>.env` que o compose referencia existe
   * no servidor antes de um `up -d` — recria SÓ os que faltam, a partir dos
   * segredos guardados (cifrados) na implantação. Sem isto, um arquivo
   * perdido (pasta apagada à mão, restauração parcial) fazia a ativação da
   * replicação parar com "env file ... not found" e deixava o serviço fora do
   * ar. Arquivo existente nunca é sobrescrito: pode ter variável editada.
   */
  private async ensureSecretFiles(applicationId: string, slug: string, opts: SshConnectOptions, onLog: LogFn) {
    if (!this.catalog) return;
    const dir = appDir(slug);
    const deployments = await this.prisma.projectDeployment.findMany({
      where: { applicationId, manifestSlug: { not: null } },
      select: { manifestSlug: true, secretsEnc: true, variablesJson: true, selectedServices: true },
    });
    for (const dep of deployments) {
      const manifest = dep.manifestSlug ? this.catalog.getManifestSafe(dep.manifestSlug) : null;
      if (!manifest) continue;
      const secretsMap: Record<string, string> = dep.secretsEnc ? JSON.parse(decryptCredential(dep.secretsEnc)) : {};
      const variablesMap: Record<string, string> = dep.variablesJson ? JSON.parse(dep.variablesJson) : {};
      const files = renderServiceEnvFiles(manifest, slug, secretsMap, variablesMap, dep.selectedServices);
      for (const [svcName, content] of Object.entries(files)) {
        const path = `${dir}/secrets/${svcName}.env`;
        const exists = await this.ssh.runCommand(opts, `sudo test -f ${path}`, 15_000);
        if (exists.ok) continue;
        onLog(`Arquivo de segredos de "${svcName}" não estava no servidor — recriando a partir do painel...\n`);
        await this.ssh.runCommand(opts, `sudo mkdir -p ${dir}/secrets && sudo chmod 700 ${dir}/secrets`, 15_000);
        const w = await this.ssh.writeRemoteFile(opts, path, content, '600');
        if (!w.ok) throw new BadRequestException(`Falha ao recriar ${path}: ${w.message}`);
      }
    }
  }

  /**
   * Prepara o btrfs (imagem loopback + subvolumes) nos servidores de origem e
   * destino, grava o wrapper de recebimento no destino, gera um par de chaves
   * ed25519 na origem e instala a linha `authorized_keys` restrita no destino
   * (`command=` fixo pro wrapper — a origem não escolhe comando nenhum, só
   * manda o nome do subvolume, que o wrapper valida).
   * Termina rodando o PRIMEIRO ciclo de verdade, pra quem ativou ver no log se
   * o primário consegue falar com o standby — antes a tela dizia
   * "Sincronizando" pra sempre mesmo com a porta SSH errada.
   */
  async enableMirror(
    sourceServerId: string,
    targetServerId: string,
    opts?: { imageSizeGb?: number },
    onLog?: LogFn,
  ): Promise<{ ok: true }> {
    if (sourceServerId === targetServerId) {
      throw new BadRequestException('O servidor de destino do espelhamento precisa ser diferente da origem');
    }

    const [source, target] = await Promise.all([
      this.prisma.server.findUnique({ where: { id: sourceServerId } }),
      this.prisma.server.findUnique({ where: { id: targetServerId } }),
    ]);
    if (!source || !target) {
      throw new NotFoundException('Servidor de origem ou destino não encontrado');
    }
    // Licença: ligar cluster novo é Business; reconfigurar/refazer um que já
    // existe nunca é bloqueado (regra de ouro: nada que já roda para).
    if (!(await this.prisma.serverMirror.findUnique({ where: { sourceServerId } }))) this.license?.assertFeature('cluster');
    // Sem Traefik no destino, o failover sobe as apps sem quem roteie
    // domínio nenhum — entregaria containers de pé e site fora do ar.
    if (target.platformState !== 'READY') {
      // O estado pode estar desatualizado (ex.: servidor do próprio painel, cujo
      // Traefik veio do instalador): confere de verdade antes de recusar.
      const probe = await this.ssh
        .runCommand(this.toConnectOptions(target), `sudo docker ps --filter name=velix-traefik --format '{{.Status}}'`, 20_000)
        .catch(() => null);
      if (probe?.ok && /^Up/i.test(probe.stdout.trim())) {
        await this.prisma.server.update({ where: { id: target.id }, data: { platformState: 'READY', traefikInstalled: true } });
      } else {
        throw new BadRequestException(
          `O servidor de destino "${target.name}" precisa ter o Traefik do Velix rodando antes de virar standby — prepare a plataforma nele (Servidores → ${target.name} → Proxy e domínios).`,
        );
      }
    }
    const existing = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
    if (existing?.promotedAt) {
      throw new BadRequestException(
        'Este espelho já foi promovido (o standby assumiu as aplicações). Desative-o antes de configurar uma nova replicação.',
      );
    }
    // A→B e B→A ao mesmo tempo (cluster de dois nós) é permitido: cada nó só
    // envia os subvolumes dos projetos DELE (slugs são únicos no Velix) e o
    // wrapper de recebimento recusa sobrescrever subvolume marcado `.own-`
    // pelo nó que o serve.

    const imageSizeGb = opts?.imageSizeGb ?? existing?.imageSizeGb ?? 20;

    await this.prisma.serverMirror.upsert({
      where: { sourceServerId },
      create: { sourceServerId, targetServerId, status: 'PREPARING', imageSizeGb },
      update: { targetServerId, status: 'PREPARING', imageSizeGb, lastSyncError: null },
    });

    const sourceOpts = this.toConnectOptions(source);
    const targetOpts = this.toConnectOptions(target);

    // Usuário SSH sem root precisa de sudo sem senha: todo o resto roda via
    // sudo, e um prompt de senha travava o comando até o timeout.
    for (const [connOpts, srv] of [
      [sourceOpts, source],
      [targetOpts, target],
    ] as const) {
      await this.runOrFail(
        connOpts,
        {
          label: `verificar sudo em "${srv.name}"`,
          command: `sudo -n true 2>/dev/null || { echo 'o usuário ${srv.sshUser} precisa de sudo sem senha (NOPASSWD) em ${srv.name}'; exit 1; }`,
        },
        sourceServerId,
        onLog,
      );
    }

    // btrfs em ambos os lados
    for (const [connOpts, srv] of [
      [sourceOpts, source],
      [targetOpts, target],
    ] as const) {
      onLog?.(`\n== Preparando o armazenamento btrfs em "${srv.name}" ==\n`);
      for (const step of buildPrepSteps({ imageSizeGb })) {
        await this.runOrFail(connOpts, step, sourceServerId, onLog);
      }
    }

    onLog?.(`\n== Trocando chaves entre "${source.name}" e "${target.name}" ==\n`);
    // origem: par de chaves dedicado (só gera se ainda não existe)
    await this.runOrFail(
      sourceOpts,
      { label: 'preparar diretório de chaves', command: `sudo mkdir -p "$(dirname ${REPL_KEY})" && sudo chmod 700 "$(dirname ${REPL_KEY})"` },
      sourceServerId,
      onLog,
    );
    await this.runOrFail(
      sourceOpts,
      // guarda com `sudo test` também: o diretório acima é root-only 700, então
      // um `test -f` sem privilégio sempre falharia e o ssh-keygen re-rodaria a
      // cada retry, batendo no prompt "Overwrite?" e derrubando o espelho.
      { label: 'gerar par de chaves SSH', command: `sudo test -f ${REPL_KEY} || sudo ssh-keygen -q -t ed25519 -N '' -C velix-repl -f ${REPL_KEY}` },
      sourceServerId,
      onLog,
    );
    const pub = (
      await this.runOrFail(
        sourceOpts,
        { label: 'ler chave pública', command: `sudo cat ${REPL_KEY}.pub` },
        sourceServerId,
        undefined,
      )
    ).stdout.trim();

    // destino: wrapper de recebimento ANTES da chave — a linha restrita aponta
    // pra ele com `command=` fixo, então instalar a chave primeiro deixaria uma
    // janela em que todo ciclo bate num script inexistente.
    for (const step of this.wrapperSteps()) {
      await this.runOrFail(targetOpts, step, sourceServerId, onLog);
    }

    // destino: instala a linha restrita (ver replKeyInstallCommand)
    await this.runOrFail(
      targetOpts,
      { label: 'instalar chave restrita no destino', command: replKeyInstallCommand(pub) },
      sourceServerId,
      onLog,
    );

    // Espelho partindo do servidor onde o próprio Velix roda: o datadir do
    // Postgres do painel entra na replicação por padrão. Só roda se ainda não
    // migrado — reexecutar `enableMirror` num local já migrado não repete nada.
    // ponytail: snapshot btrfs é crash-consistente; se o replay de WAL sob carga
    // se mostrar frágil, promover SÓ este volume pra streaming replication.
    let pgError: string | null = null;
    if (source.isLocal === true) {
      const already = await this.ssh.runCommand(
        sourceOpts,
        `sudo btrfs subvolume show ${REPL_MOUNT}/@live/velix-postgres >/dev/null 2>&1 && echo yes || echo no`,
        120_000,
      );
      if (already.stdout.trim() !== 'yes') {
        onLog?.('\n== Movendo o banco do painel para o armazenamento replicado (o painel fica alguns segundos sem banco) ==\n');
        const steps = buildPanelPgMigrateSteps();
        // Último passo do roteiro é justamente o `up -d postgres` — reusado no
        // finally pra garantir que o banco volta aconteça o que acontecer.
        const restorePg = steps[steps.length - 1].command;
        try {
          for (const step of steps) {
            // NÃO usa runOrFail aqui: ele grava status='ERROR' no banco que
            // este mesmo laço acabou de derrubar. O erro fica guardado e só
            // vira linha no banco depois que o Postgres voltar, logo abaixo.
            onLog?.(`▸ ${step.label}\n`);
            const r = await this.ssh.runCommand(sourceOpts, step.command, 300_000, onLog && ((c: string) => onLog(c)));
            if (!r.ok) {
              pgError = `${step.label}: ${r.stderr || r.message || `código ${r.code}`}`;
              break;
            }
          }
        } finally {
          onLog?.('Garantindo que o Postgres do painel voltou...\n');
          await this.ssh.runCommand(sourceOpts, restorePg, 300_000).catch(() => undefined);
          await this.waitForPanelDb();
        }
      }
    }

    if (pgError) {
      // Banco de volta de pé: agora dá pra registrar a falha.
      await this.prisma.serverMirror.update({
        where: { sourceServerId },
        data: {
          status: 'ERROR',
          lastSyncError: `O banco do painel foi restaurado, mas a preparação da replicação falhou (${pgError}).`,
        },
      });
      throw new BadRequestException(
        `Falha ao migrar o Postgres do painel (${pgError}). O banco do painel foi restaurado — o espelhamento ficou incompleto.`,
      );
    }

    // Sem isto o timer nunca é ligado: o espelho ficava eternamente em SYNCING
    // e nada era replicado até alguém marcar a replicação de alguma aplicação.
    onLog?.('\n== Instalando o agendador de replicação ==\n');
    await this.installDaemon(sourceServerId, onLog, { markErrorOnFail: true });

    await this.prisma.serverMirror.update({ where: { sourceServerId }, data: { status: 'SYNCING' } });

    onLog?.('\n== Primeira sincronização (testa a conexão primário → standby) ==\n');
    const first = await this.runCycleNow(sourceOpts, onLog);
    if (first.errors.length > 0) {
      onLog?.(
        `\nA replicação foi configurada, mas a primeira sincronização falhou:\n${first.errors.map((e) => `  • ${e}`).join('\n')}\n` +
          'Confira se o standby aceita SSH do primário (firewall/porta) e use "Sincronizar agora" depois de corrigir.\n',
      );
    } else {
      onLog?.('Primeira sincronização concluída.\n');
    }

    // Apps que já estavam replicadas (reativação): standby pronto de novo.
    await this.stageAll(sourceServerId, onLog, true).catch((e) =>
      onLog?.(`Aviso: preparo do standby incompleto (${e instanceof Error ? e.message : String(e)})\n`),
    );
    return { ok: true };
  }

  /**
   * Grava o script de ciclo btrfs + units systemd no primário e liga o timer.
   * Reexecutável: sobrescreve o script com a lista atual de subvolumes (rodado
   * de novo a cada toggle de serviço replicado). Qualquer falha SSH derruba o
   * espelho pra `ERROR`.
   */
  async installDaemon(
    sourceServerId: string,
    onLog?: LogFn,
    opts?: { markErrorOnFail?: boolean },
  ): Promise<{ ok: true }> {
    const [source, mirror] = await Promise.all([
      this.prisma.server.findUnique({ where: { id: sourceServerId } }),
      this.prisma.serverMirror.findUnique({ where: { sourceServerId } }),
    ]);
    if (!source) {
      throw new NotFoundException('Servidor de origem não encontrado');
    }
    if (!mirror) {
      throw new BadRequestException('Não há espelhamento configurado para este servidor; habilite o espelho antes de instalar o daemon');
    }
    if (mirror.promotedAt) {
      onLog?.('Espelho já promovido — o agendador de replicação continua desligado.\n');
      return { ok: true };
    }

    const target = await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } });
    if (!target) {
      throw new NotFoundException('Servidor de destino do espelhamento não encontrado');
    }

    const subvolumes = await this.replicatedSubvolumes(source);
    // a marca do banco do painel é do vigia (queda/devolução); daqui só no servidor do painel
    const ownMarks = subvolumes.filter((s) => s !== 'velix-postgres' || source.isLocal);
    const script = renderCycleScript({
      // ponytail: reusa o sshUser do target; usuário dedicado só quando houver auditoria por origem
      standbyHost: `${target.sshUser}@${this.hostOf(target)}`,
      standbyPort: target.sshPort ?? 22,
      sshKeyPath: REPL_KEY,
      subvolumes,
      keep: { minutes: mirror.keepMinutes, hours: mirror.keepHours, days: mirror.keepDays },
    });
    const units = renderSystemdUnits(mirror.snapshotIntervalSec);

    const steps: PrepStep[] = [
      // Os subvolumes que este servidor envia são DELE (ver `.own-` no wrapper
      // de recebimento) — cobre instalações anteriores à marcação.
      ...(ownMarks.length
        ? [{ label: 'marcar subvolumes deste servidor', command: `sudo touch ${ownMarks.map((s) => `${REPL_MOUNT}/.own-${s}`).join(' ')}` }]
        : []),
      { label: 'gravar script de ciclo', command: this.tee(CYCLE_SCRIPT_PATH, script) },
      { label: 'permissão do script de ciclo', command: `sudo chmod 755 ${CYCLE_SCRIPT_PATH}` },
      { label: 'gravar unit .service', command: this.tee(`/etc/systemd/system/${REPL_UNIT}.service`, units.service) },
      { label: 'gravar unit .timer', command: this.tee(`/etc/systemd/system/${REPL_UNIT}.timer`, units.timer) },
      { label: 'recarregar systemd', command: 'sudo systemctl daemon-reload' },
      { label: 'ligar timer de replicação', command: `sudo systemctl enable --now ${REPL_UNIT}.timer` },
      // `enable --now` num timer que já roda não relê o intervalo novo — sem o
      // restart, mudar o intervalo na tela não tinha efeito nenhum.
      { label: 'aplicar intervalo do timer', command: `sudo systemctl restart ${REPL_UNIT}.timer` },
    ];

    const sourceOpts = this.toConnectOptions(source);
    // Só a ativação derruba o espelho pra ERROR: uma falha de rede ao
    // re-renderizar o daemon (sync manual, toggle, intervalo) não pode exigir
    // refazer toda a configuração — o timer antigo continua valendo.
    const markError = opts?.markErrorOnFail ?? false;
    for (const step of steps) {
      await this.runOrFail(sourceOpts, step, sourceServerId, onLog, markError);
    }
    // Wrapper de recebimento sempre na versão atual no standby (a que recusa
    // sobrescrever subvolume do próprio standby) e a chave restrita no usuário
    // cadastrado AGORA: o painel rodando no outro nó (queda) grava esse nó como
    // local/root e, na volta, o ciclo passava a entrar como root com uma chave
    // autorizada só no ubuntu — falha de login a cada ciclo e o sshd do destino
    // punia o IP da origem, derrubando também o SSH do painel.
    const pub = (await this.ssh.runCommand(sourceOpts, `sudo cat ${REPL_KEY}.pub`, 15_000).catch(() => null))?.stdout.trim();
    // standby recadastrado no mesmo IP (reinstalado) tem host key nova
    const hostKeys = await this.ssh.runCommand(this.toConnectOptions(target), READ_HOST_KEYS_COMMAND, 15_000).catch(() => null);
    const pin = pinHostKeysCommand(this.hostOf(target), target.sshPort ?? 22, parseHostKeys(hostKeys?.stdout ?? ''));
    if (pin) await this.ssh.runCommand(sourceOpts, pin, 15_000).catch(() => undefined);
    await this.ssh
      .runCommand(
        this.toConnectOptions(target),
        `${this.tee(RECEIVE_WRAPPER_PATH, renderReceiveWrapper())}\nsudo chmod 755 ${RECEIVE_WRAPPER_PATH}${pub?.startsWith('ssh-') ? `\n${replKeyInstallCommand(pub)}` : ''}`,
        30_000,
      )
      .catch(() => undefined);
    if (subvolumes.length === 0) {
      onLog?.('Nenhum serviço replicado ainda — ligue a replicação nos serviços que devem ter cópia no standby.\n');
    }
    return { ok: true };
  }

  /**
   * Junta a linha do banco (`serverMirror`) com o `subs[]` do
   * `/var/lib/velix/repl/status.json` que o daemon grava no primário a cada
   * ciclo. A leitura do status.json é best-effort: primário inacessível ou JSON
   * inválido devolve `subs: []` sem lançar nem mexer no status.
   *
   * `status`/`lastSyncAt`/`lastSyncError` saem DERIVADOS do status.json —
   * nada persiste aqui, é um GET. `PREPARING`/`ERROR` do banco têm
   * precedência: um erro de provisionamento não pode aparecer como HEALTHY só
   * porque o último ciclo escreveu um status.json limpo.
   */
  async getStatus(sourceServerId: string): Promise<MirrorStatusView | null> {
    const mirror = await this.prisma.serverMirror.findUnique({
      where: { sourceServerId },
      include: { targetServer: { select: { id: true, name: true } } },
    });
    if (!mirror) return null;

    let subs: MirrorStatusView['subs'] = [];
    let ranAt: Date | null = null;
    let usage: MirrorStatusView['usage'] = null;
    let sourceReachable = true;
    let slowDatabases: string[] = [];
    const dbVolumes = mirror.promotedAt ? [] : await this.databaseVolumes(sourceServerId);
    const source = await this.prisma.server.findUnique({ where: { id: sourceServerId } });
    if (source && !mirror.promotedAt) {
      try {
        const r = await this.ssh.runCommand(
          this.toConnectOptions(source),
          `cat ${REPL_MOUNT}/status.json; echo; echo '---velix-df---'; df -B1 --output=used,size ${REPL_MOUNT} 2>/dev/null | tail -n 1; echo '---velix-nocow---'; ${nocowStatusCommand(dbVolumes.flatMap((d) => d.dirs))}`,
          // Curto de propósito: com o primário fora do ar (a hora de promover
          // o standby!) o card não pode ficar esperando o SSH — a tela desistia
          // antes e mostrava erro em vez do último status registrado.
          7_000,
        );
        if (!r.stdout.includes('---velix-df---')) sourceReachable = false;
        const [json, rest = ''] = r.stdout.split('---velix-df---');
        const [df, nocowOut = ''] = rest.split('---velix-nocow---');
        const slow = new Set(slowDirs(nocowOut, dbVolumes.flatMap((d) => d.dirs)));
        slowDatabases = dbVolumes.filter((d) => d.dirs.some((dir) => slow.has(dir))).map((d) => d.label);
        try {
          const parsed = JSON.parse(json.trim());
          if (Array.isArray(parsed?.subs)) subs = parsed.subs;
          const t = new Date(parsed?.ranAt);
          if (!Number.isNaN(t.getTime())) ranAt = t;
        } catch {
          // status.json ainda não existe (nenhum ciclo rodou) ou inválido
        }
        const nums = (df ?? '').trim().split(/\s+/).map(Number);
        if (nums.length === 2 && nums.every((n) => Number.isFinite(n) && n >= 0) && nums[1] > 0) {
          usage = { usedBytes: nums[0], totalBytes: nums[1] };
        }
      } catch {
        // best-effort: primário caído → subs: []
        sourceReachable = false;
      }
    }

    let status = mirror.status;
    let lastSyncAt = mirror.lastSyncAt;
    let lastSyncError = mirror.lastSyncError;
    if (mirror.promotedAt) {
      status = 'PROMOTED';
    } else if (!ranAt && !sourceReachable) {
      // Sem acesso ao primário agora: vale o último registro do cron
      // (refreshMirrorHealth) — senão o card ficava em "Sincronizando" pra sempre.
      status = deriveMirrorHealth(mirror);
    } else if (ranAt && status !== 'PREPARING' && status !== 'ERROR') {
      const firstError = subs.find((s) => s.error)?.error ?? null;
      // Um ciclo é agendado a cada snapshotIntervalSec; três intervalos sem
      // status.json novo é o daemon parado/travado, não atraso normal.
      const stale = Date.now() - ranAt.getTime() > Math.max(mirror.snapshotIntervalSec * 3, 300) * 1000;
      status = firstError || stale ? 'DEGRADED' : 'HEALTHY';
      lastSyncAt = ranAt;
      lastSyncError = firstError ?? (stale ? 'Sem ciclo de replicação recente — verifique o timer velix-repl no primário.' : null);
    }

    return {
      targetServerId: mirror.targetServerId,
      targetServerName: mirror.targetServer.name,
      status,
      lastSyncAt,
      lastSyncError,
      snapshotIntervalSec: mirror.snapshotIntervalSec,
      imageSizeGb: mirror.imageSizeGb,
      subs,
      usage,
      lastStageAt: mirror.lastStageAt ?? null,
      lastStageError: mirror.lastStageError ?? null,
      promotedAt: mirror.promotedAt ?? null,
      apps: await this.appsSummary(mirror.promotedAt ? mirror.targetServerId : sourceServerId, mirror.promotedAt != null),
      includesPanelDatabase: source?.isLocal === true,
      sourceReachable,
      slowDatabases,
    };
  }

  /**
   * Deixa a pasta de rotas do Traefik do servidor igual ao cadastro: grava as
   * rotas dos domínios dos projetos que rodam nele (faltando ou diferentes) e
   * apaga as de domínio apagado ou de projeto que roda no outro servidor.
   * Domínios avulsos (sem projeto) e arquivos do Velix ficam como estão.
   */
  async reconcileRoutes(serverId: string): Promise<{ written: number; removed: number }> {
    const ctx = await this.routePlan(serverId, true);
    if (!ctx) return { written: 0, removed: 0 };
    const { server, opts, routes, plan } = ctx;
    for (const id of plan.write) {
      const r = routes.find((x) => x.id === id)!;
      await this.ssh.writeRemoteFile(opts, r.path, r.content, '644');
    }
    if (plan.remove.length) {
      await this.ssh.runCommand(opts, `sudo rm -f ${plan.remove.map((id) => `${TRAEFIK_DYNAMIC_DIR}/${id}.yml`).join(' ')}`, 15_000);
    }
    if (plan.write.length || plan.remove.length) {
      this.logger.log(`Rotas de ${server.name}: ${plan.write.length} gravada(s), ${plan.remove.length} removida(s).`);
    }
    return { written: plan.write.length, removed: plan.remove.length };
  }

  /** O que o reconcileRoutes faria agora, sem mexer em nada (auto-correção). null = sem acesso. */
  async pendingRoutes(serverId: string): Promise<{ write: string[]; remove: string[] } | null> {
    const ctx = await this.routePlan(serverId, false);
    return ctx ? { write: ctx.plan.write, remove: ctx.plan.remove } : null;
  }

  private async routePlan(serverId: string, cleanup: boolean) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server) return null;
    const opts = this.toConnectOptions(server);
    const list = await this.ssh.runCommand(
      opts,
      `cd ${TRAEFIK_DYNAMIC_DIR} 2>/dev/null && for f in *.yml; do [ -f "$f" ] && echo "$f $(sudo sha256sum < "$f")"; done; true`,
      20_000,
    );
    if (!list.ok) return null;
    // repasses de mudanças planejadas (renderForwardRoute) só servem nos
    // primeiros minutos, enquanto o DNS vira
    if (cleanup) {
      await this.ssh.runCommand(opts, `sudo find ${TRAEFIK_DYNAMIC_DIR} -maxdepth 1 -name 'velix-fwd-*.yml' -mmin +10 -delete 2>/dev/null; true`, 15_000).catch(() => undefined);
    }
    const apps = await this.prisma.application.findMany({ where: { serverId }, select: { id: true } });
    const routes = await this.appRouteFiles(apps.map((a) => a.id), () => undefined);
    const standalone = await this.prisma.domain.findMany({ where: { serverId, applicationId: null }, select: { id: true } });
    const plan = planRouteReconcile({
      existing: parseRouteListing(list.stdout),
      expected: new Map(routes.map((r) => [r.id, r.content])),
      standalone: new Set(standalone.map((d) => d.id)),
    });
    return { server, opts, routes, plan };
  }

  /**
   * Rotas de todos os servidores com Docker batendo com o cadastro. Quem
   * chama a cada poucos minutos é a auto-correção (regra "routes"), que
   * registra e avisa o que regravou — e respeita "só avisar"/desligado.
   */
  async reconcileAllRoutes(): Promise<void> {
    if (!(await this.routesSafeNow())) return;
    const servers = await this.prisma.server.findMany({ where: { dockerInstalled: true }, select: { id: true } });
    for (const s of servers) await this.reconcileRoutes(s.id).catch(() => undefined);
  }

  /**
   * Logo depois de um failover o cadastro ainda diz que os projetos são do
   * nó antigo (até o painel registrar o que o vigia assumiu) — conferir
   * agora apagaria as rotas de quem está atendendo.
   */
  async routesSafeNow(): Promise<boolean> {
    if (process.uptime() < 600) return false;
    return !(await this.prisma.clusterEvent.count({ where: { fencedAt: null, kind: { in: ['failover', 'agent-failover'] } } }));
  }

  /** Bancos de dados protegidos deste servidor e as pastas dos volumes deles. */
  async databaseVolumes(serverId: string): Promise<{ label: string; container: string; dirs: string[] }[]> {
    const services = await this.prisma.projectService.findMany({
      where: { replicationEnabled: true, application: { serverId } },
      select: { name: true, image: true, containerName: true, application: { select: { name: true, slug: true } }, deployment: { select: { composeRendered: true } } },
    });
    return services
      .filter((s) => isDatabaseImage(s.image) && s.deployment?.composeRendered)
      .map((s) => ({
        label: `${s.application.name} / ${s.name}`,
        container: s.containerName,
        dirs: subvolumeDirsFor(serviceVolumeNames(s.deployment!.composeRendered!, s.application.slug, s.name), s.application.slug),
      }))
      .filter((d) => d.dirs.length > 0);
  }

  /**
   * Ajusta os volumes de banco num modo antigo (ver nocow.util). Um banco
   * por vez, cada um parado só durante a cópia; o script roda destacado no
   * servidor e aqui só acompanha o log — queda do SSH não deixa nada pela metade.
   */
  async optimizeDatabases(serverId: string, onLog: LogFn): Promise<{ ok: boolean; optimized: string[]; failed: string[] }> {
    return this.exclusive(serverId, async () => {
      const server = await this.prisma.server.findUnique({ where: { id: serverId } });
      if (!server) throw new NotFoundException('Servidor não encontrado');
      const opts = this.toConnectOptions(server);
      const dbs = await this.databaseVolumes(serverId);
      const all = dbs.flatMap((d) => d.dirs);
      const check = await this.ssh.runCommand(opts, nocowStatusCommand(all), 30_000);
      const slow = new Set(slowDirs(check.stdout, all));
      const todo = dbs.filter((d) => d.dirs.some((dir) => slow.has(dir)));
      if (todo.length === 0) {
        onLog('Todos os bancos protegidos deste servidor já estão ajustados.\n');
        return { ok: true, optimized: [], failed: [] };
      }
      const w = await this.ssh.writeRemoteFile(opts, NOCOW_SCRIPT_PATH, NOCOW_SCRIPT, '755');
      if (!w.ok) throw new BadRequestException(`Não consegui gravar o script no servidor: ${w.message}`);

      const optimized: string[] = [];
      const failed: string[] = [];
      for (const db of todo) {
        onLog(`\n== ${db.label} ==\n`);
        // a cópia ocupa o tamanho inteiro do banco ao lado do original — sem
        // garantir o espaço antes, encheu a imagem e derrubou os bancos (17/10)
        const size = await this.ssh.runCommand(opts, `sudo du -sb ${db.dirs.filter((d) => slow.has(d)).map(shellSingleQuote).join(' ')} 2>/dev/null | awk '{s+=$1} END {print s+0}'`, 120_000);
        const bytes = Number(size.stdout.trim());
        if (!size.ok || !Number.isFinite(bytes) || bytes <= 0) {
          onLog('ERRO não consegui medir o tamanho do banco — nada foi mexido\n');
          failed.push(db.label);
          continue;
        }
        try {
          await this.ensureCapacity(opts, server.name, bytes, onLog);
        } catch (e) {
          onLog(`ERRO ${e instanceof Error ? e.message : e} — nada foi mexido\n`);
          failed.push(db.label);
          continue;
        }
        onLog('O banco fica parado enquanto os dados são copiados (cerca de 1 min por GB).\n');
        quietContainers([db.container], 2 * 3_600_000);
        let ok = true;
        for (const dir of db.dirs.filter((d) => slow.has(d))) {
          const log = `/tmp/velix-nocow-${db.container}.log`;
          await this.ssh.runCommand(opts, `sudo setsid nohup bash ${NOCOW_SCRIPT_PATH} ${shellSingleQuote(db.container)} ${shellSingleQuote(dir)} > ${log} 2>&1 < /dev/null &`, 30_000);
          let last = '';
          for (let i = 0; i < 1200 && !/^(OK|ERRO)/.test(last); i++) {
            await new Promise((r) => setTimeout(r, 3_000));
            last = (await this.ssh.runCommand(opts, `tail -n 1 ${log} 2>/dev/null`, 15_000).catch(() => ({ stdout: '' }))).stdout.trim();
          }
          onLog(`${last || 'ERRO sem resposta do servidor'}\n`);
          if (!last.startsWith('OK')) ok = false;
        }
        releaseQuiet([db.container], 60_000);
        (ok ? optimized : failed).push(db.label);
      }
      onLog(`\nAjustados: ${optimized.length}${failed.length ? ` · com problema: ${failed.join(', ')}` : ''}\n`);
      return { ok: failed.length === 0, optimized, failed };
    });
  }

  /** Muda o intervalo do ciclo e reaplica o timer no primário. */
  async updateSettings(sourceServerId: string, dto: { snapshotIntervalSec?: number }): Promise<{ ok: true }> {
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
    if (!mirror) throw new NotFoundException('Este servidor não tem replicação configurada');
    if (dto.snapshotIntervalSec !== undefined) {
      const v = Math.round(dto.snapshotIntervalSec);
      if (!Number.isFinite(v) || v < MIN_SNAPSHOT_INTERVAL_SEC || v > MAX_SNAPSHOT_INTERVAL_SEC) {
        throw new BadRequestException(
          `Intervalo inválido — use entre ${MIN_SNAPSHOT_INTERVAL_SEC} s e ${MAX_SNAPSHOT_INTERVAL_SEC / 3600} h.`,
        );
      }
      await this.prisma.serverMirror.update({ where: { sourceServerId }, data: { snapshotIntervalSec: v } });
      await this.installDaemon(sourceServerId);
    }
    return { ok: true };
  }

  /**
   * "Sincronizar agora": roda um ciclo completo na hora (espera terminar),
   * mostra o resultado de cada subvolume e reprepara o standby — compose,
   * imagens e segredos das apps replicadas.
   */
  async syncNow(sourceServerId: string, onLog: LogFn): Promise<{ ok: boolean; error?: string }> {
    return this.exclusive(sourceServerId, async () => {
      const { mirror, source } = await this.loadMirror(sourceServerId);
      if (mirror.promotedAt) throw new BadRequestException('Este espelho já foi promovido — não há mais o que sincronizar.');
      const sourceOpts = this.toConnectOptions(source);

      // Reinstala o daemon antes: corrige instalações feitas por versões
      // antigas (porta SSH ignorada, erro sem detalhe) sem pedir nada.
      onLog('== Atualizando o agendador de replicação ==\n');
      await this.installDaemon(sourceServerId, onLog);
      const target = await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } });
      if (target) {
        for (const step of this.wrapperSteps()) {
          const r = await this.ssh.runCommand(this.toConnectOptions(target), step.command, 60_000);
          if (!r.ok) onLog(`Aviso: ${step.label} falhou no standby (${r.stderr || r.message})\n`);
        }
      }

      onLog('\n== Enviando snapshots para o standby ==\n');
      const cycle = await this.runCycleNow(sourceOpts, onLog);

      onLog('\n== Preparando as aplicações no standby ==\n');
      const stage = await this.stageAll(sourceServerId, onLog, true);

      const errors = [...cycle.errors, ...stage.errors];
      if (errors.length > 0) return { ok: false, error: errors.join(' · ') };
      onLog('\nTudo sincronizado.\n');
      return { ok: true };
    });
  }

  /**
   * Desliga o espelhamento: para o timer no primário e apaga a linha do banco.
   * Reversível — NÃO desmonta a imagem loopback nem apaga subvolumes/snapshots,
   * então reabilitar depois reaproveita o que já está no disco. Se o primário
   * estiver inacessível, a linha do banco sai mesmo assim.
   */
  async disableMirror(sourceServerId: string): Promise<{ ok: true }> {
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
    if (!mirror) return { ok: true };

    const source = await this.prisma.server.findUnique({ where: { id: sourceServerId } });
    if (source) {
      try {
        await this.ssh.runCommand(
          this.toConnectOptions(source),
          `sudo systemctl disable --now ${REPL_UNIT}.timer`,
          30_000,
        );
      } catch {
        // best-effort: primário caído — a remoção da linha do banco continua
      }
    }

    await this.prisma.serverMirror.delete({ where: { sourceServerId } });
    return { ok: true };
  }

  /**
   * Cria o subvolume btrfs `@live/<slug>` no servidor (idempotente — só cria se
   * `btrfs subvolume show` falhar) e um diretório por volume da aplicação, pra
   * o compose bindar em vez de deixar o Docker criar volume nomeado comum.
   */
  /**
   * `nocow`: banco de dados. O armazenamento replicado é btrfs com compressão
   * — ótimo pra arquivos, péssimo pra um banco gravando o tempo todo (cada
   * página regravada vira compressão + gravação na imagem). A pasta VAZIA
   * nasce sem compressão (`compression none`, herdada pelos arquivos), com
   * CoW normal: sem CoW (`chattr +C`, até a 1.40.40) o kernel travou no btrfs
   * com os snapshots da replicação (ver nocow.util).
   */
  async prepareAppSubvolume(serverId: string, slug: string, volumeNames: string[], nocow = false): Promise<void> {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server) {
      throw new NotFoundException('Servidor não encontrado');
    }
    const opts = this.toConnectOptions(server);
    const steps: PrepStep[] = [
      {
        label: 'criar subvolume da aplicação',
        command: `sudo btrfs subvolume show ${REPL_LIVE_ROOT}/${slug} >/dev/null 2>&1 || sudo btrfs subvolume create ${REPL_LIVE_ROOT}/${slug}`,
      },
      {
        // Marca o subvolume como DESTE servidor: com replicação nos dois
        // sentidos, o recebimento do outro nó recusa sobrescrevê-lo.
        label: 'marcar subvolume como deste servidor',
        command: `sudo touch ${REPL_MOUNT}/.own-${slug}`,
      },
      ...subvolumeDirsFor(volumeNames, slug).map((dir) => ({
        label: `criar diretório do volume ${dir}`,
        command: nocow ? `sudo mkdir -p ${dir} && sudo btrfs property set ${dir} compression none` : `sudo mkdir -p ${dir}`,
      })),
    ];
    for (const step of steps) {
      const r = await this.ssh.runCommand(opts, step.command, 60_000);
      if (!r.ok) {
        throw new BadRequestException(
          `Falha ao preparar o subvolume da aplicação (${step.label}): ${r.stderr || r.message || `código ${r.code}`}`,
        );
      }
    }
  }

  /**
   * No servidor de DESTINO do espelho deixa a app pronta pra assumir:
   *  1. garante `@live/<slug>` lá (força um ciclo se ainda não chegou nada) —
   *     sem isso o `up -d` falhava com "no such file or directory" no bind e
   *     o standby nunca ficava pronto;
   *  2. copia `secrets/` (env resolvidos dos manifestos, que NÃO estão no
   *     compose);
   *  3. leva as imagens que o standby não tem ou tem em outra versão — build
   *     Git/Nixpacks só existe no primário, nenhum registry tem;
   *  4. grava o compose, cria (`up -d`) e para (`stop`) os containers.
   * Com `force=false` (cron) pula tudo se nada mudou desde o último preparo.
   */
  async stageOnStandby(
    sourceServerId: string,
    slug: string,
    serviceNames: string[],
    onLog?: LogFn,
    opts?: { force?: boolean },
  ): Promise<{ skipped: boolean }> {
    const force = opts?.force ?? true;
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
    if (!mirror) {
      throw new BadRequestException('Não há espelhamento configurado para este servidor; habilite o espelho antes de preparar o standby');
    }
    const target = await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } });
    if (!target) {
      throw new NotFoundException('Servidor de destino do espelhamento não encontrado');
    }
    const app = await this.prisma.application.findFirst({
      where: { slug, serverId: sourceServerId },
      select: { id: true, composeRendered: true },
    });
    if (!app?.composeRendered) {
      throw new BadRequestException(`Não há compose renderizado para "${slug}" — implante a aplicação antes de preparar o standby`);
    }
    // Só os serviços replicados — os demais do projeto não são encenados no
    // standby. `up -d <svc...>` cria só esses; `stop <svc...>` deixa parados.
    const svcArgs = serviceNames.join(' ');
    if (!svcArgs) {
      onLog?.(`Nenhum serviço replicado em "${slug}" — nada a encenar no standby.\n`);
      return { skipped: true };
    }

    const source = await this.prisma.server.findUnique({ where: { id: sourceServerId } });
    if (!source) throw new NotFoundException('Servidor de origem não encontrado');
    const sourceOpts = this.toConnectOptions(source);
    const targetOpts = this.toConnectOptions(target);
    const dir = appDir(slug);

    await this.ensureSecretFiles(app.id, slug, sourceOpts, onLog ?? (() => undefined));

    // Segredos do primário (tar+base64 — sem depender de scp entre os dois).
    const secrets = await this.ssh.runCommand(
      sourceOpts,
      `sudo sh -c 'cd ${dir} 2>/dev/null && [ -d secrets ] && tar czf - secrets | base64 | tr -d "\\n"' || true`,
      60_000,
    );
    const secretsB64 = secrets.ok ? secrets.stdout.trim() : '';

    const images = composeImages(app.composeRendered, serviceNames);
    const sourceImageIds = await this.imageIds(sourceOpts, images);

    const hash = createHash('sha256')
      // versão do preparo: muda quando o próprio preparo passa a fazer algo
      // novo, pra o cron refazer os standbys já preparados (v2: troca o
      // volume Docker antigo pela cópia replicada)
      .update(`stage-v${STAGE_VERSION}\0`)
      .update(app.composeRendered)
      .update('\0')
      .update(secretsB64)
      .update('\0')
      .update(serviceNames.slice().sort().join(','))
      .update('\0')
      .update(images.map((i) => `${i}=${sourceImageIds[i] ?? ''}`).join(','))
      .digest('hex');
    if (!force) {
      const cur = await this.ssh.runCommand(targetOpts, `sudo cat ${dir}/${STANDBY_HASH_FILE} 2>/dev/null || true`, 15_000);
      if (cur.ok && cur.stdout.trim() === hash) return { skipped: true };
    }

    onLog?.(`▸ ${slug}: preparando no standby "${target.name}"\n`);
    // O preparo sobe e para os containers lá — isso não é alerta.
    const quietNames = await this.containerNamesOf(app.id);
    quietContainers(quietNames, 15 * 60_000);
    try {
      return await this.stageOnStandbyRun(sourceServerId, slug, serviceNames, onLog, { app, target, source, sourceOpts, targetOpts, dir, svcArgs, secretsB64, images, sourceImageIds, hash });
    } finally {
      releaseQuiet(quietNames, 60_000);
    }
  }

  private async stageOnStandbyRun(
    sourceServerId: string,
    slug: string,
    serviceNames: string[],
    onLog: LogFn | undefined,
    ctx: {
      app: { id: string; composeRendered: string | null };
      target: Server;
      source: Server;
      sourceOpts: SshConnectOptions;
      targetOpts: SshConnectOptions;
      dir: string;
      svcArgs: string;
      secretsB64: string;
      images: string[];
      sourceImageIds: Record<string, string>;
      hash: string;
    },
  ): Promise<{ skipped: boolean }> {
    const { target, sourceOpts, targetOpts, dir, svcArgs, secretsB64, images, sourceImageIds, hash } = ctx;
    const app = ctx.app as { id: string; composeRendered: string };
    // Wrapper atualizado (instalações antigas não entendem o envio de imagem).
    for (const step of this.wrapperSteps()) {
      await this.ssh.runCommand(targetOpts, step.command, 60_000);
    }

    // 1. dados no lugar que o compose binda
    const boundVols = boundSubvolumeNames(app.composeRendered, slug);
    if (boundVols.length > 0) {
      const has = await this.ssh.runCommand(
        targetOpts,
        `sudo btrfs subvolume show ${REPL_LIVE_ROOT}/${slug} >/dev/null 2>&1 && echo yes || echo no`,
        30_000,
      );
      if (has.stdout.trim() !== 'yes') {
        onLog?.(`  dados de "${slug}" ainda não chegaram ao standby — rodando um ciclo de replicação agora...\n`);
        await this.runCycleNow(sourceOpts, onLog);
      }
      // Garante os diretórios dos volumes. Se o ciclo acima ainda não trouxe
      // nada (primeira cópia grande ainda em andamento, ou falhou), nasce um
      // subvolume vazio — o próximo recebimento o substitui inteiro.
      await this.ssh.runCommand(
        targetOpts,
        [
          `sudo btrfs subvolume show ${REPL_LIVE_ROOT}/${slug} >/dev/null 2>&1 || sudo btrfs subvolume create ${REPL_LIVE_ROOT}/${slug}`,
          ...subvolumeDirsFor(boundVols, slug).map((d) => `sudo mkdir -p ${d}`),
        ].join(' && '),
        60_000,
      );
    }

    // 2. segredos
    if (secretsB64) {
      const tmp = `/tmp/velix-secrets-${slug}.b64`;
      const w = await this.ssh.writeRemoteFile(targetOpts, tmp, secretsB64, '600');
      if (!w.ok) throw new BadRequestException(`Falha ao copiar os segredos de "${slug}" pro standby: ${w.message}`);
      const x = await this.ssh.runCommand(
        targetOpts,
        `sudo mkdir -p ${dir} && sudo sh -c 'base64 -d ${tmp} | tar xzf - -C ${dir}' && sudo rm -f ${tmp} && sudo chmod 700 ${dir}/secrets`,
        60_000,
      );
      if (!x.ok) throw new BadRequestException(`Falha ao extrair os segredos de "${slug}" no standby: ${x.stderr || x.message}`);
    }

    // 3. imagens
    const targetImageIds = await this.imageIds(targetOpts, images);
    const ssh = standbySshCommand({
      sshKeyPath: REPL_KEY,
      standbyHost: `${target.sshUser}@${this.hostOf(target)}`,
      standbyPort: target.sshPort ?? 22,
    });
    for (const image of images) {
      const src = sourceImageIds[image];
      if (!src) continue; // não existe no primário: o standby puxa do registry no `up -d`
      if (targetImageIds[image] === src) continue;
      onLog?.(`  enviando a imagem ${image} pro standby...\n`);
      const r = await this.ssh.runCommand(
        sourceOpts,
        `sudo sh -c ${shellSingleQuote(`docker save ${image} | ${ssh} -- ${IMAGE_LOAD_COMMAND}`)}`,
        1_800_000,
      );
      if (!r.ok) {
        throw new BadRequestException(`Falha ao enviar a imagem ${image} pro standby: ${(r.stderr || r.message || '').trim()}`);
      }
    }

    // 4. compose + containers criados e parados
    const write = await this.ssh.writeRemoteFile(targetOpts, `${dir}/docker-compose.yml`, app.composeRendered, '644');
    if (!write.ok) {
      throw new BadRequestException(`Falha ao gravar o compose no standby para "${slug}": ${write.message}`);
    }
    // Volume Docker COMUM com o mesmo nome do que agora é bind no subvolume
    // (sobra de um preparo antigo, de outra replicação): o compose não troca
    // um volume que já existe, e o container do standby continuaria nos dados
    // velhos — numa queda subiria o banco antigo. Guarda os dados dele de
    // lado (nunca apaga) e deixa o `up -d` recriar apontando pra cópia. Nunca
    // no servidor que é o dono do projeto.
    for (const v of topLevelVolumes(app.composeRendered, slug).filter((x) => boundVols.includes(x.vol))) {
      const fix = await this.ssh.runCommand(targetOpts, staleStandbyVolumeCommand(v.realName, `${REPL_LIVE_ROOT}/${slug}/${v.vol}`, slug, dir, svcArgs), 600_000);
      if (fix.stdout.includes('guardado')) onLog?.(`  ${fix.stdout.trim().split('\n').pop()}\n`);
      if (!fix.ok) throw new BadRequestException(`Falha ao trocar o volume antigo de "${slug}" no standby: ${(fix.stderr || fix.stdout || fix.message || '').trim()}`);
    }

    // O compose declara velix-proxy como rede EXTERNA: se ela não existir no
    // standby, o `up -d` nem começa.
    await this.ssh.runCommand(targetOpts, `sudo docker network create ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);
    // Tolera avisos do compose no stderr — `ok` olha só o código de saída.
    // `create`, não `up -d` + `stop`: ligado, um serviço que cai na hora (sem o
    // banco, que está no outro nó) entra em reinício e o `stop` não o pegava —
    // ficava reiniciando no reserva pra sempre.
    const up = await this.ssh.runCommand(targetOpts, `cd ${dir} && sudo docker compose -p ${slug} create ${svcArgs}`, 600_000);
    if (!up.ok) {
      throw new BadRequestException(
        `Falha ao criar os containers no standby para "${slug}": ${up.stderr || up.message || `código ${up.code}`}`,
      );
    }
    const stop = await this.ssh.runCommand(targetOpts, `cd ${dir} && sudo docker compose -p ${slug} stop ${svcArgs}`, 120_000);
    if (!stop.ok) {
      throw new BadRequestException(
        `Falha ao parar os containers no standby para "${slug}": ${stop.stderr || stop.message || `código ${stop.code}`}`,
      );
    }
    await this.ssh.runCommand(targetOpts, `echo ${hash} | sudo tee ${dir}/${STANDBY_HASH_FILE} >/dev/null`, 15_000);
    onLog?.(`  "${slug}" pronto no standby (${serviceNames.join(', ')})\n`);
    return { skipped: false };
  }

  /** Prepara no standby TODAS as apps com serviço replicado do primário. */
  async stageAll(sourceServerId: string, onLog: LogFn | undefined, force: boolean): Promise<{ errors: string[] }> {
    await this.clearFalseProtection(sourceServerId, onLog).catch(() => undefined);
    const apps = await this.replicatedApps(sourceServerId);
    const errors: string[] = [];
    let staged = 0;
    if (apps.length === 0) {
      onLog?.('Nenhum serviço replicado neste servidor — nada a preparar no standby.\n');
    }
    for (const app of apps) {
      try {
        const r = await this.stageOnStandby(sourceServerId, app.slug, app.services, onLog, { force });
        if (!r.skipped) staged++;
      } catch (e) {
        const msg = `${app.slug}: ${e instanceof Error ? e.message : String(e)}`;
        errors.push(msg);
        onLog?.(`  ✗ ${msg}\n`);
      }
    }
    await this.prisma.serverMirror
      .update({
        where: { sourceServerId },
        data: { lastStageAt: new Date(), lastStageError: errors.length > 0 ? errors.join(' · ').slice(0, 2000) : null },
      })
      .catch(() => undefined);
    if (staged > 0) this.onClusterChange?.();
    return { errors };
  }

  /**
   * Mantém o standby em dia sozinho: a cada 10 min reprepara as apps que
   * mudaram (deploy novo, variável nova, imagem nova). Antes o standby só era
   * preparado no momento em que a replicação do serviço era ligada — depois
   * do primeiro deploy ele ficava com compose/imagem velhos pra sempre.
   */
  @Cron('*/10 * * * *')
  async reconcileStandbys(): Promise<void> {
    const mirrors = await this.prisma.serverMirror.findMany({
      where: { promotedAt: null, status: { notIn: ['PREPARING', 'ERROR'] } },
      select: { sourceServerId: true },
    });
    for (const m of mirrors) {
      if (this.busy.has(m.sourceServerId)) continue;
      await this.exclusive(m.sourceServerId, () => this.stageAll(m.sourceServerId, undefined, false)).catch((e) =>
        this.logger.warn(`preparo do standby de ${m.sourceServerId} falhou: ${e instanceof Error ? e.message : e}`),
      );
    }
  }

  /**
   * Armazenamento replicado cresce sozinho (planAutoGrow) nos dois lados de
   * cada espelho, inclusive depois de uma queda. A regra existia mas nada a
   * chamava: a imagem do NS1 ficou em 20 GB, encheu e derrubou os bancos
   * (17/10). A cada 2 min porque um banco crescendo ou a cópia do "Ajustar
   * agora" enchem em minutos. A imagem é esparsa: crescer não ocupa disco.
   */
  @Cron('*/2 * * * *')
  async autoGrowStorage(): Promise<void> {
    const mirrors = await this.prisma.serverMirror.findMany({ include: { sourceServer: true, targetServer: true } });
    const servers = new Map<string, Server>();
    for (const m of mirrors) for (const s of [m.sourceServer, m.targetServer]) if (s) servers.set(s.id, s);
    for (const s of servers.values()) {
      try {
        const opts = this.toConnectOptions(s);
        const probe = await this.probeCapacity(opts);
        const gb = probe ? planAutoGrow(probe) : null;
        if (!gb) continue;
        const r = await this.ssh.runCommand(opts, buildGrowImageCommand(gb), 120_000);
        if (r.ok) this.logger.log(`Armazenamento replicado de ${s.name} aumentado para ${gb} GB.`);
        else this.logger.warn(`Não consegui aumentar o armazenamento de ${s.name}: ${(r.stderr || r.message || '').trim()}`);
      } catch (e) {
        this.logger.warn(`Crescimento do armazenamento de ${s.name} falhou: ${e instanceof Error ? e.message : e}`);
      }
    }
  }

  /**
   * Grava no banco a última sincronização de cada espelho (lida do
   * status.json do primário). Antes `lastSyncAt` só existia "derivado" no GET
   * do card — o banco ficava sempre vazio e a telemetria do velix-admin
   * mostrava todo espelho como "nunca sincronizou".
   */
  @Cron('* * * * *')
  async refreshMirrorHealth(): Promise<void> {
    const mirrors = await this.prisma.serverMirror.findMany({
      where: { promotedAt: null, status: { notIn: ['PREPARING', 'ERROR'] } },
      include: { sourceServer: true },
    });
    for (const m of mirrors) {
      try {
        const r = await this.ssh.runCommand(this.toConnectOptions(m.sourceServer), `cat ${REPL_MOUNT}/status.json`, 15_000);
        if (!r.ok) continue;
        const parsed = JSON.parse(r.stdout);
        const ranAt = new Date(parsed?.ranAt);
        if (Number.isNaN(ranAt.getTime())) continue;
        const subs: { sub: string; error?: string }[] = Array.isArray(parsed?.subs) ? parsed.subs : [];
        const lastSyncError = subs.find((s) => s.error)?.error ?? null;
        // ciclo novo: uma amostra por projeto (gráfico de atraso e alerta)
        if (m.lastSyncAt?.getTime() !== ranAt.getTime()) await this.recordSamples(m.sourceServerId, ranAt, subs).catch(() => undefined);
        if (m.lastSyncAt?.getTime() === ranAt.getTime() && m.lastSyncError === lastSyncError) continue;
        await this.prisma.serverMirror.update({ where: { id: m.id }, data: { lastSyncAt: ranAt, lastSyncError } });
      } catch {
        // primário inacessível: lastSyncAt envelhece e a saúde derivada vira DEGRADED
      }
    }
  }

  private samplesPrunedAt = 0;
  private async recordSamples(sourceServerId: string, ranAt: Date, subs: { sub: string }[]): Promise<void> {
    const rows = samplesFromStatus(sourceServerId, ranAt, subs);
    if (rows.length === 0) return;
    await this.prisma.replicationSample.createMany({ data: rows }).catch(() => undefined);
    if (Date.now() - this.samplesPrunedAt > 3_600_000) {
      this.samplesPrunedAt = Date.now();
      await this.prisma.replicationSample.deleteMany({ where: { at: { lt: new Date(Date.now() - 48 * 3_600_000) } } }).catch(() => undefined);
    }
  }

  /** Mesma trava das operações pesadas (sync/mudança/promoção) — a
   * restauração da máquina do tempo não pode correr junto com elas. */
  runExclusive<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    return this.exclusive(serverId, fn);
  }

  /** Há operação pesada em andamento neste servidor (a auto-correção não mexe nele). */
  isBusy(serverId: string): boolean {
    return this.busy.has(serverId);
  }

  /**
   * FAILOVER DO SERVIDOR INTEIRO — o standby assume todos os projetos
   * protegidos deste servidor, um por vez, com `moveApp` (planejado se o
   * servidor ainda responde, a partir da última cópia se não). Cada projeto
   * vira do standby e a cópia passa a correr ao contrário; projetos que não
   * conseguiram ir ficam onde estavam e aparecem no resumo.
   */
  async promoteStandby(
    sourceServerId: string,
    opts: { updateDns?: boolean; reason?: string },
    onLog: LogFn,
  ): Promise<{ ok: boolean; error?: string; warnings: string[]; moved: string[] }> {
    const { mirror, source, target } = await this.loadMirror(sourceServerId);
    const apps = await this.replicatedApps(sourceServerId);
    const hostOnly = apps.length === 0 && ((await this.hostApps()?.appsWithStandby(sourceServerId, target.id).catch(() => [])) ?? []).length > 0;
    if (apps.length === 0 && !hostOnly) {
      throw new BadRequestException('Nenhum serviço está protegido neste servidor — não há nada para o standby assumir.');
    }
    const warnings: string[] = [];
    const moved: string[] = [];
    // Bancos antes de quem usa eles: na ordem da lista, o Apps subia no
    // destino antes do mysql e o Nexus antes do postgre — minutos sem banco.
    const { deps } = await this.dependencyMap(sourceServerId);
    const byId = new Map(apps.map((a) => [a.applicationId, a]));
    const ordered: typeof apps = [];
    for (const a of apps) {
      for (const id of moveGroup(a.applicationId, deps)) {
        const x = byId.get(id);
        if (x && !ordered.includes(x)) ordered.push(x);
      }
    }
    onLog(`== ${target.name} assume ${apps.length} projeto(s) de ${source.name} ==\n`);
    for (const app of ordered) {
      onLog(`\n`);
      try {
        const r = await this.moveApp(app.applicationId, mirror.targetServerId, { updateDns: opts.updateDns, allowFailover: true, reason: opts.reason }, onLog);
        moved.push(app.slug);
        warnings.push(...r.warnings.map((w) => `${app.slug}: ${w}`));
      } catch (e) {
        const msg = `${app.slug}: ${e instanceof Error ? e.message : String(e)}`;
        warnings.push(msg);
        onLog(`✗ ${msg}\n`);
      }
    }
    // apps do host (UniFi OS Server) com standby preparado no destino
    for (const h of (await this.hostApps()?.appsWithStandby(sourceServerId, target.id).catch(() => [])) ?? []) {
      onLog(`\n`);
      const r = await this.hostApps()!.switchNode(h.applicationId, target.id, { updateDns: opts.updateDns }, onLog).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e), warnings: [] as string[] }));
      if (r.ok) moved.push(h.application.slug);
      else warnings.push(`${h.application.slug}: ${r.error}`);
      warnings.push(...(r.warnings ?? []).map((w) => `${h.application.slug}: ${w}`));
    }
    onLog(`\nResumo: ${moved.length} de ${apps.length} projeto(s) agora em ${target.name}.\n`);
    await this.notify(`${target.name} assumiu os projetos de ${source.name}`, `${moved.length} de ${apps.length} projeto(s) agora em ${target.name}.`);
    if (moved.length === 0) return { ok: false, error: 'Nenhum projeto conseguiu subir no standby — nada foi alterado.', warnings, moved };
    return { ok: true, warnings, moved };
  }

  /**
   * Rotas do Traefik dos domínios destes projetos, montadas a partir do banco
   * (não depende do servidor antigo estar de pé pra ler os arquivos dele).
   */
  async appRouteFiles(appIds: string[], warn: (m: string) => void): Promise<{ id: string; hostname: string; path: string; content: string }[]> {
    const domains = await this.prisma.domain.findMany({ where: { applicationId: { in: appIds } } });
    const containers = await this.prisma.projectService.findMany({
      where: { applicationId: { in: appIds } },
      select: { applicationId: true, name: true, containerName: true, advancedConfig: true },
    });
    // Apps instalados no host (UniFi OS Server): sem container, a rota vai pra porta HTTPS dele no próprio servidor.
    const hostApps = await Promise.resolve(
      this.prisma.hostInstall?.findMany({ where: { applicationId: { in: appIds } }, select: { applicationId: true, uiHostname: true, kind: true, hostGateways: true } }),
    ).catch(() => [] as { applicationId: string; uiHostname: string | null; kind: string; hostGateways: unknown }[]);
    const out: { id: string; hostname: string; path: string; content: string }[] = [];
    for (const d of domains) {
      const container = d.serviceName ? routeContainerName(d.serviceName, containers.filter((c) => c.applicationId === d.applicationId)) : undefined;
      const hostApp = (hostApps ?? []).find((h) => h.applicationId === d.applicationId && h.uiHostname === d.hostname);
      if (!container && hostApp) {
        out.push({
          id: d.id,
          hostname: d.hostname,
          path: `${TRAEFIK_DYNAMIC_DIR}/${d.id}.yml`,
          content: renderDynamicRouteToHostHttps({ name: routerName(d.id), hostname: d.hostname, port: d.targetPort, host: gatewayFor(hostApp.hostGateways, d.serverId) }),
        });
        continue;
      }
      if (!container) {
        warn(`${d.hostname}: serviço "${d.serviceName ?? '?'}" não encontrado — rota não criada`);
        continue;
      }
      out.push({
        id: d.id,
        hostname: d.hostname,
        path: `${TRAEFIK_DYNAMIC_DIR}/${d.id}.yml`,
        content: renderDynamicRouteToContainer({
          name: routerName(d.id),
          hostname: d.hostname,
          containerName: container,
          containerPort: d.targetPort,
          ...(d.maintenanceEnabled ? { maintenance: { allowedIps: (d.maintenanceAllowedIps ?? '').split(',') } } : { errorPage: true }),
        }),
      });
    }
    return out;
  }

  /** Aponta o DNS (Cloudflare) dos domínios destes projetos pro IP dado. */
  async switchDns(appIds: string[], ip: string | null, warn: (m: string) => void, onLog: LogFn, fromIp?: string | null): Promise<string[]> {
    const domains = await this.prisma.domain.findMany({ where: { applicationId: { in: appIds } } });
    if (domains.length === 0) return [];
    if (!ip) {
      warn('O servidor de destino não tem IP público cadastrado — DNS não foi alterado.');
      return [];
    }
    if (!this.cloudflare || !(await this.cloudflare.hasAccount())) {
      if (domains.some((d) => d.createDnsRecord)) warn('Cloudflare não está conectado — aponte o DNS dos domínios para o novo servidor manualmente.');
      return [];
    }
    const done: string[] = [];
    for (const d of domains.filter((x) => x.createDnsRecord)) {
      try {
        const rec = await this.upsertARecord(d.hostname, ip, d.proxied, d.cloudflareZoneId, d.cloudflareRecordId);
        await this.prisma.domain.update({ where: { id: d.id }, data: { cloudflareZoneId: rec.zoneId, cloudflareRecordId: rec.recordId, lastError: null } });
        done.push(d.hostname);
        onLog(`  ${d.hostname} → ${ip}\n`);
      } catch (e) {
        warn(`${d.hostname}: falha ao atualizar o DNS (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    // Domínio com DNS criado fora do Velix: o vigia troca na queda se o
    // registro A aponta pro dono — a volta tem que fazer o mesmo, senão o
    // domínio fica apontando pro nó antigo (orion/infra ficaram no NS2).
    // Apontando pra outro lugar, não é deste servidor: não mexe.
    const external = domains.filter((x) => !x.createDnsRecord);
    if (external.length && fromIp) {
      const zones = await this.cloudflare.listZones().catch(() => [] as { id: string; name: string }[]);
      const records = new Map<string, { id: string; name: string; type: string; content: string }[]>();
      for (const d of external) {
        try {
          const zone = zones.filter((z) => d.hostname === z.name || d.hostname.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0];
          if (!zone) continue;
          if (!records.has(zone.id)) records.set(zone.id, await this.cloudflare.listRecords(zone.id));
          const rec = records.get(zone.id)!.find((r) => r.name === d.hostname && r.type === 'A');
          if (!rec || rec.content !== fromIp) continue;
          await this.cloudflare.updateRecord(zone.id, rec.id, { content: ip });
          done.push(d.hostname);
          onLog(`  ${d.hostname} → ${ip}\n`);
        } catch (e) {
          warn(`${d.hostname}: falha ao atualizar o DNS (${e instanceof Error ? e.message : String(e)})`);
        }
      }
    }
    return done;
  }

  /**
   * MUDA UM PROJETO DE SERVIDOR (cluster) — usa a cópia que já está no outro
   * nó, então só a diferença viaja.
   *
   * Servidor atual de pé (mudança planejada, nada se perde): prepara o
   * destino, para os serviços aqui, manda as escritas finais SÓ deste
   * projeto, troca o dono e sobe lá. Se algo falhar antes de subir no
   * destino, volta tudo como estava.
   *
   * Servidor atual fora do ar (`allowFailover`): sobe a partir da última
   * cópia recebida (perde no máximo um intervalo de replicação) e deixa a
   * "cerca" pendente — quando o servidor antigo voltar, os serviços lá são
   * parados antes de qualquer coisa (ver `fenceReturnedNodes`).
   *
   * Depois da troca o destino vira o dono (`.own-` lá) e a cópia passa a
   * correr ao contrário, do novo dono pro antigo — o servidor antigo vira o
   * standby do projeto sem reconfigurar nada.
   */
  async moveApp(
    applicationId: string,
    targetServerId: string,
    opts: { updateDns?: boolean; allowFailover?: boolean; reason?: string; prestaged?: boolean },
    onLog: LogFn,
  ): Promise<{ ok: boolean; error?: string; warnings: string[]; mode: 'planned' | 'failover' }> {
    const app = await this.prisma.application.findUnique({
      where: { id: applicationId },
      select: { id: true, slug: true, name: true, serverId: true, services: { select: { name: true, replicationEnabled: true } } },
    });
    if (!app) throw new NotFoundException('Projeto não encontrado');
    if (app.serverId === targetServerId) throw new BadRequestException('O projeto já roda nesse servidor.');
    const sourceServerId = app.serverId;
    // parar aqui e subir lá gera eventos de container esperados
    const quietNames = await this.containerNamesOf(app.id);
    quietContainers(quietNames, 30 * 60_000);
    try {
      return await this.moveAppRun(app, sourceServerId, targetServerId, opts, onLog);
    } finally {
      releaseQuiet(quietNames, 90_000);
    }
  }

  private async moveAppRun(
    app: { id: string; slug: string; name: string; serverId: string; services: { name: string; replicationEnabled: boolean }[] },
    sourceServerId: string,
    targetServerId: string,
    opts: { updateDns?: boolean; allowFailover?: boolean; reason?: string; prestaged?: boolean },
    onLog: LogFn,
  ): Promise<{ ok: boolean; error?: string; warnings: string[]; mode: 'planned' | 'failover' }> {
    return this.exclusive(sourceServerId, async () => {
      const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
      if (!mirror || mirror.targetServerId !== targetServerId) {
        throw new BadRequestException('Este projeto não tem cópia no servidor escolhido — ligue a replicação para ele primeiro.');
      }
      const [source, target] = await Promise.all([
        this.prisma.server.findUnique({ where: { id: sourceServerId } }),
        this.prisma.server.findUnique({ where: { id: targetServerId } }),
      ]);
      if (!source || !target) throw new NotFoundException('Servidor não encontrado');
      const services = app.services.filter((x) => x.replicationEnabled).map((x) => x.name);
      const notReplicated = app.services.filter((x) => !x.replicationEnabled).map((x) => x.name);
      if (services.length === 0) throw new BadRequestException(`"${app.name}" não tem nenhum serviço protegido — não há cópia pra subir no outro servidor.`);
      const slug = app.slug;
      const dir = appDir(slug);
      const warnings: string[] = [];
      const warn = (m: string) => {
        warnings.push(m);
        onLog(`⚠ ${m}\n`);
      };
      const sourceOpts = this.toConnectOptions(source);
      const targetOpts = this.toConnectOptions(target);
      const svcArgs = services.join(' ');

      const ping = await this.ssh.runCommand(targetOpts, 'echo ok', 20_000).catch(() => null);
      if (!ping?.ok) throw new BadRequestException(`"${target.name}" não responde por SSH — não dá pra mudar o projeto pra lá agora.`);
      const alive = await this.ssh.runCommand(sourceOpts, 'echo ok', 15_000).then((r) => r.ok).catch(() => false);
      if (!alive && !opts.allowFailover) {
        throw new BadRequestException(`"${source.name}" não responde — use "Assumir" (failover) para subir a partir da última cópia.`);
      }
      const mode: 'planned' | 'failover' = alive ? 'planned' : 'failover';
      const startedAt = Date.now();
      onLog(alive ? `== Mudando "${app.name}" de ${source.name} para ${target.name} (planejada, sem perda de dados) ==\n` : `== ${source.name} fora do ar — ${target.name} assume "${app.name}" a partir da última cópia ==\n`);

      const restoreSource = async () => {
        await this.ssh.runCommand(sourceOpts, `sudo touch ${REPL_MOUNT}/.own-${slug}`, 15_000).catch(() => undefined);
        await this.ssh.runCommand(targetOpts, `sudo rm -f ${REPL_MOUNT}/.own-${slug}`, 15_000).catch(() => undefined);
        await this.ssh.runCommand(sourceOpts, `cd ${dir} && sudo docker compose -p ${slug} start ${svcArgs}`, 180_000).catch(() => undefined);
      };

      if (alive) {
        // em grupo o destino de todos já foi preparado antes de parar o primeiro (moveAppGroup)
        if (!opts.prestaged) {
          onLog('▸ preparando o destino (compose, imagens, segredos)\n');
          await this.stageOnStandby(sourceServerId, slug, services, onLog, { force: true });
        }
        onLog(`▸ parando ${svcArgs} em ${source.name}\n`);
        const stop = await this.ssh.runCommand(sourceOpts, `cd ${dir} && sudo docker compose -p ${slug} stop ${svcArgs}`, 300_000);
        if (!stop.ok) {
          await restoreSource();
          throw new BadRequestException(`Não deu pra parar "${app.name}" em ${source.name}: ${(stop.stderr || stop.message || '').trim()} — nada foi alterado.`);
        }
        onLog('▸ levando as últimas escritas\n');
        const fin = await this.runCycleFor(sourceOpts, [slug], onLog);
        if (fin.errors.length > 0) {
          await restoreSource();
          throw new BadRequestException(`A cópia final falhou (${fin.errors.join(' · ')}) — "${app.name}" voltou a rodar em ${source.name}, nada foi alterado.`);
        }
        // Daqui em diante o antigo não manda mais este projeto (e passa a
        // aceitar a cópia de volta).
        await this.ssh.runCommand(sourceOpts, `sudo rm -f ${REPL_MOUNT}/.own-${slug}`, 15_000);
      } else {
        const staged = await this.ssh.runCommand(targetOpts, `sudo test -f ${dir}/docker-compose.yml && echo yes || echo no`, 15_000);
        if (staged.stdout.trim() !== 'yes') {
          throw new BadRequestException(`"${app.name}" nunca foi preparado em ${target.name} e ${source.name} está fora — não dá pra subir.`);
        }
        if (mirror.lastSyncAt) onLog(`   última cópia registrada: ${mirror.lastSyncAt.toISOString()}\n`);
      }

      // Novo dono ANTES de subir: nenhum envio atrasado do antigo sobrescreve
      // os dados que vão entrar em uso.
      await this.ssh.runCommand(targetOpts, `sudo touch ${REPL_MOUNT}/.own-${slug} && sudo rm -f ${REPL_MOUNT}/.promoted-${slug}`, 15_000);
      await this.ssh.runCommand(targetOpts, `sudo docker network create ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);
      onLog(`▸ subindo ${svcArgs} em ${target.name}\n`);
      const up = await this.ssh.runCommand(targetOpts, `cd ${dir} && sudo docker compose -p ${slug} up -d ${svcArgs}`, 600_000, (c) => onLog(c));
      if (!up.ok) {
        const detail = (up.stderr || up.message || '').trim();
        if (alive) {
          await this.ssh.runCommand(targetOpts, `cd ${dir} && sudo docker compose -p ${slug} stop ${svcArgs}`, 120_000).catch(() => undefined);
          await restoreSource();
          throw new BadRequestException(`Falha ao subir em ${target.name} (${detail}) — "${app.name}" voltou a rodar em ${source.name}.`);
        }
        throw new BadRequestException(`Falha ao subir "${app.name}" em ${target.name}: ${detail}`);
      }
      if (notReplicated.length > 0) {
        warn(`${notReplicated.join(', ')} não ${notReplicated.length > 1 ? 'são protegidos' : 'é protegido'} e não foi para ${target.name}.`);
      }

      const routes = await this.appRouteFiles([app.id], warn);
      if (routes.length > 0) {
        onLog(`▸ domínios no Traefik de ${target.name}\n`);
        for (const f of systemPagesFiles()) await this.ssh.writeRemoteFile(targetOpts, f.path, f.content, f.mode);
        await this.ssh.runCommand(targetOpts, pagesUpCommand(), 180_000).catch(() => undefined);
        for (const r of routes) {
          const w = await this.ssh.writeRemoteFile(targetOpts, r.path, r.content, '644');
          if (!w.ok) warn(`${r.hostname}: falha ao gravar a rota (${w.message})`);
        }
        // repasse de uma mudança anterior pro outro lado: aqui o projeto roda de verdade agora
        await this.ssh
          .runCommand(targetOpts, `sudo rm -f ${routes.map((r) => `${TRAEFIK_DYNAMIC_DIR}/${forwardRouteFile(r.id)}`).join(' ')}`, 15_000)
          .catch(() => undefined);
        // DNS só depois do projeto responder no destino: antes, o `up -d` voltava
        // com o app ainda subindo e os visitantes viam 502 (volta de 18/10)
        onLog(`▸ esperando ${routes[0].hostname} responder em ${target.name}\n`);
        if (!(await this.waitRouteHealthy(targetOpts, routes.map((r) => r.hostname)))) {
          warn(`${routes.map((r) => r.hostname).join(', ')} ainda não respondia em ${target.name} depois de 90 s — o DNS foi trocado mesmo assim.`);
        }
        if (alive) {
          // no lugar de apagar a rota da origem: repassa pro destino por alguns
          // minutos — a Cloudflare ainda manda parte das visitas pra cá logo
          // depois da troca do DNS (antes: 404 alternando com 200)
          if (target.publicIp) {
            for (const r of routes) {
              const fwd = renderForwardRoute({ name: routerName(r.id), hostname: r.hostname, targetIp: target.publicIp });
              await this.ssh.writeRemoteFile(sourceOpts, `${TRAEFIK_DYNAMIC_DIR}/${forwardRouteFile(r.id)}`, fwd, '644').catch(() => undefined);
            }
          }
          await this.ssh.runCommand(sourceOpts, `sudo rm -f ${routes.map((r) => r.path).join(' ')}`, 15_000).catch(() => undefined);
        }
      }

      let dns: string[] = [];
      if (opts.updateDns !== false) {
        onLog(`▸ apontando o DNS para ${target.publicIp ?? '?'}\n`);
        dns = await this.switchDns([app.id], target.publicIp, warn, onLog, source.publicIp);
      }

      await this.prisma.application.update({ where: { id: app.id }, data: { serverId: target.id } });
      await this.prisma.domain.updateMany({ where: { applicationId: app.id }, data: { serverId: target.id, status: 'PENDING' } });
      // pasta de rotas dos dois lados batendo com o cadastro (sobra de rota
      // antiga dava 404/rota duplicada depois de ir e voltar)
      await this.reconcileRoutes(target.id).catch(() => undefined);
      if (alive) await this.reconcileRoutes(source.id).catch(() => undefined);
      await this.prisma.clusterEvent
        .create({
          data: {
            kind: mode === 'planned' ? 'move' : 'failover',
            applicationId: app.id,
            appName: app.name,
            fromServerId: source.id,
            toServerId: target.id,
            // planejada: o antigo já está parado e sem a marca de dono
            fencedAt: alive ? new Date() : null,
            durationMs: Date.now() - startedAt,
            detail: [opts.reason, ...warnings].filter(Boolean).join(' · ').slice(0, 2000) || null,
          },
        })
        .catch(() => undefined);

      // Cópias regravadas: o antigo para de mandar este projeto e o novo
      // dono passa a mandar de volta (se tiver replicação configurada).
      await this.installDaemon(source.id).catch(() => undefined);
      const back = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: target.id } });
      if (back) {
        await this.installDaemon(target.id).catch(() => undefined);
        if (back.targetServerId !== source.id) warn(`a cópia de "${app.name}" agora vai de ${target.name} para outro servidor (não para ${source.name}).`);
      } else {
        warn(`${target.name} ainda não copia para ninguém — configure a replicação de ${target.name} → ${source.name} para "${app.name}" continuar protegido.`);
      }

      // registro antigo de "assumido pelo vigia" deste projeto não vale mais
      await Promise.all(
        [sourceOpts, targetOpts].map((o) => this.ssh.runCommand(o, `sudo rm -f ${NODE_DIR}/taken/${slug}`, 15_000).catch(() => undefined)),
      );
      this.onClusterChange?.();
      const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      onLog(`\n"${app.name}" agora roda em ${target.name} (${secs} s)${dns.length ? `, DNS de ${dns.length} domínio(s) atualizado` : ''}.\n`);
      return { ok: true, warnings, mode };
    });
  }

  /**
   * Muda o projeto E os que dependem dele / de quem ele depende (mesmo
   * banco), na ordem certa: bancos primeiro. Se um falhar no meio, os que já
   * foram voltam — o grupo nunca fica dividido entre dois servidores. No fim,
   * UM aviso no celular (os eventos de cada container ficam em silêncio).
   */
  async moveAppGroup(
    applicationId: string,
    targetServerId: string,
    opts: { updateDns?: boolean; allowFailover?: boolean },
    onLog: LogFn,
  ): Promise<{ ok: boolean; error?: string; warnings: string[]; moved: string[] }> {
    const app = await this.prisma.application.findUnique({ where: { id: applicationId }, select: { serverId: true, name: true } });
    if (!app) throw new NotFoundException('Projeto não encontrado');
    const host = await Promise.resolve(this.prisma.hostInstall?.findUnique({ where: { applicationId }, select: { id: true } })).catch(() => null);
    const hostApps = host ? this.hostApps() : null;
    if (host) {
      if (!hostApps) throw new BadRequestException('Módulo de apps no servidor indisponível.');
      const r = await hostApps.switchNode(applicationId, targetServerId, { updateDns: opts.updateDns }, onLog);
      return { ok: r.ok, error: r.error, warnings: r.warnings ?? [], moved: r.ok ? [app.name] : [] };
    }
    const { deps, names } = await this.dependencyMap(app.serverId);
    const group = moveGroup(applicationId, deps);
    const target = await this.prisma.server.findUnique({ where: { id: targetServerId }, select: { name: true } });
    const label = group.map((id) => names.get(id) ?? id);
    if (group.length > 1) {
      onLog(`Estes projetos usam o mesmo banco e mudam juntos (na ordem): ${label.join(' → ')}.\n`);
    }
    // Todos precisam ter cópia no destino antes de começar.
    for (const id of group) {
      const svcs = await this.prisma.projectService.findMany({ where: { applicationId: id }, select: { replicationEnabled: true } });
      if (!svcs.some((x) => x.replicationEnabled)) {
        throw new BadRequestException(`"${names.get(id)}" precisa ir junto, mas não está protegido — proteja ele antes de mudar o grupo.`);
      }
    }
    const startedAt = Date.now();
    const moved: string[] = [];
    const warnings: string[] = [];
    const from = app.serverId;
    // Preparar o destino de TODOS antes de parar o primeiro: o banco ia na
    // frente e o app que usa ele ficava minutos sem banco na origem enquanto o
    // destino dele ainda era preparado (Orion 503 por ~2,5 min na volta de 18/10).
    let prestaged = false;
    if (group.length > 1) {
      const fromServer = await this.prisma.server.findUnique({ where: { id: from } });
      const alive = fromServer ? await this.ssh.runCommand(this.toConnectOptions(fromServer), 'echo ok', 15_000).then((r) => r.ok).catch(() => false) : false;
      if (alive) {
        onLog('▸ preparando o destino de todos antes de parar qualquer um\n');
        const apps = await this.prisma.application.findMany({
          where: { id: { in: group } },
          select: { id: true, slug: true, services: { where: { replicationEnabled: true }, select: { name: true } } },
        });
        await this.exclusive(from, async () => {
          for (const a of apps) await this.stageOnStandby(from, a.slug, a.services.map((x) => x.name), onLog, { force: true });
        });
        prestaged = true;
      }
    }
    for (const id of group) {
      onLog(`\n`);
      try {
        const r = await this.moveApp(id, targetServerId, { ...opts, prestaged }, onLog);
        moved.push(id);
        warnings.push(...r.warnings.map((w) => `${names.get(id)}: ${w}`));
      } catch (e) {
        const msg = `${names.get(id)}: ${e instanceof Error ? e.message : String(e)}`;
        onLog(`✗ ${msg}\n`);
        if (moved.length > 0 && !opts.allowFailover) {
          onLog(`\nVoltando os que já tinham ido, pra o grupo não ficar dividido...\n`);
          for (const back of moved.slice().reverse()) {
            await this.moveApp(back, from, { updateDns: opts.updateDns }, onLog).catch((err) =>
              onLog(`✗ não deu pra voltar "${names.get(back)}": ${err instanceof Error ? err.message : err}\n`),
            );
          }
        }
        await this.notify(`Mudança para ${target?.name ?? 'outro servidor'} falhou`, `${msg}${moved.length ? ' — os projetos voltaram pro servidor de antes.' : ''}`);
        return { ok: false, error: msg, warnings, moved: [] };
      }
    }
    const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    await this.notify(
      `${label.length > 1 ? `${label.length} projetos mudaram` : `${label[0]} mudou`} para ${target?.name ?? 'outro servidor'}`,
      `${label.join(', ')} — ${secs} s.${warnings.length ? ` ${warnings.length} aviso(s), veja no painel.` : ''}`,
    );
    onLog(`\nGrupo concluído em ${secs} s.\n`);
    return { ok: true, warnings, moved: group };
  }

  private async notify(title: string, body: string) {
    await this.push?.sendToAll({ title, body, data: { url: '/cluster', type: 'cluster' } }, 'server').catch(() => undefined);
  }

  /**
   * Liga (`enabled=true`) ou desliga (`false`) a replicação de UM serviço.
   * Ligado delega pra `migrateServiceToReplicated` (migra os dados do serviço
   * pro subvolume). Desligado só baixa a flag e re-renderiza o daemon — os
   * dados FICAM no subvolume e o serviço continua usando-os (todo re-render
   * preserva o bind, ver `preserveSubvolumeBinds`); só param de ir pro standby.
   */
  async setServiceReplication(projectServiceId: string, enabled: boolean, onLog: LogFn): Promise<{ ok: true }> {
    if (enabled) return this.migrateServiceToReplicated(projectServiceId, onLog);

    const svc = await this.prisma.projectService.findUnique({
      where: { id: projectServiceId },
      include: { application: { select: { serverId: true, slug: true } } },
    });
    if (!svc) throw new NotFoundException('Serviço não encontrado');

    await this.prisma.projectService.update({ where: { id: projectServiceId }, data: { replicationEnabled: false, replicationOptOut: true } });
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: svc.application.serverId } });
    if (mirror) await this.installDaemon(svc.application.serverId, onLog);
    onLog(
      `Replicação desligada para o serviço "${svc.name}" de "${svc.application.slug}". ` +
        `Ele deixa de ser enviado ao standby quando nenhum outro serviço do projeto estiver replicado.\n` +
        `Os dados continuam no armazenamento btrfs deste servidor e o serviço segue usando-os normalmente — ` +
        `nenhum dado foi movido nem apagado.\n`,
    );
    return { ok: true };
  }

  /**
   * ATIVAR O CLUSTER entre dois servidores, num passo só: cópia de A pra B E
   * de B pra A (cada um guarda a do outro), e — se pedido — protege todos os
   * serviços dos dois. Reexecutar não refaz o que já está pronto; um serviço
   * que não cabe (ou falha) não impede os outros.
   */
  async enableCluster(
    aId: string,
    bId: string,
    opts: { protect?: boolean; imageSizeGb?: number; redoFirst?: boolean },
    onLog: LogFn,
  ): Promise<{ ok: true; protectedCount: number; failed: string[] }> {
    if (aId === bId) throw new BadRequestException('Escolha dois servidores diferentes.');
    const [a, b] = await Promise.all([
      this.prisma.server.findUnique({ where: { id: aId } }),
      this.prisma.server.findUnique({ where: { id: bId } }),
    ]);
    if (!a || !b) throw new NotFoundException('Servidor não encontrado');
    if (!(await this.prisma.serverMirror.count({ where: { sourceServerId: { in: [a.id, b.id] } } }))) this.license?.assertFeature('cluster');
    for (const [src, dst] of [
      [a, b],
      [b, a],
    ] as const) {
      const cur = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: src.id } });
      if (cur && cur.targetServerId !== dst.id) {
        throw new BadRequestException(`${src.name} já copia para outro servidor — desligue essa replicação antes de montar o cluster com ${dst.name}.`);
      }
    }
    for (const n of [a, b]) await this.clearFalseProtection(n.id, onLog);
    for (const [src, dst, first] of [
      [a, b, true],
      [b, a, false],
    ] as const) {
      const cur = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: src.id } });
      if (cur && !(first && opts.redoFirst) && cur.status !== 'ERROR' && cur.status !== 'PREPARING') {
        onLog(`\n== ${src.name} → ${dst.name}: já ativo ==\n`);
        continue;
      }
      onLog(`\n######## Cópia de ${src.name} → ${dst.name} ########\n`);
      await this.enableMirror(src.id, dst.id, opts.imageSizeGb ? { imageSizeGb: opts.imageSizeGb } : undefined, onLog);
    }
    let protectedCount = 0;
    const failed: string[] = [];
    if (opts.protect) {
      for (const n of [a, b]) {
        onLog(`\n######## Protegendo os serviços de ${n.name} ########\n`);
        const r = await this.protectAll(n.id, onLog);
        protectedCount += r.protectedCount;
        failed.push(...r.failed);
      }
    }
    this.onClusterChange?.();
    onLog(`\nCluster ${a.name} ⇄ ${b.name} ativo${opts.protect ? `: ${protectedCount} serviço(s) protegido(s)${failed.length ? `, ${failed.length} ficaram de fora (veja acima)` : ''}` : ''}. Os vigias são ligados em seguida.\n`);
    return { ok: true, protectedCount, failed };
  }

  /**
   * Serviço marcado como protegido com volume FORA do armazenamento
   * replicado (bug antigo) volta a "não protegido". Sem isso o outro nó o
   * tinha como pronto pra assumir e, numa queda, subiria o banco VAZIO.
   */
  async clearFalseProtection(serverId: string, onLog?: LogFn): Promise<string[]> {
    const svcs = await this.prisma.projectService.findMany({
      where: { replicationEnabled: true, application: { serverId } },
      select: { id: true, name: true, application: { select: { slug: true, name: true } }, deployment: { select: { composeRendered: true } } },
    });
    const fixed: string[] = [];
    for (const svc of svcs) {
      const compose = svc.deployment?.composeRendered;
      if (!compose) continue;
      const bound = new Set(boundSubvolumeNames(compose, svc.application.slug));
      if (!serviceVolumeNames(compose, svc.application.slug, svc.name).some((v) => !bound.has(v))) continue;
      await this.prisma.projectService.update({ where: { id: svc.id }, data: { replicationEnabled: false } });
      fixed.push(`${svc.application.name} / ${svc.name}`);
    }
    if (fixed.length) onLog?.(`Corrigido: ${fixed.join(', ')} aparecia(m) como protegido(s) mas os dados nunca foram para a cópia — agora aparece(m) como não protegido(s).\n`);
    return fixed;
  }

  /**
   * Depois de um deploy: com o cluster ligado (e "proteger novos" ativo), o
   * que ainda não está protegido no projeto vai pra cópia na hora — menos o
   * que o usuário desligou de propósito.
   */
  async autoProtectApp(ref: { applicationId?: string; deploymentId?: string }, onLog: LogFn): Promise<void> {
    const settings = await this.prisma.clusterSettings.findUnique({ where: { id: 'default' } });
    if (settings && settings.autoProtect === false) return;
    const applicationId =
      ref.applicationId ??
      (ref.deploymentId ? (await this.prisma.projectDeployment.findUnique({ where: { id: ref.deploymentId }, select: { applicationId: true } }))?.applicationId : undefined);
    if (!applicationId) return;
    const app = await this.prisma.application.findUnique({ where: { id: applicationId }, select: { serverId: true } });
    if (!app) return;
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: app.serverId } });
    if (!mirror || mirror.promotedAt) return;
    const pending = await this.prisma.projectService.findMany({
      where: { applicationId, replicationEnabled: false, replicationOptOut: false },
      select: { id: true, name: true },
    });
    for (const svc of pending) {
      onLog(`\n== Cluster: protegendo "${svc.name}" (cópia no outro servidor) ==\n`);
      try {
        await this.migrateServiceToReplicated(svc.id, onLog);
      } catch (e) {
        onLog(`⚠ "${svc.name}" não foi protegido: ${e instanceof Error ? e.message : String(e)}\n`);
      }
    }
  }

  /**
   * "Proteger tudo deste servidor": liga a replicação em todo serviço do nó
   * que ainda não tem, um por vez (cada um migra os próprios volumes). Uma
   * falha não para os outros — o resumo no fim diz o que ficou de fora.
   */
  async protectAll(serverId: string, onLog: LogFn): Promise<{ ok: true; protectedCount: number; failed: string[] }> {
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: serverId } });
    if (!mirror) throw new BadRequestException('Este servidor ainda não tem para onde copiar — escolha o servidor de cópia (standby) primeiro.');
    const all = await this.prisma.projectService.findMany({
      where: { application: { serverId } },
      select: {
        id: true,
        name: true,
        replicationEnabled: true,
        application: { select: { name: true, slug: true } },
        deployment: { select: { composeRendered: true } },
      },
      orderBy: [{ application: { name: 'asc' } }, { name: 'asc' }],
    });
    // Faltam: os desligados e os "protegidos" com volume fora do
    // armazenamento replicado (bug antigo marcava sem mover os dados).
    const pending = all.filter((svc) => {
      if (!svc.replicationEnabled) return true;
      const compose = svc.deployment?.composeRendered;
      if (!compose) return false;
      const bound = new Set(boundSubvolumeNames(compose, svc.application.slug));
      return serviceVolumeNames(compose, svc.application.slug, svc.name).some((v) => !bound.has(v));
    });
    if (pending.length === 0) {
      onLog('Todos os serviços deste servidor já estão protegidos.\n');
      return { ok: true, protectedCount: 0, failed: [] };
    }
    onLog(`Protegendo ${pending.length} serviço(s)...\n`);
    let protectedCount = 0;
    const failed: string[] = [];
    for (const svc of pending) {
      const label = `${svc.application.name} / ${svc.name}`;
      onLog(`\n== ${label} ==\n`);
      try {
        await this.migrateServiceToReplicated(svc.id, onLog);
        protectedCount++;
      } catch (e) {
        failed.push(label);
        onLog(`✗ ${label}: ${e instanceof Error ? e.message : String(e)}\n`);
      }
    }
    onLog(`\nPronto: ${protectedCount} protegido(s)${failed.length ? `, ${failed.length} com falha (${failed.join(', ')})` : ''}.\n`);
    return { ok: true, protectedCount, failed };
  }

  /**
   * Migra UM serviço já implantado de volumes Docker comuns pra volumes
   * replicados: remove só o container desse serviço, copia cada volume DELE pro
   * subvolume btrfs `@live/<slug>/<vol>`, sobe de novo já com os binds no
   * compose merged, instala o daemon de ciclo e encena o serviço no standby.
   * Idempotente o bastante pra re-tentar.
   */
  async migrateServiceToReplicated(projectServiceId: string, onLog: LogFn): Promise<{ ok: true }> {
    const svc = await this.prisma.projectService.findUnique({
      where: { id: projectServiceId },
      include: {
        application: { select: { id: true, slug: true, serverId: true } },
        deployment: { select: { id: true, composeRendered: true } },
      },
    });
    if (!svc) throw new NotFoundException('Serviço não encontrado');
    const { slug, serverId, id: applicationId } = svc.application;

    // Precondições ANTES de qualquer efeito colateral por SSH.
    if (!svc.deployment?.composeRendered) {
      throw new BadRequestException('Serviço sem docker-compose.yml renderizado — faça um deploy antes de ativar a replicação.');
    }
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: serverId } });
    if (!mirror) {
      throw new BadRequestException('Este servidor não tem replicação configurada — escolha o servidor de standby antes de replicar um serviço.');
    }
    if (mirror.promotedAt) {
      throw new BadRequestException('O standby deste servidor já foi promovido — configure uma nova replicação antes.');
    }

    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server) throw new NotFoundException('Servidor não encontrado');
    const opts = this.toConnectOptions(server);
    const dir = appDir(slug);
    let downtimeStart = 0;
    let physicalBytes = 0;

    // Volumes DESTE serviço (granularidade por serviço) + o nome real de cada
    // um (pra achar o Mountpoint do volume Docker). Fonte: o fragmento da
    // implantação deste serviço, não o cache do merge.
    const wanted = new Set(serviceVolumeNames(svc.deployment.composeRendered, slug, svc.name));
    // Já bindado no subvolume (replicação desligada antes e religada agora):
    // os dados JÁ estão lá — não há volume Docker a migrar.
    const alreadyBound = new Set(boundSubvolumeNames(svc.deployment.composeRendered, slug));
    const volumes = topLevelVolumes(svc.deployment.composeRendered, slug).filter((v) => wanted.has(v.vol) && !alreadyBound.has(v.vol));
    const volumeNames = volumes.map((v) => v.vol);

    // Já marcado como replicado: só segue se ainda tem volume FORA do
    // armazenamento replicado. Um bug antigo marcava o serviço sem mover os
    // dados — ele aparecia "protegido" e o ciclo dizia "sem dados" pra sempre.
    // Repetir com tudo já movido não mexe em nada (o `rsync --delete` de um
    // volume congelado apagaria os dados vivos — por isso a guarda).
    if (svc.replicationEnabled === true) {
      if (volumeNames.length === 0) {
        onLog(`O serviço "${svc.name}" de "${slug}" já está replicado — nada a migrar.\n`);
        await this.installDaemon(serverId, onLog).catch(() => undefined);
        return { ok: true };
      }
      onLog(`O serviço "${svc.name}" aparecia como protegido, mas os dados (${volumeNames.join(', ')}) ainda não estavam no armazenamento replicado — corrigindo agora.\n`);
    }

    if (wanted.size === 0) {
      onLog(`O serviço "${svc.name}" não tem volumes — replicação só encena o container no standby, sem sync de dados.\n`);
    }

    if (volumeNames.length > 0) {
      // Espaço antes de tudo: o armazenamento cresce sozinho se o disco do
      // servidor tiver folga; se não tiver, para aqui sem ter mexido em nada.
      let needBytes = 0;
      for (const { realName } of volumes) {
        const r = await this.ssh.runCommand(opts, volumeSizeCommand(realName), 600_000);
        needBytes += Number(r.stdout.trim().split('\n').pop()) || 0;
      }
      onLog(`Dados a mover: ${formatGb(needBytes)}.\n`);
      const before = await this.ensureCapacity(opts, server.name, needBytes, onLog);
      await this.prepareAppSubvolume(serverId, slug, volumeNames, isDatabaseImage(svc.image));

      // Pré-cópia com o serviço no ar: a parada fica só pra diferença final.
      for (const { vol, realName } of volumes) {
        onLog(`Copiando o volume "${vol}" com o serviço ainda no ar...\n`);
        await this.runAppStep(opts, buildPrecopyVolumeCommand(realName, slug, vol), `pré-copiar o volume "${vol}"`, onLog, 6 * 3_600_000);
      }

      // `rm -sf <serviço>` — só o container deste serviço, os demais do projeto
      // seguem rodando. Container parado segura o volume e o `docker volume rm`
      // da migração falharia.
      const stoppedAt = Date.now();
      onLog(`Parando o serviço "${svc.name}" para a cópia final...\n`);
      await this.runAppStep(opts, `cd ${dir} && sudo docker compose -p ${slug} rm -sf ${svc.name}`, `remover o container de "${svc.name}"`, onLog);
      for (const { vol, realName } of volumes) {
        onLog(`Cópia final do volume "${vol}"...\n`);
        await this.runAppStep(opts, buildMigrateVolumeCommand(realName, slug, vol), `migrar o volume "${vol}"`, onLog, 3_600_000);
      }
      downtimeStart = stoppedAt;
      const after = await this.probeCapacity(opts);
      if (before && after) physicalBytes = Math.max(0, after.fsUsed - before.fsUsed);
    }

    // Só agora o banco muda. O compose que vai pro servidor é SEMPRE o merge
    // dos fragmentos (ver `mergedComposeExcluding`) — reescrever só o cache
    // deixava os fragmentos com volume comum e qualquer recompute revertia.
    await this.prisma.projectService.update({ where: { id: projectServiceId }, data: { replicationEnabled: true, replicationOptOut: false } });
    const deployments = await this.prisma.projectDeployment.findMany({ where: { applicationId } });
    const replicatedCompose = await this.rebuildReplicatedCompose(applicationId, slug, deployments);
    await this.prisma.application.update({ where: { id: applicationId }, data: { composeRendered: replicatedCompose } });

    const write = await this.ssh.writeRemoteFile(opts, `${dir}/docker-compose.yml`, replicatedCompose, '644');
    if (!write.ok) {
      throw new BadRequestException(`Falha ao gravar o compose replicado de "${slug}": ${write.message}`);
    }
    try {
      await this.ensureSecretFiles(applicationId, slug, opts, onLog);
      // Só o serviço que mudou, e só se mudou: `up -d` no projeto inteiro
      // ligava também serviços que estavam parados de propósito.
      if (volumeNames.length > 0) {
        onLog(`Subindo "${svc.name}" nos volumes replicados...\n`);
        await this.runAppStep(opts, `cd ${dir} && sudo docker compose -p ${slug} up -d ${svc.name}`, `subir "${svc.name}"`, onLog, 300_000);
      }
      if (downtimeStart) onLog(`Serviço ficou parado por ${Math.max(1, Math.round((Date.now() - downtimeStart) / 1000))} s.\n`);
    } catch (err) {
      // Sem isto o serviço ficava marcado como replicado e a nova tentativa
      // respondia "já está replicado — nada a migrar". Volume que já foi pro
      // subvolume continua bindado (o compose gravado guarda o bind), então
      // tentar de novo não perde dado.
      await this.prisma.projectService.update({ where: { id: projectServiceId }, data: { replicationEnabled: false } }).catch(() => undefined);
      throw err;
    }

    // Cabe no servidor de cópia? Mede pelo que os dados ocuparam de verdade
    // aqui (já comprimidos); se já estavam aqui de antes, pelo tamanho deles.
    // Não cabendo, o serviço NÃO entra no ciclo — senão a cópia completa
    // falharia por falta de espaço e seria reenviada a cada intervalo.
    const target = await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } });
    const bytesForTarget =
      physicalBytes > 0
        ? physicalBytes
        : wanted.size > 0
          ? Number((await this.ssh.runCommand(opts, `sudo du -sb ${REPL_LIVE_ROOT}/${slug} 2>/dev/null | cut -f1`, 600_000)).stdout.trim()) || 0
          : 0;
    if (target && bytesForTarget > 0) {
      try {
        await this.ensureCapacity(this.toConnectOptions(target), target.name, bytesForTarget, onLog);
      } catch (e) {
        await this.prisma.projectService.update({ where: { id: projectServiceId }, data: { replicationEnabled: false } }).catch(() => undefined);
        await this.installDaemon(serverId).catch(() => undefined);
        throw new BadRequestException(
          `${e instanceof Error ? e.message : String(e)} "${svc.name}" segue no ar normalmente aqui (os dados já estão no armazenamento replicável); ` +
            `quando houver espaço em ${target.name}, proteja de novo — só a cópia começa, sem parar nada.`,
        );
      }
    }

    await this.installDaemon(serverId, onLog);
    const replicatedNames = (
      await this.prisma.projectService.findMany({ where: { applicationId, replicationEnabled: true }, select: { name: true } })
    ).map((s) => s.name);
    onLog('Preparando o serviço no standby...\n');
    await this.stageOnStandby(serverId, slug, replicatedNames, onLog).catch((e) =>
      onLog(
        `Aviso: não deu pra preparar o standby agora (${e instanceof Error ? e.message : String(e)}). ` +
          `O painel tenta de novo sozinho a cada 10 minutos, ou use "Sincronizar agora".\n`,
      ),
    );

    return { ok: true };
  }

  /**
   * Reescreve o `composeRendered` de CADA implantação do projeto pra variante
   * com bind nos subvolumes — mas SÓ nos volumes dos serviços replicados (a
   * granularidade é o serviço). Devolve o merge com os overrides da aba
   * "Avançado" por cima, que é o que `mergedComposeExcluding` produziria.
   */
  private async rebuildReplicatedCompose(
    applicationId: string,
    slug: string,
    deployments: { id: string; composeRendered: string }[],
  ): Promise<string> {
    const replServices = await this.prisma.projectService.findMany({
      where: { applicationId, replicationEnabled: true },
      select: { name: true, deploymentId: true },
    });

    const fragments: string[] = [];
    for (const dep of deployments) {
      // Volumes a bindar NESTE fragmento = união dos volumes dos serviços
      // replicados que vieram desta implantação.
      const names = replServices.filter((s) => s.deploymentId === dep.id).map((s) => s.name);
      const boundVols = Array.from(
        new Set(names.flatMap((n) => serviceVolumeNames(dep.composeRendered, slug, n))),
      );
      const rewritten = rewriteComposeForReplication(dep.composeRendered, boundVols, slug);
      if (rewritten !== dep.composeRendered) {
        await this.prisma.projectDeployment.update({ where: { id: dep.id }, data: { composeRendered: rewritten } });
      }
      fragments.push(rewritten);
    }

    const services = await this.prisma.projectService.findMany({
      where: { applicationId },
      select: { name: true, advancedConfig: true },
    });
    const configs: Record<string, AdvancedServiceConfig | null> = {};
    for (const s of services) configs[s.name] = (s.advancedConfig as AdvancedServiceConfig | null) ?? null;
    return applyAdvancedConfigsToCompose(mergeComposeFragments(fragments), configs);
  }

  // ---- helpers ----

  /**
   * Espera os domínios responderem pelo Traefik do próprio servidor (sem
   * passar pela Cloudflare): qualquer resposta que não seja "sem rota" (o 404
   * do próprio Traefik, corpo "404 page not found" — 404 do app vale) ou "app
   * fora" (502/503/504) conta como de pé. Até 90 s.
   */
  private async waitRouteHealthy(opts: SshConnectOptions, hostnames: string[]): Promise<boolean> {
    const hosts = hostnames.filter((h) => /^[A-Za-z0-9.-]+$/.test(h)).slice(0, 5);
    if (hosts.length === 0) return true;
    const probe = hosts
      .map(
        (h) =>
          `b=$(curl -sk -m 5 -w '\\n%{http_code}' --resolve ${h}:443:127.0.0.1 https://${h}/ 2>/dev/null | tail -c 300); c=$(printf '%s' "$b" | tail -n1); ` +
          `case "$c" in 000|502|503|504) ok=0;; 404) printf '%s' "$b" | grep -q '404 page not found' && ok=0;; esac`,
      )
      .join('; ');
    const cmd = `for i in $(seq 1 30); do ok=1; ${probe}; [ "$ok" = 1 ] && echo VELIX_HEALTHY && exit 0; sleep 3; done; exit 1`;
    const r = await this.ssh.runCommand(opts, cmd, 150_000).catch(() => null);
    return !!r?.stdout.includes('VELIX_HEALTHY');
  }

  private async probeCapacity(opts: SshConnectOptions): Promise<CapacityProbe | null> {
    const r = await this.ssh.runCommand(opts, capacityProbeCommand(), 30_000).catch(() => null);
    return r ? parseCapacityProbe(r.stdout) : null;
  }

  /**
   * Garante espaço pra `needBytes` a mais no armazenamento replicado do
   * servidor — aumenta a imagem btrfs sozinho quando o disco tem folga
   * (antes era fixa em 20 GB e um banco maior simplesmente não cabia). Lança
   * com a conta em GB quando não cabe. Devolve a medição de antes.
   */
  private async ensureCapacity(opts: SshConnectOptions, serverName: string, needBytes: number, onLog: LogFn): Promise<CapacityProbe | null> {
    const probe = await this.probeCapacity(opts);
    if (!probe) {
      onLog(`Aviso: não deu pra medir o espaço do armazenamento replicado em "${serverName}".\n`);
      return null;
    }
    const plan = planCapacity(probe, needBytes);
    if (!plan.ok) {
      throw new BadRequestException(
        `Falta espaço em "${serverName}": os dados ocupam ~${formatGb(needBytes)} e o disco tem ${formatGb(probe.hostAvail)} livres ` +
          `(${formatGb(HOST_RESERVE_BYTES)} ficam sempre de folga). Faltam ${formatGb(plan.missingBytes)} — aumente o disco desse servidor e tente de novo.`,
      );
    }
    if (plan.growToGb) {
      onLog(`Aumentando o armazenamento replicado de "${serverName}" para ${plan.growToGb} GB (sem ocupar nada a mais agora)...\n`);
      const r = await this.ssh.runCommand(opts, buildGrowImageCommand(plan.growToGb), 120_000);
      if (!r.ok) throw new BadRequestException(`Falha ao aumentar o armazenamento em "${serverName}": ${(r.stderr || r.message || '').trim()}`);
    }
    return probe;
  }

  /** Roda o ciclo AGORA (espera terminar) e devolve os erros por subvolume. */
  private async runCycleNow(sourceOpts: SshConnectOptions, onLog?: LogFn): Promise<{ errors: string[] }> {
    const r = await this.ssh.runCommand(
      sourceOpts,
      `sudo systemctl start ${REPL_UNIT}.service; RC=$?; sudo cat ${REPL_MOUNT}/status.json 2>/dev/null; exit $RC`,
      3_600_000,
    );
    const errors: string[] = [];
    try {
      const json = r.stdout.slice(r.stdout.indexOf('{'));
      const parsed = JSON.parse(json.trim());
      const subs: { sub: string; error?: string }[] = Array.isArray(parsed?.subs) ? parsed.subs : [];
      if (subs.length === 0) onLog?.('  (nenhum subvolume no ciclo ainda)\n');
      for (const s of subs) {
        if (s.error) {
          errors.push(`${s.sub}: ${s.error}`);
          onLog?.(`  ✗ ${s.sub}: ${s.error}\n`);
        } else {
          onLog?.(`  ✓ ${s.sub}\n`);
        }
      }
    } catch {
      if (!r.ok) {
        const detail = (r.stderr || r.message || '').trim();
        errors.push(`ciclo de replicação falhou${detail ? ` (${detail})` : ''}`);
        onLog?.(`  ✗ o ciclo de replicação não rodou${detail ? `: ${detail}` : ''} — veja "journalctl -u velix-repl" no primário\n`);
      }
    }
    return { errors };
  }

  /** Ciclo só destes subvolumes, AGORA (o script imprime o resultado). */
  private async runCycleFor(sourceOpts: SshConnectOptions, subs: string[], onLog?: LogFn): Promise<{ errors: string[] }> {
    const r = await this.ssh.runCommand(sourceOpts, `sudo ${CYCLE_SCRIPT_PATH} ${subs.join(' ')}`, 3_600_000);
    const errors: string[] = [];
    try {
      const parsed = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')).trim());
      for (const x of (parsed?.subs ?? []) as { sub: string; error?: string; bytes?: string; secs?: string; note?: string }[]) {
        if (x.error) {
          errors.push(`${x.sub}: ${x.error}`);
          onLog?.(`  ✗ ${x.sub}: ${x.error}\n`);
        } else if (x.note === 'sem-dados') {
          onLog?.(`  ✓ ${x.sub} (sem volume de dados)\n`);
        } else {
          onLog?.(`  ✓ ${x.sub}: ${formatBytes(Number(x.bytes) || 0)} em ${x.secs ?? '?'} s\n`);
        }
      }
    } catch {
      errors.push(`ciclo de replicação falhou${(r.stderr || r.message) ? ` (${(r.stderr || r.message || '').trim()})` : ''}`);
    }
    return { errors };
  }

  private wrapperSteps(): PrepStep[] {
    return [
      { label: 'gravar wrapper de recebimento no destino', command: this.tee(RECEIVE_WRAPPER_PATH, renderReceiveWrapper()) },
      { label: 'permissão do wrapper de recebimento', command: `sudo chmod 755 ${RECEIVE_WRAPPER_PATH}` },
      {
        // Área de staging: `btrfs receive` batiza o subvolume recebido com o
        // basename do snapshot enviado, então cada sub precisa do seu diretório
        // antes do wrapper promover pra @live/<sub>.
        label: 'criar subvolume de recebimento no destino',
        command: `sudo btrfs subvolume show ${REPL_MOUNT}/@recv >/dev/null 2>&1 || sudo btrfs subvolume create ${REPL_MOUNT}/@recv`,
      },
    ];
  }

  /** heredoc com delimitador entre aspas ('EOF') pro shell de escrita NÃO
   * expandir os `$MOUNT`/`$SUB` do script. Termina na linha `EOF` sozinha:
   * qualquer comando depois vai na LINHA SEGUINTE — `EOF && chmod` não fecha
   * o heredoc e a linha inteira ia parar dentro do arquivo (o wrapper do
   * standby terminava em "EOF: command not found" a cada recebimento). */
  private tee(path: string, body: string): string {
    return `cat <<'EOF' | sudo tee ${path} >/dev/null\n${body}\nEOF`;
  }

  private hostOf(server: Pick<Server, 'publicIp' | 'privateIp' | 'hostname'>): string {
    const host = server.publicIp || server.privateIp || server.hostname;
    if (!host) throw new BadRequestException('O servidor de destino não tem IP ou hostname cadastrado');
    return host;
  }

  private async replicatedSubvolumes(source: Server): Promise<string[]> {
    // Replicação é por SERVIÇO: o subvolume replicado é `@live/<slug>` do
    // projeto, incluído no ciclo se o projeto tem PELO MENOS UM serviço com
    // replicationEnabled naquele servidor. Slugs distintos.
    const replicatedServices = await this.prisma.projectService.findMany({
      where: { replicationEnabled: true, application: { serverId: source.id } },
      select: { application: { select: { slug: true } } },
    });
    const slugs = Array.from(new Set(replicatedServices.map((s) => s.application.slug)));
    // Banco do painel sempre na lista: só sai de quem tem a marca de dono (ver
    // ciclo) — o painel rodando no outro nó (queda) reinstalava o ciclo da
    // origem sem ele e a cópia do painel parava.
    return [...slugs, 'velix-postgres'];
  }

  private async replicatedApps(serverId: string) {
    const services = await this.prisma.projectService.findMany({
      where: { application: { serverId } },
      select: { name: true, replicationEnabled: true, application: { select: { id: true, slug: true } } },
    });
    const byApp = new Map<string, { applicationId: string; slug: string; services: string[]; notReplicated: string[] }>();
    for (const s of services) {
      const cur = byApp.get(s.application.id) ?? {
        applicationId: s.application.id,
        slug: s.application.slug,
        services: [],
        notReplicated: [],
      };
      (s.replicationEnabled ? cur.services : cur.notReplicated).push(s.name);
      byApp.set(s.application.id, cur);
    }
    return Array.from(byApp.values()).filter((a) => a.services.length > 0);
  }

  private async appsSummary(serverId: string, onlyReplicatedApps: boolean): Promise<MirrorAppSummary[]> {
    const apps = await this.prisma.application.findMany({
      where: { serverId },
      select: { id: true, name: true, slug: true, services: { select: { name: true, replicationEnabled: true } } },
      orderBy: { name: 'asc' },
    });
    return (apps ?? [])
      .map((a) => ({
        applicationId: a.id,
        name: a.name,
        slug: a.slug,
        services: (a.services ?? []).map((s) => ({ name: s.name, replicated: s.replicationEnabled })),
      }))
      .filter((a) => a.services.length > 0 && (!onlyReplicatedApps || a.services.some((s) => s.replicated)));
  }

  private async imageIds(opts: SshConnectOptions, images: string[]): Promise<Record<string, string>> {
    if (images.length === 0) return {};
    const cmd = images.map((i) => `echo "${i}=$(sudo docker image inspect -f '{{.Id}}' ${i} 2>/dev/null)"`).join('; ');
    const r = await this.ssh.runCommand(opts, cmd, 60_000);
    const out: Record<string, string> = {};
    for (const line of (r.stdout ?? '').split('\n')) {
      const idx = line.lastIndexOf('=');
      if (idx <= 0) continue;
      const id = line.slice(idx + 1).trim();
      if (id) out[line.slice(0, idx)] = id;
    }
    return out;
  }

  private async upsertARecord(
    hostname: string,
    ip: string,
    proxied: boolean,
    zoneId: string | null,
    recordId: string | null,
  ): Promise<{ zoneId: string; recordId: string }> {
    const cf = this.cloudflare!;
    if (zoneId && recordId) {
      try {
        const rec = await cf.updateRecord(zoneId, recordId, { content: ip, proxied });
        return { zoneId, recordId: rec.id };
      } catch {
        // registro apagado/recriado fora do painel — cai pra busca por nome
      }
    }
    const zones = await cf.listZones();
    const zone = zones
      .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (!zone) throw new Error(`nenhuma zona Cloudflare encontrada para ${hostname}`);
    const records = await cf.listRecords(zone.id);
    const existing = records.find((r) => r.name === hostname && r.type === 'A');
    const rec = existing
      ? await cf.updateRecord(zone.id, existing.id, { content: ip, proxied })
      : await cf.createRecord(zone.id, { type: 'A', name: hostname, content: ip, proxied });
    return { zoneId: zone.id, recordId: rec.id };
  }

  private async loadMirror(sourceServerId: string) {
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
    if (!mirror) throw new NotFoundException('Este servidor não tem replicação configurada');
    const [source, target] = await Promise.all([
      this.prisma.server.findUnique({ where: { id: sourceServerId } }),
      this.prisma.server.findUnique({ where: { id: mirror.targetServerId } }),
    ]);
    if (!source || !target) throw new NotFoundException('Servidor de origem ou destino não encontrado');
    return { mirror, source, target };
  }

  private async exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(key)) {
      throw new BadRequestException('Já existe uma operação de replicação em andamento neste servidor — aguarde ela terminar.');
    }
    this.busy.add(key);
    try {
      return await fn();
    } finally {
      this.busy.delete(key);
    }
  }

  /** Depois de mexer no Postgres do PRÓPRIO painel, espera ele aceitar
   * conexão de novo antes de gravar status — senão o update cai no vazio. */
  private async waitForPanelDb(attempts = 30): Promise<void> {
    if (typeof (this.prisma as { $queryRaw?: unknown }).$queryRaw !== 'function') return;
    for (let i = 0; i < attempts; i++) {
      try {
        await this.prisma.$queryRaw`SELECT 1`;
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  /** Roda um passo do fluxo de migração por SSH; em falha lança PT-BR. */
  private async runAppStep(
    opts: SshConnectOptions,
    command: string,
    label: string,
    onLog: LogFn,
    timeoutMs = 120_000,
  ) {
    const r = await this.ssh.runCommand(opts, command, timeoutMs, (c: string) => onLog(c));
    if (!r.ok) {
      throw new BadRequestException(`Falha ao ${label}: ${r.stderr || r.message || `código ${r.code}`}`);
    }
    return r;
  }

  /** Roda um passo por SSH; em falha marca o espelho como ERROR e lança. */
  private async runOrFail(
    connOpts: SshConnectOptions,
    step: PrepStep,
    sourceServerId: string,
    onLog?: LogFn,
    markError = true,
  ) {
    onLog?.(`▸ ${step.label}\n`);
    const r = await this.ssh.runCommand(connOpts, step.command, 300_000, onLog && ((c: string) => onLog(c)));
    if (!r.ok) {
      const detail = (r.stderr || r.stdout || r.message || `código ${r.code}`).trim();
      if (markError) {
        await this.prisma.serverMirror.update({
          where: { sourceServerId },
          data: { status: 'ERROR', lastSyncError: `${step.label}: ${detail}` },
        });
      }
      throw new BadRequestException(`Falha na replicação (${step.label}): ${detail}`);
    }
    return r;
  }

  // ponytail: helper duplicado de servers.service; extrair pra ssh/ se incomodar.
  toConnectOptions(server: Server): SshConnectOptions {
    try {
      return buildConnectOptions(server);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Falha ao montar credenciais SSH');
    }
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
}

/**
 * No STANDBY: se o volume `realName` existe e NÃO é o bind pro subvolume,
 * remove os containers que o usam (estão parados — é o standby), move os dados
 * dele pra `/var/lib/velix/standby-old/` e remove o volume vazio. Recusa se
 * este servidor for o dono do projeto (marca `.own-`).
 */
export function staleStandbyVolumeCommand(realName: string, device: string, slug: string, dir: string, svcArgs: string): string {
  return [
    'set -e',
    // existência pela lista (o `inspect` de um volume que não existe ainda
    // escreve algo na saída e não serve de teste)
    `sudo docker volume ls -q | grep -qxF ${realName} || exit 0`,
    `D=$(sudo docker volume inspect -f '{{.Options.device}}' ${realName})`,
    `[ "$D" = "${device}" ] && exit 0`,
    `sudo test -e ${REPL_MOUNT}/.own-${slug} && { echo "${slug} é deste servidor — volume não mexido"; exit 1; }`,
    `RUN=$(sudo docker ps -q --filter volume=${realName})`,
    `[ -z "$RUN" ] || { echo "o volume ${realName} está em uso por um container rodando — não mexido"; exit 1; }`,
    `(cd ${dir} 2>/dev/null && sudo docker compose -p ${slug} rm -f ${svcArgs} >/dev/null 2>&1) || true`,
    `sudo docker ps -aq --filter volume=${realName} | xargs -r sudo docker rm -f >/dev/null`,
    `SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' ${realName})`,
    `DST=/var/lib/velix/standby-old/${realName}-$(date -u +%Y%m%dT%H%M%SZ)`,
    'sudo mkdir -p /var/lib/velix/standby-old',
    'sudo mv "$SRC" "$DST"',
    `sudo docker volume rm ${realName} >/dev/null`,
    `echo "volume antigo ${realName} guardado em $DST e trocado pela cópia replicada"`,
  ].join('\n');
}

/** Imagens dos serviços pedidos num compose renderizado. */
export function composeImages(composeYaml: string, serviceNames: string[]): string[] {
  try {
    const doc = yaml.load(composeYaml) as { services?: Record<string, { image?: unknown }> } | undefined;
    const out = new Set<string>();
    for (const name of serviceNames) {
      const image = doc?.services?.[name]?.image;
      // nome de imagem vira argumento de shell — só aceita o formato de referência do Docker
      if (typeof image === 'string' && /^[A-Za-z0-9][A-Za-z0-9._\/:@-]*$/.test(image)) out.add(image);
    }
    return Array.from(out);
  } catch {
    return [];
  }
}

/**
 * Linha restrita da chave de replicação no authorized_keys do usuário que
 * roda o comando. REESCREVE em vez de "só acrescenta se a chave não estiver
 * lá": num standby provisionado pela versão anterior a chave já casa, então o
 * `||` pulava a instalação e a linha ANTIGA (com `eval "$SSH_ORIGINAL_COMMAND"`,
 * que dá shell root) sobrevivia pra sempre. Rodar duas vezes deixa uma linha só.
 */
export function replKeyInstallCommand(pub: string): string {
  return [
    'mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys',
    // grep -v sai 1 quando NADA sobra (arquivo só tinha a nossa linha) — isso
    // é sucesso aqui. Só código >= 2 é erro de verdade, e aí não mexe no
    // arquivo pra não apagar chave de terceiro.
    `grep -vF ${shellSingleQuote(pub)} ~/.ssh/authorized_keys > ~/.ssh/authorized_keys.velix-tmp; [ $? -le 1 ] || { rm -f ~/.ssh/authorized_keys.velix-tmp; echo 'falha ao ler authorized_keys'; exit 1; }`,
    'mv ~/.ssh/authorized_keys.velix-tmp ~/.ssh/authorized_keys',
    'chmod 600 ~/.ssh/authorized_keys',
    `echo ${shellSingleQuote(restrictedAuthorizedKeysLine(pub))} >> ~/.ssh/authorized_keys`,
  ].join('\n');
}

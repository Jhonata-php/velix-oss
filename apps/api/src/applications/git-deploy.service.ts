import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { ServersService } from '../servers/servers.service';
import { TraefikService } from '../traefik/traefik.service';
import { GitAccountsService } from '../git-accounts/git-accounts.service';
import { ReplicationService } from '../replication/replication.service';
import { boundSubvolumeNames } from './replication-volumes.util';
import { randomBytes } from 'crypto';
import { encryptCredential, decryptCredential } from '../ssh/crypto.util';
import { PROXY_NETWORK } from '../traefik/traefik.util';
import { commitBuildFlag, stampCommitCommand } from './commit-stamp.util';
import {
  STABLE_WINDOW_MS,
  STABLE_MAX_WAIT_MS,
  STABLE_POLL_MS,
  stabilityInspectCommand,
  parseStabilitySamples,
  evaluateStability,
  containerLogTailCommand,
  unstableDeployMessage,
} from './deploy-stability.util';
import { appDir, allContainersUp, uniqueServiceName, mergeComposeFragments, applyAdvancedConfigsToCompose, type AdvancedServiceConfig } from './applications.util';
import {
  validateRepoUrl,
  validateGitRef,
  validateDockerfilePath,
  cloneUrlWithToken,
  redactToken,
  renderGitCompose,
  validateEnvKey,
  validateVolumeName,
  validateContainerPath,
  decideRedeployAction,
  parseGitComposeMeta,
  parseGitHubOwnerRepo,
  type BuildMethod,
} from './git-source.util';

type LogFn = (line: string) => void;

type RedeployMeta = {
  trigger?: 'manual' | 'webhook' | 'rollback' | 'auto-heal';
  triggeredByUserId?: string;
  noCache?: boolean;
  /** Rollback: implanta exatamente este commit em vez da ponta do branch. */
  commitSha?: string;
};

/** Tag por commit — `velix/app-web:latest` → `velix/app-web:sha-ab12cd3`. É o
 * que deixa o rollback instantâneo enquanto a imagem antiga existir. */
export function shaImageTag(image: string, sha: string): string {
  const repo = image.replace(/:[^/:]+$/, '');
  return `${repo}:sha-${sha.slice(0, 12)}`;
}

interface DeploySlot {
  /** Marcado por um deploy manual que chega enquanto este roda — o run atual
   * é gravado como SUPERSEDED e não mexe mais no status da app. */
  superseded: boolean;
  /** Corta o build/fetch/up em andamento (fecha a conexão SSH). */
  abort: AbortController;
  /** O pedido mais recente que chegou enquanto este rodava (só um). */
  pending?: { deploymentId: string; meta?: RedeployMeta };
}

const HOSTNAME_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export interface DeployFromGitInput {
  repoUrl: string;
  gitRef?: string;
  buildMethod: BuildMethod;
  dockerfilePath?: string;
  token?: string;
  /** Conta salva em Configurações — alternativa a digitar o token aqui. */
  gitAccountId?: string;
  autoDeploy?: boolean;
  port: number;
  env?: Record<string, string>;
  volumes?: { name: string; containerPath: string }[];
  domain?: { hostname: string; createDnsRecord?: boolean };
}

/**
 * Implantação a partir do código do usuário, em vez de um manifesto curado,
 * dentro de um projeto já existente.
 *
 * A diferença mora só no começo: em vez de puxar uma imagem de registro, o
 * servidor clona o repositório e constrói a imagem ali mesmo. Do compose em
 * diante o caminho é o mesmo do catálogo — inclusive Traefik, domínio e o
 * merge com as outras implantações do projeto (`mergeComposeFragments`).
 *
 * Construir código arbitrário é uma superfície diferente da do catálogo: um
 * Dockerfile roda o que quiser durante o build, com o Docker do servidor de
 * destino. Isso é inerente ao recurso (é o que "implantar meu projeto"
 * significa), e a defesa está em não deixar a *entrada* virar execução: URL só
 * https de forjas conhecidas, ref e caminho validados por lista de caracteres,
 * e nada disso interpolado sem passar por essa checagem — ver git-source.util.
 */
@Injectable()
export class GitDeployService implements OnModuleInit {
  private readonly logger = new Logger(GitDeployService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly servers: ServersService,
    private readonly traefik: TraefikService,
    private readonly gitAccounts: GitAccountsService,
    private readonly replication: ReplicationService,
  ) {}

  /**
   * Um redeploy em andamento por projeto, no máximo. Chave = applicationId.
   * `pending` guarda só o MAIS RECENTE pedido que chegou enquanto o atual
   * rodava — pushes seguidos colapsam num só, que ao rodar busca o HEAD do
   * branch e cobre todos de uma vez. `superseded`/`abort` são acionados pelo
   * deploy manual ("substituir na hora"): marca o run atual como substituído e
   * corta o build em andamento.
   *
   * ponytail: mapa em memória do processo — funciona porque o `velix-api` é
   * uma instância só. Se um dia rodar mais de uma, isto vira um lock no banco.
   */
  private deploySlots = new Map<string, DeploySlot>();

  private async getApplication(applicationId: string) {
    const app = await this.prisma.application.findUnique({ where: { id: applicationId } });
    if (!app) throw new NotFoundException('Projeto não encontrado');
    return app;
  }

  private async mergedComposeExcluding(applicationId: string, excludeDeploymentId?: string) {
    const deployments = await this.prisma.projectDeployment.findMany({
      where: { applicationId, ...(excludeDeploymentId ? { id: { not: excludeDeploymentId } } : {}) },
    });
    const merged = mergeComposeFragments(deployments.map((d) => d.composeRendered));

    // Overrides da aba "Avançado" (init/comando/caps/sysctls) — sem isso, todo
    // deploy/redeploy via Git apagaria de volta a configuração avançada que o
    // usuário salvou, já que ela não mora em `composeRendered` (ver
    // ApplicationsService.setAdvancedConfig, que é quem grava/aplica na hora).
    const services = await this.prisma.projectService.findMany({ where: { applicationId }, select: { name: true, advancedConfig: true } });
    const configs: Record<string, AdvancedServiceConfig | null> = {};
    for (const s of services) configs[s.name] = (s.advancedConfig as AdvancedServiceConfig | null) ?? null;
    return applyAdvancedConfigsToCompose(merged, configs);
  }

  /** Grava o commit na imagem (ENV SOURCE_COMMIT) — ver commit-stamp.util.
   * Best-effort: se falhar, o deploy segue, só sem a variável. */
  private async stampCommit(options: SshConnectOptions, image: string, sha: string | null | undefined, log?: LogFn) {
    const cmd = stampCommitCommand(image, sha);
    if (!cmd) return;
    const r = await this.ssh.runCommand(options, cmd, 120_000).catch(() => null);
    if (r?.ok) log?.(`Commit ${sha!.slice(0, 7)} gravado na imagem (SOURCE_COMMIT).\n`);
    else log?.('Aviso: não deu pra gravar o commit na imagem (SOURCE_COMMIT) — o serviço sobe normalmente.\n');
  }

  private async waitForContainer(options: SshConnectOptions, name: string, onLog?: LogFn, attempts = 20, delayMs = 3000) {
    for (let i = 0; i < attempts; i++) {
      const check = await this.ssh.runCommand(options, "sudo docker ps --format '{{.Names}}|{{.Status}}'", 15_000);
      if (allContainersUp(check.stdout, [name])) return true;
      onLog?.(`Ainda subindo... (tentativa ${i + 1}/${attempts})\n`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return false;
  }

  /**
   * Depois do "Up", confirma que o container fica de pé — sem reiniciar por
   * {@link STABLE_WINDOW_MS} e healthy se tiver healthcheck. Lança com as
   * últimas linhas do log quando cai, pro histórico não registrar sucesso de
   * um container em loop de reinício. `cancelled` corta a espera (deploy
   * substituído por um mais novo).
   */
  private async confirmStable(options: SshConnectOptions, container: string, onLog?: LogFn, cancelled?: () => boolean) {
    onLog?.(`Conferindo se o container fica de pé (${STABLE_WINDOW_MS / 1000}s sem reiniciar)...\n`);
    const sample = async () => {
      const r = await this.ssh.runCommand(options, stabilityInspectCommand([container]), 15_000).catch(() => null);
      // falha de SSH não é container caído — pula a amostra
      return r?.ok ? parseStabilitySamples(r.stdout) : null;
    };
    const baseline = (await sample()) ?? new Map();
    const start = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, STABLE_POLL_MS));
      if (cancelled?.()) return;
      const elapsed = Date.now() - start;
      const current = await sample();
      if (!current && elapsed < STABLE_MAX_WAIT_MS) continue;
      const verdict = evaluateStability(baseline, current ?? new Map(), [container], elapsed);
      if (verdict.state === 'stable') {
        onLog?.('Container estável.\n');
        return;
      }
      const failure =
        verdict.state === 'unstable'
          ? verdict
          : elapsed >= STABLE_MAX_WAIT_MS
            ? { container, reason: 'o healthcheck não ficou saudável a tempo' }
            : null;
      if (failure) {
        const logs = await this.ssh.runCommand(options, containerLogTailCommand(container), 15_000).catch(() => null);
        throw new Error(unstableDeployMessage(failure, logs?.stdout ?? ''));
      }
    }
  }

  /** Melhor esforço: se o log de commit falhar por qualquer motivo, o deploy segue sem essa informação. */
  private async getCommitInfo(options: SshConnectOptions, repoDir: string): Promise<{ sha?: string; message?: string }> {
    const result = await this.ssh.runCommand(options, `cd ${repoDir} && git log -1 --pretty=format:%H%n%s`, 15_000);
    if (!result.ok || !result.stdout.trim()) return {};
    const [sha, ...rest] = result.stdout.split('\n');
    return { sha: sha?.trim() || undefined, message: rest.join('\n').trim() || undefined };
  }

  /**
   * Quem fecha a linha do run é o próprio deploy, em memória — se a API
   * reiniciar no meio (ex.: atualização do Velix), nada mais fecha e o run
   * fica "em andamento" pra sempre (e o projeto em DEPLOYING). Na subida,
   * todo RUNNING é órfão (a API é um processo só); depois, o cron pega os que
   * passaram do tempo máximo possível (clone 10min + build 30min + up 10min).
   */
  async onModuleInit() {
    await this.closeOrphanRuns(new Date(), 'A API foi reiniciada durante o deploy — rode o deploy de novo.');
  }

  @Cron('*/10 * * * *')
  async sweepStuckRuns() {
    await this.closeOrphanRuns(new Date(Date.now() - 90 * 60_000), 'O deploy passou do tempo limite sem terminar — rode o deploy de novo.');
  }

  private async closeOrphanRuns(startedBefore: Date, error: string) {
    try {
      const runs = await this.prisma.projectDeploymentRun.findMany({
        where: { status: 'RUNNING', startedAt: { lt: startedBefore } },
        select: { id: true, applicationId: true, deploymentId: true },
      });
      for (const run of runs) {
        await this.prisma.projectDeploymentRun.update({ where: { id: run.id }, data: { status: 'ERROR', error, finishedAt: new Date() } });
        if (run.deploymentId) {
          await this.prisma.projectService.updateMany({ where: { deploymentId: run.deploymentId, status: 'DEPLOYING' }, data: { status: 'ERROR' } });
        }
        // Só derruba o projeto se não sobrou outro run vivo nele.
        const stillRunning = await this.prisma.projectDeploymentRun.count({ where: { applicationId: run.applicationId, status: 'RUNNING' } });
        if (stillRunning === 0) {
          await this.prisma.application.updateMany({ where: { id: run.applicationId, status: 'DEPLOYING' }, data: { status: 'ERROR', lastError: error } });
        }
      }
      if (runs.length > 0) this.logger.warn(`${runs.length} deploy(s) preso(s) marcados como erro`);
    } catch (err) {
      this.logger.warn(`Falha ao limpar deploys presos: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Cria a linha de histórico "em andamento" — atualizada por {@link finishDeploymentRun} quando o deploy termina. */
  async startDeploymentRun(
    applicationId: string,
    opts: { deploymentId?: string; trigger: 'manual' | 'webhook' | 'rollback' | 'auto-heal'; triggeredByUserId?: string },
  ) {
    return this.prisma.projectDeploymentRun.create({
      data: {
        applicationId,
        deploymentId: opts.deploymentId ?? null,
        trigger: opts.trigger,
        triggeredByUserId: opts.triggeredByUserId ?? null,
      },
    });
  }

  /** Log parcial gravado em quanto o deploy roda — sem isso, quem abre o
   * modal de log depois de já ter começado (ex.: veio do toast global de
   * "deploy em andamento" disparado por outra pessoa ou por um webhook) só
   * via nada até o run terminar. Best-effort: uma falha aqui não deve
   * derrubar o deploy em si. */
  async updateDeploymentRunLog(runId: string, log: string) {
    await this.prisma.projectDeploymentRun.update({ where: { id: runId }, data: { log } }).catch(() => {});
  }

  /**
   * Fecha o run como SUPERSEDED: um deploy manual chegou e cortou este. NÃO
   * mexe no status da app nem do serviço — o deploy que vem por cima resolve.
   */
  private async finishAsSuperseded(
    runId: string,
    logFlush: NodeJS.Timeout,
    logBuffer: string[],
    commit: { sha?: string; message?: string },
    log: LogFn,
  ) {
    clearInterval(logFlush);
    log('Deploy substituído por um mais recente.\n');
    await this.prisma.projectDeploymentRun
      .update({
        where: { id: runId },
        data: {
          status: 'SUPERSEDED',
          commitSha: commit.sha ?? null,
          commitMessage: commit.message ?? null,
          log: logBuffer.join(''),
          finishedAt: new Date(),
        },
      })
      .catch(() => {});
    return { ok: true, superseded: true };
  }

  async finishDeploymentRun(
    runId: string,
    result: { ok: boolean; error?: string; commitSha?: string; commitMessage?: string; log?: string },
  ) {
    await this.prisma.projectDeploymentRun.update({
      where: { id: runId },
      data: {
        status: result.ok ? 'SUCCESS' : 'ERROR',
        error: result.error ?? null,
        commitSha: result.commitSha ?? null,
        commitMessage: result.commitMessage ?? null,
        log: result.log ?? null,
        finishedAt: new Date(),
      },
    });
  }

  /** Nixpacks não vem com o Docker — instalado sob demanda, só quando escolhido. */
  private async ensureNixpacks(options: SshConnectOptions, onLog?: LogFn) {
    const check = await this.ssh.runCommand(options, 'command -v nixpacks', 15_000);
    if (check.ok && check.stdout.trim()) {
      onLog?.('Nixpacks já instalado.\n');
      return;
    }
    onLog?.('Instalando o Nixpacks no servidor...\n');
    const install = await this.ssh.runCommand(
      options,
      'curl -sSL https://nixpacks.com/install.sh | sudo bash',
      300_000,
      onLog && ((chunk) => onLog(chunk)),
    );
    if (!install.ok) throw new Error('Falha ao instalar o Nixpacks no servidor');
  }

  async deploy(
    applicationId: string,
    dto: DeployFromGitInput,
    onLog?: LogFn,
    meta?: { trigger?: 'manual' | 'webhook'; triggeredByUserId?: string },
  ) {
    const app = await this.getApplication(applicationId);
    const { server, options } = await this.servers.getServerWithConnectOptions(app.serverId);
    if (!server.dockerInstalled) {
      throw new BadRequestException('Instale o Docker neste servidor antes de implantar serviços');
    }

    const repo = validateRepoUrl(dto.repoUrl ?? '');
    if (!repo.ok) throw new BadRequestException(repo.error);

    const gitRef = (dto.gitRef ?? 'main').trim() || 'main';
    if (!validateGitRef(gitRef)) throw new BadRequestException('Branch, tag ou commit inválido');

    if (dto.buildMethod !== 'dockerfile' && dto.buildMethod !== 'nixpacks') {
      throw new BadRequestException('Método de build inválido');
    }
    const dockerfilePath = (dto.dockerfilePath ?? 'Dockerfile').trim() || 'Dockerfile';
    if (dto.buildMethod === 'dockerfile' && !validateDockerfilePath(dockerfilePath)) {
      throw new BadRequestException('Caminho do Dockerfile inválido');
    }

    const port = Number(dto.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new BadRequestException('Informe a porta que o serviço escuta dentro do container');
    }

    for (const v of dto.volumes ?? []) {
      if (!validateVolumeName(v.name)) {
        throw new BadRequestException(
          `Nome de volume inválido: "${v.name}". Use letras, números, ponto, hífen ou sublinhado (até 63 caracteres).`,
        );
      }
    }

    if (dto.domain) {
      if (!server.traefikInstalled) {
        throw new BadRequestException('Instale o Traefik neste servidor antes de associar um domínio');
      }
      if (!HOSTNAME_PATTERN.test(dto.domain.hostname)) {
        throw new BadRequestException('Domínio inválido (ex.: app.seudominio.com)');
      }
    }

    // Conta salva tem precedência sobre token avulso: se o usuário escolheu uma,
    // é ela que ele espera que seja usada.
    const token = dto.gitAccountId ? await this.gitAccounts.resolveToken(dto.gitAccountId) : dto.token;

    const slug = app.slug;
    const dir = appDir(slug);
    const repoDir = `${dir}/repo`;
    const existingNames = (await this.prisma.projectService.findMany({ where: { applicationId }, select: { name: true } })).map(
      (s) => s.name,
    );
    const repoBase = repo.url.replace(/\.git$/, '').split('/').filter(Boolean).pop() || 'app';
    const serviceName = uniqueServiceName(repoBase, existingNames);
    const image = `velix/${slug}-${serviceName}:latest`;
    const container = `${slug}_${serviceName}`;
    const volumes = dto.volumes ?? [];
    const env = dto.env ?? {};

    const deploymentCompose = renderGitCompose({
      slug, serviceName, image, port, env, volumes, proxyNetwork: PROXY_NETWORK,
    });
    const volumeNames = volumes.map((v) => v.name);

    // Toda linha de log passa por aqui: o token vai embutido na URL de clone e
    // o git costuma ecoá-la em mensagens de erro. Também acumulada em
    // logBuffer pra virar o log gravado no histórico de implantação.
    const logBuffer: string[] = [];
    const log: LogFn = (line: string) => {
      const clean = redactToken(line, token);
      logBuffer.push(clean);
      onLog?.(clean);
    };

    const deployment = await this.prisma.projectDeployment.create({
      data: {
        applicationId,
        sourceType: 'git',
        repoUrl: repo.url,
        gitRef,
        buildMethod: dto.buildMethod,
        dockerfilePath: dto.buildMethod === 'dockerfile' ? dockerfilePath : null,
        gitAccountId: dto.gitAccountId ?? null,
        repoTokenEnc: !dto.gitAccountId && dto.token?.trim() ? encryptCredential(dto.token.trim()) : null,
        autoDeploy: dto.autoDeploy ?? false,
        // 32 bytes de aleatoriedade: é o que autentica o webhook, então precisa
        // ser impossível de adivinhar. Gerado sempre — ligar o autodeploy depois
        // não deve exigir reimplantar.
        webhookSecret: randomBytes(24).toString('base64url'),
        composeRendered: deploymentCompose,
        variablesJson: Object.keys(env).length > 0 ? JSON.stringify(env) : null,
        services: {
          create: [{ applicationId, name: serviceName, image, containerName: container, required: true, status: 'DEPLOYING' }],
        },
      },
    });

    const mergedCompose = await this.mergedComposeExcluding(applicationId);
    await this.prisma.application.update({ where: { id: applicationId }, data: { status: 'DEPLOYING', composeRendered: mergedCompose } });

    const run = await this.startDeploymentRun(applicationId, {
      deploymentId: deployment.id,
      trigger: meta?.trigger ?? 'manual',
      triggeredByUserId: meta?.triggeredByUserId,
    });
    // Grava o log parcial periodicamente — sem isso, quem abre o modal de
    // log depois de já ter começado (veio do toast global de "deploy em
    // andamento", disparado por outra pessoa ou por um webhook) só vê algo
    // quando o run termina. 2s: frequente o bastante pra parecer "ao vivo"
    // sem virar um UPDATE a cada linha de build.
    const logFlush = setInterval(() => this.updateDeploymentRunLog(run.id, logBuffer.join('')), 2_000);
    let commitSha: string | undefined;
    let commitMessage: string | undefined;

    try {
      log?.(`Preparando ${dir}...\n`);
      const mkdir = await this.ssh.runCommand(options, `sudo rm -rf ${repoDir} && sudo mkdir -p ${dir}`, 30_000);
      if (!mkdir.ok) throw new Error(`Falha ao criar diretório: ${mkdir.stderr || mkdir.message}`);

      log?.(`Clonando ${repo.url} (${gitRef})...\n`);
      const cloneUrl = cloneUrlWithToken(repo.url, token);
      // --depth 1: só o estado do ref pedido. Histórico completo não serve pra
      // nada aqui e em repositório grande é a diferença entre segundos e minutos.
      const clone = await this.ssh.runCommand(
        options,
        `sudo git clone --depth 1 --branch '${gitRef}' '${cloneUrl}' ${repoDir}`,
        600_000,
        log && ((chunk) => log(chunk)),
      );
      if (!clone.ok) {
        throw new Error(
          'Falha ao clonar o repositório. Confira a URL, a branch e — se for privado — o token de acesso.',
        );
      }

      const commit = await this.getCommitInfo(options, repoDir);
      commitSha = commit.sha;
      commitMessage = commit.message;

      if (dto.buildMethod === 'dockerfile') {
        const check = await this.ssh.runCommand(options, `sudo test -f ${repoDir}/${dockerfilePath} && echo yes`, 15_000);
        if (!check.stdout.includes('yes')) {
          throw new Error(`O repositório não tem "${dockerfilePath}". Aponte o caminho certo ou use o Nixpacks.`);
        }
        log?.(`Construindo a imagem com ${dockerfilePath}...\n`);
        const build = await this.ssh.runCommand(
          options,
          `cd ${repoDir} && sudo docker build -f ${dockerfilePath}${commitBuildFlag(commitSha, 'dockerfile')} -t ${image} .`,
          1_800_000,
          log && ((chunk) => log(chunk)),
        );
        if (!build.ok) throw new Error('Falha ao construir a imagem — veja o log do build acima.');
      } else {
        await this.ensureNixpacks(options, log);
        log?.('Construindo a imagem com o Nixpacks (detecção automática de linguagem)...\n');
        const build = await this.ssh.runCommand(
          options,
          `cd ${repoDir} && sudo nixpacks build . --name ${image}${commitBuildFlag(commitSha, 'nixpacks')}`,
          1_800_000,
          log && ((chunk) => log(chunk)),
        );
        if (!build.ok) throw new Error('Falha ao construir com o Nixpacks — veja o log acima.');
      }
      await this.stampCommit(options, image, commitSha, log);

      log?.('Gravando docker-compose.yml...\n');
      const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
      if (!write.ok) throw new Error(write.message);

      log?.(`Garantindo rede ${PROXY_NETWORK}...\n`);
      await this.ssh.runCommand(options, `sudo docker network create ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);

      // Serviço novo nasce sem replicação — ligar é por serviço, depois, via o
      // toggle. Redeploys preservam o bind porque `mergedComposeExcluding` lê o
      // fragmento já reescrito e persistido por `migrateServiceToReplicated`.
      log?.('Subindo o serviço...\n');
      const up = await this.ssh.runCommand(
        options,
        `cd ${dir} && sudo docker compose -p ${slug} up -d`,
        600_000,
        log && ((chunk) => log(chunk)),
      );
      if (!up.ok) throw new Error(up.stdout + up.stderr || 'Falha ao subir o container');

      log?.('Aguardando o container ficar de pé...\n');
      const running = await this.waitForContainer(options, container, log);
      if (!running) throw new Error('O container não ficou de pé a tempo — confira o log do serviço.');
      await this.confirmStable(options, container, log);

      let domain = null;
      if (dto.domain) {
        log?.(`Associando domínio ${dto.domain.hostname}...\n`);
        // createApplicationDomain (e não createDomain): a rota aponta pro nome
        // do container na rede do proxy, não pra uma porta solta no host — o
        // serviço não publica porta nenhuma, só se expõe na rede interna.
        domain = await this.traefik.createApplicationDomain(app.serverId, applicationId, {
          hostname: dto.domain.hostname,
          serviceName,
          containerName: container,
          containerPort: port,
          createDnsRecord: dto.domain.createDnsRecord,
        });
      }

      await this.prisma.application.update({
        where: { id: applicationId },
        data: { status: 'RUNNING', containerNames: [...app.containerNames, container], lastError: null },
      });
      await this.prisma.projectService.updateMany({ where: { deploymentId: deployment.id }, data: { status: 'RUNNING' } });

      log?.('Serviço implantado com sucesso.\n');
      clearInterval(logFlush);
      await this.finishDeploymentRun(run.id, { ok: true, commitSha, commitMessage, log: logBuffer.join('') });
      return { ok: true, applicationId, deploymentId: deployment.id, domain, commitSha, commitMessage };
    } catch (err) {
      clearInterval(logFlush);
      const message = redactToken(err instanceof Error ? err.message : 'Falha na implantação', token);
      await this.prisma.application.update({ where: { id: applicationId }, data: { status: 'ERROR', lastError: message.slice(0, 500) } });
      await this.prisma.projectService.updateMany({ where: { deploymentId: deployment.id }, data: { status: 'ERROR' } });
      await this.finishDeploymentRun(run.id, { ok: false, error: message, commitSha, commitMessage, log: logBuffer.join('') });
      return { ok: false, applicationId, deploymentId: deployment.id, error: message, commitSha, commitMessage };
    }
  }

  /** Estado do autodeploy + a URL que o usuário cola na forja (só quando a
   * criação automática não rolou — ver tryCreateGitHubWebhook). */
  async getAutoDeploy(deploymentId: string) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') throw new BadRequestException('Este serviço não veio de um repositório');

    // A base vem do WEB_ORIGIN porque é o endereço por onde a forja alcança o
    // painel — o container não sabe sozinho como é visto de fora.
    const base = (process.env.WEB_ORIGIN ?? '').replace(/\/$/, '');

    // Conta GitHub App nunca tem githubWebhookId (não existe webhook clássico
    // pra ela — ver tryCreateGitHubWebhook), mas ainda assim não precisa de
    // URL colada manualmente: o webhook central da instalação já cobre.
    let autoCreated = !!deployment.githubWebhookId;
    if (!autoCreated && deployment.autoDeploy && deployment.gitAccountId) {
      const account = await this.prisma.gitAccount.findUnique({
        where: { id: deployment.gitAccountId },
        select: { authMethod: true },
      });
      autoCreated = account?.authMethod === 'github_app';
    }

    return {
      enabled: deployment.autoDeploy,
      gitRef: deployment.gitRef,
      webhookUrl: deployment.webhookSecret ? `${base}/api/webhooks/git/${deployment.webhookSecret}` : null,
      autoCreated,
    };
  }

  async setAutoDeploy(deploymentId: string, enabled: boolean) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') throw new BadRequestException('Este serviço não veio de um repositório');

    if (!enabled) {
      await this.tryDeleteGitHubWebhook(deployment);
      await this.prisma.projectDeployment.update({
        where: { id: deployment.id },
        data: { autoDeploy: false, githubWebhookId: null },
      });
      return { ...(await this.getAutoDeploy(deploymentId)), warning: null };
    }

    // Implantações criadas antes deste recurso não têm segredo — gerar aqui
    // evita obrigar a reimplantar só pra ligar o autodeploy.
    const webhookSecret = deployment.webhookSecret ?? randomBytes(24).toString('base64url');
    await this.prisma.projectDeployment.update({ where: { id: deployment.id }, data: { autoDeploy: true, webhookSecret } });

    // Já tenta criar o webhook direto no GitHub — se o token usado (conta
    // salva ou avulso) tiver permissão, a pessoa não precisa colar URL
    // nenhuma. Só tenta se ainda não existe um (reativar não duplica).
    const warning = deployment.githubWebhookId ? null : await this.attemptWebhookCreation(deployment, webhookSecret);

    return { ...(await this.getAutoDeploy(deploymentId)), warning };
  }

  /** Associa (ou troca) a conta de forja usada pra clonar essa implantação —
   * cobre implantações antigas, de repositório público sem token nenhum, que
   * nunca conseguiriam criar o webhook automaticamente por falta de credencial
   * (ver tryCreateGitHubWebhook). Se o autodeploy já estava ligado, tenta criar
   * o webhook na hora com o token novo. */
  async setGitAccount(deploymentId: string, gitAccountId: string) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') throw new BadRequestException('Este serviço não veio de um repositório');

    // resolveToken lança NotFoundException se a conta não existir — confirma
    // que a conta é válida antes de gravar a associação.
    await this.gitAccounts.resolveToken(gitAccountId);
    await this.prisma.projectDeployment.update({
      where: { id: deployment.id },
      data: { gitAccountId, repoTokenEnc: null },
    });

    const updated = await this.prisma.projectDeployment.findUnique({ where: { id: deployment.id } });
    const warning =
      updated?.autoDeploy && !updated.githubWebhookId && updated.webhookSecret
        ? await this.attemptWebhookCreation(updated, updated.webhookSecret)
        : null;

    return { ...(await this.getAutoDeploy(deploymentId)), warning };
  }

  /** Corrige a branch/tag que o autodeploy escuta — não editável desde a
   * criação até agora, então qualquer implantação criada com o valor padrão
   * ("main") num repositório cuja branch padrão é outra (ex.: "master")
   * ficava com o webhook comparando contra uma branch que nunca chega,
   * ignorando todo push silenciosamente (ver WebhooksController.onPush). */
  async setGitRef(deploymentId: string, gitRef: string) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') throw new BadRequestException('Este serviço não veio de um repositório');

    const trimmed = gitRef.trim() || 'main';
    if (!validateGitRef(trimmed)) throw new BadRequestException('Branch, tag ou commit inválido');

    await this.prisma.projectDeployment.update({ where: { id: deployment.id }, data: { gitRef: trimmed } });
    return { ...(await this.getAutoDeploy(deploymentId)), warning: null };
  }

  /** Edita repositório/build/Dockerfile de uma implantação já existente — até
   * agora só dava pra ver esses campos (SourceTab), só recriando a implantação
   * pra corrigir uma URL digitada errada ou trocar de build method. Se o
   * repositório mudar com autodeploy ligado, desliga o autodeploy: o webhook
   * (clássico ou o filtro por repoUrl do webhook central de GitHub App) ainda
   * aponta pro repositório antigo, e reativar sozinho recriaria pro
   * repositório novo sem o usuário decidir isso explicitamente. */
  async setSource(
    deploymentId: string,
    input: { repoUrl: string; gitRef?: string; buildMethod: BuildMethod; dockerfilePath?: string; gitAccountId?: string },
  ) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') throw new BadRequestException('Este serviço não veio de um repositório');

    const repo = validateRepoUrl(input.repoUrl);
    if (!repo.ok) throw new BadRequestException(repo.error);

    const gitRef = (input.gitRef ?? deployment.gitRef ?? 'main').trim() || 'main';
    if (!validateGitRef(gitRef)) throw new BadRequestException('Branch, tag ou commit inválido');

    if (input.buildMethod !== 'dockerfile' && input.buildMethod !== 'nixpacks') {
      throw new BadRequestException('Método de build inválido');
    }
    const dockerfilePath = (input.dockerfilePath ?? 'Dockerfile').trim() || 'Dockerfile';
    if (input.buildMethod === 'dockerfile' && !validateDockerfilePath(dockerfilePath)) {
      throw new BadRequestException('Caminho do Dockerfile inválido');
    }

    // Conta escolhida no seletor de repositório (modo "lista") — confirma que
    // existe antes de gravar, mesma checagem de setGitAccount.
    if (input.gitAccountId) {
      await this.gitAccounts.resolveToken(input.gitAccountId);
    }

    const repoChanged = repo.url !== deployment.repoUrl;
    if (repoChanged && deployment.autoDeploy) {
      await this.setAutoDeploy(deploymentId, false);
    }

    await this.prisma.projectDeployment.update({
      where: { id: deployment.id },
      data: {
        repoUrl: repo.url,
        gitRef,
        buildMethod: input.buildMethod,
        dockerfilePath: input.buildMethod === 'dockerfile' ? dockerfilePath : null,
        ...(input.gitAccountId ? { gitAccountId: input.gitAccountId, repoTokenEnc: null } : {}),
      },
    });

    return {
      repoUrl: repo.url,
      gitRef,
      buildMethod: input.buildMethod,
      dockerfilePath: input.buildMethod === 'dockerfile' ? dockerfilePath : null,
      autoDeployDisabled: repoChanged && deployment.autoDeploy,
    };
  }

  /** Tenta criar o webhook e, se der certo, já grava o id — usado tanto ao
   * ligar o autodeploy quanto ao associar uma conta depois (ver setGitAccount). */
  private async attemptWebhookCreation(
    deployment: { id: string; repoUrl: string | null; gitAccountId: string | null; repoTokenEnc: string | null },
    webhookSecret: string,
  ): Promise<string | null> {
    const base = (process.env.WEB_ORIGIN ?? '').replace(/\/$/, '');
    if (!base) {
      return 'Endereço público do painel (WEB_ORIGIN) não configurado — não dá pra montar a URL do webhook.';
    }
    const webhookUrl = `${base}/api/webhooks/git/${webhookSecret}`;
    const result = await this.tryCreateGitHubWebhook(deployment, webhookUrl);
    if (result.ok) {
      // hookId nulo = conta GitHub App, coberta pelo webhook central da
      // instalação — nada pra gravar, não existe webhook clássico nenhum.
      if (result.hookId !== null) {
        await this.prisma.projectDeployment.update({ where: { id: deployment.id }, data: { githubWebhookId: result.hookId } });
      }
      return null;
    }
    return result.reason;
  }

  private async resolveDeploymentToken(deployment: { gitAccountId: string | null; repoTokenEnc: string | null }): Promise<string | null> {
    if (deployment.gitAccountId) return this.gitAccounts.resolveToken(deployment.gitAccountId);
    if (deployment.repoTokenEnc) return decryptCredential(deployment.repoTokenEnc);
    return null;
  }

  /** Cria o webhook direto no GitHub via API, usando o mesmo token já
   * guardado pra clonar o repositório (conta salva ou avulso). Nunca lança:
   * falhar aqui só significa que a pessoa precisa colar a URL manualmente —
   * o autodeploy continua ativado do lado do Velix de qualquer forma. */
  private async tryCreateGitHubWebhook(
    deployment: { repoUrl: string | null; gitAccountId: string | null; repoTokenEnc: string | null },
    webhookUrl: string,
  ): Promise<{ ok: true; hookId: number | null } | { ok: false; reason: string }> {
    const parsed = deployment.repoUrl ? parseGitHubOwnerRepo(deployment.repoUrl) : null;
    if (!parsed) {
      return { ok: false, reason: 'Criação automática só é suportada para repositórios no GitHub' };
    }

    // Conta GitHub App não passa pela API clássica de webhooks (POST
    // /repos/:owner/:repo/hooks) — ela rejeita token de instalação sempre,
    // mesmo com permissão de administration ("Resource not accessible by
    // integration", limitação do GitHub, não de permissão). Mas não precisa:
    // o App tem seu próprio webhook central, ativo desde a instalação (ver
    // github-app.util.ts hook_attributes + GitHubAppWebhookController), que já
    // entrega push de qualquer repositório da instalação. `hookId: null`
    // sinaliza "coberto automaticamente, nada pra criar por implantação".
    if (deployment.gitAccountId) {
      const account = await this.prisma.gitAccount.findUnique({
        where: { id: deployment.gitAccountId },
        select: { authMethod: true },
      });
      if (account?.authMethod === 'github_app') {
        return { ok: true, hookId: null };
      }
    }

    let token: string | null;
    try {
      token = await this.resolveDeploymentToken(deployment);
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : 'Falha ao obter token de acesso' };
    }
    if (!token) {
      return { ok: false, reason: 'Nenhum token de acesso associado a esta implantação' };
    }

    const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/hooks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'web', active: true, events: ['push'], config: { url: webhookUrl, content_type: 'json' } }),
    }).catch(() => null);

    if (!res) return { ok: false, reason: 'Não foi possível contatar a API do GitHub' };
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      const message: string = body?.message ?? `GitHub recusou (HTTP ${res.status})`;
      return {
        ok: false,
        reason:
          res.status === 403 || res.status === 404
            ? `${message} — confere se o token em Configurações → Repositórios tem o escopo "repo"`
            : message,
      };
    }
    const data = (await res.json()) as { id: number };
    return { ok: true, hookId: data.id };
  }

  /** Melhor esforço: se falhar, sobra um webhook órfão no GitHub apontando
   * pra uma URL que vai responder "autodeploy desligado" e ignorar — inofensivo. */
  private async tryDeleteGitHubWebhook(deployment: {
    repoUrl: string | null;
    gitAccountId: string | null;
    repoTokenEnc: string | null;
    githubWebhookId: number | null;
  }) {
    if (!deployment.githubWebhookId) return;
    const parsed = deployment.repoUrl ? parseGitHubOwnerRepo(deployment.repoUrl) : null;
    if (!parsed) return;
    try {
      const token = await this.resolveDeploymentToken(deployment);
      if (!token) return;
      await fetch(
        `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/hooks/${deployment.githubWebhookId}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } },
      );
    } catch {
      // best-effort — ver comentário do método
    }
  }

  /**
   * Troca as variáveis de ambiente de um serviço vindo de repositório. Não
   * reconstrói a imagem (nada do código mudou) — só reescreve o compose com o
   * `environment:` novo e recria o container, uma chamada síncrona rápida
   * (mesmo padrão de `ApplicationsService.setPublishedPort`, sem passar pelo
   * canal /ops). Porta e volumes são extraídos de volta do compose já salvo
   * (`parseGitComposeMeta`), porque hoje só existem ali, não em coluna própria.
   */
  async updateEnv(deploymentId: string, env: Record<string, string>) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') {
      throw new BadRequestException('Este serviço não veio de um repositório');
    }
    const app = await this.getApplication(deployment.applicationId);
    const service = await this.prisma.projectService.findFirst({ where: { deploymentId } });
    if (!service) throw new NotFoundException('Container deste serviço não encontrado');

    for (const key of Object.keys(env)) {
      if (!validateEnvKey(key)) throw new BadRequestException(`Nome de variável inválido: "${key}"`);
    }

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const { port, volumes } = parseGitComposeMeta(deployment.composeRendered, app.slug);

    const deploymentCompose = renderGitCompose({
      slug: app.slug,
      serviceName: service.name,
      image: service.image,
      port,
      env,
      volumes,
      proxyNetwork: PROXY_NETWORK,
      // Serviço Git replicado: re-renderizar sem isto dropava o bind do volume.
      // Vale também com a replicação já desligada: os dados continuam no
      // subvolume, e largar o bind subiria o serviço num volume vazio.
      replicationEnabled: service.replicationEnabled || boundSubvolumeNames(deployment.composeRendered, app.slug).length > 0,
    });

    await this.prisma.projectDeployment.update({
      where: { id: deploymentId },
      data: { composeRendered: deploymentCompose, variablesJson: Object.keys(env).length > 0 ? JSON.stringify(env) : null },
    });

    const mergedCompose = await this.mergedComposeExcluding(app.id);

    const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
    if (!write.ok) throw new BadRequestException(write.message);

    const up = await this.ssh.runCommand(options, `cd ${dir} && sudo docker compose -p ${app.slug} up -d --force-recreate ${service.name}`, 120_000);
    if (!up.ok) throw new BadRequestException(up.stdout + up.stderr || 'Falha ao recriar o container');

    await this.prisma.application.update({ where: { id: app.id }, data: { composeRendered: mergedCompose } });

    return { ok: true, env };
  }

  /**
   * Adiciona um volume Docker nomeado a um serviço Git já implantado e recria o
   * container. O volume nomeado sobrevive a builds/redeploys — é o ponto. No
   * Git os volumes moram no texto do `composeRendered` (mesmo molde de
   * `updateEnv`), então basta anexar e re-renderizar.
   */
  async addServiceVolume(deploymentId: string, name: string, containerPath: string, onLog?: LogFn) {
    if (!validateVolumeName(name)) throw new BadRequestException('Nome de volume inválido.');
    if (!validateContainerPath(containerPath)) {
      throw new BadRequestException('Caminho no container inválido — use um caminho absoluto, ex.: /app/storage');
    }
    return this.applyGitVolumes(deploymentId, onLog, (volumes, slug) => {
      if (volumes.some((v) => v.name === name)) throw new BadRequestException(`O serviço já tem um volume chamado "${name}".`);
      if (volumes.some((v) => v.containerPath === containerPath)) {
        throw new BadRequestException(`Já existe um volume montado em "${containerPath}".`);
      }
      return { volumes: [...volumes, { name, containerPath }], removedRealName: null, log: `Recriando o container com o volume "${name}"...\n` };
    });
  }

  /** Remove um volume manual de um serviço Git, recria o container sem ele e
   * apaga o volume Docker (os dados vão junto). */
  async removeServiceVolume(deploymentId: string, name: string, onLog?: LogFn) {
    return this.applyGitVolumes(deploymentId, onLog, (volumes, slug) => {
      if (!volumes.some((v) => v.name === name)) throw new BadRequestException(`Este serviço não tem um volume chamado "${name}".`);
      return {
        volumes: volumes.filter((v) => v.name !== name),
        removedRealName: `${slug}_${name}`,
        log: `Recriando o container sem o volume "${name}"...\n`,
      };
    });
  }

  private async applyGitVolumes(
    deploymentId: string,
    onLog: LogFn | undefined,
    mutate: (
      volumes: { name: string; containerPath: string }[],
      slug: string,
    ) => { volumes: { name: string; containerPath: string }[]; removedRealName: string | null; log: string },
  ) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git') throw new BadRequestException('Este serviço não veio de um repositório');
    const app = await this.getApplication(deployment.applicationId);
    const service = await this.prisma.projectService.findFirst({ where: { deploymentId } });
    if (!service) throw new NotFoundException('Container deste serviço não encontrado');

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const { port, volumes } = parseGitComposeMeta(deployment.composeRendered, app.slug);
    const { volumes: nextVolumes, removedRealName, log } = mutate(volumes, app.slug);
    const keepBind = service.replicationEnabled || boundSubvolumeNames(deployment.composeRendered, app.slug).length > 0;

    const env: Record<string, string> = deployment.variablesJson ? JSON.parse(deployment.variablesJson) : {};
    const deploymentCompose = renderGitCompose({
      slug: app.slug,
      serviceName: service.name,
      image: service.image,
      port,
      env,
      volumes: nextVolumes,
      proxyNetwork: PROXY_NETWORK,
      replicationEnabled: keepBind,
    });
    // Volume novo num serviço que mora no subvolume: o diretório do bind
    // precisa existir antes do `up -d`, senão o Docker recusa o mount.
    if (keepBind && nextVolumes.length > 0) {
      await this.replication.prepareAppSubvolume(app.serverId, app.slug, nextVolumes.map((v) => v.name));
    }
    await this.prisma.projectDeployment.update({ where: { id: deploymentId }, data: { composeRendered: deploymentCompose } });

    const mergedCompose = await this.mergedComposeExcluding(app.id);
    const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
    if (!write.ok) throw new BadRequestException(write.message);

    onLog?.(log);
    const up = await this.ssh.runCommand(
      options,
      `cd ${dir} && sudo docker compose -p ${app.slug} up -d --force-recreate ${service.name}`,
      120_000,
      onLog && ((c) => onLog(c)),
    );
    if (!up.ok) throw new BadRequestException(up.stdout + up.stderr || 'Falha ao recriar o container');

    if (removedRealName) {
      // ponytail: `|| true` — se o volume estiver preso a outro container, não travar a operação.
      await this.ssh.runCommand(options, `sudo docker volume rm ${removedRealName} || true`, 30_000, onLog && ((c) => onLog(c)));
    }

    await this.prisma.application.update({ where: { id: app.id }, data: { composeRendered: mergedCompose } });
    return { ok: true as const };
  }

  /**
   * Reconstrói a partir do mesmo repositório e ref. É o substituto do webhook
   * quando o usuário decide quando puxar código novo, e é também o que o
   * webhook chama quando chega um push.
   *
   * Serializa por projeto (ver `deploySlots`): nunca dois builds do mesmo
   * projeto ao mesmo tempo. Enquanto um roda, um webhook novo entra na fila
   * (colapsando com qualquer outro pendente — só o último roda, e ele busca o
   * HEAD do branch); um deploy MANUAL marca o atual como substituído, corta o
   * build em andamento e passa na frente.
   */
  async redeploy(
    deploymentId: string,
    onLog?: LogFn,
    meta?: RedeployMeta,
  ): Promise<{ ok: boolean; queued?: boolean; superseded?: boolean; applicationId?: string; error?: string; commitSha?: string; commitMessage?: string }> {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git' || !deployment.repoUrl) {
      throw new BadRequestException('Este serviço não veio de um repositório');
    }
    const appId = deployment.applicationId;
    const active = this.deploySlots.get(appId);

    if (active) {
      const action = decideRedeployAction(true, meta?.trigger !== 'webhook', active.pending?.meta?.trigger);
      if (action === 'supersede') {
        // Substitui na hora: o run em andamento vira SUPERSEDED, o build atual
        // é cortado, e este pedido passa na frente de qualquer webhook pendente.
        active.superseded = true;
        active.pending = { deploymentId, meta };
        active.abort.abort();
        onLog?.('Substituindo o deploy em andamento — cortando o build atual...\n');
      } else if (action === 'covered') {
        onLog?.('Já há um deploy em andamento e outro na fila — este push foi coberto.\n');
      } else {
        active.pending = { deploymentId, meta };
        onLog?.('Já há um deploy em andamento — este push entra na fila (só o último roda).\n');
      }
      return { ok: true, queued: true, applicationId: appId };
    }

    const slot: DeploySlot = { superseded: false, abort: new AbortController() };
    this.deploySlots.set(appId, slot);
    try {
      return await this.runRedeployLocked(deploymentId, onLog, meta, slot);
    } finally {
      this.deploySlots.delete(appId);
      const next = slot.pending;
      if (next) {
        void this.redeploy(next.deploymentId, undefined, next.meta).catch(() => {});
      }
    }
  }

  /** Deploy deste projeto rodando (ou na fila) agora. */
  isDeploying(applicationId: string): boolean {
    return this.deploySlots.has(applicationId);
  }

  /**
   * Último commit da branch acompanhada, lido no servidor do projeto (onde o
   * clone já funciona, com o mesmo token). null = não deu pra ler. Usado pela
   * auto-correção pra achar push sem deploy (webhook perdido).
   */
  async remoteHead(deploymentId: string): Promise<string | null> {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId }, include: { application: { select: { serverId: true } } } });
    if (!deployment?.repoUrl || deployment.sourceType !== 'git') return null;
    const ref = deployment.gitRef?.trim() || 'HEAD';
    if (ref !== 'HEAD' && !validateGitRef(ref)) return null;
    const token = await this.resolveDeploymentToken(deployment).catch(() => null);
    const url = cloneUrlWithToken(deployment.repoUrl, token ?? undefined);
    const { options } = await this.servers.getServerWithConnectOptions(deployment.application.serverId);
    const target = ref === 'HEAD' ? 'HEAD' : `refs/heads/${ref}`;
    const r = await this.ssh.runCommand(options, `GIT_TERMINAL_PROMPT=0 timeout 30 git ls-remote '${url}' '${target}'`, 45_000);
    if (!r.ok) return null;
    const m = r.stdout.match(/^([0-9a-f]{40})\s/m);
    return m ? m[1] : null;
  }

  /**
   * Volta o serviço para a versão de um deploy anterior que deu certo — o
   * mesmo commit, pela mesma implantação. Passa pela fila normal de deploys
   * (um por projeto de cada vez) e vira um run "rollback" no histórico.
   */
  async rollback(runId: string, onLog: LogFn | undefined, triggeredByUserId?: string) {
    const run = await this.prisma.projectDeploymentRun.findUnique({ where: { id: runId } });
    if (!run) throw new NotFoundException('Deploy não encontrado');
    if (run.status !== 'SUCCESS' || !run.commitSha || !run.deploymentId) {
      throw new BadRequestException('Só dá pra voltar para um deploy que terminou com sucesso e tem o commit registrado.');
    }
    return this.redeploy(run.deploymentId, onLog, { trigger: 'rollback', commitSha: run.commitSha, triggeredByUserId });
  }

  private async runRedeployLocked(
    deploymentId: string,
    onLog: LogFn | undefined,
    meta: RedeployMeta | undefined,
    slot: DeploySlot,
  ) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'git' || !deployment.repoUrl) {
      throw new BadRequestException('Este serviço não veio de um repositório');
    }
    const app = await this.getApplication(deployment.applicationId);
    const service = await this.prisma.projectService.findFirst({ where: { deploymentId } });
    if (!service) throw new NotFoundException('Container deste serviço não encontrado');

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const repoDir = `${dir}/repo`;
    const image = service.image;
    const container = service.containerName;
    const token = deployment.gitAccountId
      ? await this.gitAccounts.resolveToken(deployment.gitAccountId)
      : deployment.repoTokenEnc
        ? decryptCredential(deployment.repoTokenEnc)
        : undefined;
    const logBuffer: string[] = [];
    const log: LogFn = (line: string) => {
      const clean = redactToken(line, token);
      logBuffer.push(clean);
      onLog?.(clean);
    };

    await this.prisma.application.update({ where: { id: app.id }, data: { status: 'DEPLOYING' } });

    const run = await this.startDeploymentRun(app.id, {
      deploymentId: deployment.id,
      trigger: meta?.trigger ?? 'manual',
      triggeredByUserId: meta?.triggeredByUserId,
    });
    const logFlush = setInterval(() => this.updateDeploymentRunLog(run.id, logBuffer.join('')), 2_000);
    let commitSha: string | undefined;
    let commitMessage: string | undefined;

    try {
      const branch = deployment.gitRef ?? 'main';
      const pinned = meta?.commitSha && /^[0-9a-f]{7,40}$/i.test(meta.commitSha) ? meta.commitSha : null;
      const ref = pinned ?? branch;
      log?.(pinned ? `Voltando para a versão ${pinned.slice(0, 7)}...\n` : `Buscando a versão mais recente de ${ref}...\n`);
      // Sem token nenhum resolvido, `cloneUrlWithToken` devolve a URL pura —
      // clonar sem credencial só funciona pra repositório público. Sem este
      // aviso, a única pista de "faltou associar conta" era um "fatal: could
      // not read Username for 'https://github.com'" do próprio git, sem
      // nenhuma menção ao Velix nem ao que fazer a respeito (confirmado num
      // caso real: repositório que era público virou privado, e o erro cru
      // não deu pista nenhuma de que a implantação nunca teve conta associada).
      if (!token?.trim()) {
        log?.('Nenhuma conta de repositório associada a esta implantação — só funciona se o repositório for público.\n');
      }
      // O remote "origin" ficou com o token de acesso EMBUTIDO na URL desde o
      // clone original (cloneUrlWithToken) — um token de instalação do GitHub
      // App expira em ~1h, então qualquer redeploy depois disso falhava com
      // "Invalid username or token" mesmo com o GitHub ainda configurado
      // certinho: a URL salva no .git/config é que estava velha. `token` já
      // foi resolvido de novo (fresco) no topo desta função — só faltava
      // aplicar ele na URL antes de buscar. Reset em vez de pull: o diretório
      // é uma cópia descartável do repositório, não um espaço de trabalho —
      // mesma lógica já usada no autoatualizador.
      const freshUrl = cloneUrlWithToken(deployment.repoUrl, token);
      // `${repoDir}/.git` pode não existir mesmo depois de um deploy()
      // bem-sucedido — ex.: alguém limpou o diretório manualmente, ou uma
      // reconciliação externa removeu os containers do projeto (mesmo bug já
      // corrigido no autoatualizador, ver RESERVED_PROJECT_SLUGS em
      // applications.util.ts) e deixou o clone órfão. Antes isso derrubava o
      // redeploy com "No such file or directory" sem chance de recuperação
      // manual — agora, sem `.git`, clona de novo do zero em vez de só
      // assumir que a pasta sempre está lá.
      const fetch = await this.ssh.runCommand(
        options,
        // Commit fixo (rollback): `clone --branch` não aceita sha, então clona o
        // branch e busca o commit pedido — GitHub/GitLab servem sha direto.
        `if ! sudo test -d '${repoDir}/.git'; then sudo rm -rf ${repoDir} && sudo mkdir -p ${dir} && sudo git clone --depth 1 --branch '${branch}' '${freshUrl}' ${repoDir}; fi && ` +
          `cd ${repoDir} && sudo git remote set-url origin '${freshUrl}' && sudo git fetch --depth 1 origin '${ref}' && sudo git reset --hard FETCH_HEAD`,
        600_000,
        log && ((chunk) => log(chunk)),
        slot.abort.signal,
      );
      if (slot.superseded) return this.finishAsSuperseded(run.id, logFlush, logBuffer, { sha: commitSha, message: commitMessage }, log);
      if (!fetch.ok) {
        if (!token?.trim()) {
          throw new Error(
            'Falha ao atualizar o repositório: nenhuma conta de repositório associada e o clone sem credencial falhou — ' +
              'o repositório deve ter virado privado. Associe uma conta em "Configurar autodeploy".',
          );
        }
        throw new Error(`Falha ao atualizar o repositório no servidor: ${fetch.stderr || fetch.message}`);
      }

      const commit = await this.getCommitInfo(options, repoDir);
      commitSha = commit.sha;
      commitMessage = commit.message;

      // --no-cache só existe pro build via Dockerfile — nixpacks tem cache
      // próprio (camadas do Nix store), sem uma flag equivalente conhecida
      // aqui, então "sem cache" nele continua reconstruindo normal.
      // Rollback com a imagem daquele commit ainda no servidor: só retag, sem
      // rebuild — volta em segundos.
      const cached =
        pinned && commitSha
          ? await this.ssh.runCommand(options, `sudo docker image inspect ${shaImageTag(image, commitSha)} >/dev/null 2>&1 && echo yes || echo no`, 15_000)
          : null;
      const reuse = cached?.stdout.trim() === 'yes';
      if (reuse) log?.(`Imagem da versão ${commitSha!.slice(0, 7)} ainda está no servidor — reaproveitando, sem rebuild.\n`);
      else log?.(meta?.noCache ? 'Reconstruindo a imagem do zero (sem cache)...\n' : 'Reconstruindo a imagem...\n');
      const buildCmd = reuse
        ? `sudo docker tag ${shaImageTag(image, commitSha!)} ${image}`
        :
        deployment.buildMethod === 'nixpacks'
          ? `cd ${repoDir} && sudo nixpacks build . --name ${image}${commitBuildFlag(commitSha, 'nixpacks')}`
          : `cd ${repoDir} && sudo docker build${meta?.noCache ? ' --no-cache' : ''} -f ${deployment.dockerfilePath ?? 'Dockerfile'}${commitBuildFlag(commitSha, 'dockerfile')} -t ${image} .`;
      const build = await this.ssh.runCommand(options, buildCmd, 1_800_000, log && ((chunk) => log(chunk)), slot.abort.signal);
      if (slot.superseded) return this.finishAsSuperseded(run.id, logFlush, logBuffer, { sha: commitSha, message: commitMessage }, log);
      if (!build.ok) throw new Error('Falha ao reconstruir a imagem — veja o log do build acima.');
      if (!reuse) await this.stampCommit(options, image, commitSha, log);
      if (commitSha && !reuse) {
        // best-effort: sem a tag só perde o rollback instantâneo (cai no rebuild)
        await this.ssh.runCommand(options, `sudo docker tag ${image} ${shaImageTag(image, commitSha)}`, 30_000).catch(() => undefined);
      }

      // Reescreve o docker-compose.yml sempre, não só quando falta — mesmo
      // padrão de updateEnv(). Sem isto, um redeploy depois de `${dir}` ter
      // sumido inteiro (não só `repo/`, ver comentário acima) recriava o
      // clone mas ainda quebrava aqui: `cd ${dir}` sem o arquivo. Reescrever
      // sempre (não só sob demanda) também corrige o caso de o arquivo no
      // disco ter ficado desatualizado em relação ao banco (ex.: label de
      // domínio adicionada depois do último deploy bem-sucedido).
      const mergedCompose = await this.mergedComposeExcluding(app.id);
      const mkdirCompose = await this.ssh.runCommand(options, `sudo mkdir -p ${dir}`, 15_000);
      if (!mkdirCompose.ok) throw new Error(`Falha ao preparar ${dir}: ${mkdirCompose.stderr || mkdirCompose.message}`);
      const writeCompose = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
      if (!writeCompose.ok) throw new Error(writeCompose.message);

      log?.('Recriando o container...\n');
      const up = await this.ssh.runCommand(
        options,
        `cd ${dir} && sudo docker compose -p ${app.slug} up -d --force-recreate ${service.name}`,
        600_000,
        log && ((chunk) => log(chunk)),
        slot.abort.signal,
      );
      if (slot.superseded) return this.finishAsSuperseded(run.id, logFlush, logBuffer, { sha: commitSha, message: commitMessage }, log);
      if (!up.ok) throw new Error(up.stdout + up.stderr || 'Falha ao recriar o container');

      const running = await this.waitForContainer(options, container, log);
      if (slot.superseded) return this.finishAsSuperseded(run.id, logFlush, logBuffer, { sha: commitSha, message: commitMessage }, log);
      if (!running) throw new Error('O container não ficou de pé a tempo — confira o log do serviço.');
      await this.confirmStable(options, container, log, () => slot.superseded);
      if (slot.superseded) return this.finishAsSuperseded(run.id, logFlush, logBuffer, { sha: commitSha, message: commitMessage }, log);

      await this.prisma.application.update({ where: { id: app.id }, data: { status: 'RUNNING', lastError: null } });
      await this.prisma.projectService.update({ where: { id: service.id }, data: { status: 'RUNNING' } });
      log?.(pinned ? `Voltou para a versão ${(commitSha ?? pinned).slice(0, 7)}.\n` : 'Reimplantado com sucesso.\n');
      clearInterval(logFlush);
      await this.finishDeploymentRun(run.id, { ok: true, commitSha, commitMessage, log: logBuffer.join('') });
      return { ok: true, applicationId: app.id, commitSha, commitMessage };
    } catch (err) {
      // Corte pelo "substituir na hora": o erro é do build cortado, não uma
      // falha real — não marca a app como ERROR.
      if (slot.superseded) return this.finishAsSuperseded(run.id, logFlush, logBuffer, { sha: commitSha, message: commitMessage }, log);
      clearInterval(logFlush);
      const message = redactToken(err instanceof Error ? err.message : 'Falha ao reimplantar', token);
      await this.prisma.application.update({ where: { id: app.id }, data: { status: 'ERROR', lastError: message.slice(0, 500) } });
      await this.prisma.projectService.update({ where: { id: service.id }, data: { status: 'ERROR' } });
      await this.finishDeploymentRun(run.id, { ok: false, error: message, commitSha, commitMessage, log: logBuffer.join('') });
      return { ok: false, applicationId: app.id, error: message, commitSha, commitMessage };
    }
  }
}

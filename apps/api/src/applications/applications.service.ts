import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { open, unlink } from 'fs/promises';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { ServersService } from '../servers/servers.service';
import { TraefikService } from '../traefik/traefik.service';
import { CatalogService } from '../catalog/catalog.service';
import { ReplicationService } from '../replication/replication.service';
import { resolvedDatabaseName } from '../catalog/catalog.util';
import { encryptCredential, decryptCredential } from '../ssh/crypto.util';
import { dbImportSecretKey, dbImportCommand, isPgCustomDump, pgRestoreViaClientImage, stripGtidPurgedCommand } from '../terminal/container-shell.util';
import { shellSingleQuote } from '../database/mysql.util';
import {
  renderCompose,
  renderServiceEnvFiles,
  renderConfigFiles,
  tlsCertSpecs,
  opensslSelfSignedCommand,
  resolveSecrets,
  resolveVariables,
  resolveIncludedServices,
  optionalServices,
  servicePorts,
  primaryContainerName,
  scanSecurityRisks,
  highestRiskLevel,
  validateManifest,
  applyDeployCustomizations,
  applyStoredImages,
  resolveContainerPort,
  serviceRoleLabel,
} from '../catalog/catalog.util';
import { PROXY_NETWORK } from '../traefik/traefik.util';
import {
  appDir,
  allContainersUp,
  aggregateContainerStatus,
  aggregateStatusFromServiceStatuses,
  containersByPrefix,
  parseExposedPorts,
  parseListeningTcpPorts,
  parseCpuPercent,
  parseMemUsage,
  parseNetIo,
  computeNetworkThroughputKb,
  slugify,
  mergeComposeFragments,
  applyAdvancedConfigsToCompose,
  routeContainerName,
  type AdvancedServiceConfig,
  RESERVED_PROJECT_SLUGS,
  isValidCidr,
  syncPublishedPortFirewallCommand,
} from './applications.util';
import { parseGitComposeMeta, setGitComposeHostPort, validateVolumeName, validateContainerPath } from './git-source.util';
import { parseExtraVolumes } from './extra-volumes.util';
import { preserveSubvolumeBinds } from './replication-volumes.util';
import { isPublishProtocol, type PublishProtocol } from './port-publish.util';
import { GitDeployService } from './git-deploy.service';
import { DeployServiceDto } from './dto/deploy-service.dto';
import { CreateProjectDto } from './dto/create-project.dto';
import { CreateApplicationDomainDto } from './dto/create-application-domain.dto';
import { consumeSqlImportUpload } from './sql-import-uploads.util';
import { resolveEngine, enginePort, engineUser } from '../database-console/database-console.util';

type LogFn = (line: string) => void;

const HOSTNAME_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export interface EndpointPort {
  port: number;
  protocol: string;
  recommended: boolean;
  source: 'template' | 'container';
}

export interface EndpointService {
  serviceName: string;
  containerName: string;
  image: string;
  running: boolean;
  ports: EndpointPort[];
}

@Injectable()
export class ApplicationsService {
  private readonly logger = new Logger(ApplicationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly servers: ServersService,
    private readonly traefik: TraefikService,
    private readonly catalog: CatalogService,
    private readonly replication: ReplicationService,
    private readonly gitDeploy: GitDeployService,
  ) {}

  async listForServer(serverId: string) {
    return this.prisma.application.findMany({
      where: { serverId },
      orderBy: { deployedAt: 'desc' },
      include: { domains: true, deployments: { select: { sourceType: true, manifestSlug: true } } },
    });
  }

  /** Todos os projetos de todos os servidores — a visão que faltava pra
   * responder "o que eu tenho instalado?" sem abrir servidor por servidor. */
  async listAll() {
    const apps = await this.prisma.application.findMany({
      orderBy: { deployedAt: 'desc' },
      include: {
        domains: true,
        server: { select: { id: true, name: true, isLocal: true } },
        deployments: { select: { sourceType: true, manifestSlug: true } },
        services: { select: { name: true, displayName: true, image: true, status: true, replicationEnabled: true }, orderBy: { name: 'asc' } },
        // App instalado no host (UniFi OS Server): não tem ProjectService — o cartão mostra ele à parte.
        hostInstall: { select: { kind: true, status: true, version: true, standbyServerId: true } },
      },
    });
    // Projeto "banco puro" (criado pelo assistente "Criar banco" — um único
    // serviço, batendo com um motor conhecido) já aparece inteiro na aba
    // Bancos de Dados; mostrar de novo aqui em Projetos é redundante e dá a
    // entender que existem dois lugares diferentes pra gerenciar a mesma
    // coisa. Projeto que mistura banco com outros serviços (ex.: WordPress +
    // o MySQL embutido dele) continua aparecendo normalmente — só o serviço
    // de banco sozinho, sem mais nada no projeto, some daqui.
    return apps
      .filter((app) => !(app.services.length === 1 && resolveEngine(app.services[0].image)))
      .map(({ services, ...app }) => ({
        ...app,
        // Contagem de SERVIÇOS (um WordPress + MySQL do catálogo é uma
        // implantação com dois serviços — a tela contava implantações).
        serviceCount: services.length,
        replicatedServiceCount: services.filter((s) => s.replicationEnabled).length,
        // Cartões de serviço na lista de projetos (estilo EasyPanel)
        services: services.map((s) => ({ name: s.name, displayName: s.displayName, image: s.image, status: s.status, replicated: s.replicationEnabled })),
      }));
  }

  /** Só o nome de exibição — `slug` (usado nos caminhos em disco e no nome dos
   * containers) fica fixo desde a criação, então renomear aqui nunca precisa
   * tocar em nada que já está rodando. */
  async rename(id: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new BadRequestException('Nome não pode ficar vazio');
    const exists = await this.prisma.application.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Projeto não encontrado');
    return this.prisma.application.update({ where: { id }, data: { name: trimmed } });
  }

  async getOne(id: string) {
    const app = await this.prisma.application.findUnique({
      where: { id },
      include: {
        domains: true,
        services: true,
        server: { select: { id: true, name: true, isLocal: true } },
        // App instalado no host (UniFi OS Server): o resto vem de /host-apps/:id
        hostInstall: { select: { kind: true, status: true, version: true } },
        // Sem secretsEnc/repoTokenEnc/webhookSecret: são segredos (o
        // webhookSecret nem é cifrado) que não precisam sair deste endpoint —
        // quem realmente usa cada um tem sua própria rota dedicada
        // (getCredentials, getAutoDeploy) que exige autenticação e devolve só
        // o que aquela tela específica precisa.
        deployments: {
          select: {
            id: true,
            applicationId: true,
            sourceType: true,
            manifestSlug: true,
            manifestVersion: true,
            selectedServices: true,
            repoUrl: true,
            gitRef: true,
            buildMethod: true,
            dockerfilePath: true,
            gitAccountId: true,
            autoDeploy: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });
    if (!app) throw new NotFoundException('Projeto não encontrado');
    return app;
  }

  private async uniqueSlug(name: string) {
    const base = slugify(name);
    // Slug reservado (ver RESERVED_PROJECT_SLUGS) nunca vira o slug em si —
    // pula direto pro sufixo aleatório, mesmo caminho de "nome já em uso".
    for (let i = RESERVED_PROJECT_SLUGS.has(base) ? 1 : 0; i < 6; i++) {
      const candidate = i === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
      const exists = await this.prisma.application.findUnique({ where: { slug: candidate } });
      if (!exists) return candidate;
    }
    throw new BadRequestException('Não foi possível gerar um identificador único para o projeto — tente outro nome.');
  }

  private async waitForContainers(options: SshConnectOptions, expectedNames: string[], onLog?: LogFn, attempts = 20, delayMs = 3000) {
    for (let i = 0; i < attempts; i++) {
      const check = await this.ssh.runCommand(options, "sudo docker ps --format '{{.Names}}|{{.Status}}'", 15_000);
      if (allContainersUp(check.stdout, expectedNames)) return true;
      onLog?.(`Ainda subindo... (tentativa ${i + 1}/${attempts})\n`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return false;
  }

  /** Compose final do projeto: merge dos composes já renderizados de todas as
   * suas implantações (ver `mergeComposeFragments`), com os overrides da aba
   * "Avançado" de cada serviço já aplicados por cima (ver
   * `applyAdvancedConfigsToCompose`). É sempre isso que vai pro
   * `docker-compose.yml` do servidor — nunca só o de uma implantação, senão
   * `docker compose up -d` reconciliaria embora os serviços das outras
   * implantações (ausentes desse compose parcial) fossem removidos; e nunca
   * sem os overrides, senão qualquer ação que recompute o compose (adicionar
   * serviço, editar env, mover entre projetos) apagaria de volta a
   * configuração avançada de todo mundo mais no projeto. */
  private async mergedComposeExcluding(applicationId: string, excludeDeploymentId?: string) {
    const deployments = await this.prisma.projectDeployment.findMany({
      where: { applicationId, ...(excludeDeploymentId ? { id: { not: excludeDeploymentId } } : {}) },
    });
    return this.withAdvancedConfigs(applicationId, mergeComposeFragments(deployments.map((d) => d.composeRendered)));
  }

  /** Ver comentário de `mergedComposeExcluding` — separado porque o fluxo de
   * "mover serviço pra outro projeto" monta o compose do projeto de destino
   * na mão (`mergeComposeFragments` direto, não por aqui) e ainda precisa dos
   * overrides do PROJETO DE DESTINO (não do de origem) aplicados por cima. */
  private async withAdvancedConfigs(applicationId: string, compose: string) {
    const services = await this.prisma.projectService.findMany({ where: { applicationId }, select: { name: true, advancedConfig: true } });
    const configs: Record<string, AdvancedServiceConfig | null> = {};
    for (const s of services) configs[s.name] = (s.advancedConfig as AdvancedServiceConfig | null) ?? null;
    return applyAdvancedConfigsToCompose(compose, configs);
  }

  /** Cria um projeto vazio — sem SSH, sem Docker, só a linha no banco. Os
   * serviços entram depois, um a um, via `deployManifestIntoProject`/`GitDeployService`. */
  async createProject(dto: CreateProjectDto) {
    const { server } = await this.servers.getServerWithConnectOptions(dto.serverId);
    if (!server.dockerInstalled) {
      throw new BadRequestException('Instale o Docker neste servidor antes de criar um projeto');
    }
    if (!dto.name?.trim() || dto.name.trim().length < 2) {
      throw new BadRequestException('Informe um nome válido para o projeto');
    }

    const slug = await this.uniqueSlug(dto.name);
    return this.prisma.application.create({
      data: {
        serverId: dto.serverId,
        name: dto.name.trim(),
        slug,
        description: dto.description,
        environment: dto.environment,
        tags: dto.tags ?? [],
      },
    });
  }

  /**
   * Implanta um manifesto do catálogo como um serviço novo dentro de um
   * projeto já existente: renderiza o compose dessa implantação, junta com o
   * das demais implantações do projeto, envia pro servidor, sobe via
   * `docker compose up`, confere os containers e, se um domínio foi pedido,
   * associa a rota no Traefik. Qualquer falha marca o projeto como ERROR (ele
   * continua existindo — nada fica implantado sem rastro, pra o usuário poder
   * ver o que deu errado e tentar de novo).
   */
  async deployManifestIntoProject(applicationId: string, dto: DeployServiceDto, onLog?: LogFn) {
    const application = await this.getOne(applicationId);
    const { server, options } = await this.servers.getServerWithConnectOptions(application.serverId);
    if (!server.dockerInstalled) {
      throw new BadRequestException('Instale o Docker neste servidor antes de implantar serviços');
    }
    if (dto.domain) {
      if (!server.traefikInstalled) {
        throw new BadRequestException('Instale o Traefik neste servidor antes de associar um domínio ao serviço');
      }
      // Revalidado aqui (não só no DTO) porque esse método também é chamado via
      // o WebSocket /ops, que não passa pelo ValidationPipe do Nest.
      if (!HOSTNAME_PATTERN.test(dto.domain.hostname)) {
        throw new BadRequestException('Domínio inválido (ex.: app.seudominio.com)');
      }
    }

    const manifest = applyDeployCustomizations(this.catalog.getManifest(dto.manifestSlug), {
      imageTag: dto.imageTag,
      extraEnv: dto.extraEnv,
    });
    const validation = validateManifest(manifest);
    if (!validation.ok) {
      throw new BadRequestException(`Manifesto inválido: ${validation.errors.join('; ')}`);
    }
    const risk = highestRiskLevel(scanSecurityRisks(manifest));
    if (risk === 'blocked') {
      throw new BadRequestException('Esta aplicação foi bloqueada pela análise de segurança e não pode ser implantada.');
    }

    const slug = application.slug;
    const selectedServices = dto.selectedServices ?? [];
    const secretsMap = resolveSecrets(manifest, dto.secrets);
    const variablesMap = resolveVariables(manifest, dto.variables);
    // Serviços novos nascem sem replicação — ligar é por serviço, depois, via
    // o toggle (ver ReplicationService.migrateServiceToReplicated). O merge
    // (`mergedComposeExcluding`) preserva o bind dos serviços já replicados.
    const deploymentCompose = renderCompose(manifest, slug, variablesMap, selectedServices, {}, {}, [], {});
    const envFiles = renderServiceEnvFiles(manifest, slug, secretsMap, variablesMap, selectedServices);
    const dir = appDir(slug);
    const includedServices = resolveIncludedServices(manifest, selectedServices);
    const expectedContainers = includedServices.map((s) => `${slug}_${s.name}`);

    // `ProjectService` tem @@unique([applicationId, name]) — sem esta checagem,
    // reimplantar um manifesto cujo nome de serviço já existe neste projeto
    // (ex.: clicar de novo em "Abrir interface web" do Adminer) derrubava a
    // "Unique constraint failed" crua do Prisma direto na tela do usuário.
    const existing = await this.prisma.projectService.findMany({ where: { applicationId }, select: { name: true } });
    const existingNames = new Set(existing.map((s) => s.name));
    const conflict = includedServices.find((s) => existingNames.has(s.name));
    if (conflict) {
      throw new BadRequestException(`Já existe um serviço chamado "${conflict.name}" neste projeto.`);
    }

    const deployment = await this.prisma.projectDeployment.create({
      data: {
        applicationId,
        sourceType: 'catalog',
        manifestSlug: manifest.slug,
        manifestVersion: manifest.version,
        selectedServices,
        secretsEnc: Object.keys(secretsMap).length > 0 ? encryptCredential(JSON.stringify(secretsMap)) : null,
        variablesJson: Object.keys(variablesMap).length > 0 ? JSON.stringify(variablesMap) : null,
        composeRendered: deploymentCompose,
        services: {
          create: includedServices.map((s) => ({
            applicationId,
            name: s.name,
            // Principal = nome do catálogo; os demais ganham "App · Papel" (ex.:
            // "Zabbix · Banco de dados") pra não ficarem soltos como db/server.
            displayName: s.name === manifest.primaryService ? manifest.name : `${manifest.name} · ${serviceRoleLabel(s)}`,
            image: s.image,
            containerName: `${slug}_${s.name}`,
            required: !s.optional,
            status: 'DEPLOYING',
          })),
        },
      },
    });

    const mergedCompose = await this.mergedComposeExcluding(applicationId);
    await this.prisma.application.update({ where: { id: applicationId }, data: { status: 'DEPLOYING', composeRendered: mergedCompose } });

    try {
      onLog?.(`Preparando ${dir}...\n`);
      const mkdir = await this.ssh.runCommand(options, `sudo mkdir -p ${dir}/secrets`, 15_000);
      if (!mkdir.ok) throw new Error(`Falha ao criar diretório no servidor: ${mkdir.stderr || mkdir.message}`);

      onLog?.('Gravando docker-compose.yml...\n');
      const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
      if (!write.ok) throw new Error(write.message);

      for (const [serviceName, content] of Object.entries(envFiles)) {
        onLog?.(`Gravando segredos de "${serviceName}"...\n`);
        const writeEnv = await this.ssh.writeRemoteFile(options, `${dir}/secrets/${serviceName}.env`, content, '600');
        if (!writeEnv.ok) throw new Error(writeEnv.message);
      }

      // Arquivos de config bind-montados (ex.: mosquitto.conf). Gravados só no
      // deploy inicial: moram no diretório do app e sobrevivem aos redeploys
      // (que só reescrevem o docker-compose.yml). O bind exige o arquivo já
      // existente antes do `up`, senão o Docker cria um diretório no lugar.
      const configFiles = renderConfigFiles(manifest, slug, secretsMap, variablesMap, selectedServices);
      for (const [relPath, content] of Object.entries(configFiles)) {
        onLog?.(`Gravando ${relPath}...\n`);
        const parent = `${dir}/${relPath.slice(0, relPath.lastIndexOf('/'))}`;
        const mkParent = await this.ssh.runCommand(options, `sudo mkdir -p ${parent}`, 15_000);
        if (!mkParent.ok) throw new Error(`Falha ao criar ${parent}: ${mkParent.stderr || mkParent.message}`);
        const writeConf = await this.ssh.writeRemoteFile(options, `${dir}/${relPath}`, content, '644');
        if (!writeConf.ok) throw new Error(writeConf.message);
      }

      // Certificados TLS self-signed (ex.: listener 8883 do Mosquitto) —
      // gerados no servidor via openssl, só se ainda não existirem.
      for (const spec of tlsCertSpecs(manifest, slug, selectedServices)) {
        onLog?.('Gerando certificado TLS self-signed...\n');
        const gen = await this.ssh.runCommand(options, opensslSelfSignedCommand(dir, spec), 60_000);
        if (!gen.ok) throw new Error(`Falha ao gerar certificado TLS: ${gen.stderr || gen.message}`);
      }

      onLog?.(`Garantindo rede ${PROXY_NETWORK}...\n`);
      await this.ssh.runCommand(options, `sudo docker network create ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);

      onLog?.('Subindo os serviços (docker compose up -d)...\n');
      const up = await this.ssh.runCommand(
        options,
        `cd ${dir} && sudo docker compose -p ${slug} up -d`,
        300_000,
        onLog && ((chunk) => onLog(chunk)),
      );
      if (!up.ok) throw new Error(up.stdout + up.stderr || 'Falha ao subir os containers');

      onLog?.('Aguardando os containers ficarem de pé...\n');
      const running = await this.waitForContainers(options, expectedContainers, onLog);
      if (!running) throw new Error('Os containers não ficaram de pé a tempo — confira os logs do serviço.');

      let domain = null;
      if (dto.domain) {
        onLog?.(`Associando domínio ${dto.domain.hostname}...\n`);
        domain = await this.traefik.createApplicationDomain(application.serverId, applicationId, {
          hostname: dto.domain.hostname,
          serviceName: manifest.primaryService,
          containerName: primaryContainerName(manifest, slug),
          containerPort: manifest.primaryPort,
          createDnsRecord: dto.domain.createDnsRecord,
        });
      }

      await this.prisma.application.update({
        where: { id: applicationId },
        data: { status: 'RUNNING', containerNames: [...application.containerNames, ...expectedContainers], lastError: null },
      });
      await this.prisma.projectService.updateMany({ where: { deploymentId: deployment.id }, data: { status: 'RUNNING' } });
      onLog?.('Serviço implantado com sucesso.\n');
      return { ok: true, applicationId, deploymentId: deployment.id, domain };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao implantar o serviço';
      await this.prisma.application.update({ where: { id: applicationId }, data: { status: 'ERROR', lastError: message } });
      await this.prisma.projectService.updateMany({ where: { deploymentId: deployment.id }, data: { status: 'ERROR' } });
      return { ok: false, applicationId, deploymentId: deployment.id, error: message };
    }
  }

  private async composeAction(id: string, action: 'start' | 'stop' | 'restart', onLog?: LogFn) {
    const app = await this.getOne(id);
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const result = await this.ssh.runCommand(
      options,
      `cd ${dir} && sudo docker compose -p ${app.slug} ${action}`,
      120_000,
      onLog && ((chunk) => onLog(chunk)),
    );
    const status = !result.ok ? 'ERROR' : action === 'stop' ? 'STOPPED' : 'RUNNING';
    await this.prisma.application.update({
      where: { id },
      data: { status, lastError: result.ok ? null : result.stderr || result.message || null },
    });
    return { ok: result.ok };
  }

  /**
   * `discoverProjectEndpoints` — descobre serviços e portas internas reais de
   * um projeto implantado, olhando cada implantação (manifesto ou Git) que o
   * compõe. Fonte primária: o manifesto de cada implantação (autoridade, fomos
   * nós que geramos o compose). Fallback: `docker inspect` no container, pro
   * caso hipotético de um serviço não declarar porta no manifesto (é sempre o
   * caso de serviços vindos de Git, que não têm manifesto).
   */
  async discoverEndpoints(applicationId: string): Promise<EndpointService[]> {
    const app = await this.getOne(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);

    const ps = await this.ssh.runCommand(options, "sudo docker ps -a --format '{{.Names}}|{{.Status}}'", 15_000);
    const statusByName = new Map(
      ps.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [name, ...rest] = line.split('|');
          return [name, rest.join('|')] as const;
        }),
    );

    const results: EndpointService[] = [];
    for (const service of app.services) {
      const status = statusByName.get(service.containerName) ?? '';
      const running = status.toLowerCase().includes('up');
      const deployment = app.deployments.find((d) => d.id === service.deploymentId);

      let ports: EndpointPort[] = [];
      if (deployment?.manifestSlug) {
        const manifest = this.catalog.getManifest(deployment.manifestSlug);
        ports = servicePorts(manifest, service.name).map((p) => ({
          port: p.port,
          protocol: p.protocol ?? 'tcp',
          recommended: !!p.recommended,
          source: 'template',
        }));
      }

      // `Config.ExposedPorts` só existe quando a imagem declara EXPOSE no
      // Dockerfile — muita imagem não declara (ou declara errado) mesmo com o
      // processo escutando normalmente, e a porta certa nunca aparecia como
      // sugestão. Ler /proc direto no container reflete o que está rodando
      // de verdade, não os metadados da imagem — tentado primeiro, com
      // ExposedPorts como fallback pra quando o container não tem shell
      // básico (`sh`) pra rodar o `cat`.
      if (ports.length === 0 && running) {
        const listening = await this.ssh.runCommand(
          options,
          `sudo docker exec ${service.containerName} sh -c 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null'`,
          15_000,
        );
        const detected = listening.ok ? parseListeningTcpPorts(listening.stdout) : [];
        if (detected.length > 0) {
          ports = detected.map((port, i) => ({ port, protocol: 'tcp', recommended: i === 0, source: 'container' as const }));
        }
      }

      if (ports.length === 0 && running) {
        const inspect = await this.ssh.runCommand(options, `sudo docker inspect ${service.containerName} --format '{{json .Config.ExposedPorts}}'`, 15_000);
        ports = parseExposedPorts(inspect.stdout).map((p, i) => ({ ...p, recommended: i === 0, source: 'container' as const }));
      }

      results.push({ serviceName: service.name, containerName: service.containerName, image: service.image, running, ports });
    }
    return results;
  }

  /** Cria um domínio pra um serviço específico do projeto — valida que o
   * serviço e a porta escolhidos existem de verdade antes de mexer no Traefik. */
  async createDomain(applicationId: string, dto: CreateApplicationDomainDto) {
    const app = await this.getOne(applicationId);
    const endpoints = await this.discoverEndpoints(applicationId);
    const service = endpoints.find((e) => e.serviceName === dto.serviceName);
    if (!service) {
      throw new BadRequestException(`Serviço "${dto.serviceName}" não existe neste projeto`);
    }
    if (!HOSTNAME_PATTERN.test(dto.hostname)) {
      throw new BadRequestException('Domínio inválido (ex.: app.seudominio.com)');
    }

    return this.traefik.createApplicationDomain(app.serverId, applicationId, {
      hostname: dto.hostname,
      serviceName: dto.serviceName,
      containerName: routeContainerName(dto.serviceName, app.services) ?? service.containerName,
      containerPort: dto.port,
      createDnsRecord: dto.createDnsRecord,
      proxied: dto.proxied,
    });
  }

  /** Troca o serviço/porta de destino de um domínio já cadastrado. */
  async updateDomain(applicationId: string, domainId: string, dto: CreateApplicationDomainDto) {
    const app = await this.getOne(applicationId);
    const endpoints = await this.discoverEndpoints(applicationId);
    const service = endpoints.find((e) => e.serviceName === dto.serviceName);
    if (!service) {
      throw new BadRequestException(`Serviço "${dto.serviceName}" não existe neste projeto`);
    }
    return this.traefik.updateApplicationDomain(domainId, {
      serviceName: dto.serviceName,
      containerName: routeContainerName(dto.serviceName, app.services) ?? service.containerName,
      containerPort: dto.port,
    });
  }

  /** Liga/desliga o modo de manutenção de um domínio — usa o serviço/porta já
   * salvos no domínio, não muda pra onde ele aponta. */
  async setDomainMaintenance(
    applicationId: string,
    domainId: string,
    dto: { enabled: boolean; title?: string; description?: string; allowedIps?: string[] },
  ) {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain || domain.applicationId !== applicationId) throw new NotFoundException('Domínio não encontrado');
    if (!domain.serviceName) throw new BadRequestException('Este domínio não está associado a um serviço deste projeto');

    const endpoints = await this.discoverEndpoints(applicationId);
    const service = endpoints.find((e) => e.serviceName === domain.serviceName);
    if (!service) throw new BadRequestException(`Serviço "${domain.serviceName}" não existe mais neste projeto`);
    const { services } = await this.getOne(applicationId);

    return this.traefik.setDomainMaintenance(domainId, {
      enabled: dto.enabled,
      title: dto.title?.trim() || null,
      description: dto.description?.trim() || null,
      allowedIps: dto.allowedIps ?? [],
      containerName: routeContainerName(domain.serviceName, services) ?? service.containerName,
      containerPort: domain.targetPort,
    });
  }

  /** Segredos gerados no deploy de uma implantação (ex.: senha de banco) —
   * decifrados só na hora de mostrar. */
  async getCredentials(deploymentId: string): Promise<Record<string, string>> {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (!deployment.secretsEnc) return {};
    return JSON.parse(decryptCredential(deployment.secretsEnc));
  }

  /**
   * Host/porta/usuário/banco pra conectar de fora no banco de uma
   * implantação — o único jeito de saber isso hoje era adivinhar (usuário
   * "postgres"? "root"? porta publicada ou interna?). O usuário/porta são
   * fixos por engine (a imagem oficial nunca cria outro usuário, ver
   * `engineUser`/`enginePort`), e o nome do banco segue a mesma resolução
   * usada por `importDatabase` — nada disso é segredo, mas sem juntar os
   * dois pontos (`getCredentials`/`getEnv`) num só lugar o usuário faz de
   * conta que host e usuário não existem e força a porta padrão do driver.
   */
  async getConnectionInfo(deploymentId: string) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    const service = await this.prisma.projectService.findFirst({ where: { deploymentId } });
    if (!service) throw new NotFoundException('Container deste serviço não encontrado');

    const engine = resolveEngine(service.image);
    if (!engine) return { host: service.containerName, port: null, username: null, database: null };

    const variablesMap = deployment.variablesJson ? (JSON.parse(deployment.variablesJson) as Record<string, string>) : {};
    const manifest = deployment.manifestSlug ? this.catalog.getManifestSafe(deployment.manifestSlug) : null;

    return {
      host: service.containerName,
      port: enginePort(engine),
      username: engineUser(engine),
      database: resolvedDatabaseName(manifest, service.name, variablesMap),
    };
  }

  /**
   * Liga um serviço MySQL recém-implantado (via "Criar banco", que usa este
   * mesmo motor de deploy do catálogo) ao subsistema de réplicas GTID
   * (`DatabaseService.createReplica`, ver apps/api/src/database/) — que só
   * enxerga bancos criados pela rota antiga `installInstance`, nunca chamada
   * daqui. Sem isto, o botão "Replicar" nunca aparecia pra nenhum banco
   * criado pela tela que o usuário realmente usa hoje.
   *
   * Só MySQL: o container da réplica é sempre `mysql:8.0` (ver createReplica)
   * — replicar um primário MariaDB nele é incompatibilidade real de GTID
   * (formatos diferentes entre os dois forks), não só falta de teste, então
   * fica de fora até esse caminho existir de verdade.
   *
   * Idempotente por `containerName`: seguro chamar de novo (ex.: usuário
   * reabre a tela) sem duplicar o registro.
   */
  async registerAsReplicableDatabase(applicationId: string): Promise<void> {
    // "Criar banco" implanta um projeto com um único serviço — o próprio
    // banco — então não precisa de mais nada pra achar qual é.
    const service = await this.prisma.projectService.findFirst({ where: { applicationId } });
    if (!service || resolveEngine(service.image) !== 'mysql') return;

    const already = await this.prisma.databaseInstance.findFirst({ where: { containerName: service.containerName } });
    if (already) return;

    const app = await this.prisma.application.findUnique({ where: { id: service.applicationId } });
    if (!app) return;

    const [credentials, connInfo] = await Promise.all([
      this.getCredentials(service.deploymentId),
      this.getConnectionInfo(service.deploymentId),
    ]);
    const rootPassword = credentials['ROOT_PASSWORD'];
    if (!rootPassword) return;

    await this.prisma.databaseInstance.create({
      data: {
        serverId: app.serverId,
        name: app.slug,
        engine: 'MYSQL',
        containerName: service.containerName,
        port: connInfo.port ?? 3306,
        mysqlServerId: Math.floor(Math.random() * 900_000) + 100_000,
        role: 'STANDALONE',
        status: 'ONLINE',
        databaseName: connInfo.database ?? 'app',
        appUser: connInfo.username ?? 'root',
        // Sem usuário de app separado (Postgres não tem; MySQL/MariaDB só
        // quando marcado na criação), a credencial de app cai pra a mesma
        // senha root — createReplica só usa root pra dump/replicação mesmo,
        // isto aqui só existe pra satisfazer o schema (appUser/appPasswordEnc
        // não são opcionais).
        appPasswordEnc: encryptCredential(rootPassword),
        rootPasswordEnc: encryptCredential(rootPassword),
      },
    });
  }

  /** Variáveis de ambiente não sensíveis de uma implantação vinda de
   * repositório — editáveis pelo usuário depois do deploy inicial (ver
   * `GitDeployService.updateEnv`). Implantações do catálogo não usam isto
   * aqui (as variáveis delas vêm do manifesto, editadas de outro jeito). */
  async getEnv(deploymentId: string): Promise<Record<string, string>> {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (!deployment.variablesJson) return {};
    return JSON.parse(deployment.variablesJson);
  }

  /** Riscos de segurança do manifesto de uma implantação — calculados a partir
   * do mesmo manifesto usado no deploy, não de nada guardado à parte. */
  async getSecurityRisks(deploymentId: string) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (!deployment.manifestSlug) return { risks: [], highest: 'none' as const };
    const manifest = this.catalog.getManifest(deployment.manifestSlug);
    const risks = scanSecurityRisks(manifest);
    return { risks, highest: highestRiskLevel(risks) };
  }

  /** CPU/memória/rede ao vivo de um container — `docker stats --no-stream`,
   * mesmo padrão de `discoverEndpoints` (que já roda `docker ps`/`docker
   * inspect` pra essa mesma finalidade de leitura pontual, sem stream). */
  async getServiceStats(applicationId: string, serviceName: string) {
    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const result = await this.ssh.runCommand(
      options,
      `sudo docker stats --no-stream --format '{{.CPUPerc}}|{{.MemUsage}}|{{.NetIO}}' ${service.containerName}`,
      15_000,
    );
    const [cpu, memory, network] = result.stdout.trim().split('|');

    const { usedMb, totalMb } = parseMemUsage(memory);
    const { rxKb, txKb } = parseNetIo(network);
    await this.prisma.serviceMetricSample.create({
      data: { projectServiceId: service.id, cpuPercent: parseCpuPercent(cpu), memUsedMb: usedMb, memTotalMb: totalMb, netRxKb: rxKb, netTxKb: txKb },
    });
    // ponytail: poda direto aqui em vez de um job separado, mesmo padrão de
    // `collectMetrics`/ServerMetricSample.
    await this.prisma.serviceMetricSample.deleteMany({
      where: { projectServiceId: service.id, capturedAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
    });

    return { cpu: cpu ?? null, memory: memory ?? null, network: network ?? null };
  }

  async serviceMetricsHistory(applicationId: string, serviceName: string, hours: number) {
    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);

    const since = new Date(Date.now() - hours * 60 * 60 * 1000);
    const samples = await this.prisma.serviceMetricSample.findMany({
      where: { projectServiceId: service.id, capturedAt: { gte: since } },
      orderBy: { capturedAt: 'asc' },
      select: { cpuPercent: true, memUsedMb: true, memTotalMb: true, netRxKb: true, netTxKb: true, capturedAt: true },
    });
    const networkKbPerSec = computeNetworkThroughputKb(samples);
    return samples.map((s, i) => ({ ...s, networkKbPerSec: networkKbPerSec[i] }));
  }

  /**
   * Amostra CPU/memória/rede de TODO container de projeto de uma vez (um
   * `docker stats --no-stream` por servidor, sem nome de container — lista
   * tudo que está rodando) e grava em ServiceMetricSample.
   *
   * Sem isto, o histórico de serviço (as abas 1h/6h/24h/7d) só tinha dado
   * pra quando alguém estava com a aba de métricas aberta de verdade —
   * `getServiceStats` só amostra sob demanda, a cada chamada da tela. Abrir
   * "24h" ou "7d" num serviço que ninguém olhou o dia inteiro simplesmente
   * não achava nada, e não tinha como saber se era "sem dado ainda" ou uma
   * falha de coleta.
   */
  @Cron('*/2 * * * *')
  async collectAllServiceMetrics() {
    const servers = await this.prisma.server.findMany({ where: { dockerInstalled: true }, select: { id: true } });
    for (const { id: serverId } of servers) {
      try {
        await this.collectServerServiceMetrics(serverId);
      } catch (err) {
        this.logger.warn(`Falha ao coletar métricas de serviço do servidor ${serverId}: ${err instanceof Error ? err.message : err}`);
      }
    }
    // Poda global, não por serviço — mesma retenção de 7 dias que
    // `getServiceStats` já aplicava por chamada, só que aqui uma vez por
    // rodada (a cada 2min) cobre todo mundo de uma vez.
    await this.prisma.serviceMetricSample.deleteMany({
      where: { capturedAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
    });
  }

  private async collectServerServiceMetrics(serverId: string) {
    const services = await this.prisma.projectService.findMany({
      where: { application: { serverId } },
      select: { id: true, containerName: true },
    });
    if (services.length === 0) return;
    const byContainer = new Map(services.map((s) => [s.containerName, s.id]));

    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const result = await this.ssh.runCommand(
      options,
      `sudo docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.NetIO}}'`,
      20_000,
    );
    if (!result.ok) return;

    const rows: Prisma.ServiceMetricSampleCreateManyInput[] = [];
    for (const line of result.stdout.split('\n')) {
      const [name, cpu, mem, net] = line.split('|');
      const projectServiceId = name ? byContainer.get(name.trim()) : undefined;
      if (!projectServiceId) continue;
      const { usedMb, totalMb } = parseMemUsage(mem);
      const { rxKb, txKb } = parseNetIo(net);
      rows.push({ projectServiceId, cpuPercent: parseCpuPercent(cpu), memUsedMb: usedMb, memTotalMb: totalMb, netRxKb: rxKb, netTxKb: txKb });
    }
    if (rows.length > 0) await this.prisma.serviceMetricSample.createMany({ data: rows });
  }

  /**
   * Importa um dump `.sql` pro banco de um serviço (Postgres/MySQL/MariaDB —
   * ver dbImportSecretKey/dbImportCommand pra escopo). Grava o conteúdo num
   * arquivo temporário no SERVIDOR (não dentro do container — `docker exec`
   * não enxerga o filesystem do host) e usa `< arquivo` na hora de rodar o
   * `docker exec`: o redirecionamento é interpretado pelo shell do host antes
   * de existir qualquer container, então o conteúdo chega no stdin do
   * processo dentro do container sem precisar montar volume nenhum.
   */
  async importDatabase(applicationId: string, serviceName: string, uploadId: string, database?: string, onLog?: LogFn) {
    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);

    const secretKey = dbImportSecretKey(service.image);
    if (!secretKey) throw new BadRequestException('Importação de .sql não é suportada para este tipo de serviço');

    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: service.deploymentId } });
    if (!deployment?.secretsEnc) throw new BadRequestException('Não achei a senha deste banco — a implantação não gerou segredos.');
    const secretsMap = JSON.parse(decryptCredential(deployment.secretsEnc)) as Record<string, string>;
    const password = secretsMap[secretKey];
    if (!password) throw new BadRequestException(`Segredo "${secretKey}" não encontrado nesta implantação.`);

    const variablesMap = deployment.variablesJson ? (JSON.parse(deployment.variablesJson) as Record<string, string>) : {};
    const manifest = deployment.manifestSlug ? this.catalog.getManifestSafe(deployment.manifestSlug) : null;
    const dbName = database || resolvedDatabaseName(manifest, service.name, variablesMap);

    const localPath = consumeSqlImportUpload(uploadId);
    if (!localPath) throw new BadRequestException('Upload do arquivo expirou ou já foi usado — selecione o .sql de novo.');

    const header = Buffer.alloc(5);
    const fh = await open(localPath, 'r');
    await fh.read(header, 0, 5, 0).finally(() => fh.close());
    const customFormat = isPgCustomDump(header);
    const importInfo = dbImportCommand(service.image, password, dbName);
    if (!importInfo) {
      await unlink(localPath).catch(() => {});
      throw new BadRequestException('Importação de .sql não é suportada para este tipo de serviço');
    }
    const restoreViaImage = customFormat && service.image.toLowerCase().includes('postgres');
    if (restoreViaImage) onLog?.('Backup do Postgres em formato binário detectado — restaurando com pg_restore 17 (a primeira vez baixa a imagem, pode demorar).\n');

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const remoteFilePath = `${dir}/.import-${randomBytes(6).toString('hex')}.sql`;

    try {
      onLog?.('Enviando o arquivo pro servidor...\n');
      const write = await this.ssh.uploadFile(options, localPath, remoteFilePath);
      if (!write.ok) throw new BadRequestException(write.message);

      try {
        if (secretKey === 'ROOT_PASSWORD') {
          await this.ssh.runCommand(options, stripGtidPurgedCommand(remoteFilePath), 15_000);
        }

        onLog?.('Importando...\n');
        const result = await this.ssh.runCommand(
          options,
          restoreViaImage
            ? `${pgRestoreViaClientImage(service.containerName, password, dbName)} < ${remoteFilePath}`
            : `sudo docker exec ${importInfo.execFlags} -i ${shellSingleQuote(service.containerName)} ${importInfo.command} < ${remoteFilePath}`,
          1_800_000,
          onLog && ((chunk) => onLog(chunk)),
        );
        if (!result.ok) throw new Error(result.stderr || result.message || 'Falha ao importar — confira o log acima.');
        onLog?.('Importação concluída.\n');
        return { ok: true };
      } finally {
        await this.ssh.runCommand(options, `sudo rm -f ${remoteFilePath}`, 15_000);
      }
    } finally {
      await unlink(localPath).catch(() => {});
    }
  }

  /**
   * Publica (ou remove) a porta do host mapeada pro container de um serviço
   * do catálogo — pra conectar um cliente de fora (DBeaver, TablePlus...)
   * sem passar pelo Traefik, que só roteia HTTP/HTTPS. `hostPort: null`
   * remove a publicação, voltando o serviço a só existir na rede interna.
   *
   * Só serviços do catálogo (deployment.manifestSlug) — precisa re-renderizar
   * o compose a partir do manifesto pra acrescentar o `ports:`, o mesmo
   * mecanismo que `addService` já usa pra reconfigurar uma implantação
   * existente sem derrubar o resto do projeto.
   */
  /**
   * Publica (ou despublica, com `hostPort: null`) a porta de um serviço —
   * funciona pra catálogo E Git (antes só catálogo; a diferença é só ONDE a
   * porta interna é conhecida: manifesto pro catálogo, texto do compose já
   * salvo pro Git, ver `parseGitComposeMeta`). `allowedCidr` restringe quem
   * alcança a porta de fora via firewall (ufw) — o bind do Docker continua
   * em todas as interfaces de qualquer forma, a restrição de origem é
   * responsabilidade do firewall, não do container.
   */
  /** Portas internas que dá pra publicar + qual está publicada agora — alimenta
   * o seletor "Porta interna" do Publicar porta. */
  async getPublishablePorts(applicationId: string, serviceName: string) {
    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: service.deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');

    let ports: { port: number; protocol: 'tcp' | 'udp'; recommended: boolean }[] = [];
    if (deployment.manifestSlug) {
      const manifestService = this.catalog.getManifest(deployment.manifestSlug).services.find((s) => s.name === serviceName);
      ports = (manifestService?.ports ?? []).map((p) => ({ port: p.port, protocol: p.protocol ?? 'tcp', recommended: !!p.recommended }));
    } else if (deployment.sourceType === 'git') {
      const { port } = parseGitComposeMeta(deployment.composeRendered, app.slug);
      if (port) ports = [{ port, protocol: 'tcp', recommended: true }];
    }
    const current = service.publishedPort
      ? Number(deployment.composeRendered.match(new RegExp(`- "${service.publishedPort}:(\\d+)`))?.[1]) || null
      : null;
    return { ports, current };
  }

  async setPublishedPort(
    applicationId: string,
    serviceName: string,
    hostPort: number | null,
    onLog?: LogFn,
    allowedCidr?: string | null,
    requestedProtocol?: PublishProtocol | null,
    containerPort?: number | null,
  ) {
    if (containerPort != null && (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535)) {
      throw new BadRequestException('Porta interna inválida');
    }
    if (hostPort !== null && (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535)) {
      throw new BadRequestException('Porta inválida');
    }
    if (requestedProtocol != null && !isPublishProtocol(requestedProtocol)) {
      throw new BadRequestException('Protocolo inválido — use tcp, udp ou both');
    }
    if (allowedCidr && !isValidCidr(allowedCidr)) {
      throw new BadRequestException('CIDR inválido — use o formato IP/máscara, ex.: 203.0.113.4/32 ou 10.0.0.0/24');
    }
    // Restrição sem porta publicada não tem o que restringir — normaliza pra
    // não sobrar CIDR "fantasma" configurado numa porta que já foi fechada.
    const cidr = hostPort ? (allowedCidr ?? null) : null;

    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);

    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: service.deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');

    // Protocolo efetivo — o que vai pro compose E pro firewall. Sem pedido
    // explícito, catálogo usa o da porta do manifesto (ex.: wg-easy é UDP) e
    // Git fica em TCP, como sempre foi.
    let protocol: PublishProtocol = requestedProtocol ?? 'tcp';
    if (deployment.manifestSlug) {
      const manifest = await this.liveManifest(deployment);
      if (!requestedProtocol) {
        const manifestService = manifest.services.find((s) => s.name === serviceName);
        const chosen = containerPort ? manifestService?.ports?.find((p) => p.port === containerPort) : resolveContainerPort(manifestService?.ports);
        protocol = chosen?.protocol ?? 'tcp';
      }
      const variablesMap: Record<string, string> = deployment.variablesJson ? JSON.parse(deployment.variablesJson) : {};
      const hostPorts = hostPort ? { [serviceName]: { port: hostPort, protocol, containerPort: containerPort ?? undefined } } : {};
      const deploymentCompose = await this.keepSubvolumeBinds(
        applicationId,
        deployment.id,
        app.slug,
        app.serverId,
        deployment.composeRendered,
        renderCompose(manifest, app.slug, variablesMap, deployment.selectedServices, hostPorts, {}, [], parseExtraVolumes(deployment)),
      );
      await this.prisma.projectDeployment.update({ where: { id: deployment.id }, data: { composeRendered: deploymentCompose } });
    } else if (deployment.sourceType === 'git') {
      const { port } = parseGitComposeMeta(deployment.composeRendered, app.slug);
      if (!port) throw new BadRequestException('Não foi possível identificar a porta interna deste serviço.');
      const deploymentCompose = setGitComposeHostPort(deployment.composeRendered, port, hostPort, protocol, containerPort ?? port);
      await this.prisma.projectDeployment.update({ where: { id: deployment.id }, data: { composeRendered: deploymentCompose } });
    } else {
      throw new BadRequestException('Publicar porta não é suportado para este tipo de implantação');
    }

    const mergedCompose = await this.mergedComposeExcluding(applicationId);

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);

    onLog?.('Gravando docker-compose.yml...\n');
    const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
    if (!write.ok) throw new BadRequestException(write.message);

    onLog?.('Recriando o container...\n');
    const up = await this.ssh.runCommand(
      options,
      `cd ${dir} && sudo docker compose -p ${app.slug} up -d --force-recreate ${serviceName}`,
      120_000,
      onLog && ((chunk) => onLog(chunk)),
    );
    if (!up.ok) throw new Error(up.stdout + up.stderr || 'Falha ao recriar o container — a porta pode já estar em uso.');

    // Firewall é melhor esforço — best-effort de propósito, ver comentário de
    // `syncPublishedPortFirewallCommand`: sem ufw instalado/ativo a porta já
    // está acessível de fora mesmo assim (o bind do Docker não depende
    // disso), então uma falha aqui não pode desfazer a publicação em si.
    const firewallCmd = syncPublishedPortFirewallCommand({
      previousPort: service.publishedPort,
      previousCidr: service.publishedPortAllowedCidr,
      previousProtocol: isPublishProtocol(service.publishedPortProtocol) ? service.publishedPortProtocol : null,
      port: hostPort,
      cidr,
      protocol,
    });
    if (firewallCmd) {
      const hasUfw = await this.ssh.runCommand(options, 'command -v ufw', 10_000);
      if (hasUfw.ok) {
        const fw = await this.ssh.runCommand(options, `${firewallCmd} && sudo ufw reload`, 30_000);
        if (!fw.ok) {
          onLog?.(`Aviso: não consegui atualizar o firewall (ufw) — a porta está publicada, mas confira o firewall manualmente. ${fw.stderr || fw.message || ''}\n`);
          this.logger.warn(`Falha ao sincronizar firewall da porta ${hostPort ?? service.publishedPort} do serviço ${service.id}: ${fw.stderr || fw.message}`);
        }
      } else {
        onLog?.('ufw não encontrado neste servidor — porta publicada sem regra de firewall (configure manualmente se o servidor tiver outro firewall ativo).\n');
      }
    }

    const storedProtocol = hostPort ? protocol : null;
    await this.prisma.projectService.update({
      where: { id: service.id },
      data: { publishedPort: hostPort, publishedPortAllowedCidr: cidr, publishedPortProtocol: storedProtocol },
    });
    await this.prisma.application.update({ where: { id: applicationId }, data: { composeRendered: mergedCompose } });

    return { ok: true, publishedPort: hostPort, publishedPortAllowedCidr: cidr, publishedPortProtocol: storedProtocol };
  }

  /**
   * Adiciona um volume Docker nomeado a um serviço já implantado e recria o
   * container. O volume nomeado sobrevive a builds/redeploys — é o ponto do
   * recurso. Git delega pro `GitDeployService` (volumes moram no composeRendered);
   * catálogo grava em `extraVolumesJson` e reaplica em todo renderCompose.
   */
  async addServiceVolume(applicationId: string, serviceName: string, name: string, containerPath: string, onLog?: LogFn) {
    if (!validateVolumeName(name)) {
      throw new BadRequestException('Nome de volume inválido — letras, números, ponto, hífen ou sublinhado (até 63).');
    }
    if (!validateContainerPath(containerPath)) {
      throw new BadRequestException('Caminho no container inválido — use um caminho absoluto, ex.: /app/storage');
    }
    const { deployment, manifest, deploymentId, serviceName: svc } = await this.loadServiceForVolumes(applicationId, serviceName);
    if (!deployment) return this.gitDeploy.addServiceVolume(deploymentId, name, containerPath, onLog);

    const manifestVolNames = new Set(
      (manifest.services ?? []).filter((s) => s.name === svc).flatMap((s) => (s.volumes ?? []).map((v) => v.name)),
    );
    const current = parseExtraVolumes(deployment);
    const list = current[svc] ?? [];
    if (manifestVolNames.has(name) || list.some((v) => v.name === name)) {
      throw new BadRequestException(`O serviço já tem um volume chamado "${name}".`);
    }
    if (list.some((v) => v.containerPath === containerPath)) {
      throw new BadRequestException(`Já existe um volume montado em "${containerPath}".`);
    }
    await this.applyCatalogVolumes(applicationId, svc, deployment, manifest, { ...current, [svc]: [...list, { name, containerPath }] }, null, onLog);
    return { ok: true as const };
  }

  /** Remove um volume manual de um serviço, recria o container sem ele e apaga o
   * volume Docker (os dados vão junto). */
  async removeServiceVolume(applicationId: string, serviceName: string, name: string, onLog?: LogFn) {
    const { deployment, manifest, deploymentId, serviceName: svc } = await this.loadServiceForVolumes(applicationId, serviceName);
    if (!deployment) return this.gitDeploy.removeServiceVolume(deploymentId, name, onLog);

    const current = parseExtraVolumes(deployment);
    const list = current[svc] ?? [];
    if (!list.some((v) => v.name === name)) {
      throw new BadRequestException(`Este serviço não tem um volume manual chamado "${name}".`);
    }
    const nextList = list.filter((v) => v.name !== name);
    const next = { ...current, [svc]: nextList };
    if (nextList.length === 0) delete next[svc];
    // nome real do volume Docker no catálogo: `${slug}_${slug}_${name}` (a chave do
    // compose já leva o slug e o `-p slug` prefixa de novo).
    await this.applyCatalogVolumes(applicationId, svc, deployment, manifest, next, name, onLog);
    return { ok: true as const };
  }

  /** Carrega serviço + implantação; `deployment=null` sinaliza serviço Git (o
   * chamador delega pro GitDeployService com `deploymentId`). */
  private async loadServiceForVolumes(applicationId: string, serviceName: string) {
    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: service.deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType === 'git') {
      return { deployment: null, manifest: null as never, deploymentId: service.deploymentId, serviceName };
    }
    if (!deployment.manifestSlug) throw new BadRequestException('Não é possível adicionar volume neste serviço.');
    return { deployment, manifest: await this.liveManifest(deployment), deploymentId: service.deploymentId, serviceName };
  }

  /**
   * Re-render de fragmento do catálogo sem perder o bind do subvolume btrfs —
   * ver `preserveSubvolumeBinds`. Sem isto, publicar porta / adicionar volume /
   * adicionar serviço num projeto com serviço replicado recriava o container
   * num volume Docker VAZIO (os dados reais ficavam parados no subvolume).
   * Garante também o diretório de volume recém-criado no subvolume, senão o
   * `up -d` falha com "no such file or directory" no bind.
   */
  private async keepSubvolumeBinds(
    applicationId: string,
    deploymentId: string,
    slug: string,
    serverId: string,
    prevCompose: string | null,
    nextCompose: string,
  ): Promise<string> {
    const replicated = await this.prisma.projectService.findMany({
      where: { applicationId, deploymentId, replicationEnabled: true },
      select: { name: true },
    });
    const { compose, boundVolumes } = preserveSubvolumeBinds(prevCompose, nextCompose, slug, replicated.map((s) => s.name));
    if (boundVolumes.length > 0) await this.replication.prepareAppSubvolume(serverId, slug, boundVolumes);
    return compose;
  }

  /** Manifesto do catálogo com as imagens EM USO (guardadas no deploy): refazer o compose do manifesto puro voltava a
   * versão pro padrão do catálogo — ex.: Grafana instalado em 10.4 virava 11.4 ao publicar uma porta. */
  private async liveManifest(deployment: { id: string; manifestSlug: string | null }) {
    const manifest = this.catalog.getManifest(deployment.manifestSlug!);
    const stored = await this.prisma.projectService.findMany({ where: { deploymentId: deployment.id }, select: { name: true, image: true } });
    return applyStoredImages(manifest, stored);
  }

  /**
   * Atualiza (ou volta) a versão de um app do catálogo já instalado: troca a tag das imagens (a família inteira, nos
   * apps como o Zabbix), refaz o compose preservando portas publicadas e volumes, e baixa/recria os containers em
   * segundo plano (baixar imagem grande passa dos 20 s do pedido). Os dados ficam nos volumes.
   */
  async changeVersion(applicationId: string, deploymentId: string, imageTag: string) {
    const tag = (imageTag ?? '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tag)) throw new BadRequestException('Informe uma versão válida (ex.: 11.4.0).');
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment || deployment.applicationId !== applicationId) throw new NotFoundException('Implantação não encontrada');
    if (!deployment.manifestSlug) throw new BadRequestException('Só apps do catálogo têm troca de versão por aqui. Para o seu código, faça um novo deploy.');
    const app = await this.getOne(applicationId);

    const custom = applyDeployCustomizations(this.catalog.getManifest(deployment.manifestSlug), { imageTag: tag });
    const validation = validateManifest(custom);
    if (!validation.ok) throw new BadRequestException(`Manifesto inválido: ${validation.errors.join('; ')}`);
    if (highestRiskLevel(scanSecurityRisks(custom)) === 'blocked') throw new BadRequestException('Esta aplicação foi bloqueada pela análise de segurança.');

    const services = app.services.filter((s) => s.deploymentId === deploymentId);
    const changes = services
      .map((s) => ({ service: s, image: custom.services.find((x) => x.name === s.name)?.image }))
      .filter((c): c is { service: (typeof services)[number]; image: string } => !!c.image && c.image !== c.service.image);
    if (changes.length === 0) throw new BadRequestException('O app já está nesta versão.');

    const variablesMap: Record<string, string> = deployment.variablesJson ? JSON.parse(deployment.variablesJson) : {};
    const hostPorts = Object.fromEntries(
      services
        .filter((s) => s.publishedPort)
        .map((s) => [s.name, { port: s.publishedPort as number, protocol: (isPublishProtocol(s.publishedPortProtocol) ? s.publishedPortProtocol : 'tcp') as PublishProtocol }]),
    );
    const deploymentCompose = await this.keepSubvolumeBinds(
      applicationId,
      deploymentId,
      app.slug,
      app.serverId,
      deployment.composeRendered,
      renderCompose(custom, app.slug, variablesMap, deployment.selectedServices, hostPorts, {}, [], parseExtraVolumes(deployment)),
    );
    await this.prisma.projectDeployment.update({ where: { id: deploymentId }, data: { composeRendered: deploymentCompose } });
    for (const c of changes) await this.prisma.projectService.update({ where: { id: c.service.id }, data: { image: c.image, status: 'DEPLOYING' } });
    const mergedCompose = await this.mergedComposeExcluding(applicationId);
    await this.prisma.application.update({ where: { id: applicationId }, data: { composeRendered: mergedCompose, status: 'DEPLOYING', lastError: null } });

    void this.applyNewVersion(app, changes.map((c) => c.service), mergedCompose);
    return { ok: true as const, services: changes.map((c) => ({ name: c.service.name, image: c.image })) };
  }

  private async applyNewVersion(app: { id: string; slug: string; serverId: string }, services: { id: string; name: string }[], mergedCompose: string) {
    const names = services.map((s) => s.name).join(' ');
    try {
      const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
      const dir = appDir(app.slug);
      const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
      if (!write.ok) throw new Error(write.message);
      const pull = await this.ssh.runCommand(options, `cd ${dir} && sudo docker compose -p ${app.slug} pull ${names}`, 900_000);
      if (!pull.ok) throw new Error(`Não consegui baixar a nova versão: ${(pull.stderr || pull.stdout).trim().slice(-300)}`);
      const up = await this.ssh.runCommand(options, `cd ${dir} && sudo docker compose -p ${app.slug} up -d ${names}`, 300_000);
      if (!up.ok) throw new Error(`Falha ao subir a nova versão: ${(up.stderr || up.stdout).trim().slice(-300)}`);
      for (const s of services) await this.prisma.projectService.update({ where: { id: s.id }, data: { status: 'RUNNING' } });
      await this.prisma.application.update({ where: { id: app.id }, data: { status: 'RUNNING', lastError: null } });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Troca de versão de ${app.slug} falhou: ${message}`);
      for (const s of services) await this.prisma.projectService.update({ where: { id: s.id }, data: { status: 'ERROR' } }).catch(() => undefined);
      await this.prisma.application.update({ where: { id: app.id }, data: { status: 'ERROR', lastError: message } }).catch(() => undefined);
    }
  }

  private async applyCatalogVolumes(
    applicationId: string,
    serviceName: string,
    deployment: { id: string; selectedServices: string[]; variablesJson: string | null; composeRendered: string },
    manifest: Parameters<typeof renderCompose>[0],
    next: Record<string, { name: string; containerPath: string }[]>,
    removedRealName: string | null,
    onLog: LogFn | undefined,
  ) {
    const app = await this.getOne(applicationId);
    const variablesMap: Record<string, string> = deployment.variablesJson ? JSON.parse(deployment.variablesJson) : {};
    const deploymentCompose = await this.keepSubvolumeBinds(
      applicationId,
      deployment.id,
      app.slug,
      app.serverId,
      deployment.composeRendered,
      renderCompose(manifest, app.slug, variablesMap, deployment.selectedServices, {}, {}, [], next),
    );
    await this.prisma.projectDeployment.update({
      where: { id: deployment.id },
      data: { composeRendered: deploymentCompose, extraVolumesJson: JSON.stringify(next) },
    });

    const mergedCompose = await this.mergedComposeExcluding(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
    if (!write.ok) throw new BadRequestException(write.message);

    onLog?.('Recriando o container...\n');
    const up = await this.ssh.runCommand(
      options,
      `cd ${dir} && sudo docker compose -p ${app.slug} up -d --force-recreate ${serviceName}`,
      120_000,
      onLog && ((c) => onLog(c)),
    );
    if (!up.ok) throw new BadRequestException(up.stdout + up.stderr || 'Falha ao recriar o container');

    if (removedRealName) {
      // ponytail: `|| true` — volume preso a outro container não deve travar a operação.
      await this.ssh.runCommand(options, `sudo docker volume rm ${app.slug}_${app.slug}_${removedRealName} || true`, 30_000, onLog && ((c) => onLog(c)));
    }

    await this.prisma.application.update({ where: { id: applicationId }, data: { composeRendered: mergedCompose } });
    return { ok: true as const };
  }

  /**
   * Salva a config da aba "Avançado" (init/tini, comando, cap_add/cap_drop,
   * sysctls) de um serviço e aplica na hora — recria só esse container, os
   * outros do projeto seguem no ar. Funciona pra qualquer serviço (catálogo ou
   * Git), diferente de `setPublishedPort`, porque o override não mexe no
   * `composeRendered` de nenhuma implantação — mora só em `ProjectService.
   * advancedConfig` e é injetado por cima na hora de montar o compose final
   * (ver `mergedComposeExcluding`/`applyAdvancedConfigsToCompose`).
   */
  async setAdvancedConfig(applicationId: string, serviceName: string, config: AdvancedServiceConfig, onLog?: LogFn) {
    const app = await this.getOne(applicationId);
    const service = app.services.find((s) => s.name === serviceName);
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);

    const networkTarget = config.networkMode?.trim().replace(/^service:/, '');
    if (networkTarget && (networkTarget === serviceName || !app.services.some((s) => s.name === networkTarget))) {
      throw new BadRequestException(`Modo de rede: o serviço "${networkTarget}" precisa existir neste projeto e ser outro serviço.`);
    }

    const isEmpty =
      !config.init &&
      !config.command?.trim() &&
      !config.capAdd?.length &&
      !config.capDrop?.length &&
      !(config.sysctls && Object.keys(config.sysctls).length) &&
      !config.memoryMb &&
      !config.cpus &&
      !networkTarget;
    await this.prisma.projectService.update({ where: { id: service.id }, data: { advancedConfig: isEmpty ? Prisma.JsonNull : (config as Prisma.InputJsonValue) } });

    const mergedCompose = await this.mergedComposeExcluding(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);

    onLog?.('Gravando docker-compose.yml...\n');
    const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
    if (!write.ok) throw new BadRequestException(write.message);

    onLog?.('Recriando o container...\n');
    const up = await this.ssh.runCommand(
      options,
      `cd ${dir} && sudo docker compose -p ${app.slug} up -d --force-recreate ${serviceName}`,
      120_000,
      onLog && ((chunk) => onLog(chunk)),
    );
    if (!up.ok) throw new BadRequestException(up.stdout + up.stderr || 'Falha ao recriar o container com a nova configuração');

    await this.prisma.application.update({ where: { id: applicationId }, data: { composeRendered: mergedCompose } });

    // Entrou/saiu da rede compartilhada: o domínio deste serviço passa a
    // apontar pro container dono da rede (ou volta pro próprio).
    const services = app.services.map((s) => (s.name === serviceName ? { ...s, advancedConfig: isEmpty ? null : config } : s));
    for (const d of app.domains.filter((d) => d.serviceName === serviceName)) {
      onLog?.(`Reapontando domínio ${d.hostname}...\n`);
      await this.traefik.updateApplicationDomain(d.id, {
        serviceName,
        containerName: routeContainerName(serviceName, services) ?? service.containerName,
        containerPort: d.targetPort,
      });
    }

    return { ok: true, advancedConfig: isEmpty ? null : config };
  }

  start(id: string, onLog?: LogFn) {
    return this.composeAction(id, 'start', onLog);
  }

  stop(id: string, onLog?: LogFn) {
    return this.composeAction(id, 'stop', onLog);
  }

  restart(id: string, onLog?: LogFn) {
    return this.composeAction(id, 'restart', onLog);
  }

  /** Componentes persistidos do projeto — cada linha é um container real (ver `ProjectService`). */
  async getServices(applicationId: string) {
    await this.getOne(applicationId);
    return this.prisma.projectService.findMany({ where: { applicationId }, orderBy: { createdAt: 'asc' } });
  }

  /**
   * Corrige `Application.status`/`ProjectService.status` a partir do Docker
   * de verdade (`docker ps`) — sem isso, os dois campos só mudam quando uma
   * ação passa pelo próprio Velix (deploy, start/stop/restart), então
   * qualquer coisa fora desse caminho (a API reiniciou no meio de uma
   * implantação, o container caiu e a política de restart do Docker subiu
   * ele de novo sozinha, alguém rodou `docker restart` direto no servidor)
   * deixa o painel mostrando um status que não bate mais com a realidade —
   * chamado periodicamente por `MonitoringService`, um servidor por vez.
   *
   * Só REMOVING fica de fora — é uma implantação sendo desmontada agora, sem
   * containers esperados pra comparar. EMPTY/DEPLOYING entram: na prática, um
   * projeto que trava nesses dois por algum motivo (a API caiu no meio do
   * deploy antes de gravar o status final, por exemplo) fica preso lá pra
   * sempre sem isso — e como EMPTY também é mostrado em cinza no painel,
   * herda o mesmo bug visual que a reconciliação existe pra corrigir. Um
   * deploy genuinamente em andamento pode, na pior das hipóteses, passar por
   * um tick com status momentaneamente errado (ex.: ERROR com containers
   * subindo aos poucos) — o próprio deploy sobrescreve de volta ao terminar,
   * então o efeito é só cosmético e passa em minutos.
   */
  async reconcileServerApplications(serverId: string) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server || !server.dockerInstalled) return;

    const apps = await this.prisma.application.findMany({
      where: { serverId, status: { not: 'REMOVING' } },
      include: { services: true },
    });
    if (apps.length === 0) return;

    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const ps = await this.ssh.runCommand(options, "sudo docker ps --format '{{.Names}}|{{.Status}}'", 15_000);
    if (!ps.ok) {
      this.logger.warn(`Não foi possível conferir containers do servidor ${serverId}: ${ps.message ?? ps.stderr}`);
      return;
    }

    for (const app of apps) {
      // Um container só: `aggregateContainerStatus` nunca devolve 'ERROR'
      // pra uma lista de 1 (só existe "misto" com 2+), então o real de cada
      // serviço é sempre RUNNING ou STOPPED.
      for (const s of app.services) {
        const real = aggregateContainerStatus([s.containerName], ps.stdout) as 'RUNNING' | 'STOPPED';
        if (s.status !== real) {
          this.logger.log(`[reconcile] serviço "${app.slug}/${s.name}": ${s.status} → ${real}`);
          await this.prisma.projectService.update({ where: { id: s.id }, data: { status: real } });
        }
      }

      // `containerNames` (mantido à parte, ver deployManifestIntoProject/
      // GitDeployService.deployRepo) é a fonte pro status do projeto, não
      // `services` — projeto implantado antes da tabela `ProjectService`
      // existir pode não ter linha nenhuma lá. E `containerNames` em si
      // também é um campo que só passou a ser preenchido a partir de certa
      // versão, sem backfill — projeto de antes disso tem as duas listas
      // vazias mesmo com containers de verdade rodando. Último recurso:
      // qualquer container cujo nome comece com "${slug}_" é do projeto,
      // por convenção (`renderCompose`/`GitDeployService` sempre nomeiam
      // assim) — não depende de nenhum dado guardado.
      const containerNames =
        app.containerNames.length > 0
          ? app.containerNames
          : app.services.length > 0
            ? app.services.map((s) => s.containerName)
            : containersByPrefix(ps.stdout, app.slug);
      if (containerNames.length === 0) {
        this.logger.debug(`[reconcile] "${app.name}" (${app.slug}) sem nenhum container conhecido nem por prefixo — pulado`);
        continue;
      }
      const realAppStatus = aggregateContainerStatus(containerNames, ps.stdout);
      // Só registra MUDANÇA real, em nível log — antes era um WARN por projeto
      // a cada 2 minutos, com ou sem mudança, enchendo o log da API.
      if (realAppStatus !== app.status) {
        this.logger.log(`[reconcile] "${app.name}" (${app.slug}): ${app.status} → ${realAppStatus}`);
        await this.prisma.application.update({ where: { id: app.id }, data: { status: realAppStatus } });
      }
    }
  }

  /** Sem `log`, que pode ser grande — a lista é só pra renderizar as linhas do histórico. */
  async listDeploymentRuns(applicationId: string) {
    await this.getOne(applicationId);
    return this.prisma.projectDeploymentRun.findMany({
      where: { applicationId },
      orderBy: { startedAt: 'desc' },
      take: 30,
      select: {
        id: true,
        deploymentId: true,
        trigger: true,
        status: true,
        commitSha: true,
        commitMessage: true,
        triggeredByUserId: true,
        error: true,
        startedAt: true,
        finishedAt: true,
      },
    });
  }

  async getDeploymentRun(applicationId: string, runId: string) {
    await this.getOne(applicationId);
    const run = await this.prisma.projectDeploymentRun.findUnique({ where: { id: runId } });
    if (!run || run.applicationId !== applicationId) throw new NotFoundException('Execução de implantação não encontrada');
    return run;
  }

  /** Deploys em andamento em QUALQUER projeto — alimenta o aviso global (ver
   * DeployToast no frontend) que aparece em qualquer tela do painel, não só
   * na do serviço sendo implantado. Sem isso, um autodeploy disparado por
   * webhook enquanto ninguém está olhando a tela daquele serviço passava
   * batido até alguém entrar lá e ver o histórico. Sem `log` (pode ser
   * grande) — quem quiser o log completo abre o modal, que busca por id. */
  async listActiveDeploymentRuns() {
    const runs = await this.prisma.projectDeploymentRun.findMany({
      where: { status: 'RUNNING' },
      orderBy: { startedAt: 'desc' },
      select: {
        id: true,
        applicationId: true,
        deploymentId: true,
        trigger: true,
        startedAt: true,
        application: { select: { name: true } },
      },
    });

    // Um card por projeto: um deploy manual lançado por cima de outro deixa,
    // por um instante, duas linhas RUNNING do mesmo projeto (a antiga só vira
    // SUPERSEDED quando o processo anterior percebe que foi substituído). Sem
    // isto o aviso global mostrava os dois cards empilhados. `runs` já vem em
    // ordem decrescente de início — fica o mais recente.
    const seen = new Set<string>();
    const latestPerApp = runs.filter((r) => {
      if (seen.has(r.applicationId)) return false;
      seen.add(r.applicationId);
      return true;
    });

    // O card mostra o nome do app implantado (o serviço), não o do projeto que
    // o embrulha. Um deploy Git tem exatamente um serviço, ligado pelo
    // `deploymentId`; se não der pra resolver, cai no nome do projeto.
    const deploymentIds = latestPerApp
      .map((r) => r.deploymentId)
      .filter((id): id is string => !!id);
    const services = deploymentIds.length
      ? await this.prisma.projectService.findMany({
          where: { deploymentId: { in: deploymentIds } },
          select: { deploymentId: true, name: true, displayName: true },
        })
      : [];
    const serviceLabelByDeployment = new Map(
      services.map((s) => [s.deploymentId, s.displayName?.trim() || s.name]),
    );

    return latestPerApp.map((r) => ({
      id: r.id,
      applicationId: r.applicationId,
      applicationName:
        (r.deploymentId && serviceLabelByDeployment.get(r.deploymentId)) || r.application.name,
      deploymentId: r.deploymentId,
      trigger: r.trigger,
      startedAt: r.startedAt,
    }));
  }

  /** Ação num único serviço do projeto — diferente de `composeAction`, que mexe no projeto inteiro. */
  async serviceAction(applicationId: string, serviceName: string, action: 'start' | 'stop' | 'restart', onLog?: LogFn) {
    const app = await this.getOne(applicationId);
    const service = await this.prisma.projectService.findUnique({
      where: { applicationId_name: { applicationId, name: serviceName } },
    });
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const result = await this.ssh.runCommand(
      options,
      `cd ${dir} && sudo docker compose -p ${app.slug} ${action} ${serviceName}`,
      120_000,
      onLog && ((chunk) => onLog(chunk)),
    );
    const status = !result.ok ? 'ERROR' : action === 'stop' ? 'STOPPED' : 'RUNNING';
    await this.prisma.projectService.update({ where: { id: service.id }, data: { status } });

    // Sem isso, `Application.status` (usado na cor da lista /projects) só
    // seria corrigido no próximo tick de `reconcileServerApplications` (até
    // 2min depois) — o serviço já aparecia "ativo" na própria tela dele, mas
    // o projeto continuava cinza/vermelho na listagem até lá.
    const siblings = await this.prisma.projectService.findMany({ where: { applicationId }, select: { status: true } });
    const appStatus = aggregateStatusFromServiceStatuses(siblings.map((s) => s.status));
    if (appStatus !== app.status) {
      await this.prisma.application.update({ where: { id: applicationId }, data: { status: appStatus } });
    }

    return { ok: result.ok };
  }

  /** Apelido de exibição — só o rótulo mostrado no painel. Não mexe em
   * `name` (chave do compose/container/rota), então não recria container
   * nenhum. Mandar vazio remove o apelido e volta a mostrar o nome do
   * catálogo (ou o nome interno, se este serviço não tiver um). */
  async renameService(applicationId: string, serviceName: string, displayName: string | null | undefined) {
    const service = await this.prisma.projectService.findUnique({
      where: { applicationId_name: { applicationId, name: serviceName } },
    });
    if (!service) throw new NotFoundException(`Serviço "${serviceName}" não existe neste projeto`);
    const trimmed = displayName?.trim();
    return this.prisma.projectService.update({
      where: { id: service.id },
      data: { displayName: trimmed ? trimmed : null },
    });
  }

  /**
   * Adiciona à implantação um serviço opcional do manifesto que ainda não foi
   * incluído (ex.: OnlyOffice num Nextcloud já implantado) — reconfigura o
   * compose DESSA implantação com o conjunto completo de serviços
   * (obrigatórios + já selecionados + o novo), regrava o compose merged do
   * projeto inteiro e sobe só o que faltava; `docker compose up -d` não
   * recria containers cujo config não mudou, então o resto do projeto
   * continua no ar sem interrupção.
   */
  async addService(deploymentId: string, serviceName: string, onLog?: LogFn) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (!deployment.manifestSlug) throw new BadRequestException('Esta implantação não veio do catálogo — não tem serviços opcionais');
    const app = await this.getOne(deployment.applicationId);
    const manifest = await this.liveManifest(deployment);
    const target = optionalServices(manifest).find((s) => s.name === serviceName);
    if (!target) throw new BadRequestException(`"${serviceName}" não é um serviço opcional deste template`);
    if (deployment.selectedServices.includes(serviceName)) {
      throw new BadRequestException(`"${serviceName}" já faz parte deste projeto`);
    }

    const newSelected = [...deployment.selectedServices, serviceName];
    const includedServices = resolveIncludedServices(manifest, newSelected);
    const previouslyIncluded = new Set(resolveIncludedServices(manifest, deployment.selectedServices).map((s) => s.name));
    const newlyAdded = includedServices.filter((s) => !previouslyIncluded.has(s.name));

    const secretsMap: Record<string, string> = deployment.secretsEnc ? JSON.parse(decryptCredential(deployment.secretsEnc)) : {};
    const variablesMap: Record<string, string> = deployment.variablesJson ? JSON.parse(deployment.variablesJson) : {};

    const deploymentCompose = await this.keepSubvolumeBinds(
      deployment.applicationId,
      deploymentId,
      app.slug,
      app.serverId,
      deployment.composeRendered,
      renderCompose(manifest, app.slug, variablesMap, newSelected, {}, {}, [], parseExtraVolumes(deployment)),
    );
    const envFiles = renderServiceEnvFiles(manifest, app.slug, secretsMap, variablesMap, newSelected);
    const dir = appDir(app.slug);
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);

    await this.prisma.projectDeployment.update({ where: { id: deploymentId }, data: { composeRendered: deploymentCompose } });
    await this.prisma.projectService.createMany({
      data: newlyAdded.map((s) => ({
        applicationId: deployment.applicationId,
        deploymentId,
        name: s.name,
        image: s.image,
        containerName: `${app.slug}_${s.name}`,
        required: !s.optional,
        status: 'DEPLOYING' as const,
      })),
      skipDuplicates: true,
    });

    const mergedCompose = await this.mergedComposeExcluding(deployment.applicationId);

    try {
      onLog?.('Gravando docker-compose.yml atualizado...\n');
      const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
      if (!write.ok) throw new Error(write.message);

      for (const [svcName, content] of Object.entries(envFiles)) {
        onLog?.(`Gravando segredos de "${svcName}"...\n`);
        const writeEnv = await this.ssh.writeRemoteFile(options, `${dir}/secrets/${svcName}.env`, content, '600');
        if (!writeEnv.ok) throw new Error(writeEnv.message);
      }

      onLog?.('Subindo o novo serviço (docker compose up -d)...\n');
      const up = await this.ssh.runCommand(
        options,
        `cd ${dir} && sudo docker compose -p ${app.slug} up -d`,
        300_000,
        onLog && ((chunk) => onLog(chunk)),
      );
      if (!up.ok) throw new Error(up.stdout + up.stderr || 'Falha ao subir o novo serviço');

      onLog?.('Aguardando o novo serviço ficar de pé...\n');
      const expectedNew = newlyAdded.map((s) => `${app.slug}_${s.name}`);
      const running = await this.waitForContainers(options, expectedNew, onLog);
      if (!running) throw new Error('O novo serviço não ficou de pé a tempo — confira os logs.');

      await this.prisma.projectDeployment.update({ where: { id: deploymentId }, data: { selectedServices: newSelected } });
      await this.prisma.application.update({
        where: { id: deployment.applicationId },
        data: {
          containerNames: [...app.containerNames, ...expectedNew],
          composeRendered: mergedCompose,
          status: 'RUNNING',
          lastError: null,
        },
      });
      await this.prisma.projectService.updateMany({
        where: { deploymentId, name: { in: newlyAdded.map((s) => s.name) } },
        data: { status: 'RUNNING' },
      });
      onLog?.('Serviço adicionado com sucesso.\n');
      return { ok: true, applicationId: deployment.applicationId, serviceName };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao adicionar serviço';
      await this.prisma.projectService.updateMany({
        where: { deploymentId, name: { in: newlyAdded.map((s) => s.name) } },
        data: { status: 'ERROR' },
      });
      await this.prisma.application.update({ where: { id: deployment.applicationId }, data: { lastError: message } });
      return { ok: false, applicationId: deployment.applicationId, error: message };
    }
  }

  /**
   * Remove UMA implantação do projeto (ex.: tirar o Postgres avulso, mantendo
   * o resto no ar) — derruba só os containers dela e regrava o compose do
   * projeto sem essa implantação; diferente de `remove`, que apaga o projeto
   * inteiro.
   */
  async removeService(applicationId: string, deploymentId: string, onLog?: LogFn) {
    const app = await this.getOne(applicationId);
    const deployment = app.deployments.find((d) => d.id === deploymentId);
    if (!deployment) throw new NotFoundException('Implantação não encontrada neste projeto');
    const services = app.services.filter((s) => s.deploymentId === deploymentId);

    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);
    const serviceNames = services.map((s) => s.name).join(' ');

    onLog?.('Removendo os containers deste serviço...\n');
    if (serviceNames) {
      await this.ssh.runCommand(options, `cd ${dir} && sudo docker compose -p ${app.slug} rm -sf ${serviceNames}`, 60_000, onLog && ((chunk) => onLog(chunk)));
    }

    const mergedCompose = await this.mergedComposeExcluding(applicationId, deploymentId);
    onLog?.('Gravando docker-compose.yml sem este serviço...\n');
    const write = await this.ssh.writeRemoteFile(options, `${dir}/docker-compose.yml`, mergedCompose, '644');
    if (!write.ok) throw new Error(write.message);

    if (mergedCompose.trim()) {
      await this.ssh.runCommand(
        options,
        `cd ${dir} && sudo docker compose -p ${app.slug} up -d --remove-orphans`,
        120_000,
        onLog && ((chunk) => onLog(chunk)),
      );
    }

    await this.prisma.projectDeployment.delete({ where: { id: deploymentId } });
    await this.prisma.application.update({
      where: { id: applicationId },
      data: {
        composeRendered: mergedCompose,
        containerNames: app.containerNames.filter((name) => !services.some((s) => s.containerName === name)),
      },
    });

    onLog?.('Serviço removido.\n');
    return { ok: true };
  }

  /**
   * Move UMA implantação (com todos os serviços dela) pra outro projeto no
   * MESMO servidor — diferente de `removeService`, não é descartável: o
   * container é recriado com o nome/rede do projeto de destino (o slug do
   * projeto está embutido no `container_name` e no caminho do compose no
   * disco, não dá pra só trocar uma FK e fingir que moveu de verdade).
   *
   * Os dados sobrevivem porque o volume recriado é PINADO (`name:` no
   * compose) no volume Docker real que já existia sob o projeto antigo —
   * ver `volumeNameOverrides` em `renderCompose`. Sem isso, o container novo
   * nasceria com um volume vazio (nome derivado do slug novo).
   *
   * Ordem importa pela segurança do dado: para os containers antigos ANTES
   * de subir os novos (nunca os dois ao mesmo tempo) — dois processos de
   * banco escrevendo no mesmo volume ao mesmo tempo corrompe o datadir. Isso
   * custa um restart curto do serviço, aceito de propósito em troca de não
   * arriscar rodar dois donos do mesmo volume simultaneamente.
   *
   * Só implantações do catálogo por enquanto — implantação Git tem o próprio
   * jeito de montar compose (a partir do build, não de um manifesto), então
   * mover ela exigiria replicar aquela lógica aqui; escopo deixado de fora
   * até aparecer um pedido de verdade por isso.
   */
  async moveDeployment(deploymentId: string, targetApplicationId: string, onLog?: LogFn) {
    const deployment = await this.prisma.projectDeployment.findUnique({ where: { id: deploymentId } });
    if (!deployment) throw new NotFoundException('Implantação não encontrada');
    if (deployment.sourceType !== 'catalog' || !deployment.manifestSlug) {
      throw new BadRequestException('Mover implantação só é suportado pra serviços do catálogo por enquanto.');
    }
    if (deployment.applicationId === targetApplicationId) {
      throw new BadRequestException('A implantação já está neste projeto.');
    }

    const sourceApp = await this.getOne(deployment.applicationId);
    const destApp = await this.getOne(targetApplicationId);
    if (sourceApp.serverId !== destApp.serverId) {
      throw new BadRequestException('Só dá pra mover entre projetos do mesmo servidor.');
    }

    const services = sourceApp.services.filter((s) => s.deploymentId === deploymentId);
    const destExistingNames = new Set(destApp.services.map((s) => s.name));
    const conflict = services.find((s) => destExistingNames.has(s.name));
    if (conflict) throw new BadRequestException(`O projeto de destino já tem um serviço chamado "${conflict.name}".`);

    const manifest = await this.liveManifest(deployment);
    const included = resolveIncludedServices(manifest, deployment.selectedServices);
    const secretsMap: Record<string, string> = deployment.secretsEnc ? JSON.parse(decryptCredential(deployment.secretsEnc)) : {};
    const variablesMap: Record<string, string> = deployment.variablesJson ? JSON.parse(deployment.variablesJson) : {};

    // Volume novo pinado no volume real do projeto antigo (ver docstring) —
    // o nome real que docker compose gera é `${slug}_${slug}_${volume}`
    // porque `renderCompose` já embute o slug na CHAVE do volume, e o
    // `-p slug` do compose prefixa de novo por cima.
    const extraVolumes = parseExtraVolumes(deployment);
    const volumeNames = Array.from(
      new Set([
        ...included.flatMap((s) => s.volumes ?? []).map((v) => v.name),
        ...Object.values(extraVolumes).flat().map((v) => v.name),
      ]),
    );
    const volumeNameOverrides = Object.fromEntries(volumeNames.map((n) => [n, `${sourceApp.slug}_${sourceApp.slug}_${n}`]));

    const destDeploymentCompose = renderCompose(manifest, destApp.slug, variablesMap, deployment.selectedServices, {}, volumeNameOverrides, [], extraVolumes);
    const envFiles = renderServiceEnvFiles(manifest, destApp.slug, secretsMap, variablesMap, deployment.selectedServices);
    const expectedNewNames = included.map((s) => `${destApp.slug}_${s.name}`);

    const { options } = await this.servers.getServerWithConnectOptions(sourceApp.serverId);
    const sourceDir = appDir(sourceApp.slug);
    const destDir = appDir(destApp.slug);
    const serviceNames = services.map((s) => s.name).join(' ');

    onLog?.('Parando os containers no projeto atual (dados preservados no volume)...\n');
    if (serviceNames) {
      await this.ssh.runCommand(options, `cd ${sourceDir} && sudo docker compose -p ${sourceApp.slug} rm -sf ${serviceNames}`, 60_000, onLog && ((chunk) => onLog(chunk)));
    }

    onLog?.(`Preparando ${destDir}...\n`);
    const mkdir = await this.ssh.runCommand(options, `sudo mkdir -p ${destDir}/secrets`, 15_000);
    if (!mkdir.ok) throw new Error(`Falha ao criar diretório no servidor: ${mkdir.stderr || mkdir.message}`);

    for (const [svcName, content] of Object.entries(envFiles)) {
      onLog?.(`Gravando segredos de "${svcName}"...\n`);
      const writeEnv = await this.ssh.writeRemoteFile(options, `${destDir}/secrets/${svcName}.env`, content, '600');
      if (!writeEnv.ok) throw new Error(writeEnv.message);
    }

    // Compose final do destino JÁ incluindo esta implantação — o registro no
    // banco ainda não mudou de projeto, então dá pra buscar "as outras
    // implantações do destino" sem precisar excluir nada.
    const destOtherDeployments = await this.prisma.projectDeployment.findMany({ where: { applicationId: targetApplicationId } });
    const destMergedCompose = await this.withAdvancedConfigs(
      targetApplicationId,
      mergeComposeFragments([...destOtherDeployments.map((d) => d.composeRendered), destDeploymentCompose]),
    );

    onLog?.('Gravando docker-compose.yml do destino...\n');
    const write = await this.ssh.writeRemoteFile(options, `${destDir}/docker-compose.yml`, destMergedCompose, '644');
    if (!write.ok) throw new Error(write.message);

    await this.ssh.runCommand(options, `sudo docker network create ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);

    onLog?.('Subindo os containers no projeto de destino...\n');
    const up = await this.ssh.runCommand(options, `cd ${destDir} && sudo docker compose -p ${destApp.slug} up -d`, 300_000, onLog && ((chunk) => onLog(chunk)));
    if (!up.ok) {
      throw new Error(
        (up.stdout + up.stderr || 'Falha ao subir os containers no destino') +
          '\n\nOs containers antigos já foram parados — corrija o problema e tente mover de novo, ou reimplante no projeto original.',
      );
    }

    onLog?.('Aguardando os containers ficarem de pé...\n');
    const running = await this.waitForContainers(options, expectedNewNames, onLog);
    if (!running) {
      throw new Error('Os containers não ficaram de pé a tempo no destino — confira os logs. Os containers antigos já foram parados.');
    }

    // Backups locais (não enviados a destino remoto) deste serviço ficam na
    // pasta compartilhada do projeto — só os arquivos deste serviço são
    // movidos (glob âncora igual ao de pruneBackupsCommand), o resto da
    // pasta do projeto antigo continua intocado.
    const sourceBackupDir = `${sourceDir}/backups`;
    const destBackupDir = `${destDir}/backups`;
    for (const s of services) {
      const pattern = `${s.name}-????-??-??T*.sql.gz`;
      await this.ssh.runCommand(
        options,
        `sudo mkdir -p ${destBackupDir} && test -d ${shellSingleQuote(sourceBackupDir)} && sudo bash -c ${shellSingleQuote(`shopt -s nullglob; mv ${shellSingleQuote(sourceBackupDir)}/${pattern} ${shellSingleQuote(destBackupDir)}/ 2>/dev/null || true`)}`,
        30_000,
      ).catch(() => undefined);
    }

    // Domínios apontados pra algum serviço movido: reescreve a rota do
    // Traefik pro container novo e migra o registro pro projeto novo.
    const movedServiceNames = new Set(services.map((s) => s.name));
    const domainsToMove = sourceApp.domains.filter((d) => d.serviceName && movedServiceNames.has(d.serviceName));
    // com rede compartilhada a rota vai pro container do dono (ver routeContainerName)
    const destServices = [...destApp.services, ...services.map((s) => ({ ...s, containerName: `${destApp.slug}_${s.name}` }))];
    for (const d of domainsToMove) {
      onLog?.(`Reapontando domínio ${d.hostname}...\n`);
      await this.traefik.updateApplicationDomain(d.id, {
        serviceName: d.serviceName!,
        containerName: routeContainerName(d.serviceName!, destServices) ?? `${destApp.slug}_${d.serviceName}`,
        containerPort: d.targetPort,
      });
      await this.prisma.domain.update({ where: { id: d.id }, data: { applicationId: targetApplicationId } });
    }

    // Só agora, com tudo confirmado no ar, regrava o compose do projeto
    // antigo sem esta implantação (mesma lógica de removeService).
    const sourceMergedCompose = await this.mergedComposeExcluding(deployment.applicationId, deploymentId);
    await this.ssh.writeRemoteFile(options, `${sourceDir}/docker-compose.yml`, sourceMergedCompose, '644');
    if (sourceMergedCompose.trim()) {
      await this.ssh.runCommand(options, `cd ${sourceDir} && sudo docker compose -p ${sourceApp.slug} up -d --remove-orphans`, 60_000).catch(() => undefined);
    }

    await this.prisma.$transaction([
      this.prisma.projectDeployment.update({ where: { id: deploymentId }, data: { applicationId: targetApplicationId, composeRendered: destDeploymentCompose } }),
      // Por nome, não por índice: `services` (linhas do banco) e `included`
      // (resolvido do manifesto) não têm garantia de estar na mesma ordem.
      ...services.map((s) =>
        this.prisma.projectService.update({
          where: { id: s.id },
          data: { applicationId: targetApplicationId, containerName: `${destApp.slug}_${s.name}`, status: 'RUNNING' as const },
        }),
      ),
      this.prisma.application.update({
        where: { id: targetApplicationId },
        data: {
          containerNames: [...destApp.containerNames, ...expectedNewNames],
          composeRendered: destMergedCompose,
          status: 'RUNNING',
          lastError: null,
        },
      }),
      this.prisma.application.update({
        where: { id: deployment.applicationId },
        data: {
          containerNames: sourceApp.containerNames.filter((name) => !services.some((s) => s.containerName === name)),
          composeRendered: sourceMergedCompose,
        },
      }),
    ]);

    onLog?.('Serviço movido com sucesso.\n');
    return { ok: true, applicationId: targetApplicationId };
  }

  async remove(id: string, onLog?: LogFn) {
    const app = await this.getOne(id);
    // App instalado no host (UniFi OS Server): o desinstalador oficial é que
    // apaga — remover só o projeto deixaria o app rodando sem dono no painel.
    if (await this.prisma.hostInstall.findUnique({ where: { applicationId: id }, select: { id: true } }).catch(() => null)) {
      throw new BadRequestException('Este projeto tem um app instalado no servidor (UniFi OS Server). Desinstale ele pela tela do projeto antes de remover.');
    }
    await this.prisma.application.update({ where: { id }, data: { status: 'REMOVING' } });
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const dir = appDir(app.slug);

    if (app.services.length > 0) {
      onLog?.('Removendo containers e volumes do projeto...\n');
      await this.ssh.runCommand(options, `cd ${dir} && sudo docker compose -p ${app.slug} down -v`, 120_000, onLog && ((chunk) => onLog(chunk)));
    }

    onLog?.(`Removendo diretório ${dir}...\n`);
    await this.ssh.runCommand(options, `sudo rm -rf ${dir}`, 15_000);

    for (const domain of app.domains) {
      await this.traefik.deleteDomain(domain.id).catch(() => undefined);
    }

    await this.prisma.application.delete({ where: { id } });
    return { ok: true };
  }
}

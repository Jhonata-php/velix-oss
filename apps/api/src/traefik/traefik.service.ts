import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { ServersService } from '../servers/servers.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { GitHubAppService } from '../git-accounts/github-app.service';
import { CreateDomainDto } from './dto/create-domain.dto';
import {
  PROXY_NETWORK,
  TRAEFIK_CONTAINER,
  SHARED_PROXY_MARKER,
  explainAcmeLog,
  traefikNeedsUpgrade,
  TRAEFIK_IMAGE,
  VELIX_ROOT,
  TRAEFIK_DIR,
  TRAEFIK_DYNAMIC_DIR,
  TRAEFIK_CERTS_DIR,
  TRAEFIK_LOGS_DIR,
  PANEL_DOMAIN_ROUTER_NAME,
  isContainerUp,
  isValidAcmeEmail,
  parseTraefikVersion,
  renderComposeFile,
  renderDynamicRoute,
  renderDynamicRouteToContainer,
  renderDynamicRouteToHostHttps,
  renderStaticConfig,
  systemPagesFiles,
  pagesUpCommand,
  routerName,
  upsertEnvVar,
  getEnvVar,
} from './traefik.util';
import { checkDns, type DnsCheckResult } from './dns.util';
import { findCertificateInAcmeJson, parseCertificate, type CertificateInfo } from './certificate.util';

type LogFn = (line: string) => void;

@Injectable()
export class TraefikService implements OnModuleInit {
  private readonly logger = new Logger(TraefikService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly servers: ServersService,
    private readonly cloudflare: CloudflareService,
    private readonly githubApp: GitHubAppService,
  ) {}

  onModuleInit() {
    // Logo depois de uma atualização do painel: serve pros servidores que ficaram com o Traefik antigo.
    setTimeout(() => void this.upgradeOutdatedTraefik().catch(() => undefined), 5 * 60_000).unref?.();
  }

  /**
   * Traefik instalado pelo painel num servidor ANTES da versão atual (ex.: v3.3) não consegue ler o Docker 29
   * ("client version 1.24 is too old"): o provedor do Docker quebra e o log enche de erro a cada 10 s — rotas por
   * rótulo do Docker nunca existem (as por arquivo, de apps, continuam). Aqui o Velix atualiza sozinho para a
   * imagem atual (mesma config, só troca a tag e recria o container; a queda é de poucos segundos).
   * Não mexe no Traefik compartilhado do servidor do painel (esse é do instalador).
   */
  @Cron('15 4 * * *')
  async upgradeOutdatedTraefik(): Promise<void> {
    const servers = await this.prisma.server.findMany({ where: { traefikInstalled: true }, select: { id: true, name: true } });
    for (const srv of servers) {
      try {
        const { options } = await this.servers.getServerWithConnectOptions(srv.id);
        const probe = await this.ssh.runCommand(
          options,
          `sudo test -f ${TRAEFIK_DIR}/docker-compose.yml && sudo test ! -f ${SHARED_PROXY_MARKER} && sudo sed -n 's/^[[:space:]]*image:[[:space:]]*//p' ${TRAEFIK_DIR}/docker-compose.yml | head -1`,
          20_000,
        );
        if (!probe.ok || !traefikNeedsUpgrade(probe.stdout.trim() || null)) continue;
        this.logger.log(`Atualizando o Traefik de ${srv.name} (${probe.stdout.trim()} → ${TRAEFIK_IMAGE})`);
        await this.writeRemoteFile(options, `${TRAEFIK_DIR}/docker-compose.yml`, renderComposeFile(), '644');
        const up = await this.ssh.runCommand(options, `cd ${TRAEFIK_DIR} && sudo docker compose pull && sudo docker compose up -d`, 300_000);
        if (!up.ok) this.logger.warn(`Atualizar o Traefik de ${srv.name} falhou: ${(up.stderr || up.message || '').trim().slice(0, 200)}`);
      } catch (err) {
        this.logger.warn(`Atualizar o Traefik de ${srv.name}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  /** Escreve um arquivo no servidor remoto — ver SshService.writeRemoteFile. */
  private async writeRemoteFile(options: SshConnectOptions, remotePath: string, content: string, mode = '644') {
    const result = await this.ssh.writeRemoteFile(options, remotePath, content, mode);
    if (!result.ok) throw new BadRequestException(result.message);
  }

  private async waitForTraefik(options: SshConnectOptions, onLog?: LogFn, attempts = 12, delayMs = 5000) {
    for (let i = 0; i < attempts; i++) {
      const check = await this.ssh.runCommand(
        options,
        `sudo docker ps --filter name=${TRAEFIK_CONTAINER} --format '{{.Status}}'`,
        15_000,
      );
      if (isContainerUp(check.stdout)) return true;
      onLog?.(`Ainda subindo... (tentativa ${i + 1}/${attempts})\n`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return false;
  }

  private async readTraefikVersion(options: SshConnectOptions): Promise<string | null> {
    const res = await this.ssh.runCommand(options, `sudo docker exec ${TRAEFIK_CONTAINER} traefik version`, 15_000);
    return parseTraefikVersion(res.stdout);
  }

  /** Garante as páginas de sistema do Velix no servidor (container velix-pages,
   * middlewares de erro, catch-all e manutenção) — chamado na instalação do
   * Traefik e de novo, defensivamente, a cada domínio anexado/atualizado, pra
   * cobrir quem instalou o Traefik antes dessas páginas existirem. Falhar ao
   * subir o container não bloqueia o domínio: sem ele, volta o erro cru. */
  private async ensureSystemPagesConfig(options: SshConnectOptions) {
    for (const f of systemPagesFiles()) await this.writeRemoteFile(options, f.path, f.content, f.mode);
    const up = await this.ssh.runCommand(options, pagesUpCommand(), 180_000);
    if (!up.ok) this.logger.warn(`Páginas de sistema (velix-pages) não subiram: ${(up.stderr || up.message || '').trim().slice(0, 200)}`);
  }

  async installTraefik(serverId: string, opts: { acmeEmail?: string }, onLog?: LogFn) {
    const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
    if (!server.dockerInstalled) {
      throw new BadRequestException('Instale o Docker neste servidor antes do Traefik');
    }
    if (!(await this.cloudflare.hasAccount())) {
      throw new BadRequestException('Conecte uma conta Cloudflare em Configurações — o SSL automático (DNS-01) precisa dela');
    }
    // ponytail-bugfix: um valor default tipo "admin@velix.local" parece
    // inofensivo mas o Let's Encrypt rejeita a CONTA ACME inteira com esse
    // contato (TLD .local não é público) — toda emissão de certificado falha
    // depois, sem nenhum erro visível na instalação em si. Por isso exigido
    // aqui, não só sugerido.
    if (!opts.acmeEmail || !isValidAcmeEmail(opts.acmeEmail)) {
      throw new BadRequestException('Informe um e-mail de contato válido para o Let\'s Encrypt (com domínio público, ex.: voce@seudominio.com)');
    }
    const stream: LogFn | undefined = onLog && ((chunk) => onLog(chunk));

    const shared = await this.ssh.runCommand(options, `sudo test -f ${SHARED_PROXY_MARKER} && echo yes`, 15_000);
    if (shared.stdout.includes('yes')) {
      return {
        ok: true,
        output:
          'Este servidor já usa o Traefik do próprio Velix, que também atende as aplicações do painel. Não há nada a instalar — pode associar domínios direto.\n',
        version: null,
      };
    }

    onLog?.('Verificando se as portas 80 e 443 estão livres...\n');
    const ports = await this.ssh.runCommand(options, "sudo ss -ltnH '( sport = :80 or sport = :443 )' 2>/dev/null", 15_000);
    if (ports.stdout.trim()) {
      // No servidor onde o Velix roda com domínio, quem está nas portas é o
      // Traefik do próprio painel. Dizer só "portas em uso" mandaria o usuário
      // caçar um culpado que é o próprio Velix — e removê-lo derrubaria o painel.
      const ownTraefik = server.isLocal && ports.stdout.includes(':80');
      return {
        ok: false,
        output: ownTraefik
          ? `As portas 80/443 estão ocupadas pelo Traefik do próprio Velix, que atende o painel neste servidor.\n\nNão remova esse Traefik: o painel fica inacessível. Para publicar aplicações com domínio aqui, use um servidor separado por enquanto — reaproveitar o Traefik do painel para rotas de aplicação ainda não é suportado.\n\nPortas em uso:\n${ports.stdout}`
          : `As portas 80/443 já estão em uso neste servidor:\n${ports.stdout}\nLibere-as (por exemplo, removendo EasyPanel/Nginx) antes de instalar o Traefik do Velix.`,
        version: null,
      };
    }

    onLog?.(`Criando rede Docker ${PROXY_NETWORK}...\n`);
    await this.ssh.runCommand(options, `sudo docker network create ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);

    onLog?.(`Criando estrutura em ${TRAEFIK_DIR}...\n`);
    await this.ssh.runCommand(options, `sudo mkdir -p ${TRAEFIK_DYNAMIC_DIR} ${TRAEFIK_CERTS_DIR} ${TRAEFIK_LOGS_DIR}`, 15_000);

    const token = await this.cloudflare.getTokenForDnsChallenge();

    onLog?.('Gravando configuração do Traefik...\n');
    await this.writeRemoteFile(options, `${TRAEFIK_DIR}/traefik.yml`, renderStaticConfig(opts.acmeEmail), '644');
    await this.writeRemoteFile(options, `${TRAEFIK_DIR}/docker-compose.yml`, renderComposeFile(), '644');
    await this.writeRemoteFile(options, `${TRAEFIK_DIR}/.env`, `CF_DNS_API_TOKEN=${token}\n`, '600');
    await this.ensureSystemPagesConfig(options);

    onLog?.('Subindo o Traefik (docker compose up -d)...\n');
    const up = await this.ssh.runCommand(options, `cd ${TRAEFIK_DIR} && sudo docker compose up -d`, 180_000, stream);
    if (!up.ok) {
      return { ok: false, output: up.stdout + up.stderr, version: null };
    }

    onLog?.('Aguardando o Traefik ficar de pé...\n');
    const running = await this.waitForTraefik(options, onLog);
    const version = running ? await this.readTraefikVersion(options) : null;

    await this.prisma.server.update({
      where: { id: serverId },
      data: { traefikInstalled: running, traefikVersion: version, ...(running ? { platformState: 'READY' } : { platformState: 'ERROR' }) },
    });

    return { ok: running, output: up.stdout, version };
  }

  async traefikStatus(serverId: string) {
    const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
    const cloudflareConnected = await this.cloudflare.hasAccount();
    if (!server.dockerInstalled) {
      return { installed: false as const, dockerInstalled: false, cloudflareConnected };
    }
    const ps = await this.ssh.runCommand(
      options,
      `sudo docker ps --filter name=${TRAEFIK_CONTAINER} --format '{{.Status}}'`,
      15_000,
    );
    const running = ps.ok && isContainerUp(ps.stdout);

    // Três situações diferentes com o mesmo nome de container:
    //
    // 1. Instalado pelo painel — tem o docker-compose.yml em TRAEFIK_DIR.
    // 2. O Traefik do próprio Velix, no servidor onde ele roda, configurado
    //    pelo instalador para também servir o painel (marcador presente). Desde
    //    que o instalador passou a habilitar o provedor de arquivo, este caso
    //    é utilizável e não precisa de um segundo Traefik.
    // 3. Um Traefik de terceiros ocupando 80/443 — aí sim não dá pra usar.
    //
    // Sem essa distinção, o caso 2 caía no 3 e o painel pedia pra instalar um
    // Traefik que colidiria de porta com o que já estava ali servindo ele mesmo.
    const probe = running
      ? await this.ssh.runCommand(
          options,
          `sudo test -f ${TRAEFIK_DIR}/docker-compose.yml && echo own; sudo test -f ${SHARED_PROXY_MARKER} && echo shared`,
          15_000,
        )
      : null;

    const installedByPanel = !!probe?.stdout.includes('own');
    const sharedWithPanel = !!probe?.stdout.includes('shared');
    const managed = installedByPanel || sharedWithPanel;
    const foreign = running && !managed;

    const version = managed ? (await this.readTraefikVersion(options)) ?? server.traefikVersion : null;

    // Traefik gerenciado e de pé = plataforma pronta. No servidor do próprio
    // painel o Traefik vem do install.sh (nunca passou por installTraefik),
    // então o estado ficava "Não preparado" pra sempre — e esse servidor não
    // podia ser escolhido como standby da replicação.
    const readyNow = managed && running && server.platformState !== 'READY' && server.platformState !== 'PREPARING';
    if (managed !== server.traefikInstalled || readyNow) {
      await this.prisma.server.update({
        where: { id: serverId },
        data: { traefikInstalled: managed, traefikVersion: version, ...(readyNow ? { platformState: 'READY' } : {}) },
      });
    }

    const domainsCount = await this.prisma.domain.count({ where: { serverId } });

    return {
      installed: managed,
      dockerInstalled: true,
      cloudflareConnected,
      version,
      running: managed,
      /** Traefik de terceiros nas portas 80/443 — não dá pra usar nem instalar. */
      foreignTraefik: foreign,
      /** É o Traefik do próprio Velix, servindo também as aplicações do painel.
       * A tela usa pra explicar que não há nada a instalar aqui. */
      sharedWithPanel,
      network: PROXY_NETWORK,
      ports: { http: 80, https: 443 },
      publicIp: server.publicIp,
      domainsCount,
      statusText: ps.stdout.trim() || null,
    };
  }

  async uninstallTraefik(serverId: string, onLog?: LogFn) {
    const { options } = await this.servers.getServerWithConnectOptions(serverId);

    // Sem esta guarda, o caminho de baixo cai no `docker rm -f velix-traefik` e
    // mata o Traefik que serve o PRÓPRIO painel — o usuário perderia o acesso
    // ao Velix clicando em "desinstalar" numa tela do Velix, sem volta pela
    // interface. Desfazer isso é papel do instalador, não de um botão.
    const shared = await this.ssh.runCommand(options, `sudo test -f ${SHARED_PROXY_MARKER} && echo yes`, 15_000);
    if (shared.stdout.includes('yes')) {
      throw new BadRequestException(
        'Este Traefik atende o próprio painel do Velix — removê-lo deixaria o Velix inacessível. Para desativá-lo, reinstale o Velix sem domínio.',
      );
    }

    const stream: LogFn | undefined = onLog && ((chunk) => onLog(chunk));

    onLog?.('Parando e removendo o Traefik...\n');
    await this.ssh.runCommand(
      options,
      `cd ${TRAEFIK_DIR} && sudo docker compose down 2>/dev/null || sudo docker rm -f ${TRAEFIK_CONTAINER} 2>/dev/null || true`,
      60_000,
      stream,
    );

    onLog?.(`Removendo configuração (${TRAEFIK_DIR})...\n`);
    await this.ssh.runCommand(options, `sudo rm -rf ${TRAEFIK_DIR}`, 15_000);

    // ponytail: tenta remover a rede, mas ignora falha — se alguma aplicação
    // ainda estiver conectada a ela, a rede fica (correto), sem travar o uninstall.
    await this.ssh.runCommand(options, `sudo docker network rm ${PROXY_NETWORK} 2>/dev/null || true`, 15_000);

    await this.prisma.server.update({
      where: { id: serverId },
      data: { traefikInstalled: false, traefikVersion: null, platformState: 'NOT_PREPARED' },
    });

    return { ok: true };
  }

  /** Fluxo "Preparar servidor para o Velix" — encadeia Docker + rede + Traefik. */
  async prepareServer(serverId: string, opts: { acmeEmail?: string }, onLog?: LogFn) {
    await this.prisma.server.update({ where: { id: serverId }, data: { platformState: 'PREPARING' } });
    try {
      const { server } = await this.servers.getServerWithConnectOptions(serverId);

      if (!server.dockerInstalled) {
        onLog?.('== Instalando Docker ==\n');
        const docker = await this.servers.installDocker(serverId, onLog);
        if (!docker.ok) {
          await this.prisma.server.update({ where: { id: serverId }, data: { platformState: 'ERROR' } });
          return { ok: false, output: docker.output };
        }
      } else {
        onLog?.('Docker já instalado.\n');
      }

      onLog?.('== Instalando Traefik ==\n');
      const traefik = await this.installTraefik(serverId, opts, onLog);
      if (!traefik.ok) {
        await this.prisma.server.update({ where: { id: serverId }, data: { platformState: 'ERROR' } });
        return traefik;
      }
      // installTraefik já marca platformState=READY em caso de sucesso.
      onLog?.('== Servidor pronto para o Velix ==\n');
      return { ok: true };
    } catch (err) {
      await this.prisma.server.update({ where: { id: serverId }, data: { platformState: 'ERROR' } });
      throw err;
    }
  }

  // ---- Domínios ----

  /** Todos os domínios de todos os servidores/projetos, pra aba Domínios. */
  async listAllDomains() {
    const rows = await this.prisma.domain.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        hostname: true,
        status: true,
        lastError: true,
        serviceName: true,
        targetPort: true,
        proxied: true,
        maintenanceEnabled: true,
        lastProbeOk: true,
        lastProbeMs: true,
        certExpiresAt: true,
        createdAt: true,
        application: { select: { id: true, name: true } },
        server: { select: { id: true, name: true, isLocal: true } },
      },
    });
    return rows;
  }

  async listDomains(serverId: string) {
    return this.prisma.domain.findMany({ where: { serverId }, orderBy: { createdAt: 'desc' } });
  }

  private async upsertCloudflareRecord(hostname: string, ip: string, proxied: boolean) {
    const zones = await this.cloudflare.listZones();
    const zone = zones
      .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (!zone) throw new Error(`Nenhuma zona Cloudflare encontrada para ${hostname}`);
    const records = await this.cloudflare.listRecords(zone.id);
    const existing = records.find((r) => r.name === hostname && r.type === 'A');
    const record = existing
      ? await this.cloudflare.updateRecord(zone.id, existing.id, { content: ip, proxied })
      : await this.cloudflare.createRecord(zone.id, { type: 'A', name: hostname, content: ip, proxied });
    return { recordId: record.id, zoneId: zone.id };
  }

  /**
   * Garante que o Traefik compartilhado do servidor local (ver
   * SHARED_PROXY_MARKER) tem o token da Cloudflare atualizado antes de emitir
   * um certificado. O resolvedor "velix-le" usa DNS-01 via Cloudflare — sem o
   * token, a emissão nunca completa, e o domínio fica preso em "verificando"
   * pra sempre sem nenhum erro visível, porque a rota HTTP já funciona (só o
   * certificado é que não sai).
   *
   * Não mexe em nada quando: o servidor não é o local, o Traefik dali não é o
   * compartilhado (é um instalado pelo painel, que já recebe o token na
   * própria instalação — ver installTraefik), ou o token já está sincronizado
   * (evita reiniciar o Traefik à toa a cada domínio novo).
   */
  private async ensureSharedProxyCloudflareToken(
    server: { id: string; isLocal: boolean },
    options: SshConnectOptions,
  ) {
    if (!server.isLocal) return;

    const shared = await this.ssh.runCommand(options, `sudo test -f ${SHARED_PROXY_MARKER} && echo yes`, 15_000);
    if (!shared.stdout.includes('yes')) return;

    if (!(await this.cloudflare.hasAccount())) {
      throw new BadRequestException(
        'Este servidor publica domínios via Cloudflare (validação DNS) — conecte uma conta Cloudflare em Configurações antes de associar um domínio aqui.',
      );
    }

    const token = await this.cloudflare.getTokenForDnsChallenge();
    const envPath = `${VELIX_ROOT}/.env`;

    const current = await this.ssh.runCommand(options, `sudo cat ${envPath}`, 15_000);
    if (!current.ok) throw new BadRequestException('Não foi possível ler a configuração do servidor para sincronizar o token da Cloudflare.');

    const updated = upsertEnvVar(current.stdout, 'CF_DNS_API_TOKEN', token);
    if (updated === current.stdout) return; // já sincronizado

    await this.writeRemoteFile(options, envPath, updated, '600');

    // Só o serviço traefik reinicia — api/web/postgres continuam de pé, e é
    // rápido o bastante pra rodar no caminho síncrono de criar um domínio.
    const up = await this.ssh.runCommand(
      options,
      `cd ${VELIX_ROOT} && sudo docker compose --env-file .env up -d traefik`,
      120_000,
    );
    if (!up.ok) {
      throw new BadRequestException('Token da Cloudflare salvo, mas falhou ao reiniciar o Traefik — tente associar o domínio de novo em instantes.');
    }
  }

  /**
   * Traefik instalado pelo painel em servidor remoto: o token da Cloudflare só era gravado na instalação
   * e nunca conferido depois — token trocado, vazio ou de antes de conectar a Cloudflare deixava o
   * certificado "provisório" pra sempre. Compara com o token atual e, se diferir, regrava e recria o Traefik.
   * Devolve true quando corrigiu algo.
   */
  private async ensureOwnProxyCloudflareToken(options: SshConnectOptions): Promise<boolean> {
    if (!(await this.cloudflare.hasAccount())) return false;
    const own = await this.ssh.runCommand(options, `sudo test -f ${TRAEFIK_DIR}/docker-compose.yml && sudo test ! -f ${SHARED_PROXY_MARKER} && echo own`, 15_000);
    if (!own.stdout.includes('own')) return false;
    const wanted = `CF_DNS_API_TOKEN=${await this.cloudflare.getTokenForDnsChallenge()}\n`;
    const current = await this.ssh.runCommand(options, `sudo cat ${TRAEFIK_DIR}/.env 2>/dev/null`, 15_000);
    if (current.stdout === wanted) return false;
    await this.writeRemoteFile(options, `${TRAEFIK_DIR}/.env`, wanted, '600');
    const up = await this.ssh.runCommand(options, `cd ${TRAEFIK_DIR} && sudo docker compose up -d --force-recreate`, 120_000);
    return up.ok;
  }

  /** Por que o certificado não saiu: conserta o token do Traefik e lê o erro real do ACME no log dele. */
  private async diagnoseCertificate(serverId: string): Promise<string | null> {
    try {
      const { options } = await this.servers.getServerWithConnectOptions(serverId);
      if (await this.ensureOwnProxyCloudflareToken(options)) {
        return 'Corrigi o token da Cloudflare neste servidor e reiniciei o Traefik — o certificado deve sair em alguns minutos. Verifique de novo depois.';
      }
      const log = await this.ssh.runCommand(options, `sudo docker logs --tail 600 ${TRAEFIK_CONTAINER} 2>&1 | grep -iE 'acme|cloudflare|unable to obtain|certificate' | tail -n 12`, 20_000);
      return explainAcmeLog(log.stdout);
    } catch {
      return null;
    }
  }

  async createDomain(serverId: string, dto: CreateDomainDto) {
    const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
    if (!server.traefikInstalled) {
      throw new BadRequestException('Instale o Traefik neste servidor antes de adicionar domínios');
    }
    await this.ensureSharedProxyCloudflareToken(server, options);
    await this.ensureOwnProxyCloudflareToken(options).catch(() => false);
    const createDns = dto.createDnsRecord ?? true;

    const existing = await this.prisma.domain.findUnique({ where: { hostname: dto.hostname } });
    if (existing) {
      throw new ConflictException(`O domínio ${dto.hostname} já está cadastrado no Velix`);
    }

    const proxied = dto.proxied ?? false;
    const domain = await this.prisma.domain.create({
      data: { serverId, hostname: dto.hostname, targetPort: dto.targetPort, createDnsRecord: createDns, proxied },
    });

    // Escreve o arquivo dinâmico do Traefik (roteia hostname -> porta no host).
    const name = routerName(domain.id);
    try {
      await this.writeRemoteFile(
        options,
        `${TRAEFIK_DYNAMIC_DIR}/${domain.id}.yml`,
        renderDynamicRoute({ name, hostname: dto.hostname, targetPort: dto.targetPort }),
        '644',
      );
    } catch (err) {
      await this.prisma.domain.update({
        where: { id: domain.id },
        data: { status: 'ERROR', lastError: err instanceof Error ? err.message : 'Falha ao configurar rota no Traefik' },
      });
      throw err;
    }

    await this.attachDnsRecordIfRequested(domain.id, dto.hostname, createDns, server.publicIp, proxied);

    return this.prisma.domain.findUnique({ where: { id: domain.id } });
  }

  /** Registro DNS na Cloudflare (opcional). Falha vira lastError no domínio, não derruba o cadastro. */
  private async attachDnsRecordIfRequested(
    domainId: string,
    hostname: string,
    createDns: boolean,
    publicIp: string | null,
    proxied: boolean,
  ) {
    if (!createDns) return;
    if (!publicIp) {
      await this.prisma.domain.update({
        where: { id: domainId },
        data: { status: 'ERROR', lastError: 'Servidor sem IP público — registro DNS não criado automaticamente.' },
      });
      return;
    }
    if (!(await this.cloudflare.hasAccount())) {
      await this.prisma.domain.update({
        where: { id: domainId },
        data: { status: 'ERROR', lastError: 'Cloudflare não conectado — registro DNS não criado automaticamente.' },
      });
      return;
    }
    try {
      const { recordId, zoneId } = await this.upsertCloudflareRecord(hostname, publicIp, proxied);
      await this.prisma.domain.update({
        where: { id: domainId },
        data: { cloudflareRecordId: recordId, cloudflareZoneId: zoneId, lastError: null },
      });
    } catch (err) {
      await this.prisma.domain.update({
        where: { id: domainId },
        data: { status: 'ERROR', lastError: err instanceof Error ? err.message : 'Falha ao criar registro DNS na Cloudflare' },
      });
    }
  }

  /**
   * Associa um domínio a uma aplicação implantada pelo Velix — mesma mecânica
   * de `createDomain`, mas a rota do Traefik aponta pro nome do container na
   * rede velix-proxy em vez de uma porta solta no host.
   */
  async createApplicationDomain(
    serverId: string,
    applicationId: string,
    opts: {
      hostname: string;
      serviceName: string;
      containerName: string;
      containerPort: number;
      createDnsRecord?: boolean;
      proxied?: boolean;
    },
  ) {
    const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
    if (!server.traefikInstalled) {
      throw new BadRequestException('Instale o Traefik neste servidor antes de associar um domínio à aplicação');
    }
    await this.ensureSharedProxyCloudflareToken(server, options);
    const createDns = opts.createDnsRecord ?? true;
    const proxied = opts.proxied ?? false;

    // Já existe um domínio com esse hostname em OUTRO projeto: aí sim é
    // conflito de verdade (roubar domínio alheio). Dentro do mesmo projeto —
    // caso comum ao reimplantar depois de recriar o serviço, ou trocar pra
    // qual serviço o domínio aponta — reaproveita o registro e só atualiza
    // rota/IP em vez de falhar o deploy inteiro no último passo.
    const existing = await this.prisma.domain.findUnique({ where: { hostname: opts.hostname } });
    if (existing && existing.applicationId !== applicationId) {
      throw new ConflictException(`O domínio ${opts.hostname} já está cadastrado em outro projeto no Velix`);
    }

    const domain = existing
      ? await this.prisma.domain.update({
          where: { id: existing.id },
          data: {
            serverId,
            serviceName: opts.serviceName,
            targetPort: opts.containerPort,
            createDnsRecord: createDns,
            proxied,
            status: 'PENDING',
            lastError: null,
          },
        })
      : await this.prisma.domain.create({
          data: {
            serverId,
            applicationId,
            hostname: opts.hostname,
            serviceName: opts.serviceName,
            targetPort: opts.containerPort,
            createDnsRecord: createDns,
            proxied,
          },
        });

    const name = routerName(domain.id);
    try {
      await this.ensureSystemPagesConfig(options);
      await this.writeRemoteFile(
        options,
        `${TRAEFIK_DYNAMIC_DIR}/${domain.id}.yml`,
        renderDynamicRouteToContainer({
          name,
          hostname: opts.hostname,
          containerName: opts.containerName,
          containerPort: opts.containerPort,
          ...(domain.maintenanceEnabled
            ? { maintenance: { allowedIps: (domain.maintenanceAllowedIps ?? '').split(',') } }
            : { errorPage: true }),
        }),
        '644',
      );
    } catch (err) {
      await this.prisma.domain.update({
        where: { id: domain.id },
        data: { status: 'ERROR', lastError: err instanceof Error ? err.message : 'Falha ao configurar rota no Traefik' },
      });
      throw err;
    }

    await this.attachDnsRecordIfRequested(domain.id, opts.hostname, createDns, server.publicIp, proxied);

    return this.prisma.domain.findUnique({ where: { id: domain.id } });
  }

  /**
   * Domínio da interface de um app instalado no host (UniFi OS Server): mesma
   * mecânica de `createApplicationDomain` (registro Domain, DNS, certificado,
   * monitor de site), mas a rota vai por HTTPS pra porta própria do app no
   * servidor — ver renderDynamicRouteToHostHttps.
   */
  async createHostAppDomain(serverId: string, applicationId: string, opts: { hostname: string; serviceName: string; port: number; host?: string; proxied?: boolean }) {
    const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
    if (!server.traefikInstalled) {
      throw new BadRequestException('Prepare este servidor (Traefik) antes de publicar a interface num domínio');
    }
    await this.ensureSharedProxyCloudflareToken(server, options);
    const existing = await this.prisma.domain.findUnique({ where: { hostname: opts.hostname } });
    if (existing && existing.applicationId !== applicationId) {
      throw new ConflictException(`O domínio ${opts.hostname} já está cadastrado em outro projeto no Velix`);
    }
    const data = { serverId, serviceName: opts.serviceName, targetPort: opts.port, createDnsRecord: true, proxied: opts.proxied ?? false, status: 'PENDING' as const, lastError: null };
    const domain = existing
      ? await this.prisma.domain.update({ where: { id: existing.id }, data })
      : await this.prisma.domain.create({ data: { ...data, applicationId, hostname: opts.hostname } });
    try {
      await this.ensureSystemPagesConfig(options);
      await this.writeRemoteFile(
        options,
        `${TRAEFIK_DYNAMIC_DIR}/${domain.id}.yml`,
        renderDynamicRouteToHostHttps({ name: routerName(domain.id), hostname: opts.hostname, port: opts.port, host: opts.host }),
        '644',
      );
    } catch (err) {
      await this.prisma.domain.update({ where: { id: domain.id }, data: { status: 'ERROR', lastError: err instanceof Error ? err.message : 'Falha ao configurar rota no Traefik' } });
      throw err;
    }
    await this.attachDnsRecordIfRequested(domain.id, opts.hostname, true, server.publicIp, opts.proxied ?? false);
    return this.prisma.domain.findUnique({ where: { id: domain.id } });
  }

  /** Registro A "somente DNS" (nuvem cinza) apontando pro IP dado — o de
   * adoção do UniFi: a Cloudflare não repassa a 8080 nem UDP. */
  async upsertDnsOnlyRecord(hostname: string, ip: string) {
    return this.upsertCloudflareRecord(hostname, ip, false);
  }

  /** Troca serviço/porta de destino de um domínio já existente sem recriar o container. */
  async updateApplicationDomain(domainId: string, opts: { serviceName: string; containerName: string; containerPort: number }) {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain) throw new NotFoundException('Domínio não encontrado');
    const { options } = await this.servers.getServerWithConnectOptions(domain.serverId);

    const name = routerName(domain.id);
    await this.ensureSystemPagesConfig(options);
    await this.writeRemoteFile(
      options,
      `${TRAEFIK_DYNAMIC_DIR}/${domain.id}.yml`,
      renderDynamicRouteToContainer({
        name,
        hostname: domain.hostname,
        containerName: opts.containerName,
        containerPort: opts.containerPort,
        ...(domain.maintenanceEnabled
          ? { maintenance: { allowedIps: (domain.maintenanceAllowedIps ?? '').split(',') } }
          : { errorPage: true }),
      }),
      '644',
    );

    return this.prisma.domain.update({
      where: { id: domainId },
      data: { serviceName: opts.serviceName, targetPort: opts.containerPort, status: 'PENDING', lastError: null },
    });
  }

  /**
   * Liga/desliga o modo de manutenção de um domínio de aplicação. Reescreve o
   * arquivo dinâmico do domínio na hora — não precisa esperar o próximo
   * deploy pra fazer efeito.
   */
  async setDomainMaintenance(
    domainId: string,
    opts: { enabled: boolean; title: string | null; description: string | null; allowedIps: string[]; containerName: string; containerPort: number },
  ) {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain) throw new NotFoundException('Domínio não encontrado');
    const { options } = await this.servers.getServerWithConnectOptions(domain.serverId);

    const allowedIps = opts.allowedIps.map((ip) => ip.trim()).filter(Boolean);
    const name = routerName(domain.id);
    await this.ensureSystemPagesConfig(options);
    await this.writeRemoteFile(
      options,
      `${TRAEFIK_DYNAMIC_DIR}/${domain.id}.yml`,
      renderDynamicRouteToContainer({
        name,
        hostname: domain.hostname,
        containerName: opts.containerName,
        containerPort: opts.containerPort,
        ...(opts.enabled ? { maintenance: { allowedIps } } : { errorPage: true }),
      }),
      '644',
    );

    return this.prisma.domain.update({
      where: { id: domainId },
      data: {
        maintenanceEnabled: opts.enabled,
        maintenanceTitle: opts.title,
        maintenanceDescription: opts.description,
        maintenanceAllowedIps: allowedIps.join(','),
      },
    });
  }

  /** Resolução DNS real do domínio comparada ao IP público do servidor. */
  async checkDomainDns(domainId: string): Promise<DnsCheckResult> {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId }, include: { server: true } });
    if (!domain) throw new NotFoundException('Domínio não encontrado');
    return checkDns(domain.hostname, domain.server.publicIp);
  }

  /** Lê o acme.json real do servidor e interpreta o certificado emitido pro domínio. */
  async checkDomainCertificate(domainId: string): Promise<CertificateInfo> {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain) throw new NotFoundException('Domínio não encontrado');
    const { options } = await this.servers.getServerWithConnectOptions(domain.serverId);

    const read = await this.ssh.runCommand(options, `sudo cat ${TRAEFIK_CERTS_DIR}/acme.json 2>/dev/null`, 15_000);
    if (!read.ok || !read.stdout.trim()) {
      return { state: 'NOT_FOUND' };
    }
    const base64Cert = findCertificateInAcmeJson(read.stdout, domain.hostname);
    if (!base64Cert) return { state: 'NOT_FOUND' };
    return parseCertificate(base64Cert);
  }

  /**
   * Confere, do próprio Velix, se o domínio já responde em HTTPS (certificado
   * emitido + rota ativa) — mas só depois de confirmar que o DNS resolve pro
   * IP do servidor certo. Sem essa checagem, um domínio esquecido apontando
   * pra outro servidor (ou nem apontando ainda) podia dar "ACTIVE" só porque
   * o `fetch` https bateu em QUALQUER coisa respondendo naquele host — e o
   * usuário via "ACTIVE" sem o domínio funcionar de verdade pra ele.
   * Domínio com proxy da Cloudflare (nuvem laranja) é a exceção esperada: aí
   * o DNS aponta pro edge da Cloudflare de propósito, não pro servidor —
   * `checkDns`/`evaluateDnsState` já reconhece as faixas de IP da Cloudflare
   * como válidas, então nem precisa confiar na flag `Domain.proxied` (que só
   * reflete o que o próprio Velix criou; fica desatualizada se o proxy for
   * ligado/desligado direto no painel da Cloudflare, fora do Velix).
   */
  async verifyDomain(domainId: string) {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId }, include: { server: true } });
    if (!domain) throw new NotFoundException('Domínio não encontrado');

    const dns = await checkDns(domain.hostname, domain.server.publicIp);
    if (dns.state === 'NOT_CONFIGURED') {
      return this.prisma.domain.update({
        where: { id: domainId },
        data: { status: 'PENDING', lastError: 'Sem registro DNS ainda — aponte o domínio pro IP do servidor.', lastCheckedAt: new Date() },
      });
    }
    if (dns.state === 'INCORRECT') {
      return this.prisma.domain.update({
        where: { id: domainId },
        data: {
          status: 'ERROR',
          lastError: `DNS aponta pra ${dns.records.join(', ')}, não pro IP do servidor (${domain.server.publicIp}).`,
          lastCheckedAt: new Date(),
        },
      });
    }

    try {
      // Duas tentativas: um soluço de rede (ou o site acordando) não deve virar "erro" no painel.
      let res: Response;
      try {
        res = await fetch(`https://${domain.hostname}`, { method: 'GET', signal: AbortSignal.timeout(12_000) });
      } catch {
        await new Promise((r) => setTimeout(r, 1500));
        res = await fetch(`https://${domain.hostname}`, { method: 'GET', signal: AbortSignal.timeout(12_000) });
      }
      const active = res.status < 500;
      return this.prisma.domain.update({
        where: { id: domainId },
        data: {
          status: active ? 'ACTIVE' : 'ERROR',
          lastError: active ? null : `HTTPS respondeu com status ${res.status}`,
          lastCheckedAt: new Date(),
        },
      });
    } catch (err) {
      // O monitor de site (checa a cada minuto) viu o domínio no ar há pouco: então o site funciona
      // e a falha daqui foi da conexão do painel — não vira "erro" na tela.
      const probeFresh = domain.lastProbeAt && Date.now() - domain.lastProbeAt.getTime() < 5 * 60_000;
      if (domain.lastProbeOk === true && probeFresh) {
        return this.prisma.domain.update({ where: { id: domainId }, data: { status: 'ACTIVE', lastError: null, lastCheckedAt: new Date() } });
      }
      // DNS já resolveu certo (passou pela checagem acima) mas o HTTPS não
      // respondeu — se o domínio já esteve ACTIVE antes, isso é uma
      // regressão de verdade (certificado expirou, Traefik caiu, etc.), não
      // "ainda configurando". PENDING fica só pro domínio que nunca chegou
      // a ficar ACTIVE (emissão do certificado ainda rolando pela primeira vez).
      const certProblem = await this.diagnoseCertificate(domain.serverId);
      return this.prisma.domain.update({
        where: { id: domainId },
        data: {
          status: domain.status === 'ACTIVE' ? 'ERROR' : 'PENDING',
          lastError: certProblem ?? describeFetchError(err),
          lastCheckedAt: new Date(),
        },
      });
    }
  }

  /**
   * `verifyDomain` é quem de fato atualiza o status (PENDING → ACTIVE/ERROR)
   * — sem chamar ela, um domínio criado fica PENDING pra sempre no banco,
   * porque nada mais escreve nesse campo. Antes disso só existia um botão
   * manual "Verificar agora" na tela de domínios do servidor; a aba de
   * Domínios dentro do projeto não tinha nada equivalente, então quem
   * associava um domínio por ali ficava olhando "PENDING" parado sem saber
   * que precisava ir noutra tela clicar em outro botão. Roda a cada 2
   * minutos pra todo domínio ainda não confirmado — DNS recém-propagado ou
   * certificado ainda sendo emitido leva minutos, não faz sentido cobrar do
   * usuário ficar clicando até resolver sozinho.
   *
   * Inclui ACTIVE também: sem isso, um domínio que já ficou ACTIVE uma vez
   * nunca era reverificado de novo, e uma regressão real (certificado que
   * expirou, Traefik reiniciado com config quebrada, DNS trocado depois)
   * ficava mostrando "ACTIVE" pra sempre mesmo com o domínio fora do ar —
   * foi exatamente esse o bug reportado (domínio ACTIVE sem HTTPS de verdade).
   */
  @Cron('*/2 * * * *')
  async reverifyPendingDomains() {
    const pending = await this.prisma.domain.findMany({
      where: { status: { in: ['PENDING', 'ERROR', 'ACTIVE'] } },
      select: { id: true },
    });
    for (const { id } of pending) {
      try {
        await this.verifyDomain(id);
      } catch (err) {
        this.logger.warn(`Falha ao reverificar domínio ${id}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  async deleteDomain(domainId: string) {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain) throw new NotFoundException('Domínio não encontrado');
    const { options } = await this.servers.getServerWithConnectOptions(domain.serverId);

    // Remove o arquivo de rota do Traefik (watch=true recarrega sozinho).
    await this.ssh.runCommand(options, `sudo rm -f ${TRAEFIK_DYNAMIC_DIR}/${domain.id}.yml`, 15_000);

    // Remove o registro DNS só se foi o Velix que criou.
    if (domain.cloudflareRecordId && domain.cloudflareZoneId) {
      await this.cloudflare.deleteRecord(domain.cloudflareZoneId, domain.cloudflareRecordId).catch(() => undefined);
    }

    await this.prisma.domain.delete({ where: { id: domainId } });
    return { ok: true };
  }

  // ---- Domínio do próprio painel ----

  private async getLocalServer() {
    const server = await this.prisma.server.findFirst({ where: { isLocal: true } });
    if (!server) throw new BadRequestException('Servidor local do Velix ainda não foi registrado.');
    return server;
  }

  /**
   * Bate em `/api/health` (não na raiz) de propósito: a raiz só prova que o
   * `web` está de pé servindo página estática, o que já aconteceu num caso
   * real em que o painel abria mas login dava "erro interno" — o `web`
   * respondia, mas o proxy dele pro `api` (`server.js`, `/api/*`) não estava
   * saudável ainda. `/api/health` só responde OK quando essa cadeia inteira
   * (Traefik → web → proxy → api) está de pé, então é o mesmo caminho que um
   * login de verdade percorre.
   */
  private async checkPanelDomainCandidate(hostname: string, server: { publicIp: string | null }) {
    const dns = await checkDns(hostname, server.publicIp);
    if (dns.state !== 'CORRECT') return { dns: dns.state, httpsOk: false };
    try {
      const res = await fetch(`https://${hostname}/api/health`, { method: 'GET', signal: AbortSignal.timeout(12_000) });
      return { dns: dns.state, httpsOk: res.ok };
    } catch {
      return { dns: dns.state, httpsOk: false };
    }
  }

  private async waitForPanelDomainHttps(hostname: string, server: { publicIp: string | null }, attempts = 6, delayMs = 5000) {
    for (let i = 0; i < attempts; i++) {
      const check = await this.checkPanelDomainCandidate(hostname, server);
      if (check.httpsOk) return true;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
    return false;
  }

  private async isContainerHealthy(options: SshConnectOptions, containerName: string) {
    const res = await this.ssh.runCommand(options, `sudo docker inspect --format '{{.State.Health.Status}}' ${containerName}`, 15_000);
    return res.stdout.trim() === 'healthy';
  }

  private async waitForContainerHealthy(options: SshConnectOptions, containerName: string, attempts = 12, delayMs = 5000) {
    for (let i = 0; i < attempts; i++) {
      if (await this.isContainerHealthy(options, containerName)) return true;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
    return false;
  }

  /**
   * Recria `api` e `web` em dois passos SEQUENCIAIS (não `up -d api web` num
   * comando só) — `depends_on: condition: service_healthy` já deveria
   * garantir essa ordem sozinho, mas separar explicitamente e esperar a API
   * ficar `healthy` antes de subir o `web` elimina qualquer corrida entre os
   * dois (visto na prática: `web` respondendo mas o proxy dele pro `api`
   * ainda instável logo após o restart).
   */
  private async recreatePanelContainers(options: SshConnectOptions) {
    const apiUp = await this.ssh.runCommand(options, `cd ${VELIX_ROOT} && sudo docker compose --env-file .env up -d api`, 120_000);
    if (!apiUp.ok) return apiUp;
    await this.waitForContainerHealthy(options, 'velix-api');
    return this.ssh.runCommand(options, `cd ${VELIX_ROOT} && sudo docker compose --env-file .env up -d web`, 120_000);
  }

  /** Domínio em uso agora (lido do `.env` real do servidor) e, se houver, um
   * candidato pendente de promoção com o resultado da última verificação de
   * DNS/HTTPS — a tela usa isso pra saber se já pode oferecer "promover". */
  async getPanelDomainInfo() {
    const server = await this.getLocalServer();
    const { options } = await this.servers.getServerWithConnectOptions(server.id);

    const env = await this.ssh.runCommand(options, `sudo cat ${VELIX_ROOT}/.env`, 15_000);
    if (!env.ok) throw new BadRequestException('Não foi possível ler a configuração do servidor.');
    const currentHostname = getEnvVar(env.stdout, 'VELIX_DOMAIN') || null;

    const pending = server.pendingPanelDomain
      ? { hostname: server.pendingPanelDomain, ...(await this.checkPanelDomainCandidate(server.pendingPanelDomain, server)) }
      : null;

    return {
      currentHostname,
      publicIp: server.publicIp,
      cloudflareConnected: await this.cloudflare.hasAccount(),
      pending,
    };
  }

  /**
   * Cria (ou substitui) o domínio candidato: rota no Traefik via arquivo
   * dinâmico (nome fixo — um candidato de cada vez, o novo sobrescreve o
   * anterior sozinho) apontando pro mesmo container que já serve o painel
   * (`velix-web:3000`), mais o registro DNS na Cloudflare se conectada. Não
   * mexe em `VELIX_DOMAIN`/`WEB_ORIGIN` nem reinicia `api`/`web` — o painel
   * continua respondendo no domínio atual o tempo todo, o candidato só passa
   * a valer de verdade em `promotePanelDomain`.
   */
  async addPanelDomainCandidate(hostname: string) {
    const server = await this.getLocalServer();
    const { options } = await this.servers.getServerWithConnectOptions(server.id);

    const shared = await this.ssh.runCommand(options, `sudo test -f ${SHARED_PROXY_MARKER} && echo yes`, 15_000);
    if (!shared.stdout.includes('yes')) {
      throw new BadRequestException(
        'Este Velix foi instalado sem domínio — configurar o primeiro domínio do painel ainda precisa ser feito reinstalando com o instalador (install.sh).',
      );
    }

    const ownedByOther = await this.prisma.domain.findUnique({ where: { hostname } });
    if (ownedByOther) {
      throw new ConflictException(`O domínio ${hostname} já está em uso por um projeto no Velix.`);
    }

    await this.ensureSharedProxyCloudflareToken(server, options);
    // a rota usa o middleware de erro do painel, que mora neste arquivo
    await this.ensureSystemPagesConfig(options);

    await this.writeRemoteFile(
      options,
      `${TRAEFIK_DYNAMIC_DIR}/${PANEL_DOMAIN_ROUTER_NAME}.yml`,
      renderDynamicRouteToContainer({ name: PANEL_DOMAIN_ROUTER_NAME, hostname, containerName: 'velix-web', containerPort: 3000, errorPage: 'panel' }),
      '644',
    );

    if (server.publicIp && (await this.cloudflare.hasAccount())) {
      try {
        await this.upsertCloudflareRecord(hostname, server.publicIp, false);
      } catch (err) {
        this.logger.warn(`Não foi possível criar o registro DNS pra ${hostname}: ${err instanceof Error ? err.message : err}`);
      }
    }

    await this.prisma.server.update({ where: { id: server.id }, data: { pendingPanelDomain: hostname } });
    return this.getPanelDomainInfo();
  }

  /** Descarta o candidato pendente — remove a rota do Traefik, deixa o registro
   * DNS (se algum foi criado) e o domínio atual intactos. */
  async cancelPanelDomainCandidate() {
    const server = await this.getLocalServer();
    if (!server.pendingPanelDomain) return this.getPanelDomainInfo();

    const { options } = await this.servers.getServerWithConnectOptions(server.id);
    await this.ssh.runCommand(options, `sudo rm -f ${TRAEFIK_DYNAMIC_DIR}/${PANEL_DOMAIN_ROUTER_NAME}.yml`, 15_000);
    await this.prisma.server.update({ where: { id: server.id }, data: { pendingPanelDomain: null } });
    return this.getPanelDomainInfo();
  }

  /**
   * Cutover de verdade: troca `VELIX_DOMAIN`/`WEB_ORIGIN` no `.env` e recria
   * só `api`+`web` (nunca `postgres`/`traefik`) pra pegar os valores novos —
   * é a recriação do `web` que troca o `Host()` do label do Traefik pro
   * domínio novo.
   *
   * Só promove um candidato que já respondeu em HTTPS de verdade (DNS
   * correto + certificado emitido) — trocar às cegas arrisca deixar o painel
   * inacessível. Se a verificação PÓS-corte falhar, desfaz sozinho (restaura
   * o `.env` anterior e sobe os containers de novo) em vez de deixar o
   * operador com o painel fora do ar sem saber por quê.
   */
  async promotePanelDomain() {
    const server = await this.getLocalServer();
    const hostname = server.pendingPanelDomain;
    if (!hostname) throw new BadRequestException('Nenhum domínio candidato pra promover — adicione um primeiro.');

    const check = await this.checkPanelDomainCandidate(hostname, server);
    if (check.dns !== 'CORRECT' || !check.httpsOk) {
      throw new BadRequestException(
        `${hostname} ainda não está pronto (DNS: ${check.dns}, HTTPS: ${check.httpsOk ? 'ok' : 'não respondeu'}) — aguarde a propagação/certificado antes de promover.`,
      );
    }

    const { options } = await this.servers.getServerWithConnectOptions(server.id);
    const envPath = `${VELIX_ROOT}/.env`;
    const current = await this.ssh.runCommand(options, `sudo cat ${envPath}`, 15_000);
    if (!current.ok) throw new BadRequestException('Não foi possível ler a configuração do servidor.');
    const previousEnv = current.stdout;

    let updated = upsertEnvVar(previousEnv, 'VELIX_DOMAIN', hostname);
    updated = upsertEnvVar(updated, 'WEB_ORIGIN', `https://${hostname}`);
    await this.writeRemoteFile(options, envPath, updated, '600');

    const up = await this.recreatePanelContainers(options);
    if (!up.ok) {
      await this.writeRemoteFile(options, envPath, previousEnv, '600');
      await this.recreatePanelContainers(options);
      throw new BadRequestException(`Falha ao aplicar o domínio novo — configuração anterior restaurada.\n${up.stdout}${up.stderr}`);
    }

    let ok = await this.waitForPanelDomainHttps(hostname, server);
    if (!ok) {
      // `api` já confirmou `healthy` antes do `web` subir (ver
      // recreatePanelContainers), mas na prática o proxy do `web` pro `api`
      // pode continuar instável por mais alguns segundos mesmo assim — visto
      // num caso real em que só recriar o `web` de novo (sem mexer no `api`)
      // resolveu. Tenta isso antes de já desistir e reverter.
      await this.ssh.runCommand(options, `cd ${VELIX_ROOT} && sudo docker compose --env-file .env up -d web`, 120_000);
      ok = await this.waitForPanelDomainHttps(hostname, server);
    }
    if (!ok) {
      await this.writeRemoteFile(options, envPath, previousEnv, '600');
      await this.recreatePanelContainers(options);
      throw new BadRequestException(
        `${hostname} não respondeu em HTTPS depois da troca — configuração anterior restaurada automaticamente. Confira o domínio e tente de novo.`,
      );
    }

    await this.prisma.server.update({ where: { id: server.id }, data: { pendingPanelDomain: null } });

    // Melhor esforço, fora do caminho crítico: o painel já está respondendo
    // no domínio novo nesse ponto, então uma falha aqui não deve reverter o
    // cutover — só faz cada App conectado ("Conectar com GitHub") continuar
    // recebendo push do domínio antigo até alguém investigar (ver comentário
    // de GitHubAppService.updateAllWebhookUrls pro motivo de existir isto).
    await this.githubApp
      .updateAllWebhookUrls(`https://${hostname}`)
      .catch((err) => this.logger.warn(`Falha ao atualizar webhooks de Apps conectados: ${err instanceof Error ? err.message : err}`));

    return this.getPanelDomainInfo();
  }
}

/** "fetch failed" não diz nada: a causa de verdade está em `err.cause` (código de rede do Node). */
export function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return 'Domínio ainda não responde em HTTPS';
  const code = String((err as Error & { cause?: { code?: string } }).cause?.code ?? '');
  const map: Record<string, string> = {
    ENOTFOUND: 'o painel não conseguiu resolver o DNS deste domínio',
    ECONNREFUSED: 'conexão recusada na porta 443 — o proxy (Traefik) não está recebendo',
    ECONNRESET: 'a conexão HTTPS foi derrubada (certificado ainda sendo emitido?)',
    ETIMEDOUT: 'sem resposta na porta 443 (tempo esgotado) — confira firewall e se o Traefik está no ar',
    UND_ERR_CONNECT_TIMEOUT: 'sem resposta na porta 443 (tempo esgotado) — confira firewall e se o Traefik está no ar',
    EHOSTUNREACH: 'o painel não alcança o IP deste domínio',
    CERT_HAS_EXPIRED: 'o certificado HTTPS está vencido',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'o certificado HTTPS ainda é o provisório do Traefik (o definitivo está sendo emitido)',
    ERR_TLS_CERT_ALTNAME_INVALID: 'o certificado HTTPS não é deste domínio (ainda sendo emitido?)',
  };
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'sem resposta em 12 s — o site demorou demais ou a porta 443 está bloqueada';
  return map[code] ?? (code ? `falha de conexão (${code})` : err.message);
}

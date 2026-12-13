import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { unlink } from 'fs/promises';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, type SshConnectOptions } from '../ssh/ssh.service';
import { ServersService } from '../servers/servers.service';
import { TraefikService } from '../traefik/traefik.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { BackupDestinationsService } from '../database-backup/backup-destinations.service';
import { uploadToDestination } from '../database-backup/backup-transfer.util';
import { encryptCredential, decryptCredential } from '../ssh/crypto.util';
import { AlertsService } from '../alerts/alerts.service';
import { RESERVED_PROJECT_SLUGS, slugify } from '../applications/applications.util';
import { TRAEFIK_DYNAMIC_DIR, routerName, renderDynamicRouteToHostHttps } from '../traefik/traefik.util';
import { hostManifest, HOST_INSTALL_MANIFESTS } from '../catalog/host-manifests';
import type { HostInstallManifest } from '../catalog/catalog.util';
import {
  allPortsEnv,
  backupFileName,
  customInstaller,
  installEnv,
  evaluatePrecheck,
  firmwareFeedUrl,
  HOST_GATEWAY_COMMAND,
  parseGateway,
  parseLogs,
  parseStats,
  type LogSource,
  informUrl,
  networkGeneration,
  normalizeHostname,
  parseFirmwareFeed,
  parseKv,
  parseResultLine,
  publicPortsEnv,
  readHostScript,
  scriptCommand,
  setInformCommand,
  type HostAppVersion,
  type HostPlatform,
  type PrecheckResult,
  type UnifiSnapshot,
} from './host-apps.util';
import { UnifiApi } from './unifi-api';

type LogFn = (line: string) => void;
type OpResult = { ok: boolean; error?: string; warnings?: string[] };

/** Pasta de trabalho no servidor (mesma do install.sh) — o backup que o standby recebe fica aqui. */
const HOST_DIR = '/var/lib/velix-host';
const standbyBackupPath = (slug: string) => `${HOST_DIR}/${slug}/standby/latest.unf`;

/**
 * Apps instalados direto no servidor pelo instalador oficial do fabricante —
 * hoje o UniFi OS Server. Instala/troca versão/desinstala pelos scripts de
 * host-scripts/ (log ao vivo pelo /ops), publica a interface num domínio,
 * cria o registro de adoção na Cloudflare, lê a Integration API do UniFi
 * (aparelhos, clientes) pra tela/alertas/MCP, copia o backup automático pros
 * destinos do Velix e, no cluster, mantém um standby morno no outro nó.
 */
@Injectable()
export class HostAppsService {
  private readonly logger = new Logger(HostAppsService.name);
  private readonly feedCache = new Map<string, { at: number; versions: HostAppVersion[] }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly servers: ServersService,
    private readonly traefik: TraefikService,
    private readonly cloudflare: CloudflareService,
    private readonly destinations: BackupDestinationsService,
    @Optional() private readonly alerts?: AlertsService,
  ) {}

  // ---------- catálogo / versões ----------

  manifest(slug: string): HostInstallManifest {
    const m = hostManifest(slug);
    if (!m) throw new NotFoundException(`App "${slug}" não existe no catálogo de instalação no servidor`);
    return m;
  }

  list() {
    return HOST_INSTALL_MANIFESTS;
  }

  /** Versões estáveis do feed oficial (cache de 1 h; sem rede = erro claro, não lista inventada). */
  async versions(slug: string, platform: HostPlatform = 'linux-x64'): Promise<HostAppVersion[]> {
    const m = this.manifest(slug);
    const key = `${m.versionFeed.product}:${platform}`;
    const hit = this.feedCache.get(key);
    if (hit && Date.now() - hit.at < 3600_000) return hit.versions;
    const res = await fetch(firmwareFeedUrl(m.versionFeed.product, platform), { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res?.ok) throw new BadRequestException('Não consegui ler a lista de versões da Ubiquiti agora — tente de novo em instantes.');
    const versions = parseFirmwareFeed(await res.json(), platform);
    if (versions.length) this.feedCache.set(key, { at: Date.now(), versions });
    return versions;
  }

  // ---------- pré-checagem ----------

  async precheck(serverId: string, slug: string): Promise<PrecheckResult & { versions: HostAppVersion[]; traefikInstalled: boolean; publicIp: string | null; cloudflare: boolean }> {
    const m = this.manifest(slug);
    const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
    const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(m.slug, 'precheck'), { PORTS: allPortsEnv(m) }), 60_000);
    if (!r.ok && !r.stdout) throw new BadRequestException(`Não consegui checar o servidor: ${r.message || r.stderr}`);
    const result = evaluatePrecheck(r.stdout, m);
    if (!server.publicIp) result.items.push({ level: 'warn', title: 'Sem IP público cadastrado', detail: 'A adoção pela internet e o DNS automático precisam do IP público do servidor.' });
    const versions = result.platform ? await this.versions(slug, result.platform).catch(() => []) : [];
    return { ...result, versions, traefikInstalled: server.traefikInstalled, publicIp: server.publicIp, cloudflare: await this.cloudflare.hasAccount() };
  }

  // ---------- leitura pra tela ----------

  private async load(applicationId: string) {
    const h = await this.prisma.hostInstall.findUnique({
      where: { applicationId },
      include: { application: { include: { server: true, domains: true } } },
    });
    if (!h) throw new NotFoundException('Este projeto não tem app instalado no servidor');
    return h;
  }

  async detail(applicationId: string) {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    const app = h.application;
    const standby = h.standbyServerId ? await this.prisma.server.findUnique({ where: { id: h.standbyServerId }, select: { id: true, name: true } }) : null;
    // Par do cluster deste servidor (pra oferecer "preparar o outro nó").
    const mirror = await this.prisma.serverMirror.findFirst({ where: { OR: [{ sourceServerId: app.serverId }, { targetServerId: app.serverId }] } });
    const peerId = mirror ? (mirror.sourceServerId === app.serverId ? mirror.targetServerId : mirror.sourceServerId) : null;
    const peer = peerId ? await this.prisma.server.findUnique({ where: { id: peerId }, select: { id: true, name: true } }) : null;
    const uiDomain = app.domains.find((d) => d.hostname === h.uiHostname) ?? null;
    return {
      applicationId,
      kind: h.kind,
      name: m.name,
      status: h.status,
      version: h.version,
      network: h.version ? networkGeneration(h.version) : null,
      platform: h.platform,
      lastError: h.lastError,
      server: { id: app.server.id, name: app.server.name, publicIp: app.server.publicIp },
      ui: h.uiHostname
        ? { hostname: h.uiHostname, url: `https://${h.uiHostname}`, status: uiDomain?.status ?? null, lastError: uiDomain?.lastError ?? null }
        : { hostname: null, url: app.server.publicIp ? `https://${app.server.publicIp}:${m.uiPort}` : null, status: null, lastError: null },
      inform: {
        hostname: h.informHostname,
        url: h.informHostname ? informUrl(h.informHostname) : app.server.publicIp ? `http://${app.server.publicIp}:8080/inform` : null,
        command: h.informHostname ? setInformCommand(h.informHostname) : app.server.publicIp ? `set-inform http://${app.server.publicIp}:8080/inform` : null,
        dnsManaged: !!h.informRecordId,
      },
      ports: m.ports,
      notes: m.notes,
      integration: {
        configured: !!h.apiKeyEnc,
        snapshot: h.snapshotJson ? (JSON.parse(h.snapshotJson) as UnifiSnapshot) : null,
        snapshotAt: h.snapshotAt,
        error: h.snapshotError,
      },
      backup: {
        enabled: h.backupEnabled,
        destinationIds: h.backupDestinationIds,
        lastAt: h.lastBackupAt,
        lastFile: h.lastBackupFile,
        lastError: h.lastBackupError,
      },
      cluster: {
        peer,
        standby: standby ? { ...standby, version: h.standbyVersion, backupAt: h.standbyBackupAt, backupFile: h.standbyBackupFile } : null,
        restorePending: h.restorePending,
      },
    };
  }

  // ---------- instalação / versão / desinstalação (pelo /ops) ----------

  private async uniqueSlug(name: string) {
    const base = slugify(name) || 'unifi';
    for (let i = RESERVED_PROJECT_SLUGS.has(base) ? 1 : 0; i < 6; i++) {
      const candidate = i === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
      if (!(await this.prisma.application.findUnique({ where: { slug: candidate } }))) return candidate;
    }
    throw new BadRequestException('Não foi possível gerar um identificador único para o projeto — tente outro nome.');
  }

  /** Roda o instalador oficial num servidor (o principal ou o standby). */
  private async runInstaller(options: SshConnectOptions, m: HostInstallManifest, v: HostAppVersion, keepUpdater: boolean, onLog: LogFn) {
    const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(m.slug, 'install'), installEnv(m, v, keepUpdater)), 45 * 60_000, (chunk) => onLog(chunk));
    if (!r.ok) throw new Error((r.stderr || r.message || 'o instalador falhou').trim().split('\n').slice(-3).join(' '));
    onLog('\n▸ Firewall\n');
    await this.firewall(options, m, 'open', onLog).catch((e) => onLog(`! Firewall não ajustado (${e instanceof Error ? e.message : e}) — use "Reaplicar firewall" no projeto.\n`));
    return parseResultLine(r.stdout).version || v.version;
  }

  /**
   * Versão a instalar: do feed estável, ou o instalador colado à mão (link
   * oficial + sha256 — UniFi OS Server 6/Network 11 ainda em Early Access),
   * ou o mesmo instalador já usado (standby do cluster). `latest` decide se o
   * atualizador automático da Ubiquiti fica ligado; num instalador colado ele
   * fica desligado, senão voltaria pro canal estável sozinho.
   */
  /** Portas do app no firewall do servidor (ufw, ou iptables que rejeita o resto — Oracle Cloud). */
  private async firewall(options: SshConnectOptions, m: HostInstallManifest, action: 'open' | 'close', onLog: LogFn): Promise<string> {
    const r = await this.ssh.runCommand(
      options,
      scriptCommand(readHostScript(m.slug, 'firewall'), { ACTION: action, PUBLIC_PORTS: publicPortsEnv(m), UI_PORT: String(m.uiPort) }),
      120_000,
      (c) => onLog(c),
    );
    if (!r.ok) throw new Error((r.stderr || r.message || 'falha no firewall').trim());
    return parseResultLine(r.stdout).firewall ?? 'none';
  }

  /** IP da ponte do Docker do servidor (por onde o Traefik dele chega no app) — guardado por servidor. */
  private async rememberGateway(applicationId: string, serverId: string, options: SshConnectOptions): Promise<string> {
    const r = await this.ssh.runCommand(options, HOST_GATEWAY_COMMAND, 15_000).catch(() => null);
    const ip = parseGateway(r?.stdout ?? '');
    if (!ip) return 'host.docker.internal';
    const h = await this.prisma.hostInstall.findUnique({ where: { applicationId }, select: { hostGateways: true } });
    const map = { ...((h?.hostGateways as Record<string, string> | null) ?? {}), [serverId]: ip };
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { hostGateways: map } });
    return ip;
  }

  /** Regrava as rotas do Traefik do app no servidor onde ele roda. */
  private async writeRoutes(h: Awaited<ReturnType<HostAppsService['load']>>, options: SshConnectOptions, host: string) {
    for (const d of h.application.domains) {
      await this.ssh.writeRemoteFile(options, `${TRAEFIK_DYNAMIC_DIR}/${d.id}.yml`, renderDynamicRouteToHostHttps({ name: routerName(d.id), hostname: d.hostname, port: d.targetPort, host }), '644');
    }
  }

  /** Botão "Reaplicar firewall e rota": firewall nos dois nós e a rota do Traefik de novo. */
  async reapplyFirewall(applicationId: string) {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    const lines: string[] = [];
    const log = (c: string) => lines.push(c);
    const servers = [h.application.serverId, ...(h.standbyServerId ? [h.standbyServerId] : [])];
    const out: { server: string; firewall: string }[] = [];
    for (const id of servers) {
      const { server, options } = await this.servers.getServerWithConnectOptions(id);
      out.push({ server: server.name, firewall: await this.firewall(options, m, 'open', log) });
      const host = await this.rememberGateway(applicationId, id, options);
      if (id === h.application.serverId) await this.writeRoutes(h, options, host);
    }
    // o Traefik relê a pasta sozinho; confere o domínio já (sai de "erro" sem esperar a próxima volta)
    await new Promise((r) => setTimeout(r, 3000));
    for (const d of h.application.domains) await this.traefik.verifyDomain(d.id).catch(() => undefined);
    return { results: out, log: lines.join('').trim() };
  }

  private async pickVersion(
    slug: string,
    platform: HostPlatform,
    version?: string,
    custom?: { url?: string; sha256?: string } | null,
  ): Promise<{ v: HostAppVersion; latest: boolean }> {
    if (custom?.url) {
      const c = customInstaller(custom.url, custom.sha256 ?? '', platform);
      if (typeof c === 'string') throw new BadRequestException(c);
      return { v: c, latest: false };
    }
    const versions = await this.versions(slug, platform);
    const v = version ? versions.find((x) => x.version === version) : versions[0];
    if (!v) throw new BadRequestException(`Versão ${version} não está no feed estável da Ubiquiti para ${platform} — use "Outra versão" com o link oficial e o SHA256.`);
    return { v, latest: versions[0]?.version === v.version };
  }

  async install(
    serverId: string,
    params: {
      slug: string;
      applicationId?: string;
      projectName?: string;
      version?: string;
      installerUrl?: string;
      installerSha256?: string;
      uiHostname?: string;
      informHostname?: string;
    },
    onLog: LogFn,
  ): Promise<OpResult & { applicationId?: string }> {
    const m = this.manifest(params.slug);
    const uiHostname = params.uiHostname ? normalizeHostname(params.uiHostname) : null;
    const informHostname = params.informHostname ? normalizeHostname(params.informHostname) : null;
    if (params.uiHostname && !uiHostname) throw new BadRequestException('Domínio da interface inválido');
    if (params.informHostname && !informHostname) throw new BadRequestException('Domínio de adoção inválido');
    if (uiHostname && uiHostname === informHostname) throw new BadRequestException('Use domínios diferentes pra interface e pra adoção (a adoção fica sem proxy da Cloudflare).');

    onLog('▸ Pré-checagem do servidor\n');
    const check = await this.precheck(serverId, m.slug);
    for (const i of check.items) onLog(`  ${i.level === 'ok' ? '✓' : i.level === 'warn' ? '!' : '✗'} ${i.title}: ${i.detail}\n`);
    if (!check.ok || !check.platform) return { ok: false, error: 'A pré-checagem encontrou bloqueios — nada foi instalado.' };
    const { v, latest } = await this.pickVersion(m.slug, check.platform, params.version, { url: params.installerUrl, sha256: params.installerSha256 });

    let app = params.applicationId ? await this.prisma.application.findUnique({ where: { id: params.applicationId } }) : null;
    if (params.applicationId && !app) throw new NotFoundException('Projeto não encontrado');
    if (app && app.serverId !== serverId) throw new BadRequestException('O projeto escolhido está em outro servidor.');
    if (app && (await this.prisma.hostInstall.findUnique({ where: { applicationId: app.id } }))) throw new BadRequestException('Este projeto já tem um app instalado no servidor.');
    const other = await this.prisma.hostInstall.findFirst({ where: { kind: m.slug, application: { serverId } } });
    if (other) throw new BadRequestException(`O ${m.name} já está instalado neste servidor (outro projeto). Só cabe um por servidor.`);
    if (!app) {
      const name = params.projectName?.trim() || m.name;
      app = await this.prisma.application.create({ data: { serverId, name, slug: await this.uniqueSlug(name), description: `${m.name} (instalação oficial)` } });
    }
    await this.prisma.application.update({ where: { id: app.id }, data: { status: 'DEPLOYING', lastError: null } });
    await this.prisma.projectDeployment.create({ data: { applicationId: app.id, sourceType: 'host-install', manifestSlug: m.slug, manifestVersion: v.version } });
    await this.prisma.hostInstall.create({
      data: { applicationId: app.id, kind: m.slug, version: v.version, platform: check.platform, installerUrl: v.url, installerSha256: v.sha256, status: 'INSTALLING', lastServerId: serverId },
    });

    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    try {
      const installed = await this.runInstaller(options, m, v, latest, onLog);
      await this.prisma.hostInstall.update({ where: { applicationId: app.id }, data: { status: 'RUNNING', version: installed, lastError: null } });
      await this.rememberGateway(app.id, serverId, options);
      await this.prisma.application.update({ where: { id: app.id }, data: { status: 'RUNNING', deployedAt: new Date() } });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.prisma.hostInstall.update({ where: { applicationId: app.id }, data: { status: 'ERROR', lastError: error } });
      await this.prisma.application.update({ where: { id: app.id }, data: { status: 'ERROR', lastError: error } });
      return { ok: false, error, applicationId: app.id };
    }

    const warnings: string[] = [];
    if (uiHostname) {
      onLog(`\n▸ Publicando a interface em https://${uiHostname}\n`);
      await this.setUiDomain(app.id, uiHostname).catch((e) => warnings.push(`Domínio da interface: ${e instanceof Error ? e.message : e}`));
    }
    if (informHostname) {
      onLog(`▸ Registro de adoção ${informHostname} (sem proxy)\n`);
      await this.setInformDomain(app.id, informHostname).catch((e) => warnings.push(`Domínio de adoção: ${e instanceof Error ? e.message : e}`));
    }
    for (const w of warnings) onLog(`! ${w}\n`);
    onLog(`\n✓ ${m.name} ${v.version} instalado. Abra a interface, crie a conta do UniFi OS e depois gere a chave de API em Configurações › Integrações.\n`);
    return { ok: true, warnings, applicationId: app.id };
  }

  async changeVersion(applicationId: string, version: string, onLog: LogFn, custom?: { url?: string; sha256?: string }): Promise<OpResult> {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    const { v, latest } = await this.pickVersion(m.slug, (h.platform as HostPlatform) || 'linux-x64', version, custom);
    onLog('▸ Backup antes de trocar a versão\n');
    const backup = await this.runBackup(applicationId, onLog).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    if (!backup.ok) onLog(`! Backup não saiu (${backup.error}). O instalador da Ubiquiti mantém os dados, mas confira um backup manual se for voltar versão.\n`);
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { status: 'INSTALLING', lastError: null } });
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    try {
      const installed = await this.runInstaller(options, m, v, latest, onLog);
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { status: 'RUNNING', version: installed, installerUrl: v.url, installerSha256: v.sha256 } });
      await this.prisma.projectDeployment.updateMany({ where: { applicationId, sourceType: 'host-install' }, data: { manifestVersion: installed } });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { status: 'ERROR', lastError: error } });
      return { ok: false, error };
    }
    // Standby do cluster na mesma versão — senão um failover subiria a antiga.
    if (h.standbyServerId) {
      onLog('\n▸ Atualizando o standby do cluster\n');
      const r = await this.installStandbyOn(applicationId, h.standbyServerId, v, onLog).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
      if (!r.ok) return { ok: true, warnings: [`Standby não atualizado: ${r.error}`] };
    }
    return { ok: true };
  }

  async uninstall(applicationId: string, confirm: string, onLog: LogFn): Promise<OpResult> {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    if (confirm.trim() !== h.application.name) throw new BadRequestException('Digite o nome do projeto exatamente para confirmar.');
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { status: 'UNINSTALLING' } });
    const env = {};
    for (const serverId of [h.application.serverId, ...(h.standbyServerId ? [h.standbyServerId] : [])]) {
      const { server, options } = await this.servers.getServerWithConnectOptions(serverId);
      onLog(`▸ Desinstalando em ${server.name}\n`);
      await this.firewall(options, m, 'close', onLog).catch(() => undefined);
      const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(m.slug, 'uninstall'), env), 20 * 60_000, (c) => onLog(c));
      if (!r.ok) {
        const error = (r.stderr || r.message || 'o desinstalador falhou').trim();
        await this.prisma.hostInstall.update({ where: { applicationId }, data: { status: 'ERROR', lastError: error } });
        return { ok: false, error };
      }
    }
    for (const d of h.application.domains) await this.traefik.deleteDomain(d.id).catch(() => undefined);
    if (h.informZoneId && h.informRecordId) await this.cloudflare.deleteRecord(h.informZoneId, h.informRecordId).catch(() => undefined);
    await this.prisma.hostInstall.delete({ where: { applicationId } });
    await this.prisma.projectDeployment.deleteMany({ where: { applicationId, sourceType: 'host-install' } });
    await this.prisma.application.update({ where: { id: applicationId }, data: { status: 'EMPTY', lastError: null } });
    onLog(`\n✓ ${m.name} removido. O projeto ficou vazio — pode remover ele também.\n`);
    return { ok: true };
  }

  // ---------- liga/desliga ----------

  async control(applicationId: string, action: 'start' | 'stop' | 'restart' | 'status') {
    const h = await this.load(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(h.kind, 'control'), { ACTION: action }), 5 * 60_000);
    const kv = parseKv(r.stdout);
    if (!r.ok) throw new BadRequestException((r.stderr || r.message || 'Falha no comando').trim());
    const status = kv.active === 'active' ? 'RUNNING' : kv.active === 'missing' ? 'ERROR' : 'STOPPED';
    await this.prisma.hostInstall.update({
      where: { applicationId },
      data: { status, ...(kv.version ? { version: kv.version } : {}), lastError: kv.active === 'missing' ? 'UniFi OS Server não encontrado no servidor' : null },
    });
    await this.prisma.application.update({ where: { id: applicationId }, data: { status: status === 'RUNNING' ? 'RUNNING' : status === 'STOPPED' ? 'STOPPED' : 'ERROR' } });
    return { status, version: kv.version || h.version };
  }

  // ---------- recursos e logs ----------

  async stats(applicationId: string) {
    const h = await this.load(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(h.kind, 'inspect'), { MODE: 'stats' }), 60_000);
    if (!r.ok && !r.stdout) throw new BadRequestException((r.stderr || r.message || 'Não consegui ler o servidor').trim());
    const stats = parseStats(r.stdout);
    // aproveita pra manter estado/versão do banco em dia (ex.: o atualizador da Ubiquiti subiu de versão)
    const status = stats.active === 'active' ? 'RUNNING' : stats.active === 'inactive' || stats.active === 'failed' ? 'STOPPED' : null;
    if ((status && status !== h.status && h.status !== 'INSTALLING' && h.status !== 'UNINSTALLING') || (stats.version && stats.version !== h.version)) {
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { ...(status ? { status } : {}), ...(stats.version ? { version: stats.version } : {}) } });
    }
    return { ...stats, checkedAt: new Date().toISOString() };
  }

  async logs(applicationId: string, source: LogSource, lines: number) {
    const h = await this.load(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    const n = Math.min(Math.max(Math.floor(lines) || 200, 20), 2000);
    const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(h.kind, 'inspect'), { MODE: 'logs', SOURCE: source, LINES: String(n) }), 60_000);
    if (!r.ok && !r.stdout) throw new BadRequestException((r.stderr || r.message || 'Não consegui ler os logs').trim());
    return { source, ...parseLogs(r.stdout + (r.ok ? '' : r.stderr)), readAt: new Date().toISOString() };
  }

  // ---------- domínios ----------

  async setUiDomain(applicationId: string, input: string) {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    const hostname = normalizeHostname(input);
    if (!hostname) throw new BadRequestException('Domínio inválido');
    if (hostname === h.informHostname) throw new BadRequestException('Use um domínio diferente do de adoção.');
    if (h.uiHostname && h.uiHostname !== hostname) {
      const old = h.application.domains.find((d) => d.hostname === h.uiHostname);
      if (old) await this.traefik.deleteDomain(old.id).catch(() => undefined);
    }
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    const host = await this.rememberGateway(applicationId, h.application.serverId, options);
    const domain = await this.traefik.createHostAppDomain(h.application.serverId, applicationId, { hostname, serviceName: m.slug, port: m.uiPort, host });
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { uiHostname: hostname } });
    return domain;
  }

  async setInformDomain(applicationId: string, input: string) {
    const h = await this.load(applicationId);
    const hostname = normalizeHostname(input);
    if (!hostname) throw new BadRequestException('Domínio inválido');
    if (hostname === h.uiHostname) throw new BadRequestException('Use um domínio diferente do da interface: o de adoção fica sem proxy da Cloudflare.');
    const ip = h.application.server.publicIp;
    let zoneId: string | null = null;
    let recordId: string | null = null;
    let manual = false;
    if (ip && (await this.cloudflare.hasAccount())) {
      if (h.informZoneId && h.informRecordId && h.informHostname !== hostname) await this.cloudflare.deleteRecord(h.informZoneId, h.informRecordId).catch(() => undefined);
      const rec = await this.traefik.upsertDnsOnlyRecord(hostname, ip);
      zoneId = rec.zoneId;
      recordId = rec.recordId;
    } else {
      manual = true;
    }
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { informHostname: hostname, informZoneId: zoneId, informRecordId: recordId } });
    return {
      hostname,
      url: informUrl(hostname),
      command: setInformCommand(hostname),
      dns: manual ? `Crie um registro A ${hostname} → ${ip ?? 'IP do servidor'} SEM proxy (nuvem cinza).` : 'Registro A criado na Cloudflare sem proxy (nuvem cinza).',
    };
  }

  // ---------- Integration API ----------

  private async apiFor(h: Awaited<ReturnType<HostAppsService['load']>>) {
    if (!h.apiKeyEnc) throw new BadRequestException('Cadastre a chave de API do UniFi primeiro.');
    const key = decryptCredential(h.apiKeyEnc);
    const m = this.manifest(h.kind);
    if (h.uiHostname) return new UnifiApi(`https://${h.uiHostname}`, key);
    if (!h.application.server.publicIp) throw new BadRequestException('Sem domínio nem IP público pra falar com o UniFi.');
    return new UnifiApi(`https://${h.application.server.publicIp}:${m.uiPort}`, key, true);
  }

  async setApiKey(applicationId: string, apiKey: string) {
    const key = apiKey.trim();
    if (key.length < 16 || /\s/.test(key)) throw new BadRequestException('Chave de API inválida.');
    const h = await this.load(applicationId);
    const api = await this.apiFor({ ...h, apiKeyEnc: encryptCredential(key) });
    const snapshot = await api.snapshot().catch((e) => {
      throw new BadRequestException(`O UniFi recusou a chave: ${e instanceof Error ? e.message : e}`);
    });
    await this.prisma.hostInstall.update({
      where: { applicationId },
      data: { apiKeyEnc: encryptCredential(key), snapshotJson: JSON.stringify(snapshot), snapshotAt: new Date(), snapshotError: null },
    });
    return snapshot;
  }

  async removeApiKey(applicationId: string) {
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { apiKeyEnc: null, snapshotJson: null, snapshotAt: null, snapshotError: null } });
    return { ok: true };
  }

  async refresh(applicationId: string): Promise<UnifiSnapshot | null> {
    const h = await this.load(applicationId);
    // Mudou de servidor (failover/troca): o UniFi do outro nó começa com o
    // estado do último backup copiado — pede pra restaurar.
    if (h.lastServerId && h.lastServerId !== h.application.serverId) {
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { lastServerId: h.application.serverId, restorePending: true, standbyServerId: h.lastServerId, status: 'RUNNING' } });
      // o vigia que assumiu ligou o daqui; o antigo (cercado) não pode voltar sozinho no próximo boot
      const old = await this.servers.getServerWithConnectOptions(h.lastServerId).catch(() => null);
      if (old) await this.ssh.runCommand(old.options, 'sudo systemctl disable uosserver >/dev/null 2>&1; true', 20_000).catch(() => undefined);
    }
    if (!h.apiKeyEnc) return null;
    try {
      const snapshot = await (await this.apiFor(h)).snapshot();
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { snapshotJson: JSON.stringify(snapshot), snapshotAt: new Date(), snapshotError: null } });
      return snapshot;
    } catch (e) {
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { snapshotError: e instanceof Error ? e.message : String(e) } });
      return null;
    }
  }

  /** Clientes conectados agora (ao vivo, não do snapshot) — tela e MCP. */
  async liveClients(applicationId: string, limit = 200) {
    const h = await this.load(applicationId);
    const api = await this.apiFor(h);
    const sites = (await api.all('/sites', 200)) as { id: string; name?: string }[];
    const out: { site: string; name: string; type: string; ip: string | null; mac: string | null; connectedAt: string | null }[] = [];
    for (const site of sites) {
      for (const raw of await api.all(`/sites/${encodeURIComponent(site.id)}/clients`, limit)) {
        const c = raw as { name?: string; type?: string; ipAddress?: string; macAddress?: string; connectedAt?: string };
        out.push({ site: site.name ?? site.id, name: c.name || c.macAddress || '?', type: c.type ?? '', ip: c.ipAddress ?? null, mac: c.macAddress ?? null, connectedAt: c.connectedAt ?? null });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /** Projetos com app do host (pro MCP achar pelo nome). */
  async listInstalls() {
    const rows = await this.prisma.hostInstall.findMany({ include: { application: { select: { id: true, name: true, slug: true, server: { select: { name: true } } } } } });
    return rows.map((h) => ({ applicationId: h.applicationId, project: h.application.name, slug: h.application.slug, server: h.application.server.name, kind: h.kind, status: h.status, version: h.version }));
  }

  /** A cada 2 min: aparelhos/clientes pra tela, alertas (AlertsService) e MCP. */
  @Cron('*/2 * * * *')
  async pollAll() {
    const rows = await this.prisma.hostInstall.findMany({ where: { status: { in: ['RUNNING', 'STOPPED'] } }, select: { applicationId: true } }).catch(() => []);
    for (const r of rows) await this.refresh(r.applicationId).catch((e) => this.logger.warn(`UniFi ${r.applicationId}: ${e instanceof Error ? e.message : e}`));
  }

  async clearRestorePending(applicationId: string) {
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { restorePending: false } });
    return { ok: true };
  }

  // ---------- backup ----------

  async setBackup(applicationId: string, enabled: boolean, destinationIds: string[]) {
    await this.load(applicationId);
    const valid = await this.prisma.backupDestination.findMany({ where: { id: { in: destinationIds } }, select: { id: true } });
    if (enabled && valid.length === 0) throw new BadRequestException('Escolha pelo menos um destino de backup (cadastre em Configurações › Backups).');
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { backupEnabled: enabled, backupDestinationIds: valid.map((d) => d.id) } });
    return { ok: true };
  }

  /** Baixa o backup automático mais novo do UniFi pro disco da API. Quem chama apaga o arquivo. */
  private async fetchLatestBackup(h: Awaited<ReturnType<HostAppsService['load']>>) {
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    const r = await this.ssh.runCommand(options, scriptCommand(readHostScript(h.kind, 'backup')), 120_000);
    const m = r.stdout.match(/file=(\S+) name=(\S+)/);
    if (!r.ok || !m) throw new Error((r.stderr || r.message || 'backup automático não encontrado').trim());
    const local = join(tmpdir(), `velix-unifi-${randomUUID()}.unf`);
    const dl = await this.ssh.downloadFile(options, m[1], local, 300_000);
    await this.ssh.runCommand(options, `sudo rm -f ${m[1]}`, 15_000).catch(() => undefined);
    if (!dl.ok) throw new Error(dl.message || 'falha ao baixar o backup');
    return { local, name: m[2] };
  }

  /** Copia o backup automático mais novo pros destinos do Velix e pro standby do cluster. */
  async runBackup(applicationId: string, onLog: LogFn = () => undefined): Promise<OpResult> {
    const h = await this.load(applicationId);
    if (!h.backupEnabled && !h.standbyServerId && h.backupDestinationIds.length === 0) {
      return { ok: false, error: 'Nenhum destino de backup nem standby configurado.' };
    }
    let file: { local: string; name: string } | null = null;
    try {
      file = await this.fetchLatestBackup(h);
      onLog(`backup do UniFi: ${file.name}\n`);
      const remoteName = backupFileName(h.application.slug, file.name);
      const errors: string[] = [];
      for (const id of h.backupDestinationIds) {
        try {
          await uploadToDestination(this.ssh, await this.destinations.resolveConnection(id), file.local, remoteName);
          onLog(`  ✓ enviado pro destino ${id}\n`);
        } catch (e) {
          errors.push(e instanceof Error ? e.message : String(e));
        }
      }
      if (h.standbyServerId) {
        await this.pushToStandby(h, file.local, file.name).catch((e) => errors.push(`standby: ${e instanceof Error ? e.message : e}`));
        onLog('  ✓ copiado pro standby do cluster\n');
      }
      await this.prisma.hostInstall.update({
        where: { applicationId },
        data: { lastBackupAt: new Date(), lastBackupFile: remoteName, lastBackupError: errors.length ? errors.join(' · ') : null },
      });
      return errors.length ? { ok: false, error: errors.join(' · ') } : { ok: true };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.prisma.hostInstall.update({ where: { applicationId }, data: { lastBackupError: error } });
      return { ok: false, error };
    } finally {
      if (file) await unlink(file.local).catch(() => undefined);
    }
  }

  private async pushToStandby(h: { kind: string; standbyServerId: string | null; applicationId: string }, local: string, name: string) {
    const { options } = await this.servers.getServerWithConnectOptions(h.standbyServerId!);
    const tmp = `/tmp/velix-unifi-${randomUUID()}.unf`;
    const up = await this.ssh.uploadFile(options, local, tmp, 300_000);
    if (!up.ok) throw new Error(up.message || 'falha ao enviar');
    const dest = standbyBackupPath(h.kind);
    const mv = await this.ssh.runCommand(options, `sudo mkdir -p $(dirname ${dest}) && sudo mv ${tmp} ${dest} && sudo chmod 600 ${dest}`, 30_000);
    if (!mv.ok) throw new Error(mv.stderr || mv.message);
    await this.prisma.hostInstall.update({ where: { applicationId: h.applicationId }, data: { standbyBackupAt: new Date(), standbyBackupFile: name } });
  }

  /** De hora em hora: o UniFi gera o backup automático no horário dele; o Velix só copia o mais novo. */
  @Cron('17 * * * *')
  async backupAll() {
    const rows = await this.prisma.hostInstall
      .findMany({ where: { status: 'RUNNING', OR: [{ backupEnabled: true }, { standbyServerId: { not: null } }] }, select: { applicationId: true } })
      .catch(() => []);
    for (const r of rows) {
      const res = await this.runBackup(r.applicationId).catch((e) => ({ ok: false, error: String(e) }));
      if (!res.ok) this.logger.warn(`backup UniFi ${r.applicationId}: ${res.error}`);
    }
  }

  /** Último backup pra baixar (restauração depois de um failover): o copiado pro nó atual, ou um novo. */
  async downloadLatestBackup(applicationId: string): Promise<{ local: string; name: string }> {
    const h = await this.load(applicationId);
    const { options } = await this.servers.getServerWithConnectOptions(h.application.serverId);
    const path = standbyBackupPath(h.kind);
    const has = await this.ssh.runCommand(options, `sudo test -f ${path} && echo yes || echo no`, 15_000);
    if (has.stdout.trim() === 'yes') {
      const tmp = `/tmp/velix-unifi-dl-${randomUUID()}.unf`;
      await this.ssh.runCommand(options, `sudo cp ${path} ${tmp} && sudo chmod 644 ${tmp}`, 30_000);
      const local = join(tmpdir(), `velix-unifi-${randomUUID()}.unf`);
      const dl = await this.ssh.downloadFile(options, tmp, local, 300_000);
      await this.ssh.runCommand(options, `sudo rm -f ${tmp}`, 15_000).catch(() => undefined);
      if (!dl.ok) throw new BadRequestException(dl.message || 'Falha ao baixar o backup');
      return { local, name: h.standbyBackupFile || `unifi-${h.application.slug}.unf` };
    }
    return this.fetchLatestBackup(h).catch((e) => {
      throw new BadRequestException(e instanceof Error ? e.message : String(e));
    });
  }

  // ---------- cluster ----------

  private async pairOf(serverId: string): Promise<string | null> {
    const m = await this.prisma.serverMirror.findFirst({ where: { OR: [{ sourceServerId: serverId }, { targetServerId: serverId }] } });
    return m ? (m.sourceServerId === serverId ? m.targetServerId : m.sourceServerId) : null;
  }

  /** Instala a mesma versão no outro nó e deixa PARADO e sem ligar no boot. */
  private async installStandbyOn(applicationId: string, targetServerId: string, v: HostAppVersion, onLog: LogFn): Promise<OpResult> {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    const { options } = await this.servers.getServerWithConnectOptions(targetServerId);
    const version = await this.runInstaller(options, m, v, false, onLog);
    const stop = await this.ssh.runCommand(options, `sudo ${m.cluster.stop} >/dev/null 2>&1; sudo systemctl disable uosserver >/dev/null 2>&1; sudo systemctl is-active uosserver || true`, 120_000);
    onLog(`standby parado (${stop.stdout.trim() || 'inativo'}) e sem ligar no boot\n`);
    await this.prisma.hostInstall.update({ where: { applicationId }, data: { standbyServerId: targetServerId, standbyVersion: version } });
    await this.rememberGateway(applicationId, targetServerId, options);
    return { ok: true };
  }

  async prepareStandby(applicationId: string, onLog: LogFn): Promise<OpResult> {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    const peerId = await this.pairOf(h.application.serverId);
    if (!peerId) return { ok: false, error: 'Este servidor não está num cluster — ative o cluster antes de preparar o standby.' };
    onLog('▸ Pré-checagem do outro nó\n');
    const check = await this.precheck(peerId, m.slug);
    for (const i of check.items) onLog(`  ${i.level === 'ok' ? '✓' : i.level === 'warn' ? '!' : '✗'} ${i.title}: ${i.detail}\n`);
    if (!check.ok || !check.platform) {
      const blocks = check.items.filter((i) => i.level === 'block').map((i) => i.title);
      const peer = await this.prisma.server.findUnique({ where: { id: peerId }, select: { name: true } });
      return {
        ok: false,
        error: `O outro nó (${peer?.name ?? 'standby'}) não passou na pré-checagem: ${blocks.join('; ') || 'veja acima'}. Resolva no ${peer?.name ?? 'outro nó'} (ex.: libere a porta ocupada parando ou mudando o serviço que a usa) e prepare de novo.`,
      };
    }
    if (!h.version) return { ok: false, error: 'Versão instalada desconhecida.' };
    // o mesmo instalador do principal (inclusive um colado à mão)
    const { v } =
      h.installerUrl && h.installerSha256 && h.installerUrl.includes(check.platform)
        ? { v: { version: h.version, createdAt: '', url: h.installerUrl, sha256: h.installerSha256, sizeBytes: 0 } }
        : await this.pickVersion(m.slug, check.platform, h.version);
    await this.installStandbyOn(applicationId, peerId, v, onLog);
    onLog('▸ Copiando o backup mais novo pro standby\n');
    const b = await this.runBackup(applicationId, onLog);
    const warnings = b.ok ? [] : [`O backup ainda não foi copiado (${b.error}). Ligue o backup automático no UniFi (Configurações › Sistema › Backups); o Velix copia de hora em hora.`];
    onLog('\n✓ Standby pronto. O vigia do cluster recebe a instrução na próxima sincronização (alguns minutos).\n');
    return { ok: true, warnings };
  }

  /**
   * Troca o UniFi de nó (mudança planejada pela tela Cluster ou volta
   * automática): copia o backup mais novo, para aqui, liga lá, rota e DNS
   * (interface + inform). Com o nó de origem fora do ar, só liga lá.
   * Depois pede a restauração do backup no UniFi do novo nó.
   */
  async switchNode(applicationId: string, targetServerId: string, opts: { updateDns?: boolean }, onLog: LogFn): Promise<OpResult & { mode: 'planned' | 'failover' }> {
    const h = await this.load(applicationId);
    const m = this.manifest(h.kind);
    if (h.standbyServerId !== targetServerId) throw new BadRequestException(`O ${m.name} não tem standby preparado nesse servidor — prepare pela tela do projeto.`);
    const source = h.application.server;
    const warnings: string[] = [];
    const sourceOpts = (await this.servers.getServerWithConnectOptions(source.id)).options;
    const alive = await this.ssh.runCommand(sourceOpts, 'echo ok', 10_000).then((r) => r.ok).catch(() => false);
    if (alive) {
      onLog(`▸ Backup final em ${source.name}\n`);
      const b = await this.runBackup(applicationId, onLog);
      if (!b.ok) warnings.push(`backup final: ${b.error}`);
      onLog(`▸ Parando em ${source.name}\n`);
      await this.ssh.runCommand(sourceOpts, `sudo ${m.cluster.stop}; sudo systemctl disable uosserver >/dev/null 2>&1; true`, 180_000, (c) => onLog(c));
    } else {
      onLog(`${source.name} não responde — ligando no outro nó com o último backup copiado\n`);
    }
    const { server: target, options } = await this.servers.getServerWithConnectOptions(targetServerId);
    onLog(`▸ Ligando em ${target.name}\n`);
    const start = await this.ssh.runCommand(options, `sudo systemctl enable uosserver >/dev/null 2>&1; sudo ${m.cluster.start}`, 300_000, (c) => onLog(c));
    if (!start.ok) {
      if (alive) await this.ssh.runCommand(sourceOpts, `sudo systemctl enable uosserver >/dev/null 2>&1; sudo ${m.cluster.start}`, 300_000).catch(() => undefined);
      return { ok: false, error: `Não ligou em ${target.name}: ${(start.stderr || start.message || "").trim()}`, mode: alive ? 'planned' : 'failover' };
    }
    await this.writeRoutes(h, options, await this.rememberGateway(applicationId, targetServerId, options));
    if (alive) {
      for (const d of h.application.domains) await this.ssh.runCommand(sourceOpts, `sudo rm -f ${TRAEFIK_DYNAMIC_DIR}/${d.id}.yml`, 15_000).catch(() => undefined);
    }
    if (opts.updateDns !== false && target.publicIp && (await this.cloudflare.hasAccount())) {
      for (const d of h.application.domains) {
        if (!d.createDnsRecord || !d.cloudflareZoneId || !d.cloudflareRecordId) continue;
        await this.cloudflare.updateRecord(d.cloudflareZoneId, d.cloudflareRecordId, { content: target.publicIp }).then(() => onLog(`  ${d.hostname} → ${target.publicIp}\n`)).catch((e) => warnings.push(`${d.hostname}: ${e instanceof Error ? e.message : e}`));
      }
      if (h.informZoneId && h.informRecordId) {
        await this.cloudflare.updateRecord(h.informZoneId, h.informRecordId, { content: target.publicIp, proxied: false }).then(() => onLog(`  ${h.informHostname} → ${target.publicIp} (adoção)\n`)).catch((e) => warnings.push(`${h.informHostname}: ${e instanceof Error ? e.message : e}`));
      }
    } else if (opts.updateDns !== false) {
      warnings.push('DNS não trocado (Cloudflare desconectada ou destino sem IP público) — aponte a interface e o inform pro novo servidor.');
    }
    await this.prisma.application.update({ where: { id: applicationId }, data: { serverId: targetServerId, status: 'RUNNING' } });
    await this.prisma.domain.updateMany({ where: { applicationId }, data: { serverId: targetServerId, status: 'PENDING' } });
    await this.prisma.hostInstall.update({
      where: { applicationId },
      data: { standbyServerId: source.id, standbyVersion: h.version, lastServerId: targetServerId, restorePending: true, status: 'RUNNING' },
    });
    await this.alerts?.notify({
      fingerprint: `unifi-switch:${applicationId}`,
      title: `${m.name} agora em ${target.name}`,
      body: `Restaure o último backup no UniFi (Configurações › Sistema › Backups) — ${h.standbyBackupFile ?? 'arquivo na tela do projeto'}. Os aparelhos voltam sozinhos pelo domínio de adoção.`,
    });
    for (const w of warnings) onLog(`! ${w}\n`);
    return { ok: true, warnings, mode: alive ? 'planned' : 'failover' };
  }

  /** Apps do host deste servidor com standby no outro — pro "promover standby" do cluster. */
  async appsWithStandby(sourceServerId: string, targetServerId: string) {
    return this.prisma.hostInstall.findMany({
      where: { standbyServerId: targetServerId, application: { serverId: sourceServerId } },
      select: { applicationId: true, application: { select: { name: true, slug: true } } },
    });
  }
}

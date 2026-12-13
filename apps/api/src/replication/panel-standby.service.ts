import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Server } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { buildConnectOptions } from '../ssh/connect-options.util';
import { VersionService } from '../version/version.service';
import { sha256 } from './routes-reconcile.util';
import {
  autoPrepareStep,
  imageIdsCommand,
  PANEL_IMAGES,
  panelCodeTarCommand,
  parseImageIds,
  parseStandbyProbe,
  renderStandbyOverride,
  renderStandbySelfUpdate,
  renderUpdaterUnits,
  standbyEnv,
  standbyNeed,
  standbyNeedKey,
  standbyProbeCommand,
  STANDBY_UPDATE_SCRIPT,
  type StandbyInspect,
} from './panel-standby.util';

type LogFn = (chunk: string) => void;

const PANEL_ROOT = '/opt/velix';
const READY = `${PANEL_ROOT}/.panel-ready`;
const CODE_PKG = `${PANEL_ROOT}/.panel-code.tgz`;
const IMAGES_PKG = `${PANEL_ROOT}/.panel-images.tgz`;
const IMAGES = PANEL_IMAGES.join(' ');

/**
 * Painel reserva (fase 2): deixa o nó par do servidor do painel com o painel
 * pronto pra subir numa queda — código, imagens, `.env` com a identidade do
 * par (fase 1) e override sem Traefik próprio. Não liga nada lá: quem sobe é
 * o vigia, na queda (fase 3). Completo quando a versão ou as imagens mudam;
 * só a configuração quando ela muda — conferido a cada 5 min e logo depois de
 * atualizar, uma tentativa automática por situação (ver autoPrepareStep).
 * Ver docs/superpowers/specs/2026-10-14-painel-reserva-design.md.
 */
@Injectable()
export class PanelStandbyService implements OnModuleInit {
  private readonly logger = new Logger(PanelStandbyService.name);
  private readonly hostDir = process.env.VELIX_HOST_DIR?.trim() || '/host/velix';
  private running = false;
  private lastError: string | null = null;
  private lastErrorAt: string | null = null;
  /** Situação que a tentativa automática não conseguiu consertar — a auto-correção segue daí. */
  private failedKey: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly version: VersionService,
  ) {}

  onModuleInit() {
    // Depois de subir (atualização acabou de terminar): se o reserva está em
    // outra versão, prepara completo — com folga pro resto da API subir.
    if (process.env.VELIX_PANEL_STANDBY === 'true') return;
    setTimeout(() => void this.auto().catch(() => undefined), 3 * 60_000).unref?.();
  }

  @Cron('*/5 * * * *')
  async scheduled() {
    await this.auto().catch(() => undefined);
  }

  /** Prepara sozinho o que falta (nada, só a configuração ou completo) — uma tentativa por situação. */
  async auto(): Promise<void> {
    if (process.env.VELIX_PANEL_STANDBY === 'true' || this.running) return;
    const n = await this.nodes();
    if (!n) return;
    const i = await this.inspect(n).catch(() => null);
    if (!i) return; // sem acesso agora: confere de novo na próxima volta
    const need = standbyNeed(i);
    if (need.kind === 'skip') {
      // pronto (inclusive consertado por fora): erro velho não fica na tela
      this.lastError = this.lastErrorAt = this.failedKey = null;
      return;
    }
    const key = standbyNeedKey(need, i);
    if (!autoPrepareStep({ need, key, failedKey: this.failedKey, running: this.running }).run) return;
    if (need.kind === 'full') this.logger.log(`Painel reserva em ${n.peer.name}: ${need.reason} — preparando sozinho.`);
    const r = await this.prepare({ full: need.kind === 'full' }, () => undefined);
    if (!r.ok) this.failedKey = key;
  }

  /** Servidor do painel e o par dele no cluster (null = sem para onde ir). */
  private async nodes(): Promise<{ panel: Server; peer: Server } | null> {
    const panel = await this.prisma.server.findFirst({ where: { isLocal: true } });
    if (!panel) return null;
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: panel.id } });
    if (!mirror || mirror.promotedAt) return null;
    const peer = await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } });
    return peer ? { panel, peer } : null;
  }

  /** O que o reserva deve receber (identidade do par no `.env`, override e atualizador). */
  private config(peer: Server) {
    const env = standbyEnv(readFileSync(join(this.hostDir, '.env'), 'utf8'), { serverId: peer.id, publicIp: peer.publicIp, name: peer.name });
    const override = renderStandbyOverride();
    const updater = renderStandbySelfUpdate(PANEL_ROOT);
    const units = renderUpdaterUnits(PANEL_ROOT);
    // o atualizador entra no hash: reserva já pronto recebe ele na próxima conferência
    return { env, override, updater, units, configHash: sha256(env + override + updater + units.path + units.service) };
  }

  /** Marcador e imagens do reserva, imagens do painel. Erro = sem acesso ao reserva. */
  private async inspect(n: { panel: Server; peer: Server }): Promise<StandbyInspect> {
    const [peer, panel] = await Promise.all([
      this.run(buildConnectOptions(n.peer), standbyProbeCommand(READY), `sem acesso a ${n.peer.name}`, 15_000),
      this.ssh.runCommand(buildConnectOptions(n.panel), imageIdsCommand(), 15_000).catch(() => null),
    ]);
    const p = parseStandbyProbe(peer.stdout);
    return {
      ready: p.ready,
      version: this.version.getVersion(),
      configHash: this.config(n.peer).configHash,
      peerImages: p.images,
      panelImages: panel?.ok ? parseImageIds(panel.stdout) : null,
    };
  }

  private async run(opts: SshConnectOptions, command: string, label: string, timeoutMs = 120_000) {
    const r = await this.ssh.runCommand(opts, command, timeoutMs);
    if (!r.ok) throw new Error(`${label}: ${(r.stderr || r.stdout || r.message || '').trim().slice(-300)}`);
    return r;
  }

  /**
   * `issue`: o que falta pra ele estar pronto (null = pronto, ou sem acesso
   * agora — `reachable`). `autoPending`: o preparo automático ainda vai tentar
   * (em até 5 min); falhou, fica com a auto-correção e `error` diz o motivo.
   */
  async status() {
    const n = await this.nodes();
    const panelVersion = this.version.getVersion();
    const base = { error: this.lastError, errorAt: this.lastErrorAt, running: this.running, panelVersion };
    if (!n) return { ...base, peer: null, reachable: false, ready: false, version: null, preparedAt: null, issue: null, autoPending: false };
    const i = await this.inspect(n).catch(() => null);
    if (!i) return { ...base, peer: n.peer.name, reachable: false, ready: false, version: null, preparedAt: null, issue: null, autoPending: false };
    const need = standbyNeed(i);
    const step = autoPrepareStep({ need, key: standbyNeedKey(need, i), failedKey: this.failedKey, running: this.running });
    return {
      ...base,
      peer: n.peer.name,
      reachable: true,
      ready: need.kind !== 'full',
      version: i.ready?.version ?? null,
      preparedAt: i.ready?.preparedAt ?? null,
      issue: need.kind === 'full' ? need.reason : null,
      autoPending: step.pending,
    };
  }

  /** velix-updater.path ativo no reserva (null = sem reserva ou sem acesso) — auto-correção. */
  async standbyUpdaterActive(): Promise<boolean | null> {
    const n = await this.nodes();
    if (!n) return null;
    const r = await this.ssh.runCommand(buildConnectOptions(n.peer), 'systemctl is-active velix-updater.path 2>/dev/null; true', 15_000).catch(() => null);
    return r?.ok ? r.stdout.trim() === 'active' : null;
  }

  /** Código e imagens do painel deste nó (`from`, onde /opt/velix é o hostDir) pro outro. */
  private async ship(from: SshConnectOptions, to: SshConnectOptions, toName: string, version: string, onLog: LogFn) {
    onLog(`== Código do painel (versão ${version}) ==\n`);
    await this.run(from, panelCodeTarCommand(PANEL_ROOT, CODE_PKG), 'empacotar o código', 300_000);
    onLog('== Imagens do painel (alguns minutos) ==\n');
    await this.run(from, `docker save ${IMAGES} | gzip -1 > ${IMAGES_PKG}`, 'empacotar as imagens', 1_800_000);
    try {
      onLog(`== Enviando para ${toName} ==\n`);
      for (const [pkg, tmp] of [
        [CODE_PKG, '/tmp/velix-panel-code.tgz'],
        [IMAGES_PKG, '/tmp/velix-panel-images.tgz'],
      ]) {
        const up = await this.ssh.uploadFile(to, join(this.hostDir, pkg.slice(PANEL_ROOT.length + 1)), tmp, 1_800_000);
        if (!up.ok) throw new Error(`enviar ${pkg} para ${toName}: ${up.message}`);
      }
    } finally {
      await this.ssh.runCommand(from, `rm -f ${CODE_PKG} ${IMAGES_PKG}`, 30_000).catch(() => undefined);
    }
    onLog(`== Instalando em ${toName} ==\n`);
    await this.run(to, `sudo mkdir -p ${PANEL_ROOT} && sudo tar -xzf /tmp/velix-panel-code.tgz -C ${PANEL_ROOT} && rm -f /tmp/velix-panel-code.tgz`, 'extrair o código', 300_000);
    await this.run(to, `gunzip -c /tmp/velix-panel-images.tgz | sudo docker load && rm -f /tmp/velix-panel-images.tgz`, 'carregar as imagens', 1_800_000);
  }

  /**
   * Antes de devolver o painel: se ele foi atualizado aqui no reserva, a origem
   * recebe código e imagens desta versão — senão subia a versão velha contra o
   * banco já migrado pela nova. Só código e imagens: o `.env`, o Traefik e os
   * projetos da origem ficam como estão (PANEL_CODE_EXCLUDES).
   */
  async syncToOrigin(origin: Server, onLog: LogFn): Promise<void> {
    const local = await this.prisma.server.findFirst({ where: { isLocal: true } });
    if (!local) throw new Error('servidor local não encontrado');
    if (!(await this.originBehind(origin))) return;
    const version = this.version.getVersion();
    this.logger.log(`Levando o painel ${version} para ${origin.name} antes de devolver.`);
    await this.ship(buildConnectOptions(local), buildConnectOptions(origin), origin.name, version, onLog);
  }

  /** A origem tem outra versão do painel que a deste nó? */
  async originBehind(origin: Server): Promise<boolean> {
    const cur = await this.run(buildConnectOptions(origin), `cat ${PANEL_ROOT}/apps/api/VERSION 2>/dev/null || true`, `sem acesso a ${origin.name}`, 15_000);
    return cur.stdout.trim() !== this.version.getVersion();
  }

  /**
   * Botão "Atualizar" com o painel rodando no reserva: sem isto o pedido ficava
   * no disco sem ninguém pegar (WC-02, 17/10). Nunca por cima do atualizador
   * de uma instalação completa (o do install.sh) — só cria ou troca o do reserva.
   */
  private async installUpdater(opts: SshConnectOptions, script: string, units: { path: string; service: string }) {
    const own = await this.ssh.runCommand(opts, `sudo test ! -e ${STANDBY_UPDATE_SCRIPT} || sudo grep -q 'painel reserva do cluster' ${STANDBY_UPDATE_SCRIPT}`, 15_000);
    if (!own.ok) return;
    for (const [path, content, mode] of [
      [STANDBY_UPDATE_SCRIPT, script, '700'],
      ['/etc/systemd/system/velix-updater.path', units.path, '644'],
      ['/etc/systemd/system/velix-updater.service', units.service, '644'],
    ]) {
      const w = await this.ssh.writeRemoteFile(opts, path, content, mode);
      if (!w.ok) throw new Error(`gravar ${path}: ${w.message}`);
    }
    await this.run(opts, 'sudo systemctl daemon-reload && sudo systemctl enable --now velix-updater.path', 'ligar o atualizador do reserva');
  }

  async prepare(opts: { full: boolean }, onLog: LogFn): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
    if (this.running) return { ok: false, error: 'A preparação do painel reserva já está em andamento.' };
    const n = await this.nodes();
    if (!n) return { ok: false, error: 'O servidor do painel ainda não tem para onde copiar — ative o cluster com outro servidor.' };
    this.running = true;
    try {
      const panelOpts = buildConnectOptions(n.panel);
      const peerOpts = buildConnectOptions(n.peer);
      await this.run(peerOpts, 'echo ok', `sem acesso a ${n.peer.name}`, 15_000);

      const { env, override, updater, units, configHash } = this.config(n.peer);
      const version = this.version.getVersion();
      const need = standbyNeed(await this.inspect(n));
      const full = opts.full || need.kind === 'full';
      if (!full && need.kind === 'skip') {
        this.lastError = null;
        this.failedKey = null;
        return { ok: true, skipped: true };
      }

      if (full) {
        await this.ship(panelOpts, peerOpts, n.peer.name, version, onLog);
        // chave própria do par pro "servidor local" do painel reserva (fase 1)
        await this.run(
          peerOpts,
          [
            `sudo test -f ${PANEL_ROOT}/.velix-local-key || sudo ssh-keygen -q -t ed25519 -N '' -C velix-local -f ${PANEL_ROOT}/.velix-local-key`,
            'sudo mkdir -p /root/.ssh && sudo chmod 700 /root/.ssh',
            `P=$(sudo cat ${PANEL_ROOT}/.velix-local-key.pub)`,
            'sudo grep -qxF "$P" /root/.ssh/authorized_keys 2>/dev/null || echo "$P" | sudo tee -a /root/.ssh/authorized_keys >/dev/null',
            'sudo chmod 600 /root/.ssh/authorized_keys',
          ].join(' && '),
          'chave local do reserva',
        );
      }

      onLog('== Configuração ==\n');
      for (const [path, content, mode] of [
        [`${PANEL_ROOT}/.env`, env, '600'],
        [`${PANEL_ROOT}/docker-compose.override.yml`, override, '644'],
      ]) {
        const w = await this.ssh.writeRemoteFile(peerOpts, path, content, mode);
        if (!w.ok) throw new Error(`gravar ${path}: ${w.message}`);
      }
      await this.run(peerOpts, `cd ${PANEL_ROOT} && sudo docker compose -p velix-system config -q`, 'conferir o compose do reserva');
      await this.installUpdater(peerOpts, updater, units);
      const marker = JSON.stringify({ version, configHash, preparedAt: new Date().toISOString() });
      const w = await this.ssh.writeRemoteFile(peerOpts, READY, marker, '644');
      if (!w.ok) throw new Error(`gravar o marcador: ${w.message}`);
      this.lastError = null;
      this.lastErrorAt = null;
      this.failedKey = null;
      onLog(`Painel reserva pronto em ${n.peer.name} (versão ${version}).\n`);
      if (full) this.logger.log(`Painel reserva pronto em ${n.peer.name} (versão ${version}).`);
      return { ok: true };
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.lastErrorAt = new Date().toISOString();
      this.logger.warn(`Painel reserva: ${this.lastError}`);
      onLog(`✗ ${this.lastError}\n`);
      return { ok: false, error: this.lastError };
    } finally {
      this.running = false;
    }
  }
}

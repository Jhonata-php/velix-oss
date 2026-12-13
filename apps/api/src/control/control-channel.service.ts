import { ModuleRef } from '@nestjs/core';
import { UpdateService } from '../updates/update.service';
import { SupportService } from '../support/support.service';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { WebSocket } from 'ws';
import { PrismaService } from '../prisma/prisma.service';
import { LicenseSettingsService } from '../license/license-settings.service';
import { VersionService } from '../version/version.service';
import { buildCheckinSnapshot } from '../license/checkin-snapshot.util';
import { buildControlStatus } from './control-status.util';
import { deriveMirrorHealth } from '../replication/mirror-health.util';
import { verifyFrameSig } from './control-signature.util';
import { PingFrame, WelcomeFrame } from './frame';
import { LicenseCheckinService } from '../license/license-checkin.service';

const CONTROL_PATH = '/api/v1/control';
const TICK_MS = 15_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
/** Sem credencial no boot: o auto-registro pode chegar depois — tenta de novo. */
const CREDENTIAL_RETRY_MS = 60_000;
/** Teto do `event.status`; acima disso a lista de servidores é cortada. */
const STATUS_MAX_BYTES = 512 * 1024;
const STATUS_MAX_SERVERS = 200;

/**
 * Cliente do canal de controle: disca `wss://<adminUrl>/api/v1/control`, faz o
 * handshake `hello`/`welcome` (auth pela license key), responde `ping` com
 * `pong` e empurra `{ t:'event', kind:'status' }` a cada 15s. SP1a: sem
 * tratamento de `req`/comandos (isso é SP1b) e sem derrubar a conexão por
 * assinatura ruim — só loga.
 */
@Injectable()
export class ControlChannelService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ControlChannelService.name);
  private socket: WebSocket | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private credentialTimer: NodeJS.Timeout | null = null;
  private reconnectDelay = BACKOFF_MIN_MS;
  private stopped = false;
  private adminUrl = '';
  private licenseKey = '';
  private controlPublicKey: string | null = null;
  /** Inspecionado pelo self-check: última verificação de sig do `welcome`. */
  private lastWelcomeSigOk: boolean | null = null;

  // ponytail: mesma derivação de LicenseCheckinService.instanceId, duplicada de
  // propósito — são dois campos triviais, um util comum não paga o acoplamento.
  readonly instanceId = createHash('sha256')
    .update(process.env.JWT_SECRET ?? '')
    .digest('hex')
    .slice(0, 32);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: LicenseSettingsService,
    private readonly version: VersionService,
    private readonly moduleRef?: ModuleRef,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.VELIX_DISABLE_REMOTE_CONTROL === 'true') return;
    await this.tryStart();
  }

  /**
   * Resolve a credencial e conecta. Sem credencial ainda (auto-registro do
   * LicenseCheckinService roda à parte, a cada 2min), reagenda em 60s em vez de
   * desistir até o próximo restart do container.
   */
  async tryStart(): Promise<void> {
    if (this.stopped) return;
    const { adminUrl, licenseKey } = await this.settings.resolve();
    if (!adminUrl || !licenseKey) {
      this.logger.debug('Sem credencial de licença — nova tentativa do canal de controle em 60s.');
      this.scheduleCredentialRetry();
      return;
    }
    this.adminUrl = adminUrl;
    this.licenseKey = licenseKey;
    this.connect();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.clearTimers();
    try {
      this.socket?.close();
    } catch {
      /* já estava fechado */
    }
    this.socket = null;
  }

  buildHello(): { t: 'hello'; licenseKey: string; instanceId: string; version: string } {
    return { t: 'hello', licenseKey: this.licenseKey, instanceId: this.instanceId, version: this.version.getVersion() };
  }

  /** Extraído para o self-check trocar por um WebSocket falso. */
  makeSocket(): WebSocket {
    return new WebSocket(this.adminUrl.replace(/^http/, 'ws') + CONTROL_PATH);
  }

  connect(): void {
    if (this.stopped) return;
    this.clearReconnect();
    const ws = this.makeSocket();
    this.socket = ws;

    ws.on('open', () => {
      // O backoff NÃO reseta aqui: o servidor aceita o upgrade e só rejeita no
      // handshake (licença revogada), então `open` sem `welcome` não é sucesso.
      // Quem reseta é o onWelcome.
      this.send(this.buildHello());
      this.clearTick();
      this.tickTimer = setInterval(
        () =>
          void this.tick().catch((e) =>
            this.logger.warn(`Canal de controle: tick falhou (${e instanceof Error ? e.message : String(e)}).`),
          ),
        TICK_MS,
      );
      this.tickTimer.unref?.();
    });
    ws.on('message', (raw: unknown) => this.handleFrame(String(raw)));
    ws.on('close', () => this.scheduleReconnect());
    ws.on('error', (err: Error) => {
      this.logger.warn(`Canal de controle: erro no socket (${err?.message ?? err}).`);
      this.scheduleReconnect();
    });
  }

  handleFrame(raw: string): void {
    let frame: { t?: string; ts?: number } & Record<string, unknown>;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;

    switch (frame.t) {
      case 'welcome':
        this.onWelcome(frame as unknown as WelcomeFrame);
        return;
      case 'ping':
        this.send({ t: 'pong', ts: (frame as unknown as PingFrame).ts });
        return;
      case 'event':
        // Versão nova publicada no Velix Cloud: confere na hora em vez de
        // esperar o cron de 10 min. Só com assinatura válida — o pior que um
        // frame falso faria é uma verificação a mais, mas não custa exigir.
        if (frame.kind === 'version' && this.controlPublicKey && verifyFrameSig(frame as Record<string, unknown> & { sig?: string }, this.controlPublicKey)) {
          // UpdateModule depende de módulos que dependem deste — buscar na hora evita o ciclo.
          void this.moduleRef
            ?.get(UpdateService, { strict: false })
            .check({ force: true })
            .catch((e: unknown) => this.logger.warn(`Canal de controle: verificação de versão falhou (${e instanceof Error ? e.message : String(e)}).`));
        }
        // Plano mudou no Velix Cloud (upgrade, troca pelo admin): check-in na
        // hora pra licença nova chegar em segundos — ela vem assinada no
        // check-in e é conferida com a chave fixada, este frame só acorda.
        if (frame.kind === 'license' && this.controlPublicKey && verifyFrameSig(frame as Record<string, unknown> & { sig?: string }, this.controlPublicKey)) {
          void this.moduleRef
            ?.get(LicenseCheckinService, { strict: false })
            .checkinNow()
            .catch((e: unknown) => this.logger.warn(`Canal de controle: check-in de licença falhou (${e instanceof Error ? e.message : String(e)}).`));
        }
        // A equipe do suporte respondeu (ou mudou o estado de) um chamado
        // deste painel: busca na hora e avisa quem abriu.
        if (frame.kind === 'support' && this.controlPublicKey && verifyFrameSig(frame as Record<string, unknown> & { sig?: string }, this.controlPublicKey)) {
          void this.moduleRef?.get(SupportService, { strict: false }).sync('canal de controle');
        }
        return;
      default:
        return;
    }
  }

  /** Colhe snapshot + espelho + servidores e envia o `event.status`. */
  async tick(): Promise<void> {
    if (this.socket?.readyState !== WebSocket.OPEN) return;

    const [snapshot, mirrorRows, servers, replicated] = await Promise.all([
      buildCheckinSnapshot(this.prisma),
      this.prisma.serverMirror.findMany({
        include: { sourceServer: { select: { name: true } }, targetServer: { select: { name: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.server.findMany({ select: { id: true, name: true, status: true } }),
      this.prisma.projectService.findMany({
        where: { replicationEnabled: true },
        select: { application: { select: { serverId: true } } },
      }),
    ]);
    const mirrors = mirrorRows.map((m) => ({
      sourceServerId: m.sourceServerId,
      sourceServerName: m.sourceServer.name,
      targetServerId: m.targetServerId,
      targetServerName: m.targetServer.name,
      status: deriveMirrorHealth(m),
      lastSyncAt: m.lastSyncAt,
      lastSyncError: m.lastSyncError,
      snapshotIntervalSec: m.snapshotIntervalSec,
      promotedAt: m.promotedAt,
      replicatedServices: replicated.filter((r) => r.application.serverId === m.sourceServerId).length,
    }));

    let data = buildControlStatus({
      version: this.version.getVersion(),
      snapshot,
      uptimeSec: Math.floor(process.uptime()),
      mirror: mirrors[0] ? { status: mirrors[0].status, lastSyncAt: mirrors[0].lastSyncAt } : null,
      mirrors,
      servers,
    });
    // O outro lado tem limite de leitura no WS: acima do teto, corta a lista de
    // servidores em vez de mandar um frame que o servidor recusa em silêncio.
    if (JSON.stringify(data).length > STATUS_MAX_BYTES) {
      this.logger.warn(
        `Canal de controle: event.status acima de ${STATUS_MAX_BYTES} bytes com ${data.servers.length} servidores — cortando para ${STATUS_MAX_SERVERS}.`,
      );
      data = { ...data, servers: data.servers.slice(0, STATUS_MAX_SERVERS) };
    }
    this.send({ t: 'event', kind: 'status', data });
  }

  private onWelcome(frame: WelcomeFrame): void {
    // Handshake completo = a única prova de conexão boa; só aqui o backoff volta
    // ao mínimo (senão, licença revogada vira reconexão a ~1/s pra sempre).
    this.reconnectDelay = BACKOFF_MIN_MS;

    // TOFU: primeira vez confia e guarda a chave; depois sempre verifica.
    if (frame.controlPublicKey) this.controlPublicKey = frame.controlPublicKey;
    const key = this.controlPublicKey;
    if (!key) return;

    this.lastWelcomeSigOk = verifyFrameSig(frame as unknown as Record<string, unknown> & { sig?: string }, key);
    if (!this.lastWelcomeSigOk) {
      // SP1a só registra; SP1b é que derruba a conexão.
      this.logger.warn('Canal de controle: assinatura do `welcome` não confere — seguindo mesmo assim (SP1a).');
    }
  }

  private send(obj: unknown): void {
    try {
      this.socket?.send(JSON.stringify(obj));
    } catch {
      /* socket saiu no meio do caminho */
    }
  }

  private scheduleReconnect(): void {
    this.clearTick();
    if (this.stopped || this.reconnectTimer) return;

    const jitter = Math.floor(Math.random() * 1_000);
    const delay = Math.min(this.reconnectDelay, BACKOFF_MAX_MS) + jitter;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, BACKOFF_MAX_MS);
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private scheduleCredentialRetry(): void {
    if (this.stopped || this.credentialTimer) return;
    this.credentialTimer = setTimeout(() => {
      this.credentialTimer = null;
      void this.tryStart().catch((e) =>
        this.logger.warn(
          `Canal de controle: nova tentativa de credencial falhou (${e instanceof Error ? e.message : String(e)}).`,
        ),
      );
    }, CREDENTIAL_RETRY_MS);
    this.credentialTimer.unref?.();
  }

  private clearTimers(): void {
    this.clearTick();
    this.clearReconnect();
    if (this.credentialTimer) {
      clearTimeout(this.credentialTimer);
      this.credentialTimer = null;
    }
  }

  private clearTick(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

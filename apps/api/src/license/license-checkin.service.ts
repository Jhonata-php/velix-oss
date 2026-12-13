import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SupportService } from '../support/support.service';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'crypto';
import { VersionService } from '../version/version.service';
import { PrismaService } from '../prisma/prisma.service';
import { LicenseSettingsService, resolveCloudUrl } from './license-settings.service';
import { buildCheckinSnapshot } from './checkin-snapshot.util';
import { CHECKIN_EVERY_SEC, checkinNodeName, checkinPushTokens } from './checkin-payload.util';
import { LicenseStateService } from './license-state.service';

/**
 * Reporta esta instalação pro velix-admin (central de licenças da Need
 * Solutions). adminUrl/licenseKey vêm de: Setting gravado pelo fluxo
 * "Conectar com Velix Cloud" (LicenseController) OU VELIX_ADMIN_URL/
 * VELIX_LICENSE_KEY no .env (caminho antigo, gravado pelo install.sh) OU
 * auto-registro sozinho no boot (tryAutoRegister — plano Free, anônimo,
 * contra o cloud oficial por padrão). Essa terceira via é nova: qualquer
 * instalação com JWT_SECRET definido (sempre) tenta se registrar sozinha,
 * diferente do comportamento anterior que era 100% opt-in por variável de
 * ambiente. VELIX_DISABLE_CLOUD_AUTOREGISTER=true desliga só essa parte —
 * quem já configurou adminUrl/licenseKey manualmente nunca é afetado.
 */
/** Endereço público deste painel — o Velix Cloud usa como nome e link da
 * instalação (antes toda instalação aparecia como "Instalação automática"). */
function panelUrl(): string | undefined {
  const origin = (process.env.WEB_ORIGIN ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(origin) ? origin : undefined;
}

@Injectable()
export class LicenseCheckinService implements OnModuleInit {
  private readonly logger = new Logger(LicenseCheckinService.name);

  /**
   * Identificador estável desta instalação, derivado do JWT_SECRET (gerado
   * uma única vez pelo install.sh e preservado em toda atualização) — evita
   * criar tabela/arquivo só pra guardar um ID, e continua o mesmo mesmo que
   * o container seja recriado do zero.
   */
  readonly instanceId = process.env.JWT_SECRET
    ? createHash('sha256').update(process.env.JWT_SECRET).digest('hex').slice(0, 32)
    : null;

  constructor(
    private readonly version: VersionService,
    private readonly settings: LicenseSettingsService,
    private readonly prisma: PrismaService,
    private readonly licenseState: LicenseStateService,
    private readonly moduleRef?: ModuleRef,
  ) {}

  async onModuleInit() {
    await this.tryCheckin();
  }

  // A cada minuto (era 2): o check-in é o batimento que o Velix Cloud usa pro
  // aviso de "instalação sem sinal" — ver checkin-payload.util.ts. Roda no
  // painel reserva do cluster também (mesma licença), pra a ponta que está
  // de pé continuar batendo.
  @Cron('* * * * *')
  async scheduledCheckin() {
    await this.tryCheckin();
  }

  /** Check-in fora de hora — o Cloud avisou pelo canal que o plano mudou. */
  async checkinNow() {
    await this.tryCheckin();
  }

  private async tryCheckin() {
    if (!this.instanceId) return;
    let { adminUrl, licenseKey } = await this.settings.resolve();

    if (!adminUrl || !licenseKey) {
      const registered = await this.tryAutoRegister().catch((err) => {
        this.logger.warn(`Auto-registro no Velix Cloud falhou: ${err instanceof Error ? err.message : err}`);
        return null;
      });
      if (!registered) return;
      ({ adminUrl, licenseKey } = registered);
    }

    await this.checkin(adminUrl, licenseKey).catch((err) =>
      this.logger.warn(`Check-in de licença falhou: ${err instanceof Error ? err.message : err}`),
    );
  }

  /**
   * Toda instalação nova se registra sozinha no Velix Cloud assim que sobe
   * — plano Free, sem vínculo com conta nenhuma (ver POST /instances/
   * self-register no velix-admin). É só o "ligar" — pra aparecer numa conta
   * de verdade, a pessoa ainda precisa ir em Configurações > Licença e
   * clicar em "Vincular à minha conta" (LicenseController.connectStart),
   * que reconhece esse mesmo instanceId e associa em vez de criar outro.
   * Só roda quando não há credencial nenhuma ainda — depois de
   * conectado/vinculado, essa etapa nunca mais é chamada.
   */
  private async tryAutoRegister(): Promise<{ adminUrl: string; licenseKey: string } | null> {
    if (!this.instanceId) return null;
    // Escotilha de privacidade pra quem clona o repositório puro e não quer
    // NENHUMA chamada automática pro cloud oficial, nem pra um registro
    // anônimo — o resto do serviço já respeita "sem credencial = sem
    // chamada", isso só impede que a credencial seja obtida sozinha.
    if (process.env.VELIX_DISABLE_CLOUD_AUTOREGISTER === 'true') return null;
    // Fora do container de produção (npm run dev, testes locais) não registra
    // no cloud OFICIAL: cada `nest start` de desenvolvedor virava uma
    // instância-fantasma "Instalação automática" na frota real. Quem aponta
    // VELIX_CLOUD_URL pra um velix-admin próprio continua registrando.
    if (process.env.NODE_ENV !== 'production' && !process.env.VELIX_CLOUD_URL) return null;
    const cloudUrl = resolveCloudUrl();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    let res: Response;
    try {
      res = await fetch(`${cloudUrl}/api/v1/instances/self-register`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceId: this.instanceId, panelUrl: panelUrl() }),
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!res.ok) return null;

    const body = (await res.json()) as { licenseKey?: string };
    if (!body.licenseKey) return null;

    await this.settings.save(cloudUrl, body.licenseKey);
    this.logger.log('Instalação registrada automaticamente no Velix Cloud (plano Free, sem conta vinculada ainda).');
    return { adminUrl: cloudUrl, licenseKey: body.licenseKey };
  }

  private async checkin(adminUrl: string, licenseKey: string): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
      const snapshot = await buildCheckinSnapshot(this.prisma).catch(() => null);
      const [pushTokens, node] = await Promise.all([this.pushTokens().catch(() => undefined), this.node().catch(() => undefined)]);
      const res = await fetch(`${adminUrl}/api/v1/checkin`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${licenseKey}`,
        },
        body: JSON.stringify({
          instanceId: this.instanceId,
          version: this.version.getVersion(),
          snapshot,
          panelUrl: panelUrl(),
          pushTokens,
          node,
          checkinEverySec: CHECKIN_EVERY_SEC,
        }),
      });

      if (!res.ok) {
        this.logger.warn(`velix-admin recusou o check-in (HTTP ${res.status}).`);
        return;
      }

      const body = (await res.json().catch(() => null)) as { updateAvailable?: boolean; latestVersion?: string; license?: unknown; supportUpdatedAt?: string } | null;
      await this.licenseState.apply(body?.license).catch((err) =>
        this.logger.warn(`Falha ao guardar a licença: ${err instanceof Error ? err.message : err}`),
      );
      if (body?.updateAvailable) {
        this.logger.log(`Nova versão publicada no canal de licença: ${body.latestVersion}.`);
      }
      // Resposta nova do suporte (caminho de reserva do aviso pelo canal de
      // controle). SupportModule importa este módulo — buscar na hora evita o ciclo.
      if (body?.supportUpdatedAt) {
        void this.moduleRef
          ?.get(SupportService, { strict: false })
          .onCheckin(body.supportUpdatedAt)
          .catch((err: unknown) => this.logger.warn(`Suporte: sincronização pelo check-in falhou (${err instanceof Error ? err.message : err}).`));
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Aparelhos que querem o aviso de servidor fora do ar (mesma regra do vigia do cluster). */
  private async pushTokens(): Promise<string[]> {
    const muted = (await this.prisma.user.findMany({ where: { notificationMuted: { has: 'server' } }, select: { id: true } })).map((u) => u.id);
    const devices = await this.prisma.deviceToken.findMany({
      where: muted.length ? { userId: { notIn: muted } } : {},
      orderBy: { lastSeenAt: 'desc' },
      select: { fcmToken: true },
    });
    return checkinPushTokens(devices.map((d) => d.fcmToken));
  }

  /** Em qual servidor este painel está — no cluster o reserva usa a mesma licença. */
  private async node(): Promise<{ name: string; standby: boolean }> {
    const standby = process.env.VELIX_PANEL_STANDBY === 'true';
    const id = process.env.VELIX_LOCAL_SERVER_ID?.trim();
    const [byId, local] = await Promise.all([
      id ? this.prisma.server.findUnique({ where: { id }, select: { name: true } }) : null,
      this.prisma.server.findFirst({ where: { isLocal: true }, select: { name: true } }),
    ]);
    return { name: checkinNodeName({ standby, byIdName: byId?.name ?? null, localName: local?.name ?? null, envName: process.env.VELIX_LOCAL_NAME }), standby };
  }
}

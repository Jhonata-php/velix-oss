import { Injectable, Logger } from '@nestjs/common';
import * as admin from 'firebase-admin';
import { PrismaService } from '../prisma/prisma.service';
import { collectInvalidTokens } from './push.util';
import { WebPushService } from './web-push.service';
import type { NotificationCategory } from './notification-categories';
import { LicenseSettingsService } from '../license/license-settings.service';

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, string>;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private sender: admin.messaging.Messaging | null | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly web?: WebPushService,
    private readonly license?: LicenseSettingsService,
  ) {}

  private getSender(): admin.messaging.Messaging | null {
    if (this.sender !== undefined) return this.sender;

    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      // Normal: o Firebase do app é do Velix, não do cliente — o push sai pelo
      // Velix Cloud (ver sendViaCloud).
      this.logger.log('Sem FIREBASE_SERVICE_ACCOUNT_JSON local — push do app vai pelo Velix Cloud.');
      this.sender = null;
      return null;
    }

    try {
      const app = admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) });
      this.sender = admin.messaging(app);
    } catch (err) {
      this.logger.error(`Falha ao inicializar Firebase: ${err instanceof Error ? err.message : err}`);
      this.sender = null;
    }
    return this.sender;
  }

  async registerDevice(userId: string, platform: 'ios' | 'android', fcmToken: string) {
    await this.prisma.deviceToken.upsert({
      where: { fcmToken },
      update: { userId, platform, lastSeenAt: new Date() },
      create: { userId, platform, fcmToken },
    });
  }

  async unregisterDevice(userId: string, id: string) {
    await this.prisma.deviceToken.deleteMany({ where: { id, userId } });
  }

  async sendToUser(userId: string, message: PushMessage) {
    const devices = await this.prisma.deviceToken.findMany({ where: { userId } });
    await this.sendToTokens(devices.map((d) => d.fcmToken), message);
    await this.web?.sendToUser(userId, message).catch((err) => this.logger.warn(`web push: ${err instanceof Error ? err.message : err}`));
  }

  /** Broadcast pra todo dispositivo registrado — usado por avisos que não são
   * de um usuário específico (ex.: nova versão do Velix disponível). */
  async sendToAll(message: PushMessage, category?: NotificationCategory) {
    // Quem desligou esta categoria em Configurações → Alertas fica de fora.
    const muted = category
      ? (await this.prisma.user.findMany({ where: { notificationMuted: { has: category } }, select: { id: true } })).map((u) => u.id)
      : [];
    const where = muted.length ? { userId: { notIn: muted } } : {};
    const devices = await this.prisma.deviceToken.findMany({ where, select: { fcmToken: true } });
    const data = category ? { ...message.data, category } : message.data;
    await this.sendToTokens(devices.map((d) => d.fcmToken), { ...message, data });
    await this.web?.sendToAll({ ...message, data }, muted).catch((err) => this.logger.warn(`web push: ${err instanceof Error ? err.message : err}`));
  }

  async getMuted(userId: string): Promise<string[]> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { notificationMuted: true } });
    return u?.notificationMuted ?? [];
  }

  async setMuted(userId: string, muted: NotificationCategory[]) {
    await this.prisma.user.update({ where: { id: userId }, data: { notificationMuted: Array.from(new Set(muted)) } });
    return this.getMuted(userId);
  }

  private async sendToTokens(tokens: string[], message: PushMessage) {
    if (tokens.length === 0) return;
    const sender = this.getSender();
    if (!sender) {
      await this.sendViaCloud(tokens, message);
      return;
    }

    // sendEachForMulticast aceita até 500 tokens por chamada.
    for (let i = 0; i < tokens.length; i += 500) {
      const batch = tokens.slice(i, i + 500);
      const result = await this.sendBatchWithRetry(sender, batch, message);
      const invalid = result ? collectInvalidTokens(batch, result.responses) : [];
      if (invalid.length > 0) {
        await this.prisma.deviceToken.deleteMany({ where: { fcmToken: { in: invalid } } });
      }
      // Credencial local que não entrega nada (outro projeto do Firebase, sem
      // rede pro Google): manda o que sobrou pelo Velix Cloud, que tem a
      // credencial do app oficial. Sem isto só o botão de teste caía pro
      // Velix Cloud — os alertas de verdade continuavam sem chegar.
      if (!result || result.successCount === 0) {
        const remaining = batch.filter((t) => !invalid.includes(t));
        if (remaining.length) await this.sendViaCloud(remaining, message);
      }
    }
  }

  /**
   * Instalação sem Firebase próprio (todas, na prática): manda os tokens dos
   * aparelhos pareados com ESTE painel pro Velix Cloud, que tem a conta de
   * serviço do app e entrega pelo FCM. Autenticado pela licença — a mesma
   * do check-in. Tokens que o FCM diz não existirem mais voltam na resposta
   * e são apagados aqui.
   */
  private async sendViaCloud(tokens: string[], message: PushMessage): Promise<{ sent: number; error: string | null }> {
    const creds = await this.license?.resolve().catch(() => null);
    if (!creds?.adminUrl || !creds.licenseKey) {
      const error = 'Esta instalação ainda não está conectada ao Velix Cloud (Configurações → Licença).';
      this.logger.warn(`Push do app sem destino: ${error}`);
      return { sent: 0, error };
    }
    let sent = 0;
    let lastError: string | null = null;
    for (let i = 0; i < tokens.length; i += 500) {
      const batch = tokens.slice(i, i + 500);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30_000);
        const res = await fetch(`${creds.adminUrl}/api/v1/push/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.licenseKey}` },
          body: JSON.stringify({ tokens: batch, title: message.title.slice(0, 200), body: message.body.slice(0, 1000), data: message.data ?? {} }),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));
        const body = (await res.json().catch(() => ({}))) as { invalid?: string[]; sent?: number; message?: string };
        if (!res.ok) {
          lastError =
            res.status === 404
              ? 'O Velix Cloud ainda não tem o envio de notificações do app — atualize o velix-admin.'
              : `Velix Cloud recusou (HTTP ${res.status})${body.message ? `: ${body.message}` : ''}`;
          this.logger.warn(lastError);
          continue;
        }
        sent += body.sent ?? batch.length - (body.invalid?.length ?? 0);
        if (body.invalid?.length) {
          await this.prisma.deviceToken.deleteMany({ where: { fcmToken: { in: body.invalid } } });
        }
      } catch (err) {
        lastError = `Sem resposta do Velix Cloud: ${err instanceof Error ? err.message : err}`;
        this.logger.warn(lastError);
      }
    }
    return { sent, error: sent > 0 ? null : lastError };
  }

  /**
   * Notificação de teste pra TODOS os aparelhos de um usuário, com o
   * diagnóstico do que aconteceu — pra quem testa não ficar adivinhando se
   * o problema é o aparelho, a licença ou o Velix Cloud.
   */
  async testForUser(userId: string) {
    const message: PushMessage = {
      title: 'Teste do Velix',
      body: 'Se você está vendo isto, as notificações deste aparelho funcionam.',
      data: { type: 'test', url: '/settings?tab=alerts' },
    };
    const devices = await this.prisma.deviceToken.findMany({
      where: { userId },
      orderBy: { lastSeenAt: 'desc' },
      select: { fcmToken: true, platform: true },
    });
    const browsers = await this.prisma.webPushSubscription.count({ where: { userId } });
    const tokens = devices.map((d) => d.fcmToken);
    let app: { sent: number; error: string | null; via: 'local' | 'cloud' | null; removed: number } = { sent: 0, error: null, via: null, removed: 0 };

    if (tokens.length > 0) {
      const sender = this.getSender();
      if (sender) {
        // Confere a resposta de CADA token — antes o teste dizia "enviado"
        // só porque o pedido saiu, mesmo com o Firebase recusando tudo.
        const result = await this.sendBatchWithRetry(sender, tokens, message);
        if (!result) {
          app = { sent: 0, error: 'O Firebase não respondeu (credencial local inválida ou sem rede).', via: 'local', removed: 0 };
        } else {
          const invalid = collectInvalidTokens(tokens, result.responses);
          if (invalid.length) await this.prisma.deviceToken.deleteMany({ where: { fcmToken: { in: invalid } } });
          const codes = [...new Set(result.responses.filter((r) => !r.success).map((r) => r.error?.code ?? 'desconhecido'))];
          app = {
            sent: result.successCount,
            error: result.successCount > 0 ? null : explainFcmError(codes),
            via: 'local',
            removed: invalid.length,
          };
        }
        // Credencial local de outro projeto / sem chave da Apple: tenta pelo
        // Velix Cloud, que tem a credencial do app oficial.
        if (app.sent === 0) {
          const remaining = (await this.prisma.deviceToken.findMany({ where: { userId }, select: { fcmToken: true } })).map((d) => d.fcmToken);
          if (remaining.length) {
            const cloud = await this.sendViaCloud(remaining, message);
            if (cloud.sent > 0) app = { ...app, sent: cloud.sent, via: 'cloud', error: null };
            else if (cloud.error) app = { ...app, error: `${app.error ?? ''} Pelo Velix Cloud também falhou: ${cloud.error}`.trim() };
          }
        }
      } else {
        const r = await this.sendViaCloud(tokens, message);
        app = { ...r, via: 'cloud', removed: 0 };
      }
    }
    if (browsers > 0) await this.web?.sendToUser(userId, message).catch(() => undefined);
    return {
      appDevices: devices.map((d) => d.platform),
      appSent: app.sent,
      appVia: app.via,
      appError: app.error,
      appRemoved: app.removed,
      browsers,
    };
  }


  /** Uma falha de `sendEachForMulticast` costuma ser transitória (rede,
   * 5xx do FCM) — sem retry, um blip momentâneo perdia o lote inteiro (até
   * 500 tokens) sem chance nenhuma de recuperação. Uma retentativa é
   * suficiente pro caso comum; se falhar de novo, o lote é perdido mesmo,
   * mas isso já é bem mais raro. */
  private async sendBatchWithRetry(
    sender: admin.messaging.Messaging,
    batch: string[],
    message: PushMessage,
  ): Promise<admin.messaging.BatchResponse | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await sender.sendEachForMulticast({
          tokens: batch,
          notification: { title: message.title, body: message.body },
          data: message.data,
        });
      } catch (err) {
        this.logger.warn(
          `Falha ao enviar push (tentativa ${attempt + 1}/2, lote de ${batch.length}): ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return null;
  }
}

/** Traduz os códigos de erro do FCM para o que a pessoa precisa fazer. */
function explainFcmError(codes: string[]): string {
  if (codes.some((c) => c.includes('third-party-auth-error'))) {
    return 'O Firebase recusou: falta a chave da Apple (APNs) no projeto do Firebase — Firebase Console → Configurações do projeto → Cloud Messaging → app iOS → enviar a chave de autenticação APNs (.p8).';
  }
  if (codes.some((c) => c.includes('mismatched-credential') || c.includes('sender-id-mismatch'))) {
    return 'A credencial do Firebase deste painel (FIREBASE_SERVICE_ACCOUNT_JSON) é de outro projeto, diferente do app. Remova essa variável para usar o Velix Cloud, ou use a credencial do mesmo projeto do app.';
  }
  if (codes.every((c) => c.includes('registration-token-not-registered') || c.includes('invalid-registration-token'))) {
    return 'Os aparelhos registrados estavam desatualizados e foram removidos. Abra o app de novo (ele se registra sozinho) e repita o teste.';
  }
  return `O Firebase recusou o envio (${codes.join(', ')}).`;
}

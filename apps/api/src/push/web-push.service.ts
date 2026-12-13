import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as webpush from 'web-push';
import { PrismaService } from '../prisma/prisma.service';
import { encryptCredential, decryptCredential } from '../ssh/crypto.util';
import type { PushMessage } from './push.service';

const PUBLIC_KEY = 'push.vapidPublicKey';
const PRIVATE_KEY = 'push.vapidPrivateKeyEnc';

/**
 * Web Push (padrão VAPID) pro painel instalado como app (PWA) — Android,
 * iPhone (iOS 16.4+, depois de "Adicionar à Tela de Início") e desktop.
 * Não depende de Firebase: o par de chaves é gerado uma vez e guardado
 * no banco (privada cifrada com a mesma chave das credenciais SSH).
 */
@Injectable()
export class WebPushService {
  private readonly logger = new Logger(WebPushService.name);
  private keys: { publicKey: string; privateKey: string } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private async getKeys() {
    if (this.keys) return this.keys;
    const [pub, priv] = await Promise.all([
      this.prisma.setting.findUnique({ where: { key: PUBLIC_KEY } }),
      this.prisma.setting.findUnique({ where: { key: PRIVATE_KEY } }),
    ]);
    if (pub && priv) {
      this.keys = { publicKey: pub.value, privateKey: decryptCredential(priv.value) };
    } else {
      const generated = webpush.generateVAPIDKeys();
      await this.prisma.$transaction([
        this.prisma.setting.upsert({ where: { key: PUBLIC_KEY }, create: { key: PUBLIC_KEY, value: generated.publicKey }, update: { value: generated.publicKey } }),
        this.prisma.setting.upsert({
          where: { key: PRIVATE_KEY },
          create: { key: PRIVATE_KEY, value: encryptCredential(generated.privateKey) },
          update: { value: encryptCredential(generated.privateKey) },
        }),
      ]);
      this.keys = generated;
    }
    const subject = `mailto:${process.env.VELIX_ADMIN_EMAIL || 'admin@velix.local'}`;
    webpush.setVapidDetails(subject, this.keys.publicKey, this.keys.privateKey);
    return this.keys;
  }

  async publicKey(): Promise<string> {
    return (await this.getKeys()).publicKey;
  }

  async subscribe(userId: string, sub: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }, userAgent?: string) {
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
      throw new BadRequestException('Inscrição de notificação inválida.');
    }
    await this.prisma.webPushSubscription.upsert({
      where: { endpoint: sub.endpoint },
      create: { userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: userAgent?.slice(0, 300) },
      update: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: userAgent?.slice(0, 300) },
    });
    return { ok: true };
  }

  async unsubscribe(userId: string, endpoint: string) {
    await this.prisma.webPushSubscription.deleteMany({ where: { userId, endpoint } });
    return { ok: true };
  }

  async count(userId: string) {
    return this.prisma.webPushSubscription.count({ where: { userId } });
  }

  async sendToUser(userId: string, message: PushMessage) {
    const subs = await this.prisma.webPushSubscription.findMany({ where: { userId } });
    await this.deliver(subs, message);
  }

  async sendToAll(message: PushMessage, excludeUserIds: string[] = []) {
    const subs = await this.prisma.webPushSubscription.findMany(excludeUserIds.length ? { where: { userId: { notIn: excludeUserIds } } } : undefined);
    await this.deliver(subs, message);
  }

  private deliver(subs: { id: string; endpoint: string; p256dh: string; auth: string }[], message: PushMessage) {
    return this.deliverTo(subs, message, (id) => this.prisma.webPushSubscription.delete({ where: { id } }).then(() => undefined));
  }

  /** Envia pra qualquer lista de inscrições; `onGone` remove a que o
   * navegador cancelou (usado também pelos inscritos da página de status). */
  async deliverTo(
    subs: { id: string; endpoint: string; p256dh: string; auth: string }[],
    message: PushMessage,
    onGone: (id: string) => Promise<void>,
  ) {
    if (subs.length === 0) return;
    await this.getKeys();
    const payload = JSON.stringify({ title: message.title, body: message.body, data: message.data ?? {} });
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 });
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // 404/410: o navegador cancelou a inscrição (app removido, permissão retirada)
          if (status === 404 || status === 410) {
            await onGone(s.id).catch(() => undefined);
          } else {
            this.logger.warn(`web push falhou (${status ?? '?'}): ${err instanceof Error ? err.message : err}`);
          }
        }
      }),
    );
  }
}

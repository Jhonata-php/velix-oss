import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { JwtAuthGuard, AuthenticatedUser } from '../auth/jwt-auth.guard';
import { PushService } from './push.service';
import { NOTIFICATION_CATEGORIES, isNotificationCategory } from './notification-categories';

type AuthedRequest = Request & { user: AuthenticatedUser };

/** Quais notificações push CADA usuário recebe (app, painel instalado,
 * navegador). Usado pela tela de Alertas e pelo app de celular. */
@Controller('push/preferences')
@UseGuards(JwtAuthGuard)
export class NotificationPrefsController {
  constructor(private readonly push: PushService) {}

  @Get()
  async get(@Req() req: AuthedRequest) {
    const muted = new Set(await this.push.getMuted(req.user.sub));
    return { categories: NOTIFICATION_CATEGORIES.map((c) => ({ ...c, enabled: !muted.has(c.key) })) };
  }

  /** Corpo: `{ enabled: { [categoria]: boolean } }` — só as que mudaram. */
  @Put()
  async set(@Body() body: { enabled?: Record<string, unknown> }, @Req() req: AuthedRequest) {
    if (!body?.enabled || typeof body.enabled !== 'object') throw new BadRequestException('Informe as categorias.');
    const muted = new Set(await this.push.getMuted(req.user.sub));
    for (const [key, on] of Object.entries(body.enabled)) {
      if (!isNotificationCategory(key) || typeof on !== 'boolean') continue;
      if (on) muted.delete(key);
      else muted.add(key);
    }
    await this.push.setMuted(req.user.sub, [...muted].filter(isNotificationCategory));
    return this.get(req);
  }

  /** Manda uma notificação de teste pra todos os aparelhos desta conta e
   * devolve o diagnóstico (quantos, por onde, e o erro, se houver). */
  @Post('test')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  test(@Req() req: AuthedRequest) {
    return this.push.testForUser(req.user.sub);
  }
}

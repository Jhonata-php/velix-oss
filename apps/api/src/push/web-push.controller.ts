import { Body, Controller, Delete, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard, AuthenticatedUser } from '../auth/jwt-auth.guard';
import { WebPushService } from './web-push.service';

type AuthedRequest = Request & { user: AuthenticatedUser };

@Controller('push/web')
@UseGuards(JwtAuthGuard)
export class WebPushController {
  constructor(private readonly web: WebPushService) {}

  @Get('public-key')
  async publicKey() {
    return { publicKey: await this.web.publicKey() };
  }

  @Post('subscriptions')
  subscribe(@Body() body: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }, @Req() req: AuthedRequest) {
    return this.web.subscribe(req.user.sub, body, req.headers['user-agent']);
  }

  @Delete('subscriptions')
  unsubscribe(@Body() body: { endpoint?: string }, @Req() req: AuthedRequest) {
    return this.web.unsubscribe(req.user.sub, String(body?.endpoint ?? ''));
  }

  @Post('test')
  async test(@Req() req: AuthedRequest) {
    await this.web.sendToUser(req.user.sub, {
      title: 'Notificações do Velix ativadas',
      body: 'Você vai receber aqui os alertas de servidor, site, replicação e backup.',
      data: { url: '/dashboard' },
    });
    return { ok: true };
  }
}

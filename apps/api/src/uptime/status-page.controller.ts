import { Body, Controller, Delete, Get, Header, HttpCode, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { StatusPageService } from './status-page.service';
import { UpdateStatusPageDto } from './dto/update-status-page.dto';

/** Pública de propósito (sem login): é a página que os clientes abrem. */
@Controller('status-page')
export class StatusPagePublicController {
  constructor(private readonly statusPage: StatusPageService) {}

  @Get()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'public, max-age=30')
  view() {
    return this.statusPage.publicView();
  }

  @Get('manifest.webmanifest')
  @Header('Content-Type', 'application/manifest+json; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  manifest() {
    return this.statusPage.manifest();
  }

  @Get('push/public-key')
  publicKey() {
    return this.statusPage.pushPublicKey();
  }

  /** Corpo = PushSubscription.toJSON() do navegador. */
  @Post('push/subscribe')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  subscribe(@Body() body: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }) {
    return this.statusPage.subscribe(body);
  }

  @Delete('push/subscribe')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  unsubscribe(@Body() body: { endpoint?: unknown }) {
    return this.statusPage.unsubscribe(body?.endpoint);
  }
}

@Controller('status-page/settings')
@UseGuards(JwtAuthGuard, RolesGuard)
export class StatusPageAdminController {
  constructor(private readonly statusPage: StatusPageService) {}

  @Get()
  get() {
    return this.statusPage.adminView();
  }

  @Patch()
  @MinRole('admin')
  update(@Body() dto: UpdateStatusPageDto) {
    return this.statusPage.update(dto);
  }
}

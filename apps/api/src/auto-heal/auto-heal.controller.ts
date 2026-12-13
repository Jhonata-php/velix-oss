import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard, AuthenticatedUser } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { AutoHealService } from './auto-heal.service';

type AuthedRequest = Request & { user: AuthenticatedUser };

/** Configurações → Auto-correção: regras, janela de manutenção e a linha do tempo. */
@Controller('auto-heal')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AutoHealController {
  constructor(private readonly heal: AutoHealService) {}

  @Get()
  overview(@Query('limit') limit?: string) {
    const n = Number(limit);
    return this.heal.overview(Number.isFinite(n) && n > 0 ? n : 50);
  }

  @Put('settings')
  @MinRole('admin')
  settings(@Body() body: Record<string, unknown>) {
    return this.heal.setSettings(body ?? {});
  }

  /** Confirmação de quem pediu: conserta agora, mesmo fora da janela. */
  @Post('problems/:key/fix')
  @MinRole('operator')
  fixNow(@Req() req: AuthedRequest, @Param('key') key: string) {
    return this.heal.fixNow(key, req.user?.sub);
  }
}

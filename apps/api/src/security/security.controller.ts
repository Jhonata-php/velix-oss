import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { clientIp } from '../auth/client-ip.util';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { SecurityService } from './security.service';

@Controller('security')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SecurityController {
  constructor(private readonly security: SecurityService) {}

  @Get('servers/:id/firewall')
  firewall(@Param('id') id: string) {
    return this.security.firewall(id);
  }

  @Post('servers/:id/firewall/ban')
  @MinRole('operator')
  ban(@Param('id') id: string, @Body() body: { ip: string; reason?: string }, @Req() req: Request) {
    return this.security.ban(id, body?.ip, body?.reason ?? '', clientIp(req));
  }

  @Post('servers/:id/firewall/unban')
  @MinRole('operator')
  unban(@Param('id') id: string, @Body() body: { ip: string }) {
    return this.security.unban(id, body?.ip);
  }

  @Get('servers/:id/access')
  access(@Param('id') id: string, @Query('minutes') minutes?: string) {
    return this.security.access(id, Number(minutes) || 60);
  }
}

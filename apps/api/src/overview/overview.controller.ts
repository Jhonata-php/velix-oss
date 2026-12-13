import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { OverviewService } from './overview.service';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get('overview')
  get() {
    return this.overview.overview();
  }

  @Get('activity')
  activity(@Query('limit') limit?: string, @Query('kind') kind?: string) {
    const n = Number(limit);
    const k = ['operation', 'auth', 'deploy', 'backup', 'autoheal'].includes(kind ?? '') ? kind : undefined;
    return this.overview.activity(Number.isFinite(n) && n > 0 ? n : 80, k);
  }
}

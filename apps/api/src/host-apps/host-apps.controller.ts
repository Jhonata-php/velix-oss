import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'fs';
import { unlink } from 'fs/promises';
import { pipeline } from 'stream/promises';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { HostAppsService } from './host-apps.service';
import { HostApiKeyDto, HostBackupDto, HostControlDto, HostDomainDto } from './host-apps.dto';
import type { HostPlatform } from './host-apps.util';

/** Apps instalados no servidor (UniFi OS Server). Instalar, trocar versão,
 * desinstalar, preparar standby e backup manual vão pelo /ops (log ao vivo);
 * aqui ficam as leituras e as ações rápidas. */
@Controller('host-apps')
@UseGuards(JwtAuthGuard, RolesGuard)
export class HostAppsController {
  constructor(private readonly hostApps: HostAppsService) {}

  @Get('catalog/:slug/versions')
  versions(@Param('slug') slug: string, @Query('platform') platform?: string) {
    return this.hostApps.versions(slug, platform === 'linux-arm64' ? 'linux-arm64' : ('linux-x64' as HostPlatform));
  }

  @Get('catalog/:slug/precheck/:serverId')
  @MinRole('operator')
  precheck(@Param('slug') slug: string, @Param('serverId') serverId: string) {
    return this.hostApps.precheck(serverId, slug);
  }

  @Get(':appId')
  detail(@Param('appId') appId: string) {
    return this.hostApps.detail(appId);
  }

  @Get(':appId/stats')
  @MinRole('operator')
  stats(@Param('appId') appId: string) {
    return this.hostApps.stats(appId);
  }

  @Get(':appId/logs')
  @MinRole('operator')
  logs(@Param('appId') appId: string, @Query('source') source?: string, @Query('lines') lines?: string) {
    const src = source === 'container' || source === 'network' ? source : 'service';
    return this.hostApps.logs(appId, src, Number(lines) || 200);
  }

  @Post(':appId/refresh')
  async refresh(@Param('appId') appId: string) {
    await this.hostApps.refresh(appId);
    return this.hostApps.detail(appId);
  }

  @Post(':appId/control')
  @MinRole('operator')
  control(@Param('appId') appId: string, @Body() dto: HostControlDto) {
    return this.hostApps.control(appId, dto.action);
  }

  @Post(':appId/firewall')
  @MinRole('operator')
  firewall(@Param('appId') appId: string) {
    return this.hostApps.reapplyFirewall(appId);
  }

  @Put(':appId/ui-domain')
  @MinRole('operator')
  uiDomain(@Param('appId') appId: string, @Body() dto: HostDomainDto) {
    return this.hostApps.setUiDomain(appId, dto.hostname);
  }

  @Put(':appId/inform-domain')
  @MinRole('operator')
  informDomain(@Param('appId') appId: string, @Body() dto: HostDomainDto) {
    return this.hostApps.setInformDomain(appId, dto.hostname);
  }

  @Put(':appId/api-key')
  @MinRole('operator')
  apiKey(@Param('appId') appId: string, @Body() dto: HostApiKeyDto) {
    return this.hostApps.setApiKey(appId, dto.apiKey);
  }

  @Delete(':appId/api-key')
  @MinRole('operator')
  removeApiKey(@Param('appId') appId: string) {
    return this.hostApps.removeApiKey(appId);
  }

  @Put(':appId/backup')
  @MinRole('operator')
  backup(@Param('appId') appId: string, @Body() dto: HostBackupDto) {
    return this.hostApps.setBackup(appId, dto.enabled, dto.destinationIds);
  }

  @Post(':appId/restore-done')
  @MinRole('operator')
  restoreDone(@Param('appId') appId: string) {
    return this.hostApps.clearRestorePending(appId);
  }

  @Get(':appId/backup/latest')
  @MinRole('operator')
  async latestBackup(@Param('appId') appId: string, @Res() res: Response) {
    const { local, name } = await this.hostApps.downloadLatestBackup(appId);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    try {
      await pipeline(createReadStream(local), res);
    } finally {
      await unlink(local).catch(() => undefined);
    }
  }
}

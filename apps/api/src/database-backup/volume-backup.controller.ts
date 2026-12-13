import { Body, Controller, Get, Param, Patch, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { pipeline } from 'stream/promises';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { VolumeBackupService } from './volume-backup.service';
import { SetVolumeBackupConfigDto } from './dto/set-volume-backup-config.dto';

/** Disparo de backup manual é via canal /ops (op "volume-backup-run"), mesmo
 * motivo de `database-backup.controller.ts`: tarear um volume grande pode
 * demorar, não cabe numa chamada REST síncrona. */
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class VolumeBackupController {
  constructor(private readonly volumeBackup: VolumeBackupService) {}

  @Get('applications/:appId/services/:name/volumes')
  listVolumes(@Param('appId') appId: string, @Param('name') name: string) {
    return this.volumeBackup.listVolumes(appId, name);
  }

  @Patch('project-services/:id/volumes/:volumeName/backup-config')
  @MinRole('operator')
  setConfig(@Param('id') id: string, @Param('volumeName') volumeName: string, @Body() dto: SetVolumeBackupConfigDto) {
    return this.volumeBackup.setConfig(id, volumeName, dto);
  }

  @Get('volume-backup-configs/:configId/runs')
  listRuns(@Param('configId') configId: string) {
    return this.volumeBackup.listRuns(configId);
  }

  @Get('volume-backup-configs/:configId/runs/:runId/download')
  async downloadBackupRun(@Param('runId') runId: string, @Res() res: Response) {
    const { stream, fileName, cleanup } = await this.volumeBackup.downloadLocalBackup(runId);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    try {
      await pipeline(stream, res);
    } finally {
      cleanup();
    }
  }
}

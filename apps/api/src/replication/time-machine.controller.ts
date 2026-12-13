import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { TimeMachineService } from './time-machine.service';

/**
 * Máquina do tempo, cópia conferida e saúde da replicação (tela Cluster).
 * A restauração em si é demorada e tem log ao vivo: vai pelo canal `/ops`
 * (op `replication-restore`).
 */
@Controller('cluster')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TimeMachineController {
  constructor(private readonly tm: TimeMachineService) {}

  @Get('replication/health')
  health() {
    return this.tm.health();
  }

  @Patch('replication/:serverId/settings')
  @MinRole('admin')
  settings(@Param('serverId') serverId: string, @Body() body: Record<string, unknown>) {
    return this.tm.updateSettings(serverId, body ?? {});
  }

  /** Confere agora a cópia de todos os bancos deste servidor (um por vez). */
  @Post('replication/:serverId/verify')
  @MinRole('operator')
  verifyServer(@Param('serverId') serverId: string) {
    return this.tm.verifyServer(serverId);
  }

  @Post('time-machine/:appId/verify/:service')
  @MinRole('operator')
  verifyOne(@Param('appId') appId: string, @Param('service') service: string) {
    return this.tm.verifyOne(appId, service);
  }

  @Get('time-machine/:appId')
  timeline(@Param('appId') appId: string) {
    return this.tm.timeline(appId);
  }

  @Post('time-machine/:appId/sandboxes')
  @MinRole('operator')
  openSandbox(@Param('appId') appId: string, @Body() body: { point?: unknown; service?: unknown; ttlMin?: unknown }) {
    return this.tm.openSandbox(appId, body ?? {});
  }

  @Delete('time-machine/:appId/sandboxes/:id')
  @MinRole('operator')
  closeSandbox(@Param('appId') appId: string, @Param('id') id: string) {
    return this.tm.closeSandbox(appId, id);
  }

  @Post('time-machine/:appId/sandboxes/:id/query')
  @MinRole('operator')
  query(@Param('appId') appId: string, @Param('id') id: string, @Body() body: { sql?: unknown; database?: unknown }) {
    return this.tm.query(appId, id, body ?? {});
  }
}

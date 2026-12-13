import { Body, Controller, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { SetReplicationDto } from './dto/set-replication.dto';

/**
 * Liga/desliga a replicação de UM serviço. O trabalho de verdade
 * (`ReplicationService.setServiceReplication`) é demorado e tem log ao vivo,
 * então roda pelo canal WebSocket `/ops` (op `service-replication-migrate`) —
 * mesmo modelo de `service-deploy`. Este endpoint só devolve o que o cliente
 * precisa pra abrir esse WebSocket: o `serverId` do projeto e os `params`.
 */
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class ReplicationController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('applications/:appId/services/:name/replication')
  @MinRole('operator')
  async setReplication(
    @Param('appId') appId: string,
    @Param('name') name: string,
    @Body() dto: SetReplicationDto,
  ) {
    const svc = await this.prisma.projectService.findFirst({
      where: { applicationId: appId, name },
      select: { id: true, application: { select: { serverId: true } } },
    });
    if (!svc) throw new NotFoundException('Serviço não encontrado');
    return {
      op: 'service-replication-migrate' as const,
      serverId: svc.application.serverId,
      params: { projectServiceId: svc.id, enabled: dto.enabled },
    };
  }
}

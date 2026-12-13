import { CatalogModule } from '../catalog/catalog.module';
import { Module, forwardRef } from '@nestjs/common';
import { ServersModule } from '../servers/servers.module';
import { AuthModule } from '../auth/auth.module';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { ReplicationService } from './replication.service';
import { ReplicationController } from './replication.controller';
import { ClusterController } from './cluster.controller';
import { ClusterService } from './cluster.service';
import { NodeAgentService } from './node-agent.service';
import { LicenseModule } from '../license/license.module';
import { PushModule } from '../push/push.module';
import { VersionModule } from '../version/version.module';
import { PanelStandbyService } from './panel-standby.service';
import { ReadinessService } from './readiness.service';
import { TimeMachineService } from './time-machine.service';
import { TimeMachineController } from './time-machine.controller';

@Module({
  // Não existe SshModule separado — SshService é provido e exportado pelo
  // ServersModule (mesmo padrão de database-backup/applications). PrismaModule
  // é @Global, não precisa importar.
  // Ciclo (Task 9): ServersService delega getMirror/setMirror/clearMirror pra
  // ReplicationService, então ServersModule importa este módulo de volta —
  // forwardRef() dos dois lados resolve.
  imports: [AuthModule, CloudflareModule, CatalogModule, LicenseModule, PushModule, VersionModule, forwardRef(() => ServersModule)],
  controllers: [ReplicationController, ClusterController, TimeMachineController],
  providers: [ReplicationService, ClusterService, NodeAgentService, PanelStandbyService, ReadinessService, TimeMachineService],
  exports: [ReplicationService, PanelStandbyService, ClusterService, TimeMachineService, ReadinessService],
})
export class ReplicationModule {}

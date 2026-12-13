import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LicenseModule } from '../license/license.module';
import { PushModule } from '../push/push.module';
import { ServersModule } from '../servers/servers.module';
import { ReplicationModule } from '../replication/replication.module';
import { UpdateModule } from '../updates/update.module';
import { VersionModule } from '../version/version.module';
import { DiagnosticsService } from './diagnostics.service';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

/** Suporte por chamado: abre no painel, chega na equipe pelo Velix Cloud. */
@Module({
  imports: [AuthModule, LicenseModule, PushModule, ServersModule, ReplicationModule, UpdateModule, VersionModule],
  controllers: [SupportController],
  providers: [SupportService, DiagnosticsService],
  exports: [SupportService],
})
export class SupportModule {}

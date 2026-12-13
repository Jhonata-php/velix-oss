import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ServersModule } from '../servers/servers.module';
import { ReplicationModule } from '../replication/replication.module';
import { ApplicationsModule } from '../applications/applications.module';
import { AlertsModule } from '../alerts/alerts.module';
import { AutoHealController } from './auto-heal.controller';
import { AutoHealService } from './auto-heal.service';

@Module({
  imports: [AuthModule, ServersModule, ReplicationModule, ApplicationsModule, AlertsModule],
  controllers: [AutoHealController],
  providers: [AutoHealService],
  exports: [AutoHealService],
})
export class AutoHealModule {}

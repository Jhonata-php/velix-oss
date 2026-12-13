import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ServersModule } from '../servers/servers.module';
import { TraefikModule } from '../traefik/traefik.module';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { DatabaseBackupModule } from '../database-backup/database-backup.module';
import { AlertsModule } from '../alerts/alerts.module';
import { HostAppsController } from './host-apps.controller';
import { HostAppsService } from './host-apps.service';

/** Catálogo "instalação oficial no servidor" (UniFi OS Server) — ver host-apps.service.ts. */
@Module({
  imports: [AuthModule, ServersModule, TraefikModule, CloudflareModule, DatabaseBackupModule, AlertsModule],
  controllers: [HostAppsController],
  // 'HOST_APPS': o ReplicationService pega por ModuleRef com este nome (sem
  // importar a classe — host-apps → servers → replication fecharia um ciclo).
  providers: [HostAppsService, { provide: 'HOST_APPS', useExisting: HostAppsService }],
  exports: [HostAppsService, 'HOST_APPS'],
})
export class HostAppsModule {}

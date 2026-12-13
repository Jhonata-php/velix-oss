import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ServersModule } from '../servers/servers.module';
import { ApplicationsModule } from '../applications/applications.module';
import { BackupModule } from '../backup/backup.module';
import { DatabaseBackupModule } from '../database-backup/database-backup.module';
import { ReplicationModule } from '../replication/replication.module';
import { UpdateModule } from '../updates/update.module';
import { VersionModule } from '../version/version.module';
import { HostAppsModule } from '../host-apps/host-apps.module';
import { ApiTokenService } from './api-token.service';
import { ApiTokenGuard } from './api-token.guard';
import { ApiTokensController } from './api-tokens.controller';
import { McpController } from './mcp.controller';
import { OAuthController } from './oauth.controller';
import { OAuthService } from './oauth.service';

/** MCP pra assistentes de IA + os tokens de API que dão acesso a ele (manuais ou pelo login OAuth). */
@Module({
  imports: [AuthModule, ServersModule, ApplicationsModule, BackupModule, DatabaseBackupModule, ReplicationModule, UpdateModule, VersionModule, HostAppsModule],
  controllers: [ApiTokensController, McpController, OAuthController],
  providers: [ApiTokenService, ApiTokenGuard, OAuthService],
})
export class McpModule {}

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseBackupModule } from '../database-backup/database-backup.module';
import { ServersModule } from '../servers/servers.module';
import { BackupController } from './backup.controller';
import { BackupService } from './backup.service';

@Module({
  imports: [AuthModule, DatabaseBackupModule, ServersModule],
  controllers: [BackupController],
  providers: [BackupService],
  exports: [BackupService],
})
export class BackupModule {}

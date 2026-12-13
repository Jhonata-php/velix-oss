import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { VersionModule } from '../version/version.module';
import { PushModule } from '../push/push.module';
import { LicenseModule } from '../license/license.module';
import { CloudReleaseService } from './cloud-release.service';
import { UpdateService } from './update.service';
import { SelfUpdateService } from './self-update.service';
import { UpdateController } from './update.controller';

@Module({
  imports: [AuthModule, VersionModule, PushModule, LicenseModule],
  providers: [CloudReleaseService, UpdateService, SelfUpdateService],
  controllers: [UpdateController],
  exports: [UpdateService, SelfUpdateService],
})
export class UpdateModule {}

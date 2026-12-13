import { Module } from '@nestjs/common';
import { VersionModule } from '../version/version.module';
import { AuthModule } from '../auth/auth.module';
import { LicenseCheckinService } from './license-checkin.service';
import { LicenseSettingsService } from './license-settings.service';
import { LicenseController } from './license.controller';
import { LicenseCallbackController } from './license-callback.controller';

@Module({
  imports: [VersionModule, AuthModule],
  controllers: [LicenseController, LicenseCallbackController],
  providers: [LicenseCheckinService, LicenseSettingsService],
  exports: [LicenseSettingsService],
})
export class LicenseModule {}

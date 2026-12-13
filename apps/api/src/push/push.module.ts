import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LicenseModule } from '../license/license.module';
import { PushController } from './push.controller';
import { PushService } from './push.service';
import { WebPushService } from './web-push.service';
import { WebPushController } from './web-push.controller';
import { NotificationPrefsController } from './notification-prefs.controller';
import { ActivityNotifierService } from './activity-notifier.service';

@Module({
  imports: [AuthModule, LicenseModule],
  controllers: [PushController, WebPushController, NotificationPrefsController],
  providers: [PushService, WebPushService, ActivityNotifierService],
  exports: [PushService, WebPushService],
})
export class PushModule {}

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PushModule } from '../push/push.module';
import { UptimeService } from './uptime.service';
import { StatusPageService } from './status-page.service';
import { StatusPageAdminController, StatusPagePublicController } from './status-page.controller';

@Module({
  imports: [AuthModule, PushModule],
  controllers: [StatusPagePublicController, StatusPageAdminController],
  providers: [UptimeService, StatusPageService],
  exports: [UptimeService],
})
export class UptimeModule {}

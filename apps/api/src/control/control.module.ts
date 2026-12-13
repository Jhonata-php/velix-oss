import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { LicenseModule } from '../license/license.module';
import { VersionModule } from '../version/version.module';
import { ControlChannelService } from './control-channel.service';

@Module({
  imports: [PrismaModule, LicenseModule, VersionModule],
  providers: [ControlChannelService],
})
export class ControlModule {}

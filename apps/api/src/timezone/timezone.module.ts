import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TimezoneController } from './timezone.controller';
import { TimezoneService } from './timezone.service';

@Module({
  imports: [AuthModule],
  controllers: [TimezoneController],
  providers: [TimezoneService],
})
export class TimezoneModule {}

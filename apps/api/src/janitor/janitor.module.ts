import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ServersModule } from '../servers/servers.module';
import { JanitorController } from './janitor.controller';
import { JanitorService } from './janitor.service';

@Module({
  imports: [AuthModule, ServersModule],
  controllers: [JanitorController],
  providers: [JanitorService],
})
export class JanitorModule {}

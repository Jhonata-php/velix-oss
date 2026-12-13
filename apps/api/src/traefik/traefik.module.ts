import { Module } from '@nestjs/common';
import { TraefikController } from './traefik.controller';
import { TraefikService } from './traefik.service';
import { AuthModule } from '../auth/auth.module';
import { ServersModule } from '../servers/servers.module';
import { CloudflareModule } from '../cloudflare/cloudflare.module';
import { GitAccountsModule } from '../git-accounts/git-accounts.module';

@Module({
  imports: [AuthModule, ServersModule, CloudflareModule, GitAccountsModule],
  controllers: [TraefikController],
  providers: [TraefikService],
  exports: [TraefikService],
})
export class TraefikModule {}

import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { ServersModule } from './servers/servers.module';
import { CloudflareModule } from './cloudflare/cloudflare.module';
import { DatabaseModule } from './database/database.module';
import { TraefikModule } from './traefik/traefik.module';
import { CatalogModule } from './catalog/catalog.module';
import { ApplicationsModule } from './applications/applications.module';
import { DatabaseBackupModule } from './database-backup/database-backup.module';
import { DatabaseConsoleModule } from './database-console/database-console.module';
import { UpdateModule } from './updates/update.module';
import { GitAccountsModule } from './git-accounts/git-accounts.module';
import { BackupModule } from './backup/backup.module';
import { AlertsModule } from './alerts/alerts.module';
import { UsersModule } from './users/users.module';
import { ScheduleModule } from '@nestjs/schedule';
import { PushModule } from './push/push.module';
import { AlertThresholdsModule } from './alert-thresholds/alert-thresholds.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { LicenseModule } from './license/license.module';
import { LicenseStateModule } from './license/license-state.module';
import { PagesModule } from './pages/pages.module';
import { ReplicationModule } from './replication/replication.module';
import { ControlModule } from './control/control.module';
import { JanitorModule } from './janitor/janitor.module';
import { TimezoneModule } from './timezone/timezone.module';
import { OverviewModule } from './overview/overview.module';
import { UptimeModule } from './uptime/uptime.module';
import { SecurityModule } from './security/security.module';
import { ScheduledTasksModule } from './scheduled-tasks/scheduled-tasks.module';
import { McpModule } from './mcp/mcp.module';
import { SupportModule } from './support/support.module';
import { AutoHealModule } from './auto-heal/auto-heal.module';
import { HostAppsModule } from './host-apps/host-apps.module';

@Module({
  imports: [
    // Sem isto o @Cron do backup nunca dispara — e a falha é silenciosa:
    // nada quebra, o backup só não acontece.
    ScheduleModule.forRoot(),
    PrismaModule,
    HealthModule,
    AuthModule,
    ServersModule,
    SecurityModule,
    CloudflareModule,
    // DatabaseBackupModule ANTES de DatabaseModule: os controllers registram
    // rotas na ordem dos módulos aqui, e `DatabaseController` (DatabaseModule)
    // tem uma rota `GET databases/:id` (instância legada, não os bancos por
    // projeto) que — se registrada primeiro — engole `GET databases/backup-
    // routines` do DatabaseBackupController tratando "backup-routines" como
    // se fosse o :id. Foi exatamente esse o bug: a tela de Configurações →
    // Backup caía num "Instância de banco não encontrada" vindo do
    // DatabaseController errado. DatabaseConsoleModule não tem esse risco
    // (todas as rotas dela têm um segmento depois do :id, ex. `:id/schemas`).
    DatabaseBackupModule,
    DatabaseModule,
    TraefikModule,
    CatalogModule,
    ApplicationsModule,
    DatabaseConsoleModule,
    UpdateModule,
    GitAccountsModule,
    BackupModule,
    AlertsModule,
    PushModule,
    AlertThresholdsModule,
    MonitoringModule,
    UsersModule,
    LicenseStateModule,
    LicenseModule,
    PagesModule,
    ReplicationModule,
    ControlModule,
    JanitorModule,
    TimezoneModule,
    OverviewModule,
    UptimeModule,
    ScheduledTasksModule,
    McpModule,
    AutoHealModule,
    HostAppsModule,
    SupportModule,
  ],
})
export class AppModule {}

import 'reflect-metadata';
import helmet from 'helmet';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { flattenValidationErrors } from './common/validation-messages.util';
import { JwtService } from '@nestjs/jwt';
import { AppModule } from './app.module';
import { PrismaService } from './prisma/prisma.service';
import { SshService } from './ssh/ssh.service';
import { attachTerminalServer } from './terminal/terminal-server';
import { attachOpsServer } from './ops/ops-server';
import { ServersService } from './servers/servers.service';
import { DatabaseService } from './database/database.service';
import { TraefikService } from './traefik/traefik.service';
import { ApplicationsService } from './applications/applications.service';
import { GitDeployService } from './applications/git-deploy.service';
import { DatabaseBackupService } from './database-backup/database-backup.service';
import { VolumeBackupService } from './database-backup/volume-backup.service';
import { ReplicationService } from './replication/replication.service';
import { PanelStandbyService } from './replication/panel-standby.service';
import { TimeMachineService } from './replication/time-machine.service';
import { AuditService } from './audit/audit.service';
import { HostAppsService } from './host-apps/host-apps.service';
import { applyTimeZone } from './common/time.util';

async function bootstrap() {
  // horas do processo no fuso do painel (o container roda em UTC); a escolha
  // salva no banco é aplicada depois pelo TimezoneService
  applyTimeZone();
  // rawBody: true — GitHubAppWebhookController precisa do corpo exatamente
  // como o GitHub mandou (bytes brutos) pra verificar a assinatura HMAC;
  // reserializar o JSON já parseado quebraria a comparação.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

  // Sem isto, `req.ip` é o IP do container do frontend (::ffff:172.18.x.x) —
  // era o que aparecia em "Sessões ativas" e no que o rate limit de login
  // usava como chave. 1 salto = o server.js do web, que é quem entrega o
  // X-Forwarded-For já confiável (ver apps/web/server.js e client-ip.util.ts).
  app.set('trust proxy', 1);

  // Cabeçalhos de segurança: não havia nenhum. contentSecurityPolicy fica
  // desligado aqui porque quem serve HTML é o Next, no container do frontend —
  // uma CSP definida na API só valeria para respostas JSON, onde não faz efeito,
  // e daria falsa sensação de cobertura.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      // Mensagem única em português (os apps mobile leem `message` como texto).
      exceptionFactory: (errors) => new BadRequestException(flattenValidationErrors(errors).join(' ') || 'Dados inválidos.'),
    }),
  );
  app.setGlobalPrefix('api');
  const port = process.env.PORT ?? 3001;
  await app.listen(port);

  // Instalações via SSH (Docker, updates) podem levar minutos — o timeout
  // padrão do Node (requestTimeout/headersTimeout) derrubaria a conexão antes.
  const httpServer = app.getHttpServer();
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 0;

  attachTerminalServer(httpServer, {
    jwt: app.get(JwtService),
    prisma: app.get(PrismaService),
    ssh: app.get(SshService),
  });

  attachOpsServer(httpServer, {
    jwt: app.get(JwtService),
    servers: app.get(ServersService),
    database: app.get(DatabaseService),
    traefik: app.get(TraefikService),
    applications: app.get(ApplicationsService),
    databaseBackup: app.get(DatabaseBackupService),
    volumeBackup: app.get(VolumeBackupService),
    gitDeploy: app.get(GitDeployService),
    replication: app.get(ReplicationService),
    panelStandby: app.get(PanelStandbyService),
    timeMachine: app.get(TimeMachineService),
    audit: app.get(AuditService),
    prisma: app.get(PrismaService),
    hostApps: app.get(HostAppsService),
  });

  console.log(`Velix API rodando na porta ${port}`);
}

bootstrap();

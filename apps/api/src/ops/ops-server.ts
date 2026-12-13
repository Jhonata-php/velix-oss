import type { Server as HttpServer } from 'http';
import { parse } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { JwtService } from '@nestjs/jwt';
import { ServersService } from '../servers/servers.service';
import { DatabaseService } from '../database/database.service';
import { TraefikService } from '../traefik/traefik.service';
import { ApplicationsService } from '../applications/applications.service';
import { DeployServiceDto } from '../applications/dto/deploy-service.dto';
import { GitDeployService, DeployFromGitInput } from '../applications/git-deploy.service';
import { DatabaseBackupService } from '../database-backup/database-backup.service';
import { VolumeBackupService } from '../database-backup/volume-backup.service';
import { PanelStandbyService } from '../replication/panel-standby.service';
import { ReplicationService } from '../replication/replication.service';
import { TimeMachineService } from '../replication/time-machine.service';
import { AuditService } from '../audit/audit.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { HostAppsService } from '../host-apps/host-apps.service';

type StartMessage =
  | { type: 'start'; op: 'docker-install' }
  | { type: 'start'; op: 'docker-uninstall' }
  | { type: 'start'; op: 'easypanel-install'; params: { domain?: string; createDnsRecord?: boolean } }
  | { type: 'start'; op: 'easypanel-uninstall' }
  | { type: 'start'; op: 'traefik-install'; params?: { acmeEmail?: string } }
  | { type: 'start'; op: 'traefik-uninstall' }
  | { type: 'start'; op: 'server-prepare'; params?: { acmeEmail?: string } }
  | { type: 'start'; op: 'service-deploy'; params: { applicationId: string } & DeployServiceDto }
  | { type: 'start'; op: 'service-deploy-git'; params: { applicationId: string } & DeployFromGitInput }
  | { type: 'start'; op: 'service-redeploy-git'; params: { deploymentId: string; noCache?: boolean } }
  | { type: 'start'; op: 'service-rollback-git'; params: { runId: string } }
  | { type: 'start'; op: 'container-logs'; params: { containerId: string } }
  | { type: 'start'; op: 'service-add'; params: { deploymentId: string; serviceName: string } }
  | { type: 'start'; op: 'service-move'; params: { deploymentId: string; targetApplicationId: string } }
  | { type: 'start'; op: 'service-db-import'; params: { applicationId: string; serviceName: string; uploadId: string; database?: string } }
  | { type: 'start'; op: 'database-backup-run'; params: { projectServiceId: string } }
  | { type: 'start'; op: 'volume-backup-run'; params: { configId: string } }
  | { type: 'start'; op: 'updates-install'; params: { securityOnly?: boolean } }
  | { type: 'start'; op: 'service-replication-migrate'; params: { projectServiceId: string; enabled: boolean } }
  | { type: 'start'; op: 'server-mirror-enable'; params: { targetServerId: string; imageSizeGb?: number } }
  | { type: 'start'; op: 'server-mirror-sync' }
  | { type: 'start'; op: 'server-protect-all' }
  | { type: 'start'; op: 'server-optimize-databases' }
  | { type: 'start'; op: 'panel-standby-prepare' }
  | { type: 'start'; op: 'server-mirror-promote'; params?: { updateDns?: boolean } }
  | { type: 'start'; op: 'cluster-enable'; params: { peerServerId: string; protect?: boolean } }
  | { type: 'start'; op: 'replication-restore'; params: { applicationId: string; point: string } }
  | { type: 'start'; op: 'cluster-move-app'; params: { applicationId: string; targetServerId: string; updateDns?: boolean; allowFailover?: boolean } }
  | {
      type: 'start';
      op: 'host-install';
      params: {
        slug: string;
        applicationId?: string;
        projectName?: string;
        version?: string;
        installerUrl?: string;
        installerSha256?: string;
        uiHostname?: string;
        informHostname?: string;
      };
    }
  | { type: 'start'; op: 'host-version'; params: { applicationId: string; version: string; installerUrl?: string; installerSha256?: string } }
  | { type: 'start'; op: 'host-uninstall'; params: { applicationId: string; confirm: string } }
  | { type: 'start'; op: 'host-standby'; params: { applicationId: string } }
  | { type: 'start'; op: 'host-backup'; params: { applicationId: string } }
  | {
      type: 'start';
      op: 'mysql-install';
      params: { name: string; port?: number; databaseName: string; appUser: string; appPassword?: string; rootPassword?: string };
    };

function send(ws: WebSocket, msg: object) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

/**
 * Limite de operações simultâneas por usuário.
 *
 * O ThrottlerGuard do Nest só cobre HTTP — este canal é WebSocket e passava
 * sem nenhum limite. Cada conexão aceita dispara um build ou uma instalação no
 * servidor gerenciado; abrir cem de uma vez, com um token válido, derruba a
 * máquina por exaustão de CPU e disco sem precisar de nenhuma falha de
 * autenticação. Três é o suficiente pra qualquer uso legítimo (implantar em
 * alguns servidores ao mesmo tempo) e longe do que causa dano.
 */
const MAX_CONCURRENT_OPS = 3;
const activeOps = new Map<string, number>();

function tryAcquireSlot(userId: string): boolean {
  const current = activeOps.get(userId) ?? 0;
  if (current >= MAX_CONCURRENT_OPS) return false;
  activeOps.set(userId, current + 1);
  return true;
}

function releaseSlot(userId: string) {
  const current = activeOps.get(userId) ?? 0;
  if (current <= 1) activeOps.delete(userId);
  else activeOps.set(userId, current - 1);
}

/**
 * Canal de log ao vivo pra operações demoradas (instalar Docker/EasyPanel,
 * atualizações) — mesmo padrão do /terminal: WebSocket cru, autenticação por
 * query string, um comando roda no servidor de destino e cada linha de saída
 * é repassada em tempo real em vez de só devolver tudo no final.
 */
export function attachOpsServer(
  httpServer: HttpServer,
  deps: {
    jwt: JwtService;
    servers: ServersService;
    database: DatabaseService;
    traefik: TraefikService;
    applications: ApplicationsService;
    databaseBackup: DatabaseBackupService;
    volumeBackup: VolumeBackupService;
    gitDeploy: GitDeployService;
    replication: ReplicationService;
    timeMachine?: TimeMachineService;
    panelStandby?: PanelStandbyService;
    audit?: AuditService;
    prisma?: PrismaService;
    hostApps?: HostAppsService;
  },
) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname, query } = parse(req.url ?? '', true);
    if (pathname !== '/ops') return;

    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, query as Record<string, string>, deps).catch((err) => {
        send(ws, { type: 'done', ok: false, error: err instanceof Error ? err.message : 'Falha interna' });
        ws.close();
      });
    });
  });
}

async function handleConnection(
  ws: WebSocket,
  query: Record<string, string>,
  deps: {
    jwt: JwtService;
    servers: ServersService;
    database: DatabaseService;
    traefik: TraefikService;
    applications: ApplicationsService;
    databaseBackup: DatabaseBackupService;
    volumeBackup: VolumeBackupService;
    gitDeploy: GitDeployService;
    replication: ReplicationService;
    timeMachine?: TimeMachineService;
    panelStandby?: PanelStandbyService;
    audit?: AuditService;
    prisma?: PrismaService;
    hostApps?: HostAppsService;
  },
) {
  const { token, serverId } = query;
  if (!token || !serverId) {
    send(ws, { type: 'done', ok: false, error: 'Parâmetros ausentes' });
    ws.close();
    return;
  }

  let userId: string;
  let role: string;
  try {
    const payload = await deps.jwt.verifyAsync<{ sub: string; role?: string }>(token);
    userId = payload.sub;
    role = payload.role ?? 'viewer';
  } catch {
    send(ws, { type: 'done', ok: false, error: 'Token inválido ou expirado' });
    ws.close();
    return;
  }

  // O RolesGuard só cobre HTTP. Toda operação deste canal instala, implanta ou
  // remove coisa em servidor — nenhuma delas é leitura, então 'viewer' não pode
  // sequer abrir a conexão. Sem esta checagem os papéis seriam contornáveis por
  // WebSocket, que é a parte que de fato executa comando no servidor.
  if (role !== 'admin' && role !== 'operator') {
    send(ws, { type: 'done', ok: false, error: 'Seu perfil não permite executar operações em servidores.' });
    ws.close();
    return;
  }

  if (!tryAcquireSlot(userId)) {
    send(ws, {
      type: 'done',
      ok: false,
      error: `Já existem ${MAX_CONCURRENT_OPS} operações em andamento. Aguarde uma terminar antes de iniciar outra.`,
    });
    ws.close();
    return;
  }
  // Liberado no fechamento, não no fim da operação: se o cliente sumir no meio,
  // o slot precisa voltar de qualquer forma, senão o usuário fica travado.
  ws.once('close', () => releaseSlot(userId));

  ws.once('message', async (raw) => {
    let msg: StartMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(ws, { type: 'done', ok: false, error: 'Mensagem inválida' });
      ws.close();
      return;
    }

    const onLog = (line: string) => send(ws, { type: 'log', data: line });
    const startedAt = Date.now();
    // Histórico ("quem fez o quê"): toda operação deste canal muda algo num
    // servidor. `container-logs` é só leitura e fica de fora.
    const recordOp = async (ok: boolean, error?: string) => {
      if (!deps.audit || msg.op === 'container-logs') return;
      const server = await deps.prisma?.server.findUnique({ where: { id: serverId }, select: { name: true } }).catch(() => null);
      await deps.audit.record({
        event: 'OPERATION',
        userId,
        metadata: {
          op: msg.op,
          serverId,
          serverName: server?.name ?? null,
          ok,
          ...(error ? { error: error.slice(0, 500) } : {}),
          durationMs: Date.now() - startedAt,
        },
      });
    };

    try {
      let result: { ok?: boolean; status?: string; error?: string };
      if (msg.op === 'docker-install') {
        result = await deps.servers.installDocker(serverId, onLog);
      } else if (msg.op === 'docker-uninstall') {
        result = await deps.servers.uninstallDocker(serverId, onLog);
      } else if (msg.op === 'easypanel-install') {
        result = await deps.servers.installEasyPanel(serverId, msg.params, onLog);
      } else if (msg.op === 'easypanel-uninstall') {
        result = await deps.servers.uninstallEasyPanel(serverId, onLog);
      } else if (msg.op === 'traefik-install') {
        result = await deps.traefik.installTraefik(serverId, msg.params ?? {}, onLog);
      } else if (msg.op === 'traefik-uninstall') {
        result = await deps.traefik.uninstallTraefik(serverId, onLog);
      } else if (msg.op === 'server-prepare') {
        result = await deps.traefik.prepareServer(serverId, msg.params ?? {}, onLog);
      } else if (msg.op === 'service-deploy') {
        const { applicationId, ...dto } = msg.params;
        result = await deps.applications.deployManifestIntoProject(applicationId, dto, onLog);
      } else if (msg.op === 'service-deploy-git') {
        const { applicationId, ...dto } = msg.params;
        result = await deps.gitDeploy.deploy(applicationId, dto, onLog, { trigger: 'manual', triggeredByUserId: userId });
      } else if (msg.op === 'service-redeploy-git') {
        result = await deps.gitDeploy.redeploy(msg.params.deploymentId, onLog, {
          trigger: 'manual',
          triggeredByUserId: userId,
          noCache: msg.params.noCache,
        });
      } else if (msg.op === 'service-rollback-git') {
        result = await deps.gitDeploy.rollback(String(msg.params?.runId ?? ''), onLog, userId);
      } else if (msg.op === 'container-logs') {
        // Fica aberto até o usuário fechar a aba — não tem "concluído".
        result = await deps.servers.streamContainerLogs(serverId, msg.params.containerId, onLog, ws);
      } else if (msg.op === 'service-add') {
        result = await deps.applications.addService(msg.params.deploymentId, msg.params.serviceName, onLog);
      } else if (msg.op === 'service-move') {
        result = await deps.applications.moveDeployment(msg.params.deploymentId, msg.params.targetApplicationId, onLog);
      } else if (msg.op === 'service-db-import') {
        result = await deps.applications.importDatabase(
          msg.params.applicationId,
          msg.params.serviceName,
          msg.params.uploadId,
          msg.params.database,
          onLog,
        );
      } else if (msg.op === 'database-backup-run') {
        result = await deps.databaseBackup.run(msg.params.projectServiceId, 'manual', onLog);
      } else if (msg.op === 'volume-backup-run') {
        result = await deps.volumeBackup.run(msg.params.configId, 'manual', onLog);
      } else if (msg.op === 'updates-install') {
        result = await deps.servers.installUpdates(serverId, msg.params?.securityOnly ?? false, onLog);
      } else if (msg.op.startsWith('host-')) {
        if (!deps.hostApps) throw new Error('Módulo de apps no servidor indisponível');
        const p = (msg as { params: Record<string, string> }).params ?? {};
        if (msg.op === 'host-install') {
          result = await deps.hostApps.install(serverId, msg.params, onLog);
        } else if (msg.op === 'host-version') {
          result = await deps.hostApps.changeVersion(String(p.applicationId ?? ''), String(p.version ?? ''), onLog, { url: p.installerUrl, sha256: p.installerSha256 });
        } else if (msg.op === 'host-uninstall') {
          // apaga os dados do app de vez — só admin
          if (role !== 'admin') {
            send(ws, { type: 'done', ok: false, error: 'Só administradores podem desinstalar.' });
            ws.close();
            return;
          }
          result = await deps.hostApps.uninstall(String(p.applicationId ?? ''), String(p.confirm ?? ''), onLog);
        } else if (msg.op === 'host-standby') {
          result = await deps.hostApps.prepareStandby(String(p.applicationId ?? ''), onLog);
        } else if (msg.op === 'host-backup') {
          result = await deps.hostApps.runBackup(String(p.applicationId ?? ''), onLog);
        } else {
          send(ws, { type: 'done', ok: false, error: 'Operação desconhecida' });
          ws.close();
          return;
        }
      } else if (msg.op === 'mysql-install') {
        result = await deps.database.installInstance(serverId, msg.params, onLog);
      } else if (msg.op === 'service-replication-migrate') {
        result = await deps.replication.setServiceReplication(msg.params.projectServiceId, msg.params.enabled, onLog);
      } else if (msg.op === 'server-mirror-enable') {
        // Cluster: ligar a cópia de um servidor pro outro liga também a volta.
        const imageSizeGb = Number(msg.params?.imageSizeGb);
        result = await deps.replication.enableCluster(
          serverId,
          String(msg.params?.targetServerId ?? ''),
          { redoFirst: true, ...(Number.isInteger(imageSizeGb) && imageSizeGb >= 1 && imageSizeGb <= 4096 ? { imageSizeGb } : {}) },
          onLog,
        );
      } else if (msg.op === 'cluster-enable') {
        if (role !== 'admin') {
          send(ws, { type: 'done', ok: false, error: 'Só administradores podem ativar o cluster.' });
          ws.close();
          return;
        }
        result = await deps.replication.enableCluster(serverId, String(msg.params?.peerServerId ?? ''), { protect: msg.params?.protect !== false }, onLog);
      } else if (msg.op === 'server-mirror-sync') {
        result = await deps.replication.syncNow(serverId, onLog);
      } else if (msg.op === 'server-protect-all') {
        result = await deps.replication.protectAll(serverId, onLog);
      } else if (msg.op === 'panel-standby-prepare') {
        if (role !== 'admin' || !deps.panelStandby) {
          send(ws, { type: 'done', ok: false, error: 'Só administradores podem preparar o painel reserva.' });
          ws.close();
          return;
        }
        result = await deps.panelStandby.prepare({ full: true }, onLog);
      } else if (msg.op === 'server-optimize-databases') {
        // Para os bancos durante a cópia — só admin.
        if (role !== 'admin') {
          send(ws, { type: 'done', ok: false, error: 'Só administradores podem ajustar os bancos.' });
          ws.close();
          return;
        }
        result = await deps.replication.optimizeDatabases(serverId, onLog);
      } else if (msg.op === 'server-mirror-promote') {
        // Failover mexe em DNS e tira as apps de um servidor — só admin.
        if (role !== 'admin') {
          send(ws, { type: 'done', ok: false, error: 'Só administradores podem promover o standby.' });
          ws.close();
          return;
        }
        result = await deps.replication.promoteStandby(serverId, { updateDns: msg.params?.updateDns !== false }, onLog);
      } else if (msg.op === 'replication-restore') {
        // Para o projeto e troca os dados (com o estado atual guardado) — só admin.
        if (role !== 'admin' || !deps.timeMachine) {
          send(ws, { type: 'done', ok: false, error: 'Só administradores podem restaurar um projeto.' });
          ws.close();
          return;
        }
        result = await deps.timeMachine.restore(String(msg.params?.applicationId ?? ''), String(msg.params?.point ?? ''), onLog);
      } else if (msg.op === 'cluster-move-app') {
        // Mexe em DNS e tira o projeto de um servidor — só admin.
        if (role !== 'admin') {
          send(ws, { type: 'done', ok: false, error: 'Só administradores podem mudar projetos de servidor.' });
          ws.close();
          return;
        }
        result = await deps.replication.moveAppGroup(
          String(msg.params?.applicationId ?? ''),
          String(msg.params?.targetServerId ?? ''),
          { updateDns: msg.params?.updateDns !== false, allowFailover: msg.params?.allowFailover === true },
          onLog,
        );
      } else {
        send(ws, { type: 'done', ok: false, error: 'Operação desconhecida' });
        ws.close();
        return;
      }
      const deployedOk = result.ok !== false && !result.error;
      if (deployedOk && (msg.op === 'service-deploy' || msg.op === 'service-deploy-git')) {
        await deps.replication.autoProtectApp({ applicationId: msg.params.applicationId }, onLog).catch(() => undefined);
      } else if (deployedOk && msg.op === 'service-add') {
        await deps.replication.autoProtectApp({ deploymentId: msg.params.deploymentId }, onLog).catch(() => undefined);
      }
      const ok = result.status ? result.status === 'ONLINE' : (result.ok ?? true);
      // Vários métodos chamados acima (deployManifestIntoProject, gitDeploy.deploy,
      // addService, importDatabase, databaseBackup.run...) capturam a própria
      // falha internamente e devolvem {ok:false, error} em vez de lançar exceção
      // — sem isto, esse "error" ficava só dentro de `result`, nunca no campo
      // de topo que o frontend lê pra mostrar o motivo da falha no terminal.
      send(ws, { type: 'done', ok, result, ...(!ok && result.error ? { error: result.error } : {}) });
      await recordOp(ok, !ok ? result.error : undefined);
    } catch (err) {
      send(ws, { type: 'done', ok: false, error: err instanceof Error ? err.message : 'Falha na operação' });
      await recordOp(false, err instanceof Error ? err.message : 'Falha na operação');
    } finally {
      ws.close();
    }
  });
}

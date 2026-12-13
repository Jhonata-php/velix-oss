import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PrismaService } from '../prisma/prisma.service';
import type { ServersService } from '../servers/servers.service';
import type { ApplicationsService } from '../applications/applications.service';
import type { GitDeployService } from '../applications/git-deploy.service';
import type { BackupService } from '../backup/backup.service';
import type { DatabaseBackupService } from '../database-backup/database-backup.service';
import type { ClusterService } from '../replication/cluster.service';
import type { UpdateService } from '../updates/update.service';
import type { SelfUpdateService } from '../updates/self-update.service';
import type { VersionService } from '../version/version.service';
import type { HostAppsService } from '../host-apps/host-apps.service';
import type { UnifiSnapshot } from '../host-apps/host-apps.util';
import { McpToolRunner, ToolError, ToolResult } from './mcp-tool-runner';
import { autoHealData, clusterStatusData, recentAlertsData } from './mcp-data';

export interface McpDeps {
  prisma: PrismaService;
  servers: ServersService;
  applications: ApplicationsService;
  gitDeploy: GitDeployService;
  backups: BackupService;
  databaseBackup: DatabaseBackupService;
  cluster: ClusterService;
  updates: UpdateService;
  selfUpdate: SelfUpdateService;
  version: VersionService;
  /** UniFi OS Server instalado pelo Velix (opcional: testes montam sem). */
  hostApps?: HostAppsService;
}

export const MCP_INSTRUCTIONS = [
  'Este é o painel Velix: servidores Linux gerenciados, projetos (apps em Docker Compose) com serviços/containers, domínios, cluster com réplica e failover.',
  'Comece por list_servers e list_projects. Projetos e servidores podem ser referidos por id, slug ou nome.',
  'Redes UniFi (UniFi OS Server instalado pelo Velix): unifi_site_status, unifi_devices e unifi_clients — só leitura.',
  'Ferramentas de ação (restart_service, stop_project, remove_project, redeploy_project, run_backup, request_velix_update) mudam produção: confirme com a pessoa antes de chamar. remove_project apaga dados e não tem volta.',
  'Não há terminal nem SSH livre por aqui, de propósito.',
].join('\n');

const READ = { readOnlyHint: true, openWorldHint: false } as const;

/** Monta um servidor MCP novo por requisição (transporte sem sessão). */
export function buildMcpServer(deps: McpDeps, runner: McpToolRunner, version: string): McpServer {
  const server = new McpServer({ name: 'velix', version }, { instructions: MCP_INSTRUCTIONS });
  const { prisma } = deps;

  // Pela assinatura solta, de propósito: a inferência genérica do
  // registerTool (formato do zod → tipo dos argumentos) explode o tsc —
  // `nest build` estourava a memória. Cada handler declara o tipo dos próprios
  // argumentos; quem valida em runtime continua sendo o SDK, pelo inputSchema.
  const tool = <A extends Record<string, unknown>>(
    name: string,
    config: { title: string; description: string; inputSchema: Record<string, z.ZodTypeAny>; annotations: Record<string, boolean> },
    handler: (args: A) => Promise<ToolResult>,
  ) => (server.registerTool as unknown as (n: string, c: unknown, h: (args: A) => Promise<ToolResult>) => void)(name, config, handler);

  // ---------- resolução de nomes ----------

  async function findServer(ref: string) {
    const r = ref.trim();
    const all = await prisma.server.findMany({ select: { id: true, name: true } });
    const hit = all.find((s) => s.id === r) ?? all.filter((s) => s.name.toLowerCase() === r.toLowerCase());
    if (!Array.isArray(hit)) return hit;
    if (hit.length === 1) return hit[0];
    const names = all.map((s) => s.name).join(', ');
    throw new ToolError(hit.length ? `Mais de um servidor chamado "${r}" — use o id.` : `Servidor "${r}" não encontrado. Existentes: ${names || 'nenhum'}.`);
  }

  async function findProject(ref: string) {
    const r = ref.trim();
    const all = await prisma.application.findMany({ select: { id: true, name: true, slug: true, serverId: true } });
    const exact = all.find((a) => a.id === r || a.slug === r);
    if (exact) return exact;
    const byName = all.filter((a) => a.name.toLowerCase() === r.toLowerCase());
    if (byName.length === 1) return byName[0];
    throw new ToolError(
      byName.length
        ? `Mais de um projeto chamado "${r}" — use o slug ou o id.`
        : `Projeto "${r}" não encontrado. Existentes: ${all.map((a) => a.slug).join(', ') || 'nenhum'}.`,
    );
  }

  async function findService(projectId: string, ref: string) {
    const r = ref.trim().toLowerCase();
    const services = await prisma.projectService.findMany({ where: { applicationId: projectId } });
    const hit = services.find((s) => s.name.toLowerCase() === r || s.containerName.toLowerCase() === r || s.displayName?.toLowerCase() === r);
    if (!hit) throw new ToolError(`Serviço "${ref}" não existe neste projeto. Serviços: ${services.map((s) => s.name).join(', ') || 'nenhum'}.`);
    return hit;
  }

  // ---------- leitura ----------

  tool(
    'list_servers',
    {
      title: 'Listar servidores',
      description: 'Servidores cadastrados no Velix com estado (ONLINE/OFFLINE...), sistema, Docker, plataforma e as métricas da última coleta (CPU, memória, disco, carga).',
      inputSchema: {},
      annotations: READ,
    },
    () =>
      runner.run('list_servers', { kind: 'read' }, {}, async () => {
        const rows = await prisma.server.findMany({
          orderBy: { name: 'asc' },
          select: {
            id: true,
            name: true,
            isLocal: true,
            status: true,
            publicIp: true,
            hostname: true,
            environment: true,
            tags: true,
            osName: true,
            osVersion: true,
            dockerInstalled: true,
            dockerVersion: true,
            traefikInstalled: true,
            platformState: true,
            metrics: true,
            metricsCheckedAt: true,
            lastCheckedAt: true,
            _count: { select: { applications: true } },
          },
        });
        return {
          data: rows.map(({ _count, ...s }) => ({ ...s, projectCount: _count.applications, runsThisPanel: s.isLocal })),
        };
      }),
  );

  tool(
    'list_projects',
    {
      title: 'Listar projetos',
      description:
        'Projetos (apps) com status, último erro, domínios (e se o site respondeu na última checagem) e serviços/containers com status. Filtre por servidor se quiser.',
      inputSchema: { server: z.string().optional().describe('Id ou nome do servidor (opcional)') },
      annotations: READ,
    },
    (args: { server?: string }) =>
      runner.run('list_projects', { kind: 'read' }, args, async () => {
        const srv = args.server ? await findServer(args.server) : null;
        const apps = await prisma.application.findMany({
          where: srv ? { serverId: srv.id } : undefined,
          orderBy: { name: 'asc' },
          select: {
            id: true,
            name: true,
            slug: true,
            environment: true,
            status: true,
            lastError: true,
            deployedAt: true,
            server: { select: { id: true, name: true } },
            domains: { select: { hostname: true, status: true, serviceName: true, lastProbeOk: true, lastProbeStatus: true, lastProbeError: true } },
            deployments: { select: { id: true, sourceType: true, manifestSlug: true, repoUrl: true, gitRef: true, autoDeploy: true } },
            services: {
              orderBy: { name: 'asc' },
              select: { name: true, displayName: true, image: true, containerName: true, status: true, replicationEnabled: true, publishedPort: true, deploymentId: true },
            },
          },
        });
        return { data: apps };
      }),
  );

  tool(
    'list_containers',
    {
      title: 'Containers de um servidor',
      description: 'Containers Docker de um servidor, ao vivo (docker ps -a via SSH): id, imagem, status e nome. Não inclui os containers do próprio painel.',
      inputSchema: { server: z.string().describe('Id ou nome do servidor') },
      annotations: READ,
    },
    (args: { server: string }) =>
      runner.run('list_containers', { kind: 'read' }, args, async () => {
        const srv = await findServer(args.server);
        return { data: { server: srv.name, ...(await deps.servers.dockerStatus(srv.id)) }, serverId: srv.id };
      }),
  );

  tool(
    'container_logs',
    {
      title: 'Logs de um container',
      description:
        'Últimas N linhas do log de um container (docker logs --tail). Informe project + service (recomendado) ou server + container (nome/id do docker ps).',
      inputSchema: {
        project: z.string().optional().describe('Id, slug ou nome do projeto'),
        service: z.string().optional().describe('Nome do serviço dentro do projeto (ex.: app, db)'),
        server: z.string().optional().describe('Id ou nome do servidor (com container)'),
        container: z.string().optional().describe('Nome ou id do container (com server)'),
        lines: z.number().int().min(1).max(2000).optional().describe('Quantas linhas (padrão 200, máx. 2000)'),
      },
      annotations: READ,
    },
    (args: { project?: string; service?: string; server?: string; container?: string; lines?: number }) =>
      runner.run('container_logs', { kind: 'read' }, args, async () => {
        let serverId: string;
        let container: string;
        if (args.project && args.service) {
          const app = await findProject(args.project);
          const svc = await findService(app.id, args.service);
          serverId = app.serverId;
          container = svc.containerName;
        } else if (args.server && args.container) {
          serverId = (await findServer(args.server)).id;
          container = args.container.trim();
        } else {
          throw new ToolError('Informe project + service, ou server + container.');
        }
        const { logs } = await deps.servers.containerLogs(serverId, container, args.lines ?? 200);
        return { data: `container: ${container}\n\n${logs}`, serverId };
      }),
  );

  tool(
    'service_stats',
    {
      title: 'Consumo dos serviços',
      description:
        'CPU, memória e rede ao vivo (docker stats) dos serviços de um projeto — todos, ou só o informado em service. Serviço parado volta com stats nulo.',
      inputSchema: {
        project: z.string().describe('Id, slug ou nome do projeto'),
        service: z.string().optional().describe('Nome do serviço (opcional; sem ele, todos)'),
      },
      annotations: READ,
    },
    (args: { project: string; service?: string }) =>
      runner.run('service_stats', { kind: 'read' }, args, async () => {
        const app = await findProject(args.project);
        const services = args.service
          ? [await findService(app.id, args.service)]
          : await prisma.projectService.findMany({ where: { applicationId: app.id }, orderBy: { name: 'asc' } });
        const data = await Promise.all(
          services.map(async (s) => ({
            service: s.name,
            status: s.status,
            stats: await deps.applications.getServiceStats(app.id, s.name).catch(() => null),
          })),
        );
        return { data: { project: app.name, services: data }, serverId: app.serverId };
      }),
  );

  tool(
    'recent_alerts',
    {
      title: 'Alertas recentes',
      description: 'Alertas abertos agora (servidor fora, disco cheio, container caído, site fora...) e os últimos avisos enviados, já resolvidos ou não.',
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe('Quantos avisos recentes (padrão 20)') },
      annotations: READ,
    },
    (args: { limit?: number }) =>
      runner.run('recent_alerts', { kind: 'read' }, args, async () => ({ data: await recentAlertsData(prisma, args.limit ?? 20) })),
  );

  tool(
    'auto_heal_log',
    {
      title: 'Auto-correção',
      description:
        'O que o Velix consertou sozinho (Traefik/painel parado, rota, painel reserva, push sem deploy, banco no modo antigo, conferência da cópia), as tentativas que falharam e os problemas que ainda está acompanhando (aguardando janela, só avisar, desistiu).',
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe('Quantos registros (padrão 30)') },
      annotations: READ,
    },
    (args: { limit?: number }) =>
      runner.run('auto_heal_log', { kind: 'read' }, args, async () => ({ data: await autoHealData(prisma, args.limit ?? 30) })),
  );

  tool(
    'cluster_status',
    {
      title: 'Estado do cluster',
      description:
        'Cluster/replicação: nós e onde cada projeto está rodando, estado da cópia entre servidores, configuração de failover, eventos recentes (mudanças, failovers, voltas) e onde o painel está rodando.',
      inputSchema: {},
      annotations: READ,
    },
    () =>
      runner.run('cluster_status', { kind: 'read' }, {}, async () => ({ data: await clusterStatusData(prisma, deps.cluster) })),
  );

  tool(
    'deploy_history',
    {
      title: 'Histórico de deploys',
      description:
        'Últimos deploys (todos os projetos ou um só): status, commit, gatilho (manual/webhook/rollback), erro, início e fim. Passe run_id para ver o final do log de um deploy.',
      inputSchema: {
        project: z.string().optional().describe('Id, slug ou nome do projeto (opcional)'),
        run_id: z.string().optional().describe('Id de um deploy pra trazer o log (últimas 300 linhas)'),
        limit: z.number().int().min(1).max(100).optional().describe('Quantos (padrão 20)'),
      },
      annotations: READ,
    },
    (args: { project?: string; run_id?: string; limit?: number }) =>
      runner.run('deploy_history', { kind: 'read' }, args, async () => {
        if (args.run_id) {
          const run = await prisma.projectDeploymentRun.findUnique({ where: { id: args.run_id.trim() }, include: { application: { select: { name: true } } } });
          if (!run) throw new ToolError('Deploy não encontrado.');
          const { log, application, ...rest } = run;
          return { data: { ...rest, project: application.name, logTail: (log ?? '').split('\n').slice(-300).join('\n') } };
        }
        const app = args.project ? await findProject(args.project) : null;
        const runs = await prisma.projectDeploymentRun.findMany({
          where: app ? { applicationId: app.id } : undefined,
          orderBy: { startedAt: 'desc' },
          take: args.limit ?? 20,
          select: {
            id: true,
            status: true,
            trigger: true,
            commitSha: true,
            commitMessage: true,
            error: true,
            startedAt: true,
            finishedAt: true,
            deploymentId: true,
            application: { select: { name: true, slug: true } },
          },
        });
        return { data: runs.map(({ application, ...r }) => ({ project: application.name, slug: application.slug, ...r })) };
      }),
  );

  tool(
    'velix_version',
    {
      title: 'Versão do Velix',
      description: 'Versão instalada do painel, a mais nova publicada e o estado de uma atualização em andamento.',
      inputSchema: {},
      annotations: READ,
    },
    () =>
      runner.run('velix_version', { kind: 'read' }, {}, async () => {
        const latest = await deps.updates.check({ force: false }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
        return { data: { installed: deps.version.getInfo(), latest, update: deps.selfUpdate.getStatus() } };
      }),
  );

  // ---------- ações (escopo write) ----------
  // Registradas só pra tokens com escopo write (a IA nem as vê com um token de
  // leitura); o runner confere de novo escopo e papel em cada chamada.
  if (runner.identity.scope !== 'write') return server;

  tool(
    'restart_service',
    {
      title: 'Reiniciar serviço',
      description: 'Reinicia um serviço (container) de um projeto — docker compose restart. Confirme com a pessoa antes.',
      inputSchema: {
        project: z.string().describe('Id, slug ou nome do projeto'),
        service: z.string().describe('Nome do serviço (ex.: app, db)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args: { project: string; service: string }) =>
      runner.run('restart_service', { kind: 'write', minRole: 'operator', title: 'Reiniciou um serviço' }, args, async () => {
        const app = await findProject(args.project);
        const svc = await findService(app.id, args.service);
        const r = await deps.applications.serviceAction(app.id, svc.name, 'restart');
        if (!r.ok) throw new ToolError(`O restart de ${svc.name} falhou — veja container_logs.`);
        return { data: { ok: true, project: app.name, service: svc.name }, label: `Reiniciou ${svc.name} em ${app.name}`, serverId: app.serverId };
      }),
  );

  tool(
    'stop_project',
    {
      title: 'Parar projeto',
      description: 'Para todos os containers de um projeto (docker compose stop). Os dados e o projeto continuam no painel; dá pra subir de novo pelo painel. Confirme com a pessoa antes.',
      inputSchema: { project: z.string().describe('Id, slug ou nome do projeto') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args: { project: string }) =>
      runner.run('stop_project', { kind: 'write', minRole: 'operator', title: 'Parou um projeto' }, args, async () => {
        const app = await findProject(args.project);
        const r = await deps.applications.stop(app.id);
        if (!r.ok) throw new ToolError(`Não consegui parar ${app.name} — veja container_logs.`);
        return { data: { ok: true, project: app.name }, label: `Parou o projeto ${app.name}`, serverId: app.serverId };
      }),
  );

  tool(
    'remove_project',
    {
      title: 'Remover projeto',
      description:
        'APAGA o projeto: derruba os containers, apaga volumes (dados!), a pasta no servidor e os domínios. Sem volta. Só funciona com confirm igual ao slug do projeto (veja list_projects) — peça a confirmação explícita da pessoa antes.',
      inputSchema: {
        project: z.string().describe('Id, slug ou nome do projeto'),
        confirm: z.string().describe('Repita aqui o slug do projeto para confirmar a remoção'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    (args: { project: string; confirm: string }) =>
      runner.run('remove_project', { kind: 'write', minRole: 'operator', title: 'Removeu um projeto' }, args, async () => {
        const app = await findProject(args.project);
        if (args.confirm.trim() !== app.slug) throw new ToolError(`Confirmação não bate: para remover ${app.name} passe confirm="${app.slug}".`);
        await deps.applications.remove(app.id);
        return { data: { ok: true, removed: app.name }, label: `Removeu o projeto ${app.name}`, serverId: app.serverId };
      }),
  );

  tool(
    'redeploy_project',
    {
      title: 'Redeploy de projeto',
      description:
        'Reconstrói e sobe de novo um serviço que vem de repositório Git (busca o último commit da branch). Roda em segundo plano: acompanhe com deploy_history. Confirme com a pessoa antes.',
      inputSchema: {
        project: z.string().describe('Id, slug ou nome do projeto'),
        service: z.string().optional().describe('Serviço, se o projeto tiver mais de um vindo de Git'),
        no_cache: z.boolean().optional().describe('Build sem cache do Docker'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (args: { project: string; service?: string; no_cache?: boolean }) =>
      runner.run('redeploy_project', { kind: 'write', minRole: 'operator', title: 'Pediu redeploy de um projeto' }, args, async () => {
        const app = await findProject(args.project);
        const gitDeployments = await prisma.projectDeployment.findMany({
          where: { applicationId: app.id, sourceType: 'git' },
          select: { id: true, services: { select: { name: true } } },
        });
        let deploymentId: string;
        if (args.service) {
          const svc = await findService(app.id, args.service);
          if (!gitDeployments.some((d) => d.id === svc.deploymentId)) throw new ToolError(`O serviço ${svc.name} não vem de um repositório Git — não há o que reconstruir.`);
          deploymentId = svc.deploymentId;
        } else if (gitDeployments.length === 1) {
          deploymentId = gitDeployments[0].id;
        } else if (!gitDeployments.length) {
          throw new ToolError(`O projeto ${app.name} não tem serviço vindo de Git (só do catálogo) — redeploy não se aplica.`);
        } else {
          throw new ToolError(`O projeto tem mais de um serviço de Git: ${gitDeployments.flatMap((d) => d.services.map((s) => s.name)).join(', ')}. Informe service.`);
        }
        const auth = runner.identity;
        void deps.gitDeploy
          .redeploy(deploymentId, undefined, { trigger: 'manual', triggeredByUserId: auth.userId, noCache: args.no_cache === true })
          .then((r) => runner.recordLater('redeploy_project', `Redeploy de ${app.name} ${r.ok ? (r.queued ? 'entrou na fila' : 'concluído') : 'falhou'}`, r.ok, r.error, app.serverId))
          .catch((err: unknown) => runner.recordLater('redeploy_project', `Redeploy de ${app.name} falhou`, false, err instanceof Error ? err.message : String(err), app.serverId));
        return {
          data: { started: true, project: app.name, message: 'Deploy iniciado em segundo plano. Use deploy_history (com project) para acompanhar o status e o log.' },
          label: `Pediu redeploy de ${app.name}`,
          serverId: app.serverId,
        };
      }),
  );

  tool(
    'run_backup',
    {
      title: 'Rodar backup',
      description:
        'target "panel": backup do banco do próprio painel (só administradores; espera terminar). target "database": backup de um banco de projeto (project + service), em segundo plano. Confirme com a pessoa antes.',
      inputSchema: {
        target: z.enum(['panel', 'database']),
        project: z.string().optional().describe('Projeto do banco (target database)'),
        service: z.string().optional().describe('Serviço do banco (target database)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args: { target: 'panel' | 'database'; project?: string; service?: string }) => {
      if (args.target === 'panel') {
        return runner.run('run_backup', { kind: 'write', minRole: 'admin', title: 'Rodou o backup do painel' }, args, async () => {
          const run = await deps.backups.run('manual');
          return { data: run, label: 'Rodou o backup do painel' };
        });
      }
      return runner.run('run_backup', { kind: 'write', minRole: 'operator', title: 'Rodou o backup de um banco' }, args, async () => {
        if (!args.project || !args.service) throw new ToolError('Para target "database", informe project e service.');
        const app = await findProject(args.project);
        const svc = await findService(app.id, args.service);
        void deps.databaseBackup
          .run(svc.id, 'manual')
          .then((r) => runner.recordLater('run_backup', `Backup do banco ${svc.name} de ${app.name} ${r.ok ? 'concluído' : 'falhou'}`, r.ok, r.error, app.serverId))
          .catch((err: unknown) => runner.recordLater('run_backup', `Backup do banco ${svc.name} de ${app.name} falhou`, false, err instanceof Error ? err.message : String(err), app.serverId));
        return {
          data: { started: true, message: 'Backup iniciado em segundo plano — o resultado aparece no histórico de backups do serviço no painel.' },
          label: `Rodou o backup do banco ${svc.name} de ${app.name}`,
          serverId: app.serverId,
        };
      });
    },
  );

  tool(
    'request_velix_update',
    {
      title: 'Atualizar o Velix',
      description:
        'Pede a atualização do painel para a versão mais nova (o servidor aplica em alguns minutos; o painel reinicia). Só administradores. Confira velix_version antes e confirme com a pessoa.',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    () =>
      runner.run('request_velix_update', { kind: 'write', minRole: 'admin', title: 'Atualizou o Velix' }, {}, async () => {
        const status = deps.selfUpdate.request(runner.actorLabel);
        return { data: status, label: 'Pediu a atualização do Velix' };
      }),
  );

  // ---------- UniFi (UniFi OS Server instalado pelo Velix) ----------

  async function findUnifi(ref?: string) {
    const installs = (await deps.hostApps?.listInstalls()) ?? [];
    const unifi = installs.filter((i) => i.kind === 'unifi-os-server');
    if (unifi.length === 0) throw new ToolError('Nenhum UniFi OS Server instalado pelo Velix.');
    if (!ref) {
      if (unifi.length === 1) return unifi[0];
      throw new ToolError(`Há mais de um UniFi — informe o projeto: ${unifi.map((u) => u.slug).join(', ')}.`);
    }
    const project = await findProject(ref);
    const hit = unifi.find((u) => u.applicationId === project.id);
    if (!hit) throw new ToolError(`O projeto "${ref}" não tem UniFi OS Server.`);
    return hit;
  }

  async function unifiSnapshot(ref?: string) {
    const u = await findUnifi(ref);
    const detail = await deps.hostApps!.detail(u.applicationId);
    if (!detail.integration.configured) throw new ToolError('A integração com o UniFi não está configurada: cadastre a chave de API na tela do projeto.');
    return { u, detail, snapshot: detail.integration.snapshot as UnifiSnapshot | null };
  }

  const unifiRef = { project: z.string().optional().describe('Projeto do UniFi (id, slug ou nome) — opcional se só houver um') };

  tool(
    'unifi_site_status',
    {
      title: 'Estado da rede UniFi',
      description:
        'UniFi OS Server instalado pelo Velix: versão, servidor, domínio, adoção (inform), sites com aparelhos online/offline, clientes conectados e firmware desatualizado (última leitura, de 2 em 2 minutos).',
      inputSchema: unifiRef,
      annotations: READ,
    },
    (args: { project?: string }) =>
      runner.run('unifi_site_status', { kind: 'read' }, args, async () => {
        const { u, detail, snapshot } = await unifiSnapshot(args.project);
        return {
          data: {
            project: u.project,
            server: detail.server.name,
            status: detail.status,
            unifiOsVersion: detail.version,
            networkVersion: snapshot?.networkVersion ?? null,
            ui: detail.ui.url,
            inform: detail.inform.url,
            readAt: detail.integration.snapshotAt,
            readError: detail.integration.error,
            totals: snapshot?.totals ?? null,
            sites: (snapshot?.sites ?? []).map((s) => ({
              name: s.name,
              devices: s.devices.length,
              online: s.devices.filter((d) => d.state === 'online').length,
              offline: s.devices.filter((d) => d.state === 'offline').map((d) => d.name),
              clients: s.clients,
            })),
            standby: detail.cluster.standby,
            restorePending: detail.cluster.restorePending,
          },
        };
      }),
  );

  tool(
    'unifi_devices',
    {
      title: 'Aparelhos UniFi',
      description: 'APs, switches e gateways adotados: nome, modelo, IP, MAC, online/offline, firmware e se há atualização. Filtre por estado se quiser.',
      inputSchema: { ...unifiRef, state: z.enum(['online', 'offline', 'pending']).optional().describe('Só aparelhos neste estado') },
      annotations: READ,
    },
    (args: { project?: string; state?: 'online' | 'offline' | 'pending' }) =>
      runner.run('unifi_devices', { kind: 'read' }, args, async () => {
        const { snapshot, detail } = await unifiSnapshot(args.project);
        const devices = (snapshot?.sites ?? []).flatMap((s) => s.devices.map((d) => ({ site: s.name, ...d })));
        return { data: { readAt: detail.integration.snapshotAt, devices: args.state ? devices.filter((d) => d.state === args.state) : devices } };
      }),
  );

  tool(
    'unifi_clients',
    {
      title: 'Clientes da rede UniFi',
      description: 'Clientes conectados agora (lido ao vivo da controladora): nome, tipo (WIRED/WIRELESS/VPN), IP, MAC e desde quando.',
      inputSchema: { ...unifiRef, limit: z.number().int().min(1).max(1000).optional().describe('Quantos (padrão 200)') },
      annotations: READ,
    },
    (args: { project?: string; limit?: number }) =>
      runner.run('unifi_clients', { kind: 'read' }, args, async () => {
        const u = await findUnifi(args.project);
        const clients = await deps.hostApps!.liveClients(u.applicationId, args.limit ?? 200).catch((e) => {
          throw new ToolError(e instanceof Error ? e.message : String(e));
        });
        return { data: { count: clients.length, clients } };
      }),
  );

  return server;
}

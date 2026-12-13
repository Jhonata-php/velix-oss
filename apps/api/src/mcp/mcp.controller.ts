import { Controller, Delete, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from '../servers/servers.service';
import { ApplicationsService } from '../applications/applications.service';
import { GitDeployService } from '../applications/git-deploy.service';
import { BackupService } from '../backup/backup.service';
import { DatabaseBackupService } from '../database-backup/database-backup.service';
import { ClusterService } from '../replication/cluster.service';
import { UpdateService } from '../updates/update.service';
import { SelfUpdateService } from '../updates/self-update.service';
import { VersionService } from '../version/version.service';
import { ApiTokenGuard, McpRequest } from './api-token.guard';
import { McpToolRunner } from './mcp-tool-runner';
import { buildMcpServer, McpDeps } from './mcp-tools';
import { HostAppsService } from '../host-apps/host-apps.service';

/**
 * Servidor MCP (Streamable HTTP) pra Claude Code, Claude Desktop, Codex,
 * Cursor... em POST /api/mcp com `Authorization: Bearer vlx_...`.
 *
 * Sem sessão: cada POST monta um servidor MCP novo com a identidade do token
 * e responde em JSON puro (sem SSE) — atravessa o proxy do server.js e o
 * Traefik sem nada especial, e um restart da API não derruba nenhuma sessão.
 */
@Controller('mcp')
@UseGuards(ThrottlerGuard, ApiTokenGuard)
export class McpController {
  private readonly deps: McpDeps;

  constructor(
    prisma: PrismaService,
    private readonly audit: AuditService,
    servers: ServersService,
    applications: ApplicationsService,
    gitDeploy: GitDeployService,
    backups: BackupService,
    databaseBackup: DatabaseBackupService,
    cluster: ClusterService,
    updates: UpdateService,
    selfUpdate: SelfUpdateService,
    version: VersionService,
    hostApps: HostAppsService,
  ) {
    this.deps = { prisma, servers, applications, gitDeploy, backups, databaseBackup, cluster, updates, selfUpdate, version, hostApps };
  }

  @Post()
  async handle(@Req() req: McpRequest, @Res() res: Response) {
    const runner = new McpToolRunner(req.mcpAuth!, this.audit, { ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null });
    const server = buildMcpServer(this.deps, runner, this.deps.version.getVersion());
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  // Sem sessão não há stream GET nem encerramento DELETE.
  @Get()
  @HttpCode(405)
  notAllowedGet(@Res() res: Response) {
    return this.methodNotAllowed(res);
  }

  @Delete()
  @HttpCode(405)
  notAllowedDelete(@Res() res: Response) {
    return this.methodNotAllowed(res);
  }

  private methodNotAllowed(res: Response) {
    res
      .status(405)
      .set('Allow', 'POST')
      .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método não permitido — este servidor MCP não usa sessão (só POST).' }, id: null });
  }
}

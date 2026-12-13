import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomBytes } from 'crypto';
import { tmpdir } from 'os';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ApplicationsService } from './applications.service';
import { GitDeployService } from './git-deploy.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { RenameApplicationDto } from './dto/rename-application.dto';
import { CreateApplicationDomainDto } from './dto/create-application-domain.dto';
import { SetDomainMaintenanceDto } from './dto/set-domain-maintenance.dto';
import { SetAdvancedConfigDto } from './dto/set-advanced-config.dto';
import { registerSqlImportUpload } from './sql-import-uploads.util';
import type { PublishProtocol } from './port-publish.util';

const SQL_IMPORT_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2GB — dump de banco real pode ser grande

// A implantação de um serviço (`deployManifestIntoProject`/`GitDeployService.
// deploy`) é demorada e tem log ao vivo — só existe via o canal /ops (op
// "service-deploy"/"service-deploy-git"), mesmo padrão do Traefik. Aqui ficam
// as ações rápidas, sem stream: criar projeto vazio, listar, consultar,
// start/stop/restart/remover.
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly gitDeploy: GitDeployService,
  ) {}

  @Post('applications')
  @MinRole('operator')
  createProject(@Body() dto: CreateProjectDto) {
    return this.applications.createProject(dto);
  }

  /**
   * Recebe o .sql via multipart/form-data e grava direto em disco local (sem
   * passar pelo body JSON) — arquivo grande lido inteiro como string no
   * navegador e mandado como um único JSON no WebSocket já derrubou a aba do
   * usuário ("allocation size overflow"). O upload só devolve um `uploadId`;
   * quem importa de verdade é o op "service-db-import" do canal /ops, que
   * manda esse arquivo pro servidor gerenciado via SFTP e roda o import com
   * log ao vivo — igual já fazia antes, só que a partir de um arquivo local
   * em vez de uma string que passou pelo corpo da requisição.
   */
  @Post('applications/:appId/services/:name/db-import/upload')
  @MinRole('operator')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: tmpdir(),
        filename: (_req, _file, cb) => cb(null, `velix-sql-import-${randomBytes(6).toString('hex')}.sql`),
      }),
      limits: { fileSize: SQL_IMPORT_MAX_BYTES },
    }),
  )
  uploadSqlImport(@UploadedFile() file: Express.Multer.File) {
    const uploadId = registerSqlImportUpload(file.path);
    return { uploadId };
  }

  @Get('applications')
  listAll() {
    return this.applications.listAll();
  }

  @Get('servers/:id/applications')
  listForServer(@Param('id') id: string) {
    return this.applications.listForServer(id);
  }

  @Get('applications/:appId')
  getOne(@Param('appId') appId: string) {
    return this.applications.getOne(appId);
  }

  @Patch('applications/:appId')
  @MinRole('operator')
  rename(@Param('appId') appId: string, @Body() dto: RenameApplicationDto) {
    return this.applications.rename(appId, dto.name);
  }

  // Só depois de "Criar banco" (deploy MySQL) terminar — liga o serviço ao
  // subsistema de réplicas GTID. Sem-efeito (silencioso) pra qualquer engine
  // que não seja MySQL, então é seguro chamar sempre que um banco é criado.
  @Post('applications/:appId/register-database-instance')
  @MinRole('operator')
  registerAsReplicableDatabase(@Param('appId') appId: string) {
    return this.applications.registerAsReplicableDatabase(appId);
  }

  @Get('applications/:appId/endpoints')
  discoverEndpoints(@Param('appId') appId: string) {
    return this.applications.discoverEndpoints(appId);
  }

  @Get('applications/:appId/services')
  getServices(@Param('appId') appId: string) {
    return this.applications.getServices(appId);
  }

  @Get('applications/:appId/services/:name/stats')
  getServiceStats(@Param('appId') appId: string, @Param('name') name: string) {
    return this.applications.getServiceStats(appId, name);
  }

  @Get('applications/:appId/services/:name/stats/history')
  serviceMetricsHistory(@Param('appId') appId: string, @Param('name') name: string, @Query('hours') hours?: string) {
    const parsed = Number(hours);
    return this.applications.serviceMetricsHistory(appId, name, Number.isFinite(parsed) && parsed > 0 ? parsed : 1);
  }

  /** Deploys em andamento em qualquer projeto — alimenta o aviso global no
   * layout do painel (ver ApplicationsService.listActiveDeploymentRuns). */
  @Get('deployment-runs/active')
  listActiveDeploymentRuns() {
    return this.applications.listActiveDeploymentRuns();
  }

  /** Histórico de implantações — sem o log completo, que é pesado; ver o endpoint de detalhe pra isso. */
  @Get('applications/:appId/deployment-runs')
  listDeploymentRuns(@Param('appId') appId: string) {
    return this.applications.listDeploymentRuns(appId);
  }

  @Get('applications/:appId/deployment-runs/:runId')
  getDeploymentRun(@Param('appId') appId: string, @Param('runId') runId: string) {
    return this.applications.getDeploymentRun(appId, runId);
  }

  @Post('applications/:appId/services/:name/start')
  @MinRole('operator')
  startService(@Param('appId') appId: string, @Param('name') name: string) {
    return this.applications.serviceAction(appId, name, 'start');
  }

  @Post('applications/:appId/services/:name/stop')
  @MinRole('operator')
  stopService(@Param('appId') appId: string, @Param('name') name: string) {
    return this.applications.serviceAction(appId, name, 'stop');
  }

  @Post('applications/:appId/services/:name/restart')
  @MinRole('operator')
  restartService(@Param('appId') appId: string, @Param('name') name: string) {
    return this.applications.serviceAction(appId, name, 'restart');
  }

  /** Renomeia só o rótulo de exibição do serviço — `name` (compose/container/
   * rota) não muda. `displayName` vazio remove o apelido. */
  @Patch('applications/:appId/services/:name')
  @MinRole('operator')
  renameService(@Param('appId') appId: string, @Param('name') name: string, @Body('displayName') displayName: string) {
    return this.applications.renameService(appId, name, displayName);
  }

  /** `port: null` remove a publicação — ver comentário do método no service. */
  @Post('applications/:appId/services/:name/publish-port')
  @MinRole('operator')
  publishPort(
    @Param('appId') appId: string,
    @Param('name') name: string,
    @Body('port') port: number | null,
    @Body('allowedCidr') allowedCidr: string | null | undefined,
    @Body('protocol') protocol: PublishProtocol | null | undefined,
    @Body('containerPort') containerPort: number | null | undefined,
  ) {
    return this.applications.setPublishedPort(appId, name, port, undefined, allowedCidr, protocol, containerPort);
  }

  @Get('applications/:appId/services/:name/publishable-ports')
  getPublishablePorts(@Param('appId') appId: string, @Param('name') name: string) {
    return this.applications.getPublishablePorts(appId, name);
  }

  @Patch('applications/:appId/services/:name/advanced')
  @MinRole('operator')
  setAdvancedConfig(@Param('appId') appId: string, @Param('name') name: string, @Body() dto: SetAdvancedConfigDto) {
    return this.applications.setAdvancedConfig(appId, name, dto);
  }

  /** Atualiza ou volta a versão de um app do catálogo já instalado (ver ApplicationsService.changeVersion). */
  @Post('applications/:appId/deployments/:deploymentId/version')
  @MinRole('operator')
  changeVersion(@Param('appId') appId: string, @Param('deploymentId') deploymentId: string, @Body('imageTag') imageTag: string) {
    return this.applications.changeVersion(appId, deploymentId, imageTag);
  }

  /** Remove UMA implantação do projeto (ex.: tirar um serviço avulso), mantendo
   * o resto no ar — diferente do DELETE em `/applications/:appId`, que apaga
   * o projeto inteiro. */
  @Delete('applications/:appId/deployments/:deploymentId')
  @MinRole('operator')
  removeService(@Param('appId') appId: string, @Param('deploymentId') deploymentId: string) {
    return this.applications.removeService(appId, deploymentId);
  }

  @Post('applications/:appId/domains')
  @MinRole('operator')
  createDomain(@Param('appId') appId: string, @Body() dto: CreateApplicationDomainDto) {
    return this.applications.createDomain(appId, dto);
  }

  @Patch('applications/:appId/domains/:domainId')
  updateDomain(@Param('appId') appId: string, @Param('domainId') domainId: string, @Body() dto: CreateApplicationDomainDto) {
    return this.applications.updateDomain(appId, domainId, dto);
  }

  @Patch('applications/:appId/domains/:domainId/maintenance')
  @MinRole('operator')
  setDomainMaintenance(@Param('appId') appId: string, @Param('domainId') domainId: string, @Body() dto: SetDomainMaintenanceDto) {
    return this.applications.setDomainMaintenance(appId, domainId, dto);
  }

  /** Configuração de autodeploy — a URL do webhook só é devolvida aqui, para
   * um usuário autenticado, nunca na listagem geral de projetos. */
  @Get('applications/:appId/deployments/:deploymentId/auto-deploy')
  getAutoDeploy(@Param('deploymentId') deploymentId: string) {
    return this.gitDeploy.getAutoDeploy(deploymentId);
  }

  @Patch('applications/:appId/deployments/:deploymentId/auto-deploy')
  @MinRole('operator')
  setAutoDeploy(@Param('deploymentId') deploymentId: string, @Body('enabled') enabled: boolean) {
    return this.gitDeploy.setAutoDeploy(deploymentId, !!enabled);
  }

  /** Associa uma conta de forja salva a uma implantação já existente — cobre
   * quem implantou de um repositório público sem token e só agora precisa de
   * um (pra criar o webhook automaticamente, ver GitDeployService). */
  @Patch('applications/:appId/deployments/:deploymentId/git-account')
  @MinRole('operator')
  setGitAccount(@Param('deploymentId') deploymentId: string, @Body('gitAccountId') gitAccountId: string) {
    return this.gitDeploy.setGitAccount(deploymentId, gitAccountId);
  }

  /** Corrige a branch/tag que o autodeploy escuta — ver comentário em
   * GitDeployService.setGitRef. */
  @Patch('applications/:appId/deployments/:deploymentId/git-ref')
  @MinRole('operator')
  setGitRef(@Param('deploymentId') deploymentId: string, @Body('gitRef') gitRef: string) {
    return this.gitDeploy.setGitRef(deploymentId, gitRef ?? '');
  }

  /** Edita repositório/build/Dockerfile de uma implantação já existente —
   * ver comentário em GitDeployService.setSource. */
  @Patch('applications/:appId/deployments/:deploymentId/source')
  @MinRole('operator')
  setSource(
    @Param('deploymentId') deploymentId: string,
    @Body() dto: { repoUrl: string; gitRef?: string; buildMethod: 'dockerfile' | 'nixpacks'; dockerfilePath?: string; gitAccountId?: string },
  ) {
    return this.gitDeploy.setSource(deploymentId, dto);
  }

  @Get('applications/:appId/deployments/:deploymentId/credentials')
  getCredentials(@Param('deploymentId') deploymentId: string) {
    return this.applications.getCredentials(deploymentId);
  }

  /** Host/porta/usuário/banco pra montar a string de conexão — ver comentário no service. */
  @Get('applications/:appId/deployments/:deploymentId/connection-info')
  getConnectionInfo(@Param('deploymentId') deploymentId: string) {
    return this.applications.getConnectionInfo(deploymentId);
  }

  @Get('applications/:appId/deployments/:deploymentId/env')
  getEnv(@Param('deploymentId') deploymentId: string) {
    return this.applications.getEnv(deploymentId);
  }

  @Patch('applications/:appId/deployments/:deploymentId/env')
  @MinRole('operator')
  updateEnv(@Param('deploymentId') deploymentId: string, @Body('env') env: Record<string, string>) {
    return this.gitDeploy.updateEnv(deploymentId, env ?? {});
  }

  /** Adiciona um volume Docker nomeado a um serviço (catálogo ou Git) e recria o
   * container — o volume passa a sobreviver a builds/redeploys. */
  @Post('applications/:appId/services/:name/volumes')
  @MinRole('operator')
  addServiceVolume(
    @Param('appId') appId: string,
    @Param('name') name: string,
    @Body('name') volumeName: string,
    @Body('containerPath') containerPath: string,
  ) {
    return this.applications.addServiceVolume(appId, name, volumeName, containerPath);
  }

  @Delete('applications/:appId/services/:name/volumes/:volumeName')
  @MinRole('operator')
  removeServiceVolume(
    @Param('appId') appId: string,
    @Param('name') name: string,
    @Param('volumeName') volumeName: string,
  ) {
    return this.applications.removeServiceVolume(appId, name, volumeName);
  }

  @Get('applications/:appId/deployments/:deploymentId/security')
  getSecurityRisks(@Param('deploymentId') deploymentId: string) {
    return this.applications.getSecurityRisks(deploymentId);
  }

  @Post('applications/:appId/start')
  start(@Param('appId') appId: string) {
    return this.applications.start(appId);
  }

  @Post('applications/:appId/stop')
  stop(@Param('appId') appId: string) {
    return this.applications.stop(appId);
  }

  @Post('applications/:appId/restart')
  restart(@Param('appId') appId: string) {
    return this.applications.restart(appId);
  }

  @Delete('applications/:appId')
  @MinRole('operator')
  remove(@Param('appId') appId: string) {
    return this.applications.remove(appId);
  }
}

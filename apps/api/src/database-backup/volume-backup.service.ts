import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { createReadStream } from 'fs';
import { unlink } from 'fs/promises';
import { PrismaService } from '../prisma/prisma.service';
import { appDir } from '../applications/applications.util';
import { ServersService } from '../servers/servers.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { parseContainerVolumeMounts, backupFileName, tarPipelineCommand, moveToBackupDirCommand, pruneBackupsCommand } from './volume-backup.util';
import { parseGitComposeMeta } from '../applications/git-source.util';
import { parseExtraVolumes } from '../applications/extra-volumes.util';
import { uploadToDestination } from './backup-transfer.util';
import { BackupDestinationsService } from './backup-destinations.service';
import { SetVolumeBackupConfigDto } from './dto/set-volume-backup-config.dto';

type LogFn = (line: string) => void;

/** Mesma pasta compartilhada que `database-backup.service.ts` usa — os dois
 * tipos de backup (banco e volume) de um projeto convivem no mesmo diretório
 * no servidor, cada um com seu próprio padrão de nome de arquivo. */
function backupDirFor(slug: string): string {
  return `${appDir(slug)}/backups`;
}

@Injectable()
export class VolumeBackupService {
  private readonly logger = new Logger(VolumeBackupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly servers: ServersService,
    private readonly ssh: SshService,
    private readonly destinations: BackupDestinationsService,
  ) {}

  /**
   * Volumes Docker de verdade montados no container deste serviço (via
   * `docker inspect`, não o compose — funciona igual pra catálogo ou Git, e
   * reflete o que está rodando agora, não o que foi declarado um dia), cada
   * um já com a config de backup existente (se houver) anexada.
   */
  async listVolumes(applicationId: string, serviceName: string) {
    const service = await this.prisma.projectService.findUnique({
      where: { applicationId_name: { applicationId, name: serviceName } },
      include: { application: true, deployment: true, volumeBackupConfigs: { include: { destination: { select: { id: true, label: true } } } } },
    });
    if (!service) throw new NotFoundException('Serviço não encontrado');

    const { options } = await this.servers.getServerWithConnectOptions(service.application.serverId);
    const inspect = await this.ssh.runCommand(options, `sudo docker inspect ${service.containerName} --format '{{json .Mounts}}'`, 15_000);
    const mounts = parseContainerVolumeMounts(inspect.stdout);

    // Nomes REAIS dos volumes que o usuário adicionou à mão pela aba Armazenamento
    // — só esses ganham botão de remover no painel. Git: chave do compose leva o
    // slug e o `name:` fixa, então `${slug}_${vol}`. Catálogo: sem `name:`, o
    // `-p slug` prefixa a chave `${slug}_${vol}` de novo → `${slug}_${slug}_${vol}`.
    const slug = service.application.slug;
    const dep = service.deployment;
    const manualShortByReal = new Map<string, string>();
    if (dep?.sourceType === 'git') {
      for (const v of parseGitComposeMeta(dep.composeRendered, slug).volumes) manualShortByReal.set(`${slug}_${v.name}`, v.name);
    } else if (dep) {
      for (const v of parseExtraVolumes(dep)[serviceName] ?? []) manualShortByReal.set(`${slug}_${slug}_${v.name}`, v.name);
    }

    const configByVolume = new Map(service.volumeBackupConfigs.map((c) => [c.volumeName, c]));
    return mounts.map((m) => ({
      name: m.name,
      source: m.source,
      destination: m.destination,
      type: m.type,
      managed: manualShortByReal.has(m.name) ? ('manual' as const) : ('manifest' as const),
      // nome curto pra chamada de remover (o backend casa por ele, não pelo real)
      managedName: manualShortByReal.get(m.name) ?? null,
      config: configByVolume.get(m.name) ?? null,
    }));
  }

  async setConfig(projectServiceId: string, volumeName: string, dto: SetVolumeBackupConfigDto) {
    const service = await this.prisma.projectService.findUnique({ where: { id: projectServiceId } });
    if (!service) throw new NotFoundException('Serviço não encontrado');

    // mountSource/mountType só vêm preenchidos quando o front manda (sempre
    // que a config nasce de um `listVolumes` — o caso normal); no upsert de
    // um volume que já tinha config, sem valor novo mantém o que já tinha
    // (`undefined` no `update` = não mexe), em vez de sobrescrever com "".
    return this.prisma.volumeBackupConfig.upsert({
      where: { projectServiceId_volumeName: { projectServiceId, volumeName } },
      create: {
        projectServiceId,
        volumeName,
        mountSource: dto.mountSource ?? volumeName,
        mountType: dto.mountType ?? 'volume',
        scheduledAt: dto.scheduledAt ?? null,
        retentionDays: dto.retentionDays ?? 14,
        destinationId: dto.destinationId ?? null,
      },
      update: {
        mountSource: dto.mountSource,
        mountType: dto.mountType,
        scheduledAt: dto.scheduledAt === undefined ? undefined : dto.scheduledAt,
        retentionDays: dto.retentionDays ?? undefined,
        destinationId: dto.destinationId === undefined ? undefined : dto.destinationId,
      },
    });
  }

  listRuns(configId: string) {
    return this.prisma.volumeBackupRun.findMany({ where: { configId }, orderBy: { startedAt: 'desc' }, take: 30 });
  }

  /**
   * Dispara o backup de um volume: tareia o volume inteiro num container
   * Alpine descartável (ver `tarPipelineCommand`), baixa pro disco da API e —
   * se houver destino configurado — reenvia por SFTP/FTP/S3. Mesmo desenho
   * de `DatabaseBackupService.run`: o arquivo sempre passa pela API como
   * intermediário, nunca vai direto do servidor do volume pro destino.
   */
  async run(configId: string, trigger: 'scheduled' | 'manual', onLog?: LogFn): Promise<{ ok: boolean; error?: string }> {
    const config = await this.prisma.volumeBackupConfig.findUnique({
      where: { id: configId },
      include: { projectService: { include: { application: true } } },
    });
    if (!config) throw new NotFoundException('Configuração de backup não encontrada');

    const fileName = backupFileName(config.volumeName);
    const run = await this.prisma.volumeBackupRun.create({ data: { configId, trigger, status: 'RUNNING', fileName } });

    let sshOptions: SshConnectOptions | undefined;
    let remoteTmp: string | undefined;
    let localTmp: string | undefined;

    try {
      const { options } = await this.servers.getServerWithConnectOptions(config.projectService.application.serverId);
      sshOptions = options;
      remoteTmp = `/tmp/velix-backup-${randomUUID()}.tar.gz`;
      localTmp = join(tmpdir(), `velix-backup-${randomUUID()}.tar.gz`);

      // mountSource "" só acontece em config criada antes de bind mount ser
      // suportado — volume nomeado nunca precisou de sanitização, então
      // volumeName já era o source de verdade.
      const mountSource = config.mountSource || config.volumeName;
      const mountType = config.mountType === 'bind' ? 'bind' : 'volume';
      onLog?.(`Empacotando ${mountType === 'bind' ? 'o bind mount' : 'o volume'} "${config.volumeName}"...\n`);
      const tarResult = await this.ssh.runCommand(
        options,
        tarPipelineCommand(mountSource, mountType, remoteTmp),
        1_800_000,
        onLog && ((chunk) => onLog(chunk)),
      );
      if (!tarResult.ok) throw new Error(tarResult.stderr || tarResult.message || 'Falha ao empacotar o volume');

      const statResult = await this.ssh.runCommand(options, `stat -c%s ${remoteTmp}`, 15_000);
      const sizeBytes = Number(statResult.stdout.trim()) || null;

      const backupDir = backupDirFor(config.projectService.application.slug);

      let uploadedRemote = false;
      if (config.destinationId) {
        onLog?.('Baixando o backup pro Velix...\n');
        const download = await this.ssh.downloadFile(options, remoteTmp, localTmp, 300_000);
        if (!download.ok) throw new Error(download.message || 'Falha ao baixar o backup do servidor');

        onLog?.('Enviando pro destino configurado...\n');
        const destination = await this.destinations.resolveConnection(config.destinationId);
        await uploadToDestination(this.ssh, destination, localTmp, fileName);
        uploadedRemote = true;
      } else {
        onLog?.('Sem destino configurado — guardando o backup no próprio servidor...\n');
        const moveResult = await this.ssh.runCommand(options, moveToBackupDirCommand(backupDir, remoteTmp, fileName), 30_000);
        if (!moveResult.ok) throw new Error(moveResult.stderr || moveResult.message || 'Falha ao guardar o backup no servidor');
      }

      // Fire-and-forget, mesmo padrão de DatabaseBackupService.run — falha na
      // poda não pode virar ERROR numa run que já terminou com sucesso.
      this.ssh
        .runCommand(options, pruneBackupsCommand(backupDir, config.volumeName, config.retentionDays), 30_000)
        .then((pruneResult) => {
          if (!pruneResult.ok) {
            this.logger.warn(`Poda de backups locais do volume ${config.volumeName} (${configId}) falhou: ${pruneResult.stderr || pruneResult.message}`);
          }
        })
        .catch((err) => this.logger.warn(`Poda de backups locais do volume ${config.volumeName} (${configId}) falhou: ${err instanceof Error ? err.message : err}`));

      await this.prisma.volumeBackupRun.update({ where: { id: run.id }, data: { status: 'SUCCESS', finishedAt: new Date(), sizeBytes, uploadedRemote } });
      onLog?.('Backup concluído.\n');
      return { ok: true };
    } catch (err) {
      const message = (err instanceof Error ? err.message : 'Falha no backup').slice(0, 500);
      await this.prisma.volumeBackupRun.update({ where: { id: run.id }, data: { status: 'ERROR', finishedAt: new Date(), error: message } });
      this.logger.error(`Backup do volume ${config.volumeName} (${configId}) falhou: ${message}`);
      return { ok: false, error: message };
    } finally {
      if (sshOptions && remoteTmp) {
        await this.ssh.runCommand(sshOptions, `sudo rm -f ${remoteTmp}`, 15_000).catch(() => undefined);
      }
      if (localTmp) {
        await unlink(localTmp).catch(() => undefined);
      }
    }
  }

  /** Baixa um backup guardado só localmente — mesmo desenho de
   * `DatabaseBackupService.downloadLocalBackup`. */
  async downloadLocalBackup(runId: string): Promise<{ stream: NodeJS.ReadableStream; fileName: string; cleanup: () => void }> {
    const run = await this.prisma.volumeBackupRun.findUnique({
      where: { id: runId },
      include: { config: { include: { projectService: { include: { application: true } } } } },
    });
    if (!run) throw new NotFoundException('Backup não encontrado');
    if (run.status !== 'SUCCESS' || !run.fileName) {
      throw new BadRequestException('Este backup não terminou com sucesso — nada pra baixar.');
    }
    if (run.uploadedRemote) {
      throw new BadRequestException('Este backup foi enviado a um destino remoto, não fica guardado no Velix — baixe direto do destino configurado.');
    }

    const app = run.config.projectService.application;
    const { options } = await this.servers.getServerWithConnectOptions(app.serverId);
    const remotePath = `${backupDirFor(app.slug)}/${run.fileName}`;
    const localPath = join(tmpdir(), `velix-backup-dl-${randomUUID()}`);
    const cleanup = () => {
      unlink(localPath).catch(() => undefined);
    };

    const download = await this.ssh.downloadFile(options, remotePath, localPath, 300_000);
    if (!download.ok) {
      cleanup();
      this.logger.warn(`Download do backup ${run.fileName} (run ${runId}) falhou: ${download.message}`);
      throw new NotFoundException('Backup não encontrado no servidor — pode já ter sido apagado pela retenção.');
    }

    const stream = createReadStream(localPath);
    return { stream, fileName: run.fileName, cleanup };
  }

  /** Mesma granularidade de `DatabaseBackupService.scheduledSweep` (varredura
   * de hora em hora). */
  @Cron('0 * * * *')
  async scheduledSweep() {
    const currentHour = new Date().getHours().toString().padStart(2, '0');
    const configs = await this.prisma.volumeBackupConfig.findMany({ where: { scheduledAt: { startsWith: `${currentHour}:` } } });
    for (const config of configs) {
      await this.run(config.id, 'scheduled').catch((err) =>
        this.logger.error(`Backup agendado do volume ${config.id} falhou: ${err instanceof Error ? err.message : err}`),
      );
    }
  }
}

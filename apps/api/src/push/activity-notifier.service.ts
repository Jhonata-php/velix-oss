import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from './push.service';

function size(bytes: number | null) {
  if (!bytes) return '';
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? ` (${(mb / 1024).toFixed(1).replace('.', ',')} GB)` : ` (${Math.max(1, Math.round(mb))} MB)`;
}

/**
 * Avisos de ROTINA que não são alerta (nada está quebrado): backup concluído e
 * deploy terminado. Lê o que terminou desde a última volta em vez de ser
 * chamado por cada serviço — backup do painel, de banco, de volume e deploy
 * ficam sem saber de push. Falha de backup já é alerta (AlertsService).
 *
 * O marco começa no boot: reiniciar a API não reenvia o histórico.
 */
@Injectable()
export class ActivityNotifierService {
  private readonly logger = new Logger(ActivityNotifierService.name);
  private since = new Date();
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  @Cron('*/1 * * * *')
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const from = this.since;
    const to = new Date();
    try {
      const window = { finishedAt: { gt: from, lte: to } };
      const [panel, dbRuns, volRuns, deploys] = await Promise.all([
        this.prisma.backupRun.findMany({ where: { ...window, status: 'SUCCESS' } }),
        this.prisma.databaseBackupRun.findMany({
          where: { ...window, status: 'SUCCESS' },
          include: { projectService: { select: { name: true, applicationId: true, application: { select: { name: true } } } } },
        }),
        this.prisma.volumeBackupRun.findMany({
          where: { ...window, status: 'SUCCESS' },
          include: { config: { select: { volumeName: true, projectService: { select: { name: true, applicationId: true, application: { select: { name: true } } } } } } },
        }),
        this.prisma.projectDeploymentRun.findMany({
          where: { ...window, status: { in: ['SUCCESS', 'ERROR'] } },
          include: { application: { select: { name: true } } },
        }),
      ]);

      for (const r of panel) {
        await this.send('backup_ok', 'Backup do painel concluído', `Cópia do Velix salva${size(r.sizeBytes)}${r.uploadedRemote ? ' e enviada ao destino externo' : ''}.`, '/settings?tab=backup');
      }
      for (const r of dbRuns) {
        const svc = r.projectService;
        await this.send('backup_ok', `Backup concluído: ${svc.application.name}`, `Banco "${svc.name}" salvo${size(r.sizeBytes)}.`, `/projects/${svc.applicationId}/services/${encodeURIComponent(svc.name)}`);
      }
      for (const r of volRuns) {
        const svc = r.config.projectService;
        await this.send('backup_ok', `Backup concluído: ${svc.application.name}`, `Volume "${r.config.volumeName}" de "${svc.name}" salvo${size(r.sizeBytes)}.`, `/projects/${svc.applicationId}/services/${encodeURIComponent(svc.name)}`);
      }
      // O run guarda só a implantação — o serviço (o que o usuário reconhece,
      // ex.: "wco-assinante") vem dos serviços dessa implantação.
      const deploymentIds = deploys.map((r) => r.deploymentId).filter((id): id is string => !!id);
      const services = deploymentIds.length
        ? await this.prisma.projectService.findMany({ where: { deploymentId: { in: deploymentIds } }, select: { deploymentId: true, name: true, displayName: true } })
        : [];
      for (const r of deploys) {
        const ok = r.status === 'SUCCESS';
        const commit = r.commitMessage ? ` — ${r.commitMessage.split('\n')[0].slice(0, 80)}` : '';
        const svcs = services.filter((s) => s.deploymentId === r.deploymentId);
        const label = svcs.length ? `${r.application.name} · ${svcs.map((s) => s.displayName || s.name).join(', ')}` : r.application.name;
        await this.send(
          'deploy',
          ok ? `Deploy concluído: ${label}` : `Deploy falhou: ${label}`,
          ok ? `Nova versão no ar${commit}.` : (r.error ?? 'Veja o log do deploy.').slice(0, 160),
          svcs.length === 1 ? `/projects/${r.applicationId}/services/${encodeURIComponent(svcs[0].name)}` : `/projects/${r.applicationId}`,
        );
      }
      this.since = to;
    } catch (err) {
      this.logger.warn(`avisos de rotina falharam: ${err instanceof Error ? err.message : err}`);
    } finally {
      this.running = false;
    }
  }

  private send(category: 'backup_ok' | 'deploy', title: string, body: string, url: string) {
    return this.push.sendToAll({ title, body, data: { type: category, url } }, category).catch(() => undefined);
  }
}

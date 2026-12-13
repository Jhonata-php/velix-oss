import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { SshService } from '../ssh/ssh.service';
import { ServersService } from '../servers/servers.service';
import { shellSingleQuote } from '../database/mysql.util';
import { parseCron, cronMatches, nextRun, describeCron } from './cron.util';

const OUTPUT_TAIL = 4096;

/**
 * Tarefas agendadas por serviço (limpeza, relatório, fila, `php artisan
 * schedule:run`...): o painel roda o comando dentro do container do serviço
 * no horário da expressão cron — sem precisar de crontab no servidor nem de
 * um container só pra isso.
 */
@Injectable()
export class ScheduledTasksService {
  private readonly logger = new Logger(ScheduledTasksService.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly servers: ServersService,
  ) {}

  private view<T extends { schedule: string; enabled: boolean }>(t: T) {
    const spec = parseCron(t.schedule);
    return {
      ...t,
      scheduleText: describeCron(t.schedule),
      nextRunAt: t.enabled && spec ? nextRun(spec, new Date())?.toISOString() ?? null : null,
      running: 'id' in t ? this.running.has((t as unknown as { id: string }).id) : false,
    };
  }

  private async serviceOf(appId: string, name: string) {
    const svc = await this.prisma.projectService.findFirst({ where: { applicationId: appId, name } });
    if (!svc) throw new NotFoundException('Serviço não encontrado');
    return svc;
  }

  async list(appId: string, serviceName: string) {
    const svc = await this.serviceOf(appId, serviceName);
    const tasks = await this.prisma.scheduledTask.findMany({ where: { projectServiceId: svc.id }, orderBy: { createdAt: 'asc' } });
    return tasks.map((t) => this.view(t));
  }

  async create(appId: string, serviceName: string, dto: { name: string; schedule: string; command: string; enabled?: boolean; timeoutSec?: number }) {
    const svc = await this.serviceOf(appId, serviceName);
    if (!parseCron(dto.schedule)) throw new BadRequestException('Agendamento inválido — use 5 campos, ex.: 0 3 * * * (todo dia às 03:00).');
    const t = await this.prisma.scheduledTask.create({
      data: {
        projectServiceId: svc.id,
        name: dto.name.trim(),
        schedule: dto.schedule.trim().replace(/\s+/g, ' '),
        command: dto.command.trim(),
        enabled: dto.enabled ?? true,
        timeoutSec: dto.timeoutSec ?? 1800,
      },
    });
    return this.view(t);
  }

  async update(id: string, dto: { name?: string; schedule?: string; command?: string; enabled?: boolean; timeoutSec?: number }) {
    const existing = await this.prisma.scheduledTask.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Tarefa não encontrada');
    if (dto.schedule && !parseCron(dto.schedule)) throw new BadRequestException('Agendamento inválido — use 5 campos, ex.: 0 3 * * *.');
    const t = await this.prisma.scheduledTask.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        schedule: dto.schedule?.trim().replace(/\s+/g, ' '),
        command: dto.command?.trim(),
        enabled: dto.enabled,
        timeoutSec: dto.timeoutSec,
      },
    });
    return this.view(t);
  }

  async remove(id: string) {
    await this.prisma.scheduledTask.delete({ where: { id } }).catch(() => {
      throw new NotFoundException('Tarefa não encontrada');
    });
    return { ok: true };
  }

  /** "Rodar agora": dispara em segundo plano; a tela acompanha pelo lastStatus. */
  async runNow(id: string) {
    const t = await this.prisma.scheduledTask.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Tarefa não encontrada');
    if (this.running.has(id)) throw new BadRequestException('Esta tarefa já está rodando.');
    void this.execute(id);
    return { started: true };
  }

  @Cron('* * * * *')
  async tick() {
    const now = new Date();
    const tasks = await this.prisma.scheduledTask.findMany({ where: { enabled: true }, select: { id: true, schedule: true } });
    for (const t of tasks) {
      const spec = parseCron(t.schedule);
      if (!spec || !cronMatches(spec, now) || this.running.has(t.id)) continue;
      void this.execute(t.id);
    }
  }

  private async execute(id: string) {
    this.running.add(id);
    const started = Date.now();
    try {
      const t = await this.prisma.scheduledTask.findUnique({
        where: { id },
        include: { projectService: { select: { containerName: true, application: { select: { serverId: true } } } } },
      });
      if (!t) return;
      await this.prisma.scheduledTask.update({ where: { id }, data: { lastRunAt: new Date(), lastStatus: 'RUNNING' } });
      const { options } = await this.servers.getServerWithConnectOptions(t.projectService.application.serverId);
      const r = await this.ssh.runCommand(
        options,
        `sudo docker exec ${t.projectService.containerName} sh -c ${shellSingleQuote(t.command)} 2>&1`,
        t.timeoutSec * 1000,
      );
      const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.ok ? '' : r.message ? `\n${r.message}` : ''}`;
      await this.prisma.scheduledTask.update({
        where: { id },
        data: {
          lastStatus: r.ok ? 'SUCCESS' : 'ERROR',
          lastExitCode: r.code ?? null,
          lastDurationMs: Date.now() - started,
          lastOutput: output.slice(-OUTPUT_TAIL),
        },
      });
    } catch (err) {
      await this.prisma.scheduledTask
        .update({
          where: { id },
          data: { lastStatus: 'ERROR', lastDurationMs: Date.now() - started, lastOutput: (err instanceof Error ? err.message : String(err)).slice(0, OUTPUT_TAIL) },
        })
        .catch(() => undefined);
      this.logger.warn(`tarefa ${id} falhou: ${err instanceof Error ? err.message : err}`);
    } finally {
      this.running.delete(id);
    }
  }
}

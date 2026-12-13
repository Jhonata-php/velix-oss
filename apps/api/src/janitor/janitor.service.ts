import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { ServersService } from '../servers/servers.service';
import { SshService } from '../ssh/ssh.service';
import { APPS_ROOT, RESERVED_PROJECT_SLUGS } from '../applications/applications.util';
import {
  isSafeVolumeName,
  orphanDirs,
  isProtectedVolume,
  parseSystemDf,
  reclaimedSpace,
  diskOverThreshold,
  imagePruneCommand,
  buildCachePruneCommand,
  systemCleanupCommand,
  ensureLogRotationCommand,
  DISK_USAGE_COMMAND,
  parseDiskUsage,
  formatBytes,
} from './janitor.util';

type Trigger = 'scheduled' | 'manual' | 'disk-pressure';

interface ServerResult {
  serverId: string;
  serverName: string;
  imagesReclaimed: string;
  buildCacheReclaimed: string;
  orphanDirs: string[];
  orphanVolumes: string[];
  /** Logs de container acima do limite que foram zerados. */
  logsTruncated?: number;
  logRotation?: 'created' | 'exists';
  /** Disco da raiz antes/depois (bytes) — o que a tela mostra como "liberado". */
  diskBefore?: { used: number; size: number } | null;
  diskAfter?: { used: number; size: number } | null;
  freed?: string;
  error?: string;
}

interface LastRun {
  at: string;
  trigger: Trigger;
  perServer: ServerResult[];
}

const DISK_THRESHOLD = 85;
const DISK_PRUNE_COOLDOWN_MS = 30 * 60_000;

/**
 * Faxineiro de disco. O Velix só limpava na remoção de um app; imagens
 * dangling de rebuild de deploy Git, cache de build e pastas/volumes órfãos
 * acumulavam sem parar até o disco encher (o único aviso era o alerta a 90%).
 *
 * Duas rotinas: a agendada (configurável, com toggle) faz a faxina completa;
 * a válvula de disco (fixa, 10 em 10 min) faz só o prune seguro quando o
 * disco passa de 85%.
 *
 * Nunca roda `container prune`, `network prune` nem `volume prune` genérico
 * — cada um desses mata recurso de um app parado de propósito. Imagem sem
 * uso sai com `image prune -a` (não só as dangling): o Velix para app com
 * `compose stop`, o container parado continua referenciando a imagem, então
 * `-a` só leva imagem que nenhum container (nem parado) usa — versão antiga
 * de app atualizado, imagem de app removido. Volume idem: só sai quando
 * NENHUM container (nem parado) o referencia.
 */
@Injectable()
export class JanitorService {
  private readonly logger = new Logger(JanitorService.name);
  private lastRun: LastRun | null = null;
  private readonly lastDiskPrune = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly servers: ServersService,
    private readonly ssh: SshService,
  ) {}

  /** Linha única (id "default") — criada com os padrões na primeira leitura,
   * mesmo padrão de BackupService.getSettings. */
  async getSettings() {
    const existing = await this.prisma.janitorSettings.findUnique({ where: { id: 'default' } });
    if (existing) return existing;
    return this.prisma.janitorSettings.create({ data: { id: 'default' } });
  }

  async updateSettings(dto: { enabled?: boolean; scheduledAt?: string }) {
    return this.prisma.janitorSettings.upsert({
      where: { id: 'default' },
      create: { id: 'default', enabled: dto.enabled ?? true, scheduledAt: dto.scheduledAt ?? '04:00' },
      update: { enabled: dto.enabled, scheduledAt: dto.scheduledAt },
    });
  }

  async info() {
    const s = await this.getSettings();
    return { enabled: s.enabled, scheduledAt: s.scheduledAt, lastRun: this.lastRun ?? (s.lastRunJson as unknown as LastRun | null) };
  }

  @Cron('0 * * * *')
  async scheduled() {
    const s = await this.getSettings();
    if (!s.enabled) return;
    const hour = new Date().getHours().toString().padStart(2, '0');
    if (!s.scheduledAt.startsWith(`${hour}:`)) return;
    await this.run('scheduled');
  }

  async run(trigger: Exclude<Trigger, 'disk-pressure'>): Promise<LastRun> {
    const servers = await this.prisma.server.findMany({
      where: { dockerInstalled: true },
      select: { id: true, name: true },
    });
    const perServer: ServerResult[] = [];
    for (const srv of servers) {
      try {
        perServer.push(await this.cleanServer(srv.id, srv.name));
      } catch (err) {
        perServer.push({
          serverId: srv.id,
          serverName: srv.name,
          imagesReclaimed: '',
          buildCacheReclaimed: '',
          orphanDirs: [],
          orphanVolumes: [],
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.lastRun = { at: new Date().toISOString(), trigger, perServer };
    // Persistido pra "Última limpeza" não sumir a cada reinício/atualização.
    const lastRunJson = this.lastRun as unknown as object;
    await this.prisma.janitorSettings
      .upsert({ where: { id: 'default' }, create: { id: 'default', lastRunJson }, update: { lastRunJson } })
      .catch((err) => this.logger.warn(`Não consegui gravar o resultado da faxina: ${err instanceof Error ? err.message : err}`));
    return this.lastRun;
  }

  private async cleanServer(serverId: string, serverName: string): Promise<ServerResult> {
    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const sh = (cmd: string, ms = 60_000) => this.ssh.runCommand(options, cmd, ms);
    const diskBefore = parseDiskUsage((await sh(DISK_USAGE_COMMAND, 15_000)).stdout ?? '');

    // Deploy em andamento neste servidor: a imagem recém-baixada ainda não
    // tem container — `-a` a levaria embora no meio do deploy. Nesse caso
    // fica só no prune das dangling, e a próxima faxina pega o resto.
    const deploying = await this.prisma.projectService.count({
      where: { status: 'DEPLOYING', application: { serverId } },
    });
    const img = await sh(imagePruneCommand(deploying === 0), 180_000);
    // Antes a falha era engolida e a tela mostrava "0B" como se tivesse limpado.
    if (!img.ok) throw new Error(`docker image prune falhou: ${img.stderr || img.message || img.stdout}`);
    const cache = await sh(buildCachePruneCommand(), 180_000);

    // Diretórios órfãos: pasta em /opt/velix/apps sem Application no banco.
    const known = await this.knownSlugs(serverId);
    const ls = await sh(`sudo ls -1 ${APPS_ROOT} 2>/dev/null || true`, 15_000);
    const removedDirs: string[] = [];
    for (const slug of orphanDirs(ls.stdout, known)) {
      const stat = await sh(`sudo stat -c %Y ${APPS_ROOT}/${slug} 2>/dev/null || echo 0`, 15_000);
      const mtimeMs = Number(stat.stdout.trim()) * 1000;
      if (Date.now() - mtimeMs < 3600_000) continue; // pode ser deploy em andamento
      await sh(`cd ${APPS_ROOT}/${slug} && sudo docker compose -p ${slug} down -v || true`, 120_000);
      await sh(`sudo rm -rf ${APPS_ROOT}/${slug}`, 30_000);
      removedDirs.push(slug);
    }

    // Volumes que nenhum container (nem parado) usa — `dangling=true` é
    // exatamente esse critério, numa chamada só em vez de um `docker ps` por
    // volume. Não usa `volume prune`: desde o Docker 23 ele só apaga volume
    // ANÔNIMO, e o órfão comum aqui é nomeado.
    const vols = await sh('sudo docker volume ls -q --filter dangling=true', 20_000);
    if (!vols.ok) throw new Error(`docker volume ls falhou: ${vols.stderr || vols.message}`);
    const removedVols: string[] = [];
    for (const name of vols.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
      // Volume de projeto que ainda existe no Velix fica — mesmo sem container
      // (deploy que falhou no meio, `compose down` à mão): são os dados dele.
      if (!isSafeVolumeName(name) || isProtectedVolume(name, known)) continue;
      const rm = await sh(`sudo docker volume rm ${name}`, 30_000);
      if (rm.ok) removedVols.push(name);
    }

    // Fora do Docker: logs de container gigantes, journal, cache de pacotes.
    const sys = await sh(systemCleanupCommand(), 180_000);
    const logsTruncated = Number(sys.stdout.match(/logs-truncated=(\d+)/)?.[1] ?? 0);
    const rot = await sh(ensureLogRotationCommand(), 15_000);
    const logRotation = rot.stdout.includes('log-rotation=created') ? 'created' : 'exists';

    const diskAfter = parseDiskUsage((await sh(DISK_USAGE_COMMAND, 15_000)).stdout ?? '');
    const freedBytes = diskBefore && diskAfter ? diskBefore.used - diskAfter.used : 0;

    const result: ServerResult = {
      serverId,
      serverName,
      imagesReclaimed: reclaimedSpace(img.stdout),
      buildCacheReclaimed: reclaimedSpace(cache.stdout),
      orphanDirs: removedDirs,
      orphanVolumes: removedVols,
      logsTruncated,
      logRotation,
      diskBefore,
      diskAfter,
      freed: formatBytes(Math.max(0, freedBytes)),
    };
    this.logger.log(
      `Faxina em ${serverName}: imagens ${result.imagesReclaimed || '0B'}, cache ${result.buildCacheReclaimed || '0B'}, ` +
        `${removedDirs.length} pasta(s) órfã(s), ${removedVols.length} volume(s), ${logsTruncated} log(s) zerado(s) — liberado ${result.freed}`,
    );
    return result;
  }

  /** Slugs que pertencem ao Velix neste servidor: projetos dele, os
   * preparados aqui como standby de outro servidor e os nomes reservados. */
  private async knownSlugs(serverId: string): Promise<Set<string>> {
    const known = new Set<string>(RESERVED_PROJECT_SLUGS);
    const apps = await this.prisma.application.findMany({ where: { serverId }, select: { slug: true } });
    for (const a of apps) known.add(a.slug);
    // Standby de replicação: as pastas das apps preparadas aqui pertencem ao
    // PRIMÁRIO no banco. Sem isto a faxina das 04:00 dava `down -v` + `rm -rf`
    // nelas toda noite e o standby nunca estava pronto na hora do failover.
    const mirrorsHere = await this.prisma.serverMirror.findMany({ where: { targetServerId: serverId }, select: { sourceServerId: true } });
    if (mirrorsHere.length > 0) {
      const standbyApps = await this.prisma.application.findMany({
        where: { serverId: { in: mirrorsHere.map((m) => m.sourceServerId) } },
        select: { slug: true },
      });
      for (const a of standbyApps) known.add(a.slug);
    }
    return known;
  }

  /** Quanto o Docker ocupa neste servidor e quanto dá pra liberar, por tipo —
   * mais o que a limpeza manual removeria (volumes e containers soltos). */
  async usage(serverId: string) {
    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const sh = (cmd: string, ms = 60_000) => this.ssh.runCommand(options, cmd, ms);
    const known = await this.knownSlugs(serverId);
    const [df, vols, stopped, disk] = await Promise.all([
      sh("sudo docker system df --format '{{json .}}'", 60_000),
      sh('sudo docker volume ls -q --filter dangling=true', 20_000),
      sh(`sudo docker ps -a --filter status=exited --filter status=created --format '{{.ID}}|{{.Names}}|{{.Label "com.docker.compose.project"}}'`, 20_000),
      sh(DISK_USAGE_COMMAND, 15_000),
    ]);
    if (!df.ok) throw new Error(`Não foi possível consultar o Docker: ${df.stderr || df.message}`);
    const volumes = vols.stdout.split('\n').map((l) => l.trim()).filter((n) => n && isSafeVolumeName(n));
    const containers = stopped.stdout
      .split('\n')
      .map((l) => l.trim().split('|'))
      .filter((p) => p.length >= 2 && p[0]);
    return {
      disk: parseDiskUsage(disk.stdout ?? ''),
      rows: parseSystemDf(df.stdout),
      looseVolumes: volumes.filter((n) => !isProtectedVolume(n, known)),
      protectedVolumes: volumes.filter((n) => isProtectedVolume(n, known)).length,
      looseContainers: containers
        // nunca os do próprio Velix (painel, API, Traefik, banco do painel)
        .filter((p) => !p[1].startsWith('velix') && !known.has(p[2] ?? '') && !isProtectedVolume(p[1], known))
        .map((p) => p[1]),
    };
  }

  /**
   * Limpeza escolhida na tela do servidor. Tudo que pertence a um projeto do
   * Velix fica (containers parados de propósito, volumes com dados); o resto
   * sai: imagens sem uso, cache de build, volumes e containers soltos (de
   * coisas instaladas por fora ou de projetos apagados).
   */
  async cleanSelected(serverId: string, opts: { images?: boolean; buildCache?: boolean; volumes?: boolean; containers?: boolean }) {
    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const sh = (cmd: string, ms = 60_000) => this.ssh.runCommand(options, cmd, ms);
    const before = parseDiskUsage((await sh(DISK_USAGE_COMMAND, 15_000)).stdout ?? '');
    const usage = await this.usage(serverId);
    const done: string[] = [];

    if (opts.containers && usage.looseContainers.length) {
      let n = 0;
      for (const name of usage.looseContainers) {
        if (!isSafeVolumeName(name)) continue;
        if ((await sh(`sudo docker rm ${name}`, 30_000)).ok) n++;
      }
      done.push(`${n} container(s) parado(s) removido(s)`);
    }
    if (opts.images) {
      const deploying = await this.prisma.projectService.count({ where: { status: 'DEPLOYING', application: { serverId } } });
      const img = await sh(imagePruneCommand(deploying === 0), 180_000);
      if (!img.ok) throw new Error(`Falha ao limpar imagens: ${img.stderr || img.message}`);
      done.push(`imagens: ${reclaimedSpace(img.stdout) || '0B'}`);
    }
    if (opts.buildCache) {
      const cache = await sh('sudo docker builder prune -a -f', 180_000);
      done.push(`cache de build: ${reclaimedSpace(cache.stdout) || '0B'}`);
    }
    if (opts.volumes && usage.looseVolumes.length) {
      // Recalcula: remover containers acima pode ter soltado mais volumes.
      const fresh = await this.usage(serverId);
      let n = 0;
      for (const name of fresh.looseVolumes) {
        if ((await sh(`sudo docker volume rm ${name}`, 30_000)).ok) n++;
      }
      done.push(`${n} volume(s) sem uso removido(s)`);
    }

    const after = parseDiskUsage((await sh(DISK_USAGE_COMMAND, 15_000)).stdout ?? '');
    const freed = before && after ? formatBytes(Math.max(0, before.used - after.used)) : '0B';
    this.logger.log(`Limpeza manual: ${done.join(', ')} — liberado ${freed}`);
    return { done, freed, disk: after, usage: await this.usage(serverId) };
  }

  /**
   * Teto do cache de build: de 30 em 30 min, em todo servidor com Docker, mantém no máximo ~10 GB de cache.
   * Sem isto, cada atualização do painel e cada deploy deixava mais cache e nada tirava (chegou a 100 GB).
   * Barato: se já está abaixo do teto, o prune não faz nada.
   */
  @Cron('*/30 * * * *')
  async capBuildCache() {
    const servers = await this.prisma.server.findMany({ where: { dockerInstalled: true }, select: { id: true, name: true } });
    for (const srv of servers) {
      try {
        const { options } = await this.servers.getServerWithConnectOptions(srv.id);
        const r = await this.ssh.runCommand(options, buildCachePruneCommand(), 180_000);
        const freed = reclaimedSpace(r.stdout);
        if (freed && freed !== '0B') this.logger.log(`Cache de build de ${srv.name} reduzido: ${freed} liberados`);
      } catch (err) {
        this.logger.warn(`Teto do cache de build em ${srv.name} falhou: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  @Cron('*/10 * * * *')
  async diskPressure() {
    const servers = await this.prisma.server.findMany({
      where: { dockerInstalled: true },
      select: { id: true, name: true, metrics: true },
    });
    for (const srv of servers) {
      const metrics = srv.metrics as { diskPercent?: string } | null;
      if (!diskOverThreshold(metrics?.diskPercent, DISK_THRESHOLD)) continue;
      if (Date.now() - (this.lastDiskPrune.get(srv.id) ?? 0) < DISK_PRUNE_COOLDOWN_MS) continue;
      this.lastDiskPrune.set(srv.id, Date.now());
      try {
        const { options } = await this.servers.getServerWithConnectOptions(srv.id);
        this.logger.warn(`Disco de ${srv.name} acima de ${DISK_THRESHOLD}% — prune de emergência`);
        const deploying = await this.prisma.projectService.count({
          where: { status: 'DEPLOYING', application: { serverId: srv.id } },
        });
        await this.ssh.runCommand(options, imagePruneCommand(deploying === 0), 180_000);
        await this.ssh.runCommand(options, 'sudo docker builder prune -f --all', 180_000); // emergência: tudo
        await this.ssh.runCommand(options, systemCleanupCommand(), 180_000);
      } catch (err) {
        this.logger.warn(`Prune de emergência em ${srv.name} falhou: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
}

import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Server } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { PushService } from '../push/push.service';
import { appDir } from '../applications/applications.util';
import { quietContainers, releaseQuiet } from '../monitoring/quiet-containers';
import { REPL_LIVE_ROOT, TM_SCRIPT_PATH } from './repl-paths';
import { ReplicationService, isDatabaseImage } from './replication.service';
import { normalizeRetention, RETENTION_LIMITS, type RetentionPolicy } from './replication-daemon.template';
import {
  renderTmScript,
  parseTmList,
  pickOtherPoint,
  snapDate,
  pointTier,
  validPoint,
  engineOf,
  buildSandboxRun,
  probeScript,
  queryScript,
  sandboxId,
  shq,
  SANDBOX_PREFIX,
  type InspectInfo,
  type DbEngine,
} from './time-machine.util';
import { downsample, lagNow } from './replication-health.util';

type LogFn = (s: string) => void;

/** Duração permitida pra uma cópia isolada ficar de pé. */
export const SANDBOX_TTL_MIN = [30, 120, 480, 1440] as const;
const MAX_SANDBOXES_PER_SERVER = 3;
const HEALTH_WINDOW_MS = 6 * 3_600_000;

export interface SandboxView {
  id: string;
  container: string;
  service: string;
  point: string;
  at: string | null;
  expiresAt: string | null;
  state: string;
  engine: DbEngine;
}

/**
 * Máquina do tempo + cópia conferida + saúde da replicação (ver
 * time-machine.util e replication-health.util). Mexe só em `@sandbox`,
 * `@undo` e — na restauração, com o estado atual guardado antes — em
 * `@live/<projeto>` do servidor onde o projeto roda (marca `.own-`).
 */
@Injectable()
export class TimeMachineService {
  private readonly logger = new Logger(TimeMachineService.name);
  /** Hash do script já gravado em cada servidor — não regrava a cada clique. */
  private readonly scriptAt = new Map<string, string>();
  private verifying = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly replication: ReplicationService,
    @Optional() private readonly push?: PushService,
  ) {}

  // ---- contexto -----------------------------------------------------------

  private async appCtx(applicationId: string) {
    const app = await this.prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        id: true,
        name: true,
        slug: true,
        serverId: true,
        services: { select: { name: true, image: true, containerName: true, replicationEnabled: true } },
      },
    });
    if (!app) throw new NotFoundException('Projeto não encontrado');
    const server = await this.prisma.server.findUnique({ where: { id: app.serverId } });
    if (!server) throw new NotFoundException('Servidor do projeto não encontrado');
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: app.serverId }, include: { targetServer: true } });
    const databases = app.services.filter((s) => s.replicationEnabled && isDatabaseImage(s.image));
    return { app, server, mirror, databases, opts: this.replication.toConnectOptions(server) };
  }

  private async ensureScript(serverId: string, opts: SshConnectOptions): Promise<void> {
    const body = renderTmScript();
    const hash = createHash('sha256').update(body).digest('hex');
    if (this.scriptAt.get(serverId) === hash) return;
    const w = await this.ssh.writeRemoteFile(opts, TM_SCRIPT_PATH, body, '755');
    if (!w.ok) throw new BadRequestException(`Não consegui preparar o servidor: ${w.message}`);
    this.scriptAt.set(serverId, hash);
  }

  private async tm(serverId: string, opts: SshConnectOptions, args: string, timeoutMs = 60_000) {
    await this.ensureScript(serverId, opts);
    return this.ssh.runCommand(opts, `sudo bash ${TM_SCRIPT_PATH} ${args}`, timeoutMs);
  }

  private async sandboxes(opts: SshConnectOptions, sub?: string): Promise<SandboxView[]> {
    const filter = sub ? `--filter ${shq(`label=velix.tm.sub=${sub}`)}` : '--filter label=velix.tm';
    const r = await this.ssh.runCommand(
      opts,
      `sudo docker ps -a ${filter} --format '{{.Names}}|{{.Label "velix.tm.expires"}}|{{.Label "velix.tm.point"}}|{{.Label "velix.tm.service"}}|{{.State}}|{{.Image}}'`,
      20_000,
    );
    if (!r.ok) return [];
    return r.stdout
      .split('\n')
      .map((l) => l.trim().split('|'))
      .filter((p) => p.length >= 6 && p[0].startsWith(SANDBOX_PREFIX) && !p[0].startsWith(`${SANDBOX_PREFIX}verify-`))
      .map(([name, exp, point, service, state, image]) => {
        const ts = point.replace(/^(undo|recv)-/, '');
        const e = Number(exp);
        return {
          id: name.slice(SANDBOX_PREFIX.length),
          container: name,
          service,
          point,
          at: snapDate(ts)?.toISOString() ?? null,
          expiresAt: Number.isFinite(e) && e > 0 ? new Date(e * 1000).toISOString() : null,
          state,
          engine: engineOf(image),
        };
      });
  }

  private policyOf(mirror: { keepMinutes: number; keepHours: number; keepDays: number } | null): RetentionPolicy {
    return normalizeRetention(mirror ? { minutes: mirror.keepMinutes, hours: mirror.keepHours, days: mirror.keepDays } : null);
  }

  // ---- linha do tempo -----------------------------------------------------

  async timeline(applicationId: string) {
    const { app, server, mirror, databases, opts } = await this.appCtx(applicationId);
    const keep = this.policyOf(mirror);
    const r = await this.tm(server.id, opts, `list ${shq(app.slug)}`, 30_000).catch(() => null);
    if (!r?.ok) throw new BadRequestException(`Não consegui ler os pontos em ${server.name}: ${(r?.stderr || r?.message || 'sem resposta').trim()}`);
    const list = parseTmList(r.stdout);
    const now = Date.now();
    const checks = await this.latestChecks([app.id]);
    return {
      app: { id: app.id, name: app.name, slug: app.slug },
      server: { id: server.id, name: server.name },
      copyServer: mirror ? { id: mirror.targetServerId, name: mirror.targetServer.name } : null,
      /** false = este servidor não é o dono agora (cercado, ou o projeto mudou e o cadastro ainda não). */
      own: list.own,
      keep,
      points: list.snapshots.map((ts) => ({ ts, at: snapDate(ts)!.toISOString(), tier: pointTier(ts, now, keep) })),
      undo: list.undo.map((ts) => ({ ts, at: snapDate(ts)!.toISOString() })),
      sandboxes: await this.sandboxes(opts, app.slug),
      databases: databases.map((d) => ({
        name: d.name,
        engine: engineOf(d.image),
        lastCheck: checks.find((c) => c.serviceName === d.name) ?? null,
      })),
    };
  }

  // ---- cópia isolada ------------------------------------------------------

  async openSandbox(applicationId: string, dto: { point?: unknown; service?: unknown; ttlMin?: unknown }) {
    const point = String(dto.point ?? '');
    const service = String(dto.service ?? '');
    const ttl = SANDBOX_TTL_MIN.includes(Number(dto.ttlMin) as (typeof SANDBOX_TTL_MIN)[number]) ? Number(dto.ttlMin) : 120;
    if (!validPoint(point)) throw new BadRequestException('Ponto inválido.');
    const { app, server, databases, opts } = await this.appCtx(applicationId);
    const db = databases.find((d) => d.name === service);
    if (!db) throw new BadRequestException('Escolha um banco protegido deste projeto.');
    const open = await this.sandboxes(opts);
    if (open.length >= MAX_SANDBOXES_PER_SERVER) {
      throw new BadRequestException(`Já há ${open.length} cópias abertas em ${server.name} — encerre uma antes (cada uma usa memória e CPU do servidor).`);
    }
    const id = sandboxId(app.slug, point, randomBytes(3).toString('hex'));
    const r = await this.startCopy({ serverId: server.id, opts, sub: app.slug, point, id, container: db.containerName, service, image: db.image, ttlMin: ttl, waitSec: 150 });
    if (!r.started) throw new BadRequestException(r.detail);
    return { id, container: `${SANDBOX_PREFIX}${id}`, ready: r.ok, detail: r.detail, expiresAt: new Date(Date.now() + ttl * 60_000).toISOString() };
  }

  /**
   * Clona o ponto, sobe o banco nele (sem rede) e espera responder. Usado pela
   * cópia de consulta e pela verificação diária. `started=false` = nada ficou
   * de pé (o clone já foi apagado).
   */
  private async startCopy(o: {
    serverId: string;
    opts: SshConnectOptions;
    sub: string;
    point: string;
    id: string;
    container: string;
    service: string;
    image: string;
    ttlMin: number;
    waitSec: number;
  }): Promise<{ started: boolean; ok: boolean; detail: string }> {
    const { opts } = o;
    const name = `${SANDBOX_PREFIX}${o.id}`;
    const drop = () => this.tm(o.serverId, opts, `drop ${shq(o.id)}`, 60_000).catch(() => undefined);
    const ins = await this.ssh.runCommand(opts, `sudo docker inspect ${shq(o.container)}`, 20_000);
    let inspect: InspectInfo | undefined;
    try {
      inspect = (JSON.parse(ins.stdout) as InspectInfo[])[0];
    } catch {
      inspect = undefined;
    }
    if (!ins.ok || !inspect) return { started: false, ok: false, detail: `o container ${o.container} não existe neste servidor (preparo da cópia pendente?)` };
    // volumes nomeados do container → pasta de destino (bancos replicados: bind pro @live)
    const volumeDevices: Record<string, string> = {};
    const volNames = (inspect.Mounts ?? []).filter((m) => m.Type === 'volume' && m.Name && /^[A-Za-z0-9_.-]+$/.test(m.Name)).map((m) => m.Name!);
    if (volNames.length) {
      const vi = await this.ssh.runCommand(opts, `sudo docker volume inspect -f '{{.Name}} {{index .Options "device"}}' ${volNames.map(shq).join(' ')}`, 20_000);
      for (const line of vi.stdout.split('\n')) {
        const [vname, dev] = line.trim().split(/\s+/);
        if (vname && dev && dev.startsWith('/')) volumeDevices[vname] = dev;
      }
    }
    const clone = await this.tm(o.serverId, opts, `clone ${shq(o.sub)} ${shq(o.point)} ${shq(o.id)}`, 120_000);
    const cloneLine = clone.stdout.trim().split('\n').pop() ?? '';
    if (!cloneLine.startsWith('OK ')) return { started: false, ok: false, detail: (cloneLine.replace(/^ERRO /, '') || clone.stderr || 'falha ao clonar o ponto').trim() };
    const clonePath = cloneLine.slice(3).trim();
    const envFile = `/tmp/${name}.env`;
    let run: ReturnType<typeof buildSandboxRun>;
    try {
      run = buildSandboxRun({ inspect, id: o.id, sub: o.sub, liveRoot: REPL_LIVE_ROOT, clonePath, expiresAt: Date.now() + o.ttlMin * 60_000, point: o.point, service: o.service, envFile, volumeDevices });
    } catch (e) {
      await drop();
      return { started: false, ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
    if (run.dataMounts === 0) {
      await drop();
      return { started: false, ok: false, detail: `os dados de ${o.service} não estão no armazenamento replicado — não há o que abrir` };
    }
    const w = await this.ssh.writeRemoteFile(opts, envFile, run.env, '600');
    if (!w.ok) {
      await drop();
      return { started: false, ok: false, detail: w.message };
    }
    const up = await this.ssh.runCommand(opts, `sudo ${run.command}; RC=$?; sudo rm -f ${envFile}; exit $RC`, 180_000);
    if (!up.ok) {
      await drop();
      return { started: false, ok: false, detail: `o container não subiu: ${(up.stderr || up.message || '').trim().slice(-300)}` };
    }
    const probe = probeScript(engineOf(o.image));
    const deadline = Date.now() + o.waitSec * 1000;
    let last = '';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      const st = await this.ssh.runCommand(opts, `sudo docker inspect -f '{{.State.Status}}' ${name}`, 15_000).catch(() => null);
      const state = st?.stdout.trim() ?? '';
      if (state && state !== 'running') {
        const logs = await this.ssh.runCommand(opts, `sudo docker logs --tail 6 ${name} 2>&1`, 15_000).catch(() => null);
        await drop();
        return { started: false, ok: false, detail: `o banco parou (${state}): ${(logs?.stdout ?? '').trim().split('\n').slice(-3).join(' | ').slice(0, 400)}` };
      }
      const p = await this.ssh.runCommand(opts, `sudo docker exec ${name} sh -c ${shq(probe)}`, 30_000).catch(() => null);
      last = (p?.stdout || p?.stderr || '').trim().split('\n').pop() ?? '';
      if (p?.ok) return { started: true, ok: true, detail: last || 'subiu e ficou de pé' };
    }
    return { started: true, ok: false, detail: `subiu, mas não respondeu em ${o.waitSec} s${last ? ` (${last.slice(0, 200)})` : ''}` };
  }

  async closeSandbox(applicationId: string, id: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new BadRequestException('Cópia inválida.');
    const { server, opts, app } = await this.appCtx(applicationId);
    const mine = (await this.sandboxes(opts, app.slug)).some((s) => s.id === id);
    if (!mine) throw new NotFoundException('Essa cópia não existe mais.');
    const r = await this.tm(server.id, opts, `drop ${shq(id)}`, 60_000);
    if (!r.stdout.includes('OK')) throw new BadRequestException((r.stdout || r.stderr).trim() || 'Falha ao encerrar a cópia.');
    return { ok: true };
  }

  async query(applicationId: string, id: string, dto: { sql?: unknown; database?: unknown }) {
    const sql = String(dto.sql ?? '').trim();
    if (!sql) throw new BadRequestException('Escreva uma consulta.');
    if (sql.length > 20_000) throw new BadRequestException('Consulta grande demais.');
    const { opts, app } = await this.appCtx(applicationId);
    const sb = (await this.sandboxes(opts, app.slug)).find((s) => s.id === id);
    if (!sb) throw new NotFoundException('Essa cópia não existe mais (o prazo pode ter acabado).');
    if (sb.state !== 'running') throw new BadRequestException('A cópia não está rodando.');
    let script: string;
    try {
      script = queryScript(sb.engine, String(dto.database ?? ''));
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : String(e));
    }
    const b64 = Buffer.from(sql.endsWith(';') ? sql : `${sql};`).toString('base64');
    const t0 = Date.now();
    const r = await this.ssh.runCommand(opts, `echo ${b64} | base64 -d | sudo docker exec -i ${sb.container} sh -c ${shq(script)} 2>&1 | head -c 200000`, 60_000);
    return { ok: r.ok && !/^(ERROR|ERRO)/m.test(r.stdout), output: r.stdout || r.stderr || r.message || '', ms: Date.now() - t0 };
  }

  // ---- restauração (canal /ops, com log ao vivo) ---------------------------

  async restore(applicationId: string, point: string, onLog: LogFn): Promise<{ ok: boolean; error?: string; undo?: string }> {
    if (!validPoint(point)) throw new BadRequestException('Ponto inválido.');
    const { app, server, opts } = await this.appCtx(applicationId);
    if (app.slug === 'velix-postgres' || app.slug === 'velix-system') throw new BadRequestException('O banco do painel não se restaura por aqui.');
    const names = app.services.map((s) => s.containerName).filter(Boolean);
    return this.replication.runExclusive(server.id, async () => {
      const ts = point.replace(/^undo-/, '');
      const when = snapDate(ts);
      onLog(`== Restaurando "${app.name}" em ${server.name} para ${when ? when.toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : point} ==\n`);
      onLog('O estado atual fica guardado antes de qualquer troca — dá pra desfazer pela máquina do tempo.\n\n');
      quietContainers(names, 30 * 60_000);
      try {
        await this.ensureScript(server.id, opts);
        const log = `/tmp/velix-tm-restore-${app.slug}.log`;
        // destacado no servidor: uma queda do SSH/painel não deixa a troca pela metade
        const go = await this.ssh.runCommand(
          opts,
          `sudo rm -f ${log}; sudo setsid nohup bash ${TM_SCRIPT_PATH} restore ${shq(app.slug)} ${shq(point)} ${shq(appDir(app.slug))} > ${log} 2>&1 < /dev/null &`,
          30_000,
        );
        if (!go.ok) return { ok: false, error: `Não consegui iniciar: ${(go.stderr || go.message || '').trim()}` };
        let shown = 0;
        let lastLine = '';
        let undo: string | undefined;
        for (let i = 0; i < 600 && !/^(OK|ERRO)/.test(lastLine); i++) {
          await new Promise((r) => setTimeout(r, 2_000));
          const r = await this.ssh.runCommand(opts, `sudo cat ${log} 2>/dev/null`, 15_000).catch(() => null);
          const lines = (r?.stdout ?? '').split('\n').filter((l) => l.trim());
          for (const l of lines.slice(shown)) {
            if (l.startsWith('UNDO ')) undo = l.slice(5).trim();
            else onLog(`${l}\n`);
          }
          shown = Math.max(shown, lines.length);
          lastLine = lines[lines.length - 1] ?? '';
        }
        if (lastLine.startsWith('OK')) {
          await this.notify(`${app.name} restaurado`, `Voltou para ${when ? when.toISOString().slice(11, 16) + ' UTC' : point}. O estado de antes ficou guardado para desfazer.`);
          return { ok: true, undo };
        }
        const error = lastLine.replace(/^ERRO /, '') || 'sem resposta do servidor em 20 min';
        return { ok: false, error, undo };
      } finally {
        releaseQuiet(names, 90_000);
      }
    });
  }

  // ---- cópia conferida ----------------------------------------------------

  private async latestChecks(appIds?: string[]) {
    const rows = await this.prisma.replicationCheck.findMany({
      where: appIds ? { applicationId: { in: appIds } } : {},
      orderBy: { checkedAt: 'desc' },
      take: 500,
    });
    const seen = new Set<string>();
    const out: typeof rows = [];
    for (const r of rows) {
      const k = `${r.applicationId}/${r.serviceName}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  }

  /** De hora em hora: confere os bancos cuja última verificação passou do prazo (um por vez). */
  @Cron('17 * * * *')
  async verifyDue(): Promise<void> {
    if (this.verifying) return;
    this.verifying = true;
    try {
      const mirrors = await this.prisma.serverMirror.findMany({ where: { promotedAt: null, verifyEveryHours: { gt: 0 } } });
      for (const m of mirrors) {
        const apps = await this.prisma.application.findMany({
          where: { serverId: m.sourceServerId },
          select: { id: true, services: { select: { name: true, image: true, replicationEnabled: true } } },
        });
        const last = await this.latestChecks(apps.map((a) => a.id));
        for (const a of apps) {
          for (const s of a.services.filter((x) => x.replicationEnabled && isDatabaseImage(x.image))) {
            const prev = last.find((c) => c.applicationId === a.id && c.serviceName === s.name);
            if (prev && Date.now() - prev.checkedAt.getTime() < m.verifyEveryHours * 3_600_000) continue;
            await this.verifyOne(a.id, s.name).catch((e) => this.logger.warn(`verificação de ${a.id}/${s.name}: ${e instanceof Error ? e.message : e}`));
          }
        }
      }
    } finally {
      this.verifying = false;
    }
  }

  /** Conferência rodando agora (a auto-correção espera ela terminar). */
  get verifyRunning(): boolean {
    return this.verifying;
  }

  /** Última conferência de cada banco (auto-correção: as que falharam). */
  lastChecks() {
    return this.latestChecks();
  }

  /** Verifica todos os bancos protegidos de um servidor agora (botão na tela). */
  async verifyServer(sourceServerId: string) {
    if (this.verifying) throw new BadRequestException('Já há uma verificação rodando — aguarde ela terminar.');
    this.verifying = true;
    try {
      const apps = await this.prisma.application.findMany({
        where: { serverId: sourceServerId },
        select: { id: true, services: { select: { name: true, image: true, replicationEnabled: true } } },
      });
      const results = [];
      for (const a of apps) {
        for (const s of a.services.filter((x) => x.replicationEnabled && isDatabaseImage(x.image))) {
          results.push(await this.verifyOne(a.id, s.name).catch((e) => ({ ok: false, detail: e instanceof Error ? e.message : String(e) })));
        }
      }
      return { checked: results.length, failed: results.filter((r) => !r.ok).length };
    } finally {
      this.verifying = false;
    }
  }

  /**
   * Sobe o banco da ÚLTIMA cópia recebida no outro nó num container isolado,
   * consulta e apaga tudo. Prova que, se o servidor de origem cair agora, o
   * banco do outro lado abre.
   */
  async verifyOne(applicationId: string, serviceName: string, opts: { avoid?: string } = {}): Promise<{ ok: boolean; detail: string; snapshot: string }> {
    const { app, server, mirror } = await this.appCtx(applicationId);
    if (!mirror || mirror.promotedAt) throw new BadRequestException('Este projeto não tem cópia em outro servidor.');
    const svc = app.services.find((s) => s.name === serviceName);
    if (!svc) throw new NotFoundException('Serviço não encontrado');
    const target: Server = mirror.targetServer;
    const topts = this.replication.toConnectOptions(target);
    const t0 = Date.now();
    let snapshot = '';
    const record = async (ok: boolean, detail: string) => {
      await this.prisma.replicationCheck.create({
        data: { applicationId, serviceName, sourceServerId: server.id, targetServerId: target.id, snapshot, ok, detail: detail.slice(0, 500), durationMs: Date.now() - t0 },
      });
      const old = await this.prisma.replicationCheck.findMany({ where: { applicationId, serviceName }, orderBy: { checkedAt: 'desc' }, skip: 30, select: { id: true } });
      if (old.length) await this.prisma.replicationCheck.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
      // o aviso de falha sai pelos alertas (canais + celular, com "resolvido" quando voltar)
      return { ok, detail, snapshot };
    };
    const list = await this.tm(target.id, topts, `list ${shq(app.slug)}`, 30_000).catch(() => null);
    if (!list?.ok) return record(false, `${target.name} não respondeu por SSH`);
    // auto-correção: tenta com outro ponto que não o que acabou de falhar
    const recv = pickOtherPoint(parseTmList(list.stdout).received, opts.avoid ?? null);
    if (!recv) return record(false, `nenhuma cópia recebida em ${target.name} ainda`);
    snapshot = recv;
    const id = `verify-${app.slug.slice(0, 30)}-${randomBytes(3).toString('hex')}`;
    try {
      const r = await this.startCopy({
        serverId: target.id,
        opts: topts,
        sub: app.slug,
        point: `recv-${recv}`,
        id,
        container: svc.containerName,
        service: serviceName,
        image: svc.image,
        ttlMin: 30,
        waitSec: 180,
      });
      const age = snapDate(recv);
      const ago = age ? ` (cópia de ${Math.max(0, Math.round((Date.now() - age.getTime()) / 60_000))} min atrás)` : '';
      return record(r.ok, r.ok ? `${r.detail}${ago}` : r.detail);
    } finally {
      await this.tm(target.id, topts, `drop ${shq(id)}`, 60_000).catch(() => undefined);
    }
  }

  // ---- limpeza ------------------------------------------------------------

  /** Cópias vencidas (o ciclo também limpa no servidor; isto cobre nó sem ciclo e versões antigas). */
  @Cron('*/5 * * * *')
  async gcSandboxes(): Promise<void> {
    const mirrors = await this.prisma.serverMirror.findMany({ include: { sourceServer: true, targetServer: true } });
    const servers = new Map<string, Server>();
    for (const m of mirrors) for (const s of [m.sourceServer, m.targetServer]) if (s) servers.set(s.id, s);
    for (const s of servers.values()) {
      try {
        const opts = this.replication.toConnectOptions(s);
        const all = await this.sandboxes(opts);
        for (const sb of all) {
          if (sb.expiresAt && new Date(sb.expiresAt).getTime() > Date.now()) continue;
          await this.tm(s.id, opts, `drop ${shq(sb.id)}`, 60_000);
          this.logger.log(`Cópia isolada ${sb.container} em ${s.name} venceu e foi apagada.`);
        }
      } catch {
        // servidor fora do ar: tenta na próxima
      }
    }
  }

  // ---- saúde --------------------------------------------------------------

  async health() {
    const mirrors = await this.prisma.serverMirror.findMany({ include: { sourceServer: true, targetServer: true }, orderBy: { createdAt: 'asc' } });
    const now = Date.now();
    const since = new Date(now - HEALTH_WINDOW_MS);
    const samples = await this.prisma.replicationSample.findMany({ where: { at: { gte: since } }, orderBy: { at: 'asc' } });
    const checks = await this.latestChecks();
    const out = [];
    for (const m of mirrors) {
      const apps = await this.prisma.application.findMany({
        where: { serverId: m.sourceServerId },
        select: { id: true, name: true, slug: true, services: { select: { name: true, image: true, replicationEnabled: true } } },
        orderBy: { name: 'asc' },
      });
      const mine = samples.filter((s) => s.sourceServerId === m.sourceServerId);
      const subs = new Set(mine.map((s) => s.sub));
      for (const a of apps) if (a.services.some((s) => s.replicationEnabled)) subs.add(a.slug);
      const rows = [];
      for (const sub of subs) {
        const series = mine.filter((s) => s.sub === sub);
        const last = series[series.length - 1] ?? (await this.prisma.replicationSample.findFirst({ where: { sourceServerId: m.sourceServerId, sub }, orderBy: { at: 'desc' } }));
        const app = apps.find((a) => a.slug === sub);
        const hour = series.filter((s) => s.at.getTime() > now - 3_600_000);
        rows.push({
          sub,
          applicationId: app?.id ?? null,
          name: app?.name ?? (sub === 'velix-postgres' ? 'Banco do painel' : sub),
          lagSec: lagNow(last ?? null, now),
          lastCycleAt: last?.at.toISOString() ?? null,
          lastBytes: last ? Number(last.bytes) : null,
          lastSecs: last?.secs ?? null,
          lastKind: last?.kind ?? null,
          lastOk: last?.ok ?? null,
          bytesLastHour: hour.reduce((n, s) => n + Number(s.bytes), 0),
          cyclesLastHour: hour.length,
          failuresLastHour: hour.filter((s) => !s.ok).length,
          series: downsample(series, 72, since.getTime(), now),
          databases: app
            ? app.services
                .filter((s) => s.replicationEnabled && isDatabaseImage(s.image))
                .map((s) => {
                  const c = checks.find((x) => x.applicationId === app.id && x.serviceName === s.name);
                  return { name: s.name, lastCheck: c ? { ok: c.ok, detail: c.detail, at: c.checkedAt.toISOString(), snapshot: c.snapshot, durationMs: c.durationMs } : null };
                })
            : [],
        });
      }
      rows.sort((a, b) => (b.lagSec ?? -1) - (a.lagSec ?? -1) || a.name.localeCompare(b.name));
      out.push({
        sourceServerId: m.sourceServerId,
        sourceName: m.sourceServer.name,
        targetName: m.targetServer.name,
        promoted: m.promotedAt != null,
        intervalSec: m.snapshotIntervalSec,
        settings: {
          keepMinutes: m.keepMinutes,
          keepHours: m.keepHours,
          keepDays: m.keepDays,
          lagAlertSec: m.lagAlertSec,
          verifyEveryHours: m.verifyEveryHours,
        },
        projects: rows,
      });
    }
    return { mirrors: out, windowHours: HEALTH_WINDOW_MS / 3_600_000, limits: RETENTION_LIMITS };
  }

  async updateSettings(sourceServerId: string, body: Record<string, unknown>) {
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId } });
    if (!mirror) throw new NotFoundException('Este servidor não tem replicação configurada.');
    const keep = normalizeRetention({
      minutes: (body.keepMinutes as number) ?? mirror.keepMinutes,
      hours: (body.keepHours as number) ?? mirror.keepHours,
      days: (body.keepDays as number) ?? mirror.keepDays,
    });
    const int = (v: unknown, lo: number, hi: number, d: number) => {
      if (v === undefined) return d;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < lo || n > hi) throw new BadRequestException(`Valor fora do intervalo (${lo}–${hi}).`);
      return n;
    };
    const lagAlertSec = int(body.lagAlertSec, 0, 86_400, mirror.lagAlertSec);
    const verifyEveryHours = int(body.verifyEveryHours, 0, 168, mirror.verifyEveryHours);
    await this.prisma.serverMirror.update({
      where: { sourceServerId },
      data: { keepMinutes: keep.minutes, keepHours: keep.hours, keepDays: keep.days, lagAlertSec, verifyEveryHours },
    });
    const retentionChanged = keep.minutes !== mirror.keepMinutes || keep.hours !== mirror.keepHours || keep.days !== mirror.keepDays;
    // a poda roda no script de ciclo: regrava com a retenção nova
    if (retentionChanged && !mirror.promotedAt) await this.replication.installDaemon(sourceServerId);
    return { ok: true };
  }

  private async notify(title: string, body: string) {
    await this.push?.sendToAll({ title, body, data: { url: '/cluster', type: 'cluster' } }, 'server').catch(() => undefined);
  }
}


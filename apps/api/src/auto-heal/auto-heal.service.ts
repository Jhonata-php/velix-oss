import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { AutoHealState, Server } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SshService } from '../ssh/ssh.service';
import { buildConnectOptions } from '../ssh/connect-options.util';
import { ReplicationService } from '../replication/replication.service';
import { ReadinessService } from '../replication/readiness.service';
import { PanelStandbyService } from '../replication/panel-standby.service';
import { TimeMachineService } from '../replication/time-machine.service';
import { GitDeployService } from '../applications/git-deploy.service';
import { AlertsService } from '../alerts/alerts.service';
import { formatTime } from '../common/time.util';
import {
  backoffMs,
  composeUpCommand,
  containersProbeCommand,
  CONFIRM_MS,
  decide,
  DEFAULT_SETTINGS,
  expectedContainers,
  missedDeploy,
  parseContainersProbe,
  RULE_INFO,
  RULES,
  sanitizeSettings,
  stoppedContainers,
  type AutoHealSettings,
  type Problem,
  type RuleKey,
} from './auto-heal.util';

const SETTINGS_KEY = 'auto-heal';

/** Problema com o que a regra precisa pra consertar (não vai pro banco). */
type Found = Problem & { data?: Record<string, unknown> };

interface Detected {
  problems: Found[];
  /** Servidores que não deu pra conferir agora — os problemas deles continuam como estão. */
  skipped: Set<string>;
}

interface Rule {
  detect(): Promise<Detected>;
  /** Faz o conserto; devolve o resumo ("subiu de novo pelo compose"). Erro = falhou. */
  fix(p: Found): Promise<string>;
  /** Confere depois do conserto. string = motivo de ainda não estar certo. */
  verify(p: Found): Promise<true | string>;
  /** Trava da própria auto-correção (padrão: o servidor). */
  lock?(p: Found): string;
  /** Detectar no máximo a cada (ex.: git ls-remote a cada 10 min). */
  everyMs?: number;
}

const online = (s: { status: string }) => s.status !== 'OFFLINE' && s.status !== 'ERROR';
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/**
 * Auto-correção: a cada 2 min confere os problemas que o painel já sabe
 * detectar e que têm um conserto seguro e conhecido (ver auto-heal.util),
 * conserta, confere de novo, registra na linha do tempo e avisa. Não toca em
 * nada durante uma troca do cluster, nos primeiros 10 min depois de subir, no
 * painel reserva, nem em servidor com operação de replicação em andamento.
 */
@Injectable()
export class AutoHealService {
  private readonly logger = new Logger(AutoHealService.name);
  private cycling = false;
  /** Consertos rodando agora, por trava (servidor, deploy...). */
  private readonly locks = new Set<string>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly detectedAt = new Map<RuleKey, number>();
  /** Espera entre o conserto e a conferência (os testes zeram). */
  settleMs = 15_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly replication: ReplicationService,
    private readonly readiness: ReadinessService,
    private readonly panelStandby: PanelStandbyService,
    private readonly timeMachine: TimeMachineService,
    private readonly gitDeploy: GitDeployService,
    @Optional() private readonly alerts?: AlertsService,
  ) {}

  // ---- configurações ------------------------------------------------------

  async getSettings(): Promise<AutoHealSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: SETTINGS_KEY } }).catch(() => null);
    if (!row) return DEFAULT_SETTINGS;
    try {
      return sanitizeSettings(JSON.parse(row.value));
    } catch {
      return DEFAULT_SETTINGS;
    }
  }

  async setSettings(body: unknown): Promise<AutoHealSettings> {
    const next = sanitizeSettings(body, await this.getSettings());
    const value = JSON.stringify(next);
    await this.prisma.setting.upsert({ where: { key: SETTINGS_KEY }, create: { key: SETTINGS_KEY, value }, update: { value } });
    // regra desligada (ou tudo desligado): some da lista e o alerta dela fecha
    const off = RULES.filter((r) => !next.enabled || next.rules[r] === 'off');
    if (off.length) await this.prisma.autoHealState.deleteMany({ where: { rule: { in: [...off] } } });
    return next;
  }

  /** Tela: configurações, regras, o que está sendo acompanhado agora e a linha do tempo. */
  async overview(limit = 50) {
    const [settings, problems, events] = await Promise.all([
      this.getSettings(),
      this.prisma.autoHealState.findMany({ orderBy: { firstSeenAt: 'desc' } }),
      this.events(limit),
    ]);
    return { settings, rules: RULES.map((k) => RULE_INFO[k]), problems, events };
  }

  events(limit = 50) {
    return this.prisma.autoHealEvent.findMany({ orderBy: { at: 'desc' }, take: Math.min(Math.max(limit, 1), 200) });
  }

  // ---- ciclo --------------------------------------------------------------

  @Cron('*/2 * * * *')
  async scheduled() {
    await this.cycle().catch((e) => this.logger.warn(`auto-correção: ${msg(e)}`));
  }

  /** Espera os consertos que ainda estão rodando (testes e "conferir agora"). */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  /** Motivo pra não mexer em nada agora (null = pode). */
  private async pausedReason(): Promise<string | null> {
    if (process.env.VELIX_PANEL_STANDBY === 'true') return 'o painel está rodando no servidor reserva';
    if (!(await this.replication.routesSafeNow())) return 'troca do cluster em andamento ou painel acabou de subir';
    return null;
  }

  async cycle(): Promise<void> {
    if (this.cycling) return;
    this.cycling = true;
    try {
      const settings = await this.getSettings();
      if (!settings.enabled) return;
      if (await this.pausedReason()) return;
      for (const rule of RULES) {
        if (settings.rules[rule] === 'off') continue;
        const impl = this.rules[rule];
        const last = this.detectedAt.get(rule) ?? 0;
        if (impl.everyMs && Date.now() - last < impl.everyMs) continue;
        let found: Detected;
        try {
          found = await impl.detect();
        } catch (e) {
          this.logger.warn(`auto-correção (${rule}): não deu pra conferir — ${msg(e)}`);
          continue;
        }
        this.detectedAt.set(rule, Date.now());
        await this.handle(rule, found, settings);
      }
    } finally {
      this.cycling = false;
    }
  }

  private async handle(rule: RuleKey, found: Detected, settings: AutoHealSettings) {
    const now = new Date();
    const states = await this.prisma.autoHealState.findMany({ where: { rule } });
    const seen = new Set(found.problems.map((p) => p.key));
    // sumiu: resolvido (sozinho ou pelo conserto, que já registrou)
    for (const s of states) {
      if (seen.has(s.key) || (s.serverId && found.skipped.has(s.serverId))) continue;
      if (this.isFixing(s.key)) continue;
      await this.prisma.autoHealState.delete({ where: { key: s.key } }).catch(() => undefined);
      if (s.attempts > 0 || s.alert) await this.record(s, 'fixed', 'voltou ao normal', s.attempts);
    }
    for (const p of found.problems) {
      if (this.isFixing(p.key)) continue;
      const prev = states.find((s) => s.key === p.key) ?? null;
      const state =
        prev ??
        (await this.prisma.autoHealState.create({ data: { key: p.key, rule: p.rule, serverId: p.serverId, title: p.title, detail: p.detail, firstSeenAt: now, lastSeenAt: now } }));
      if (prev) await this.prisma.autoHealState.update({ where: { key: p.key }, data: { title: p.title, detail: p.detail, lastSeenAt: now } });
      const d = decide(p, state, { now, settings, busy: this.busy(p) });
      if (d.action === 'fix') {
        this.start(p, state, settings, 'auto');
      } else if (d.action === 'give-up') {
        await this.prisma.autoHealState.update({ where: { key: p.key }, data: { gaveUpAt: now, alert: true, waiting: d.reason } });
        await this.record(p, 'gave-up', `${d.reason}${state.lastError ? ` — ${state.lastError}` : ''}`, state.attempts);
      } else if (d.action === 'notify') {
        const confirmed = now.getTime() - state.firstSeenAt.getTime() >= CONFIRM_MS;
        const openAlert = confirmed && !state.alert;
        await this.prisma.autoHealState.update({ where: { key: p.key }, data: { waiting: d.reason, ...(openAlert ? { alert: true } : {}) } });
        if (openAlert && !state.gaveUpAt) await this.record(p, 'detected', p.detail, state.attempts);
      } else {
        await this.prisma.autoHealState.update({ where: { key: p.key }, data: { waiting: d.reason } });
      }
    }
  }

  private lockOf(p: Found): string {
    return this.rules[p.rule].lock?.(p) ?? p.serverId ?? p.key;
  }

  private busy(p: Found): boolean {
    return (!!p.serverId && this.replication.isBusy(p.serverId)) || this.locks.has(this.lockOf(p)) || this.isFixing(p.key);
  }

  private readonly fixingKeys = new Set<string>();
  private isFixing(key: string) {
    return this.fixingKeys.has(key);
  }

  /** Conserto em segundo plano: um deploy ou o ajuste de um banco não seguram o resto do ciclo. */
  private start(p: Found, state: AutoHealState, settings: AutoHealSettings, trigger: 'auto' | 'manual', userId?: string): Promise<void> {
    const lock = this.lockOf(p);
    this.locks.add(lock);
    this.fixingKeys.add(p.key);
    const run = this.attempt(p, state, settings, trigger, userId)
      .catch((e) => this.logger.warn(`auto-correção ${p.key}: ${msg(e)}`))
      .finally(() => {
        this.locks.delete(lock);
        this.fixingKeys.delete(p.key);
        this.inflight.delete(run);
      });
    this.inflight.add(run);
    return run;
  }

  private async attempt(p: Found, state: AutoHealState, settings: AutoHealSettings, trigger: 'auto' | 'manual', userId?: string) {
    const attempt = state.attempts + 1;
    const startedAt = new Date();
    await this.prisma.autoHealState.update({
      where: { key: p.key },
      data: { attempts: attempt, lastAttemptAt: startedAt, nextAttemptAt: new Date(startedAt.getTime() + backoffMs(attempt)), waiting: 'consertando agora' },
    });
    const impl = this.rules[p.rule];
    let error: string | null = null;
    let summary = '';
    try {
      summary = await impl.fix(p);
      if (this.settleMs) await new Promise((r) => setTimeout(r, this.settleMs));
      const ok = await impl.verify(p);
      if (ok !== true) error = ok;
    } catch (e) {
      error = msg(e);
    }

    if (!error) {
      await this.prisma.autoHealState.delete({ where: { key: p.key } }).catch(() => undefined);
      await this.record(p, 'fixed', summary, attempt, trigger, userId);
      this.logger.log(`Auto-correção: ${p.title} — ${summary}`);
      await this.alerts?.notify({
        fingerprint: `autoheal-fixed:${p.key}`,
        title: `Velix consertou: ${p.title}`,
        body: `${summary} (${formatTime(new Date())}).`,
      });
      return;
    }
    const gaveUp = trigger === 'auto' && attempt >= settings.maxAttempts;
    await this.prisma.autoHealState.update({
      where: { key: p.key },
      data: { lastError: error, waiting: gaveUp ? `desistiu depois de ${attempt} tentativa(s)` : null, ...(gaveUp ? { gaveUpAt: new Date(), alert: true } : {}) },
    });
    await this.record(p, gaveUp ? 'gave-up' : 'failed', error, attempt, trigger, userId);
  }

  private async record(
    p: { rule: string; key: string; serverId: string | null; title: string },
    outcome: 'fixed' | 'failed' | 'gave-up' | 'detected',
    detail: string,
    attempt: number,
    trigger: 'auto' | 'manual' = 'auto',
    userId?: string,
  ) {
    const serverName = p.serverId ? ((await this.prisma.server.findUnique({ where: { id: p.serverId }, select: { name: true } }).catch(() => null))?.name ?? null) : null;
    await this.prisma.autoHealEvent
      .create({ data: { rule: p.rule, key: p.key, serverId: p.serverId, serverName, title: p.title, outcome, detail: detail.slice(0, 500), attempt, trigger, userId: userId ?? null } })
      .catch((e) => this.logger.warn(`registro da auto-correção falhou: ${msg(e)}`));
    // a linha do tempo fica nos últimos 30 dias
    await this.prisma.autoHealEvent.deleteMany({ where: { at: { lt: new Date(Date.now() - 30 * 86_400_000) } } }).catch(() => undefined);
  }

  /**
   * "Consertar agora" na tela: confirmação de quem pediu — vale fora da
   * janela, em "só avisar" e depois de desistir. A trava continua valendo.
   */
  async fixNow(key: string, userId?: string): Promise<{ ok: boolean; error?: string }> {
    const state = await this.prisma.autoHealState.findUnique({ where: { key } });
    if (!state) throw new NotFoundException('Esse problema não está mais aberto.');
    const paused = await this.pausedReason();
    if (paused) throw new BadRequestException(`Agora não: ${paused}.`);
    const rule = state.rule as RuleKey;
    if (!RULES.includes(rule)) throw new NotFoundException('Regra desconhecida.');
    const found = await this.rules[rule].detect();
    const p = found.problems.find((x) => x.key === key);
    if (!p) {
      await this.prisma.autoHealState.delete({ where: { key } }).catch(() => undefined);
      return { ok: true };
    }
    const settings = await this.getSettings();
    const d = decide(p, state, { now: new Date(), settings, busy: this.busy(p), manual: true });
    if (d.action !== 'fix') throw new BadRequestException(`Agora não: ${d.reason}.`);
    await this.start(p, state, settings, 'manual', userId);
    const after = await this.prisma.autoHealState.findUnique({ where: { key } });
    return after ? { ok: false, error: after.lastError ?? 'não resolveu' } : { ok: true };
  }

  // ---- regras -------------------------------------------------------------

  private async dockerServers(): Promise<{ servers: Server[]; skipped: Set<string> }> {
    const all = await this.prisma.server.findMany({ where: { dockerInstalled: true } });
    const skipped = new Set(all.filter((s) => !online(s)).map((s) => s.id));
    return { servers: all.filter(online), skipped };
  }

  private async probeContainers(s: Server) {
    const r = await this.ssh.runCommand(buildConnectOptions(s), containersProbeCommand(), 30_000).catch(() => null);
    return r?.ok ? parseContainersProbe(r.stdout) : null;
  }

  private readonly rules: Record<RuleKey, Rule> = {
    containers: {
      detect: async () => {
        const { servers, skipped } = await this.dockerServers();
        const problems: Found[] = [];
        for (const s of servers) {
          const probe = await this.probeContainers(s);
          // sem acesso, ou atualização do Velix recriando os containers de propósito
          if (!probe || probe.updating) {
            skipped.add(s.id);
            continue;
          }
          const expected = expectedContainers({
            isPanelHost: s.isLocal,
            sharedProxy: probe.sharedProxy,
            traefikCompose: probe.traefikCompose,
            pagesCompose: probe.pagesCompose,
            traefikSeen: !!probe.containers['velix-traefik'],
          });
          for (const { c, state } of stoppedContainers(probe, expected)) {
            problems.push({
              rule: 'containers',
              key: `containers:${s.id}:${c.name}`,
              serverId: s.id,
              serverName: s.name,
              title: `${c.label[0].toUpperCase()}${c.label.slice(1)} parado em ${s.name}`,
              detail: state === 'missing' ? `O container ${c.name} sumiu.` : `O container ${c.name} está ${state}.`,
              data: { c, labels: probe.containers[c.name] ?? null },
            });
          }
        }
        return { problems, skipped };
      },
      fix: async (p) => {
        const server = await this.prisma.server.findUniqueOrThrow({ where: { id: p.serverId! } });
        const { c, labels } = p.data as { c: Parameters<typeof composeUpCommand>[0]; labels: Parameters<typeof composeUpCommand>[1] };
        const r = await this.replication.runExclusive(server.id, () => this.ssh.runCommand(buildConnectOptions(server), composeUpCommand(c, labels), 180_000));
        if (!r.ok) throw new Error((r.stderr || r.message || 'docker compose up falhou').trim().split('\n').slice(-3).join(' '));
        return `${c.name} subiu de novo pelo compose (${labels?.project || c.project})`;
      },
      verify: async (p) => {
        const server = await this.prisma.server.findUniqueOrThrow({ where: { id: p.serverId! } });
        const probe = await this.probeContainers(server);
        const name = (p.data as { c: { name: string } }).c.name;
        const st = probe?.containers[name]?.status ?? 'missing';
        return st === 'running' ? true : `${name} continua ${st} depois do docker compose up`;
      },
    },

    routes: {
      detect: async () => {
        const { servers, skipped } = await this.dockerServers();
        const problems: Found[] = [];
        for (const s of servers) {
          const pending = await this.replication.pendingRoutes(s.id).catch(() => null);
          if (!pending) {
            skipped.add(s.id);
            continue;
          }
          if (!pending.write.length && !pending.remove.length) continue;
          const parts = [
            pending.write.length ? `${pending.write.length} rota(s) faltando ou diferente(s) do cadastro` : null,
            pending.remove.length ? `${pending.remove.length} de domínio apagado ou de projeto que roda em outro servidor` : null,
          ].filter(Boolean);
          problems.push({ rule: 'routes', key: `routes:${s.id}`, serverId: s.id, serverName: s.name, title: `Rotas de ${s.name} diferentes do cadastro`, detail: `${parts.join('; ')}.` });
        }
        return { problems, skipped };
      },
      fix: async (p) => {
        const r = await this.replication.runExclusive(p.serverId!, () => this.replication.reconcileRoutes(p.serverId!));
        return `${r.written} rota(s) regravada(s), ${r.removed} removida(s)`;
      },
      verify: async (p) => {
        const pending = await this.replication.pendingRoutes(p.serverId!);
        if (!pending) return 'sem acesso pra conferir';
        return pending.write.length || pending.remove.length ? 'as rotas continuam diferentes do cadastro' : true;
      },
    },

    'panel-standby': {
      detect: async () => {
        const panel = await this.prisma.server.findFirst({ where: { isLocal: true } });
        const st = await this.panelStandby.status();
        if (!panel || !st.peer) return { problems: [], skipped: new Set() };
        // preparando agora, ou a tentativa automática (até 5 min depois de atualizar) ainda vai rodar
        if (st.running || st.autoPending || !st.reachable) return { problems: [], skipped: new Set([panel.id]) };
        const issues: string[] = [];
        if (st.error) issues.push(`último preparo falhou: ${st.error}`);
        else if (st.issue) issues.push(st.issue);
        const updater = await this.panelStandby.standbyUpdaterActive();
        if (updater === null && !issues.length) return { problems: [], skipped: new Set([panel.id]) };
        if (updater === false) issues.push('velix-updater.path desligado (o botão Atualizar não chegaria nele)');
        if (!issues.length) return { problems: [], skipped: new Set() };
        return {
          problems: [{ rule: 'panel-standby', key: 'panel-standby', serverId: panel.id, serverName: panel.name, title: `Painel reserva em ${st.peer} precisa de preparo`, detail: `${issues.join('; ')}.` }],
          skipped: new Set(),
        };
      },
      fix: async (p) => {
        // completo: reinstala o atualizador mesmo quando a configuração não mudou
        const r = await this.replication.runExclusive(p.serverId!, () => this.panelStandby.prepare({ full: true }, () => undefined));
        if (!r.ok) throw new Error(r.error ?? 'preparo falhou');
        return 'painel reserva preparado de novo (código, imagens e atualizador)';
      },
      verify: async () => {
        const again = await this.rules['panel-standby'].detect();
        return again.problems.length ? again.problems[0].detail : true;
      },
    },

    'git-deploy': {
      everyMs: 10 * 60_000,
      lock: (p) => `deploy:${p.data?.applicationId}`,
      detect: async () => {
        const deployments = await this.prisma.projectDeployment.findMany({
          where: { sourceType: 'git', autoDeploy: true, repoUrl: { not: null } },
          include: { application: { select: { id: true, name: true, serverId: true, server: { select: { name: true, status: true } } } } },
        });
        const problems: Found[] = [];
        const skipped = new Set<string>();
        for (const d of deployments) {
          const app = d.application;
          if (!online(app.server) || this.gitDeploy.isDeploying(app.id)) {
            skipped.add(app.serverId);
            continue;
          }
          const remoteSha = await this.gitDeploy.remoteHead(d.id).catch(() => null);
          if (!remoteSha) {
            skipped.add(app.serverId);
            continue;
          }
          const runs = await this.prisma.projectDeploymentRun.findMany({ where: { deploymentId: d.id }, orderBy: { startedAt: 'desc' }, take: 20 });
          const miss = missedDeploy({ remoteSha, runs, deploying: false, now: new Date() });
          if (!miss) continue;
          problems.push({
            rule: 'git-deploy',
            key: `git-deploy:${d.id}`,
            serverId: app.serverId,
            serverName: app.server.name,
            title: `Push sem deploy: ${app.name}`,
            detail: `${miss.reason}${d.gitRef ? ` (${d.gitRef})` : ''}.`,
            data: { deploymentId: d.id, applicationId: app.id, remoteSha },
          });
        }
        return { problems, skipped };
      },
      fix: async (p) => {
        const { deploymentId, remoteSha } = p.data as { deploymentId: string; remoteSha: string };
        const r = await this.gitDeploy.redeploy(deploymentId, undefined, { trigger: 'auto-heal' });
        p.data!.result = r;
        if (!r.ok) throw new Error(r.error ?? 'o deploy falhou');
        return `deploy do commit ${(r.commitSha ?? remoteSha).slice(0, 7)} disparado e concluído`;
      },
      verify: async (p) => {
        const r = p.data?.result as { ok: boolean; queued?: boolean } | undefined;
        if (r?.queued) return true; // entrou atrás de um deploy que já estava rodando
        return r?.ok ? true : 'o deploy não terminou com sucesso';
      },
    },

    databases: {
      detect: async () => {
        const { pairs } = await this.readiness.get();
        const problems: Found[] = [];
        for (const pair of pairs) {
          const item = pair.items.find((i) => i.key === 'databases');
          for (const a of item?.actions ?? []) {
            if (a.kind !== 'optimize-databases') continue;
            const node = pair.nodes.find((n) => n.id === a.serverId);
            const detail = item!.details.find((d) => d.level === 'fail' && node && d.text.startsWith(`${node.name}:`))?.text ?? 'Banco gravando no modo antigo.';
            problems.push({ rule: 'databases', key: `databases:${a.serverId}`, serverId: a.serverId, serverName: node?.name ?? null, title: `Bancos no modo antigo em ${node?.name ?? 'servidor'}`, detail });
          }
        }
        return { problems, skipped: new Set() };
      },
      fix: async (p) => {
        const r = await this.replication.optimizeDatabases(p.serverId!, () => undefined);
        if (!r.ok) throw new Error(`não ajustou: ${r.failed.join(', ') || 'veja o log do servidor'}`);
        return r.optimized.length ? `ajustado(s): ${r.optimized.join(', ')}` : 'bancos já estavam no modo certo';
      },
      verify: async (p) => {
        const { pairs } = await this.readiness.get(true);
        const still = pairs.some((pair) => pair.items.some((i) => i.key === 'databases' && i.actions.some((a) => a.kind === 'optimize-databases' && a.serverId === p.serverId)));
        return still ? 'continua no modo antigo depois do ajuste' : true;
      },
    },

    'replication-check': {
      lock: (p) => `verify:${p.data?.targetServerId}`,
      detect: async () => {
        if (this.timeMachine.verifyRunning) throw new Error('conferência em andamento');
        const checks = (await this.timeMachine.lastChecks()).filter((c) => !c.ok);
        if (!checks.length) return { problems: [], skipped: new Set() };
        const [apps, mirrors, servers] = await Promise.all([
          this.prisma.application.findMany({ where: { id: { in: checks.map((c) => c.applicationId) } }, select: { id: true, name: true, serverId: true } }),
          this.prisma.serverMirror.findMany({ where: { promotedAt: null } }),
          this.prisma.server.findMany({ select: { id: true, name: true } }),
        ]);
        const problems: Found[] = [];
        for (const c of checks) {
          const app = apps.find((a) => a.id === c.applicationId);
          // projeto mudou de servidor ou a cópia foi desligada: a conferência velha não vale mais
          if (!app || app.serverId !== c.sourceServerId || !mirrors.some((m) => m.sourceServerId === c.sourceServerId)) continue;
          problems.push({
            rule: 'replication-check',
            key: `replication-check:${c.applicationId}:${c.serviceName}`,
            serverId: c.sourceServerId,
            serverName: servers.find((s) => s.id === c.sourceServerId)?.name ?? null,
            title: `Conferência da cópia falhou: ${app.name} / ${c.serviceName}`,
            detail: c.detail || 'o banco da cópia não subiu no teste isolado',
            data: { applicationId: c.applicationId, serviceName: c.serviceName, snapshot: c.snapshot, targetServerId: c.targetServerId },
          });
        }
        return { problems, skipped: new Set() };
      },
      fix: async (p) => {
        const { applicationId, serviceName, snapshot } = p.data as { applicationId: string; serviceName: string; snapshot: string };
        if (this.replication.isBusy(String(p.data!.targetServerId))) throw new Error('operação em andamento no servidor da cópia');
        const r = await this.timeMachine.verifyOne(applicationId, serviceName, { avoid: snapshot || undefined });
        p.data!.result = r;
        return `conferida de novo com outro ponto (${r.snapshot || 'sem ponto'}): ${r.detail}`;
      },
      verify: async (p) => {
        const r = p.data?.result as { ok: boolean; detail: string } | undefined;
        return r?.ok ? true : (r?.detail ?? 'a conferência falhou de novo');
      },
    },
  };
}

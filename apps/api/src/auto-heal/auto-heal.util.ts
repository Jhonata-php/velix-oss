/**
 * Auto-correção — a parte pura (decisão, janela de manutenção, tentativas e a
 * leitura dos containers do sistema). Nos dias 17–21/10 todo problema abaixo
 * foi detectado pelo painel e consertado à mão com o mesmo comando de sempre;
 * aqui o painel aplica esse conserto sozinho, registra e avisa.
 *
 * Regras de segurança (ver decide):
 * - só regra "segura" roda fora da janela; a que para algo ou mexe em dado
 *   espera a janela de manutenção (ou alguém pedir "Consertar agora");
 * - no máximo N tentativas por problema, com intervalo crescente — depois
 *   para e deixa o alerta normal aberto (nunca fica em loop);
 * - servidor com operação de replicação em andamento não é tocado.
 */
import { TRAEFIK_CONTAINER, TRAEFIK_DIR, PAGES_CONTAINER, SYSTEM_PAGES_DIR, VELIX_ROOT, SHARED_PROXY_MARKER } from '../traefik/traefik.util';

export const RULES = ['containers', 'routes', 'panel-standby', 'git-deploy', 'databases', 'replication-check'] as const;
export type RuleKey = (typeof RULES)[number];
export type RuleMode = 'fix' | 'notify' | 'off';

export interface RuleInfo {
  key: RuleKey;
  label: string;
  /** O que o conserto faz, em uma frase (vai pra tela). */
  fix: string;
  /** maintenance = para algo ou mexe em dado: só dentro da janela (ou com confirmação). */
  risk: 'safe' | 'maintenance';
}

export const RULE_INFO: Record<RuleKey, RuleInfo> = {
  containers: {
    key: 'containers',
    label: 'Traefik, páginas de sistema e painel parados',
    fix: 'Sobe de novo pelo compose do próprio projeto (docker compose up -d, sem apagar nada).',
    risk: 'safe',
  },
  routes: {
    key: 'routes',
    label: 'Rotas de domínio diferentes do cadastro',
    fix: 'Regrava a rota que falta ou ficou diferente e tira a de domínio apagado.',
    risk: 'safe',
  },
  'panel-standby': {
    key: 'panel-standby',
    label: 'Painel reserva desatualizado ou sem atualizador',
    fix: 'Prepara o painel reserva de novo (código, imagens e atualizador) — nada sobe lá.',
    risk: 'safe',
  },
  'git-deploy': {
    key: 'git-deploy',
    label: 'Commit novo sem deploy (webhook perdido)',
    fix: 'Dispara o deploy do projeto com deploy automático, como o push teria feito.',
    risk: 'safe',
  },
  databases: {
    key: 'databases',
    label: 'Banco replicado no modo antigo',
    fix: 'Ajusta o banco pro modo certo (sem CoW, sem compressão) — fica parado ~1 min por GB.',
    risk: 'maintenance',
  },
  'replication-check': {
    key: 'replication-check',
    label: 'Conferência da cópia falhou',
    fix: 'Confere de novo com outro ponto da cópia; se continuar falhando, abre o alerta com o motivo.',
    risk: 'safe',
  },
};

export interface AutoHealSettings {
  enabled: boolean;
  /** "HH:MM" no fuso do painel; fim antes do início = atravessa a meia-noite. */
  window: { start: string; end: string };
  maxAttempts: number;
  rules: Record<RuleKey, RuleMode>;
}

export const DEFAULT_SETTINGS: AutoHealSettings = {
  enabled: true,
  window: { start: '03:00', end: '05:00' },
  maxAttempts: 3,
  rules: { containers: 'fix', routes: 'fix', 'panel-standby': 'fix', 'git-deploy': 'fix', databases: 'fix', 'replication-check': 'fix' },
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Junta o que veio (do banco ou da tela) com o padrão; valor inválido fica no padrão. */
export function sanitizeSettings(raw: unknown, base: AutoHealSettings = DEFAULT_SETTINGS): AutoHealSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const w = (r.window && typeof r.window === 'object' ? r.window : {}) as Record<string, unknown>;
  const rules = (r.rules && typeof r.rules === 'object' ? r.rules : {}) as Record<string, unknown>;
  const max = Number(r.maxAttempts);
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : base.enabled,
    window: {
      start: typeof w.start === 'string' && HHMM.test(w.start) ? w.start : base.window.start,
      end: typeof w.end === 'string' && HHMM.test(w.end) ? w.end : base.window.end,
    },
    maxAttempts: Number.isInteger(max) && max >= 1 && max <= 10 ? max : base.maxAttempts,
    rules: Object.fromEntries(
      RULES.map((k) => [k, rules[k] === 'fix' || rules[k] === 'notify' || rules[k] === 'off' ? rules[k] : base.rules[k]]),
    ) as Record<RuleKey, RuleMode>,
  };
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Dentro da janela de manutenção (hora local do processo, que segue o fuso do painel). */
export function inWindow(window: AutoHealSettings['window'], now: Date): boolean {
  const s = minutes(window.start);
  const e = minutes(window.end);
  const t = now.getHours() * 60 + now.getMinutes();
  if (s === e) return false;
  return s < e ? t >= s && t < e : t >= s || t < e;
}

/** Intervalo depois da tentativa n (1, 2, 3...): 5, 10, 20 min... até 2 h. */
export function backoffMs(attempt: number): number {
  return Math.min(5 * 60_000 * 2 ** Math.max(0, attempt - 1), 2 * 3_600_000);
}

/** Problema visto há menos que isso ainda pode ser um reinício normal — espera mais uma volta. */
export const CONFIRM_MS = 3 * 60_000;

export interface Problem {
  rule: RuleKey;
  /** Único por alvo: "<regra>:<...>". */
  key: string;
  serverId: string | null;
  serverName: string | null;
  title: string;
  detail: string;
  /** Alerta normal que já cobre este problema — segurado enquanto o Velix tenta consertar. */
  alertFingerprint?: string;
}

export interface StateLike {
  firstSeenAt: Date;
  attempts: number;
  nextAttemptAt: Date | null;
  gaveUpAt: Date | null;
}

export type Decision =
  | { action: 'fix' }
  | { action: 'wait'; reason: string }
  | { action: 'notify'; reason: string }
  | { action: 'give-up'; reason: string };

export interface DecideCtx {
  now: Date;
  settings: AutoHealSettings;
  /** Servidor com operação de replicação (ou do próprio conserto) em andamento. */
  busy: boolean;
  /** Pedido "Consertar agora" na tela: ignora janela, confirmação e intervalo — nunca a trava. */
  manual?: boolean;
}

export function windowLabel(w: AutoHealSettings['window']): string {
  return `${w.start}–${w.end}`;
}

/** O que fazer com um problema detectado agora. */
export function decide(problem: Pick<Problem, 'rule'>, state: StateLike | null, ctx: DecideCtx): Decision {
  const { settings, now } = ctx;
  const mode = settings.rules[problem.rule];
  if (ctx.busy) return { action: 'wait', reason: 'operação em andamento neste servidor — confere de novo depois' };
  if (ctx.manual) return { action: 'fix' };
  if (!settings.enabled || mode === 'notify') return { action: 'notify', reason: 'só avisar (sem conserto automático)' };
  if (state?.gaveUpAt) return { action: 'notify', reason: `desistiu depois de ${state.attempts} tentativa(s) — alerta aberto` };
  if (state && state.attempts >= settings.maxAttempts) return { action: 'give-up', reason: `${state.attempts} tentativa(s) sem resolver` };
  const firstSeen = state?.firstSeenAt ?? now;
  if (now.getTime() - firstSeen.getTime() < CONFIRM_MS) return { action: 'wait', reason: 'confirmando (pode ser um reinício normal)' };
  if (state?.nextAttemptAt && now < state.nextAttemptAt) return { action: 'wait', reason: `próxima tentativa às ${hhmm(state.nextAttemptAt)}` };
  if (RULE_INFO[problem.rule].risk === 'maintenance' && !inWindow(settings.window, now)) {
    return { action: 'wait', reason: `aguardando a janela de manutenção (${windowLabel(settings.window)})` };
  }
  return { action: 'fix' };
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---- containers do sistema ------------------------------------------------

export interface SystemContainer {
  name: string;
  /** Rótulo pra tela. */
  label: string;
  /** Pasta do compose e projeto quando o container sumiu de vez (sem rótulos pra ler). */
  dir: string;
  project: string;
  service: string;
  /** Painel: sobe sem rebuild (--no-build) e com o .env da instalação. */
  panel: boolean;
}

const PANEL_PROJECT = 'velix-system';

/**
 * Containers que este servidor deve ter de pé. No servidor do painel o
 * Traefik é um serviço do compose do painel (proxy compartilhado); nos outros
 * é um projeto próprio em /opt/velix/traefik. O painel só conta no servidor
 * onde ele roda — no reserva ele fica desligado de propósito até uma queda.
 */
export function expectedContainers(o: { isPanelHost: boolean; sharedProxy: boolean; traefikCompose: boolean; pagesCompose: boolean; traefikSeen?: boolean }): SystemContainer[] {
  const out: SystemContainer[] = [];
  // container parado ainda existe (com os rótulos do compose): conta mesmo sem marcador
  if (o.isPanelHost && (o.sharedProxy || (o.traefikSeen && !o.traefikCompose))) {
    out.push({ name: TRAEFIK_CONTAINER, label: 'Traefik', dir: VELIX_ROOT, project: PANEL_PROJECT, service: 'traefik', panel: true });
  } else if (o.traefikCompose || o.traefikSeen) {
    out.push({ name: TRAEFIK_CONTAINER, label: 'Traefik', dir: TRAEFIK_DIR, project: 'traefik', service: 'traefik', panel: false });
  }
  if (o.pagesCompose) out.push({ name: PAGES_CONTAINER, label: 'páginas de sistema (velix-pages)', dir: SYSTEM_PAGES_DIR, project: PAGES_CONTAINER, service: 'pages', panel: false });
  if (o.isPanelHost) {
    out.push({ name: 'velix-postgres', label: 'banco do painel', dir: VELIX_ROOT, project: PANEL_PROJECT, service: 'postgres', panel: true });
    out.push({ name: 'velix-web', label: 'painel (web)', dir: VELIX_ROOT, project: PANEL_PROJECT, service: 'web', panel: true });
  }
  return out;
}

const PROBED = [TRAEFIK_CONTAINER, PAGES_CONTAINER, 'velix-postgres', 'velix-web'];

/** Uma ida por servidor: estado e rótulos do compose de cada container, e quais composes existem. */
export function containersProbeCommand(): string {
  const fmt = `{{.State.Status}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.service"}}`;
  return [
    ...PROBED.map((c) => `echo "C ${c} $(sudo docker inspect -f '${fmt}' ${c} 2>/dev/null || echo missing)"`),
    `echo "F traefik $(sudo test -f ${TRAEFIK_DIR}/docker-compose.yml && echo 1)"`,
    `echo "F pages $(sudo test -f ${SYSTEM_PAGES_DIR}/docker-compose.yml && echo 1)"`,
    `echo "F shared $(sudo test -f ${SHARED_PROXY_MARKER} && echo 1)"`,
    // atualização do Velix em andamento recria os containers de propósito
    `echo "U $(systemctl is-active velix-updater.service 2>/dev/null)"`,
    `echo "##end"`,
  ].join('; ');
}

export interface ContainersProbe {
  containers: Record<string, { status: string; project: string; dir: string; service: string } | null>;
  traefikCompose: boolean;
  pagesCompose: boolean;
  sharedProxy: boolean;
  updating: boolean;
}

export function parseContainersProbe(stdout: string): ContainersProbe | null {
  if (!/^##end$/m.test(stdout)) return null;
  const out: ContainersProbe = { containers: {}, traefikCompose: false, pagesCompose: false, sharedProxy: false, updating: false };
  for (const line of stdout.split('\n').map((l) => l.trim())) {
    let m = line.match(/^C (\S+) (.*)$/);
    if (m) {
      const [status, project = '', dir = '', service = ''] = m[2].split('|');
      out.containers[m[1]] = status === 'missing' || !status ? null : { status, project, dir, service };
      continue;
    }
    m = line.match(/^F (\w+) ?(1?)$/);
    if (m) {
      if (m[1] === 'traefik') out.traefikCompose = m[2] === '1';
      if (m[1] === 'pages') out.pagesCompose = m[2] === '1';
      if (m[1] === 'shared') out.sharedProxy = m[2] === '1';
      continue;
    }
    m = line.match(/^U ?(.*)$/);
    if (m) out.updating = m[1] === 'active' || m[1] === 'activating';
  }
  return out;
}

/** Containers esperados que não estão de pé (sumiram ou pararam). Reiniciando conta como de pé. */
export function stoppedContainers(probe: ContainersProbe, expected: SystemContainer[]): { c: SystemContainer; state: string }[] {
  return expected
    .map((c) => ({ c, state: probe.containers[c.name]?.status ?? 'missing' }))
    .filter((x) => x.state !== 'running' && x.state !== 'restarting');
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Sobe UM serviço pelo compose do projeto dele — nunca --remove-orphans (foi
 * ele que apagou o Traefik e o painel do NS1 na 1.40.50). Usa o projeto e a
 * pasta gravados nos rótulos do container quando ele ainda existe; senão, o
 * lugar de sempre.
 */
export function composeUpCommand(c: SystemContainer, labels: { project: string; dir: string; service: string } | null): string {
  const dir = labels?.dir || c.dir;
  const project = labels?.project || c.project;
  const service = labels?.service || c.service;
  const env = c.panel ? ` $(sudo test -f ${shq(`${dir}/.env`)} && echo --env-file .env)` : '';
  return `cd ${shq(dir)} && sudo docker compose -p ${shq(project)}${env} up -d${c.panel ? ' --no-build' : ''} ${shq(service)}`;
}

// ---- deploy por Git -------------------------------------------------------

/**
 * Commit novo na branch e nenhum deploy dele: o push não chegou (webhook
 * perdido — o merge do PR #12 do velix-admin em 21/10 não disparou nada).
 * null = nada a fazer.
 */
export function missedDeploy(o: {
  remoteSha: string | null;
  runs: { commitSha: string | null; status: string; trigger: string; startedAt: Date; finishedAt: Date | null }[];
  deploying: boolean;
  now: Date;
}): { reason: string } | null {
  if (!o.remoteSha || o.deploying) return null;
  const sha = o.remoteSha.toLowerCase();
  const same = (x: string | null) => !!x && (x.toLowerCase().startsWith(sha) || sha.startsWith(x.toLowerCase()));
  const last = o.runs[0];
  // projeto sem nenhum deploy ainda: quem decide o primeiro é a pessoa
  if (!last) return null;
  if (last.status === 'RUNNING') return null;
  // voltou de propósito pra um deploy anterior: não passa por cima
  if (last.trigger === 'rollback') return null;
  // esse commit já teve deploy (mesmo com erro — tentar de novo é da pessoa)
  if (o.runs.some((r) => same(r.commitSha))) return null;
  // webhook pode estar chegando agora mesmo
  const lastAt = last.finishedAt ?? last.startedAt;
  if (o.now.getTime() - lastAt.getTime() < 10 * 60_000) return null;
  return { reason: `commit ${sha.slice(0, 7)} na branch sem deploy (último deploy: ${last.commitSha?.slice(0, 7) ?? 'sem commit'})` };
}


// ---- alertas --------------------------------------------------------------

/** Alerta que já existe pro mesmo problema (o Velix segura ele enquanto tenta). */
export function existingAlertFor(key: string): string | null {
  const m = key.match(/^replication-check:(.+)$/);
  return m ? `repl-verify:${m[1]}` : null;
}

export interface AlertStateLike {
  key: string;
  title: string;
  detail: string;
  attempts: number;
  gaveUpAt: Date | null;
  lastError: string | null;
  alert: boolean;
}

/**
 * O que a auto-correção põe nos alertas: problema que ela desistiu de
 * consertar (ou que está em "só avisar") vira alerta; o alerta normal de um
 * problema que ela ainda está tentando fica segurado — senão chegava "falhou"
 * e "resolvido" a cada conserto que deu certo na primeira.
 */
export function autoHealAlerts(states: AlertStateLike[]): { conditions: { fingerprint: string; title: string; body: string }[]; held: Set<string> } {
  const conditions: { fingerprint: string; title: string; body: string }[] = [];
  const held = new Set<string>();
  for (const s of states) {
    const existing = existingAlertFor(s.key);
    if (!s.alert) {
      if (existing) held.add(existing);
      continue;
    }
    if (existing) continue; // o alerta normal abre com o motivo
    conditions.push({
      fingerprint: `autoheal:${s.key}`,
      title: s.gaveUpAt ? `Velix não conseguiu consertar: ${s.title}` : `Precisa de atenção: ${s.title}`,
      body: [s.detail, s.gaveUpAt ? `${s.attempts} tentativa(s) sem resolver${s.lastError ? ` — ${s.lastError}` : ''}.` : null].filter(Boolean).join(' '),
    });
  }
  return { conditions, held };
}

/**
 * Linha do tempo de um failover/volta do cluster, montada com o que os vigias
 * gravam em `timeline.jsonl` (ver tl() em node-agent.template.ts) nos dois nós.
 *
 * Tipos gravados pelo vigia:
 *  - no nó que cai: `reboot` / `shutdown` (no desligamento), `boot`, `fence`
 *    (projeto parado na volta), `panel-receive` / `panel-up` / `panel-up-fail`;
 *  - no nó que assume: `pause-start` (detalhe: segundos de pausa), `pause-end`,
 *    `peer-down` (detalhe: "<modo> <segundos até assumir>"), `takeover-start`
 *    (motivo), `takeover-up`, `takeover-done` ("dns_ok=N dns_fail=M"),
 *    `takeover-fail` (motivo), `peer-up`, `panel-return-start` / `-done`.
 */

export interface RawTimelineLine {
  ts: string;
  node: string;
  type: string;
  app: string;
  detail: string;
}

export const TIMELINE_TYPES = new Set([
  'reboot',
  'shutdown',
  'boot',
  'pause-start',
  'pause-end',
  'peer-down',
  'peer-up',
  'takeover-start',
  'takeover-up',
  'takeover-done',
  'takeover-fail',
  'fence',
  'panel-receive',
  'panel-up',
  'panel-up-fail',
  'panel-return-start',
  'panel-return-done',
]);

/** Linhas do `timeline.jsonl` — ignora o que não for JSON ou tipo conhecido. */
export function parseTimelineLines(text: string): RawTimelineLine[] {
  const out: RawTimelineLine[] = [];
  for (const line of text.split('\n')) {
    const l = line.trim();
    if (!l.startsWith('{')) continue;
    try {
      const o = JSON.parse(l) as Record<string, unknown>;
      const s = (v: unknown) => (typeof v === 'string' ? v : '');
      if (!TIMELINE_TYPES.has(s(o.type)) || Number.isNaN(Date.parse(s(o.ts)))) continue;
      out.push({ ts: s(o.ts), node: s(o.node), type: s(o.type), app: s(o.app).slice(0, 100), detail: s(o.detail).slice(0, 500) });
    } catch {
      // linha cortada (rotação no meio da escrita): fica de fora
    }
  }
  return out;
}

export interface TimelineEntry {
  ts: Date;
  serverId: string;
  type: string;
  app: string;
  detail: string;
}

export interface TimelineContext {
  kind: string;
  /** Projeto do evento (velix-system pro painel); null = qualquer um. */
  slug: string | null;
  at: Date;
  from: { id: string; name: string };
  to: { id: string; name: string };
  fencedAt: Date | null;
  failedBackAt: Date | null;
  appNames: Map<string, string>;
}

export type StepTone = 'down' | 'wait' | 'ok' | 'info' | 'fail';

export interface TimelineStep {
  at: string;
  node: string;
  tone: StepTone;
  title: string;
  detail?: string;
  /** Desde o início da queda. */
  sinceStartMs: number;
  /** Projeto do evento (destaque na tela). */
  mine?: boolean;
}

export interface TimelineWait {
  ms: number;
  reason: string;
}

export interface TimelineApp {
  slug: string;
  name: string;
  startAt: string | null;
  upAt: string | null;
  doneAt: string | null;
  failed: string | null;
  dnsOk: number;
  dnsFail: number;
  /** Do início da queda até o DNS apontar pro nó novo. */
  downMs: number | null;
  /** Do começo de assumir até o DNS trocado. */
  takeoverMs: number | null;
}

export interface Timeline {
  hasAgentData: boolean;
  startedAt: string | null;
  /** true: o próprio nó que caiu registrou a hora (desligar/reiniciar); false: hora em que o outro notou. */
  startExact: boolean;
  detectedAt: string | null;
  detectMs: number | null;
  pause: { startAt: string; endAt: string | null; ms: number | null; plannedSec: number | null } | null;
  afterSec: number | null;
  mode: string | null;
  apps: TimelineApp[];
  backAt: string | null;
  /** Do início até o projeto do evento voltar (ou até o último, sem projeto). */
  downMs: number | null;
  /** Do início até o último projeto assumido. */
  totalMs: number | null;
  waits: TimelineWait[];
  steps: TimelineStep[];
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** "12 min 08 s", "45 s", "1 h 02 min". */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function buildTimeline(entries: TimelineEntry[], ctx: TimelineContext): Timeline {
  const sorted = [...entries].sort((a, b) => a.ts.getTime() - b.ts.getTime());
  const toE = sorted.filter((e) => e.serverId === ctx.to.id);
  const fromE = sorted.filter((e) => e.serverId === ctx.from.id);
  const t = (e: TimelineEntry | undefined | null) => (e ? e.ts.getTime() : null);
  const iso = (e: TimelineEntry | undefined | null) => (e ? e.ts.toISOString() : null);
  const name = (slug: string) => (slug === 'velix-system' ? 'Painel do Velix' : ctx.appNames.get(slug) ?? slug);
  const at = ctx.at.getTime();

  // T: o projeto do evento assumido (o evento é registrado nessa hora ou logo depois)
  const isEnd = (e: TimelineEntry) => (e.type === 'takeover-done' || e.type === 'takeover-fail') && (!ctx.slug || e.app === ctx.slug);
  const anchor = [...toE].reverse().find((e) => isEnd(e) && t(e)! <= at + 2 * MIN && t(e)! >= at - 24 * HOUR);
  const T = anchor ? t(anchor)! : at;
  // queda anterior acabou em B (o outro voltou a responder)
  const B = t([...toE].reverse().find((e) => e.type === 'peer-up' && t(e)! < T)) ?? -Infinity;
  const L = Math.max(B, T - 6 * HOUR);
  const inc = toE.filter((e) => t(e)! > L && t(e)! <= T);
  const pauseStart = inc.find((e) => e.type === 'pause-start');
  const pauseEnd = pauseStart ? inc.find((e) => e.type === 'pause-end' && t(e)! >= t(pauseStart)!) : undefined;
  const peerDown = inc.find((e) => e.type === 'peer-down' && (!pauseStart || t(e)! >= t(pauseStart)!)) ?? inc.find((e) => e.type === 'peer-down');
  const detected = [pauseStart, peerDown].filter(Boolean).sort((a, b) => t(a)! - t(b)!)[0] ?? null;
  const detectedAt = t(detected);
  // o nó que caiu anota que ia desligar/reiniciar (não numa queda de energia)
  const origin = detectedAt != null ? [...fromE].reverse().find((e) => (e.type === 'reboot' || e.type === 'shutdown') && t(e)! <= detectedAt && t(e)! >= detectedAt - 10 * MIN) : undefined;

  const E = t(toE.find((e) => e.type === 'peer-up' && t(e)! > T)) ?? Infinity;
  const takeLo = detectedAt ?? T - 10 * MIN;
  const takeHi = Math.min(E, T + 30 * MIN);
  const takes = toE.filter((e) => e.type.startsWith('takeover-') && t(e)! >= takeLo && t(e)! <= takeHi && (detectedAt != null || t(e)! > B));
  const firstStart = takes.find((e) => e.type === 'takeover-start');
  const startEntry = origin ?? detected ?? firstStart ?? null;
  const start = t(startEntry);

  const [modeRaw, afterRaw] = (peerDown?.detail ?? '').split(' ');
  const afterSec = Number(afterRaw) > 0 ? Number(afterRaw) : null;

  // por projeto: primeiro início, de pé e DNS
  const apps: TimelineApp[] = [];
  for (const slug of Array.from(new Set(takes.map((e) => e.app))).filter(Boolean)) {
    const mine = takes.filter((e) => e.app === slug);
    const s = mine.find((e) => e.type === 'takeover-start');
    const up = mine.find((e) => e.type === 'takeover-up');
    const done = mine.find((e) => e.type === 'takeover-done');
    const fail = done ? undefined : mine.find((e) => e.type === 'takeover-fail');
    const dns = /dns_ok=(\d+) dns_fail=(\d+)/.exec(done?.detail ?? '');
    apps.push({
      slug,
      name: name(slug),
      startAt: iso(s),
      upAt: iso(up),
      doneAt: iso(done),
      failed: fail ? fail.detail || 'falhou' : null,
      dnsOk: dns ? Number(dns[1]) : 0,
      dnsFail: dns ? Number(dns[2]) : 0,
      downMs: done && start != null ? t(done)! - start : null,
      takeoverMs: done && s ? t(done)! - t(s)! : null,
    });
  }
  const lastDone = apps.reduce<number | null>((m, a) => (a.doneAt ? Math.max(m ?? 0, Date.parse(a.doneAt)) : m), null);
  const mineApp = ctx.slug ? apps.find((a) => a.slug === ctx.slug) : undefined;

  // depois: o outro volta, cerca, devolução do painel (até a próxima queda)
  const nextIncident = t(toE.find((e) => (e.type === 'pause-start' || e.type === 'peer-down') && t(e)! > E)) ?? Infinity;
  const boot = fromE.find((e) => e.type === 'boot' && detectedAt != null && t(e)! > detectedAt && t(e)! <= Math.min(E + 10 * MIN, nextIncident));
  const after = (list: TimelineEntry[], types: string[], hi: number) => list.filter((e) => types.includes(e.type) && t(e)! > T && t(e)! < hi);
  const fences = after(fromE, ['fence'], Math.min(E + 30 * MIN, nextIncident)).filter((e, i, a) => a.findIndex((x) => x.app === e.app) === i);
  const panel = [...after(toE, ['panel-return-start', 'panel-return-done'], nextIncident), ...after(fromE, ['panel-receive', 'panel-up', 'panel-up-fail'], nextIncident)];

  const steps: Omit<TimelineStep, 'sinceStartMs'>[] = [];
  const push = (e: TimelineEntry, node: string, tone: StepTone, title: string, detail?: string) =>
    steps.push({ at: e.ts.toISOString(), node, tone, title, ...(detail ? { detail } : {}), ...(ctx.slug && e.app === ctx.slug ? { mine: true } : {}) });
  const F = ctx.from.name;
  const To = ctx.to.name;
  if (origin) push(origin, F, 'down', origin.type === 'reboot' ? `${F} começou a reiniciar` : `${F} começou a desligar`, origin.type === 'reboot' ? `Avisou ${To} antes — ${To} espera a pausa de reinício.` : 'Desligar não pede pausa: o outro assume no tempo configurado.');
  if (pauseStart) {
    const min = Math.round(Number(pauseStart.detail) / 60);
    push(pauseStart, To, 'wait', `${To} notou ${F} sem responder`, `${F} avisou que ia reiniciar: ${To} espera${min > 0 ? ` até ${min} min` : ''} antes de assumir.`);
  }
  if (pauseEnd) push(pauseEnd, To, 'wait', `Pausa de reinício acabou sem ${F} voltar`);
  if (peerDown) {
    push(
      peerDown,
      To,
      pauseStart ? 'wait' : 'down',
      pauseStart ? `${To} confirma a queda de ${F} (SSH e 443)` : `${To} notou ${F} fora do ar (SSH e 443)`,
      modeRaw === 'auto' && afterSec ? `Assume se não voltar em ${afterSec} s.` : modeRaw === 'confirm' ? 'Modo confirmar: espera alguém assumir pelo painel.' : undefined,
    );
  }
  for (const e of takes) {
    const n = name(e.app);
    if (e.type === 'takeover-start') push(e, To, 'info', `${To} começou a assumir ${n}`, e.detail || undefined);
    else if (e.type === 'takeover-up') push(e, To, 'info', `${n} de pé em ${To}`);
    else if (e.type === 'takeover-done') {
      const a = apps.find((x) => x.slug === e.app);
      const dns = !a || a.dnsOk + a.dnsFail === 0 ? 'sem DNS para trocar' : `DNS apontado para ${To}: ${a.dnsOk} ok${a.dnsFail ? `, ${a.dnsFail} sem troca` : ''}`;
      push(e, To, a?.dnsFail ? 'wait' : 'ok', `${n} assumido — ${dns}`);
    } else if (e.type === 'takeover-fail') push(e, To, 'fail', `${To} não conseguiu assumir ${n}`, e.detail || undefined);
  }
  if (boot) push(boot, F, 'info', `${F} ligou de novo`);
  const backE = toE.find((e) => e.type === 'peer-up' && t(e)! > T);
  if (backE) push(backE, To, 'ok', `${To} vê ${F} respondendo de novo`);
  for (const e of fences) push(e, F, 'info', `${name(e.app)} parado em ${F} (cerca)`, `Continua em ${To}; ${F} guarda os dados que tinha e vira a cópia.`);
  for (const e of panel) {
    const titles: Record<string, [StepTone, string]> = {
      'panel-return-start': ['info', `${To} começou a devolver o painel para ${F}`],
      'panel-return-done': ['info', `${To} devolveu o painel`],
      'panel-receive': ['info', `${F} recebeu o painel de volta`],
      'panel-up': ['ok', `Painel no ar de novo em ${F}`],
      'panel-up-fail': ['fail', `${F} não conseguiu subir o painel`],
    };
    const [tone, title] = titles[e.type];
    push(e, e.serverId === ctx.from.id ? F : To, tone, title);
  }
  // o painel registra a cerca e a volta do projeto (sem linha do vigia)
  const slugName = ctx.slug ? name(ctx.slug) : null;
  if (ctx.fencedAt && ctx.kind !== 'panel-failover' && !fences.some((e) => e.app === ctx.slug)) {
    steps.push({ at: ctx.fencedAt.toISOString(), node: 'painel', tone: 'info', title: `Painel parou ${slugName ?? 'o projeto'} em ${F} (cerca)`, mine: true });
  }
  if (ctx.failedBackAt && ctx.kind !== 'panel-failover') {
    steps.push({ at: ctx.failedBackAt.toISOString(), node: 'painel', tone: 'ok', title: `${slugName ?? 'Projeto'} voltou para ${F}`, mine: true });
  }
  steps.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const waits: TimelineWait[] = [];
  if (origin && detectedAt != null && detectedAt - t(origin)! >= 1000) {
    waits.push({ ms: detectedAt - t(origin)!, reason: `até ${To} notar (confere ${F} a cada poucos segundos, por SSH e pela porta 443)` });
  }
  if (pauseStart) {
    const end = t(pauseEnd) ?? t(peerDown);
    const planned = Math.round(Number(pauseStart.detail) / 60);
    if (end != null) waits.push({ ms: end - t(pauseStart)!, reason: `esperou a pausa de reinício${planned > 0 ? ` de ${planned} min` : ''} (${F} avisou que ia reiniciar)` });
  }
  if (pauseEnd && peerDown && t(peerDown)! - t(pauseEnd)! >= 5000) {
    waits.push({ ms: t(peerDown)! - t(pauseEnd)!, reason: `conferindo de novo se ${F} estava mesmo fora depois da pausa` });
  }
  if (peerDown && firstStart && t(firstStart)! >= t(peerDown)!) {
    const manual = /^manual/.test(firstStart.detail);
    waits.push({
      ms: t(firstStart)! - t(peerDown)!,
      reason: manual || modeRaw === 'confirm' ? 'esperou alguém assumir (modo confirmar)' : `esperou o tempo configurado${afterSec ? ` de ${fmtDuration(afterSec * 1000)}` : ''} confirmando a queda`,
    });
  }
  if (firstStart && lastDone != null && lastDone > t(firstStart)!) {
    waits.push({ ms: lastDone - t(firstStart)!, reason: `subindo ${apps.length > 1 ? `os ${apps.length} projetos` : 'o projeto'} e trocando o DNS` });
  }

  const downEnd = mineApp?.doneAt ? Date.parse(mineApp.doneAt) : ctx.slug ? null : lastDone;
  return {
    hasAgentData: !!(detected || takes.length),
    startedAt: start != null ? new Date(start).toISOString() : null,
    startExact: !!origin,
    detectedAt: detectedAt != null ? new Date(detectedAt).toISOString() : null,
    detectMs: origin && detectedAt != null ? detectedAt - t(origin)! : null,
    pause: pauseStart
      ? { startAt: iso(pauseStart)!, endAt: iso(pauseEnd), ms: pauseEnd ? t(pauseEnd)! - t(pauseStart)! : null, plannedSec: Number(pauseStart.detail) || null }
      : null,
    afterSec,
    mode: modeRaw || null,
    apps,
    backAt: iso(backE),
    downMs: start != null && downEnd != null ? downEnd - start : null,
    totalMs: start != null && lastDone != null ? lastDone - start : null,
    waits,
    steps: steps.map((s) => ({ ...s, sinceStartMs: start != null ? Date.parse(s.at) - start : 0 })),
  };
}

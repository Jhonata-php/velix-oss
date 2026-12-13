/** Self-check: npx ts-node src/auto-heal/auto-heal.util.spec.ts */
import assert from 'node:assert';
import {
  autoHealAlerts,
  backoffMs,
  composeUpCommand,
  CONFIRM_MS,
  containersProbeCommand,
  decide,
  DEFAULT_SETTINGS,
  expectedContainers,
  inWindow,
  missedDeploy,
  parseContainersProbe,
  sanitizeSettings,
  stoppedContainers,
  type AutoHealSettings,
} from './auto-heal.util';
import { pickOtherPoint } from '../replication/time-machine.util';

const at = (h: number, m = 0) => new Date(2026, 9, 21, h, m);

// ---- janela de manutenção
const w = { start: '03:00', end: '05:00' };
assert.equal(inWindow(w, at(3, 0)), true);
assert.equal(inWindow(w, at(4, 59)), true);
assert.equal(inWindow(w, at(5, 0)), false, 'fim não entra');
assert.equal(inWindow(w, at(2, 59)), false);
const night = { start: '23:00', end: '02:00' };
assert.equal(inWindow(night, at(23, 30)), true, 'atravessa a meia-noite');
assert.equal(inWindow(night, at(1, 0)), true);
assert.equal(inWindow(night, at(12, 0)), false);
assert.equal(inWindow({ start: '03:00', end: '03:00' }, at(3, 0)), false, 'janela vazia');

// ---- configurações vindas da tela
const s1 = sanitizeSettings({ enabled: false, window: { start: '25:00', end: '06:30' }, maxAttempts: 99, rules: { databases: 'notify', routes: 'xx' } });
assert.equal(s1.enabled, false);
assert.deepEqual(s1.window, { start: '03:00', end: '06:30' }, 'hora inválida fica no padrão');
assert.equal(s1.maxAttempts, 3);
assert.equal(s1.rules.databases, 'notify');
assert.equal(s1.rules.routes, 'fix');
assert.equal(sanitizeSettings({ maxAttempts: 5 }, s1).enabled, false, 'mudança parcial mantém o resto');

// ---- intervalo crescente
assert.equal(backoffMs(1), 5 * 60_000);
assert.equal(backoffMs(2), 10 * 60_000);
assert.equal(backoffMs(3), 20 * 60_000);
assert.equal(backoffMs(20), 2 * 3_600_000, 'teto de 2 h');

// ---- decisão
const S: AutoHealSettings = DEFAULT_SETTINGS;
const now = at(14, 0);
const old = new Date(now.getTime() - CONFIRM_MS - 1000);
const st = (o: Partial<{ attempts: number; nextAttemptAt: Date | null; gaveUpAt: Date | null; firstSeenAt: Date }> = {}) => ({
  firstSeenAt: old,
  attempts: 0,
  nextAttemptAt: null,
  gaveUpAt: null,
  ...o,
});
const safe = { rule: 'containers' as const };
const risky = { rule: 'databases' as const };

assert.equal(decide(safe, null, { now, settings: S, busy: false }).action, 'wait', 'visto agora: confirma na próxima volta');
assert.equal(decide(safe, st(), { now, settings: S, busy: false }).action, 'fix');
assert.equal(decide(safe, st(), { now, settings: S, busy: true }).action, 'wait', 'operação em andamento: não mexe');
assert.equal(decide(safe, st(), { now, settings: S, busy: true, manual: true }).action, 'wait', 'nem pedindo na tela');

// limite de tentativas e intervalo
assert.equal(decide(safe, st({ attempts: 1, nextAttemptAt: new Date(now.getTime() + 60_000) }), { now, settings: S, busy: false }).action, 'wait');
assert.equal(decide(safe, st({ attempts: 2, nextAttemptAt: new Date(now.getTime() - 1) }), { now, settings: S, busy: false }).action, 'fix');
assert.equal(decide(safe, st({ attempts: 3 }), { now, settings: S, busy: false }).action, 'give-up', '3 tentativas: para');
const gaveUp = decide(safe, st({ attempts: 3, gaveUpAt: now }), { now, settings: S, busy: false });
assert.equal(gaveUp.action, 'notify', 'depois de desistir só avisa — nunca loop');
assert.equal(decide(safe, st({ attempts: 3, gaveUpAt: now }), { now, settings: S, busy: false, manual: true }).action, 'fix', '"Consertar agora" ainda pode');

// janela de manutenção: só o que para algo / mexe em dado espera
const outside = decide(risky, st(), { now, settings: S, busy: false });
assert.equal(outside.action, 'wait');
assert.match((outside as { reason: string }).reason, /janela de manutenção \(03:00–05:00\)/);
assert.equal(decide(risky, st({ firstSeenAt: new Date(at(3, 30).getTime() - CONFIRM_MS - 1) }), { now: at(3, 30), settings: S, busy: false }).action, 'fix');
assert.equal(decide(risky, st(), { now, settings: S, busy: false, manual: true }).action, 'fix', 'confirmação na tela vale fora da janela');

// modos
const notifyOnly = { ...S, rules: { ...S.rules, containers: 'notify' as const } };
assert.equal(decide(safe, st(), { now, settings: notifyOnly, busy: false }).action, 'notify');
assert.equal(decide(safe, st(), { now, settings: { ...S, enabled: false }, busy: false }).action, 'notify');

// ---- containers do sistema
const probeOut = [
  'C velix-traefik exited|traefik|/opt/velix/traefik|traefik',
  'C velix-pages running|velix-pages|/opt/velix/traefik/pages|pages',
  'C velix-postgres missing',
  'C velix-web missing',
  'F traefik 1',
  'F pages 1',
  'F shared ',
  'U inactive',
  '##end',
].join('\n');
const probe = parseContainersProbe(probeOut)!;
assert.equal(probe.containers['velix-traefik']!.status, 'exited');
assert.equal(probe.containers['velix-postgres'], null);
assert.equal(probe.traefikCompose, true);
assert.equal(probe.sharedProxy, false);
assert.equal(probe.updating, false);
assert.equal(parseContainersProbe('C velix-traefik running'), null, 'saída cortada');
assert.equal(parseContainersProbe(probeOut.replace('U inactive', 'U active'))!.updating, true);
assert.ok(containersProbeCommand().endsWith('echo "##end"'));

// nó remoto: Traefik e páginas; nada do painel (no reserva ele fica desligado)
const remote = expectedContainers({ isPanelHost: false, sharedProxy: false, traefikCompose: true, pagesCompose: true });
assert.deepEqual(remote.map((c) => c.name), ['velix-traefik', 'velix-pages']);
const stopped = stoppedContainers(probe, remote);
assert.deepEqual(stopped.map((x) => `${x.c.name}=${x.state}`), ['velix-traefik=exited']);
// servidor do painel com proxy compartilhado: Traefik é serviço do compose do painel
const panel = expectedContainers({ isPanelHost: true, sharedProxy: true, traefikCompose: false, pagesCompose: true });
assert.deepEqual(panel.map((c) => c.name), ['velix-traefik', 'velix-pages', 'velix-postgres', 'velix-web']);
assert.equal(panel[0].dir, '/opt/velix');
assert.equal(panel[0].project, 'velix-system');
assert.deepEqual(expectedContainers({ isPanelHost: false, sharedProxy: false, traefikCompose: false, pagesCompose: false }), [], 'servidor sem Traefik');

// comando de subir: projeto certo, um serviço só, nunca --remove-orphans
const cmd = composeUpCommand(remote[0], probe.containers['velix-traefik']);
assert.equal(cmd, `cd '/opt/velix/traefik' && sudo docker compose -p 'traefik' up -d 'traefik'`);
const panelCmd = composeUpCommand(panel[3], null);
assert.match(panelCmd, /^cd '\/opt\/velix' && sudo docker compose -p 'velix-system' \$\(sudo test -f '\/opt\/velix\/\.env' && echo --env-file \.env\) up -d --no-build 'web'$/);
for (const c of [...remote, ...panel]) assert.ok(!composeUpCommand(c, null).includes('remove-orphans'), c.name);
// container criado com outro projeto (ex.: "velix"): usa o dos rótulos
assert.match(composeUpCommand(panel[3], { project: 'velix', dir: '/opt/velix', service: 'web' }), /-p 'velix' /);

// ---- push sem deploy (webhook perdido)
const t0 = at(12, 0);
const run = (sha: string | null, o: Partial<{ status: string; trigger: string; startedAt: Date }> = {}) => ({
  commitSha: sha,
  status: 'SUCCESS',
  trigger: 'webhook',
  startedAt: new Date(t0.getTime() - 3_600_000),
  finishedAt: new Date(t0.getTime() - 3_500_000),
  ...o,
});
const head = 'b'.repeat(40);
assert.ok(missedDeploy({ remoteSha: head, runs: [run('a'.repeat(40))], deploying: false, now: t0 }), 'commit novo, nenhum deploy dele');
assert.equal(missedDeploy({ remoteSha: head, runs: [run(head)], deploying: false, now: t0 }), null, 'já em dia');
assert.equal(missedDeploy({ remoteSha: head, runs: [run('b'.repeat(7))], deploying: false, now: t0 }), null, 'sha curto conta');
assert.equal(missedDeploy({ remoteSha: head, runs: [run('a'.repeat(40)), run(head, { status: 'ERROR' })], deploying: false, now: t0 }), null, 'esse commit já falhou: é da pessoa');
assert.equal(missedDeploy({ remoteSha: head, runs: [run('a'.repeat(40), { trigger: 'rollback' })], deploying: false, now: t0 }), null, 'voltou de propósito');
assert.equal(missedDeploy({ remoteSha: head, runs: [run('a'.repeat(40), { status: 'RUNNING' })], deploying: false, now: t0 }), null);
assert.equal(missedDeploy({ remoteSha: head, runs: [run('a'.repeat(40))], deploying: true, now: t0 }), null);
assert.equal(missedDeploy({ remoteSha: head, runs: [], deploying: false, now: t0 }), null, 'primeiro deploy é da pessoa');
const recent = { ...run('a'.repeat(40)), finishedAt: new Date(t0.getTime() - 60_000) };
assert.equal(missedDeploy({ remoteSha: head, runs: [recent], deploying: false, now: t0 }), null, 'webhook pode estar chegando');

// ---- outro ponto da cópia
assert.equal(pickOtherPoint(['p3', 'p2', 'p1'], 'p3'), 'p2');
assert.equal(pickOtherPoint(['p4', 'p3'], 'p3'), 'p4', 'chegou cópia nova: usa a mais nova');
assert.equal(pickOtherPoint(['p3'], 'p3'), null);

// ---- alertas: segura o normal enquanto tenta, abre quando desiste
const base = { title: 'X', detail: 'd', attempts: 0, gaveUpAt: null, lastError: null, alert: false };
let a = autoHealAlerts([{ ...base, key: 'replication-check:app1:db' }, { ...base, key: 'containers:s1:velix-traefik' }]);
assert.deepEqual([...a.held], ['repl-verify:app1:db']);
assert.equal(a.conditions.length, 0);
a = autoHealAlerts([
  { ...base, key: 'replication-check:app1:db', alert: true, gaveUpAt: now, attempts: 3 },
  { ...base, key: 'containers:s1:velix-traefik', alert: true, gaveUpAt: now, attempts: 3, lastError: 'porta 80 em uso' },
]);
assert.equal(a.held.size, 0, 'desistiu: o alerta normal abre com o motivo');
assert.deepEqual(a.conditions.map((c) => c.fingerprint), ['autoheal:containers:s1:velix-traefik']);
assert.match(a.conditions[0].body, /3 tentativa\(s\) sem resolver — porta 80 em uso/);

console.log('auto-heal.util: ok');

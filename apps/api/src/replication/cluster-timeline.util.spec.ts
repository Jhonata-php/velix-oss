/** Self-check da linha do tempo do failover: npx ts-node src/replication/cluster-timeline.util.spec.ts */
import assert from 'node:assert';
import { buildTimeline, fmtDuration, parseTimelineLines, TimelineEntry } from './cluster-timeline.util';

const e = (serverId: string, hms: string, type: string, app = '', detail = '', day = '2026-10-17'): TimelineEntry => ({
  ts: new Date(`${day}T${hms}Z`),
  serverId,
  type,
  app,
  detail,
});
const ctx = (over: Partial<Parameters<typeof buildTimeline>[1]> = {}) => ({
  kind: 'agent-failover',
  slug: 'orion',
  at: new Date('2026-10-17T22:50:57Z'),
  from: { id: 'ns1', name: 'NS1' },
  to: { id: 'ns2', name: 'NS2' },
  fencedAt: null,
  failedBackAt: null,
  appNames: new Map([['orion', 'Orion']]),
  ...over,
});

// teste real de 17/10 (19:38:47 em Brasília = 22:38:47Z): reinício com pausa de 10 min
const real = [
  // queda anterior, já encerrada — não entra
  e('ns2', '10:00:00', 'peer-down', '', 'auto 30'),
  e('ns2', '10:00:40', 'takeover-start', 'orion', 'NS1 fora do ar há 40 s'),
  e('ns2', '10:00:50', 'takeover-done', 'orion', 'dns_ok=1 dns_fail=0'),
  e('ns2', '10:05:00', 'peer-up'),
  e('ns1', '22:38:47', 'reboot'),
  e('ns2', '22:38:55', 'pause-start', '', '592'),
  e('ns2', '22:48:50', 'pause-end'),
  e('ns2', '22:49:31', 'peer-down', '', 'auto 30'),
  e('ns2', '22:50:21', 'takeover-start', 'orion', 'NS1 fora do ar há 50 s'),
  e('ns2', '22:50:40', 'takeover-up', 'orion'),
  e('ns2', '22:50:57', 'takeover-done', 'orion', 'dns_ok=1 dns_fail=0'),
  e('ns2', '22:50:58', 'takeover-start', 'velix-system', 'NS1 fora do ar há 50 s'),
  e('ns2', '22:51:05', 'takeover-up', 'velix-system'),
  e('ns2', '22:51:08', 'takeover-done', 'velix-system', 'dns_ok=0 dns_fail=1'),
  e('ns1', '22:53:00', 'boot'),
  e('ns2', '22:53:20', 'peer-up'),
  e('ns1', '22:53:22', 'fence', 'orion'),
  e('ns1', '22:53:22', 'fence', 'orion'),
  e('ns2', '23:40:00', 'panel-return-start', 'velix-system'),
  e('ns2', '23:40:30', 'panel-return-done', 'velix-system'),
  e('ns1', '23:40:40', 'panel-receive', 'velix-system'),
  e('ns1', '23:41:00', 'panel-up', 'velix-system'),
];
const tl = buildTimeline(real, ctx({ fencedAt: new Date('2026-10-17T22:53:40Z') }));
assert.equal(tl.hasAgentData, true);
assert.equal(tl.startedAt, '2026-10-17T22:38:47.000Z', 'começa quando o próprio NS1 anotou o reinício');
assert.equal(tl.startExact, true);
assert.equal(tl.detectMs, 8000);
assert.equal(tl.pause?.ms, (9 * 60 + 55) * 1000);
assert.equal(tl.pause?.plannedSec, 592);
assert.equal(tl.afterSec, 30);
assert.equal(fmtDuration(tl.downMs!), '12 min 10 s', 'Orion fora do início até o DNS trocado');
assert.equal(fmtDuration(tl.totalMs!), '12 min 21 s', 'até o último projeto (painel)');
assert.deepEqual(
  tl.apps.map((a) => [a.slug, a.name, fmtDuration(a.takeoverMs!), a.dnsOk, a.dnsFail]),
  [
    ['orion', 'Orion', '36 s', 1, 0],
    ['velix-system', 'Painel do Velix', '10 s', 0, 1],
  ],
);
assert.equal(tl.backAt, '2026-10-17T22:53:20.000Z');
const reasons = tl.waits.map((w) => `${fmtDuration(w.ms)} ${w.reason}`);
assert.ok(reasons.some((r) => r.startsWith('9 min 55 s esperou a pausa de reinício de 10 min')), reasons.join('\n'));
assert.ok(reasons.some((r) => r.startsWith('50 s esperou o tempo configurado de 30 s')), reasons.join('\n'));
assert.ok(reasons.some((r) => r.startsWith('41 s conferindo de novo')), reasons.join('\n'));
assert.ok(reasons.some((r) => r.startsWith('47 s subindo os 2 projetos')), reasons.join('\n'));
const titles = tl.steps.map((s) => s.title);
assert.equal(titles[0], 'NS1 começou a reiniciar');
assert.ok(!titles.some((x) => x.includes('10:00')), 'queda anterior fica de fora');
assert.equal(tl.steps.filter((s) => s.title.startsWith('NS2 começou a assumir')).length, 2, 'só a queda deste evento');
assert.equal(titles.filter((x) => x === 'Orion parado em NS1 (cerca)').length, 1, 'cerca repetida aparece uma vez');
assert.ok(!titles.some((x) => x.startsWith('Painel parou')), 'cerca já veio do vigia');
assert.ok(titles.includes('Painel no ar de novo em NS1'));
assert.ok(titles.includes('NS1 ligou de novo'));
assert.ok(tl.steps.find((s) => s.title.startsWith('Orion assumido'))!.mine);
assert.equal(tl.steps.find((s) => s.title.startsWith('Orion assumido'))!.sinceStartMs, 730_000);
for (let i = 1; i < tl.steps.length; i++) assert.ok(Date.parse(tl.steps[i].at) >= Date.parse(tl.steps[i - 1].at), 'em ordem');

// evento do painel: ancora no velix-system (registrado minutos depois, pelo painel reserva)
const panel = buildTimeline(real, ctx({ kind: 'panel-failover', slug: 'velix-system', at: new Date('2026-10-17T22:52:30Z') }));
assert.equal(fmtDuration(panel.downMs!), '12 min 21 s');

// queda de energia: sem aviso do NS1 — começa quando o NS2 notou; a volta pelo painel aparece
const crash = buildTimeline(
  [
    e('ns2', '12:00:05', 'peer-down', '', 'auto 60'),
    e('ns2', '12:01:06', 'takeover-start', 'orion', 'NS1 fora do ar há 61 s'),
    e('ns2', '12:01:20', 'takeover-fail', 'orion', 'falha ao subir'),
  ],
  ctx({ at: new Date('2026-10-17T12:01:21Z'), failedBackAt: new Date('2026-10-17T14:00:00Z') }),
);
assert.equal(crash.startExact, false);
assert.equal(crash.startedAt, '2026-10-17T12:00:05.000Z');
assert.equal(crash.apps[0].failed, 'falha ao subir');
assert.equal(crash.downMs, null, 'não assumiu: sem "ficou fora" calculado');
assert.ok(crash.waits[0].reason.includes('1 min 00 s'));
assert.ok(crash.steps.some((s) => s.tone === 'fail'));
assert.equal(crash.steps[crash.steps.length - 1].title, 'Orion voltou para NS1');

// modo confirmar: espera alguém assumir
const confirm = buildTimeline(
  [e('ns2', '12:00:05', 'peer-down', '', 'confirm 60'), e('ns2', '12:30:00', 'takeover-start', 'orion', 'manual em NS2'), e('ns2', '12:30:10', 'takeover-done', 'orion', 'dns_ok=1 dns_fail=0')],
  ctx({ at: new Date('2026-10-17T12:30:10Z') }),
);
assert.ok(confirm.waits.some((w) => w.reason === 'esperou alguém assumir (modo confirmar)'));
assert.equal(fmtDuration(confirm.downMs!), '30 min 05 s');

// sem nada do vigia (failover pelo painel, versão antiga): vazio
const none = buildTimeline([], ctx());
assert.equal(none.hasAgentData, false);
assert.equal(none.downMs, null);

// leitura do arquivo: só JSON com tipo conhecido e horário
const parsed = parseTimelineLines(
  '{"ts":"2026-10-17T22:38:47Z","node":"NS1","type":"reboot","app":"","detail":""}\nlixo\n{"ts":"x","type":"boot"}\n{"ts":"2026-10-17T22:38:47Z","type":"rm -rf"}\n{"ts":"2026-10-17T22:38:4',
);
assert.deepEqual(parsed, [{ ts: '2026-10-17T22:38:47Z', node: 'NS1', type: 'reboot', app: '', detail: '' }]);
assert.equal(fmtDuration(45_400), '45 s');
assert.equal(fmtDuration(3_720_000), '1 h 02 min');

console.log('cluster-timeline self-check OK');

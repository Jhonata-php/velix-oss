/** Self-check: npx ts-node src/replication/readiness.util.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { buildReadiness, parseReadinessProbe, readinessProbeCommand, type ReadinessInput, type ReadinessNodeInput } from './readiness.util';

const G = 1024 ** 3;
const NOW = Date.parse('2026-10-18T12:00:00Z');

/** Saída falsa do readinessProbeCommand. */
function out(o: Partial<{ cap: string; timer: string; boot: string; hash: string; peer: string; updater: string; nocow: string }> = {}) {
  const v = {
    cap: `VELIX_CAP ${40 * G} ${20 * G} ${60 * G} ${100 * G}`,
    timer: 'active',
    boot: 'enabled',
    hash: 'abc',
    peer: 'up 1760788800',
    updater: 'active',
    nocow: 'OK /r/@live/mysql/data',
    ...o,
  };
  return Object.entries(v)
    .map(([k, x]) => `##${k}\n${x}`)
    .join('\n') + '\n##end\n';
}

function node(name: string, o: Partial<ReadinessNodeInput> & { raw?: string } = {}): ReadinessNodeInput {
  const { raw, ...rest } = o;
  return {
    id: name.toLowerCase(),
    name,
    probe: parseReadinessProbe(raw ?? out()),
    dbs: [],
    expectedHash: 'abc',
    agentSyncError: null,
    panelRole: null,
    ...rest,
  };
}

const healthy = (a: string, b: string) => ({ sourceName: a, targetName: b, health: 'HEALTHY' as const, lastSyncAt: new Date(NOW - 2 * 60_000), lastSyncError: null });
const base = (o: Partial<ReadinessInput> = {}): ReadinessInput => ({
  nodes: [node('NS1'), node('NS2')],
  mirrors: [healthy('NS1', 'NS2'), healthy('NS2', 'NS1')],
  standby: null,
  ...o,
});
const get = (r: ReturnType<typeof buildReadiness>, key: string) => r.items.find((i) => i.key === key)!;

// leitura: seções, sem fim = sem acesso
{
  const p = parseReadinessProbe(out({ peer: 'down 123' }))!;
  assert.equal(p.peer, 'down 123');
  assert.equal(p.timer, 'active');
  assert.equal(parseReadinessProbe('##cap\nVELIX_CAP 1 2 3 4\n##timer\nactive'), null, 'saída cortada não vale');
  // o comando de verdade roda em bash mesmo sem systemctl/btrfs e sempre fecha com ##end
  const res = execFileSync('bash', ['-c', readinessProbeCommand(['/nao/existe'])], { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const parsed = parseReadinessProbe(res);
  assert.ok(parsed, res);
  assert.equal(parsed.timer, '');
}

// tudo certo: verde, sem item de painel
{
  const r = buildReadiness(base(), NOW);
  assert.equal(r.level, 'ok', JSON.stringify(r.items.filter((i) => i.level !== 'ok'), null, 1));
  assert.deepEqual(r.items.map((i) => i.key), ['replication', 'databases', 'space', 'agent', 'peers']);
  assert.ok(r.items.every((i) => i.fix === null && i.actions.length === 0));
  assert.match(get(r, 'replication').details[0].text, /há 2 min/);
}

// 1. replicação: erro do ciclo, sentido faltando
{
  const r = buildReadiness(base({ mirrors: [{ ...healthy('NS1', 'NS2'), health: 'DEGRADED', lastSyncError: 'send falhou' }] }), NOW);
  const it = get(r, 'replication');
  assert.equal(it.level, 'fail');
  assert.match(it.details[0].text, /send falhou/);
  assert.ok(it.details.some((d) => d.level === 'warn' && /NS2 não tem cópia/.test(d.text)));
  assert.ok(it.fix);
}

// 2. bancos no modo antigo → botão "Ajustar agora" no nó certo
{
  const dbs = [{ label: 'loja / mysql', dirs: ['/r/@live/mysql/data'] }];
  const r = buildReadiness(base({ nodes: [node('NS1', { dbs, raw: out({ nocow: '- /r/@live/mysql/data' }) }), node('NS2', { dbs })] }), NOW);
  const it = get(r, 'databases');
  assert.equal(it.level, 'fail');
  assert.match(it.details[0].text, /loja \/ mysql grava no modo antigo/);
  assert.equal(it.details[1].level, 'ok');
  assert.deepEqual(it.actions, [{ kind: 'optimize-databases', serverId: 'ns1', label: 'Ajustar agora em NS1' }]);
  // sem acesso ao nó com banco: não dá pra garantir
  const r2 = buildReadiness(base({ nodes: [node('NS1', { dbs, probe: null }), node('NS2')] }), NOW);
  assert.equal(get(r2, 'databases').level, 'fail');
}

// 3. espaço: imagem baixa que cresce sozinha (amarelo), sem folga pra crescer (vermelho), disco cheio
{
  const grow = buildReadiness(base({ nodes: [node('NS1', { raw: out({ cap: `VELIX_CAP ${2 * G} ${18 * G} ${20 * G} ${100 * G}` }) }), node('NS2')] }), NOW);
  assert.equal(get(grow, 'space').level, 'warn');
  assert.match(get(grow, 'space').details[0].text, /cresce sozinha para 30 GB/);
  const stuck = buildReadiness(base({ nodes: [node('NS1', { raw: out({ cap: `VELIX_CAP ${2 * G} ${18 * G} ${20 * G} ${5.5 * G}` }) }), node('NS2')] }), NOW);
  assert.equal(get(stuck, 'space').level, 'fail');
  assert.match(get(stuck, 'space').details[0].text, /sem folga|não tem folga/);
  const full = buildReadiness(base({ nodes: [node('NS1'), node('NS2', { raw: out({ cap: `VELIX_CAP ${40 * G} ${1 * G} ${60 * G} ${2 * G}` }) })] }), NOW);
  assert.equal(get(full, 'space').level, 'fail');
  assert.match(get(full, 'space').details[1].text, /NS2: disco do servidor quase cheio/);
  const noImage = buildReadiness(base({ nodes: [node('NS1', { raw: out({ cap: '' }) }), node('NS2')] }), NOW);
  assert.equal(get(noImage, 'space').level, 'fail');
}

// 4 e 7. painel reserva e atualizador (só no par do painel)
{
  const status = { peer: 'NS2', ready: true, version: '1.40.45', panelVersion: '1.40.45', preparedAt: new Date(NOW - 3 * 60_000).toISOString(), error: null, running: false };
  const nodes: ReadinessInput['nodes'] = [node('NS1', { panelRole: 'origin' }), node('NS2', { panelRole: 'standby', raw: out({ updater: 'inactive' }) })];
  const r = buildReadiness(base({ nodes, standby: { runningOnStandby: false, panelServerId: 'ns1', status } }), NOW);
  assert.deepEqual(r.items.map((i) => i.key), ['replication', 'databases', 'space', 'panel-standby', 'agent', 'peers', 'updater']);
  assert.equal(get(r, 'panel-standby').level, 'ok');
  const up = get(r, 'updater');
  assert.equal(up.level, 'fail');
  assert.match(up.details[1].text, /NS2 \(reserva\): velix-updater.path inactive/);
  assert.equal(r.level, 'fail');

  const old = buildReadiness(base({ nodes, standby: { runningOnStandby: false, panelServerId: 'ns1', status: { ...status, ready: false, version: '1.40.44' } } }), NOW);
  assert.equal(get(old, 'panel-standby').level, 'fail');
  assert.match(get(old, 'panel-standby').details[0].text, /1\.40\.44, painel na 1\.40\.45/);
  assert.deepEqual(get(old, 'panel-standby').actions, [{ kind: 'prepare-standby', serverId: 'ns1', label: 'Preparar painel reserva' }]);
  // logo depois de atualizar: o Velix ainda vai preparar sozinho — atenção, não falha
  const soon = buildReadiness(base({ nodes, standby: { runningOnStandby: false, panelServerId: 'ns1', status: { ...status, ready: false, version: '1.40.44', issue: 'na versão 1.40.44, painel na 1.40.45', autoPending: true } } }), NOW);
  assert.equal(get(soon, 'panel-standby').level, 'warn');
  assert.match(get(soon, 'panel-standby').details[0].text, /prepara sozinho em até 5 min/);
  // imagens apagadas no reserva: falha com o motivo
  const imgs = buildReadiness(base({ nodes, standby: { runningOnStandby: false, panelServerId: 'ns1', status: { ...status, ready: false, issue: 'imagens do painel faltando no reserva (api)' } } }), NOW);
  assert.equal(get(imgs, 'panel-standby').level, 'fail');
  assert.match(get(imgs, 'panel-standby').details[0].text, /faltando no reserva \(api\)/);
  const noSsh = buildReadiness(base({ nodes, standby: { runningOnStandby: false, panelServerId: 'ns1', status: { ...status, reachable: false } } }), NOW);
  assert.match(get(noSsh, 'panel-standby').details[0].text, /sem acesso SSH/);
  const away = buildReadiness(base({ nodes, standby: { runningOnStandby: true, panelServerId: 'ns2', status: null } }), NOW);
  assert.equal(get(away, 'panel-standby').level, 'warn');
  assert.deepEqual(get(away, 'panel-standby').actions, []);
}

// 5. vigia: hash diferente, timer parado, boot desabilitado, painel recém-subido
{
  const r = buildReadiness(
    base({ nodes: [node('NS1', { raw: out({ hash: 'velho', timer: 'inactive' }), agentSyncError: 'gravar /etc/velix/node.env: sem espaço' }), node('NS2', { raw: out({ boot: 'disabled' }) })] }),
    NOW,
  );
  const it = get(r, 'agent');
  assert.equal(it.level, 'fail');
  assert.match(it.details[0].text, /desatualizado \(gravar .*sem espaço\); timer velix-node.timer inactive/);
  assert.match(it.details[1].text, /unidade de boot disabled/);
  assert.deepEqual(it.actions, [{ kind: 'sync-agents', label: 'Atualizar vigias' }]);
  const fresh = buildReadiness(base({ nodes: [node('NS1', { expectedHash: null }), node('NS2')] }), NOW);
  assert.equal(get(fresh, 'agent').level, 'warn', 'sem conferência do painel ainda: amarelo, não vermelho');
  const never = buildReadiness(base({ nodes: [node('NS1', { raw: out({ hash: '' }) }), node('NS2')] }), NOW);
  assert.match(get(never, 'agent').details[0].text, /nunca instalado/);
}

// 6. os nós se enxergando
{
  const r = buildReadiness(base({ nodes: [node('NS1', { raw: out({ peer: 'down 1760788800' }) }), node('NS2', { raw: out({ peer: '' }) })] }), NOW);
  const it = get(r, 'peers');
  assert.equal(it.level, 'fail');
  assert.match(it.details[0].text, /NS1 acha que NS2 caiu/);
  assert.equal(it.details[1].level, 'warn');
  // sem acesso a um nó: vermelho em todo item que depende dele
  const off = buildReadiness(base({ nodes: [node('NS1'), node('NS2', { probe: null })] }), NOW);
  for (const k of ['space', 'agent', 'peers']) assert.match(get(off, k).details[1].text, /NS2: sem acesso SSH/, k);
}

console.log('readiness.util self-check OK');

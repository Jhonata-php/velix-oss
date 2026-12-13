/**
 * Self-check da confirmação de estabilidade pós-deploy — sem framework:
 *   npx ts-node src/applications/deploy-stability.util.spec.ts
 */
import assert from 'node:assert';
import {
  STABLE_WINDOW_MS,
  stabilityInspectCommand,
  parseStabilitySamples,
  evaluateStability,
  containerLogTailCommand,
  unstableDeployMessage,
} from './deploy-stability.util';

const T0 = '2026-10-25T12:00:00.000000000Z';
const T1 = '2026-10-25T12:00:09.000000000Z';
const line = (status: string, restarting: boolean, count: number, startedAt: string, health = '') =>
  `/proj_app|${status}|${restarting}|${count}|${startedAt}|${health}`;

assert.ok(stabilityInspectCommand(['proj_app']).startsWith("sudo docker inspect --format '"));
assert.ok(stabilityInspectCommand(['proj_app']).endsWith(' proj_app'));

const parsed = parseStabilitySamples(`${line('running', false, 2, T0, 'healthy')}\n\nlixo\n`);
assert.deepEqual(parsed.get('proj_app'), { name: 'proj_app', status: 'running', restarting: false, restartCount: 2, startedAt: T0, health: 'healthy' });
assert.equal(parsed.size, 1);

const base = parseStabilitySamples(line('running', false, 0, T0));
const at = (l: string, ms: number) => evaluateStability(base, parseStabilitySamples(l), ['proj_app'], ms);

// fica de pé a janela inteira → estável; antes disso, espera
assert.deepEqual(at(line('running', false, 0, T0), 5_000), { state: 'waiting' });
assert.deepEqual(at(line('running', false, 0, T0), STABLE_WINDOW_MS), { state: 'stable' });

// o caso relatado: subiu, caiu e o restart policy trouxe de volta
const crashed = at(line('running', false, 1, T1), 10_000);
assert.equal(crashed.state, 'unstable');
assert.equal(at(line('running', false, 0, T1), 10_000).state, 'unstable', 'StartedAt mudou = reiniciou');
assert.equal(at(line('restarting', true, 3, T1), 10_000).state, 'unstable');
assert.equal(at(line('exited', false, 0, T0), 10_000).state, 'unstable');
assert.equal(evaluateStability(base, new Map(), ['proj_app'], 10_000).state, 'unstable', 'container sumiu');

// healthcheck: starting segura além da janela, unhealthy derruba, healthy libera
assert.deepEqual(at(line('running', false, 0, T0, 'starting'), STABLE_WINDOW_MS * 2), { state: 'waiting' });
assert.equal(at(line('running', false, 0, T0, 'unhealthy'), 10_000).state, 'unstable');
assert.deepEqual(at(line('running', false, 0, T0, 'healthy'), STABLE_WINDOW_MS), { state: 'stable' });

// mensagem do histórico leva o fim do log
assert.equal(containerLogTailCommand('proj_app'), 'sudo docker logs --tail 30 proj_app 2>&1');
const msg = unstableDeployMessage({ container: 'proj_app', reason: 'o container caiu' }, 'Error: listen EADDRINUSE\n');
assert.ok(msg.includes('proj_app') && msg.includes('Últimas linhas do log:\nError: listen EADDRINUSE'));
assert.ok(!unstableDeployMessage({ container: 'x', reason: 'y' }, '  ').includes('Últimas linhas'));

console.log('deploy-stability self-check OK');

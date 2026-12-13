/** Self-check da linha do tempo que o vigia grava (script inteiro em bash, com ssh/curl/docker falsos):
 * npx ts-node src/replication/agent-timeline.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderNodeAgent } from './node-agent.template';
import { parseTimelineLines } from './cluster-timeline.util';

const d = mkdtempSync(join(tmpdir(), 'agent-tl-'));
const node = join(d, 'node');
for (const p of ['node/apps', 'node/inbox', 'bin', 'mount', 'apps/orion']) mkdirSync(join(d, p), { recursive: true });
writeFileSync(
  join(d, 'node.env'),
  `NODE_NAME='NS2'\nNODE_IP='2.2.2.2'\nPEER_NAME='NS1'\nPEER_HOST='127.0.0.1'\nPEER_IP='1.1.1.1'\nPEER_PORT='1'\nPEER_USER='x'\nMODE='auto'\nAFTER_SEC='30'\nSWITCH_DNS='1'\nCF_TOKEN=''\nPUSH_URL=''\nPUSH_KEY=''\n`,
);
writeFileSync(join(node, 'apps', 'orion.env'), "NAME='Orion'\nOWNER='NS1'\nSERVICES='orion'\n");
writeFileSync(join(node, 'apps', 'orion.dns'), 'z1 r1 orion.example.com\n');
writeFileSync(join(d, 'apps', 'orion', 'docker-compose.yml'), 'services: {}\n');
const peerDown = () => writeFileSync(join(d, 'bin', 'ssh'), '#!/bin/bash\nexit 255\n');
peerDown();
writeFileSync(join(d, 'bin', 'timeout'), '#!/bin/bash\nexit 1\n');
writeFileSync(join(d, 'bin', 'curl'), `#!/bin/bash\ncase "$*" in *orion.example.com*) printf 522;; esac\nexit 0\n`);
writeFileSync(join(d, 'bin', 'docker'), `#!/bin/bash\necho "$*" >> ${d}/docker.calls\nexit 0\n`);
for (const f of ['ssh', 'timeout', 'curl', 'docker']) chmodSync(join(d, 'bin', f), 0o755);
const script = renderNodeAgent()
  .replace(/\/etc\/velix\/node\.env/g, join(d, 'node.env'))
  .replace(/\/var\/lib\/velix\/node/g, node)
  .replace(/\/var\/lib\/velix\/repl/g, join(d, 'mount'))
  .replace(/\/opt\/velix\/apps/g, join(d, 'apps'))
  .replace(/\/opt\/velix\/traefik\/dynamic/g, join(d, 'routes'))
  .replace(/flock -w 120 8 \|\| exit 0/, 'true');
writeFileSync(join(d, 'agent.sh'), script);
const run = (cmd = 'check') =>
  execFileSync('bash', [join(d, 'agent.sh'), cmd], { env: { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}` }, stdio: 'pipe' });
const now = () => Math.floor(Date.now() / 1000);
const timeline = () => (existsSync(join(node, 'timeline.jsonl')) ? readFileSync(join(node, 'timeline.jsonl'), 'utf8') : '');
const types = () => parseTimelineLines(timeline()).map((e) => `${e.type}${e.app ? ':' + e.app : ''}`);

// 1. o outro avisou que ia reiniciar: começa a pausa (uma linha só, com quanto falta)
writeFileSync(join(node, 'inbox', 'pausa'), String(now() + 600));
run();
run();
assert.deepEqual(types(), ['pause-start'], timeline());
const ps = parseTimelineLines(timeline())[0];
assert.ok(Number(ps.detail) >= 595 && Number(ps.detail) <= 600, `quanto falta da pausa: ${ps.detail}`);
assert.equal(ps.node, 'NS2');
assert.ok(!Number.isNaN(Date.parse(ps.ts)) && ps.ts.endsWith('Z'), 'horário em UTC');

// 2. pausa acabou e ele não voltou: fim da pausa + queda notada (com o tempo configurado)
writeFileSync(join(node, 'inbox', 'pausa'), String(now() - 1));
run();
assert.deepEqual(types(), ['pause-start', 'pause-end', 'peer-down']);
assert.equal(parseTimelineLines(timeline())[2].detail, 'auto 30');
run();
assert.deepEqual(types(), ['pause-start', 'pause-end', 'peer-down'], 'contando: não repete');

// 3. passou o tempo: assume — início, serviços de pé, DNS (sem token: falha contada)
writeFileSync(join(node, 'peer-down-since'), String(now() - 40));
run();
assert.deepEqual(types(), ['pause-start', 'pause-end', 'peer-down', 'takeover-start:orion', 'takeover-up:orion', 'takeover-done:orion']);
const done = parseTimelineLines(timeline())[5];
assert.equal(done.detail, 'dns_ok=0 dns_fail=1');
assert.ok(parseTimelineLines(timeline())[3].detail.startsWith('NS1 fora do ar há '), 'motivo de assumir');

// 4. o outro voltou: uma linha "voltou", uma vez
writeFileSync(join(d, 'bin', 'ssh'), '#!/bin/bash\ncase "$*" in *status) echo "VELIX_NODE ok taken=";; esac\n');
run();
run();
assert.deepEqual(types().slice(6), ['peer-up']);

// 5. falha ao subir vira etapa com o motivo
peerDown();
writeFileSync(join(node, 'apps', 'vega.env'), "NAME='Vega'\nOWNER='NS1'\nSERVICES='vega'\n");
writeFileSync(join(node, 'peer-down-since'), String(now() - 40));
run();
assert.ok(types().includes('takeover-fail:vega'), timeline());
assert.ok(parseTimelineLines(timeline()).find((e) => e.type === 'takeover-fail')!.detail.includes('nunca foi preparado'));

// toda linha é JSON válido, inclusive com aspas/barra no nome do nó
writeFileSync(join(d, 'node.env'), readFileSync(join(d, 'node.env'), 'utf8').replace(`NODE_NAME='NS2'`, `NODE_NAME='N"S\\2'`));
run('boot');
const last = timeline().trim().split('\n').pop()!;
assert.equal(JSON.parse(last).node, 'N"S\\2');
assert.equal(JSON.parse(last).type, 'boot');
for (const l of timeline().trim().split('\n')) JSON.parse(l);

console.log('agent-timeline self-check OK');

/** Self-check da decisão de queda do vigia (script inteiro em bash, com ssh/curl/docker falsos):
 * npx ts-node src/replication/agent-check.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderNodeAgent } from './node-agent.template';

function scenario(o: { edgeCode: string; internet: boolean; paused?: boolean; port443?: boolean; sites?: number; slowSec?: number }) {
  const d = mkdtempSync(join(tmpdir(), 'agent-'));
  const node = join(d, 'node');
  mkdirSync(join(node, 'apps'), { recursive: true });
  mkdirSync(join(node, 'inbox'), { recursive: true });
  mkdirSync(join(d, 'bin'));
  mkdirSync(join(d, 'mount'));
  writeFileSync(join(d, 'node.env'), `NODE_NAME='NS2'\nNODE_IP='2.2.2.2'\nPEER_NAME='NS1'\nPEER_HOST='127.0.0.1'\nPEER_IP='1.1.1.1'\nPEER_PORT='1'\nPEER_USER='x'\nMODE='auto'\nAFTER_SEC='30'\nSWITCH_DNS='1'\nCF_TOKEN=''\nPUSH_URL=''\nPUSH_KEY=''\n`);
  writeFileSync(join(node, 'apps', 'orion.env'), "NAME='Orion'\nOWNER='NS1'\nSERVICES='orion'\n");
  writeFileSync(join(node, 'apps', 'orion.dns'), 'z1 r1 orion.example.com\n');
  for (let i = 1; i < (o.sites ?? 1); i++) writeFileSync(join(node, 'apps', `app${i}.dns`), `z1 r${i} app${i}.example.com\n`);
  if (o.paused) writeFileSync(join(node, 'inbox', 'pausa'), String(Math.floor(Date.now() / 1000) + 600));
  // ssh pro outro falha (fora do ar); porta 443 do 127.0.0.1:443 fechada no teste
  writeFileSync(join(d, 'bin', 'ssh'), '#!/bin/bash\nexit 255\n');
  writeFileSync(join(d, 'bin', 'timeout'), `#!/bin/bash\nexit ${o.port443 ? 0 : 1}\n`);
  writeFileSync(
    join(d, 'bin', 'curl'),
    `#!/bin/bash
case "$*" in
  *api.cloudflare.com*|*1.1.1.1/*) ${o.internet ? 'exit 0' : 'exit 7'};;
  *.example.com*) sleep ${o.slowSec ?? 0}; printf '${o.edgeCode}'; [ '${o.edgeCode}' = 000 ] && exit 28; exit 0;;
esac
exit 0
`,
  );
  writeFileSync(join(d, 'bin', 'docker'), '#!/bin/bash\necho "$*" >> ' + join(d, 'docker.calls') + '\nexit 0\n');
  for (const f of ['ssh', 'timeout', 'curl', 'docker']) chmodSync(join(d, 'bin', f), 0o755);
  const script = renderNodeAgent()
    .replace(/\/etc\/velix\/node\.env/g, join(d, 'node.env'))
    .replace(/\/var\/lib\/velix\/node/g, node)
    .replace(/\/var\/lib\/velix\/repl/g, join(d, 'mount'))
    .replace(/flock -w 120 8 \|\| exit 0/, 'true');
  writeFileSync(join(d, 'agent.sh'), script);
  const t0 = Date.now();
  execFileSync('bash', [join(d, 'agent.sh'), 'check'], { env: { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}` }, stdio: 'pipe' });
  const secs = (Date.now() - t0) / 1000;
  return {
    secs,
    state: readFileSync(join(node, 'peer-state'), 'utf8').split(' ')[0],
    counting: existsSync(join(node, 'peer-down-since')),
    avisos: readdirSync(join(node, 'outbox')).map((f) => readFileSync(join(node, 'outbox', f), 'utf8')),
  };
}

let r = scenario({ edgeCode: '522', internet: true });
assert.deepEqual({ state: r.state, counting: r.counting }, { state: 'down', counting: true }, 'Cloudflare diz "origem fora": conta a queda');
assert.equal(r.avisos.length, 1, 'avisa na hora que notou a queda');
assert.ok(r.avisos[0].includes('NS1 fora do ar') && r.avisos[0].includes('em 30 s'), r.avisos[0]);
r = scenario({ edgeCode: '200', internet: true });
assert.deepEqual({ state: r.state, counting: r.counting }, { state: 'edge-up', counting: false }, 'site responde pela Cloudflare: não é queda');
assert.equal(r.avisos.length, 0, 'sem queda, sem aviso');
r = scenario({ edgeCode: '000', internet: true });
assert.equal(r.state, 'down', 'domínio sem proxy (vai direto no servidor caído) não dá veto');
r = scenario({ edgeCode: '522', internet: true, paused: true });
assert.deepEqual({ state: r.state, counting: r.counting }, { state: 'paused', counting: false }, 'avisou que ia reiniciar: espera');
assert.ok(r.avisos.length === 1 && r.avisos[0].includes('NS1 está reiniciando') && r.avisos[0].includes('10 min'), 'avisa que está esperando o reinício');
r = scenario({ edgeCode: '522', internet: false });
assert.equal(r.state, 'isolated', 'sem internet aqui: não assume nada');
r = scenario({ edgeCode: '522', internet: true, port443: true });
assert.equal(r.state, 'ssh-down', 'porta 443 responde: só o SSH caiu, não conta queda');
// as testemunhas rodam juntas: 5 sites de 2 s levam ~2 s, não 10 s (limite folgado: máquina carregada) (no teste
// real de 18/10 cada volta com o outro fora levava ~50 s e a queda virou ~2 min)
r = scenario({ edgeCode: '000', internet: true, sites: 5, slowSec: 2 });
assert.equal(r.state, 'down');
assert.ok(r.secs < 8, `volta do vigia (em série seriam 10 s) com o outro fora: ${r.secs.toFixed(1)} s`);
r = scenario({ edgeCode: '200', internet: true, sites: 5, slowSec: 1 });
assert.equal(r.state, 'edge-up', 'um site respondendo entre vários ainda dá veto');
console.log('agent-check self-check OK');

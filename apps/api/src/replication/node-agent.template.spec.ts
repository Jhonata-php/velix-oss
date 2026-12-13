/** Self-check: npx ts-node src/replication/node-agent.template.spec.ts */
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { renderNodeAgent, renderNodeRpc, renderNodeConf, nodeRpcAuthorizedKeysLine, renderAppManifest, renderAppDns } from './node-agent.template';
import { renderCycleScript, renderReceiveWrapper } from './replication-daemon.template';
import { planCapacity, parseCapacityProbe } from './btrfs-prep.util';

// scripts com sintaxe de bash válida
for (const [name, script] of [
  ['vigia', renderNodeAgent()],
  ['rpc', renderNodeRpc()],
  ['ciclo', renderCycleScript({ standbyHost: 'root@h', sshKeyPath: '/k', subvolumes: ['a', 'b'] })],
  ['recebimento', renderReceiveWrapper()],
] as const) {
  const r = spawnSync('bash', ['-n'], { input: script });
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
}

const a = renderNodeAgent();
// só declara o outro fora com SSH E 443 sem resposta E internet aqui
assert.ok(a.includes('$PEER_SSH status'));
assert.ok(a.includes('</dev/tcp/$PEER_HOST/443'));
assert.ok(a.includes('sem internet neste servidor — não assume nada'));
// assume: dono antes de subir; cerca guarda os dados do nó que volta
assert.ok(a.indexOf('touch "$MOUNT/.own-$OWNS"') < a.indexOf('docker compose -p "$SLUG" up -d $SERVICES'));
assert.ok(a.includes('touch "$MOUNT/.fenced-$OWNS"'));
assert.ok(a.includes('[ "$OWNER" = "$PEER_NAME" ] || return 0'), 'só assume projeto do outro nó');
assert.ok(a.includes('if [ "$MODE" = "auto" ]'), 'modo confirmar só avisa');

// rpc só responde "status"
const rpc = renderNodeRpc();
assert.ok(rpc.includes('status)'));
assert.ok(rpc.includes('comando não permitido'));
assert.ok(nodeRpcAuthorizedKeysLine('ssh-ed25519 AAA x').startsWith('command="/usr/local/bin/velix-node-rpc",no-port-forwarding'));

// configuração: aspas simples sempre (o vigia faz `. node.env`)
const conf = renderNodeConf({
  nodeName: "NS'2", nodeIp: '1.2.3.4', peerName: 'NS1', peerHost: '5.6.7.8', peerPort: 22, peerUser: 'root',
  mode: 'auto', afterSec: 10, switchDns: true, cfToken: 't$(rm -rf /)', pushUrl: 'https://x/api/v1/push/send', pushKey: 'k',
});
assert.ok(conf.includes(`NODE_NAME='NS'\\''2'`));
assert.ok(conf.includes(`CF_TOKEN='t$(rm -rf /)'`), 'nada é expandido');
assert.ok(conf.includes(`AFTER_SEC='30'`), 'mínimo de 30 s');
const env = spawnSync('bash', ['-c', `${conf}\necho "$NODE_NAME|$CF_TOKEN|$MODE"`]);
assert.equal(env.stdout.toString().trim(), "NS'2|t$(rm -rf /)|auto");
assert.ok(renderAppManifest({ slug: 'x', name: 'Meu App', owner: 'NS1', services: ['db', 'web'] }).includes(`SERVICES='db web'`));
assert.equal(renderAppDns([{ zoneId: 'z', recordId: 'r', hostname: 'a.b' }]), 'z r a.b\n');

// espaço: cresce a imagem quando o disco tem folga, recusa com a conta quando não
const G = 1024 ** 3;
const probe = parseCapacityProbe('lixo\nVELIX_CAP 1000 2000 21474836480 128849018880\n')!;
assert.deepEqual(probe, { fsFree: 1000, fsUsed: 2000, imageSize: 20 * G, hostAvail: 120 * G });
const grow = planCapacity({ fsFree: 19 * G, fsUsed: G, imageSize: 20 * G, hostAvail: 121 * G }, 37 * G);
assert.ok(grow.ok && grow.growToGb && grow.growToGb >= 44 && grow.growToGb <= 46, `cresce pra caber 37 GB (${JSON.stringify(grow)})`);
assert.deepEqual(planCapacity({ fsFree: 19 * G, fsUsed: G, imageSize: 20 * G, hostAvail: 121 * G }, 1 * G), { ok: true, growToGb: null });
const no = planCapacity({ fsFree: 19 * G, fsUsed: G, imageSize: 20 * G, hostAvail: 26 * G }, 37 * G);
assert.ok(!no.ok && no.missingBytes > 20 * G, 'NS2 com 26 GB livres não recebe 37 GB');
// cerca: para os projetos em paralelo e não repete o aviso de projeto já cercado
{
  const { renderNodeAgent } = require('./node-agent.template');
  const body = renderNodeAgent();
  const fence = body.slice(body.indexOf('fence() {'), body.indexOf('cmd=check'));
  assert.ok(/stop \$ONLY\) >> "\$LOG" 2>&1 \|\| docker stop \$RUNNING >> "\$LOG" 2>&1 \|\| true \) &/.test(fence), 'stop em segundo plano');
  assert.ok(/\n  wait\n/.test(fence), 'espera todas as paradas antes de avisar');
  assert.ok(fence.includes('[ ! -e "$MOUNT/.fenced-$OWNS" ]'), 'aviso só do que ainda não tinha sido cercado');
}
// cerca do painel (velix-system): para web/api/postgres e deixa o Traefik — testado em bash de verdade com docker falso
{
  const { renderNodeAgent } = require('./node-agent.template');
  const { execFileSync } = require('node:child_process');
  const { mkdtempSync, writeFileSync, chmodSync, readFileSync, mkdirSync, existsSync } = require('node:fs');
  const { join } = require('node:path');
  const os = require('node:os');
  const body: string = renderNodeAgent();
  const fn = (name: string) => body.slice(body.indexOf(`${name}() {`), body.indexOf('\n}\n', body.indexOf(`${name}() {`)) + 3);
  const t = mkdtempSync(join(os.tmpdir(), 'fence-'));
  mkdirSync(join(t, 'bin'));
  mkdirSync(join(t, 'mount'));
  mkdirSync(join(t, 'opt', 'apps'), { recursive: true });
  writeFileSync(join(t, 'mount', '.own-velix-postgres'), '');
  // docker falso: lista os containers do painel (traefik incluso) e anota o resto
  writeFileSync(join(t, 'bin', 'docker'), `#!/bin/bash
echo "$*" >> ${t}/calls
case "$*" in
  *"--format"*) printf 'c-web web\\nc-api api\\nc-pg postgres\\nc-tr traefik\\n';;
  "ps -q"*) printf 'c-web\\nc-api\\nc-pg\\nc-tr\\n';;
esac
exit 0
`);
  chmodSync(join(t, 'bin', 'docker'), 0o755);
  const script = `set -uo pipefail
APPS=${t}/opt/apps; MOUNT=${t}/mount; DIR=${t}; LOG=${t}/log; PEER_NAME=NS2; NODE_NAME=NS1
valid() { case "$1" in ''|*[!A-Za-z0-9_-]*) return 1;; esac; return 0; }
log() { echo "$*" >> $LOG; }
notify() { echo "AVISO $*" >> ${t}/avisos; }
tl() { echo "$*" >> ${t}/timeline; }
${fn('fence')}
fence velix-system
fence velix-system`;
  writeFileSync(join(t, 'run.sh'), script);
  execFileSync('bash', [join(t, 'run.sh')], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } });
  const calls = readFileSync(join(t, 'calls'), 'utf8');
  assert.ok(calls.includes('compose -p velix-system stop web api postgres'), 'para só web/api/postgres do painel');
  assert.ok(!/stop.*c-tr|stop$/m.test(calls), 'Traefik do painel fica de pé');
  assert.ok(existsSync(join(t, 'mount', '.fenced-velix-postgres')), 'marca cerca no subvolume do banco do painel');
  assert.ok(!existsSync(join(t, 'mount', '.own-velix-postgres')), 'deixa de ser dono dos dados do painel');
  const avisos = readFileSync(join(t, 'avisos'), 'utf8');
  assert.ok(avisos.includes('velix-system'), 'avisa');
  assert.equal(avisos.trim().split('\n').length, 1, 'cerca de novo logo depois (boot) não repete o aviso');
  assert.ok(readFileSync(join(t, 'timeline'), 'utf8').startsWith('fence velix-system'), 'cerca vai pra linha do tempo');
}
// pausa só no reinício, boot sem religar o que o outro assumiu, política de
// volta quando o projeto roda aqui de novo — script inteiro em bash de verdade
{
  const { execFileSync } = require('node:child_process');
  const { mkdtempSync, writeFileSync, chmodSync, readFileSync, mkdirSync, existsSync, readdirSync } = require('node:fs');
  const { join } = require('node:path');
  const os = require('node:os');
  const setup = (o: { jobs?: string; taken?: string; peerUp?: boolean } = {}) => {
    const t = mkdtempSync(join(os.tmpdir(), 'agent-'));
    for (const d of ['bin', 'mount', 'node', 'docker/containers/c-db', 'docker/containers/c-tr', 'docker/containers/c-pg', 'docker/containers/c-x']) mkdirSync(join(t, d), { recursive: true });
    writeFileSync(join(t, 'node.env'), `NODE_NAME='NS1'\nNODE_IP='1.1.1.1'\nPEER_NAME='NS2'\nPEER_HOST='127.0.0.1'\nPEER_IP='2.2.2.2'\nPEER_PORT='1'\nPEER_USER='x'\nMODE='auto'\nAFTER_SEC='30'\nSWITCH_DNS='1'\nCF_TOKEN=''\nPUSH_URL=''\nPUSH_KEY=''\n`);
    const ctr = (id: string, project: string, service: string, pol: string) => {
      writeFileSync(join(t, 'docker/containers', id, 'config.v2.json'), `{"Config":{"Labels":{"com.docker.compose.project":"${project}","com.docker.compose.service":"${service}"}}}`);
      writeFileSync(join(t, 'docker/containers', id, 'hostconfig.json'), `{"Binds":[],"RestartPolicy":{"Name":"${pol}","MaximumRetryCount":0},"AutoRemove":false}`);
    };
    ctr('c-db', 'mysql', 'db', 'unless-stopped');
    ctr('c-tr', 'velix-system', 'traefik', 'unless-stopped');
    ctr('c-pg', 'velix-system', 'postgres', 'always');
    ctr('c-x', 'orion', 'orion', 'unless-stopped');
    const taken = o.taken ?? 'mysql,velix-system';
    writeFileSync(join(t, 'bin', 'ssh'), o.peerUp === false ? '#!/bin/bash\nexit 255\n' : `#!/bin/bash\necho "$*" >> ${t}/ssh.calls\ncase "$*" in *status) echo "VELIX_NODE ok taken=${taken}";; *) echo ok;; esac\n`);
    writeFileSync(join(t, 'bin', 'systemctl'), `#!/bin/bash\nprintf '%s\\n' "${o.jobs ?? ''}"\n`);
    // docker falso: inspect diz que c-db roda de novo (projeto mysql), resto anota
    writeFileSync(join(t, 'bin', 'docker'), `#!/bin/bash\necho "$*" >> ${t}/docker.calls\ncase "$*" in "inspect"*c-db) echo "mysql true";; "inspect"*c-pg) echo "velix-system false";; "inspect"*) exit 1;; esac\nexit 0\n`);
    for (const f of ['ssh', 'systemctl', 'docker']) chmodSync(join(t, 'bin', f), 0o755);
    const script = renderNodeAgent()
      .replace(/\/etc\/velix\/node\.env/g, join(t, 'node.env'))
      .replace(/\/var\/lib\/velix\/node/g, join(t, 'node'))
      .replace(/\/var\/lib\/velix\/repl/g, join(t, 'mount'))
      .replace(/DOCKER_ROOT=\/var\/lib\/docker/, `DOCKER_ROOT=${t}/docker`)
      .replace(/flock -w 120 8 \|\| exit 0/, 'true');
    writeFileSync(join(t, 'agent.sh'), script);
    const run = (cmd: string) => execFileSync('bash', [join(t, 'agent.sh'), cmd], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` }, stdio: 'pipe' });
    const read = (p: string) => (existsSync(join(t, p)) ? readFileSync(join(t, p), 'utf8') : '');
    return { t, run, read, readdirSync, writeFileSync, join };
  };

  // pausa: só pede pro outro esperar quando é reinício
  let s = setup({ jobs: ' 812 reboot.target start waiting' });
  s.run('pausa');
  assert.ok(s.read('ssh.calls').includes(' pausa'), 'reinício: pede pausa ao outro');
  assert.equal(JSON.parse(s.read('node/timeline.jsonl')).type, 'reboot', 'linha do tempo: hora exata do reinício');
  s = setup({ jobs: ' 790 poweroff.target start waiting' });
  s.run('pausa');
  assert.ok(!s.read('ssh.calls').includes(' pausa'), 'desligamento: não pede pausa — o outro assume no tempo configurado');
  assert.ok(s.read('node/agent.log').includes('não é reinício'));
  assert.equal(JSON.parse(s.read('node/timeline.jsonl')).type, 'shutdown');
  s = setup({ jobs: '' });
  s.run('pausa');
  assert.ok(!s.read('ssh.calls').includes(' pausa'), 'sem saber o que é: não pausa');

  // boot: tira a religação só do que o outro assumiu (painel: só web/api/postgres)
  s = setup();
  s.run('boot');
  assert.equal(JSON.parse(s.read('node/timeline.jsonl')).type, 'boot');
  assert.ok(s.read('docker/containers/c-db/hostconfig.json').includes('"RestartPolicy":{"Name":"no"'), 'mysql (assumido) não religa');
  assert.ok(s.read('docker/containers/c-pg/hostconfig.json').includes('"RestartPolicy":{"Name":"no"'), 'banco do painel (assumido) não religa');
  assert.ok(s.read('docker/containers/c-tr/hostconfig.json').includes('"Name":"unless-stopped"'), 'Traefik do painel religa');
  assert.ok(s.read('docker/containers/c-x/hostconfig.json').includes('"Name":"unless-stopped"'), 'projeto que o outro não assumiu religa');
  assert.ok(s.read('docker/containers/c-db/hostconfig.json').includes('"MaximumRetryCount":0},"AutoRemove":false}'), 'resto do JSON intacto');
  assert.deepEqual(s.read('node/norestart').trim().split('\n').sort(), ['c-db unless-stopped', 'c-pg always']);
  // outro sem resposta no boot: nada muda
  const off = setup({ peerUp: false });
  off.run('boot');
  assert.ok(off.read('docker/containers/c-db/hostconfig.json').includes('"Name":"unless-stopped"'), 'sem resposta do outro: Docker sobe como sempre');
  assert.equal(off.read('node/norestart'), '');

  // devolvido: mysql roda aqui de novo e o outro não tem mais → volta a política;
  // painel ainda parado → continua na lista
  s.writeFileSync(s.join(s.t, 'bin', 'ssh'), '#!/bin/bash\necho "VELIX_NODE ok taken="\n');
  s.run('check');
  assert.ok(s.read('docker.calls').includes('update --restart=unless-stopped c-db'), 'religa no boot de novo');
  assert.ok(!s.read('docker.calls').includes('update --restart=always c-pg'), 'parado: ainda não');
  assert.equal(s.read('node/norestart').trim(), 'c-pg always');
}
// aviso "-pre" (queda notada) sai da fila quando o "assumiu" entra
{
  const body = renderNodeAgent();
  const ta = body.slice(body.indexOf('takeover_all() {'), body.indexOf('fence() {'));
  assert.ok(ta.indexOf('rm -f "$DIR"/outbox/*-pre.json') < ta.indexOf('notify "$NODE_NAME assumiu'), 'troca os avisos de antes pelo de assumiu');
}
console.log('node-agent.template self-check OK');

// devolver o painel só pra quem tem a instalação dele (servidor novo no lugar da origem derrubava o painel)
assert.ok(renderNodeRpc().includes('painel-instalado)'), 'rpc responde se o painel está instalado');
assert.ok(/painel-instalado 2>\/dev\/null\)" = "sim" \] \|\| \{[^}]*exit 1/.test(renderNodeAgent()), 'devolver-painel recusa sem o painel no outro nó');
{
  const agent = renderNodeAgent();
  assert.ok(agent.indexOf('painel-instalado') < agent.indexOf('docker compose -p velix-system stop web api'), 'confere antes de parar o painel');
}

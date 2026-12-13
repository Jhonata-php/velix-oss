/** Self-check da máquina do tempo — os scripts bash rodam de verdade, com btrfs/docker/ssh falsos:
 * npx ts-node src/replication/time-machine.spec.ts */
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderCycleScript, normalizeRetention, pruneFunctions, DEFAULT_RETENTION } from './replication-daemon.template';
import { renderTmScript, parseTmList, buildSandboxRun, engineOf, validPoint, sandboxId, snapDate, pointTier, queryScript } from './time-machine.util';

const name = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const now = Date.now();

function bin(d: string, files: Record<string, string>) {
  mkdirSync(join(d, 'bin'), { recursive: true });
  for (const [f, body] of Object.entries(files)) {
    writeFileSync(join(d, 'bin', f), `#!/bin/bash\n${body}\n`);
    chmodSync(join(d, 'bin', f), 0o755);
  }
}

// btrfs falso: subvolume = pasta; snapshot = cópia; registra as remoções
const FAKE_BTRFS = (d: string) => `
echo "$*" >> ${join(d, 'btrfs.calls')}
case "$1 $2" in
  "subvolume show") [ -d "\${@: -1}" ];;
  "subvolume snapshot") SRC="\${@: -2:1}"; DST="\${@: -1}"; [ -d "$SRC" ] && cp -R "$SRC" "$DST";;
  "subvolume delete") rm -rf "$3";;
  "send -q") echo "dados";;
  *) exit 0;;
esac`;

// ---- epoch do bash (sem date -d) bate com o do JS --------------------------
{
  const d = mkdtempSync(join(tmpdir(), 'tm-ep-'));
  const samples = [Date.UTC(2024, 1, 29, 23, 59, 59), Date.UTC(2026, 0, 1, 0, 0, 0), Date.UTC(2026, 9, 19, 14, 3, 5), Date.UTC(2100, 2, 1, 12, 0, 0), now];
  writeFileSync(join(d, 'ep.sh'), `MOUNT=/x\n${pruneFunctions(DEFAULT_RETENTION)}\nfor T in "$@"; do ep "$T"; done\n`);
  bin(d, { df: 'echo "Use%"; echo " 10%"' });
  const out = execFileSync('bash', [join(d, 'ep.sh'), ...samples.map(name)], { env: { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}` } })
    .toString()
    .trim()
    .split('\n')
    .map(Number);
  assert.deepEqual(out, samples.map((s) => Math.floor(s / 1000)), 'ep() do bash = epoch do JS');
}

// ---- poda escalonada no ciclo ----------------------------------------------
function cycle(o: { pct: number; sendOk: boolean; snaps: number[]; lastSent: number; undo?: number[]; sandboxes?: string }) {
  const d = mkdtempSync(join(tmpdir(), 'tm-cycle-'));
  const m = join(d, 'mount');
  mkdirSync(join(m, '@live', 'app', 'db'), { recursive: true });
  writeFileSync(join(m, '@live', 'app', 'db', 'x'), 'v1');
  writeFileSync(join(m, '.own-app'), '');
  const sd = join(m, '@snapshots', 'app');
  mkdirSync(sd, { recursive: true });
  for (const t of [...o.snaps, o.lastSent]) mkdirSync(join(sd, name(t)), { recursive: true });
  writeFileSync(join(sd, '.last-sent'), name(o.lastSent));
  for (const t of o.undo ?? []) mkdirSync(join(m, '@undo', 'app', name(t)), { recursive: true });
  mkdirSync(join(m, '@sandbox', 'velha'), { recursive: true });
  mkdirSync(join(m, '@sandbox', 'nova'), { recursive: true });
  bin(d, {
    btrfs: FAKE_BTRFS(d),
    ssh: o.sendOk ? 'cat > /dev/null' : 'cat > /dev/null; echo "Connection refused" >&2; exit 255',
    dd: 'cat; echo "4096 bytes copied" >&2',
    flock: 'exit 0',
    df: `echo "Use%"; echo " ${o.pct}%"`,
    docker: `echo "$*" >> ${join(d, 'docker.calls')}; case "$1" in ps) printf '%s\\n' ${JSON.stringify(o.sandboxes ?? '')};; esac; exit 0`,
  });
  const script = renderCycleScript({ standbyHost: 'u@h', sshKeyPath: '/k', subvolumes: ['app'], mountPath: m, keep: DEFAULT_RETENTION });
  writeFileSync(join(d, 'cycle.sh'), script);
  execFileSync('bash', [join(d, 'cycle.sh')], { env: { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}` }, stdio: 'pipe' });
  const left = readdirSync(sd).filter((f) => /^\d{8}T\d{6}Z$/.test(f)).sort();
  return {
    left,
    status: JSON.parse(readFileSync(join(m, 'status.json'), 'utf8')),
    undo: existsSync(join(m, '@undo', 'app')) ? readdirSync(join(m, '@undo', 'app')) : [],
    sandbox: readdirSync(join(m, '@sandbox')),
    docker: existsSync(join(d, 'docker.calls')) ? readFileSync(join(d, 'docker.calls'), 'utf8') : '',
  };
}

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
// a cada minuto por 70 min, depois a cada 6 h por 10 dias (poucos: cada exec é lento em macOS)
const snaps = [...Array.from({ length: 70 }, (_, i) => now - (i + 1) * MIN - 5_000), ...Array.from({ length: 40 }, (_, i) => now - 2 * H - i * 6 * H - 7_000)];
{
  const lastSent = now - 5 * DAY - 30 * MIN;
  const r = cycle({
    pct: 40,
    sendOk: false,
    snaps,
    lastSent,
    undo: [now - 8 * DAY, now - DAY],
    sandboxes: `velix-tm-velha ${Math.floor((now - MIN) / 1000)}\nvelix-tm-nova ${Math.floor((now + H) / 1000)}\noutro-container 0`,
  });
  const ages = r.left.map((t) => (now - snapDate(t)!.getTime()) / 1000);
  const inHour = ages.filter((a) => a < 3600).length;
  assert.ok(inHour >= 58 && inHour <= 61, `um por minuto na última hora (${inHour})`);
  const hourly = ages.filter((a) => a >= 3600 && a < 86_400).length;
  assert.ok(hourly >= 3 && hourly <= 5, `um por hora nas últimas 24 h (${hourly})`);
  const daily = ages.filter((a) => a >= 86_400 && a < 7 * 86_400);
  assert.ok(daily.length >= 6 && daily.length <= 8, `um por dia na semana (${daily.length})`);
  assert.ok(!ages.some((a) => a > 7 * 86_400 + 60), 'nada além de 7 dias');
  assert.ok(r.left.includes(name(lastSent)), 'o .last-sent nunca sai (base do próximo incremental)');
  assert.ok(r.left.length < 75, `poda de verdade: ${snaps.length} → ${r.left.length}`);
  assert.equal(r.status.pressure, '0');
  assert.ok(r.status.subs[0].error.includes('Connection refused'), 'erro de envio continua aparecendo');
  assert.deepEqual(r.undo, [name(now - DAY)], 'ponto de desfazer com mais de 7 dias sai, o recente fica');
  assert.deepEqual(r.sandbox.sort(), ['nova'], 'cópia isolada vencida sai (container e clone); a no prazo fica');
  assert.ok(r.docker.includes('rm -f velix-tm-velha') && !r.docker.includes('velix-tm-nova') && !r.docker.includes('outro-container'));
}
{
  // armazenamento quase cheio: só os últimos 15 min (+ o protegido)
  const r = cycle({ pct: 93, sendOk: true, snaps: [...snaps.slice(0, 25), ...snaps.slice(-5)], lastSent: now - 2 * DAY });
  const ages = r.left.map((t) => (now - snapDate(t)!.getTime()) / 1000);
  assert.equal(r.status.pressure, '1');
  assert.ok(ages.every((a) => a < 15 * 60 + 60), `sob pressão só os últimos 15 min (${Math.max(...ages)} s)`);
  assert.ok(r.left.length >= 14 && r.left.length <= 17, `${r.left.length}`);
  assert.equal(r.status.subs[0].error, '');
  assert.equal(r.status.subs[0].bytes, '4096');
}

// ---- restaurar / clonar / listar (velix-tm) ---------------------------------
function tmEnv(o: { own?: boolean; badAfterStart?: boolean; stopFails?: boolean }) {
  const d = mkdtempSync(join(tmpdir(), 'tm-restore-'));
  const m = join(d, 'mount');
  mkdirSync(join(m, '@live', 'app', 'db'), { recursive: true });
  writeFileSync(join(m, '@live', 'app', 'db', 'tabela'), 'depois-do-erro');
  const ts = name(now - 20 * MIN);
  mkdirSync(join(m, '@snapshots', 'app', ts, 'db'), { recursive: true });
  writeFileSync(join(m, '@snapshots', 'app', ts, 'db', 'tabela'), 'antes-do-erro');
  mkdirSync(join(m, '@recv', 'app', name(now - 2 * MIN)), { recursive: true });
  if (o.own !== false) writeFileSync(join(m, '.own-app'), '');
  // docker: compose stop/start registrados; "ps -a" diz se subiu (lendo o dado que o container "vê")
  bin(d, {
    btrfs: FAKE_BTRFS(d),
    flock: 'exit 0',
    docker: `echo "$*" >> ${join(d, 'docker.calls')}
case "$*" in
  *"compose -p app stop"*) ${o.stopFails ? 'echo "erro ao parar" >&2; exit 1' : 'exit 0'};;
  *"ps -a"*) if ${o.badAfterStart ? 'grep -q antes-do-erro ' + join(m, '@live', 'app', 'db', 'tabela') : 'false'}; then echo "app-db-1 exited"; else echo "app-db-1 running"; fi;;
esac
exit 0`,
  });
  writeFileSync(join(d, 'tm.sh'), renderTmScript(m));
  const run = (...args: string[]) => {
    const r = spawnSync('bash', [join(d, 'tm.sh'), ...args], { env: { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}`, VELIX_TM_SETTLE: '0' } });
    return r.stdout.toString();
  };
  const live = () => readFileSync(join(m, '@live', 'app', 'db', 'tabela'), 'utf8');
  return { d, m, ts, run, live, docker: () => (existsSync(join(d, 'docker.calls')) ? readFileSync(join(d, 'docker.calls'), 'utf8') : '') };
}
{
  const e = tmEnv({});
  const list = parseTmList(e.run('list', 'app'));
  assert.equal(list.own, true);
  assert.deepEqual(list.snapshots, [e.ts]);
  assert.equal(list.received.length, 1);
  const out = e.run('restore', 'app', e.ts, e.d);
  const last = out.trim().split('\n').pop()!;
  assert.ok(last.startsWith('OK restaurado'), out);
  assert.equal(e.live(), 'antes-do-erro', 'dados voltaram pro ponto escolhido');
  const undo = /UNDO (\S+)/.exec(out)![1];
  assert.equal(readFileSync(join(e.m, '@undo', 'app', undo, 'db', 'tabela'), 'utf8'), 'depois-do-erro', 'estado de antes guardado pra desfazer');
  assert.equal(readFileSync(join(e.m, '@snapshots', 'app', e.ts, 'db', 'tabela'), 'utf8'), 'antes-do-erro', 'o ponto em si não muda');
  assert.ok(!readdirSync(join(e.m, '@live')).some((f) => f.startsWith('.app.')), 'nada sobrando ao lado');
  const calls = e.docker();
  assert.ok(calls.indexOf('compose -p app stop') < calls.indexOf('compose -p app start'), 'para antes de trocar, sobe depois');
  // desfazer = restaurar do ponto guardado
  const back = e.run('restore', 'app', `undo-${undo}`, e.d);
  assert.ok(back.trim().split('\n').pop()!.startsWith('OK'), back);
  assert.equal(e.live(), 'depois-do-erro', 'desfazer volta exatamente pro estado de antes');
  assert.equal(parseTmList(e.run('list', 'app')).undo.length >= 1, true);
}
{
  const e = tmEnv({ badAfterStart: true });
  const out = e.run('restore', 'app', e.ts, e.d);
  assert.ok(out.trim().split('\n').pop()!.startsWith('ERRO o projeto não subiu'), out);
  assert.equal(e.live(), 'depois-do-erro', 'não subiu no ponto: voltou sozinho pros dados de antes');
}
{
  const e = tmEnv({ own: false });
  const out = e.run('restore', 'app', e.ts, e.d);
  assert.ok(out.includes('ERRO este servidor não é onde o projeto roda'), out);
  assert.equal(e.live(), 'depois-do-erro');
  assert.equal(e.docker(), '', 'nó que não é o dono (cercado/cópia) nem para nada');
}
{
  const e = tmEnv({ stopFails: true });
  const out = e.run('restore', 'app', e.ts, e.d);
  assert.ok(out.includes('ERRO não consegui parar o projeto — nada foi mexido'), out);
  assert.equal(e.live(), 'depois-do-erro');
  assert.ok(!existsSync(join(e.m, '@undo')), 'nada foi mexido');
}
{
  const e = tmEnv({});
  assert.ok(e.run('restore', 'app', '../../etc', '/opt/x').includes('ERRO ponto inválido'), 'sem caminho vindo de fora');
  assert.ok(e.run('restore', 'app', `recv-${e.ts}`, '/opt/x').includes('ERRO restauração só'), 'cópia recebida não vira produção');
  assert.ok(e.run('list', 'a/b').includes('ERRO projeto inválido'));
  const c = e.run('clone', 'app', e.ts, 'cp1');
  assert.ok(c.startsWith(`OK ${e.m}/@sandbox/cp1`), c);
  assert.equal(readFileSync(join(e.m, '@sandbox', 'cp1', 'db', 'tabela'), 'utf8'), 'antes-do-erro');
  assert.equal(e.live(), 'depois-do-erro', 'clonar não toca em produção');
  assert.ok(e.run('clone', 'app', name(now - 999 * DAY), 'cp2').includes('ERRO o ponto'), 'ponto podado: erro claro');
  assert.ok(e.run('drop', 'cp1').trim() === 'OK' && !existsSync(join(e.m, '@sandbox', 'cp1')));
  assert.ok(e.docker().includes('rm -f velix-tm-cp1'));
}

// ---- docker run da cópia isolada --------------------------------------------
{
  const live = '/var/lib/velix/repl/@live';
  const r = buildSandboxRun({
    inspect: {
      Config: { Image: 'postgres:16', Env: ['POSTGRES_PASSWORD=s3cr3t', 'MULTI=a\nb', 'PGDATA=/var/lib/postgresql/data'], Cmd: ['postgres', '-c', "x='y'"] },
      Mounts: [
        { Type: 'bind', Source: `${live}/app/pgdata`, Destination: '/var/lib/postgresql/data' },
        { Type: 'bind', Source: '/opt/velix/apps/app/init.sql', Destination: '/docker-entrypoint-initdb.d/init.sql' },
        { Type: 'volume', Source: '/var/lib/docker/volumes/app_x/_data', Destination: '/x' },
        { Type: 'bind', Source: `${live}/outro/data`, Destination: '/y' },
      ],
    },
    id: 'app-1903-abc',
    sub: 'app',
    liveRoot: live,
    clonePath: '/var/lib/velix/repl/@sandbox/app-1903-abc',
    expiresAt: 1_700_000_000_000,
    point: '20261019T140305Z',
    service: 'db',
    envFile: '/tmp/e.env',
  });
  assert.equal(r.dataMounts, 1);
  assert.ok(r.command.includes(`-v '/var/lib/velix/repl/@sandbox/app-1903-abc/pgdata':'/var/lib/postgresql/data'`), r.command);
  assert.ok(r.command.includes('--network none') && r.command.includes('--restart no'), 'isolada');
  assert.ok(r.command.includes(`'/opt/velix/apps/app/init.sql':'/docker-entrypoint-initdb.d/init.sql':ro`), 'config do projeto só leitura');
  assert.ok(!r.command.includes('/var/lib/docker/volumes') && !r.command.includes('/outro/'), 'nada de dados de produção (volume nomeado, outro projeto)');
  assert.ok(!r.command.includes('s3cr3t') && r.env.includes('POSTGRES_PASSWORD=s3cr3t') && !r.env.includes('MULTI'), 'segredo vai no env-file');
  assert.ok(r.command.includes(`'x='\\''y'\\'''`), 'cmd com aspas escapado');
  assert.ok(r.command.includes('--label velix.tm.expires=1700000000'));
  assert.throws(() => buildSandboxRun({ inspect: {}, id: 'a', sub: 'a', liveRoot: live, clonePath: '/c', expiresAt: 0, point: 'p', service: 's', envFile: '/e' }));
}

// volume nomeado que aponta pro armazenamento replicado (como o mysql e o
// postgre de verdade: mysql_mysql_data → @live/mysql/data) conta como dados;
// volume nomeado que aponta pra fora continua de fora
{
  const live = '/var/lib/velix/repl/@live';
  const r = buildSandboxRun({
    inspect: {
      Config: { Image: 'mysql:8.4' },
      Mounts: [
        { Type: 'volume', Name: 'mysql_mysql_data', Source: '/var/lib/docker/volumes/mysql_mysql_data/_data', Destination: '/var/lib/mysql' },
        { Type: 'volume', Name: 'mysql_logs', Source: '/var/lib/docker/volumes/mysql_logs/_data', Destination: '/logs' },
      ],
    },
    id: 'mysql-1', sub: 'mysql', liveRoot: live, clonePath: '/c/mysql-1', expiresAt: 0, point: 'p', service: 'db', envFile: '/e',
    volumeDevices: { mysql_mysql_data: `${live}/mysql/data`, mysql_logs: '/srv/logs' },
  });
  assert.equal(r.dataMounts, 1, 'acha os dados do banco pelo volume');
  assert.ok(r.command.includes(`-v '/c/mysql-1/data':'/var/lib/mysql'`), r.command);
  assert.ok(!r.command.includes('/srv/logs') && !r.command.includes('/var/lib/docker/volumes'), 'volume de fora não entra');
}

// ---- utilitários -------------------------------------------------------------
assert.equal(engineOf('postgres:16-alpine'), 'postgres');
assert.equal(engineOf('docker.io/library/mariadb:11'), 'mysql');
assert.equal(engineOf('bitnami/redis:7'), 'redis');
assert.equal(engineOf('mongo:7'), 'mongo');
assert.equal(engineOf('nginx'), 'other');
assert.ok(validPoint('20261019T140305Z') && validPoint('undo-20261019T140305Z'));
assert.ok(!validPoint('recv-20261019T140305Z') && !validPoint('../x') && !validPoint('20261019T140305Z; rm -rf /'));
assert.match(sandboxId('meu.app', 'undo-20261019T140305Z', 'ab12cd'), /^[A-Za-z0-9_-]+$/);
assert.deepEqual(normalizeRetention({ minutes: 1, hours: 999, days: Number.NaN }), { minutes: 5, hours: 168, days: 7 });
assert.equal(pointTier(name(now - 5 * MIN), now, DEFAULT_RETENTION), 'minute');
assert.equal(pointTier(name(now - 5 * H), now, DEFAULT_RETENTION), 'hour');
assert.equal(pointTier(name(now - 3 * DAY), now, DEFAULT_RETENTION), 'day');
assert.ok(queryScript('mysql', "x'; rm").includes('MYSQL_DATABASE'), 'nome de banco estranho é ignorado');
assert.ok(queryScript('postgres', 'loja').includes("-d 'loja'"));
assert.throws(() => queryScript('redis', ''));

console.log('time-machine self-check OK');

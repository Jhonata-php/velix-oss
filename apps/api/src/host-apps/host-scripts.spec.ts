/** Self-check: npx ts-node src/host-apps/host-scripts.spec.ts
 * Roda os scripts de host-scripts/unifi-os-server/ em bash de verdade, com
 * comandos falsos no PATH (podman, curl, ufw, uosserver...) que anotam cada
 * chamada — nada é instalado de fato. E o vigia do cluster assumindo/cercando
 * um app do host. */
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePrecheck, parseKv, parseLogs, parseResultLine, parseStats, readHostScript, scriptCommand, allPortsEnv, publicPortsEnv } from './host-apps.util';
import { unifiOsServerManifest as m } from '../catalog/manifests/unifi-os-server';
import { renderNodeAgent, renderAppManifest, renderHostAppFile } from '../replication/node-agent.template';

const SLUG = 'unifi-os-server';

function sandbox() {
  const t = mkdtempSync(join(tmpdir(), 'uos-'));
  mkdirSync(join(t, 'bin'));
  return t;
}

/** Comando falso: anota "nome args" em calls e roda o corpo dado. */
function fake(t: string, name: string, body = 'exit 0') {
  const p = join(t, 'bin', name);
  writeFileSync(p, `#!/bin/bash\necho "${name} $*" >> ${t}/calls\n${body}\n`);
  chmodSync(p, 0o755);
}

/** Os de sempre: root, sudo que só repassa, systemd, sha256sum portátil. */
function baseFakes(t: string) {
  fake(t, 'id', 'echo 0');
  fake(t, 'sudo', '[ "$1" = -n ] && shift; exec "$@"');
  fake(t, 'sha256sum', 'shasum -a 256 "$@"');
  fake(t, 'systemctl', 'case "$1" in is-active) echo active;; esac; exit 0');
  fake(t, 'sleep');
}

function run(t: string, script: string, env: Record<string, string>, input?: string) {
  const r = spawnSync('bash', ['-c', script], {
    env: { PATH: `${join(t, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: t, ...env },
    input,
    encoding: 'utf8',
  });
  const calls = existsSync(join(t, 'calls')) ? readFileSync(join(t, 'calls'), 'utf8') : '';
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

// ---------- precheck ----------
{
  const t = sandbox();
  baseFakes(t);
  writeFileSync(join(t, 'os-release'), 'ID=ubuntu\nVERSION_ID="24.04"\nPRETTY_NAME="Ubuntu 24.04 LTS"\n');
  writeFileSync(join(t, 'meminfo'), 'MemTotal:        8130000 kB\n');
  fake(t, 'nproc', 'echo 4');
  fake(t, 'uname', 'echo x86_64');
  fake(t, 'df', `printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/sda1 100 1 83886080 1%% /\\n'`);
  fake(t, 'podman', 'echo "podman version 4.9.3"');
  fake(t, 'slirp4netns');
  fake(t, 'docker', `case "$*" in *format*) echo velix-traefik; echo app_web;; *) printf 'a\\nb\\n';; esac`);
  fake(t, 'ufw', 'echo "Status: active"');
  // 8080 ocupada por um container do Docker; 3478/udp livre
  fake(t, 'ss', `case "$1" in -H) ;; esac; case "$*" in *lntp*) echo 'LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("docker-proxy",pid=1,fd=4))';; *lnup*) echo 'UNCONN 0 0 0.0.0.0:5353 0.0.0.0:* users:(("avahi",pid=2,fd=3))';; esac`);
  fake(t, 'iptables', `printf -- '-P INPUT ACCEPT\n-A INPUT -j VELIX-BAN\n-A INPUT -p tcp -m state --state NEW -m tcp --dport 22 -j ACCEPT\n-A INPUT -j REJECT --reject-with icmp-host-prohibited\n'`);
  mkdirSync(join(t, 'dmi'));
  writeFileSync(join(t, 'dmi', 'chassis_asset_tag'), 'OracleCloud.com\n');
  const r = run(t, readHostScript(SLUG, 'precheck'), { PORTS: allPortsEnv(m), MEMINFO: join(t, 'meminfo'), OS_RELEASE: join(t, 'os-release'), DMI_DIR: join(t, 'dmi') });
  assert.equal(r.code, 0, r.err);
  const kv = parseKv(r.out);
  assert.equal(kv.os_id, 'ubuntu');
  assert.equal(kv.cpus, '4');
  assert.equal(kv.mem_mb, '7939');
  assert.equal(kv.disk_free_gb, '80');
  assert.equal(kv.podman, '4.9.3');
  assert.equal(kv.velix_traefik, 'yes');
  assert.equal(kv.docker_containers, '2');
  assert.equal(kv.ufw, 'active');
  assert.equal(kv.iptables_block, 'yes', 'REJECT geral da Oracle');
  assert.equal(kv.cloud, 'oracle');
  assert.equal(kv.port_8080_tcp, 'docker-proxy', 'dono da porta ocupada');
  assert.equal(kv.port_3478_udp, '', 'porta livre fica vazia');
  const res = evaluatePrecheck(r.out, m);
  assert.equal(res.ok, false, '8080 ocupada bloqueia');
  assert.ok(res.items.some((i) => i.level === 'block' && i.title.includes('8080')));
  assert.ok(res.items.some((i) => i.title === 'Servidor compartilhado' && i.detail.includes('Traefik do Velix')), 'aviso forte de servidor compartilhado');
  assert.equal(res.platform, 'linux-x64');
  assert.ok(res.items.some((i) => i.level === 'warn' && i.title === 'Oracle Cloud: firewall da nuvem' && i.detail.includes('8080/tcp e 3478/udp')), 'avisa da security list');
}

// ---------- install ----------
const INSTALLER = '#!/bin/bash\nread -r ans; echo "instalador oficial: resposta=$ans"; echo "instalou" >> "$CALLS"; exit 0\n';
const SHA = createHash('sha256').update(INSTALLER).digest('hex');

function installSandbox(o: { podman?: string; ufw?: boolean; installerExit?: number } = {}) {
  const t = sandbox();
  baseFakes(t);
  const installer = o.installerExit ? INSTALLER.replace('exit 0', `exit ${o.installerExit}`) : INSTALLER;
  writeFileSync(join(t, 'installer'), installer);
  // curl: com -o grava o "instalador"; sem, é o teste da interface (responde)
  fake(t, 'curl', `out=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done; [ -n "$out" ] && cp ${t}/installer "$out"; exit 0`);
  if (o.podman !== 'missing') {
    fake(t, 'podman', `echo "podman version ${o.podman ?? '4.9.3'}"`);
    fake(t, 'slirp4netns');
  }
  // apt-get "instala" o podman criando o comando falso
  fake(t, 'apt-get', `[ "$1" = install ] && { printf '#!/bin/bash\\necho "podman version 4.9.3"\\n' > ${t}/bin/podman; printf '#!/bin/bash\\n' > ${t}/bin/slirp4netns; chmod +x ${t}/bin/podman ${t}/bin/slirp4netns; }; exit 0`);
  fake(t, 'ufw', o.ufw ? 'echo "Status: active"' : 'echo "Status: inactive"');
  fake(t, 'uosserver', '[ "$1" = version ] && echo "UniFi OS Server 5.1.42"; exit 0');
  return t;
}

const installEnv = (t: string, extra: Record<string, string> = {}) => ({
  UOS_VERSION: '5.1.42',
  UOS_URL: 'https://fw-download.ubnt.com/data/unifi-os-server/5172-linux-x64-5.1.42.42-x64',
  UOS_SHA256: SHA,
  PUBLIC_PORTS: publicPortsEnv(m),
  UI_PORT: '11443',
  KEEP_UPDATER: '1',
  MIN_PODMAN: m.minPodman,
  VELIX_HOST_DIR: join(t, 'host'),
  CALLS: join(t, 'calls'),
  ...extra,
});

{
  // caminho feliz, ufw ativo, versão fixada (atualizador desligado)
  const t = installSandbox({ ufw: true });
  const r = run(t, readHostScript(SLUG, 'install'), installEnv(t, { KEEP_UPDATER: '0' }));
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes('instalador oficial: resposta=y'), 'responde "y" ao "Proceed?" do instalador');
  assert.ok(r.out.includes('sha256 conferido'));
  assert.deepEqual(parseResultLine(r.out), { version: '5.1.42' });
  assert.ok(!r.calls.includes('ufw allow'), 'firewall fica pro firewall.sh');
  assert.ok(r.calls.includes('systemctl disable --now uosserver-updater'), 'versão fixada desliga o atualizador');
  assert.ok(!r.calls.includes('apt-get'), 'Podman presente: não instala nada');
}
{
  // sem Podman: instala pelo apt; ufw inativo: não mexe no firewall; mais nova: atualizador fica
  const t = installSandbox({ podman: 'missing' });
  const r = run(t, readHostScript(SLUG, 'install'), installEnv(t));
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.calls.includes('apt-get install -y -q podman slirp4netns uidmap passt'), 'instala também o pasta (passt)');
  assert.ok(!r.calls.includes('ufw allow'));
  assert.ok(!r.calls.includes('uosserver-updater'));
}
{
  // sha256 diferente do feed: recusa e apaga o arquivo
  const t = installSandbox();
  const r = run(t, readHostScript(SLUG, 'install'), installEnv(t, { UOS_SHA256: 'f'.repeat(64) }));
  assert.notEqual(r.code, 0);
  assert.ok(r.err.includes('sha256 não bate'));
  assert.ok(!existsSync(join(t, 'host', 'unifi-os-server', 'unifi-os-server-5.1.42')), 'binário rejeitado não fica no disco');
  assert.ok(!r.calls.includes('instalou'), 'instalador não rodou');
}
{
  // link fora da Ubiquiti: nem baixa
  const t = installSandbox();
  const r = run(t, readHostScript(SLUG, 'install'), installEnv(t, { UOS_URL: 'https://evil.example.com/x' }));
  assert.notEqual(r.code, 0);
  assert.ok(!r.calls.includes('curl'));
}
{
  // Podman antigo
  const t = installSandbox({ podman: '4.2.0' });
  const r = run(t, readHostScript(SLUG, 'install'), installEnv(t));
  assert.notEqual(r.code, 0);
  assert.ok(r.err.includes('4.9.3'), r.err);
}
{
  // instalador da Ubiquiti falha: o script falha junto (não engole pelo `yes |`)
  const t = installSandbox({ installerExit: 7 });
  const failing = INSTALLER.replace('exit 0', 'exit 7');
  const r = run(t, readHostScript(SLUG, 'install'), installEnv(t, { UOS_SHA256: createHash('sha256').update(failing).digest('hex') }));
  assert.notEqual(r.code, 0);
  assert.ok(r.err.includes('saiu com erro (7)'), r.err);
}

// ---------- uninstall ----------
{
  const t = sandbox();
  baseFakes(t);
  fake(t, 'uosserver-purge', 'read -r a; read -r b; echo "purge $a $b" >> ' + `${t}/calls`);
  fake(t, 'ufw', '[ "$1" = status ] && echo "Status: active"; exit 0');
  mkdirSync(join(t, 'host', 'unifi-os-server'), { recursive: true });
  const r = run(t, readHostScript(SLUG, 'uninstall'), { PUBLIC_PORTS: publicPortsEnv(m), UI_PORT: '11443', VELIX_HOST_DIR: join(t, 'host') });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.calls.includes('purge y y'), 'confirma as duas perguntas do desinstalador oficial');
  assert.ok(!existsSync(join(t, 'host', 'unifi-os-server')));
  assert.deepEqual(parseResultLine(r.out), { uninstalled: '1' });
}

// ---------- control ----------
{
  const t = sandbox();
  baseFakes(t);
  fake(t, 'uosserver', '[ "$1" = version ] && echo "UniFi OS Server 5.1.40"; exit 0');
  const r = run(t, readHostScript(SLUG, 'control'), { ACTION: 'restart' });
  assert.equal(r.code, 0, r.err);
  assert.ok(/uosserver stop\nuosserver start/.test(r.calls), 'reinicia = stop + start');
  assert.deepEqual(parseKv(r.out), { active: 'active', version: '5.1.40' });
  const t2 = sandbox();
  baseFakes(t2);
  assert.equal(parseKv(run(t2, readHostScript(SLUG, 'control'), { ACTION: 'status' }).out).active, 'missing');
}

// ---------- backup ----------
{
  const t = sandbox();
  baseFakes(t);
  fake(t, 'stat', '/usr/bin/stat -f %m "$3"'); // GNU `stat -c %Y` no Linux; aqui o do macOS/BSD
  const dir = join(t, 'home', 'uosserver', 'vol', 'data', 'unifi', 'data', 'backup', 'autobackup');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'autobackup_10.0.1_20261020_0000_1.unf'), 'velho');
  writeFileSync(join(dir, 'autobackup_10.0.1_20261021_0000_2.unf'), 'novo');
  writeFileSync(join(dir, 'outro.txt'), 'x');
  utimesSync(join(dir, 'autobackup_10.0.1_20261020_0000_1.unf'), new Date('2026-10-20'), new Date('2026-10-20'));
  utimesSync(join(dir, 'autobackup_10.0.1_20261021_0000_2.unf'), new Date('2026-10-21'), new Date('2026-10-21'));
  mkdirSync(join(t, 'out'));
  const linuxStat = existsSync('/usr/bin/stat') && spawnSync('/usr/bin/stat', ['-c', '%Y', '/']).status === 0;
  if (linuxStat) fake(t, 'stat', 'exec /usr/bin/stat "$@"');
  const r = run(t, readHostScript(SLUG, 'backup'), { UOS_BACKUP_ROOTS: join(t, 'home', 'uosserver'), OUT_DIR: join(t, 'out') });
  assert.equal(r.code, 0, r.err);
  const mm = r.out.match(/file=(\S+) name=(\S+)/)!;
  assert.equal(mm[2], 'autobackup_10.0.1_20261021_0000_2.unf', 'pega o mais novo');
  assert.equal(readFileSync(mm[1], 'utf8'), 'novo');
  const empty = run(t, readHostScript(SLUG, 'backup'), { UOS_BACKUP_ROOTS: join(t, 'nada'), OUT_DIR: join(t, 'out') });
  assert.equal(empty.code, 3);
  assert.ok(empty.err.includes('backup automático'));
}

// ---------- firewall: iptables da Oracle (sem ufw), persistente ----------
const ORACLE_RULES = `*filter
:INPUT ACCEPT [0:0]
:FORWARD ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
-A INPUT -m state --state RELATED,ESTABLISHED -j ACCEPT
-A INPUT -p icmp -j ACCEPT
-A INPUT -i lo -j ACCEPT
-A INPUT -p tcp -m state --state NEW -m tcp --dport 22 -j ACCEPT
-A INPUT -j REJECT --reject-with icmp-host-prohibited
-A FORWARD -j REJECT --reject-with icmp-host-prohibited
COMMIT
`;
/** iptables falso: guarda as regras da INPUT num arquivo (formato do -S). */
function fakeIptables(t: string) {
  writeFileSync(join(t, 'input'), ['-P INPUT ACCEPT', '-A INPUT -j VELIX-BAN', ...ORACLE_RULES.split('\n').filter((l) => l.startsWith('-A INPUT'))].join('\n') + '\n');
  fake(
    t,
    'iptables',
    `F=${t}/input
op="$1"; shift; [ "$1" = INPUT ] && shift
case "$op" in
  -S) cat "$F";;
  -C) grep -qxF -- "-A INPUT $*" "$F";;
  -A) echo "-A INPUT $*" >> "$F";;
  -D) grep -vxF -- "-A INPUT $*" "$F" > "$F.t"; mv "$F.t" "$F";;
  -I) n="$1"; shift; awk -v n="$n" -v r="-A INPUT $*" '/^-A INPUT /{c++; if(c==n) print r} {print}' "$F" > "$F.t"; mv "$F.t" "$F";;
esac`,
  );
}
{
  const t = sandbox();
  baseFakes(t);
  fakeIptables(t);
  writeFileSync(join(t, 'rules.v4'), ORACLE_RULES);
  const env = { PUBLIC_PORTS: publicPortsEnv(m), UI_PORT: '11443', RULES_V4: join(t, 'rules.v4') };
  const open = run(t, readHostScript(SLUG, 'firewall'), { ...env, ACTION: 'open' });
  assert.equal(open.code, 0, open.err);
  assert.deepEqual(parseResultLine(open.out), { firewall: 'iptables' });
  const live = readFileSync(join(t, 'input'), 'utf8').split('\n').filter(Boolean);
  const reject = live.findIndex((l) => l.includes('-j REJECT'));
  const p8080 = live.findIndex((l) => l.includes('--dport 8080 '));
  const p3478 = live.findIndex((l) => l.includes('-p udp -m udp --dport 3478 '));
  assert.ok(p8080 > 0 && p3478 > 0 && p8080 < reject && p3478 < reject, 'portas entram ANTES do REJECT da Oracle:\n' + live.join('\n'));
  assert.equal(live[1], '-A INPUT -j VELIX-BAN', 'bloqueios do Velix continuam na frente');
  assert.ok(live.some((l) => l.startsWith('-A INPUT -s 172.16.0.0/12 -p tcp -m tcp --dport 11443 ')), 'interface só pras redes Docker');
  assert.ok(!live.some((l) => / --dport 11443 /.test(l) && !l.includes('-s 172.16.0.0/12')), 'interface não vai pra internet');
  const saved = readFileSync(join(t, 'rules.v4'), 'utf8');
  assert.ok(saved.indexOf('--dport 8080 -m comment --comment velix-uos') < saved.indexOf('-A INPUT -j REJECT'), 'salvo antes do REJECT no rules.v4');
  assert.ok(saved.includes('-A FORWARD -j REJECT'), 'resto do arquivo intacto');
  // de novo: idempotente (sem regra repetida, nem no arquivo)
  run(t, readHostScript(SLUG, 'firewall'), { ...env, ACTION: 'open' });
  const again = readFileSync(join(t, 'input'), 'utf8');
  assert.equal(again.split('--dport 8080 ').length - 1, 1, 'sem duplicar no iptables');
  assert.equal(readFileSync(join(t, 'rules.v4'), 'utf8').split('--dport 8080 ').length - 1, 1, 'sem duplicar no rules.v4');
  // desinstalar tira tudo, dos dois lugares
  const close = run(t, readHostScript(SLUG, 'firewall'), { ...env, ACTION: 'close' });
  assert.equal(close.code, 0, close.err);
  assert.ok(!readFileSync(join(t, 'input'), 'utf8').includes('velix-uos'));
  assert.equal(readFileSync(join(t, 'rules.v4'), 'utf8'), ORACLE_RULES, 'rules.v4 volta ao original');
}
{
  // iptables sem bloqueio (servidor comum, sem ufw): não mexe em nada
  const t = sandbox();
  baseFakes(t);
  fakeIptables(t);
  writeFileSync(join(t, 'input'), '-P INPUT ACCEPT\n-A INPUT -j VELIX-BAN\n');
  const r = run(t, readHostScript(SLUG, 'firewall'), { PUBLIC_PORTS: publicPortsEnv(m), UI_PORT: '11443', RULES_V4: join(t, 'nao-existe'), ACTION: 'open' });
  assert.deepEqual(parseResultLine(r.out), { firewall: 'open' });
  assert.equal(readFileSync(join(t, 'input'), 'utf8'), '-P INPUT ACCEPT\n-A INPUT -j VELIX-BAN\n');
}
{
  // ufw ativo: usa o ufw, interface só pras redes Docker
  const t = sandbox();
  baseFakes(t);
  fake(t, 'ufw', '[ "$1" = status ] && echo "Status: active"; exit 0');
  fakeIptables(t);
  const r = run(t, readHostScript(SLUG, 'firewall'), { PUBLIC_PORTS: publicPortsEnv(m), UI_PORT: '11443', ACTION: 'open' });
  assert.deepEqual(parseResultLine(r.out), { firewall: 'ufw' });
  assert.ok(r.calls.includes('ufw allow 8080/tcp') && r.calls.includes('ufw allow 3478/udp'));
  assert.ok(r.calls.includes('ufw allow from 172.16.0.0/12 to any port 11443 proto tcp') && !r.calls.includes('ufw allow 11443/tcp'));
  assert.ok(!r.calls.includes('iptables -I'), 'não mexe no iptables por fora do ufw');
  const c = run(t, readHostScript(SLUG, 'firewall'), { PUBLIC_PORTS: publicPortsEnv(m), UI_PORT: '11443', ACTION: 'close' });
  assert.ok(c.calls.includes('ufw delete allow 8080/tcp') && c.calls.includes('ufw delete allow from 172.16.0.0/12 to any port 11443 proto tcp'));
}

// ---------- inspect: recursos e logs ----------
{
  const t = sandbox();
  baseFakes(t);
  fake(t, 'systemctl', `case "$1 $2" in
  "is-active uosserver") echo active;;
  "is-enabled uosserver-updater") echo disabled;;
  "show uosserver") case "$4" in ActiveEnterTimestamp) echo "Wed 2026-10-21 21:34:57 UTC";; NRestarts) echo 2;; esac;;
esac
case "$*" in *ActiveEnterTimestamp*) echo "Wed 2026-10-21 21:34:57 UTC";; *NRestarts*) echo 2;; esac >/dev/null; exit 0`);
  fake(t, 'uosserver', '[ "$1" = version ] && echo "UniFi OS Server 5.1.42"; exit 0');
  // podman do root sem container; o do usuário uosserver com o container (rootless)
  fake(t, 'podman', `if [ "$(whoami 2>/dev/null)" = x ]; then :; fi
case "$1" in
  ps) [ -n "\${AS_USER:-}" ] && echo uosserver;;
  stats) echo 'uosserver|12.50%|1.234GB / 11.65GB|10.59%';;
  logs) echo "2026-10-21T21:40:00Z [INFO] pronto"; echo "2026-10-21T21:41:00Z [ERROR] falha ao conectar";;
  exec) echo "[2026-10-21 21:42:00] WARN  inform: device timeout";;
esac`);
  fake(t, 'sudo', '[ "$1" = -n ] && shift; [ "$1" = -u ] && { shift 2; export AS_USER=1; }; exec env "$@"');
  fake(t, 'id', '[ "$1" = -u ] && { [ -n "$2" ] && echo 990 || echo 0; }; exit 0');
  fake(t, 'journalctl', 'echo "2026-10-21T21:34:57+0000 host systemd[1]: Started uosserver.service"');
  fake(t, 'nproc', 'echo 4');
  fake(t, 'du', 'echo "3.2G	/var/lib/uosserver"');
  writeFileSync(join(t, 'meminfo'), 'MemTotal:       12211200 kB\nMemAvailable:    7096320 kB\n');
  const st = run(t, readHostScript(SLUG, 'inspect'), { MODE: 'stats', MEMINFO: join(t, 'meminfo') });
  assert.equal(st.code, 0, st.err);
  const stats = parseStats(st.out);
  assert.equal(stats.active, 'active');
  assert.equal(stats.version, '5.1.42');
  assert.equal(stats.autoUpdate, false);
  assert.deepEqual(stats.containers, [{ name: 'uosserver', cpuPercent: 12.5, memMb: 1263.6, memLimitMb: 11929.6, memPercent: 10.59 }]);
  assert.equal(stats.host.memTotalMb, 11925);
  assert.equal(stats.host.memUsedMb, 4995);
  assert.equal(stats.host.cpus, 4);
  assert.equal(stats.dataDisk, '3.2G');
  const svc = parseLogs(run(t, readHostScript(SLUG, 'inspect'), { MODE: 'logs', SOURCE: 'service', LINES: '50' }).out);
  assert.equal(svc.lines.length, 1);
  assert.ok(run(t, readHostScript(SLUG, 'inspect'), { MODE: 'logs', SOURCE: 'service', LINES: '50' }).calls.includes('journalctl -u uosserver -u uosserver-updater -n 50'));
  const ct = parseLogs(run(t, readHostScript(SLUG, 'inspect'), { MODE: 'logs', SOURCE: 'container', LINES: '99999' }).out);
  assert.equal(ct.errors, 1, 'linha de ERROR do container conta como erro');
  assert.ok(readFileSync(join(t, 'calls'), 'utf8').includes('podman logs --tail 2000 --timestamps uosserver'), 'limite de 2000 linhas, container do usuário uosserver');
  const net = parseLogs(run(t, readHostScript(SLUG, 'inspect'), { MODE: 'logs', SOURCE: 'network', LINES: '100' }).out);
  assert.equal(net.warnings, 1);
  assert.notEqual(run(t, readHostScript(SLUG, 'inspect'), { MODE: 'logs', SOURCE: 'x; rm -rf /' }).code, 0, 'fonte desconhecida recusada');
}

// ---------- scriptCommand: o heredoc chega cru no bash ----------
{
  const t = sandbox();
  fake(t, 'sudo', '[ "$1" = -n ] && shift; exec "$@"');
  const cmd = scriptCommand('echo "A=$A"; echo \'$(nao expande)\'', { A: "x'y $HOME" });
  const out = execFileSync('bash', ['-c', cmd], { env: { PATH: `${join(t, 'bin')}:/usr/bin:/bin` }, encoding: 'utf8' });
  assert.equal(out, "A=x'y $HOME\n$(nao expande)\n");
}

// ---------- vigia do cluster: assumir e cercar o app do host ----------
{
  const body = renderNodeAgent();
  const fn = (name: string) => body.slice(body.indexOf(`${name}() {`), body.indexOf('\n}\n', body.indexOf(`${name}() {`)) + 3);
  const t = sandbox();
  mkdirSync(join(t, 'apps'));
  mkdirSync(join(t, 'host'));
  mkdirSync(join(t, 'taken'));
  mkdirSync(join(t, 'routes', 'unifi'), { recursive: true });
  mkdirSync(join(t, 'dyn'));
  mkdirSync(join(t, 'mount'));
  writeFileSync(join(t, 'apps', 'unifi.env'), renderAppManifest({ slug: 'unifi', name: 'UniFi', owner: 'NS1', services: [], hostStart: m.cluster.start }));
  writeFileSync(join(t, 'apps', 'unifi.dns'), 'z1 r-ui unifi.ex.com\nz1 r-inform inform.unifi.ex.com\n');
  writeFileSync(join(t, 'routes', 'unifi', 'd1.yml'), 'rota');
  writeFileSync(join(t, 'host', 'unifi.env'), renderHostAppFile({ stop: m.cluster.stop, check: m.cluster.check }));
  fake(t, 'uosserver');
  fake(t, 'docker', 'echo "docker NÃO devia ser chamado" >&2; exit 1');
  fake(t, 'systemctl', 'exit 0'); // is-active -q: ligado
  const harness = `set -uo pipefail
DIR=${t}; MOUNT=${t}/mount; APPS=${t}/opt; ROUTES_DST=${t}/dyn; LOG=${t}/log; PEER_NAME=NS1; NODE_NAME=NS2; NODE_IP=203.0.113.9
valid() { case "$1" in ''|*[!A-Za-z0-9_-]*) return 1;; esac; return 0; }
log() { echo "$*" >> $LOG; }
notify() { echo "AVISO $*" >> ${t}/avisos; }
tl() { echo "$*" >> ${t}/timeline; }
dns_point() { echo "dns $1 $2 $3" >> ${t}/calls; }
${fn('takeover_one')}
${fn('fence')}
`;
  const take = run(t, `${harness}\ntakeover_one unifi "NS1 fora do ar"`, {});
  assert.equal(take.code, 0, take.err + readFileSync(join(t, 'log'), 'utf8'));
  assert.equal(take.out.trim(), 'UniFi');
  assert.ok(take.calls.includes('uosserver start'), 'liga o UniFi do standby');
  assert.ok(!take.calls.includes('docker'), 'sem compose');
  assert.ok(take.calls.includes('dns z1 r-ui 203.0.113.9') && take.calls.includes('dns z1 r-inform 203.0.113.9'), 'troca DNS da interface e do inform');
  assert.equal(readFileSync(join(t, 'dyn', 'd1.yml'), 'utf8'), 'rota', 'copia a rota do Traefik');
  assert.ok(existsSync(join(t, 'taken', 'unifi')));
  // cerca (lado do nó que voltou): desliga o UniFi daqui
  const fence = run(t, `${harness}\nfence unifi`, {});
  assert.equal(fence.code, 0, fence.err);
  assert.ok(fence.calls.includes('uosserver stop'), 'cerca desliga o app do host');
  assert.ok(readFileSync(join(t, 'avisos'), 'utf8').includes('unifi'));
  // standby nunca preparado: não assume e avisa
  const t2 = sandbox();
  for (const d of ['apps', 'taken']) mkdirSync(join(t2, d));
  writeFileSync(join(t2, 'apps', 'unifi.env'), renderAppManifest({ slug: 'unifi', name: 'UniFi', owner: 'NS1', services: [], hostStart: m.cluster.start }));
  const miss = run(t2, harness.replaceAll(t, t2) + '\ntakeover_one unifi x', {});
  assert.notEqual(miss.code, 0);
  assert.ok(readFileSync(join(t2, 'avisos'), 'utf8').includes('não está instalado'));
}

console.log('host-scripts self-check OK');

/** Self-check: npx ts-node src/host-apps/host-apps.util.spec.ts */
import assert from 'node:assert';
import {
  buildSnapshot,
  compareVersions,
  countClients,
  evaluatePrecheck,
  firmwareFeedUrl,
  informUrl,
  normalizeDevice,
  normalizeHostname,
  parseFirmwareFeed,
  platformOf,
  publicPortsEnv,
  scriptCommand,
  setInformCommand,
  unifiAlertConditions,
  backupFileName,
  integrationBase,
  customInstaller,
  networkGeneration,
  installEnv,
  parseGateway,
  gatewayFor,
} from './host-apps.util';
import { unifiOsServerManifest as m } from '../catalog/manifests/unifi-os-server';
import { renderDynamicRouteToHostHttps } from '../traefik/traefik.util';
import { categoryForFingerprint } from '../push/notification-categories';

// ---------- feed oficial ----------
const sha = (c: string) => c.repeat(64);
const item = (version: string, platform: string, extra: Record<string, unknown> = {}) => ({
  version,
  channel: 'release',
  platform,
  created: '2026-09-10T13:48:20Z',
  file_size: 785796978,
  sha256_checksum: sha('a'),
  _links: { data: { href: `https://fw-download.ubnt.com/data/unifi-os-server/x-${platform}-${version}` } },
  ...extra,
});
const feed = {
  _embedded: {
    firmware: [
      item('v5.1.40', 'linux-x64'),
      item('v5.1.42', 'linux-x64'),
      item('v5.1.42', 'linux-arm64'),
      item('v5.1.42', 'windows-x64-msi'),
      item('v5.0.8', 'linux-x64'),
      item('v5.2.1', 'linux-x64', { channel: 'beta' }),
      item('v5.1.41', 'linux-x64', { sha256_checksum: 'curto' }),
      item('v5.1.39', 'linux-x64', { _links: { data: { href: 'https://evil.example.com/x' } } }),
      item('v5.1.42', 'linux-x64'), // repetido
    ],
  },
};
const versions = parseFirmwareFeed(feed, 'linux-x64');
assert.deepEqual(versions.map((v) => v.version), ['5.1.42', '5.1.40', '5.0.8'], 'só release, da plataforma, com sha e link da Ubiquiti, sem repetir, mais nova primeiro');
assert.equal(versions[0].sha256, sha('a'));
assert.deepEqual(parseFirmwareFeed(feed, 'linux-arm64').map((v) => v.version), ['5.1.42']);
assert.deepEqual(parseFirmwareFeed(null, 'linux-x64'), []);
assert.ok(firmwareFeedUrl('unifi-os-server', 'linux-x64').startsWith('https://fw-update.ui.com/api/firmware?filter=eq~~product~~unifi-os-server&filter=eq~~platform~~linux-x64'));
assert.ok(compareVersions('5.1.42', '5.1.9') > 0 && compareVersions('v4.3.6', '5.0.6') < 0 && compareVersions('22.04', '22.04') === 0);
assert.equal(platformOf('x86_64'), 'linux-x64');
assert.equal(platformOf('aarch64'), 'linux-arm64');
assert.equal(platformOf('armv7l'), null);

// ---------- pré-checagem ----------
const ports = (busy: Record<string, string> = {}) =>
  m.ports.map((p) => `port_${p.port}_${p.protocol}=${busy[`${p.port}/${p.protocol}`] ?? ''}`).join('\n');
const base = (o: Record<string, string> = {}, busy: Record<string, string> = {}) =>
  Object.entries({
    os_id: 'ubuntu',
    os_version: '24.04',
    os_name: 'Ubuntu 24.04 LTS',
    arch: 'x86_64',
    cpus: '4',
    mem_mb: '7900',
    disk_free_gb: '80',
    systemd: 'yes',
    sudo: 'yes',
    podman: '4.9.3',
    installed: '',
    docker_containers: '0',
    velix_traefik: 'no',
    ufw: 'inactive',
    ...o,
  })
    .map(([k, v]) => `${k}=${v}`)
    .join('\n') + '\n' + ports(busy);

{
  const r = evaluatePrecheck(base(), m);
  assert.equal(r.ok, true);
  assert.equal(r.platform, 'linux-x64');
  assert.ok(r.items.every((i) => i.level === 'ok'), JSON.stringify(r.items.filter((i) => i.level !== 'ok')));
}
{
  const r = evaluatePrecheck(base({ mem_mb: '2000', disk_free_gb: '10', sudo: 'no', arch: 'armv7l' }), m);
  assert.equal(r.ok, false);
  const blocks = r.items.filter((i) => i.level === 'block').map((i) => i.title);
  assert.ok(blocks.includes('Memória insuficiente') && blocks.includes('Pouco disco livre') && blocks.includes('Sem acesso root') && blocks.includes('Arquitetura sem instalador'));
}
{
  // servidor "de 4 GB" (3.8 GB visíveis): passa no mínimo, com aviso de limite
  const r = evaluatePrecheck(base({ mem_mb: '3800', cpus: '2' }), m);
  assert.equal(r.ok, true);
  assert.ok(r.items.some((i) => i.title === 'Memória no limite'));
}
{
  // porta opcional ocupada = aviso; obrigatória = bloqueio; projetos do Velix = aviso forte
  const r = evaluatePrecheck(base({ docker_containers: '7', velix_traefik: 'yes' }, { '6789/tcp': 'iperf3', '3478/udp': 'coturn' }), m);
  assert.equal(r.ok, false);
  assert.ok(r.items.some((i) => i.level === 'block' && i.title === 'Porta 3478/udp ocupada' && i.detail.includes('coturn')));
  assert.ok(r.items.some((i) => i.level === 'warn' && i.title === 'Portas ocupadas' && i.detail.includes('6789/tcp (iperf3)') && !i.detail.includes('3478')));
  assert.ok(r.items.some((i) => i.level === 'warn' && i.title === 'Servidor compartilhado' && i.detail.includes('7 container')));
}
{
  // já instalado (troca de versão): as portas ocupadas são do próprio UniFi
  const r = evaluatePrecheck(base({ installed: '5.1.40' }, { '8080/tcp': 'uosserver', '11443/tcp': 'uosserver' }), m);
  assert.equal(r.ok, true);
  assert.equal(r.installedVersion, '5.1.40');
}
{
  const r = evaluatePrecheck(base({ os_id: 'rocky', os_name: 'Rocky Linux 9' }), m);
  assert.ok(r.ok && r.items.some((i) => i.level === 'warn' && i.title === 'Sistema não testado'));
}

// ---------- portas e comandos ----------
assert.ok(publicPortsEnv(m).includes('8080/tcp') && publicPortsEnv(m).includes('3478/udp') && !publicPortsEnv(m).includes('11443'), 'interface não é porta pública');
assert.ok(m.ports.find((p) => p.port === 8080)!.required && m.ports.find((p) => p.port === 3478)!.required);
assert.throws(() => scriptCommand('x', { 'A;rm': '1' }));
assert.throws(() => scriptCommand('a\nVELIX_HOST_SCRIPT_EOF\nb'));
assert.ok(scriptCommand('echo', { X: "it's" }).startsWith(`sudo env X='it'\\''s' bash -s <<'VELIX_HOST_SCRIPT_EOF'\n`));

// ---------- adoção / domínios ----------
assert.equal(normalizeHostname(' Inform.Exemplo.com. '), 'inform.exemplo.com');
assert.equal(normalizeHostname('http://x.com'), null);
assert.equal(normalizeHostname('semponto'), null);
assert.equal(informUrl('inform.exemplo.com'), 'http://inform.exemplo.com:8080/inform');
assert.equal(setInformCommand('inform.exemplo.com'), 'set-inform http://inform.exemplo.com:8080/inform');
assert.equal(integrationBase('https://unifi.ex.com/'), 'https://unifi.ex.com/proxy/network/integration/v1');

// ---------- rota do Traefik ----------
{
  const y = renderDynamicRouteToHostHttps({ name: 'velix-d1', hostname: 'unifi.ex.com', port: 11443 });
  assert.ok(y.includes('url: "https://host.docker.internal:11443"'));
  assert.ok(y.includes('serversTransport: velix-d1-host') && y.includes('insecureSkipVerify: true'));
  assert.ok(y.includes('certResolver: velix-le'), 'visitante continua com Let\'s Encrypt');
  assert.ok(y.includes('Host(`unifi.ex.com`)'));
}

// ---------- Integration API → snapshot → alertas ----------
{
  const devices = [
    { id: 'd1', name: 'AP Sala', model: 'U7PG2', macAddress: 'aa', ipAddress: '10.0.0.2', state: 'ONLINE', firmwareVersion: '6.6.77', firmwareUpdatable: true, features: ['accessPoint'] },
    { id: 'd2', name: 'Switch', model: 'USW-24', macAddress: 'bb', ipAddress: '10.0.0.3', state: 'OFFLINE', firmwareUpdatable: false, features: ['switching'] },
    { id: 'd3', name: 'Gateway', model: 'UXG-Lite', macAddress: 'cc', state: 'UPDATING', features: { switching: {} } },
  ].map(normalizeDevice);
  assert.deepEqual(devices.map((d) => [d.state, d.kind]), [['online', 'ap'], ['offline', 'switch'], ['pending', 'gateway']]);
  const clients = countClients([{ type: 'WIRED' }, { type: 'WIRELESS' }, { type: 'WIRELESS' }, { type: 'VPN' }]);
  assert.deepEqual(clients, { total: 4, wired: 1, wireless: 2, vpn: 1 });
  const snap = buildSnapshot('10.0.162', [{ id: 's1', name: 'Default', devices, clients }]);
  assert.deepEqual(snap.totals, { devices: 3, online: 1, offline: 1, pending: 1, clients: 4, firmwareOutdated: 1 });
  const now = new Date('2026-10-21T12:00:00Z');
  const conds = unifiAlertConditions({ id: 'h1', projectName: 'Rede', snapshot: snap, snapshotAt: now, snapshotError: null }, now);
  assert.equal(conds.length, 1, 'só o offline vira alerta (atualizando passa sozinho)');
  assert.equal(conds[0].fingerprint, 'unifi-device:h1:d2');
  assert.equal(conds[0].title, 'Switch caiu: Switch');
  assert.equal(categoryForFingerprint(conds[0].fingerprint), 'network', 'vai pro push na categoria de rede');
  // erro recente com leitura boa: mantém os alertas de aparelho (não pisca)
  assert.equal(unifiAlertConditions({ id: 'h1', projectName: 'Rede', snapshot: snap, snapshotAt: now, snapshotError: 'timeout' }, now)[0].fingerprint, 'unifi-device:h1:d2');
  // controladora muda há mais de 15 min: um alerta só, da controladora
  const stale = unifiAlertConditions({ id: 'h1', projectName: 'Rede', snapshot: snap, snapshotAt: new Date('2026-10-21T11:00:00Z'), snapshotError: 'timeout' }, now);
  assert.deepEqual(stale.map((c) => c.fingerprint), ['unifi-api:h1']);
}

assert.equal(backupFileName('rede', 'autobackup 1.unf', new Date('2026-10-21T03:04:00Z')), 'unifi-rede-202610210304-autobackup_1.unf');

// ---------- UniFi OS Server 6 (Network 11) por link oficial ----------
{
  const url = 'https://fw-download.ubnt.com/data/unifi-os-server/1a2b-linux-x64-6.0.12-0f0e.12-x64';
  const ok = customInstaller(` ${url} `, sha('B'.toLowerCase()), 'linux-x64');
  assert.ok(typeof ok !== 'string');
  assert.equal((ok as { version: string }).version, '6.0.12');
  assert.ok((customInstaller('https://evil.example.com/linux-x64-6.0.12', sha('b'), 'linux-x64') as string).includes('Ubiquiti'));
  assert.ok((customInstaller(url, sha('b'), 'linux-arm64') as string).includes('linux-arm64'), 'arquitetura errada');
  assert.ok((customInstaller(url, 'abc', 'linux-x64') as string).includes('SHA256'));
  assert.equal(networkGeneration('6.0.12'), 'UniFi Network 11 (PostgreSQL)');
  assert.equal(networkGeneration('5.1.42'), 'UniFi Network 9/10 (MongoDB)');
  const env = installEnv(m, ok as never, false);
  assert.equal(env.KEEP_UPDATER, '0');
  assert.equal(env.MIN_PODMAN, '4.9.3');
}
// Podman abaixo do que a Ubiquiti pede hoje bloqueia; Ubuntu 22.04 vira aviso
{
  const r = evaluatePrecheck(base({ podman: '4.6.2', os_version: '22.04', os_name: 'Ubuntu 22.04' }), m);
  assert.equal(r.ok, false);
  assert.ok(r.items.some((i) => i.level === 'block' && i.title === 'Podman antigo' && i.detail.includes('4.9.3')));
  assert.ok(r.items.some((i) => i.level === 'warn' && i.title === 'Sistema antigo'));
}

// ---------- rota: IP da ponte do Docker (o Traefik do painel não resolve host.docker.internal) ----------
{
  assert.equal(parseGateway('172.17.0.1 \n'), '172.17.0.1');
  assert.equal(parseGateway(''), null);
  assert.equal(gatewayFor({ s1: '172.17.0.1' }, 's1'), '172.17.0.1');
  assert.equal(gatewayFor({ s1: '172.17.0.1' }, 's2'), 'host.docker.internal');
  assert.equal(gatewayFor(null, 's1'), 'host.docker.internal');
  assert.equal(gatewayFor({ s1: 'evil;rm' }, 's1'), 'host.docker.internal');
  const y = renderDynamicRouteToHostHttps({ name: 'velix-d1', hostname: 'unifi.ex.com', port: 11443, host: '172.17.0.1' });
  assert.ok(y.includes('url: "https://172.17.0.1:11443"'));
}

console.log('host-apps.util self-check OK');

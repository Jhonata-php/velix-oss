/**
 * Self-check das funções puras do motor de implantação — sem framework:
 *   npx ts-node src/applications/applications.util.spec.ts
 */
import assert from 'node:assert';
import * as jsYaml from 'js-yaml';
import {
  slugify,
  appDir,
  allContainersUp,
  aggregateContainerStatus,
  containersByPrefix,
  parseExposedPorts,
  parseListeningTcpPorts,
  isValidContainerRef,
  mergeComposeFragments,
  applyAdvancedConfigsToCompose,
  networkOwnerName,
  routeContainerName,
  uniqueServiceName,
  parseMemUsage,
  parseCpuPercent,
  parseNetIo,
  computeNetworkThroughputKb,
  aggregateStatusFromServiceStatuses,
} from './applications.util';
import { syncPublishedPortFirewallCommand as fwCmd } from './applications.util';
import { renderCompose } from '../catalog/catalog.util';
import { uptimeKumaManifest } from '../catalog/manifests/uptime-kuma';
import { immichManifest } from '../catalog/manifests/immich';

assert.equal(slugify('Meu App Legal!'), 'meu-app-legal');
assert.equal(slugify('   '), 'app');
assert.equal(slugify('Ação Ção'), 'acao-cao');
assert.equal(appDir('minha-app'), '/opt/velix/apps/minha-app');

const ps = 'meuapp_app|Up 3 minutes\nmeuapp_db|Exited (0) 2 minutes ago';
assert.equal(allContainersUp(ps, ['meuapp_app']), true);
assert.equal(allContainersUp(ps, ['meuapp_app', 'meuapp_db']), false);
assert.equal(allContainersUp('', ['meuapp_app']), false);

assert.equal(aggregateContainerStatus(['meuapp_app'], ps), 'RUNNING');
assert.equal(aggregateContainerStatus(['meuapp_app', 'meuapp_db'], ps), 'ERROR');
assert.equal(aggregateContainerStatus(['meuapp_db'], ps), 'STOPPED');
assert.equal(aggregateContainerStatus(['meuapp_app'], ''), 'STOPPED');

const psMulti = 'wconect_wco-assinante|Up 43 hours\napps_crm|Up 41 hours\napps_need-site|Up 2 days\nnexus_app|Up 37 hours';
assert.deepEqual(containersByPrefix(psMulti, 'wconect'), ['wconect_wco-assinante']);
assert.deepEqual(containersByPrefix(psMulti, 'apps').sort(), ['apps_crm', 'apps_need-site']);
assert.deepEqual(containersByPrefix(psMulti, 'app'), []); // não confunde "app" com "apps_..."
assert.deepEqual(containersByPrefix(psMulti, 'inexistente'), []);

assert.deepEqual(parseExposedPorts('{"3001/tcp":{}}'), [{ port: 3001, protocol: 'tcp' }]);
assert.deepEqual(parseExposedPorts('{"9000/tcp":{},"9001/tcp":{}}'), [
  { port: 9000, protocol: 'tcp' },
  { port: 9001, protocol: 'tcp' },
]);
assert.deepEqual(parseExposedPorts('null'), []);
assert.deepEqual(parseExposedPorts(''), []);
assert.deepEqual(parseExposedPorts('não é json'), []);

// --- portas escutando de verdade (docker exec ... cat /proc/net/tcp) --------
const procNetTcp = [
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0', // 0.0.0.0:8080 LISTEN
  '   1: 0100007F:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12346 1 0000000000000000 100 0 0 10 0', // 127.0.0.1:80 LISTEN (loopback, ignora)
  '   2: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12347 1 0000000000000000 100 0 0 10 0', // 0.0.0.0:22 LISTEN
  '   3: 0100007F:1F90 00000000:0000 01 00000000:00000000 00:00000000 00000000     0        0 12348 1 0000000000000000 100 0 0 10 0', // ESTABLISHED, não LISTEN
].join('\n');
assert.deepEqual(parseListeningTcpPorts(procNetTcp), [22, 8080]);
assert.deepEqual(parseListeningTcpPorts(''), []);
assert.deepEqual(parseListeningTcpPorts('lixo qualquer\nmais lixo'), []);

console.log('applications.util self-check OK');

// --- identificador de container ---------------------------------------------
// Regressão: este valor vem da URL e entra num comando shell executado como
// root no servidor gerenciado.
assert.equal(isValidContainerRef('velix-traefik'), true);
assert.equal(isValidContainerRef('a1b2c3d4e5f6'), true);
assert.equal(isValidContainerRef('meuapp_app'), true);
assert.equal(isValidContainerRef('app.v2'), true);

assert.equal(isValidContainerRef('abc; id > /tmp/owned'), false);
assert.equal(isValidContainerRef('abc$(whoami)'), false);
assert.equal(isValidContainerRef('abc`whoami`'), false);
assert.equal(isValidContainerRef('abc|sh'), false);
assert.equal(isValidContainerRef('abc && rm -rf /'), false);
assert.equal(isValidContainerRef('--rm'), false);
assert.equal(isValidContainerRef(''), false);
assert.equal(isValidContainerRef('a'.repeat(200)), false);

console.log('container ref self-check OK');

// --- mergeComposeFragments ---------------------------------------------------
// Regressão do modelo de projeto: um projeto reúne composes de implantações
// diferentes (manifestos distintos, ou catálogo + Git) num único
// docker-compose.yml aplicado no servidor.

// vazio: sem implantação nenhuma, não escreve compose nenhum
assert.equal(mergeComposeFragments([]), '');
assert.equal(mergeComposeFragments(['', '  ']), '');

// uma implantação só: o merge devolve o mesmo conteúdo, só sem duplicar o
// bloco de rede (mesma implantação de sempre, sem nada pra juntar)
const kuma = renderCompose(uptimeKumaManifest, 'proj');
const mergedOne = mergeComposeFragments([kuma]);
assert.ok(mergedOne.includes('container_name: proj_app'));
assert.equal((mergedOne.match(/networks:\n {2}velix-proxy:/g) ?? []).length, 1);

// duas implantações diferentes no mesmo projeto: os serviços das duas
// aparecem, e o resultado ainda é um compose com UM services/UMA rede só
const immich = renderCompose(immichManifest, 'proj');
const merged = mergeComposeFragments([kuma, immich]);
assert.equal((merged.match(/^services:/gm) ?? []).length, 1, 'só um bloco services: no topo');
assert.ok(merged.includes('container_name: proj_app'), 'serviço do Uptime Kuma presente');
assert.ok(merged.includes(`image: ${immichManifest.services[0].image}`), 'serviço do Immich presente');
assert.equal((merged.match(/networks:\n {2}velix-proxy:\n {4}external: true/g) ?? []).length, 1, 'uma rede só no fim');

// volume com o mesmo nome em duas implantações vira uma linha só (mesmo
// comportamento de dedup que já existia dentro de um único manifesto)
const merged2x = mergeComposeFragments([kuma, kuma]);
const volumeLines = (merged2x.match(/^ {2}proj_[a-z0-9_]+:$/gm) ?? []).length;
assert.equal(volumeLines, 1, 'volume repetido entre implantações não duplica');

// volume replicado tem CORPO (driver/driver_opts): a dedup é por entrada, não
// por linha — senão o `driver: local` do segundo volume some e o YAML quebra
{
  const repl =
    'services:\n  web:\n    image: x\n\nvolumes:\n' +
    '  proj_data:\n    driver: local\n    driver_opts:\n      type: none\n      o: bind\n      device: /var/lib/velix/repl/@live/proj/data\n' +
    '  proj_cache:\n    driver: local\n    driver_opts:\n      type: none\n      o: bind\n      device: /var/lib/velix/repl/@live/proj/cache\n' +
    '\nnetworks:\n  velix-proxy:\n    external: true\n';
  const out = mergeComposeFragments([repl]);
  assert.ok(out.includes('  proj_cache:\n    driver: local\n    driver_opts:'), 'segundo volume mantém o corpo inteiro');
  const parsed = jsYaml.load(out) as any;
  assert.equal(parsed.volumes.proj_cache.driver_opts.device, '/var/lib/velix/repl/@live/proj/cache');
  assert.equal(parsed.volumes.proj_data.driver_opts.device, '/var/lib/velix/repl/@live/proj/data');
}

// --- rede (docker stats) ------------------------------------------------
assert.deepEqual(parseNetIo('796B / 1.26kB'), { rxKb: 0.796, txKb: 1.26 });
assert.deepEqual(parseNetIo('3.7MB / 916kB'), { rxKb: 3700, txKb: 916 });
assert.deepEqual(parseNetIo(null), { rxKb: null, txKb: null });

const t0 = new Date('2026-01-01T00:00:00Z');
const t1 = new Date('2026-01-01T00:00:10Z'); // +10s
const t2 = new Date('2026-01-01T00:00:20Z'); // +10s, contador reiniciou (container caiu e subiu)
assert.deepEqual(
  computeNetworkThroughputKb([
    { netRxKb: 100, netTxKb: 50, capturedAt: t0 },
    { netRxKb: 200, netTxKb: 150, capturedAt: t1 }, // +100rx +100tx em 10s = 20kB/s
    { netRxKb: 10, netTxKb: 10, capturedAt: t2 }, // caiu — contador resetou, não é taxa negativa
  ]),
  [null, 20, null],
);

// --- status agregado do projeto a partir dos serviços já salvos --------
assert.equal(aggregateStatusFromServiceStatuses(['RUNNING']), 'RUNNING');
assert.equal(aggregateStatusFromServiceStatuses(['RUNNING', 'RUNNING']), 'RUNNING');
assert.equal(aggregateStatusFromServiceStatuses(['STOPPED', 'STOPPED']), 'STOPPED');
assert.equal(aggregateStatusFromServiceStatuses(['RUNNING', 'STOPPED']), 'ERROR');
assert.equal(aggregateStatusFromServiceStatuses([]), 'STOPPED');

console.log('rede e status agregado self-check OK');

console.log('mergeComposeFragments self-check OK');

// --- applyAdvancedConfigsToCompose ------------------------------------------
// aba "Avançado": overrides de container (init/comando/caps/sysctls) injetados
// no compose já mesclado, por nome de serviço, sem mexer no resto do arquivo.

// sem configs relevantes: devolve o compose IDÊNTICO (nem passa pelo parser
// de YAML) — serviço que ninguém tocou na aba não pode ser reformatado.
assert.equal(applyAdvancedConfigsToCompose(mergedOne, {}), mergedOne);
assert.equal(applyAdvancedConfigsToCompose(mergedOne, { app: null }), mergedOne);
assert.equal(applyAdvancedConfigsToCompose(mergedOne, { app: {} }), mergedOne);
assert.equal(applyAdvancedConfigsToCompose('', { app: { init: true } }), '');

const withAdvanced = applyAdvancedConfigsToCompose(mergedOne, {
  app: { init: true, command: '  node server.js  ', capAdd: ['NET_ADMIN'], capDrop: ['ALL'], sysctls: { 'net.core.somaxconn': '1024' } },
});
assert.ok(withAdvanced.includes('init: true'), 'liga o tini init');
assert.ok(withAdvanced.includes('command: node server.js'), 'comando gravado sem espaços nas pontas');
assert.ok(withAdvanced.includes('NET_ADMIN'), 'cap_add aplicado');
assert.ok(withAdvanced.includes('cap_drop'), 'cap_drop aplicado');
assert.ok(withAdvanced.includes('net.core.somaxconn'), 'sysctls aplicado');
assert.ok(withAdvanced.includes('container_name: proj_app'), 'resto do serviço continua intacto');
assert.ok(!withAdvanced.includes('replicas'), 'nunca escreve replicas — ver comentário de AdvancedServiceConfig');

// desligar um campo (config sem a chave) remove o override que já existia —
// idempotente: aplicar `{}`-equivalente de novo não deixa "sujeira" pra trás
const cleared = applyAdvancedConfigsToCompose(withAdvanced, { app: { init: false } });
assert.ok(!cleared.includes('init: true'), 'desliga o tini init');
assert.ok(!cleared.includes('command:'), 'comando vazio remove o override');
assert.ok(!cleared.includes('cap_add'), 'cap_add vazio remove o override');

// limites de recursos
const limited = applyAdvancedConfigsToCompose(mergedOne, { app: { memoryMb: 512, cpus: 0.5 } });
assert.ok(limited.includes('mem_limit: 512m'), 'teto de memória');
assert.ok(limited.includes('cpus: 0.5'), 'teto de CPU');
const unlimited = applyAdvancedConfigsToCompose(limited, { app: { init: false } });
assert.ok(!unlimited.includes('mem_limit') && !unlimited.includes('cpus:'), 'sem valor remove o limite');

// network_mode: service:<outro> — e some o `networks` (o Compose recusa os dois)
const netShared = applyAdvancedConfigsToCompose(mergedOne, { app: { networkMode: 'service:guard' } });
assert.ok(netShared.includes('network_mode: service:guard'), 'network_mode aplicado');
assert.ok(!netShared.split('\nnetworks:')[0].includes('velix-proxy'), 'serviço sai da rede velix-proxy (o Compose recusa os dois)');
assert.ok(!applyAdvancedConfigsToCompose(netShared, { app: { init: false } }).includes('network_mode'), 'vazio remove network_mode');

// sidecar com rede compartilhada: o Docker recusa porta/expose/hostname
// ("conflicting options: port exposing and the container type network mode")
// — sai tudo do sidecar e a porta publicada vai pro dono da rede.
const twoServices = renderGitComposePair();
const sidecar = jsYaml.load(
  applyAdvancedConfigsToCompose(twoServices, { vpn: {}, app: { networkMode: 'service:vpn' } }),
) as { services: Record<string, Record<string, unknown>> };
const app = sidecar.services.app;
assert.equal(app.network_mode, 'service:vpn');
for (const key of ['ports', 'expose', 'hostname', 'networks', 'dns']) assert.ok(!(key in app), `sidecar sem ${key}`);
assert.deepEqual(sidecar.services.vpn.ports, ['51820:51820/udp', '8080:3000'], 'porta publicada do sidecar vai pro dono da rede');
assert.deepEqual(sidecar.services.vpn.networks, ['velix-proxy'], 'dono continua na velix-proxy');

function renderGitComposePair(): string {
  return mergeComposeFragments([
    'services:\n  vpn:\n    image: wg\n    container_name: proj_vpn\n    ports:\n      - "51820:51820/udp"\n    networks:\n      - velix-proxy\n\nnetworks:\n  velix-proxy:\n    external: true\n',
    'services:\n  app:\n    image: app\n    container_name: proj_app\n    hostname: app\n    dns:\n      - 1.1.1.1\n    ports:\n      - "8080:3000"\n    expose:\n      - "3000"\n    networks:\n      - velix-proxy\n\nnetworks:\n  velix-proxy:\n    external: true\n',
  ]);
}

// rota do Traefik: serviço com rede compartilhada aponta pro container do dono
const routeServices = [
  { name: 'vpn', containerName: 'proj_vpn', advancedConfig: null },
  { name: 'app', containerName: 'proj_app', advancedConfig: { networkMode: 'service:vpn' } },
  { name: 'db', containerName: 'proj_db', advancedConfig: { networkMode: 'service:sumiu' } },
];
assert.equal(networkOwnerName({ networkMode: ' service:vpn ' }), 'vpn');
assert.equal(networkOwnerName({}), null);
assert.equal(routeContainerName('app', routeServices), 'proj_vpn');
assert.equal(routeContainerName('vpn', routeServices), 'proj_vpn');
assert.equal(routeContainerName('db', routeServices), 'proj_db', 'dono inexistente: fica no próprio container');
assert.equal(routeContainerName('nada', routeServices), undefined);

// serviço citado no config mas que não existe no compose: ignorado, sem
// quebrar os outros (ex.: config órfã de um serviço já removido do projeto)
const withGhost = applyAdvancedConfigsToCompose(mergedOne, { 'nao-existe': { init: true } });
assert.equal(withGhost, mergedOne);

console.log('applyAdvancedConfigsToCompose self-check OK');

// --- uniqueServiceName -------------------------------------------------------
// Dois repositórios Git no mesmo projeto não podem virar os dois "app".
assert.equal(uniqueServiceName('my-backend', []), 'my-backend');
assert.equal(uniqueServiceName('My Backend!', []), 'my-backend');
assert.equal(uniqueServiceName('app', ['app']), 'app-2');
assert.equal(uniqueServiceName('app', ['app', 'app-2']), 'app-3');

console.log('uniqueServiceName self-check OK');

// --- parseMemUsage / parseCpuPercent ----------------------------------------
// Formato de `docker stats --format '{{.MemUsage}}|{{.CPUPerc}}'`.
assert.deepEqual(parseMemUsage('165.1MiB / 11.65GiB'), { usedMb: 165.1, totalMb: 11.65 * 1024 });
assert.deepEqual(parseMemUsage('500MiB / 1GiB'), { usedMb: 500, totalMb: 1024 });
assert.deepEqual(parseMemUsage(null), { usedMb: null, totalMb: null });
assert.deepEqual(parseMemUsage('lixo'), { usedMb: null, totalMb: null });

assert.equal(parseCpuPercent('4.47%'), 4.47);
assert.equal(parseCpuPercent('0.00%'), 0);
assert.equal(parseCpuPercent(null), null);
assert.equal(parseCpuPercent('lixo'), null);

console.log('parseMemUsage/parseCpuPercent self-check OK');

// firewall da porta publicada: protocolo certo no ufw (UDP publicado com
// regra TCP = porta publicada que nenhum pacote alcança).
assert.equal(fwCmd({ previousPort: null, previousCidr: null, port: 5000, cidr: null }), 'sudo ufw allow 5000/tcp');
assert.equal(fwCmd({ previousPort: null, previousCidr: null, port: 51820, cidr: null, protocol: 'udp' }), 'sudo ufw allow 51820/udp');
assert.equal(
  fwCmd({ previousPort: 5000, previousCidr: null, previousProtocol: null, port: 6881, cidr: '10.0.0.0/24', protocol: 'both' }),
  'sudo ufw delete allow 5000/tcp || true && sudo ufw allow from 10.0.0.0/24 to any port 6881 proto tcp && sudo ufw allow from 10.0.0.0/24 to any port 6881 proto udp',
);
assert.equal(
  fwCmd({ previousPort: 6881, previousCidr: null, previousProtocol: 'both', port: null, cidr: null }),
  'sudo ufw delete allow 6881/tcp || true && sudo ufw delete allow 6881/udp || true',
);
console.log('firewall de porta publicada self-check OK');

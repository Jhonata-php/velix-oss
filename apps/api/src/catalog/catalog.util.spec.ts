/**
 * Self-check das funções puras do catálogo — sem framework, roda com:
 *   npx ts-node src/catalog/catalog.util.spec.ts
 */
import assert from 'node:assert';
import {
  renderCompose,
  renderServiceEnvFiles,
  renderConfigFiles,
  tlsCertSpecs,
  opensslSelfSignedCommand,
  serviceBindMounts,
  interpolate,
  generateSecretValue,
  resolveSecrets,
  resolveVariables,
  allVariables,
  withImageTag,
  applyDeployCustomizations,
  servicePorts,
  validateManifest,
  scanSecurityRisks,
  highestRiskLevel,
  primaryContainerName,
  requiredServices,
  optionalServices,
  resolveIncludedServices,
  resolvedDatabaseName,
  serviceRoleLabel,
  pickVersionTags,
  applyStoredImages,
  splitImage,
  type VelixManifest,
} from './catalog.util';
import { uptimeKumaManifest } from './manifests/uptime-kuma';
import { QUICK_MANIFESTS } from './manifests/quick-apps';
import { homeAssistantMqttManifest } from './manifests/home-assistant-mqtt';
import { homeAssistantManifest } from './manifests/home-assistant';
import { immichManifest } from './manifests/immich';
import { mysqlManifest } from './manifests/mysql';
import { mariadbManifest } from './manifests/mariadb';
import { ghostManifest } from './manifests/ghost';
import { zabbixManifest } from './manifests/zabbix';
import { wgEasyManifest } from './manifests/wg-easy';
import { qbittorrentManifest } from './manifests/qbittorrent';

// validação: o manifesto oficial é válido
assert.equal(validateManifest(uptimeKumaManifest).ok, true);

// validação: primaryService que não existe é erro
const badManifest: VelixManifest = { ...uptimeKumaManifest, primaryService: 'nao-existe' };
const badResult = validateManifest(badManifest);
assert.equal(badResult.ok, false);
assert.ok(badResult.errors.some((e) => e.includes('primaryService')));

// compose renderizado: nome do container prefixado pelo slug do app, volume nomeado, rede externa
const compose = renderCompose(uptimeKumaManifest, 'meuapp');
assert.ok(compose.includes('container_name: meuapp_app'));
assert.ok(compose.includes('image: louislam/uptime-kuma:1.23.16'));
assert.ok(compose.includes('meuapp_data:/app/data'));
assert.ok(compose.includes('meuapp_data:\n'));
assert.ok(compose.includes('velix-proxy:\n    external: true'));

// volumeNameOverrides: pino o volume novo no volume real já existente (nome
// resolvido do projeto ANTIGO) em vez de deixar nascer um vazio com o nome
// derivado do slug novo — usado por moveDeployment (mover serviço entre projetos).
const composeWithOverride = renderCompose(uptimeKumaManifest, 'projetonovo', {}, [], {}, { data: 'projetoantigo_projetoantigo_data' });
assert.ok(composeWithOverride.includes('projetonovo_data:\n    name: projetoantigo_projetoantigo_data'), 'volume novo aponta pro nome real do volume antigo');
assert.ok(composeWithOverride.includes('projetonovo_data:/app/data'), 'o mount dentro do serviço continua usando a chave do projeto novo, só o top-level ganha o pin');
// sem override, comportamento continua idêntico a antes (não regressão) —
// só container_name: existe, nunca um `name:` de volume pinado
assert.ok(!renderCompose(uptimeKumaManifest, 'meuapp').includes('\n    name: '));

// --- replicação por volume: só os volumes listados viram bind no @live ----
// lista vazia (default) = YAML byte-idêntico ao de sempre (não-regressão)
assert.equal(renderCompose(uptimeKumaManifest, 'meuapp', {}, [], {}, {}, []), renderCompose(uptimeKumaManifest, 'meuapp'));
// com o volume "data" na lista: vira driver_opts bind apontando pro subvolume
// @live — mas a CHAVE (${slug}_${nome}) e a ref dentro do serviço continuam
// iguais, senão o mount não resolve
const composeReplicado = renderCompose(uptimeKumaManifest, 'meuapp', {}, [], {}, {}, ['data']);
assert.ok(composeReplicado.includes('device: /var/lib/velix/repl/@live/meuapp/data'), 'volume aponta pro subvolume @live');
assert.ok(composeReplicado.includes('  meuapp_data:'), 'chave do volume top-level preservada');
assert.ok(composeReplicado.includes('- meuapp_data:/app/data'), 'mount dentro do serviço inalterado');
assert.ok(composeReplicado.includes('o: bind'));

// nome do container primário bate com o que o compose realmente gera
assert.equal(primaryContainerName(uptimeKumaManifest, 'meuapp'), 'meuapp_app');

// publicar porta: só quando pedido (hostPorts), na porta recomendada do serviço
const withoutPort = renderCompose(uptimeKumaManifest, 'meuapp', {}, []);
assert.ok(!withoutPort.includes('ports:'), 'sem hostPorts, não publica porta nenhuma');
const withPort = renderCompose(uptimeKumaManifest, 'meuapp', {}, [], { app: 13001 });
assert.ok(withPort.includes('ports:\n      - "13001:3001"'), 'porta do host mapeada pra porta recomendada do container');

// segurança: manifesto oficial não deve disparar nenhum achado
assert.deepEqual(scanSecurityRisks(uptimeKumaManifest), []);

// segurança: sinalizadores conhecidos são detectados e classificados
const riskyManifest: VelixManifest = {
  ...uptimeKumaManifest,
  services: [{ name: 'app', image: 'algum/imagem', privileged: true, networkMode: 'host', dockerSocket: true }],
};
const findings = scanSecurityRisks(riskyManifest);
assert.equal(findings.length, 4); // blocked (privileged) + high (host) + medium (docker.sock) + low (tag sem versão)
assert.equal(highestRiskLevel(findings), 'blocked');
assert.equal(highestRiskLevel([]), 'low');

// interpolação: segredo e nome de serviço são resolvidos, texto sem placeholder passa direto
assert.equal(interpolate('senha={{secret:DB_PASS}}', 'meuapp', { DB_PASS: 'xyz123' }), 'senha=xyz123');
assert.equal(interpolate('host={{service:db}}', 'meuapp', {}), 'host=meuapp_db');
assert.equal(interpolate('sem-placeholder', 'meuapp', {}), 'sem-placeholder');
assert.equal(interpolate('{{secret:FALTANDO}}', 'meuapp', {}), '');
assert.equal(interpolate('user={{var:ADMIN_USER}}', 'meuapp', {}, { ADMIN_USER: 'root' }), 'user=root');
assert.equal(interpolate('user={{var:FALTANDO}}', 'meuapp', {}), 'user=');

// resolveVariables: valor do usuário tem prioridade, senão cai no default do manifesto
const withVariables: VelixManifest = {
  ...uptimeKumaManifest,
  services: [
    {
      name: 'app',
      image: 'x:1',
      variables: [{ key: 'ADMIN_USER', label: 'Usuário', type: 'text', default: 'admin' }],
    },
  ],
};
assert.deepEqual(resolveVariables(withVariables, { ADMIN_USER: 'admin' }), { ADMIN_USER: 'admin' });
assert.deepEqual(resolveVariables(withVariables, {}), { ADMIN_USER: 'admin' });
assert.deepEqual(
  allVariables(withVariables).map((v) => v.key),
  ['ADMIN_USER'],
);

// withImageTag: troca só a tag, sem confundir com porta de registry privado
assert.equal(withImageTag('n8nio/n8n:1.71.3', 'latest'), 'n8nio/n8n:latest');
assert.equal(withImageTag('n8nio/n8n', 'latest'), 'n8nio/n8n:latest');
assert.equal(withImageTag('myregistry.io:5000/n8n', 'latest'), 'myregistry.io:5000/n8n:latest');
assert.equal(withImageTag('myregistry.io:5000/n8n:1.0', 'latest'), 'myregistry.io:5000/n8n:latest');

// applyDeployCustomizations: sem overrides, devolve o mesmo objeto (sem clonar à toa)
assert.equal(applyDeployCustomizations(withVariables, {}), withVariables);

// applyDeployCustomizations: tag e env extra só no serviço principal ("app")
const customized = applyDeployCustomizations(withVariables, { imageTag: '2.0', extraEnv: { API_KEY: 'abc123' } });
assert.equal(customized.services[0].image, 'x:2.0');
assert.deepEqual(customized.services[0].environment, { API_KEY: 'abc123' });
// env extra não apaga variável do manifesto original quando ele já declarava `environment`
const withEnv: VelixManifest = {
  ...withVariables,
  services: [{ ...withVariables.services[0], environment: { FIXO: '1' } }],
};
assert.deepEqual(applyDeployCustomizations(withEnv, { extraEnv: { EXTRA: '2' } }).services[0].environment, {
  FIXO: '1',
  EXTRA: '2',
});

// geração de segredo: tamanho correto, dois valores gerados nunca são iguais
const secretA = generateSecretValue();
const secretB = generateSecretValue();
assert.ok(secretA.length > 0);
assert.notEqual(secretA, secretB);
assert.equal(generateSecretValue(8).length > 0, true);

// resolveSecrets: uma chave por segredo declarado
const withSecrets: VelixManifest = {
  ...uptimeKumaManifest,
  secrets: [{ key: 'ROOT_PASSWORD' }, { key: 'APP_PASSWORD' }],
  services: [{ name: 'db', image: 'mysql:8', environment: { MYSQL_ROOT_PASSWORD: '{{secret:ROOT_PASSWORD}}' } }],
};
const resolved = resolveSecrets(withSecrets);
assert.deepEqual(Object.keys(resolved).sort(), ['APP_PASSWORD', 'ROOT_PASSWORD']);

// resolveSecrets: valor digitado pelo usuário tem prioridade sobre o gerado
// automático (ex.: senha root customizada na hora de criar um banco) —
// vazio ou ausente continua gerando, chave desconhecida é ignorada
assert.equal(resolveSecrets(withSecrets, { ROOT_PASSWORD: 'minhaSenha123' }).ROOT_PASSWORD, 'minhaSenha123');
assert.notEqual(resolveSecrets(withSecrets, { ROOT_PASSWORD: '' }).ROOT_PASSWORD, '');
assert.ok(resolveSecrets(withSecrets, { ROOT_PASSWORD: '  ' }).ROOT_PASSWORD.trim().length > 0, 'senha só com espaço não conta como escolhida — gera automático');
assert.equal(Object.keys(resolveSecrets(withSecrets, { CHAVE_QUE_NAO_EXISTE: 'x' })).length, 2);

// manifestos oficiais de MySQL/MariaDB continuam válidos com o usuário de
// app opcional (APP_USER/APP_PASSWORD) — pego de propósito fora do laço de
// QUICK_MANIFESTS mais abaixo, que não inclui os manifestos "oficiais"
assert.equal(validateManifest(mysqlManifest).ok, true);
assert.equal(validateManifest(mariadbManifest).ok, true);

// Zabbix: 3 serviços (db/server/web) com dependsOn encadeado — confirma que
// as referências entre eles (nome do serviço, primaryService) batem.
assert.equal(validateManifest(zabbixManifest).ok, true, JSON.stringify(validateManifest(zabbixManifest).errors));
assert.equal(highestRiskLevel(scanSecurityRisks(zabbixManifest)), 'low', 'sem privileged/host network/docker socket');
// usuário de app em branco: MYSQL_USER/MARIADB_USER vazios (a imagem oficial
// pula a criação do usuário extra quando isso acontece)
const mysqlComposeNoAppUser = renderCompose(mysqlManifest, 'meuapp');
assert.ok(mysqlComposeNoAppUser.includes('env_file:\n      - ./secrets/db.env'), 'segredos do MySQL continuam via env_file, não inline');

// compose com segredos: nenhum valor sensível inline, usa env_file
const composeWithSecrets = renderCompose(withSecrets, 'meuapp');
assert.ok(!composeWithSecrets.includes(resolved.ROOT_PASSWORD));
assert.ok(composeWithSecrets.includes('env_file:\n      - ./secrets/db.env'));
assert.ok(!composeWithSecrets.includes('environment:'));

// arquivo de env real (fora do compose salvo) tem o valor resolvido
const envFiles = renderServiceEnvFiles(withSecrets, 'meuapp', resolved);
assert.equal(envFiles.db, `MYSQL_ROOT_PASSWORD=${resolved.ROOT_PASSWORD}\n`);

// arquivo de env real com segredo + variável misturados (padrão do Grafana): ambos resolvidos
const withSecretAndVariable: VelixManifest = {
  ...uptimeKumaManifest,
  secrets: [{ key: 'ADMIN_PASSWORD' }],
  services: [
    {
      name: 'app',
      image: 'x:1',
      environment: { GF_SECURITY_ADMIN_USER: '{{var:ADMIN_USER}}', GF_SECURITY_ADMIN_PASSWORD: '{{secret:ADMIN_PASSWORD}}' },
      variables: [{ key: 'ADMIN_USER', label: 'Usuário', type: 'text', default: 'admin' }],
    },
  ],
};
const mixedSecrets = resolveSecrets(withSecretAndVariable);
const mixedVariables = resolveVariables(withSecretAndVariable, { ADMIN_USER: 'root' });
const mixedEnvFiles = renderServiceEnvFiles(withSecretAndVariable, 'meuapp', mixedSecrets, mixedVariables);
assert.equal(mixedEnvFiles.app, `GF_SECURITY_ADMIN_USER=root\nGF_SECURITY_ADMIN_PASSWORD=${mixedSecrets.ADMIN_PASSWORD}\n`);

// manifesto sem segredos: renderServiceEnvFiles não gera nada
assert.deepEqual(renderServiceEnvFiles(uptimeKumaManifest, 'meuapp', {}), {});

// portas do serviço: recomendada vem primeiro
const withPorts: VelixManifest = {
  ...uptimeKumaManifest,
  services: [{ name: 'app', image: 'x:1', ports: [{ port: 3000 }, { port: 3001, recommended: true }] }],
};
assert.deepEqual(
  servicePorts(withPorts, 'app').map((p) => p.port),
  [3001, 3000],
);
assert.deepEqual(servicePorts(withPorts, 'nao-existe'), []);

// componentes: obrigatório sempre incluso, opcional só quando selecionado
const withOptional: VelixManifest = {
  ...uptimeKumaManifest,
  services: [
    { name: 'app', image: 'x:1' },
    { name: 'db', image: 'postgres:16' },
    { name: 'cache', image: 'redis:7', optional: true },
    { name: 'onlyoffice', image: 'onlyoffice/documentserver:8', optional: true, dependsOn: ['cache'] },
  ],
};
assert.deepEqual(requiredServices(withOptional).map((s) => s.name), ['app', 'db']);
assert.deepEqual(optionalServices(withOptional).map((s) => s.name), ['cache', 'onlyoffice']);

// sem seleção: só obrigatórios
assert.deepEqual(
  resolveIncludedServices(withOptional).map((s) => s.name).sort(),
  ['app', 'db'],
);
// selecionando só onlyoffice: cache entra junto (dependência em cascata)
assert.deepEqual(
  resolveIncludedServices(withOptional, ['onlyoffice']).map((s) => s.name).sort(),
  ['app', 'cache', 'db', 'onlyoffice'],
);

// compose respeita a seleção: onlyoffice fora quando não selecionado
const composeWithoutOptional = renderCompose(withOptional, 'meuapp');
assert.ok(!composeWithoutOptional.includes('onlyoffice'));
assert.ok(!composeWithoutOptional.includes('cache'));

// compose com onlyoffice selecionado: cache entra (dependência) e depends_on aparece
const composeWithOptional = renderCompose(withOptional, 'meuapp', {}, ['onlyoffice']);
assert.ok(composeWithOptional.includes('onlyoffice:'));
assert.ok(composeWithOptional.includes('cache:'));
assert.ok(composeWithOptional.includes('depends_on:\n      - cache'));

// volume com o mesmo nome em dois serviços vira UM volume top-level só (não duplicado)
const sharedVolume: VelixManifest = {
  ...uptimeKumaManifest,
  services: [
    { name: 'app', image: 'x:1', volumes: [{ name: 'shared', containerPath: '/data' }] },
    { name: 'cron', image: 'x:1', command: '/cron.sh', volumes: [{ name: 'shared', containerPath: '/data' }] },
  ],
};
const sharedCompose = renderCompose(sharedVolume, 'meuapp');
assert.equal((sharedCompose.match(/meuapp_shared:/g) ?? []).length, 3); // 2x no volumes: dos serviços + 1x no bloco top-level

// validação: dependsOn apontando pra serviço inexistente é erro
const badDeps: VelixManifest = { ...uptimeKumaManifest, services: [{ name: 'app', image: 'x:1', dependsOn: ['fantasma'] }] };
assert.equal(validateManifest(badDeps).ok, false);

// validação: todo manifesto do catálogo passa na validação estrutural, tem slug
// único e fixa a versão da imagem (a tabela de quick-apps é gerada, então um
// erro de digitação lá vira 100 apps quebrados de uma vez)
const catalog = [...QUICK_MANIFESTS, immichManifest];
const catalogSlugs = catalog.map((m) => m.slug);
assert.equal(new Set(catalogSlugs).size, catalogSlugs.length, 'slug duplicado no catálogo');
for (const manifest of catalog) {
  const result = validateManifest(manifest);
  assert.equal(result.ok, true, `${manifest.slug}: ${result.errors.join('; ')}`);
  assert.ok(manifest.services.some((s) => s.ports?.length), `${manifest.slug} sem porta declarada`);
  for (const service of manifest.services) {
    assert.ok(/:[^:]+$/.test(service.image), `${manifest.slug}: imagem "${service.image}" sem tag`);
    assert.ok(!service.image.endsWith(':latest'), `${manifest.slug}: imagem sem versão fixa`);
  }
}

// resolvedDatabaseName: banco fixo no manifesto (Ghost) — nunca cai no fallback 'app'
assert.equal(resolvedDatabaseName(ghostManifest, 'db', {}), 'ghost');

// resolvedDatabaseName: banco vem de variável do usuário (manifesto genérico do MySQL)
assert.equal(resolvedDatabaseName(mysqlManifest, 'mysql', { DATABASE_NAME: 'minhaapp' }), 'minhaapp');
assert.equal(resolvedDatabaseName(mysqlManifest, 'mysql', {}), 'app'); // sem valor: cai no default da variável

// resolvedDatabaseName: sem manifesto (implantação via Git) ou serviço desconhecido — fallback final
assert.equal(resolvedDatabaseName(null, 'db', {}), 'app');
assert.equal(resolvedDatabaseName(ghostManifest, 'servico-inexistente', {}), 'app');

// wg-easy: NET_ADMIN é permitido (não bloqueia o deploy) e vira cap_add no
// compose; sysctls também é renderizado; a porta recomendada é a UDP
// (51820, dados da VPN), publicada com sufixo /udp — TCP sem sufixo
// publicaria a porta certa como protocolo errado, e nenhum pacote chegaria.
const wgEasyRisk = highestRiskLevel(scanSecurityRisks(wgEasyManifest));
assert.notEqual(wgEasyRisk, 'blocked', 'wg-easy não deveria ser bloqueado só por pedir NET_ADMIN');
const wgEasyCompose = renderCompose(wgEasyManifest, 'meuvpn');
assert.ok(wgEasyCompose.includes('cap_add:\n    - NET_ADMIN'), 'cap_add não renderizado');
assert.ok(wgEasyCompose.includes('sysctls:\n    - net.ipv4.ip_forward=1'), 'sysctls não renderizado');
const wgEasyWithPort = renderCompose(wgEasyManifest, 'meuvpn', {}, [], { app: 51820 });
assert.ok(wgEasyWithPort.includes('"51820:51820/udp"'), 'porta recomendada deveria publicar como UDP');

// protocolo escolhido pelo usuário: UDP pega a porta UDP declarada no
// manifesto (não a web recomendada), 'both' publica TCP + UDP na mesma porta.
const qbUdp = renderCompose(qbittorrentManifest, 'bt', {}, [], { app: { port: 6881, protocol: 'udp' } });
assert.ok(qbUdp.includes('ports:\n      - "6881:6881/udp"'), 'UDP deveria mirar a porta 6881/udp do manifesto');
const qbBoth = renderCompose(qbittorrentManifest, 'bt', {}, [], { app: { port: 6881, protocol: 'both' } });
assert.ok(qbBoth.includes('ports:\n      - "6881:6881"\n      - "6881:6881/udp"'), 'both = duas linhas');
const qbTcp = renderCompose(qbittorrentManifest, 'bt', {}, [], { app: { port: 18080, protocol: 'tcp' } });
assert.ok(qbTcp.includes('ports:\n      - "18080:8080"\n'), 'TCP continua na porta web recomendada');
const kumaUdp = renderCompose(uptimeKumaManifest, 'meuapp', {}, [], { app: { port: 13001, protocol: 'udp' } });
assert.ok(kumaUdp.includes('"13001:3001/udp"'), 'sem porta UDP declarada, usa a recomendada em UDP');

// porta interna escolhida pelo usuário vence a recomendada (wg-easy: publicar a UI web 51821 em vez da VPN)
const wgWeb = renderCompose(wgEasyManifest, 'meuvpn', {}, [], { app: { port: 8443, containerPort: 51821, protocol: 'tcp' } });
assert.ok(wgWeb.includes('ports:\n      - "8443:51821"\n'), 'deveria mapear pra porta interna escolhida');

// --- extraVolumes: volume manual por serviço, além dos do manifesto ---------
{
  const baseline = renderCompose(uptimeKumaManifest, 'demo', {}, [], {}, {}, []);
  const withEmpty = renderCompose(uptimeKumaManifest, 'demo', {}, [], {}, {}, [], {});
  assert.strictEqual(withEmpty, baseline, 'extraVolumes vazio não muda o YAML');

  const out = renderCompose(uptimeKumaManifest, 'demo', {}, [], {}, {}, [], {
    app: [{ name: 'uploads', containerPath: '/app/storage' }],
  });
  // volume do manifesto continua
  assert.ok(out.includes('- demo_data:/app/data'), 'volume do manifesto preservado');
  // volume extra entra no bloco do serviço
  assert.ok(out.includes('- demo_uploads:/app/storage'), 'volume extra montado no serviço');
  // e no mapa de nível superior, no mesmo formato dos do manifesto (sem `name:`)
  assert.ok(/\nvolumes:\n(?:.*\n)*?  demo_uploads:\n/.test(out), 'volume extra no mapa de nível superior');
  assert.ok(!out.includes('name: demo_uploads'), 'volume de catálogo não leva `name:` (igual aos do manifesto)');

  // serviço que não existe no manifesto é ignorado
  const out2 = renderCompose(uptimeKumaManifest, 'demo', {}, [], {}, {}, [], {
    naoexiste: [{ name: 'x', containerPath: '/x' }],
  });
  assert.ok(!out2.includes('demo_x'), 'serviço fora do conjunto incluído é ignorado');
}

// app versionado (Zabbix): a versão escolhida troca server e web juntos, o banco fica como está
{
  const m = zabbixManifest;
  const out = applyDeployCustomizations(m, { imageTag: '7.4.15' });
  const img = (n: string) => out.services.find((s) => s.name === n)!.image;
  assert.equal(img('server'), 'zabbix/zabbix-server-pgsql:alpine-7.4.15');
  assert.equal(img('web'), 'zabbix/zabbix-web-nginx-pgsql:alpine-7.4.15');
  assert.equal(img('db'), m.services.find((s) => s.name === 'db')!.image);
  assert.equal(serviceRoleLabel({ name: 'db' }), 'Banco de dados');
  assert.equal(serviceRoleLabel({ name: 'xyz', label: 'Meu papel' }), 'Meu papel');
}

// versões disponíveis: mesma forma da tag atual, sem pré-lançamento, da mais nova pra mais antiga
assert.deepEqual(pickVersionTags('11.4.0', ['latest', '12.0.1', '11.4.0', '11.10.2', '11.4.0-ubuntu', '12.0.0-rc1', '9.5.21']), ['12.0.1', '11.10.2', '11.4.0', '9.5.21']);
assert.deepEqual(pickVersionTags('v2.2.1', ['v2.10.0', 'v2.2.1', '2.3.0', 'v2.3.0-beta']), ['v2.10.0', 'v2.2.1']);
assert.deepEqual(pickVersionTags('alpine-7.0.31', ['alpine-7.4.15', 'alpine-7.0.31', 'ubuntu-7.4.15', 'alpine-7.4-latest']), ['alpine-7.4.15', 'alpine-7.0.31']);
assert.deepEqual(splitImage('grafana/grafana-oss:11.4.0'), { repo: 'grafana/grafana-oss', tag: '11.4.0' });
assert.deepEqual(splitImage('localhost:5000/x'), { repo: 'localhost:5000/x', tag: 'latest' });
{
  const m = applyStoredImages(zabbixManifest, [{ name: 'web', image: 'zabbix/zabbix-web-nginx-pgsql:alpine-7.2.15' }]);
  assert.equal(m.services.find((s) => s.name === 'web')!.image, 'zabbix/zabbix-web-nginx-pgsql:alpine-7.2.15');
  assert.equal(m.services.find((s) => s.name === 'db')!.image, zabbixManifest.services.find((s) => s.name === 'db')!.image);
}

// Home Assistant + Mosquitto: arquivos de config bind-montados e certificado
// TLS self-signed — os dois primitivos novos do manifesto.
{
  const m = homeAssistantMqttManifest;
  assert.equal(validateManifest(m).ok, true, JSON.stringify(validateManifest(m).errors));
  assert.equal(highestRiskLevel(scanSecurityRisks(m)), 'low', 'sem privileged/host network/latest');

  const compose = renderCompose(m, 'casa');
  // Home Assistant atrás do Traefik precisa de trusted_proxies, senão 400 Bad Request
  assert.ok(
    compose.includes('- ./config/homeassistant/configuration.yaml:/config/configuration.yaml:ro'),
    'configuration.yaml do HA não bind-montado',
  );
  const haFiles = renderConfigFiles(m, 'casa');
  assert.ok(haFiles['config/homeassistant/configuration.yaml'].includes('use_x_forwarded_for: true'), 'proxy reverso não liberado');
  assert.ok(haFiles['config/homeassistant/configuration.yaml'].includes('172.16.0.0/12'), 'faixa de proxy confiável ausente');
  // mosquitto.conf bind-montado read-only (caminho relativo ao diretório do app)
  assert.ok(
    compose.includes('- ./config/mosquitto/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro'),
    'config bind não renderizado',
  );
  // cert + chave TLS bind-montados read-only
  assert.ok(compose.includes('- ./config/mosquitto/tls/cert.pem:/mosquitto/certs/cert.pem:ro'), 'cert bind não renderizado');
  assert.ok(compose.includes('- ./config/mosquitto/tls/key.pem:/mosquitto/certs/key.pem:ro'), 'key bind não renderizado');
  // volumes nomeados persistentes continuam no bloco de nível superior; binds NÃO
  assert.ok(/\nvolumes:\n(?:.*\n)*?  casa_mosquitto-data:\n/.test(compose), 'volume de dados persistente ausente');
  assert.ok(!/\nvolumes:\n(?:.*\n)*?  \.\/config/.test(compose), 'bind não deveria virar volume de nível superior');
  // Home Assistant depende do broker
  assert.ok(/homeassistant:[\s\S]*?depends_on:\n      - mosquitto/.test(compose), 'depends_on do broker ausente');

  // conteúdo dos arquivos de config a gravar no host
  const files = renderConfigFiles(m, 'casa');
  assert.deepEqual(
    Object.keys(files).sort(),
    ['config/homeassistant/configuration.yaml', 'config/mosquitto/mosquitto.conf'],
  );
  assert.ok(files['config/mosquitto/mosquitto.conf'].includes('listener 8883'), 'listener TLS ausente');
  assert.ok(files['config/mosquitto/mosquitto.conf'].includes('listener 1883'), 'listener local ausente');
  assert.ok(files['config/mosquitto/mosquitto.conf'].includes('allow_anonymous true'), 'allow_anonymous ausente');

  // specs de certificado + comando openssl idempotente e com CN higienizado
  const specs = tlsCertSpecs(m, 'casa');
  assert.equal(specs.length, 1);
  assert.deepEqual(serviceBindMounts(m.services.find((s) => s.name === 'mosquitto')!).map((b) => b.kind), [
    'config',
    'tls-cert',
    'tls-key',
  ]);
  const cmd = opensslSelfSignedCommand('/opt/velix/apps/casa', specs[0]);
  assert.ok(cmd.includes('[ -f /opt/velix/apps/casa/config/mosquitto/tls/cert.pem ]'), 'openssl não é idempotente');
  assert.ok(cmd.includes('openssl req -x509'), 'comando openssl ausente');
  assert.ok(cmd.includes('-subj "/CN=Velix Mosquitto"'), 'CN self-signed ausente');
  // CN com caractere que quebraria o -subj é higienizado
  const dirty = opensslSelfSignedCommand('/d', { certRelPath: 'c', keyRelPath: 'k', commonName: 'a/b"c' });
  assert.ok(dirty.includes('-subj "/CN=abc"'), 'CN deveria ser higienizado');

  // Home Assistant standalone: mesmo configuration.yaml com trusted_proxies
  assert.equal(validateManifest(homeAssistantManifest).ok, true);
  const haStandalone = renderConfigFiles(homeAssistantManifest, 'ha');
  assert.ok(
    haStandalone['config/app/configuration.yaml']?.includes('use_x_forwarded_for: true'),
    'HA standalone sem trusted_proxies',
  );
}

console.log(`catalog.util self-check OK (${catalog.length} manifestos novos validados)`);

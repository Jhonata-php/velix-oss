/** Self-check: npx ts-node src/applications/replication-volumes.util.spec.ts */
import assert from 'node:assert';
import { renderCompose, resolveVariables } from '../catalog/catalog.util';
import { mysqlManifest } from '../catalog/manifests/mysql';
import { umamiManifest } from '../catalog/manifests/umami';
import {
  boundSubvolumeNames,
  preserveSubvolumeBinds,
  bindVolumesToSubvolume,
  subvolumeDirsFor,
  buildMigrateVolumeCommand,
  topLevelVolumes,
  serviceVolumeNames,
  rewriteComposeForReplication,
  REPL_LIVE_ROOT,
} from './replication-volumes.util';

const yaml = bindVolumesToSubvolume(['data', 'config'], 'meuapp');
// chave do volume top-level é prefixada pelo slug (bate com a ref
// `${slug}_${nome}` dentro do serviço); só o device usa o nome puro.
assert.ok(yaml.includes('  meuapp_data:'));
assert.ok(yaml.includes('  meuapp_config:'));
assert.ok(yaml.includes('    driver: local'));
assert.ok(yaml.includes('      type: none'));
assert.ok(yaml.includes('      o: bind'));
assert.ok(yaml.includes(`      device: ${REPL_LIVE_ROOT}/meuapp/data`));
assert.ok(yaml.includes(`      device: ${REPL_LIVE_ROOT}/meuapp/config`));

assert.deepEqual(subvolumeDirsFor(['data'], 'meuapp'), [`${REPL_LIVE_ROOT}/meuapp/data`]);

const cmd = buildMigrateVolumeCommand('meuapp_meuapp_data', 'meuapp', 'data');
// A origem sai do PRÓPRIO Docker, nunca de um caminho chutado: com `data-root`
// customizado (Docker noutro disco) o /var/lib/docker/volumes/... não existe, o
// rsync e a conferência eram pulados em silêncio e o `docker volume rm`
// destruía o volume VIVO — sucesso reportado, dados perdidos.
assert.ok(cmd.includes("SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' meuapp_meuapp_data 2>/dev/null || true)"));
assert.ok(!/\/var\/lib\/docker\/volumes/.test(cmd), 'sem caminho de volume Docker chutado');
assert.ok(cmd.includes('sudo rsync -aH --numeric-ids --delete "$SRC/"'), 'copia a partir do Mountpoint real');
assert.ok(cmd.includes(`${REPL_LIVE_ROOT}/meuapp/data/`));
// sem volume no Docker (já migrado, ou nunca criado) → sai 0 sem tocar em nada
assert.ok(cmd.includes(`[ -n "$SRC" ] ||`));
assert.ok(cmd.includes('não existe, nada a migrar'));
assert.ok(cmd.indexOf('$SRC" ] ||') < cmd.indexOf('rsync'), 'checa a origem antes de copiar');
// guarda: destino com dados (e o volume ainda existindo) = segundo disparo do
// toggle, aborta ANTES do --delete apagar os dados vivos — e diz o que fazer
assert.ok(cmd.includes(`[ -z "$(sudo ls -A ${REPL_LIVE_ROOT}/meuapp/data/ 2>/dev/null)" ] ||`));
assert.ok(cmd.includes(`verifique/limpe ${REPL_LIVE_ROOT}/meuapp/data/ antes de tentar de novo`));
assert.ok(cmd.indexOf('ls -A') < cmd.indexOf('rsync'), 'guarda antes do rsync');
// remove o volume Docker antigo — o compose ignora driver_opts em volume existente
assert.ok(cmd.includes('sudo docker volume rm meuapp_meuapp_data'));
assert.ok(cmd.indexOf('rsync') < cmd.indexOf('docker volume rm'), 'copia antes de destruir');
// e só destrói se a cópia não terminou vazia com origem cheia
assert.ok(cmd.includes('falhou (destino vazio), abortando antes de remover o volume'));
assert.ok(
  cmd.indexOf('destino vazio') < cmd.indexOf('docker volume rm'),
  'confere a cópia antes de destruir a origem',
);

// topLevelVolumes: catálogo (sem `name:`) → Docker duplo-prefixa o nome real
{
  const catalog = 'services:\n  web:\n    image: x\n    volumes:\n      - meuapp_data:/data\n\nvolumes:\n  meuapp_data:\n  meuapp_cache:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  assert.deepEqual(topLevelVolumes(catalog, 'meuapp'), [
    { vol: 'data', realName: 'meuapp_meuapp_data' },
    { vol: 'cache', realName: 'meuapp_meuapp_cache' },
  ]);
  assert.deepEqual(topLevelVolumes('services:\n  web: {}\n', 'meuapp'), []);
}

// topLevelVolumes: Git (`name:` explícito) → sem duplo prefixo
{
  const git = 'services:\n  app:\n    image: x\n    volumes:\n      - meuapp_data:/data\n\nvolumes:\n  meuapp_data:\n    name: meuapp_data\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  assert.deepEqual(topLevelVolumes(git, 'meuapp'), [{ vol: 'data', realName: 'meuapp_data' }]);
}

// rewriteComposeForReplication: bind SÓ nos volumes listados, os outros ficam
{
  const merged = 'services:\n  db:\n    image: x\n    volumes:\n      - meuapp_data:/data\n  cache:\n    image: y\n    volumes:\n      - meuapp_cache:/c\n\nvolumes:\n  meuapp_data:\n  meuapp_cache:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  const out = rewriteComposeForReplication(merged, ['data'], 'meuapp');
  assert.ok(out.includes('      device: /var/lib/velix/repl/@live/meuapp/data'), 'data vira bind');
  assert.ok(!out.includes('@live/meuapp/cache'), 'cache NÃO é replicado');
  // o volume não-replicado continua declarado no bloco top-level
  assert.ok(/\n {2}meuapp_cache:\n(?! {4}driver)/.test(out), 'meuapp_cache continua volume nomeado comum');
  // mounts por serviço intactos, networks preservado
  assert.ok(out.includes('      - meuapp_data:/data') && out.includes('      - meuapp_cache:/c'));
  assert.ok(out.includes('networks:\n  velix-proxy:\n    external: true'));
  // idempotente: reexecutar não duplica o bloco driver_opts do data
  const twice = rewriteComposeForReplication(out, ['data'], 'meuapp');
  assert.equal((twice.match(/device: \/var\/lib\/velix\/repl\/@live\/meuapp\/data/g) || []).length, 1, 'idempotente');
  // preserva a linha `name:` de um volume Git não-replicado
  const git = 'services:\n  app:\n    image: x\n    volumes:\n      - g_data:/d\n      - g_logs:/l\n\nvolumes:\n  g_data:\n    name: g_data\n  g_logs:\n    name: g_logs\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  const gout = rewriteComposeForReplication(git, ['data'], 'g');
  assert.ok(gout.includes('@live/g/data') && gout.includes('  g_logs:\n    name: g_logs'), 'g_logs mantém name:');
}

// serviceVolumeNames: só os volumes daquele serviço
{
  const compose = 'services:\n  db:\n    image: x\n    volumes:\n      - meuapp_data:/var/lib/data\n      - meuapp_wal:/wal\n  cache:\n    image: y\n    volumes:\n      - meuapp_cache:/c\n\nvolumes:\n  meuapp_data:\n  meuapp_wal:\n  meuapp_cache:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  assert.deepEqual(serviceVolumeNames(compose, 'meuapp', 'db').sort(), ['data', 'wal']);
  assert.deepEqual(serviceVolumeNames(compose, 'meuapp', 'cache'), ['cache']);
  assert.deepEqual(serviceVolumeNames(compose, 'meuapp', 'nao-existe'), []);
  // serviço sem volumes
  assert.deepEqual(serviceVolumeNames('services:\n  web:\n    image: x\n    networks:\n      - velix-proxy\n', 'meuapp', 'web'), []);
}

// topLevelVolumes: nome de volume perigoso num compose adulterado LANÇA — ele
// viraria caminho em `sudo mkdir`/`sudo rsync` sem aspas. Lança em vez de
// pular: pular deixaria o volume fora do bloco reescrito e o serviço apontando
// pra um volume inexistente no compose.
{
  const hostil = 'services:\n  web: {}\n\nvolumes:\n  meuapp_$(id):\n  meuapp_ok:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  assert.throws(() => topLevelVolumes(hostil, 'meuapp'), /Nome de volume inválido/);
}

// preserveSubvolumeBinds: re-render do catálogo (porta, volume novo, serviço
// novo) não pode largar o bind de quem já mora no subvolume
{
  const prev = rewriteComposeForReplication(
    'services:\n  db:\n    image: x\n    volumes:\n      - meuapp_data:/d\n  cache:\n    image: y\n    volumes:\n      - meuapp_cache:/c\n\nvolumes:\n  meuapp_data:\n  meuapp_cache:\n\nnetworks:\n  velix-proxy:\n    external: true\n',
    ['data'],
    'meuapp',
  );
  assert.deepEqual(boundSubvolumeNames(prev, 'meuapp'), ['data']);
  // compose novo, saído do manifesto: db ganhou um volume "extra"
  const next = 'services:\n  db:\n    image: x\n    volumes:\n      - meuapp_data:/d\n      - meuapp_extra:/e\n  cache:\n    image: y\n    volumes:\n      - meuapp_cache:/c\n\nvolumes:\n  meuapp_data:\n  meuapp_extra:\n  meuapp_cache:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  const r = preserveSubvolumeBinds(prev, next, 'meuapp', ['db']);
  assert.deepEqual(r.boundVolumes.sort(), ['data', 'extra']);
  assert.ok(r.compose.includes('device: /var/lib/velix/repl/@live/meuapp/data'));
  assert.ok(r.compose.includes('device: /var/lib/velix/repl/@live/meuapp/extra'), 'volume novo do serviço replicado já nasce no subvolume');
  assert.ok(!r.compose.includes('@live/meuapp/cache'), 'cache segue volume Docker');
  // replicação desligada (lista vazia): o que JÁ estava no subvolume continua bindado
  const off = preserveSubvolumeBinds(prev, next, 'meuapp', []);
  assert.deepEqual(off.boundVolumes, ['data']);
  // nada replicado e nada bindado: compose intacto
  assert.equal(preserveSubvolumeBinds(next, next, 'meuapp', []).compose, next);
}

console.log('replication-volumes.util self-check OK');

// Compose REAL do catálogo: itens de `volumes:` no mesmo recuo da chave.
// Antes devolvia [] e a replicação de um banco não migrava os dados.
{
  const mysql = renderCompose(mysqlManifest, 'mysql', resolveVariables(mysqlManifest));
  assert.deepEqual(serviceVolumeNames(mysql, 'mysql', 'db'), ['data'], 'MySQL do catálogo tem o volume data');
  const umami = renderCompose(umamiManifest, 'umami', resolveVariables(umamiManifest));
  assert.deepEqual(serviceVolumeNames(umami, 'umami', 'db'), ['db-data']);
  assert.deepEqual(serviceVolumeNames(umami, 'umami', 'app'), [], 'serviço sem volume continua sem');
}

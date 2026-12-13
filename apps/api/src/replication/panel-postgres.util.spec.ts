/** Self-check: npx ts-node src/replication/panel-postgres.util.spec.ts */
import assert from 'node:assert';
import { buildPanelPgMigrateSteps } from './panel-postgres.util';

const cmds = buildPanelPgMigrateSteps()
  .map((s) => s.command)
  .join('\n');

assert.ok(cmds.includes('docker compose -p velix-system stop postgres'));
assert.ok(cmds.includes('btrfs subvolume create /var/lib/velix/repl/@live/velix-postgres'));
assert.ok(cmds.includes('btrfs property set /var/lib/velix/repl/@live/velix-postgres/data compression none'));
assert.ok(!cmds.includes('chattr +C'), 'com CoW: sem CoW travou o kernel no btrfs');
assert.ok(cmds.includes('rsync -aH --delete'));
assert.ok(cmds.includes('docker-compose.override.yml'));
// origem vem do Docker, não de um caminho chutado (data-root customizado)
assert.ok(cmds.includes("SRC=$(sudo docker volume inspect -f '{{.Mountpoint}}' velix_postgres_data 2>/dev/null || true)"));
assert.ok(!/\/var\/lib\/docker\/volumes/.test(cmds), 'sem caminho de volume Docker chutado');
assert.ok(cmds.includes('docker compose -p velix-system up -d postgres'));

// O override é do instalador (serviço traefik, portas 80/443, labels do
// painel, velix_letsencrypt, rede velix-proxy): MESCLA, nunca sobrescreve.
assert.ok(
  !/tee \S*docker-compose\.override\.yml >/.test(cmds),
  'não regrava o override inteiro — o painel ficaria inacessível',
);
assert.ok(cmds.includes("grep -q '^  velix_postgres_data:'"), 'idempotente: sai se o bind já está lá');
assert.ok(cmds.includes("elif sudo grep -q '^volumes:'"), 'detecta bloco volumes: existente');
assert.ok(cmds.includes('awk -v ins='), 'insere a entrada logo abaixo do volumes: existente');
assert.ok(cmds.includes("printf '%s\\n' '' 'volumes:'"), 'sem volumes: no arquivo, acrescenta o bloco');
assert.ok(cmds.includes('chmod 600') && cmds.includes('chown root:root'), 'preserva dono/permissão do override');
// `sudo wc -l "$OV"`, não `sudo wc -l < "$OV"`: o redirecionamento é do shell
// do chamador, e o override é 600 root:root
assert.ok(!/wc -l < /.test(cmds), 'não usa redirecionamento do shell do chamador pra ler o override');
assert.ok(cmds.includes(`wc -l "$OV" | awk '{print $1}'`));

// ORDEM CRÍTICA: a mescla do override vem ANTES do `docker volume rm`. Se o
// passo de mescla (que tem abort próprio) falhasse depois da remoção, o
// `up -d postgres` do finally do enableMirror subiria sem bind e sem volume
// antigo → banco VAZIO → migrate+seed → painel volta como instalação nova.
const labels = buildPanelPgMigrateSteps().map((s) => s.label);
assert.deepEqual(labels, [
  'parar o Postgres do painel',
  'remover o container do Postgres do painel',
  'criar subvolume do Postgres do painel',
  'datadir sem compressão',
  'gravar docker-compose.override.yml',
  'copiar o datadir do Postgres do painel',
  'subir o Postgres do painel no subvolume',
]);
assert.ok(
  cmds.indexOf('docker-compose.override.yml') < cmds.indexOf('docker volume rm velix_postgres_data'),
  'mescla o override antes de destruir o volume',
);

// Volume Docker antigo tem que sair depois da cópia conferida e ANTES do up -d,
// senão o compose ignora o driver_opts e o Postgres volta no volume velho.
assert.ok(cmds.includes('docker rm -f velix-postgres'), 'container parado ainda segura o volume');
assert.ok(cmds.includes('docker volume rm velix_postgres_data'));
assert.ok(cmds.indexOf('rsync -aH --delete') < cmds.indexOf('docker volume rm velix_postgres_data'));
assert.ok(cmds.indexOf('docker volume rm velix_postgres_data') < cmds.indexOf('up -d postgres'));
assert.ok(cmds.includes('datadir copiado ficou vazio, abortando antes de remover o volume'), 'não destrói a origem sem cópia boa');
// e só remove se o override REALMENTE tem o bind agora — sem isso, qualquer
// caminho que deixe o override sem a entrada vira um banco vazio no up -d
assert.ok(cmds.includes(`sudo grep -q '^  velix_postgres_data:' "\${VELIX_INSTALL_DIR:-/opt/velix}/docker-compose.override.yml" ||`));
assert.ok(cmds.includes('override sem o bind do Postgres, mantendo o volume Docker'));

// sem compressão tem que vir ANTES do rsync (os arquivos herdam do dir vazio)
assert.ok(
  cmds.indexOf('compression none') < cmds.indexOf('rsync -aH --delete'),
  'sem compressão antes de copiar os dados',
);

// installDir custom propaga
const custom = buildPanelPgMigrateSteps({ installDir: '/srv/velix' })
  .map((s) => s.command)
  .join('\n');
assert.ok(custom.includes('cd /srv/velix'));

console.log('panel-postgres.util self-check OK');

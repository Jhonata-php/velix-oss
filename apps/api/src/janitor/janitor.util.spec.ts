/**
 * Self-check das funções puras do faxineiro — sem framework:
 *   npx ts-node src/janitor/janitor.util.spec.ts
 */
import assert from 'node:assert';
import {
  systemCleanupCommand,
  ensureLogRotationCommand,
  parseDiskUsage,
  formatBytes, isSafeSlug, isSafeVolumeName, orphanDirs, reclaimedSpace, imagePruneCommand, diskOverThreshold, isProtectedVolume, parseSystemDf, buildCachePruneCommand } from './janitor.util';

assert.equal(isSafeSlug('meu-app-2'), true);
assert.equal(isSafeSlug('MeuApp'), false);
assert.equal(isSafeSlug('a; rm -rf /'), false);
assert.equal(isSafeSlug('-x'), false);
assert.equal(isSafeSlug(''), false);

assert.equal(isSafeVolumeName('meuapp_data'), true);
assert.equal(isSafeVolumeName('x`whoami`'), false);
assert.equal(isSafeVolumeName('a b'), false);
assert.equal(isSafeVolumeName('_leading'), false);

assert.deepEqual(
  orphanDirs('meu-app\nlixo-velho\nvelix-system\n  \nbad name\n', new Set(['meu-app', 'velix-system'])),
  ['lixo-velho'],
);
assert.deepEqual(orphanDirs('', new Set()), []);

assert.ok(imagePruneCommand(true).includes('image prune -a -f'), 'sem deploy rodando, leva imagem com tag sem uso');
assert.ok(!imagePruneCommand(false).includes('-a'), 'com deploy rodando, só as dangling');

assert.equal(reclaimedSpace('Total reclaimed space: 1.238GB\n'), '1.238GB');
assert.equal(reclaimedSpace('deleted: sha256:abc\nTotal reclaimed space: 0B'), '0B');
assert.equal(reclaimedSpace('nada aqui'), '');

assert.equal(diskOverThreshold('86%', 85), true);
assert.equal(diskOverThreshold('85%', 85), false);
assert.equal(diskOverThreshold('90', 85), true);
assert.equal(diskOverThreshold(null, 85), false);
assert.equal(diskOverThreshold(undefined, 85), false);
assert.equal(diskOverThreshold('lixo', 85), false);

// faxina do sistema: logs grandes, journal e cache de pacotes
const sys = systemCleanupCommand();
assert.ok(sys.includes("-name '*-json.log' -size +100M"));
assert.ok(sys.includes('truncate -s 0'), 'zera, não apaga (o Docker continua escrevendo no mesmo arquivo)');
assert.ok(sys.includes('journalctl --vacuum-size=300M'));
assert.ok(sys.includes('apt-get clean') && sys.includes('dnf clean all'));
assert.ok(!sys.includes('rm -rf'), 'nada de apagar diretório');
// rotação: só cria daemon.json se não existir
assert.ok(ensureLogRotationCommand().startsWith('if sudo test -f /etc/docker/daemon.json; then echo log-rotation=exists'));
assert.deepEqual(parseDiskUsage('  21474836480 50000000000\n'), { used: 21474836480, size: 50000000000 });
assert.equal(parseDiskUsage(''), null);
assert.equal(formatBytes(1536 * 1024 * 1024), '1.5GB');
assert.ok(buildCachePruneCommand(10).includes('--reserved-space 10GB') && buildCachePruneCommand(10).includes('--keep-storage 10GB'), 'tenta o nome novo e cai pro antigo');
assert.ok(!buildCachePruneCommand().includes('until='), 'não filtra por idade (tudo é recente)');

console.log('janitor.util self-check OK');

// volume de projeto existente nunca sai, mesmo sem container
{
  const known = new Set(['loja', 'n8n']);
  assert.equal(isProtectedVolume('loja_loja_data', known), true, 'prefixo duplo do compose');
  assert.equal(isProtectedVolume('loja_db-data', known), true);
  assert.equal(isProtectedVolume('n8n', known), true);
  assert.equal(isProtectedVolume('lojaantiga_data', known), false, 'outro projeto com nome parecido');
  assert.equal(isProtectedVolume('appapagado_data', known), false);
}

// docker system df
{
  const rows = parseSystemDf([
    '{"Active":"5","Reclaimable":"2.1GB (61%)","Size":"3.4GB","TotalCount":"12","Type":"Images"}',
    '{"Active":"4","Reclaimable":"12MB (10%)","Size":"120MB","TotalCount":"6","Type":"Containers"}',
    '{"Active":"3","Reclaimable":"800MB","Size":"1.5GB","TotalCount":"9","Type":"Local Volumes"}',
    '{"Active":"0","Reclaimable":"400MB","Size":"400MB","TotalCount":"30","Type":"Build Cache"}',
    'lixo',
  ].join('\n'));
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { type: 'images', total: 12, active: 5, size: '3.4GB', reclaimable: '2.1GB' });
  assert.equal(rows[2].type, 'volumes');
}
console.log('janitor.util extra OK');

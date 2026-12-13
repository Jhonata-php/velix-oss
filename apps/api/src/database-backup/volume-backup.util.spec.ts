/**
 * Self-check das funções puras de backup de volume — sem framework:
 *   npx ts-node src/database-backup/volume-backup.util.spec.ts
 */
import assert from 'node:assert';
import {
  parseContainerVolumeMounts,
  backupFileName,
  tarPipelineCommand,
  moveToBackupDirCommand,
  pruneBackupsCommand,
} from './volume-backup.util';

// --- parseContainerVolumeMounts -------------------------------------------------
const mounts = JSON.stringify([
  { Type: 'volume', Name: 'proj_data', Destination: '/data' },
  { Type: 'bind', Source: '/opt/velix/apps/proj/data', Destination: '/x' },
  { Type: 'volume', Name: 'proj_uploads', Destination: '/app/uploads' },
  { Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock' },
]);
assert.deepEqual(parseContainerVolumeMounts(mounts), [
  { name: 'proj_data', source: 'proj_data', destination: '/data', type: 'volume' },
  { name: 'opt-velix-apps-proj-data', source: '/opt/velix/apps/proj/data', destination: '/x', type: 'bind' },
  { name: 'proj_uploads', source: 'proj_uploads', destination: '/app/uploads', type: 'volume' },
  { name: 'var-run-docker.sock', source: '/var/run/docker.sock', destination: '/var/run/docker.sock', type: 'bind' },
]);
assert.deepEqual(parseContainerVolumeMounts('não é json'), [], 'JSON inválido não pode derrubar a chamada');
assert.deepEqual(parseContainerVolumeMounts('{}'), [], 'objeto (não array) devolve lista vazia');
assert.deepEqual(parseContainerVolumeMounts('[]'), []);

// --- backupFileName --------------------------------------------------------------
const name1 = backupFileName('proj_data');
assert.ok(name1.startsWith('proj_data-'));
assert.ok(name1.endsWith('.tar.gz'));
assert.notEqual(backupFileName('proj_data'), backupFileName('proj_data'), 'sufixo aleatório evita colisão no mesmo milissegundo');

// --- tarPipelineCommand ------------------------------------------------------------
const tarCmd = tarPipelineCommand('proj_data', 'volume', '/tmp/velix-backup-x.tar.gz');
assert.ok(tarCmd.includes('docker volume inspect'), 'checa que o volume existe antes de montar (senão cria um anônimo vazio)');
// o comando inteiro passa por `bash -c '...'`, então as aspas simples do nome
// do volume saem escapadas ('\''proj_data'\'') — não aparecem cruas no texto final.
assert.ok(tarCmd.includes("-v '\\''proj_data'\\'':/velix-backup-src:ro"), 'monta o volume certo, só leitura');
assert.ok(tarCmd.includes('alpine:3.20'));
assert.ok(tarCmd.includes('/tmp/velix-backup-x.tar.gz'));

const bindCmd = tarPipelineCommand('/opt/velix/apps/proj/data', 'bind', '/tmp/velix-backup-y.tar.gz');
assert.ok(!bindCmd.includes('docker volume inspect'), 'bind mount não checa volume — checa diretório existir');
assert.ok(bindCmd.includes('test -d'), 'checa que o caminho existe antes de montar');
assert.ok(bindCmd.includes("-v '\\''/opt/velix/apps/proj/data'\\'':/velix-backup-src:ro"));

// nome de volume malicioso não pode escapar da aspa simples
const injected = tarPipelineCommand("x'; rm -rf / #", 'volume', '/tmp/out.tar.gz');
assert.ok(!injected.includes("rm -rf /'"), 'aspa simples do nome do volume não escapa pro shell externo');

// --- moveToBackupDirCommand / pruneBackupsCommand -------------------------------
const moveCmd = moveToBackupDirCommand('/opt/velix/apps/proj/backups', '/tmp/x.tar.gz', 'proj_data-2026-01-01T00-00-00-000Z-abcdef.tar.gz');
assert.ok(moveCmd.includes('mkdir -p'));
assert.ok(moveCmd.includes('proj_data-2026-01-01T00-00-00-000Z-abcdef.tar.gz'));

const pruneCmd = pruneBackupsCommand('/opt/velix/apps/proj/backups', 'proj_data', 14);
assert.ok(pruneCmd.includes("-name 'proj_data-????-??-??T*.tar.gz'"));
assert.ok(pruneCmd.includes('-mtime +14'));
// glob ancorado no formato do timestamp — "proj_data" não pode confundir com "proj_data-2" (mesmo raciocínio do backup de banco)
assert.ok(!pruneCmd.includes("-name 'proj_data-*.tar.gz'"), 'glob não pode ser um prefixo solto');

console.log('volume-backup.util self-check OK');

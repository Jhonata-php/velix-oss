/** Self-check: npx ts-node src/replication/peer-host-key.util.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHostKeys, pinHostKeysCommand } from './peer-host-key.util';

const NEW = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINovaNovaNovaNovaNovaNovaNovaNovaNovaNova';
const NEW_RSA = 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQNova+/=';
const OLD = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIVelhaVelhaVelhaVelhaVelhaVelhaVelhaVelha';

assert.deepEqual(parseHostKeys(`${NEW} root@wc01\n${NEW_RSA} root@wc01\nlixo\n\n${NEW}\n`), [NEW_RSA, NEW].sort(), 'tira comentário, ignora lixo e repetida');
assert.deepEqual(parseHostKeys(''), []);
assert.equal(pinHostKeysCommand('1.2.3.4', 22, []), null, 'sem chave lida não mexe');
assert.equal(pinHostKeysCommand('', 22, [NEW]), null);

// roda de verdade: sudo falso, known_hosts com a chave velha do par e a de outro host
{
  const t = mkdtempSync(join(tmpdir(), 'hostkey-'));
  mkdirSync(join(t, 'bin'));
  writeFileSync(join(t, 'bin', 'sudo'), '#!/bin/bash\nexec "$@"\n');
  chmodSync(join(t, 'bin', 'sudo'), 0o755);
  const file = join(t, 'ssh', 'known_hosts');
  const run = (cmd: string) => execFileSync('bash', ['-c', cmd], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } });

  run(pinHostKeysCommand('179.125.62.21', 22, [OLD], file)!);
  run(`printf '%s\\n' '9.9.9.9 ${OLD}' >> '${file}'`);
  run(pinHostKeysCommand('179.125.62.21', 22, [NEW], file)!);
  let kh = readFileSync(file, 'utf8');
  assert.ok(kh.includes(`179.125.62.21 ${NEW}`), kh);
  assert.ok(!kh.includes(`179.125.62.21 ${OLD}`), 'chave velha do par sai');
  assert.ok(kh.includes(`9.9.9.9 ${OLD}`), 'outro host fica');

  run(pinHostKeysCommand('179.125.62.21', 2222, [NEW], file)!);
  run(pinHostKeysCommand('179.125.62.21', 2222, [NEW], file)!);
  kh = readFileSync(file, 'utf8');
  assert.equal(kh.split('\n').filter((l) => l.startsWith('[179.125.62.21]:2222 ')).length, 1, 'porta fora da 22 e idempotente');
}

console.log('peer-host-key ok');

/** Self-check: npx ts-node src/replication/nocow.util.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NOCOW_SCRIPT, nocowStatusCommand, slowDirs } from './nocow.util';

const dirs = ['/r/@live/mysql/data', '/r/@live/pg/data', '/r/@live/sumiu/data'];
const out = ['OK /r/@live/mysql/data', '- /r/@live/pg/data'].join('\n');
assert.deepEqual(slowDirs(out, dirs), ['/r/@live/pg/data'], 'só o marcado com "-" precisa de ajuste; pasta que não existe fica de fora');
assert.deepEqual(slowDirs('', dirs), [], 'sem resposta do servidor: não acusa nada');
assert.equal(nocowStatusCommand([]), 'true');
assert.ok(nocowStatusCommand(dirs).includes("D='/r/@live/pg/data'"));

// status de verdade em bash, com lsattr falso: só "CoW e sem compressão" é OK
{
  const t = mkdtempSync(join(tmpdir(), 'nocow-'));
  mkdirSync(join(t, 'bin'));
  const flags: Record<string, string> = { cowm: '---------------------m', nocow: '---------------C------', nocowm: '---------------C-----m', comp: '----------------------' };
  for (const k of Object.keys(flags)) mkdirSync(join(t, k));
  writeFileSync(
    join(t, 'bin', 'lsattr'),
    `#!/bin/bash\ncase "$2" in\n${Object.entries(flags).map(([k, f]) => `  */${k}) echo "${f} $2";;`).join('\n')}\nesac\n`,
  );
  chmodSync(join(t, 'bin', 'lsattr'), 0o755);
  const all = Object.keys(flags).map((k) => join(t, k));
  const res = execFileSync('bash', ['-c', nocowStatusCommand(all)], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } }).toString();
  assert.deepEqual(slowDirs(res, all).map((d) => d.slice(t.length + 1)).sort(), ['comp', 'nocow', 'nocowm'], res);
}

// sintaxe do script que roda no servidor; pasta nova sem compressão e sem chattr +C
const f = join(tmpdir(), `nocow-${process.pid}.sh`);
writeFileSync(f, NOCOW_SCRIPT);
execFileSync('bash', ['-n', f]);
assert.ok(NOCOW_SCRIPT.includes('btrfs property set "$D.nocow" compression none'));
assert.ok(!NOCOW_SCRIPT.includes('chattr +C'), 'sem CoW travou o kernel no btrfs');
console.log('nocow.util self-check OK');

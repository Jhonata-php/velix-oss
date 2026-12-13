/** Self-check: npx ts-node src/replication/stale-standby-volume.spec.ts */
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staleStandbyVolumeCommand } from './replication.service';

// docker/sudo de mentira: o estado do volume vem de variáveis de ambiente
function run(env: Record<string, string>, root: string) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'sudo'), '#!/bin/bash\nif [ "$1" = test ]; then shift; [ "$1" = -e ] && [ -n "$OWN" ] && exit 0; exit 1; fi\nif [ "$1" = mkdir ] || [ "$1" = mv ]; then C="$1"; shift; exec "$C" $(echo "$@" | sed "s#/var/lib/velix#$ROOT/v#g"); fi\nexec "$@"\n');
  writeFileSync(join(bin, 'docker'), `#!/bin/bash
echo "docker $*" >> "$ROOT/log"
case "$1 $2" in
  "volume ls") [ -n "$VOL" ] && echo mysql_mysql_data; echo outro_volume;;
  "volume inspect") if [ -z "$VOL" ]; then echo "[]"; echo "Error: no such volume" >&2; exit 1; fi; if [[ "$*" == *Mountpoint* ]]; then echo "$ROOT/vol/_data"; else echo "$VOL"; fi;;
  "ps -q") echo "$RUNNING";;
  "volume rm") exit 0;;
esac
exit 0
`);
  for (const f of ['sudo', 'docker']) chmodSync(join(bin, f), 0o755);
  mkdirSync(join(root, 'vol', '_data'), { recursive: true });
  writeFileSync(join(root, 'vol', '_data', 'ibdata1'), 'dados');
  const cmd = staleStandbyVolumeCommand('mysql_mysql_data', '/var/lib/velix/repl/@live/mysql/data', 'mysql', '/opt/velix/apps/mysql', 'db');
  const r = spawnSync('bash', ['-c', cmd], { env: { ...process.env, ...env, ROOT: root, PATH: `${bin}:${process.env.PATH}` } });
  return { code: r.status, out: r.stdout.toString() + r.stderr.toString(), log: existsSync(join(root, 'log')) ? readFileSync(join(root, 'log'), 'utf8') : '' };
}
const t = () => mkdtempSync(join(tmpdir(), 'velix-stale-'));

let r = run({ VOL: '' }, t());
assert.equal(r.code, 0, 'sem volume: nada a fazer');
assert.ok(!r.log.includes('volume rm'));
r = run({ VOL: '/var/lib/velix/repl/@live/mysql/data' }, t());
assert.equal(r.code, 0, 'volume já é o bind certo');
assert.ok(!r.log.includes('volume rm'));
r = run({ VOL: '<no value>', OWN: '1' }, t());
assert.equal(r.code, 1, 'dono do projeto: recusa');
assert.ok(!r.log.includes('volume rm'));
r = run({ VOL: '<no value>', RUNNING: 'abc' }, t());
assert.equal(r.code, 1, 'container rodando: recusa');
assert.ok(!r.log.includes('volume rm'));
const root = t();
r = run({ VOL: '<no value>' }, root);
assert.equal(r.code, 0, r.out);
assert.ok(r.log.includes('volume rm mysql_mysql_data'), 'troca o volume antigo');
assert.ok(/guardado em .*standby-old\/mysql_mysql_data-/.test(r.out), 'diz onde guardou');
assert.ok(r.log.indexOf('ps -aq') < r.log.indexOf('volume rm'), 'remove os containers antes');
const kept = spawnSync('bash', ['-c', `ls ${root}/v/standby-old/*/ibdata1`]).stdout.toString().trim();
assert.ok(kept.endsWith('ibdata1'), 'os dados antigos foram guardados, não apagados');
console.log('stale-standby-volume self-check OK');

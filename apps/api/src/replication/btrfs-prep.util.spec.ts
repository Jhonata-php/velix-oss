/** Self-check: npx ts-node src/replication/btrfs-prep.util.spec.ts */
import assert from 'node:assert';
import { buildPrepSteps, restrictedAuthorizedKeysLine, buildGrowImageCommand, planAutoGrow } from './btrfs-prep.util';

const steps = buildPrepSteps({ imageSizeGb: 20 });
assert.deepEqual(
  steps.map((s) => s.label),
  ['instalar btrfs-progs e rsync', 'verificar espaço em disco', 'criar diretório base', 'criar imagem loopback', 'formatar btrfs', 'montar', 'registrar no fstab', 'criar subvolumes de trabalho'],
);
assert.ok(steps[3].command.includes('[ -f /var/lib/velix/repl.img ] ||'));
assert.ok(steps[3].command.includes('truncate -s 20G /var/lib/velix/repl.img'));
assert.ok(steps[4].command.includes('blkid') && steps[4].command.includes('mkfs.btrfs'));
assert.ok(steps[5].command.includes('mountpoint -q /var/lib/velix/repl ||'));
assert.ok(steps[6].command.includes('grep -qF /var/lib/velix/repl.img /etc/fstab ||'));
assert.ok(steps[6].command.includes('nofail'));
assert.ok(steps[7].command.includes('btrfs subvolume show /var/lib/velix/repl/@live'));

// `command=` é um caminho FIXO: o que o primário manda nunca vira comando, só
// chega em $SSH_ORIGINAL_COMMAND pro wrapper validar. A versão anterior casava
// prefixo e dava `eval` — `sudo btrfs receive /var/lib/velix/repl/; rm -rf /`
// passava e rodava como root no standby.
const line = restrictedAuthorizedKeysLine('ssh-ed25519 AAAA... velix-repl');
assert.equal(
  line,
  'command="/usr/local/bin/velix-repl-receive",no-port-forwarding,no-agent-forwarding,no-pty,no-X11-forwarding ssh-ed25519 AAAA... velix-repl',
);
assert.ok(!line.includes('eval'), 'nada de eval do comando original');
assert.ok(!line.includes('SSH_ORIGINAL_COMMAND'), 'o comando do cliente não é interpolado na linha');

const grow = buildGrowImageCommand(40);
assert.ok(grow.includes('truncate -s 40G /var/lib/velix/repl.img'));
assert.ok(grow.includes('losetup -c'));
assert.ok(grow.includes('btrfs filesystem resize max /var/lib/velix/repl'));

// espaço: 20 GB de cópia + 5 de folga, e não bloqueia quem já tem a imagem
assert.ok(steps[1].command.includes('NEED=25'));
assert.ok(steps[1].command.startsWith('if [ -f /var/lib/velix/repl.img ]'));
// crescimento automático: só cresce quando falta espaço dentro da imagem E o disco aguenta
{
  const G = 1024 ** 3;
  const base = { fsUsed: 0, imageSize: 20 * G };
  assert.equal(planAutoGrow({ ...base, fsFree: 10 * G, hostAvail: 100 * G }), null, 'sobra espaço: não cresce');
  assert.equal(planAutoGrow({ ...base, fsFree: 2 * G, hostAvail: 100 * G }), 30, 'acabando: +50% (20 → 30 GB)');
  assert.equal(planAutoGrow({ ...base, fsFree: 2 * G, hostAvail: 8 * G }), 23, 'disco curto: cresce só o que cabe além da folga de 5 GB');
  assert.equal(planAutoGrow({ ...base, fsFree: 2 * G, hostAvail: 5.5 * G }), null, 'sem folga no disco: não cresce');
}

console.log('btrfs-prep.util self-check OK');

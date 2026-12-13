/** Self-check: npx ts-node src/replication/replication-daemon.template.spec.ts */
import assert from 'node:assert';
import { renderCycleScript, renderReceiveWrapper, renderSystemdUnits, IMAGE_LOAD_COMMAND } from './replication-daemon.template';

const s = renderCycleScript({
  standbyHost: 'root@10.0.0.2',
  sshKeyPath: '/var/lib/velix/repl/.ssh/id_ed25519',
  subvolumes: ['meuapp', 'velix-postgres'],
});
assert.ok(s.startsWith('#!/usr/bin/env bash'));
assert.ok(s.includes('set -euo pipefail'));
assert.ok(s.includes('ALL="meuapp velix-postgres"'));
assert.ok(s.includes('for SUB in $SUBS'));
// um ciclo por vez; incremental sem pai cai pra completo na hora; volta incremental depois de mudar de servidor
assert.ok(s.includes('flock -w 3600 9'));
assert.ok(s.includes('incremental falhou, mandando completo'));
assert.ok(s.includes('incremental-retorno'));
// só manda o que este servidor serve
assert.ok(s.includes('outro-servidor'));
assert.ok(s.includes('if [ ! -e "$MOUNT/.own-$SUB" ]; then') && !s.includes('!= "velix-postgres"'), 'banco do painel só sai de quem é dono (sem exceção)');
assert.ok(s.includes('btrfs subvolume snapshot -r'));
// projeto sem volume de dados é pulado sem erro (antes: "Could not statfs" a cada ciclo)
assert.ok(s.includes('if [ ! -d "$MOUNT/@live/$SUB" ]; then'));
assert.ok(s.includes('sem-dados'));
// porta do standby: antes era sempre 22 e standby com SSH em outra porta nunca recebia nada
assert.ok(s.includes('-p 22 '), 'porta padrão explícita');
assert.ok(renderCycleScript({ standbyHost: 'root@h', standbyPort: 2222, sshKeyPath: '/k', subvolumes: ['a'] }).includes('-p 2222 '));
assert.ok(s.includes('btrfs send -q -p'));
assert.ok(s.includes('ssh -i /var/lib/velix/repl/.ssh/id_ed25519'));
assert.ok(s.includes('root@10.0.0.2'));
// o comando remoto é SÓ o nome do sub — quem recebe é o wrapper do standby
assert.ok(s.includes('| $SSH -- "$SUB"'));
// erro com detalhe (stderr) em vez de só "falhou"
assert.ok(s.includes('envio completo falhou: $(clean)'));
assert.ok(!s.includes('btrfs receive'), 'o primário não dita o comando de receive');
assert.ok(s.includes('MOUNT="/var/lib/velix/repl"'), 'MOUNT entre aspas');
// snapshot guardado: set -e não pode abortar antes de escrever o status.json
assert.ok(s.includes('ERR="snapshot falhou: $(clean)"'));
// a poda nunca apaga o último snapshot enviado (base do próximo incremental)
assert.ok(s.includes('prune_snaps "$SNAPDIR" "$KEEP"') && s.includes('[ "$OLD" = "$2" ]'));
assert.ok(s.includes('.last-sent'));
assert.ok(s.includes('status.json'));
// poda escalonada da máquina do tempo (testada rodando de verdade em time-machine.spec.ts)
assert.ok(s.includes('KEEP_MIN=60') && s.includes('KEEP_H=24') && s.includes('KEEP_D=7'));
assert.ok(renderCycleScript({ standbyHost: 'h', sshKeyPath: '/k', subvolumes: ['a'], keep: { minutes: 30, hours: 0, days: 14 } }).includes('KEEP_MIN=30\nKEEP_H=0\nKEEP_D=14'));
assert.ok(s.includes('gc_sandboxes') && s.includes('prune_undo') && s.includes('\\"pressure\\"'));

// --- wrapper de recebimento do standby --------------------------------------
const w = renderReceiveWrapper();
assert.ok(w.startsWith('#!/usr/bin/env bash'));
assert.ok(w.includes('SUB="${SSH_ORIGINAL_COMMAND:-}"'), 'lê o sub do ambiente, não de argv');
// validação: só [A-Za-z0-9_-], nada de barra/ponto/metacaractere
assert.ok(w.includes("case \"$SUB\" in ''|*[!A-Za-z0-9_-]*)"));
assert.ok(w.includes('RECV="$MOUNT/@recv/$SUB"'), 'recebe em staging por sub');
assert.ok(w.includes('sudo btrfs receive -q "$RECV"'));
// promove o mais novo pro caminho que o compose do standby binda
assert.ok(w.includes('sudo btrfs subvolume delete "$LIVE"'));
assert.ok(w.includes('sudo btrfs subvolume snapshot "$RECV/$LATEST" "$LIVE"'));
// diretório comum no lugar do subvolume sai do caminho (senão o snapshot cai dentro dele)
assert.ok(w.includes('sudo mv "$LIVE" "$LIVE.old-'));
// standby promovido recusa envio: primário que volte sozinho não apaga dados em uso
assert.ok(w.includes('if [ -e "$MOUNT/.promoted-$SUB" ]'));
assert.ok(w.indexOf('.promoted-$SUB') < w.indexOf('btrfs receive'), 'recusa ANTES de receber');
// envio de imagem Docker construída no primário
assert.ok(w.includes(`if [ "$SUB" = "${IMAGE_LOAD_COMMAND}" ]`) && w.includes('sudo docker load'));
assert.ok(w.includes('nada recebido em $RECV'), 'não promove sem ter recebido nada');
// com pipefail, um grep sem casar mataria o script antes dessa mensagem
assert.ok(w.includes('| sort -r | head -n1 || true)'), 'LATEST tolera pipeline vazio');
assert.ok(w.includes('tail -n +4'), 'poda também do lado do standby');
assert.ok(renderReceiveWrapper({ retain: 5 }).includes('tail -n +6'));

const u = renderSystemdUnits(60);
assert.ok(u.service.includes('Type=oneshot'));
assert.ok(u.service.includes('ExecStart=/usr/local/bin/velix-repl-cycle.sh'));
assert.ok(u.timer.includes('OnUnitInactiveSec=60s'));
assert.ok(u.timer.includes('AccuracySec=5s'));
assert.ok(u.timer.includes('[Install]'));

// cluster (replicação nos dois sentidos): subvolume do próprio nó nunca é sobrescrito
{
  const w2 = renderReceiveWrapper();
  assert.ok(w2.includes('if [ -e "$MOUNT/.own-$SUB" ]; then'), 'recusa sobrescrever subvolume marcado como deste servidor');
  assert.ok(w2.indexOf('.own-$SUB') < w2.indexOf('btrfs receive'), 'a checagem vem antes de receber qualquer coisa');
}
console.log('replication-daemon.template self-check OK');

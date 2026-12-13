/**
 * Comando que fica aberto (logs ao vivo, vigias) sem `pty`: quando a conexão do
 * painel fecha, o sshd fecha a entrada padrão do processo, mas NÃO manda sinal
 * nenhum — o `docker logs -f` continuava rodando no servidor pra sempre, órfão,
 * e o dockerd ficava servindo o stream (no NS1 foram 3 deles, há até 10 h,
 * segurando o dockerd em ~78% de um núcleo).
 *
 * O embrulho roda o comando em segundo plano e um vigia que lê a entrada padrão:
 *  - a conexão fechou → `cat` recebe fim de arquivo → mata o comando;
 *  - o comando terminou sozinho → mata o vigia e sai (o stream fecha normal).
 * `maxSeconds` é um teto extra: nada fica aberto além disso, aconteça o que for.
 */
export function killOnDisconnect(command: string, maxSeconds?: number): string {
  const inner = maxSeconds ? `timeout ${Math.floor(maxSeconds)} bash -c ${shQuote(command)}` : `bash -c ${shQuote(command)}`;
  // `exec 3<&0`: processo em segundo plano no bash ganha /dev/null como entrada
  // padrão — sem guardar a entrada real no descritor 3, o `cat` via fim de
  // arquivo na hora. `set -m`: o comando ganha um GRUPO de processos próprio
  // (pgid = $!), e o `kill -- -$PID` derruba o grupo inteiro — matar só o
  // `bash -c` deixava o filho (`sudo docker logs`, `sleep`) vivo e órfão.
  // O vigia também num grupo próprio e sem herdar a saída da sessão — senão o
  // `cat` dele, vivo, segurava a saída e a conexão não fechava quando o
  // comando terminava sozinho.
  return `exec 3<&0; set -m; ${inner} </dev/null & VELIX_CMD=$!; (cat <&3; kill -TERM -- -$VELIX_CMD) >/dev/null 2>&1 & VELIX_WATCH=$!; set +m; wait $VELIX_CMD; VELIX_RC=$?; kill -TERM -- -$VELIX_WATCH 2>/dev/null; exit $VELIX_RC`;
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Faxina de streams órfãos deixados por versões anteriores (pai = PID 1):
 * só os `docker logs --tail 200 -f` e `docker events` que o próprio Velix abre. */
export const ORPHAN_STREAMS_CLEANUP_COMMAND = [
  'n=0',
  `for p in $(pgrep -f "^bash -c (sudo docker logs --tail 200 -f |sudo docker events --format)" 2>/dev/null); do`,
  '  if [ "$(ps -o ppid= -p $p 2>/dev/null | tr -d " ")" = "1" ]; then',
  '    sudo pkill -TERM -P $p 2>/dev/null; sudo kill -TERM $p 2>/dev/null; n=$((n+1));',
  '  fi',
  'done',
  'echo "orphans-killed=$n"',
].join('\n');

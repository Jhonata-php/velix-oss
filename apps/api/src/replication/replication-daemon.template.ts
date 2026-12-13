import { REPL_MOUNT, CYCLE_SCRIPT_PATH } from './repl-paths';

/** Comando especial (no lugar do nome do subvolume) que o wrapper do standby
 * entende como "carregar uma imagem Docker vinda do stdin" — usado pra levar
 * as imagens construídas no primário (build Git/Nixpacks), que não existem em
 * registry nenhum, pro standby antes do failover. */
export const IMAGE_LOAD_COMMAND = '__velix_image_load__';

/** Opções do `ssh` do primário pro standby — compartilhadas entre o script de
 * ciclo e o envio de imagens, pra os dois baterem na mesma porta/chave. */
export function standbySshCommand(opts: { sshKeyPath: string; standbyHost: string; standbyPort?: number }): string {
  const port = opts.standbyPort ?? 22;
  return (
    `ssh -i ${opts.sshKeyPath} -p ${port} -o BatchMode=yes -o StrictHostKeyChecking=accept-new ` +
    `-o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 ${opts.standbyHost}`
  );
}

/**
 * Máquina do tempo: quanto histórico de snapshots o servidor dono guarda.
 * Escalonado — um por minuto na última `minutes`, um por hora nas últimas
 * `hours`, um por dia nos últimos `days`. Os snapshots são CoW: cada um só
 * ocupa o que mudou depois dele.
 */
export interface RetentionPolicy {
  minutes: number;
  hours: number;
  days: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = { minutes: 60, hours: 24, days: 7 };
export const RETENTION_LIMITS = { minutes: [5, 1440], hours: [0, 168], days: [0, 90] } as const;
/** Uso do armazenamento replicado a partir do qual a poda guarda só os últimos minutos. */
export const PRESSURE_PERCENT = 90;
/** Pontos de "desfazer" de uma restauração ficam este tempo. */
export const UNDO_KEEP_DAYS = 7;

export function normalizeRetention(p?: Partial<RetentionPolicy> | null): RetentionPolicy {
  const clamp = (v: unknown, [lo, hi]: readonly [number, number], d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    minutes: clamp(p?.minutes, RETENTION_LIMITS.minutes, DEFAULT_RETENTION.minutes),
    hours: clamp(p?.hours, RETENTION_LIMITS.hours, DEFAULT_RETENTION.hours),
    days: clamp(p?.days, RETENTION_LIMITS.days, DEFAULT_RETENTION.days),
  };
}

/**
 * Funções bash da poda escalonada (usadas pelo script de ciclo). Sem `date -d`
 * (o epoch sai do próprio nome AAAAMMDDTHHMMSSZ, em aritmética do bash) pra
 * dar pra testar rodando de verdade em qualquer máquina.
 *
 * - `prune_snaps <pasta> <protegido>`: guarda o mais novo de cada minuto /
 *   hora / dia dentro das janelas, sempre os 3 mais novos e o protegido
 *   (`.last-sent`, base do próximo incremental); apaga o resto.
 * - Armazenamento com ${PRESSURE_PERCENT}% ou mais: só os últimos 15 minutos até o
 *   crescimento automático da imagem dar folga (`"pressure":"1"` no status).
 * - `prune_undo`: pontos de desfazer de restauração com mais de ${UNDO_KEEP_DAYS} dias.
 * - `gc_sandboxes`: cópias isoladas (máquina do tempo) vencidas — vale mesmo
 *   com o painel fora do ar.
 */
export function pruneFunctions(keep: RetentionPolicy): string {
  return `KEEP_MIN=${keep.minutes}
KEEP_H=${keep.hours}
KEEP_D=${keep.days}
PRESSURE=0
PCT=$(df --output=pcent "$MOUNT" 2>/dev/null | tail -n 1 | tr -dc '0-9' || true)
if [ "\${PCT:-0}" -ge ${PRESSURE_PERCENT} ]; then
  PRESSURE=1; KEEP_H=0; KEEP_D=0; [ "$KEEP_MIN" -gt 15 ] && KEEP_MIN=15
fi
ep() {
  local y=$((10#\${1:0:4})) m=$((10#\${1:4:2})) d=$((10#\${1:6:2}))
  if [ "$m" -le 2 ]; then y=$((y - 1)); m=$((m + 12)); fi
  echo $(( (365*y + y/4 - y/100 + y/400 + (153*(m-3)+2)/5 + d - 719469) * 86400 + 10#\${1:9:2}*3600 + 10#\${1:11:2}*60 + 10#\${1:13:2} ))
}
prune_snaps() {
  local NOW N=0 SEEN=" " OLD AGE K
  NOW=$(date -u +%s)
  ls -1 "$1" 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r | while read -r OLD; do
    N=$((N + 1))
    AGE=$(( NOW - $(ep "$OLD") ))
    if [ "$AGE" -lt $((KEEP_MIN * 60)) ]; then K="m\${OLD:0:13}"
    elif [ "$AGE" -lt $((KEEP_H * 3600)) ]; then K="h\${OLD:0:11}"
    elif [ "$AGE" -lt $((KEEP_D * 86400)) ]; then K="d\${OLD:0:8}"
    else K=""; fi
    if [ "$N" -le 3 ] || [ "$OLD" = "$2" ]; then SEEN="$SEEN$K "; continue; fi
    if [ -n "$K" ] && [[ "$SEEN" != *" $K "* ]]; then SEEN="$SEEN$K "; continue; fi
    btrfs subvolume delete "$1/$OLD" >/dev/null 2>&1 || true
  done || true
}
prune_undo() {
  local NOW D OLD
  NOW=$(date -u +%s)
  for D in "$MOUNT"/@undo/*/; do
    [ -d "$D" ] || continue
    ls -1 "$D" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | while read -r OLD; do
      [ $(( NOW - $(ep "$OLD") )) -gt ${UNDO_KEEP_DAYS * 86400} ] && btrfs subvolume delete "$D$OLD" >/dev/null 2>&1
    done || true
  done
}
gc_sandboxes() {
  local NOW NAME EXP
  NOW=$(date -u +%s)
  docker ps -a --filter label=velix.tm --format '{{.Names}} {{.Label "velix.tm.expires"}}' 2>/dev/null | while read -r NAME EXP; do
    case "$NAME" in velix-tm-*) ;; *) continue;; esac
    [ "\${EXP:-0}" -gt "$NOW" ] 2>/dev/null && continue
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    btrfs subvolume delete "$MOUNT/@sandbox/\${NAME#velix-tm-}" >/dev/null 2>&1 || true
  done || true
}`;
}

export function renderCycleScript(opts: {
  standbyHost: string;
  /** Porta SSH do standby — sem isto o ciclo sempre batia na 22 e qualquer
   * standby com SSH em outra porta nunca recebia nada. */
  standbyPort?: number;
  sshKeyPath: string;
  mountPath?: string;
  /** Máquina do tempo: quanto histórico de snapshots fica no servidor dono
   * (ver `pruneFunctions`). */
  keep?: RetentionPolicy;
  subvolumes: string[];
  statusFile?: string;
}): string {
  const mount = opts.mountPath ?? REPL_MOUNT;
  const keep = normalizeRetention(opts.keep);
  const status = opts.statusFile ?? `${mount}/status.json`;
  const subs = opts.subvolumes.join(' ');
  // O comando remoto é SÓ o nome do subvolume: a chave restrita no standby tem
  // `command="/usr/local/bin/velix-repl-receive"` fixo, e o wrapper lê o nome
  // em $SSH_ORIGINAL_COMMAND, valida e recebe num diretório de staging próprio.
  // (`btrfs receive <dir>` batiza o subvolume recebido com o basename do
  // snapshot enviado, então receber direto em @live/ criava @live/<timestamp>
  // em vez de @live/<sub> — o standby nunca tinha os dados no caminho que o
  // compose binda.)
  //
  // Com argumentos (`velix-repl-cycle.sh <sub>...`) roda só esses — usado na
  // mudança de servidor, pra levar as escritas finais de UM projeto — e
  // imprime o resultado em vez de reescrever o status.json.
  return `#!/usr/bin/env bash
set -euo pipefail
MOUNT="${mount}"
SSH="${standbySshCommand(opts)}"
RESULTS=""
LOG="$MOUNT/.cycle-last.log"
ALL="${subs}"
SUBS="\${*:-$ALL}"
${pruneFunctions(keep)}
# Um ciclo por vez: o timer e um "sincronizar agora"/mudança de servidor não
# podem mandar o mesmo subvolume ao mesmo tempo (o segundo envio incremental
# chegaria sem o pai e falharia).
exec 9>"$MOUNT/.cycle.lock"
flock -w 3600 9 || { echo "outro ciclo de replicação não terminou em 1 h" >&2; exit 1; }
# Erro legível no status.json: última linha do stderr, sem aspas/barras/controle
# (o JSON é montado na mão). Antes só aparecia "send full falhou" e ninguém
# sabia se era chave, porta, disco cheio ou host key trocada.
clean() { tail -n 3 "$LOG" 2>/dev/null | tr -d '"\\\\' | tr '\\n\\r\\t' '   ' | cut -c1-300; }
# Envia $1 (com pai $2, ou completo se vazio) e conta os bytes que saíram.
send() {
  # o dd no meio só conta: ao terminar, escreve "N bytes copied" no stderr
  local DD="$MOUNT/.cycle-dd"
  : > "$DD"
  local RC=0
  if [ -n "$2" ]; then
    btrfs send -q -p "$2" "$1" 2>>"$LOG" | dd bs=4M 2>"$DD" | $SSH -- "$SUB" 2>>"$LOG" || RC=$?
  else
    btrfs send -q "$1" 2>>"$LOG" | dd bs=4M 2>"$DD" | $SSH -- "$SUB" 2>>"$LOG" || RC=$?
  fi
  return $RC
}
for SUB in $SUBS; do
  # Projeto replicado sem volume de dados (ex.: app sem armazenamento): não
  # existe @live/<sub> pra copiar — o container dele já fica preparado no
  # standby. Antes o snapshot falhava com "Could not statfs" a cada ciclo e
  # a replicação inteira aparecia "Com falhas".
  if [ ! -d "$MOUNT/@live/$SUB" ]; then
    RESULTS="$RESULTS{\\"sub\\":\\"$SUB\\",\\"ts\\":\\"\\",\\"lastOk\\":\\"\\",\\"error\\":\\"\\",\\"note\\":\\"sem-dados\\"},"
    continue
  fi
  # Só manda o que ESTE servidor serve (marca .own-). Projeto que mudou de
  # servidor deixa de sair daqui na hora, mesmo antes deste script ser
  # regravado — senão o envio batia na trava do outro lado e virava erro.
  # Vale pro banco do painel também (a marca dele é mantida pela instalação, pela
  # queda e pela devolução): sem isso o nó reserva continuava mandando o banco
  # do painel de volta depois da devolução, e a origem recusava a cada ciclo.
  if [ ! -e "$MOUNT/.own-$SUB" ]; then
    RESULTS="$RESULTS{\\"sub\\":\\"$SUB\\",\\"ts\\":\\"\\",\\"lastOk\\":\\"\\",\\"error\\":\\"\\",\\"note\\":\\"outro-servidor\\"},"
    continue
  fi
  SNAPDIR="$MOUNT/@snapshots/$SUB"
  mkdir -p "$SNAPDIR"
  TS=$(date -u +%Y%m%dT%H%M%SZ)
  NEW="$SNAPDIR/$TS"
  ERR=""
  KIND=""
  T0=$(date +%s)
  : > "$LOG"
  # sem o "|| ERR=", o set -e derrubaria o ciclo inteiro aqui e o status.json
  # nunca seria escrito — o painel ficaria sem sinal nenhum do que houve.
  btrfs subvolume snapshot -r "$MOUNT/@live/$SUB" "$NEW" >/dev/null 2>>"$LOG" || ERR="snapshot falhou: $(clean)"
  LAST=""
  [ -f "$SNAPDIR/.last-sent" ] && LAST=$(cat "$SNAPDIR/.last-sent")
  if [ -z "$ERR" ]; then
    PARENT=""
    if [ -n "$LAST" ] && [ -d "$SNAPDIR/$LAST" ]; then
      PARENT="$SNAPDIR/$LAST"; KIND="incremental"
    else
      # Primeiro envio daqui, mas os dados vieram do outro servidor (o projeto
      # acabou de mudar pra cá): o último recebido existe dos dois lados e
      # serve de pai — só a diferença volta, não a cópia inteira.
      BASE=$(ls -1 "$MOUNT/@recv/$SUB" 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r | head -n1 || true)
      if [ -n "$BASE" ]; then PARENT="$MOUNT/@recv/$SUB/$BASE"; KIND="incremental-retorno"; fi
    fi
    if [ -n "$PARENT" ] && send "$NEW" "$PARENT"; then
      echo "$TS" > "$SNAPDIR/.last-sent"
    else
      # Sem pai, ou o outro lado não tem mais o pai (apagado, standby
      # refeito): cai pra cópia completa NA HORA. Antes o incremental falhava
      # pra sempre, um ciclo após o outro.
      if [ -n "$PARENT" ]; then
        echo "--- incremental falhou, mandando completo ---" >>"$LOG"
        # snapshot novo com outro nome: o do envio que falhou pode ter chegado
        # (inteiro ou pela metade) do outro lado
        btrfs subvolume delete "$NEW" >/dev/null 2>&1 || true
        sleep 1
        TS=$(date -u +%Y%m%dT%H%M%SZ)
        NEW="$SNAPDIR/$TS"
        btrfs subvolume snapshot -r "$MOUNT/@live/$SUB" "$NEW" >/dev/null 2>>"$LOG" || ERR="snapshot falhou: $(clean)"
      fi
      KIND="completo"
      if [ -z "$ERR" ]; then
        send "$NEW" "" && echo "$TS" > "$SNAPDIR/.last-sent" || ERR="envio completo falhou: $(clean)"
      fi
    fi
  fi
  BYTES=$(grep -oE '^[0-9]+ bytes' "$MOUNT/.cycle-dd" 2>/dev/null | tail -n 1 | tr -dc '0-9' || true)
  SECS=$(( $(date +%s) - T0 ))
  # poda do histórico DO PRIMÁRIO, escalonada (máquina do tempo); a do
  # standby está no wrapper de recebimento. Nunca apaga o .last-sent: sem ele
  # o próximo ciclo cai pra envio completo.
  KEEP=$(cat "$SNAPDIR/.last-sent" 2>/dev/null || true)
  prune_snaps "$SNAPDIR" "$KEEP"
  # snapshot que não foi enviado não serve de pai pra nada — sai já.
  if [ -n "$ERR" ] && [ "$TS" != "$KEEP" ] && [ -d "$NEW" ]; then btrfs subvolume delete "$NEW" >/dev/null 2>&1 || true; fi
  OKTS="$KEEP"
  RESULTS="$RESULTS{\\"sub\\":\\"$SUB\\",\\"ts\\":\\"$TS\\",\\"lastOk\\":\\"$OKTS\\",\\"error\\":\\"$ERR\\",\\"kind\\":\\"$KIND\\",\\"bytes\\":\\"\${BYTES:-0}\\",\\"secs\\":\\"$SECS\\"},"
done
prune_undo
gc_sandboxes
OUT="{\\"ranAt\\":\\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\\",\\"pressure\\":\\"$PRESSURE\\",\\"subs\\":[\${RESULTS%,}]}"
if [ $# -gt 0 ]; then
  echo "$OUT"
else
  echo "$OUT" > "${status}.tmp"
  mv "${status}.tmp" "${status}"
  chmod 644 "${status}"
fi
`;
}

/**
 * Script `/usr/local/bin/velix-repl-receive` do STANDBY — é o único comando que
 * a chave restrita do primário consegue executar (ver
 * `restrictedAuthorizedKeysLine`), então ele valida sozinho o que recebe.
 *
 * O primário manda só o nome do subvolume como comando SSH; o sshd entrega
 * isso em `$SSH_ORIGINAL_COMMAND`. Recebe em `@recv/<sub>/` (onde o btrfs vai
 * batizar o subvolume com o timestamp do snapshot enviado) e só então promove
 * o mais novo pra `@live/<sub>`, que é o caminho que o compose do standby
 * binda. Poda o histórico local, senão o standby cresce pra sempre.
 *
 * Depois de um failover o standby passa a SERVIR a partir de `@live/<sub>` —
 * o marcador `.promoted-<sub>` faz o wrapper recusar qualquer envio novo pra
 * esse sub, senão um primário que voltasse sozinho apagaria os dados vivos.
 */
export function renderReceiveWrapper(opts?: { mountPath?: string; retain?: number }): string {
  const mount = opts?.mountPath ?? REPL_MOUNT;
  const retain = opts?.retain ?? 3;
  return `#!/usr/bin/env bash
set -euo pipefail
MOUNT="${mount}"
SUB="\${SSH_ORIGINAL_COMMAND:-}"
if [ "$SUB" = "${IMAGE_LOAD_COMMAND}" ]; then
  # Imagem Docker construída no primário (docker save | ssh) — sem registry.
  sudo docker load
  exit 0
fi
# Só nome de subvolume: sem barra, ponto, espaço ou metacaractere de shell —
# esta é a única fronteira de confiança entre o primário e o root do standby.
case "$SUB" in ''|*[!A-Za-z0-9_-]*) echo "sub inválido: $SUB" >&2; exit 1;; esac
# Subvolume que ESTE servidor serve como dono (replicação nos dois sentidos
# num cluster): nunca é sobrescrito por um envio vindo do outro nó.
if [ -e "$MOUNT/.own-$SUB" ]; then
  echo "$SUB pertence a este servidor — recebimento recusado para não sobrescrever os dados dele" >&2
  exit 1
fi
if [ -e "$MOUNT/.promoted-$SUB" ]; then
  echo "standby já promovido para $SUB — recebimento recusado para não sobrescrever dados em uso" >&2
  exit 1
fi
RECV="$MOUNT/@recv/$SUB"
sudo mkdir -p "$RECV"
if ! sudo btrfs receive -q "$RECV"; then
  # recebimento pela metade deixa um subvolume incompleto (sem "Received
  # UUID") com o nome do snapshot — sem apagar, o reenvio dava "File exists".
  for D in $(sudo ls -1 "$RECV" 2>/dev/null); do
    if sudo btrfs subvolume show "$RECV/$D" 2>/dev/null | grep -qE 'Received UUID:[[:space:]]+-$'; then
      sudo btrfs subvolume delete "$RECV/$D" >/dev/null 2>&1 || true
    fi
  done
  exit 1
fi
# "|| true" no fim: com pipefail, um grep sem casar mataria o script AQUI e a
# mensagem abaixo nunca apareceria no log do primário.
LATEST=$(sudo ls -1 "$RECV" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r | head -n1 || true)
[ -n "$LATEST" ] || { echo "nada recebido em $RECV" >&2; exit 1; }
LIVE="$MOUNT/@live/$SUB"
# Este servidor foi "cercado" (o outro assumiu o projeto enquanto ele estava
# fora): o que ele escreveu depois da última cópia fica guardado num snapshot
# antes de a cópia do novo dono substituir — se a queda foi alarme falso,
# nada some. Guarda 7 dias.
if [ -e "$MOUNT/.fenced-$SUB" ] && sudo btrfs subvolume show "$LIVE" >/dev/null 2>&1; then
  sudo mkdir -p "$MOUNT/@fenced"
  sudo btrfs subvolume snapshot -r "$LIVE" "$MOUNT/@fenced/$SUB-$(date -u +%Y%m%dT%H%M%SZ)" >/dev/null 2>&1 || true
  sudo rm -f "$MOUNT/.fenced-$SUB"
fi
sudo find "$MOUNT/@fenced" -mindepth 1 -maxdepth 1 -name "$SUB-*" -mtime +7 -exec btrfs subvolume delete {} \\; >/dev/null 2>&1 || true
if [ -e "$LIVE" ]; then
  if sudo btrfs subvolume show "$LIVE" >/dev/null 2>&1; then
    sudo btrfs subvolume delete "$LIVE" >/dev/null 2>&1 || {
      echo "os dados de $SUB estão em uso neste servidor (algum container rodando com eles?) — recebimento recusado" >&2
      exit 1
    }
  else
    # Diretório comum no lugar do subvolume (criado à mão ou por versão
    # antiga): o snapshot abaixo cairia DENTRO dele. Tira do caminho.
    sudo mv "$LIVE" "$LIVE.old-$(date -u +%Y%m%dT%H%M%SZ)"
  fi
fi
sudo btrfs subvolume snapshot "$RECV/$LATEST" "$LIVE" >/dev/null
sudo ls -1 "$RECV" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r | tail -n +${retain + 1} | while read -r OLD; do
  sudo btrfs subvolume delete "$RECV/$OLD" >/dev/null 2>&1 || true
done || true
`;
}

export function renderSystemdUnits(intervalSec: number): { service: string; timer: string } {
  return {
    service: `[Unit]
Description=Velix - ciclo de replicação btrfs
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=${CYCLE_SCRIPT_PATH}
TimeoutStartSec=6h
`,
    timer: `[Unit]
Description=Velix - agenda do ciclo de replicação btrfs

[Timer]
OnBootSec=30s
OnActiveSec=5s
OnUnitInactiveSec=${intervalSec}s
AccuracySec=5s

[Install]
WantedBy=timers.target
`,
  };
}

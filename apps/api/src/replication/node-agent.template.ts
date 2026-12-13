import { NODE_CONF, NODE_DIR, NODE_KEY, NODE_RPC_PATH, NODE_AGENT_PATH, NODE_UNIT, REPL_MOUNT } from './repl-paths';
import { TRAEFIK_DYNAMIC_DIR } from '../traefik/traefik.util';
import { APPS_ROOT } from '../applications/applications.util';

/**
 * Vigia do cluster (`velix-node`), um em cada servidor — roda pelo systemd a
 * cada 15 s e NÃO depende do painel: se o servidor do painel cair, o outro nó
 * ainda assume os projetos sozinho.
 *
 * Outro nó "fora" só quando os TRÊS concordam, por `AFTER_SEC` seguidos:
 *  1. SSH no outro nó não responde (chave própria, só o comando `status`);
 *  2. a porta 443 dele também não (testemunha pela internet — se só a
 *     ligação entre os dois caiu, o site dele continua respondendo e ninguém
 *     assume nada);
 *  3. ESTE nó tem internet (Cloudflare/1.1.1.1). Sem internet aqui, quem está
 *     isolado somos nós — nunca assume.
 *
 * Assumir (MODE=auto, ou `velix-node assumir` na mão): marca o projeto como
 * deste nó (`.own-`), sobe os serviços já preparados, instala as rotas do
 * Traefik guardadas e aponta o DNS na Cloudflare pra cá. Fica registrado em
 * `taken/<projeto>`, que o outro nó lê quando volta: ele para esses projetos
 * lá ANTES de qualquer coisa (cerca) e guarda um snapshot dos dados dele
 * (`.fenced-`), pra nada se perder se a queda tiver sido alarme falso.
 *
 * Avisos vão por push (Velix Cloud) numa fila que é reenviada a cada volta —
 * se o Velix Cloud estava no nó que caiu, o aviso sai assim que ele subir
 * aqui.
 */
export function renderNodeAgent(): string {
  return String.raw`#!/usr/bin/env bash
set -uo pipefail
CONF="${NODE_CONF}"
DIR="${NODE_DIR}"
MOUNT="${REPL_MOUNT}"
APPS="${APPS_ROOT}"
ROUTES_DST="${TRAEFIK_DYNAMIC_DIR}"
DOCKER_ROOT=/var/lib/docker
[ -f "$CONF" ] || exit 0
. "$CONF"
mkdir -p "$DIR/apps" "$DIR/routes" "$DIR/taken" "$DIR/outbox"
chmod 755 "$DIR" "$DIR/taken"
LOG="$DIR/agent.log"
log() {
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >> "$LOG"
  if [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 1000000 ]; then tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi
}
valid() { case "$1" in ''|*[!A-Za-z0-9_-]*) return 1;; esac; return 0; }
json_str() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }
# linha do tempo (JSONL, UTC): o painel recolhe dos dois nós e monta as etapas
# de cada failover/volta. $1 tipo, $2 projeto (ou vazio), $3 detalhe
TL="$DIR/timeline.jsonl"
tl() {
  printf '{"ts":"%s","node":"%s","type":"%s","app":"%s","detail":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(json_str "$NODE_NAME")" "$1" "$(json_str "$2")" "$(json_str "$3")" >> "$TL"
  if [ "$(stat -c %s "$TL" 2>/dev/null || echo 0)" -gt 500000 ]; then tail -n 2000 "$TL" > "$TL.tmp" && mv "$TL.tmp" "$TL"; fi
  return 0
}

PEER_SSH="ssh -i ${NODE_KEY} -p $PEER_PORT -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 $PEER_USER@$PEER_HOST"

notify() {
  # $1 título, $2 texto — vai pra fila; flush tenta mandar agora e a cada volta.
  # $3 "-pre": aviso de antes de assumir — sai da fila do push se o de
  # "assumiu" chegar antes dele ter saído (Velix Cloud no nó que caiu)
  local TAG=""
  [ $# -ge 3 ] && TAG="$3"
  local F="$DIR/outbox/$(date +%s%N)$TAG.json"
  printf '{"title":"%s","body":"%s","data":{"category":"server","kind":"cluster"}}\n' "$(json_str "$1")" "$(json_str "$2")" > "$F"
  if [ -s "$DIR/channels" ]; then
    mkdir -p "$DIR/outbox-ch"
    local N=0 TS
    TS=$(date +%s%N)
    while IFS= read -r _; do
      printf '%s\n%s\n' "$1" "$2" | tr -d '\r' > "$DIR/outbox-ch/$N-$TS"
      N=$((N + 1))
    done < "$DIR/channels"
  fi
  log "aviso: $1 — $2"
}

send_channels() {
  # Telegram/Discord/webhook: um arquivo por canal e mensagem em outbox-ch,
  # reenviado a cada volta até sair (não dependem do Velix Cloud)
  [ -s "$DIR/channels" ] || return 0
  mkdir -p "$DIR/outbox-ch"
  for F in $(ls -1 "$DIR/outbox-ch" 2>/dev/null | sort); do
    local IDX TITLE BODY LINE TYPE URL CHAT CODE TEXT
    IDX=$(echo "$F" | cut -d- -f1)
    TITLE=$(sed -n 1p "$DIR/outbox-ch/$F"); BODY=$(sed -n 2p "$DIR/outbox-ch/$F")
    LINE=$(sed -n "$((IDX + 1))p" "$DIR/channels")
    [ -n "$LINE" ] || { rm -f "$DIR/outbox-ch/$F"; continue; }
    TYPE=$(printf '%s' "$LINE" | cut -f1); URL=$(printf '%s' "$LINE" | cut -f2); CHAT=$(printf '%s' "$LINE" | cut -f3)
    TEXT="$TITLE — $BODY"
    case "$TYPE" in
      telegram) CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "https://api.telegram.org/bot$URL/sendMessage" --data-urlencode "chat_id=$CHAT" --data-urlencode "text=$TEXT" || true);;
      discord) CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -X POST "$URL" -H 'Content-Type: application/json' --data "{\"content\":\"$(json_str "$TEXT")\"}" || true);;
      *) CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -X POST "$URL" -H 'Content-Type: application/json' --data "{\"title\":\"$(json_str "$TITLE")\",\"body\":\"$(json_str "$BODY")\",\"source\":\"velix\"}" || true);;
    esac
    CODE=$(printf %.3s "$CODE")
    case "$CODE" in 2*) rm -f "$DIR/outbox-ch/$F";; esac
  done
  find "$DIR/outbox-ch" -type f -mmin +2880 -delete 2>/dev/null || true
}

flush() {
  send_channels
  [ -n "$PUSH_URL" ] && [ -n "$PUSH_KEY" ] && [ -s "$DIR/push-tokens" ] || return 0
  local TOKENS
  TOKENS=$(grep -E '^[A-Za-z0-9:_-]+$' "$DIR/push-tokens" | sed 's/.*/"&"/' | paste -sd, -)
  [ -n "$TOKENS" ] || return 0
  for F in $(ls -1 "$DIR/outbox" 2>/dev/null | sort); do
    local MSG BODY CODE
    MSG=$(cat "$DIR/outbox/$F")
    BODY=$(printf '%s' "$MSG" | sed "s/^{/{\"tokens\":[$TOKENS],/")
    CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -X POST "$PUSH_URL" -H "Authorization: Bearer $PUSH_KEY" -H 'Content-Type: application/json' --data "$BODY" || true)
    CODE=$(printf %.3s "$CODE")
    case "$CODE" in 2*) rm -f "$DIR/outbox/$F";; *) return 0;; esac
  done
  # aviso que não sai em 2 dias não serve mais pra nada
  find "$DIR/outbox" -type f -mmin +2880 -delete 2>/dev/null || true
}

dns_point() {
  # $1 zona $2 registro $3 ip
  [ "$SWITCH_DNS" = "1" ] && [ -n "$CF_TOKEN" ] || return 1
  curl -s -m 20 -X PATCH "https://api.cloudflare.com/client/v4/zones/$1/dns_records/$2" \
    -H "Authorization: Bearer $CF_TOKEN" -H 'Content-Type: application/json' \
    --data "{\"content\":\"$3\"}" | grep -q '"success":true'
}

takeover_one() {
  local SLUG="$1" REASON="$2"
  valid "$SLUG" || return 1
  [ -e "$DIR/taken/$SLUG" ] && return 0
  local M="$DIR/apps/$SLUG.env"
  [ -f "$M" ] || { log "$SLUG: sem manifesto, não dá pra assumir"; return 1; }
  local OWNER="" SERVICES="" NAME="$SLUG" COMPOSE_DIR="" OWN="" READY_FILE="" LAST="" HOST_START=""
  . "$M"
  [ "$OWNER" = "$PEER_NAME" ] || return 0
  if [ -n "$HOST_START" ]; then
    # app instalado no host pelo instalador oficial (ex.: UniFi OS Server):
    # fica instalado e parado aqui; liga com o comando dele, sem compose
    command -v "$(echo "$HOST_START" | cut -d" " -f1)" >/dev/null 2>&1 || { log "$SLUG: nunca foi preparado aqui"; tl takeover-fail "$SLUG" "nunca foi preparado aqui"; notify "$NODE_NAME não conseguiu assumir $NAME" "O app não está instalado neste servidor."; return 1; }
    log "$SLUG: assumindo ($REASON)"
    tl takeover-start "$SLUG" "$REASON"
    if ! $HOST_START >> "$LOG" 2>&1; then
      log "$SLUG: falha ao ligar"
      tl takeover-fail "$SLUG" "falha ao ligar"
      notify "$NODE_NAME não conseguiu ligar $NAME" "Veja $LOG em $NODE_NAME."
      return 1
    fi
  else
    # painel do Velix: compose em /opt/velix, dados no subvolume velix-postgres,
    # e só sobe se a cópia do painel estiver pronta (marcador da preparação)
    local CDIR="$COMPOSE_DIR" OWNS="$OWN"
    [ -n "$CDIR" ] || CDIR="$APPS/$SLUG"
    [ -n "$OWNS" ] || OWNS="$SLUG"
    [ -f "$CDIR/docker-compose.yml" ] || { log "$SLUG: nunca foi preparado aqui"; tl takeover-fail "$SLUG" "nunca foi preparado aqui"; notify "$NODE_NAME não conseguiu assumir $NAME" "O projeto nunca foi preparado neste servidor."; return 1; }
    if [ -n "$READY_FILE" ] && [ ! -f "$READY_FILE" ]; then log "$SLUG: cópia ainda não está pronta aqui"; tl takeover-fail "$SLUG" "cópia ainda não estava pronta"; notify "$NODE_NAME não conseguiu assumir $NAME" "A cópia ainda não estava pronta neste servidor."; return 1; fi
    log "$SLUG: assumindo ($REASON)"
    tl takeover-start "$SLUG" "$REASON"
    touch "$MOUNT/.own-$OWNS"
    rm -f "$MOUNT/.promoted-$OWNS"
    docker network create velix-proxy >/dev/null 2>&1 || true
    if ! (cd "$CDIR" && docker compose -p "$SLUG" up -d $SERVICES) >> "$LOG" 2>&1; then
      rm -f "$MOUNT/.own-$OWNS"
      log "$SLUG: falha ao subir"
      tl takeover-fail "$SLUG" "falha ao subir"
      notify "$NODE_NAME não conseguiu subir $NAME" "Veja $LOG em $NODE_NAME."
      return 1
    fi
  fi
  tl takeover-up "$SLUG" ""
  if [ -d "$DIR/routes/$SLUG" ]; then cp -f "$DIR/routes/$SLUG/"*.yml "$ROUTES_DST/" 2>/dev/null || true; fi
  local DNS_OK=0 DNS_FAIL=0
  if [ -f "$DIR/apps/$SLUG.dns" ]; then
    while read -r ZONE REC HOST; do
      [ -n "$REC" ] || continue
      if dns_point "$ZONE" "$REC" "$NODE_IP"; then DNS_OK=$((DNS_OK+1)); else DNS_FAIL=$((DNS_FAIL+1)); log "$SLUG: DNS de $HOST não foi trocado"; fi
    done < "$DIR/apps/$SLUG.dns"
  fi
  printf 'from=%s\nat=%s\nreason=%s\ndns_ok=%s\ndns_fail=%s\n' "$PEER_NAME" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$REASON" "$DNS_OK" "$DNS_FAIL" > "$DIR/taken/$SLUG"
  chmod 644 "$DIR/taken/$SLUG"
  log "$SLUG: assumido (dns ok=$DNS_OK falha=$DNS_FAIL)"
  tl takeover-done "$SLUG" "dns_ok=$DNS_OK dns_fail=$DNS_FAIL"
  echo "$NAME"
}

takeover_all() {
  local REASON="$1" DONE=""
  # os projetos dos clientes primeiro; o painel (LAST=1) por último
  for PASS in first last; do
    for M in "$DIR"/apps/*.env; do
      [ -f "$M" ] || continue
      if grep -q '^LAST=1' "$M"; then [ "$PASS" = last ] || continue; else [ "$PASS" = first ] || continue; fi
      local S
      S=$(basename "$M" .env)
      local N
      N=$(takeover_one "$S" "$REASON") && [ -n "$N" ] && DONE="$DONE $N"
    done
  done
  if [ -n "$DONE" ]; then
    rm -f "$DIR"/outbox/*-pre.json
    notify "$NODE_NAME assumiu os projetos de $PEER_NAME" "$PEER_NAME está fora do ar. Agora rodam em $NODE_NAME:$DONE."
  fi
}

fence() {
  # o outro nó assumiu estes projetos enquanto este estava fora: para aqui
  local LIST="$1" STOPPED=""
  for SLUG in $(echo "$LIST" | tr ',' ' '); do
    valid "$SLUG" || continue
    if [ -f "$DIR/host/$SLUG.env" ]; then
      # app do host (ex.: UniFi OS Server): o outro nó ligou o dele — desliga o daqui
      local HOST_STOP="" HOST_CHECK=""
      . "$DIR/host/$SLUG.env"
      if [ -n "$HOST_CHECK" ] && $HOST_CHECK >/dev/null 2>&1; then
        log "$SLUG: $PEER_NAME assumiu este app — desligando aqui (cerca)"
        tl fence "$SLUG" ""
        ( $HOST_STOP >> "$LOG" 2>&1 || true ) &
        if [ -z "$(find "$DIR/.avisou-$SLUG" -mmin -10 2>/dev/null)" ]; then STOPPED="$STOPPED $SLUG"; touch "$DIR/.avisou-$SLUG"; fi
      fi
      continue
    fi
    local RUNNING="" OWNS="$SLUG" CDIR="$APPS/$SLUG" ONLY=""
    # painel do Velix: o Traefik é do mesmo projeto e serve os sites — fica de pé
    if [ "$SLUG" = "velix-system" ]; then OWNS="velix-postgres"; CDIR="$(dirname "$APPS")"; ONLY="web api postgres"; fi
    RUNNING=$(docker ps -q --filter "label=com.docker.compose.project=$SLUG" 2>/dev/null)
    [ -n "$ONLY" ] && RUNNING=$(docker ps --filter "label=com.docker.compose.project=$SLUG" --format '{{.ID}} {{.Label "com.docker.compose.service"}}' 2>/dev/null | awk '$2=="web"||$2=="api"||$2=="postgres"{print $1}')
    if [ -e "$MOUNT/.own-$OWNS" ] || [ -n "$RUNNING" ]; then
      log "$SLUG: $PEER_NAME assumiu este projeto — parando aqui (cerca)"
      tl fence "$SLUG" ""
      # todos ao mesmo tempo: um por um levava ~10 s cada, e no boot os
      # containers já tinham subido sozinhos — rodavam nos dois nós esse tempo
      ( (cd "$CDIR" 2>/dev/null && docker compose -p "$SLUG" stop $ONLY) >> "$LOG" 2>&1 || docker stop $RUNNING >> "$LOG" 2>&1 || true ) &
      # aviso só do que estava rodando ou ainda não tinha sido cercado — repetir
      # a cerca (marca de dono recriada) não manda "voltou" de novo
      # (no boot o Docker ainda liga containers depois da 1ª cerca: 10 min sem repetir)
      if { [ -n "$RUNNING" ] || [ ! -e "$MOUNT/.fenced-$OWNS" ]; } && [ -z "$(find "$DIR/.avisou-$SLUG" -mmin -10 2>/dev/null)" ]; then
        STOPPED="$STOPPED $SLUG"; touch "$DIR/.avisou-$SLUG"
      fi
      # dados que este nó escreveu depois da última cópia: guardados num
      # snapshot quando a cópia do outro chegar (ver wrapper de recebimento)
      touch "$MOUNT/.fenced-$OWNS"
      rm -f "$MOUNT/.own-$OWNS"
    fi
  done
  wait
  # um aviso só, com todos os projetos
  [ -n "$STOPPED" ] && notify "$NODE_NAME voltou" "Continuam em $PEER_NAME:$STOPPED. Aqui ficaram parados e viram a cópia."
  return 0
}

restore_restart() {
  # política tirada no boot (cmd boot): volta quando o container roda aqui de
  # novo e o outro nó não tem mais o projeto (devolvido). Container que não
  # existe mais (recriado) sai da lista — o novo já nasce com a do compose.
  [ -s "$DIR/norestart" ] || return 0
  local TAKEN="$1" ID POL P RUN KEEP=""
  while read -r ID POL; do
    valid "$ID" || continue
    P=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}} {{.State.Running}}' "$ID" 2>/dev/null) || continue
    RUN=$(echo "$P" | cut -d' ' -f2); P=$(echo "$P" | cut -d' ' -f1)
    if [ "$RUN" = "true" ] && ! echo ",$TAKEN," | grep -qF ",$P,"; then
      if docker update --restart="$POL" "$ID" >> "$LOG" 2>&1; then log "$P: roda aqui de novo — volta a religar no boot"; continue; fi
    fi
    KEEP="$KEEP$ID $POL"$'\n'
  done < "$DIR/norestart"
  printf '%s' "$KEEP" > "$DIR/norestart"
}

cmd=check
[ $# -gt 0 ] && cmd="$1"
# reiniciando de propósito: avisa o outro nó antes, sem esperar a trava (roda
# no desligamento, com tempo curto) — ele espera em vez de assumir. Desligar
# (poweroff/halt) não avisa: pode demorar quanto for, então o outro assume no
# tempo configurado, como numa queda (antes esperava 10 min também aqui)
if [ "$cmd" = "pausa" ]; then
  if systemctl list-jobs --no-legend 2>/dev/null | grep -qE '(reboot|kexec|soft-reboot)\.target +start'; then
    tl reboot "" ""
    $PEER_SSH pausa >/dev/null 2>&1 && log "avisei $PEER_NAME: reiniciando de propósito" || true
  else
    tl shutdown "" ""
    log "desligando (não é reinício): $PEER_NAME assume no tempo configurado"
  fi
  exit 0
fi
# boot, antes do Docker subir: containers dos projetos que o outro nó assumiu
# não religam sozinhos (o Docker lê a política do hostconfig.json ao iniciar).
# A política original fica em norestart e volta quando o projeto voltar a
# rodar aqui (restore_restart). Sem resposta do outro: nada muda.
if [ "$cmd" = "boot" ]; then
  tl boot "" ""
  ST=$($PEER_SSH status 2>/dev/null | grep '^VELIX_NODE' || true)
  TAKEN=$(echo "$ST" | sed -n 's/.* taken=\([^ ]*\).*/\1/p')
  [ -n "$TAKEN" ] || exit 0
  for C in "$DOCKER_ROOT"/containers/*/; do
    [ -f "$C/config.v2.json" ] && [ -f "$C/hostconfig.json" ] || continue
    P=$(grep -o '"com.docker.compose.project":"[^"]*"' "$C/config.v2.json" | head -1 | cut -d'"' -f4)
    valid "$P" || continue
    case ",$TAKEN," in *",$P,"*) ;; *) continue;; esac
    # painel: o Traefik é do mesmo projeto e serve os sites — esse religa
    if [ "$P" = "velix-system" ]; then
      S=$(grep -o '"com.docker.compose.service":"[^"]*"' "$C/config.v2.json" | head -1 | cut -d'"' -f4)
      case "$S" in web|api|postgres) ;; *) continue;; esac
    fi
    POL=$(grep -o '"RestartPolicy":{"Name":"[^"]*"' "$C/hostconfig.json" | head -1 | cut -d'"' -f6)
    case "$POL" in always|unless-stopped) ;; *) continue;; esac
    sed "s/\"RestartPolicy\":{\"Name\":\"$POL\"/\"RestartPolicy\":{\"Name\":\"no\"/" "$C/hostconfig.json" > "$C/hostconfig.json.velix" &&
      cat "$C/hostconfig.json.velix" > "$C/hostconfig.json"
    rm -f "$C/hostconfig.json.velix"
    echo "$(basename "$C") $POL" >> "$DIR/norestart"
    log "$P: $PEER_NAME assumiu — não religa no boot"
  done
  exit 0
fi
# pedidos do outro nó (pela chave restrita) chegam como arquivos aqui
mkdir -p "$DIR/inbox" && chmod 1777 "$DIR/inbox"
exec 8>"$DIR/.lock"
flock -w 120 8 || exit 0

# o outro nó devolveu o painel: sobe a stack do painel daqui (o Traefik já roda)
if [ -e "$DIR/inbox/painel-assumir" ]; then
  rm -f "$DIR/inbox/painel-assumir"
  log "painel: $PEER_NAME devolveu — subindo aqui"
  tl panel-receive velix-system ""
  echo "pendente $(date +%s)" > "$DIR/painel-status"; chmod 644 "$DIR/painel-status"
  rm -f "$MOUNT/.fenced-velix-postgres"
  touch "$MOUNT/.own-velix-postgres"
  # reserva recebendo o painel numa mudança planejada: vira a casa dele
  sed -i 's/^VELIX_PANEL_STANDBY=true$/VELIX_PANEL_STANDBY=false/' "$(dirname "$APPS")/.env" 2>/dev/null || true
  if [ -d "$DIR/routes/velix-system" ]; then cp -f "$DIR/routes/velix-system/"*.yml "$ROUTES_DST/" 2>/dev/null || true; fi
  if (cd "$(dirname "$APPS")" && docker compose -p velix-system up -d postgres api web) >> "$LOG" 2>&1; then
    tl panel-up velix-system ""
    echo "ok $(date +%s)" > "$DIR/painel-status"
    # DNS do painel: só o reserva tem o arquivo (na devolução quem troca é o outro)
    if [ -f "$DIR/apps/velix-system.dns" ]; then
      while read -r ZONE REC HOST; do
        [ -n "$REC" ] || continue
        dns_point "$ZONE" "$REC" "$NODE_IP" || log "painel: DNS de $HOST não foi trocado"
      done < "$DIR/apps/velix-system.dns"
    fi
    # o painel é daqui agora: o vigia não "assume" o painel que já roda aqui
    rm -f "$DIR/apps/velix-system.env" "$DIR/taken/velix-system"
    notify "Painel em $NODE_NAME" "O painel agora roda em $NODE_NAME."
  else
    log "painel: falha ao subir aqui"
    tl panel-up-fail velix-system ""
    echo "falha $(date +%s)" > "$DIR/painel-status"
    rm -f "$MOUNT/.own-velix-postgres"
    notify "$NODE_NAME não conseguiu subir o painel" "Veja $LOG em $NODE_NAME."
  fi
fi

case "$cmd" in
  assumir)
    takeover_all "manual em $NODE_NAME"
    flush
    exit 0
    ;;
  devolver-painel)
    # painel volta pra origem (o outro nó): para aqui, manda a última cópia do
    # banco (parado = consistente), a origem sobe o dela, DNS volta
    if [ ! -e "$DIR/taken/velix-system" ]; then log "painel: não está aqui por queda — nada a devolver"; exit 0; fi
    $PEER_SSH status >/dev/null 2>&1 || { log "painel: $PEER_NAME não responde — não dá pra devolver agora"; exit 1; }
    # servidor recadastrado no lugar da origem (máquina nova) não tem o painel:
    # parar aqui e mandar subir lá derrubava o painel (WC-01, 24/10)
    [ "$($PEER_SSH painel-instalado 2>/dev/null)" = "sim" ] || { log "painel: $PEER_NAME não tem o painel instalado — não devolvo"; tl panel-return-refused velix-system "sem painel instalado"; exit 1; }
    log "painel: devolvendo para $PEER_NAME"
    tl panel-return-start velix-system ""
    (cd "$(dirname "$APPS")" && docker compose -p velix-system stop web api && docker compose -p velix-system stop postgres) >> "$LOG" 2>&1
    rm -f "$DIR/taken/velix-system" "$ROUTES_DST/velix-panel.yml"
    systemctl start velix-repl.service >> "$LOG" 2>&1 || log "painel: ciclo final de cópia falhou — a origem sobe com a cópia anterior"
    rm -f "$MOUNT/.own-velix-postgres"
    touch "$MOUNT/.fenced-velix-postgres"
    $PEER_SSH painel-assumir >> "$LOG" 2>&1 || log "painel: pedido pra $PEER_NAME não chegou"
    if [ -f "$DIR/apps/velix-system.dns" ] && [ -n "$PEER_IP" ]; then
      while read -r ZONE REC HOST; do
        [ -n "$REC" ] || continue
        dns_point "$ZONE" "$REC" "$PEER_IP" || log "painel: DNS de $HOST não voltou"
      done < "$DIR/apps/velix-system.dns"
    fi
    log "painel: devolvido para $PEER_NAME"
    tl panel-return-done velix-system ""
    flush
    exit 0
    ;;
  mover-painel)
    # mudança PLANEJADA do painel pro outro nó (o reserva pronto lá): para
    # aqui, manda a última cópia do banco (parado = consistente), o outro sobe
    # e troca o DNS. Se o outro não subir, religa aqui — o painel nunca fica
    # sem lugar nenhum.
    CD="$(dirname "$APPS")"
    if [ -e "$DIR/taken/velix-system" ]; then log "painel: está aqui por queda — use a devolução"; exit 1; fi
    $PEER_SSH status >/dev/null 2>&1 || { log "painel: $PEER_NAME não responde — não dá pra mover agora"; exit 1; }
    [ "$($PEER_SSH painel-instalado 2>/dev/null)" = "sim" ] || { log "painel: $PEER_NAME não tem o painel instalado — não movo"; exit 1; }
    ANTES=$($PEER_SSH painel-status 2>/dev/null || true)
    log "painel: passando para $PEER_NAME"
    tl panel-move-start velix-system ""
    volta() {
      log "painel: $1 — religando aqui"
      tl panel-move-fail velix-system "$1"
      rm -f "$MOUNT/.fenced-velix-postgres"
      touch "$MOUNT/.own-velix-postgres"
      (cd "$CD" && docker compose -p velix-system up -d postgres api web) >> "$LOG" 2>&1 || log "painel: falha ao religar aqui"
      notify "Painel continua em $NODE_NAME" "A mudança para $PEER_NAME não deu certo ($1). O painel foi religado aqui."
      flush
      exit 1
    }
    (cd "$CD" && docker compose -p velix-system stop web api && docker compose -p velix-system stop postgres) >> "$LOG" 2>&1
    systemctl start velix-repl.service >> "$LOG" 2>&1 || volta "a cópia final do banco não foi"
    rm -f "$MOUNT/.own-velix-postgres"
    touch "$MOUNT/.fenced-velix-postgres"
    $PEER_SSH painel-assumir >> "$LOG" 2>&1 || volta "o pedido não chegou em $PEER_NAME"
    # o vigia de lá sobe na próxima volta dele; 6 min no máximo (imagens já estão lá)
    R=""
    for _ in $(seq 1 72); do
      sleep 5
      R=$($PEER_SSH painel-status 2>/dev/null || true)
      [ "$R" != "$ANTES" ] && case "$R" in ok*|falha*) break;; esac
    done
    case "$R" in ok*) [ "$R" != "$ANTES" ] || volta "$PEER_NAME não subiu o painel em 6 min";; *) volta "$PEER_NAME não subiu o painel";; esac
    # este nó vira o reserva (o painel de lá prepara a cópia aqui)
    if grep -q '^VELIX_PANEL_STANDBY=' "$CD/.env"; then sed -i 's/^VELIX_PANEL_STANDBY=.*/VELIX_PANEL_STANDBY=true/' "$CD/.env"; else echo VELIX_PANEL_STANDBY=true >> "$CD/.env"; fi
    rm -f "$ROUTES_DST/velix-panel.yml"
    log "painel: agora em $PEER_NAME"
    tl panel-move-done velix-system ""
    flush
    exit 0
    ;;
  status)
    cat "$DIR/peer-state" 2>/dev/null; ls -1 "$DIR/taken" 2>/dev/null | sed 's/^/assumido: /'
    exit 0
    ;;
esac

[ "$MODE" = "off" ] && { flush; exit 0; }
NOW=$(date +%s)
ST=$($PEER_SSH status 2>/dev/null | grep '^VELIX_NODE' || true)
if [ -n "$ST" ]; then
  # voltou depois de fora/pausa: marca na linha do tempo (uma vez por queda)
  if [ -e "$DIR/.tl-down" ]; then rm -f "$DIR/.tl-down"; tl peer-up "" ""; fi
  rm -f "$DIR/peer-down-since" "$DIR/notified-down" "$DIR/notified-pause" "$DIR/inbox/pausa"
  TAKEN=$(echo "$ST" | sed -n 's/.* taken=\([^ ]*\).*/\1/p')
  [ -n "$TAKEN" ] && fence "$TAKEN"
  restore_restart "$TAKEN"
  echo "up $NOW" > "$DIR/peer-state"
  flush
  exit 0
fi
# SSH não respondeu: as outras testemunhas ao mesmo tempo, cada uma num
# arquivo em PROBE — em série (443, internet, até 5 sites de 6 s cada) uma
# volta com o outro fora levava ~50 s, e os 30 s configurados viravam ~2 min
# (teste de 18/10). As decisões abaixo seguem na mesma ordem de antes.
PROBE=$(mktemp -d)
trap 'rm -rf "$PROBE"' EXIT
( timeout 4 bash -c "</dev/tcp/$PEER_HOST/443" 2>/dev/null && touch "$PROBE/443" ) &
( curl -s -o /dev/null -m 5 https://api.cloudflare.com/ && touch "$PROBE/net" ) &
( curl -s -o /dev/null -m 5 https://1.1.1.1/ && touch "$PROBE/net" ) &
# segunda opinião de fora: um site do outro com proxy da Cloudflare que ainda
# responde (qualquer código que não seja "origem fora", 52x/530) é sinal de
# que o outro está de pé e só este caminho até ele caiu — não é queda
# (só antes de assumir: depois, os domínios já apontam pra cá e responderiam daqui)
[ -n "$(ls -A "$DIR/taken" 2>/dev/null)" ] || for H in $(cat "$DIR"/apps/*.dns 2>/dev/null | awk '{print $3}' | sort -u | head -5); do
  (
    C=$(curl -s -o /dev/null -m 4 -w '%{http_code}' "https://$H/" 2>/dev/null || true)
    # curl -w já escreve 000 quando não há resposta (e sai com erro) — só os 3 dígitos
    C=$(printf %.3s "$C"); [ -n "$C" ] || C=000
    case "$C" in 000|52?|530) ;; *) touch "$PROBE/edge";; esac
  ) &
done
wait
# a porta 443 do outro responde: só o SSH caiu, não é queda
if [ -e "$PROBE/443" ]; then
  rm -f "$DIR/peer-down-since"
  echo "ssh-down $NOW" > "$DIR/peer-state"
  flush
  exit 0
fi
if [ ! -e "$PROBE/net" ]; then
  echo "isolated $NOW" > "$DIR/peer-state"
  log "sem internet neste servidor — não assume nada"
  exit 0
fi
# o outro avisou que ia desligar/reiniciar de propósito: espera (até 10 min)
PAUSE_END=$(cat "$DIR/inbox/pausa" 2>/dev/null || echo 0)
if [ -f "$DIR/inbox/pausa" ] && [ "$PAUSE_END" -gt "$NOW" ]; then
  echo "paused $NOW" > "$DIR/peer-state"
  if [ ! -e "$DIR/notified-pause" ]; then
    touch "$DIR/notified-pause"
    tl pause-start "" "$((PAUSE_END - NOW))"; touch "$DIR/.tl-down"
    notify "$PEER_NAME está reiniciando" "Avisou que ia reiniciar de propósito. Se não voltar em $(( (PAUSE_END - NOW + 59) / 60 )) min, $NODE_NAME assume os projetos dele." -pre
  fi
  flush
  exit 0
fi
# pausa acabou e o outro não voltou: segue a conta normal (sai da caixa — a
# linha do tempo marca o fim uma vez só)
if [ -f "$DIR/inbox/pausa" ]; then rm -f "$DIR/inbox/pausa"; tl pause-end "" ""; fi
# algum site do outro respondeu pela Cloudflare (testado lá em cima): não é queda
if [ -e "$PROBE/edge" ]; then
  rm -f "$DIR/peer-down-since"
  echo "edge-up $NOW" > "$DIR/peer-state"
  flush
  exit 0
fi
if [ ! -f "$DIR/peer-down-since" ]; then
  echo "$NOW" > "$DIR/peer-down-since"
  log "$PEER_NAME não responde (SSH e 443)"
  tl peer-down "" "$MODE $AFTER_SEC"; touch "$DIR/.tl-down"
  # aviso na hora (canais saem já; o push sai quando o Velix Cloud responder)
  [ "$MODE" = "auto" ] && [ -z "$(ls -A "$DIR/taken" 2>/dev/null)" ] && notify "$PEER_NAME fora do ar" "$NODE_NAME assume os projetos dele em $AFTER_SEC s se ele não voltar." -pre
fi
SINCE=$(cat "$DIR/peer-down-since")
DOWN=$((NOW - SINCE))
echo "down $SINCE" > "$DIR/peer-state"
if [ "$DOWN" -ge "$AFTER_SEC" ]; then
  if [ "$MODE" = "auto" ]; then
    takeover_all "$PEER_NAME fora do ar há $DOWN s"
  elif [ ! -e "$DIR/notified-down" ]; then
    touch "$DIR/notified-down"
    notify "$PEER_NAME fora do ar há $((DOWN / 60)) min" "Os projetos dele estão prontos em $NODE_NAME. Assuma pelo painel (Cluster) ou rode velix-node assumir em $NODE_NAME."
  fi
fi
flush
exit 0
`;
}

/** Comando fixo da chave do OUTRO nó (`command=` no authorized_keys): ele só
 * consegue perguntar o estado — quais projetos dele este nó assumiu. */
export function renderNodeRpc(): string {
  return String.raw`#!/usr/bin/env bash
case "$SSH_ORIGINAL_COMMAND" in
  status)
    T=$(ls -1 "${NODE_DIR}/taken" 2>/dev/null | grep -E '^[A-Za-z0-9_-]+$' | paste -sd, -)
    echo "VELIX_NODE ok taken=$T"
    ;;
  pausa)
    # o outro vai reiniciar de propósito: não assumir por 10 min
    echo $(( $(date +%s) + 600 )) > "${NODE_DIR}/inbox/pausa" && echo ok
    ;;
  painel-instalado)
    # o outro quer devolver o painel: só se este servidor tem a instalação dele
    if [ -f /opt/velix/.env ] && [ -f /opt/velix/docker-compose.yml ]; then echo sim; else echo nao; fi
    ;;
  painel-assumir)
    # o outro está devolvendo o painel: o vigia daqui sobe na próxima volta
    touch "${NODE_DIR}/inbox/painel-assumir" && echo ok
    ;;
  painel-status)
    # resultado do último painel-assumir: "pendente|ok|falha <epoch>"
    cat "${NODE_DIR}/painel-status" 2>/dev/null || echo nenhum
    ;;
  *)
    echo "comando não permitido" >&2
    exit 1
    ;;
esac
`;
}

export function nodeRpcAuthorizedKeysLine(pubKey: string): string {
  return `command="${NODE_RPC_PATH}",no-port-forwarding,no-agent-forwarding,no-pty,no-X11-forwarding ${pubKey.trim()}`;
}

export function renderNodeUnits(): { service: string; timer: string; shutdown: string; boot: string } {
  return {
    // Reiniciar de propósito: avisa o outro nó antes (ele espera 10 min em vez
    // de assumir). Desligar e queda de verdade não avisam.
    shutdown: `[Unit]
Description=Velix - avisa o outro nó do cluster antes de desligar
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/true
ExecStop=${NODE_AGENT_PATH} pausa
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
`,
    // Antes do Docker no boot: o que o outro nó assumiu enquanto este estava
    // fora não religa sozinho (restart policy) — no teste de 17/10 o MySQL
    // subiu nos dois nós e travou o kernel 23 s depois do boot. Sem resposta
    // do outro, o Docker sobe como sempre (a cerca do vigia cuida depois).
    boot: `[Unit]
Description=Velix - não religa no boot o que o outro nó do cluster assumiu
After=network-online.target
Wants=network-online.target
Before=docker.service

[Service]
Type=oneshot
ExecStart=${NODE_AGENT_PATH} boot
TimeoutStartSec=40

[Install]
WantedBy=multi-user.target docker.service
`,
    service: `[Unit]
Description=Velix - vigia do cluster
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=${NODE_AGENT_PATH} check
TimeoutStartSec=15min
`,
    timer: `[Unit]
Description=Velix - agenda do vigia do cluster

[Timer]
OnBootSec=5s
OnUnitInactiveSec=5s
AccuracySec=2s

[Install]
WantedBy=timers.target
`,
  };
}

export interface NodeConf {
  nodeName: string;
  nodeIp: string;
  peerName: string;
  peerHost: string;
  /** IP público do outro (DNS do painel volta pra ele na devolução). */
  peerIp?: string;
  peerPort: number;
  peerUser: string;
  mode: 'auto' | 'confirm' | 'off';
  afterSec: number;
  switchDns: boolean;
  cfToken: string;
  pushUrl: string;
  pushKey: string;
}

/** `node.env` — lido com `.` pelo vigia; todo valor vai entre aspas simples. */
export function renderNodeConf(c: NodeConf): string {
  const q = (v: string | number) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  return [
    `NODE_NAME=${q(c.nodeName)}`,
    `NODE_IP=${q(c.nodeIp)}`,
    `PEER_NAME=${q(c.peerName)}`,
    `PEER_HOST=${q(c.peerHost)}`,
    `PEER_IP=${q(c.peerIp ?? '')}`,
    `PEER_PORT=${q(c.peerPort)}`,
    `PEER_USER=${q(c.peerUser)}`,
    `MODE=${q(c.mode)}`,
    `AFTER_SEC=${q(Math.max(30, Math.round(c.afterSec)))}`,
    `SWITCH_DNS=${q(c.switchDns ? 1 : 0)}`,
    `CF_TOKEN=${q(c.cfToken)}`,
    `PUSH_URL=${q(c.pushUrl)}`,
    `PUSH_KEY=${q(c.pushKey)}`,
    '',
  ].join('\n');
}

/** Manifesto de um projeto do OUTRO nó preparado neste (o que subir). */
export function renderAppManifest(m: {
  slug: string;
  name: string;
  owner: string;
  services: string[];
  /** Painel do Velix: compose fora de APPS, dados em outro subvolume, marcador de pronto, sobe por último. */
  composeDir?: string;
  own?: string;
  readyFile?: string;
  last?: boolean;
  /** App instalado no host (sem compose): comando que liga ele no takeover. */
  hostStart?: string;
}): string {
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return [
    `NAME=${q(m.name)}`,
    `OWNER=${q(m.owner)}`,
    `SERVICES=${q(m.services.join(' '))}`,
    ...(m.composeDir ? [`COMPOSE_DIR=${q(m.composeDir)}`] : []),
    ...(m.own ? [`OWN=${q(m.own)}`] : []),
    ...(m.readyFile ? [`READY_FILE=${q(m.readyFile)}`] : []),
    ...(m.last ? ['LAST=1'] : []),
    ...(m.hostStart ? [`HOST_START=${q(m.hostStart)}`] : []),
    '',
  ].join('\n');
}

/** `host/<projeto>.env` nos DOIS nós do par: como desligar (cerca) e conferir
 * se o app do host está ligado aqui. */
export function renderHostAppFile(m: { stop: string; check: string }): string {
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return [`HOST_STOP=${q(m.stop)}`, `HOST_CHECK=${q(m.check)}`, ''].join('\n');
}

/** `channels`: uma linha por canal — tipo, url (ou token do bot), chat (TAB). */
export function renderChannels(channels: { type: string; url: string; chatId: string }[]): string {
  const clean = (v: string) => v.replace(/[\t\r\n]/g, '');
  return channels.map((c) => [clean(c.type), clean(c.url), clean(c.chatId)].join('\t')).join('\n') + (channels.length ? '\n' : '');
}

/** `<projeto>.dns`: uma linha por domínio — zona, registro, nome. */
export function renderAppDns(records: { zoneId: string; recordId: string; hostname: string }[]): string {
  return records.map((r) => `${r.zoneId} ${r.recordId} ${r.hostname}`).join('\n') + (records.length ? '\n' : '');
}

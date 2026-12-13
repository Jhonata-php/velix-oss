#!/usr/bin/env bash
# Portas do UniFi OS Server no firewall do servidor. Roda como root.
#   ACTION        open | close
#   PUBLIC_PORTS  liberadas pra internet ("8080/tcp 3478/udp ...")
#   UI_PORT       interface (11443) — só pras redes Docker (o Traefik chega por elas)
#   RULES_V4      regras salvas do iptables (padrão /etc/iptables/rules.v4)
#
# Dois casos:
# - ufw ativo: regras do ufw.
# - sem ufw, mas o iptables rejeita o resto na INPUT (padrão das imagens
#   Ubuntu da Oracle Cloud: só a 22 entra). Os containers do Docker escapam
#   disso (vão pela FORWARD), o UniFi não: roda em Podman e escuta no próprio
#   servidor. Aqui as regras entram ANTES da que rejeita (a corrente de
#   bloqueios do Velix, VELIX-BAN, continua na frente), marcadas com o
#   comentário velix-uos, e vão pro rules.v4 pra voltarem no boot.
# O firewall da nuvem (security list da Oracle, security group da AWS) fica
# fora do servidor — o Velix só avisa.
set -u
ACTION="${ACTION:-open}"
PUBLIC_PORTS="${PUBLIC_PORTS:-}"
UI_PORT="${UI_PORT:-11443}"
RULES_V4="${RULES_V4:-/etc/iptables/rules.v4}"
TAG=velix-uos
DOCKER_NETS=172.16.0.0/12

# Uma regra por linha: "<protocolo> <porta> [origem]"
specs() {
  for spec in $PUBLIC_PORTS; do printf '%s %s\n' "${spec#*/}" "${spec%/*}"; done
  printf 'tcp %s %s\n' "$UI_PORT" "$DOCKER_NETS"
}

# Argumentos do iptables de uma regra (sem a ação -A/-I/-C/-D).
rule_args() {
  local proto="$1" port="$2" src="${3:-}"
  [ -n "$src" ] && printf -- '-s %s ' "$src"
  printf -- '-p %s -m %s --dport %s -m comment --comment %s -j ACCEPT' "$proto" "$proto" "$port" "$TAG"
}

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | head -n1 | grep -q 'Status: active'; then
  for spec in $PUBLIC_PORTS; do
    if [ "$ACTION" = open ]; then ufw allow "$spec" >/dev/null && echo "ufw: liberada $spec"; else ufw delete allow "$spec" >/dev/null 2>&1 || true; fi
  done
  if [ "$ACTION" = open ]; then
    ufw allow from "$DOCKER_NETS" to any port "$UI_PORT" proto tcp >/dev/null && echo "ufw: liberada $UI_PORT/tcp só pras redes Docker (Traefik)"
  else
    ufw delete allow from "$DOCKER_NETS" to any port "$UI_PORT" proto tcp >/dev/null 2>&1 || true
  fi
  echo "VELIX_RESULT firewall=ufw"
  exit 0
fi

if ! command -v iptables >/dev/null 2>&1; then
  echo "sem ufw nem iptables — nada a mexer no servidor"
  echo "VELIX_RESULT firewall=none"
  exit 0
fi

# Posição (1-based entre as regras da INPUT) da primeira que rejeita/descarta tudo; vazio = nenhuma.
reject_pos() {
  iptables -S INPUT | grep '^-A INPUT ' | awk '/-j (REJECT|DROP)( |$)/ && !/--dport/ && !/ -s / {print NR; exit}'
}

blocking=no
if [ -n "$(reject_pos)" ] || iptables -S INPUT | grep -q '^-P INPUT DROP'; then blocking=yes; fi

if [ "$ACTION" = open ]; then
  if [ "$blocking" = no ]; then
    # Sem regra que rejeita: as portas já entram — não suja o iptables à toa.
    echo "iptables sem regra de bloqueio na entrada — portas já acessíveis"
    echo "VELIX_RESULT firewall=open"
    exit 0
  fi
  while read -r proto port src; do
    # shellcheck disable=SC2046
    if iptables -C INPUT $(rule_args "$proto" "$port" "$src") 2>/dev/null; then continue; fi
    pos="$(reject_pos)"
    # shellcheck disable=SC2046
    if [ -n "$pos" ]; then iptables -I INPUT "$pos" $(rule_args "$proto" "$port" "$src"); else iptables -A INPUT $(rule_args "$proto" "$port" "$src"); fi
    echo "iptables: liberada $port/$proto${src:+ só pra $src}"
  done < <(specs)
else
  while read -r proto port src; do
    # shellcheck disable=SC2046
    while iptables -C INPUT $(rule_args "$proto" "$port" "$src") 2>/dev/null; do iptables -D INPUT $(rule_args "$proto" "$port" "$src"); done
  done < <(specs)
  echo "iptables: regras do UniFi removidas"
fi

# Regras salvas (voltam no boot pelo netfilter-persistent): tira as nossas e,
# ao abrir, põe de novo antes da primeira que rejeita. Só a INPUT é tocada —
# salvar tudo com iptables-save levaria junto as regras do Docker.
if [ -f "$RULES_V4" ]; then
  tmp="$(mktemp)"
  grep -v -- "--comment $TAG" "$RULES_V4" > "$tmp"
  if [ "$ACTION" = open ]; then
    lines="$(specs | while read -r proto port src; do printf -- '-A INPUT %s\n' "$(rule_args "$proto" "$port" "$src")"; done)"
    ADD="$lines" awk '
      !done && /^-A INPUT / && /-j (REJECT|DROP)( |$)/ && !/--dport/ && !/ -s / { print ENVIRON["ADD"]; done = 1 }
      !done && /^COMMIT/ && seen_filter { print ENVIRON["ADD"]; done = 1 }
      /^\*filter/ { seen_filter = 1 }
      { print }
    ' "$tmp" > "$tmp.new" && mv "$tmp.new" "$tmp"
  fi
  cat "$tmp" > "$RULES_V4"
  rm -f "$tmp"
  echo "regras salvas em $RULES_V4"
fi
echo "VELIX_RESULT firewall=iptables"

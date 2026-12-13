#!/usr/bin/env bash
# Leitura do UniFi OS Server pra tela do Velix — só lê. Roda como root.
#   MODE=stats  estado do serviço + CPU/memória do(s) container(s) do Podman
#   MODE=logs   últimas LINES linhas de SOURCE:
#                 service   journal do uosserver.service (systemd)
#                 container saída do container (podman logs)
#                 network   server.log do UniFi Network, dentro do container
# O Podman pode ser do root ou do usuário uosserver (rootless) — tenta os dois.
set -u
MODE="${MODE:-stats}"
SOURCE="${SOURCE:-service}"
LINES="${LINES:-200}"
case "$LINES" in ''|*[!0-9]*) LINES=200 ;; esac
[ "$LINES" -gt 2000 ] && LINES=2000

UOS_USER=uosserver

# podman como root; se não houver container lá, como o usuário uosserver.
pm() {
  if [ -z "${PM_AS:-}" ]; then
    if [ -n "$(podman ps -q 2>/dev/null)" ]; then PM_AS=root
    elif id "$UOS_USER" >/dev/null 2>&1; then PM_AS=user
    else PM_AS=root
    fi
  fi
  if [ "$PM_AS" = user ]; then
    local uid
    uid="$(id -u "$UOS_USER")"
    (cd / && sudo -u "$UOS_USER" XDG_RUNTIME_DIR="/run/user/$uid" podman "$@")
  else
    podman "$@"
  fi
}

container() {
  pm ps --format '{{.Names}}' 2>/dev/null | head -n1
}

if [ "$MODE" = stats ]; then
  printf 'active=%s\n' "$(systemctl is-active uosserver 2>/dev/null || true)"
  printf 'since=%s\n' "$(systemctl show uosserver -p ActiveEnterTimestamp --value 2>/dev/null)"
  printf 'restarts=%s\n' "$(systemctl show uosserver -p NRestarts --value 2>/dev/null)"
  printf 'version=%s\n' "$(uosserver version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1)"
  printf 'updater=%s\n' "$(systemctl is-enabled uosserver-updater 2>/dev/null || true)"
  # Uma linha por container: nome|cpu%|uso de memória|memória%
  pm stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}' 2>/dev/null | sed 's/^/container=/'
  # Totais do servidor, pra comparar
  awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {printf "host_mem_total_mb=%d\nhost_mem_used_mb=%d\n", t/1024, (t-a)/1024}' "${MEMINFO:-/proc/meminfo}" 2>/dev/null
  printf 'host_load=%s\n' "$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"
  printf 'host_cpus=%s\n' "$(nproc 2>/dev/null)"
  printf 'data_disk=%s\n' "$(du -sh /var/lib/uosserver "/home/$UOS_USER" 2>/dev/null | awk '{print $1}' | paste -sd' ' -)"
  exit 0
fi

case "$SOURCE" in
  service)
    journalctl -u uosserver -u uosserver-updater -n "$LINES" --no-pager -o short-iso 2>&1
    ;;
  container)
    c="$(container)"
    [ -n "$c" ] || { echo "nenhum container do UniFi rodando"; exit 0; }
    pm logs --tail "$LINES" --timestamps "$c" 2>&1
    ;;
  network)
    c="$(container)"
    [ -n "$c" ] || { echo "nenhum container do UniFi rodando"; exit 0; }
    # O caminho muda entre versões: o primeiro que existir.
    pm exec "$c" sh -c "for f in /usr/lib/unifi/logs/server.log /data/unifi/logs/server.log /var/log/unifi/server.log; do [ -f \"\$f\" ] && exec tail -n $LINES \"\$f\"; done; echo 'server.log do UniFi Network não encontrado neste container'" 2>&1
    ;;
  *) echo "fonte desconhecida: $SOURCE" >&2; exit 2 ;;
esac

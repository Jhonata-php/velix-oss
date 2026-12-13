#!/usr/bin/env bash
# Estado e liga/desliga do UniFi OS Server. ACTION=status|start|stop|restart.
# Saída do status: "active=<systemd>" e "version=<x.y.z>".
set -u
ACTION="${ACTION:-status}"
command -v uosserver >/dev/null 2>&1 || { echo "active=missing"; exit 0; }

case "$ACTION" in
  start) uosserver start ;;
  stop) uosserver stop ;;
  restart) uosserver stop; uosserver start ;;
  status) ;;
  *) echo "ação desconhecida: $ACTION" >&2; exit 2 ;;
esac
rc=$?
printf 'active=%s\n' "$(systemctl is-active uosserver 2>/dev/null || true)"
printf 'version=%s\n' "$(uosserver version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1)"
exit $rc

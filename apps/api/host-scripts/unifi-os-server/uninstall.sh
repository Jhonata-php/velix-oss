#!/usr/bin/env bash
# Remove o UniFi OS Server com o desinstalador oficial (uosserver-purge) —
# apaga os dados do UniFi de vez. Roda como root. As regras de firewall saem
# antes, pelo firewall.sh (ACTION=close).
set -uo pipefail
WORK="${VELIX_HOST_DIR:-/var/lib/velix-host}/unifi-os-server"

[ "$(id -u)" = 0 ] || { echo "✗ precisa rodar como root" >&2; exit 1; }

if command -v uosserver-purge >/dev/null 2>&1; then
  printf '▸ Rodando o desinstalador oficial (uosserver-purge)\n'
  # Pergunta duas vezes antes de apagar — a confirmação forte já foi na tela do Velix.
  yes y | uosserver-purge
  rc="${PIPESTATUS[1]}"
  [ "$rc" = 0 ] || { echo "✗ o desinstalador da Ubiquiti saiu com erro ($rc)" >&2; exit 1; }
else
  echo "uosserver-purge não encontrado — o UniFi OS Server já não está instalado"
fi

rm -rf "$WORK"
echo "VELIX_RESULT uninstalled=1"

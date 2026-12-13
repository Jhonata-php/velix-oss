#!/usr/bin/env bash
# Instala (ou troca a versão de) o UniFi OS Server com o instalador OFICIAL
# da Ubiquiti. Roda como root (o Velix chama com sudo). Variáveis:
#   UOS_VERSION   versão escolhida (ex.: 5.1.42)
#   UOS_URL       link do instalador no feed oficial (fw-download.ubnt.com)
#   UOS_SHA256    sha256 publicado no feed — o download é recusado se não bater
#   UI_PORT       porta da interface (11443), pra esperar ela responder
#   KEEP_UPDATER  1 = deixa o atualizador automático da Ubiquiti ligado
#   MIN_PODMAN    Podman mínimo pedido pela Ubiquiti (hoje 4.9.3, rede "pasta")
#   VELIX_HOST_DIR pasta de trabalho (padrão /var/lib/velix-host)
set -euo pipefail

: "${UOS_VERSION:?versão não informada}"
: "${UOS_URL:?link do instalador não informado}"
: "${UOS_SHA256:?sha256 não informado}"
UI_PORT="${UI_PORT:-11443}"
KEEP_UPDATER="${KEEP_UPDATER:-1}"
MIN_PODMAN="${MIN_PODMAN:-4.9.3}"
WORK="${VELIX_HOST_DIR:-/var/lib/velix-host}/unifi-os-server"

step() { printf '\n▸ %s\n' "$*"; }
fail() { printf '✗ %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "precisa rodar como root"

case "$UOS_URL" in
  https://fw-download.ubnt.com/*|https://dl.ui.com/*) ;;
  *) fail "link fora dos servidores da Ubiquiti: $UOS_URL" ;;
esac

# Podman mínimo (e a rede "pasta" e o slirp4netns): exigência do instalador oficial.
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

step "Conferindo o Podman"
if ! command -v podman >/dev/null 2>&1 || ! command -v slirp4netns >/dev/null 2>&1; then
  echo "Podman/slirp4netns não encontrados — instalando pelo gerenciador de pacotes"
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -q
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q podman slirp4netns uidmap passt
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q podman slirp4netns shadow-utils passt
  else
    fail "não sei instalar o Podman neste sistema (sem apt-get nem dnf)"
  fi
fi
PODMAN_VERSION="$(podman --version | awk '{print $NF}')"
version_ge "$PODMAN_VERSION" "$MIN_PODMAN" || fail "Podman $PODMAN_VERSION é antigo — o UniFi OS Server pede $MIN_PODMAN ou mais novo (Ubuntu 24.04+/Debian 13+)"
echo "Podman $PODMAN_VERSION ok"

step "Baixando o instalador oficial $UOS_VERSION"
mkdir -p "$WORK"
BIN="$WORK/unifi-os-server-$UOS_VERSION"
if [ ! -s "$BIN" ] || [ "$(sha256sum "$BIN" | awk '{print $1}')" != "$UOS_SHA256" ]; then
  curl -fL --retry 3 --progress-bar -o "$BIN.part" "$UOS_URL"
  mv "$BIN.part" "$BIN"
fi
GOT="$(sha256sum "$BIN" | awk '{print $1}')"
if [ "$GOT" != "$UOS_SHA256" ]; then
  rm -f "$BIN"
  fail "sha256 não bate com o publicado pela Ubiquiti (esperado $UOS_SHA256, veio $GOT) — instalação cancelada"
fi
echo "sha256 conferido"
chmod 755 "$BIN"

step "Rodando o instalador da Ubiquiti"
# O instalador pergunta "Proceed? (y/N)" — e a desinstalação/upgrade às vezes
# pergunta de novo; responde sim a tudo. `yes` morre com SIGPIPE quando o
# instalador termina, por isso o status vem do PIPESTATUS e não do pipefail.
set +e +o pipefail
yes y | "$BIN"
rc="${PIPESTATUS[1]}"
set -e -o pipefail
[ "$rc" = 0 ] || fail "o instalador da Ubiquiti saiu com erro ($rc)"

if [ "$KEEP_UPDATER" = 1 ]; then
  echo "Atualizador automático da Ubiquiti mantido ligado"
else
  # Versão escolhida à mão: sem isto o uosserver-updater pulava pra mais nova sozinho.
  systemctl disable --now uosserver-updater >/dev/null 2>&1 || true
  echo "Atualizador automático da Ubiquiti desligado (versão fixada pelo Velix)"
fi

# Firewall: firewall.sh, rodado pelo Velix logo depois (ufw ou iptables da Oracle).

step "Esperando a interface responder"
for _ in $(seq 1 60); do
  if curl -sk -o /dev/null --max-time 5 "https://127.0.0.1:$UI_PORT/"; then
    echo "interface no ar em https://127.0.0.1:$UI_PORT"
    break
  fi
  sleep 5
done

INSTALLED="$(uosserver version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true)"
printf '\nVELIX_RESULT version=%s\n' "${INSTALLED:-$UOS_VERSION}"

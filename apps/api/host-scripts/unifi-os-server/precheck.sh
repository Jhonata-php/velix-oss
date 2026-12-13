#!/usr/bin/env bash
# Pré-checagem do UniFi OS Server — só lê, não muda nada no servidor.
# Saída: uma linha "chave=valor" por item, lida por parsePrecheck
# (src/host-apps/host-apps.util.ts). PORTS vem do Velix: "8080/tcp 3478/udp ...".
set -u
PORTS="${PORTS:-}"

kv() { printf '%s=%s\n' "$1" "$2"; }

OS_RELEASE="${OS_RELEASE:-/etc/os-release}"
if [ -r "$OS_RELEASE" ]; then
  # shellcheck disable=SC1090
  . "$OS_RELEASE"
  kv os_id "${ID:-}"
  kv os_version "${VERSION_ID:-}"
  kv os_name "${PRETTY_NAME:-}"
fi
kv arch "$(uname -m)"
kv cpus "$(nproc 2>/dev/null || echo 0)"
kv mem_mb "$(awk '/^MemTotal:/ {print int($2/1024)}' "${MEMINFO:-/proc/meminfo}" 2>/dev/null || echo 0)"
kv disk_free_gb "$(df -Pk / 2>/dev/null | awk 'NR==2 {print int($4/1048576)}')"
kv systemd "$(command -v systemctl >/dev/null 2>&1 && echo yes || echo no)"
kv sudo "$( [ "$(id -u)" = 0 ] && echo yes || (sudo -n true 2>/dev/null && echo yes || echo no))"

if command -v podman >/dev/null 2>&1; then
  kv podman "$(podman --version 2>/dev/null | awk '{print $NF}')"
else
  kv podman ""
fi
kv slirp4netns "$(command -v slirp4netns >/dev/null 2>&1 && echo yes || echo no)"

if command -v uosserver >/dev/null 2>&1; then
  kv installed "$(sudo -n uosserver version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1)"
  kv installed_active "$(systemctl is-active uosserver 2>/dev/null || true)"
else
  kv installed ""
fi

if command -v docker >/dev/null 2>&1; then
  kv docker_containers "$(sudo -n docker ps -q 2>/dev/null | wc -l | tr -d ' ')"
  kv velix_traefik "$(sudo -n docker ps --format '{{.Names}}' 2>/dev/null | grep -qx velix-traefik && echo yes || echo no)"
else
  kv docker_containers 0
  kv velix_traefik no
fi
if command -v ufw >/dev/null 2>&1; then
  case "$(sudo -n ufw status 2>/dev/null | head -n1)" in
    *inactive*) kv ufw inactive ;;
    *active*) kv ufw active ;;
    *) kv ufw unknown ;;
  esac
else
  kv ufw absent
fi

# iptables rejeitando o resto na entrada (imagens Ubuntu da Oracle Cloud) e a nuvem.
if command -v iptables >/dev/null 2>&1 && sudo -n iptables -S INPUT 2>/dev/null | grep '^-A INPUT ' | grep -E -- '-j (REJECT|DROP)( |$)' | grep -vq -- '--dport\| -s '; then
  kv iptables_block yes
else
  kv iptables_block no
fi
DMI="${DMI_DIR:-/sys/class/dmi/id}"
case "$(cat "$DMI/chassis_asset_tag" "$DMI/sys_vendor" 2>/dev/null | tr '\n' ' ')" in
  *OracleCloud*|*Oracle*) kv cloud oracle ;;
  *Amazon*) kv cloud aws ;;
  *Google*) kv cloud gcp ;;
  *Microsoft*) kv cloud azure ;;
  *) kv cloud "" ;;
esac

# Quem já escuta em cada porta que o UniFi precisa (vazio = livre).
listeners_tcp="$(ss -H -lntp 2>/dev/null || true)"
listeners_udp="$(ss -H -lnup 2>/dev/null || true)"
for spec in $PORTS; do
  port="${spec%/*}"
  proto="${spec#*/}"
  if [ "$proto" = udp ]; then lines="$listeners_udp"; else lines="$listeners_tcp"; fi
  owner="$(printf '%s\n' "$lines" | awk -v p=":$port" '$4 ~ p"$" {print $NF; exit}' | grep -Eo '"[^"]+"' | head -n1 | tr -d '"')"
  if printf '%s\n' "$lines" | awk -v p=":$port" '$4 ~ p"$" {found=1} END {exit !found}'; then
    kv "port_${port}_${proto}" "${owner:-ocupada}"
  else
    kv "port_${port}_${proto}" ""
  fi
done
exit 0

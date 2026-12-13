#!/usr/bin/env bash

# ============================================================
# Velix Installer
#
# Repositório privado:
#   git clone https://github.com/Jhonata-php/velix.git
#   cd velix
#   chmod +x install.sh
#   sudo ./install.sh
#
# Log:
#   tail -f /var/log/velix-install.log
# ============================================================

set -Eeuo pipefail
IFS=$'\n\t'
umask 077

INSTALL_DIR="${INSTALL_DIR:-/opt/velix}"
REPO_URL="${REPO_URL:-https://github.com/Jhonata-php/velix.git}"
LOG_FILE="${LOG_FILE:-/var/log/velix-install.log}"
SYSTEMD_FILE="/etc/systemd/system/velix.service"
FIREWALL_SCRIPT="/usr/local/sbin/velix-firewall"
SELF_UPDATE_SCRIPT="/usr/local/sbin/velix-self-update"

# URL de onde buscar a chave de conta de serviço padrão do Firebase do Velix
# na hora da instalação — não fica hardcoded aqui pra não cair em bloqueio de
# secret scanning do GitHub e pra dar pra trocar/revogar sem tocar no script.
# Só é usada quando a instalação ainda não tem valor próprio salvo (ver
# generate_environment() — mesmo tratamento de "preserva o que já existe" que
# POSTGRES_PASSWORD/CF_DNS_API_TOKEN recebem). Risco aceito conscientemente:
# é a MESMA chave em todo cliente — o servidor de um cliente comprometido
# expõe uma chave que manda push (e o que mais a conta de serviço tiver
# liberado) em nome de todos os outros.
DEFAULT_FIREBASE_CONFIG_URL="https://gist.githubusercontent.com/Jhonata-php/d0a8fca9327581d5727191cde320b45f/raw/velix-firebase-default.json"
LOCK_FILE="/var/run/velix-install.lock"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"

# Fonte única da versão: apps/api/VERSION (ver VersionService) — nunca
# hardcoded aqui. Se install.sh estiver rodando fora de um checkout do
# repositório (ex.: baixado avulso antes do `git clone`), o arquivo ainda não
# existe localmente; "dev" é só um rótulo de exibição no banner, não afeta
# nada funcional.
VELIX_VERSION="$(cat "${SCRIPT_DIR}/apps/api/VERSION" 2>/dev/null || echo "dev")"

DEFAULT_PANEL_PORT="3000"
DEFAULT_ADMIN_EMAIL="admin@velix.local"
MIN_MEMORY_MB="1800"
SWAP_SIZE_GB="${SWAP_SIZE_GB:-4}"
MIN_DOCKER_VERSION="24.0.0"
MIN_DOCKER_API_VERSION="1.40"

ENV_FILE=""
OVERRIDE_FILE=""

SERVER_IP=""
VELIX_UPDATED_BY=""
VELIX_LOCAL_SSH_PORT="22"
ADMIN_EMAIL=""
ADMIN_PASSWORD=""
GENERATED_ADMIN_PASSWORD="false"

UPDATE_MODE="false"
USE_DOMAIN="false"
VELIX_DOMAIN=""
ACME_EMAIL=""
PANEL_PORT="$DEFAULT_PANEL_PORT"
WEB_ORIGIN=""

SPINNER_PID=""
STEP_COUNTER=0
START_TS="$(date +%s)"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
PURPLE='\033[0;35m'
CYAN='\033[0;36m'
GRAY='\033[0;90m'
WHITE='\033[0;97m'
BOLD='\033[1m'
NC='\033[0m'

prepare_log() {
    mkdir -p "$(dirname "$LOG_FILE")"
    touch "$LOG_FILE"
    chmod 600 "$LOG_FILE"

    {
        echo
        echo "============================================================"
        echo "Velix Installer ${VELIX_VERSION}"
        echo "Iniciado em: $(date '+%Y-%m-%d %H:%M:%S')"
        echo "Sistema: $(uname -a)"
        echo "============================================================"
    } >>"$LOG_FILE"
}

log_message() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG_FILE"
}

info()    { echo -e "${BLUE}●${NC} $*"; }
success() { echo -e "${GREEN}✔${NC} $*"; }
warning() { echo -e "${YELLOW}⚠${NC} $*"; }
error()   { echo -e "${RED}✖${NC} $*" >&2; }
fatal()   { error "$*"; exit 1; }

section() {
    STEP_COUNTER=$((STEP_COUNTER + 1))
    echo
    echo -e "${PURPLE}────────────────────────────────────────────────────────────${NC}"
    echo -e "${GRAY}  Passo $(printf '%02d' "$STEP_COUNTER")${NC}  ${BOLD}${WHITE}$*${NC}"
    echo -e "${PURPLE}────────────────────────────────────────────────────────────${NC}"
    echo
}

elapsed_since_start() {
    local total_seconds=$(( $(date +%s) - START_TS ))
    printf '%dm%02ds' "$((total_seconds / 60))" "$((total_seconds % 60))"
}

start_spinner() {
    local message="$1"
    printf "  %-49s" "$message"

    (
        local frames=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧' '⠇' '⠏')
        local index=0
        while true; do
            printf "\b${PURPLE}%s${NC}" "${frames[$index]}"
            index=$(((index + 1) % ${#frames[@]}))
            sleep 0.1
        done
    ) &
    SPINNER_PID=$!
}

stop_spinner() {
    local status="$1"

    if [ -n "${SPINNER_PID:-}" ]; then
        kill "$SPINNER_PID" >/dev/null 2>&1 || true
        wait "$SPINNER_PID" >/dev/null 2>&1 || true
        SPINNER_PID=""
    fi

    printf "\b"
    if [ "$status" -eq 0 ]; then
        echo -e "${GREEN}✔${NC}"
    else
        echo -e "${RED}✖${NC}"
    fi
}

run_step() {
    local message="$1"
    shift
    local status=0

    log_message "INÍCIO: ${message}"
    printf '[%s] COMANDO:' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG_FILE"
    printf ' %q' "$@" >>"$LOG_FILE"
    echo >>"$LOG_FILE"

    start_spinner "$message"
    set +e
    "$@" >>"$LOG_FILE" 2>&1
    status=$?
    set -e
    stop_spinner "$status"

    if [ "$status" -ne 0 ]; then
        error "Falha na etapa: ${message}"
        echo
        echo -e "${GRAY}Últimas linhas do log:${NC}"
        echo
        tail -n 40 "$LOG_FILE" || true
        echo
        error "Log completo: ${LOG_FILE}"
        return "$status"
    fi

    log_message "SUCESSO: ${message}"
}

run_shell_step() {
    local message="$1"
    local command="$2"
    local status=0

    log_message "INÍCIO: ${message}"
    log_message "COMANDO SHELL: ${command}"

    start_spinner "$message"
    set +e
    bash -o pipefail -c "$command" >>"$LOG_FILE" 2>&1
    status=$?
    set -e
    stop_spinner "$status"

    if [ "$status" -ne 0 ]; then
        error "Falha na etapa: ${message}"
        echo
        tail -n 40 "$LOG_FILE" || true
        echo
        error "Log completo: ${LOG_FILE}"
        return "$status"
    fi

    log_message "SUCESSO: ${message}"
}

cleanup_spinner() {
    if [ -n "${SPINNER_PID:-}" ]; then
        kill "$SPINNER_PID" >/dev/null 2>&1 || true
        wait "$SPINNER_PID" >/dev/null 2>&1 || true
        SPINNER_PID=""
    fi
}

on_error() {
    local exit_code=$?
    local line_number="${1:-desconhecida}"

    cleanup_spinner
    echo
    error "A instalação do Velix não foi concluída."
    error "Linha aproximada: ${line_number}"
    error "Código de saída: ${exit_code}"
    echo
    echo "Consulte o log completo:"
    echo "  tail -n 100 ${LOG_FILE}"
    echo

    if command -v docker >/dev/null 2>&1; then
        docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}' 2>/dev/null || true

        # "Restarting (1)" na tabela acima não diz nada sobre a causa; o log do
        # container que morreu diz. Sem isso, toda falha de start vira uma ida
        # e volta manual ao `docker logs`.
        local container
        for container in velix-api velix-web velix-postgres; do
            if docker inspect "$container" >/dev/null 2>&1; then
                if [ "$(docker inspect -f '{{.State.Status}}' "$container" 2>/dev/null)" != "running" ] ||
                   ! container_healthy "$container"; then
                    echo
                    echo "── Últimas linhas de ${container} ──"
                    docker logs --tail 40 "$container" 2>&1 | tee -a "$LOG_FILE" || true
                fi
            fi
        done
    fi

    exit "$exit_code"
}

trap 'on_error $LINENO' ERR
trap cleanup_spinner EXIT INT TERM

# `[ -e /dev/tty ]` só confere se o NÓ do dispositivo existe no sistema de
# arquivos — que é o caso em praticamente qualquer Linux, com ou sem terminal
# controlador. Um processo sem terminal (systemd de primeiro boot, `ssh host
# comando` sem alocar pty, cron) passa nesse teste e só descobre que não tem
# tty de verdade quando o `read ... </dev/tty` já tentou abrir o arquivo e
# falhou com "No such device or address" (ENXIO) — a essa altura o script já
# tinha decidido seguir pelo fluxo interativo e quebra no meio dele. Testado
# uma vez só (é fixo durante toda a execução) tentando de fato abrir o
# arquivo, não só checar se ele existe.
if { true >/dev/tty; } 2>/dev/null; then
    HAS_TTY="true"
else
    HAS_TTY="false"
fi

ask() {
    local prompt="$1"
    local default_value="${2:-}"
    local answer=""

    if [ "$HAS_TTY" = "false" ]; then
        echo "$default_value"
        return
    fi

    if [ -n "$default_value" ]; then
        read -r -p "$(echo -e "${CYAN}?${NC} ${prompt} [${default_value}]: ")" answer </dev/tty
        echo "${answer:-$default_value}"
    else
        read -r -p "$(echo -e "${CYAN}?${NC} ${prompt}: ")" answer </dev/tty
        echo "$answer"
    fi
}

ask_secret() {
    local prompt="$1"
    local answer=""

    if [ "$HAS_TTY" = "false" ]; then
        echo ""
        return
    fi

    read -r -s -p "$(echo -e "${CYAN}?${NC} ${prompt}: ")" answer </dev/tty
    echo >/dev/tty
    echo "$answer"
}

ask_yes_no() {
    local prompt="$1"
    local default_value="${2:-n}"
    local answer=""

    if [ "$HAS_TTY" = "false" ]; then
        [ "$default_value" = "s" ]
        return
    fi

    if [ "$default_value" = "s" ]; then
        read -r -p "$(echo -e "${CYAN}?${NC} ${prompt} [S/n]: ")" answer </dev/tty
        answer="${answer:-s}"
    else
        read -r -p "$(echo -e "${CYAN}?${NC} ${prompt} [s/N]: ")" answer </dev/tty
        answer="${answer:-n}"
    fi

    case "${answer,,}" in
        s|sim|y|yes) return 0 ;;
        *) return 1 ;;
    esac
}

show_banner() {
    clear 2>/dev/null || true
    echo -e "${PURPLE}${BOLD}"
    cat <<'EOF'
██╗   ██╗███████╗██╗     ██╗██╗  ██╗
██║   ██║██╔════╝██║     ██║╚██╗██╔╝
██║   ██║█████╗  ██║     ██║ ╚███╔╝
╚██╗ ██╔╝██╔══╝  ██║     ██║ ██╔██╗
 ╚████╔╝ ███████╗███████╗██║██╔╝ ██╗
  ╚═══╝  ╚══════╝╚══════╝╚═╝╚═╝  ╚═╝
EOF
    echo -e "${NC}"
    echo -e "${PURPLE}${BOLD}Plataforma de infraestrutura, aplicações e automação${NC}"
    echo
    echo -e "${GRAY}Instalador oficial do Velix ${VELIX_VERSION}${NC}"
    echo
}

require_root() {
    [ "$(id -u)" -eq 0 ] || fatal "Execute o instalador como root ou utilizando sudo."
}

detect_system() {
    [ -f /etc/os-release ] || fatal "Não foi possível identificar o sistema operacional."
    # shellcheck disable=SC1091
    source /etc/os-release

    case "${ID:-}" in
        ubuntu|debian) success "Sistema detectado: ${PRETTY_NAME}" ;;
        *)
            warning "Sistema detectado: ${PRETTY_NAME:-desconhecido}"
            warning "O instalador foi desenvolvido para Ubuntu e Debian."
            ;;
    esac
}

validate_email() {
    [[ "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]
}

validate_domain() {
    [[ "$1" =~ ^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$ ]]
}

validate_port() {
    [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

validate_password() {
    [ "${#1}" -ge 8 ]
}

# COMPOSE_PARALLEL_LIMIT=1 (build/up serializados) existe pra não estourar RAM
# em VMs pequenas — mas em servidor com folga, buildar api e web em série
# dobra à toa o tempo de cada atualização. 4 GB é uma margem confortável pra
# dois builds Node/webpack simultâneos sem começar a trocar pra swap; abaixo
# disso mantém o comportamento serial de sempre.
compose_parallel_limit() {
    local memory_mb
    memory_mb="$(awk '/MemTotal/ {print int($2 / 1024)}' /proc/meminfo)"
    if [ "$memory_mb" -ge 4096 ]; then
        echo 2
    else
        echo 1
    fi
}

check_hardware() {
    section "Verificando servidor"

    local memory_mb cpu_count disk_available_mb
    memory_mb="$(awk '/MemTotal/ {print int($2 / 1024)}' /proc/meminfo)"
    cpu_count="$(nproc)"
    disk_available_mb="$(df -Pm / | awk 'NR==2 {print $4}')"

    echo "  CPU:             ${cpu_count} núcleo(s)"
    echo "  Memória:         ${memory_mb} MB"
    echo "  Disco livre:     ${disk_available_mb} MB"
    echo

    [ "$memory_mb" -ge "$MIN_MEMORY_MB" ] || warning "Recomendado pelo menos 2 GB de memória RAM."
    [ "$disk_available_mb" -ge 5000 ] || warning "Recomendado pelo menos 5 GB de espaço livre."
}

ensure_swap() {
    local memory_mb swap_mb
    memory_mb="$(awk '/MemTotal/ {print int($2 / 1024)}' /proc/meminfo)"
    swap_mb="$(awk '/SwapTotal/ {print int($2 / 1024)}' /proc/meminfo)"

    if [ "$memory_mb" -ge "$MIN_MEMORY_MB" ] || [ "$swap_mb" -ge 2048 ]; then
        return
    fi

    section "Otimizando memória"

    warning "Pouca RAM detectada. Será criado swap de ${SWAP_SIZE_GB} GB para evitar falhas no build."

    if [ ! -f /swapfile ]; then
        if ! fallocate -l "${SWAP_SIZE_GB}G" /swapfile >>"$LOG_FILE" 2>&1; then
            run_step "Criando arquivo de swap" dd if=/dev/zero of=/swapfile bs=1M count="$((SWAP_SIZE_GB * 1024))" status=none
        fi
    fi

    run_step "Protegendo arquivo de swap" chmod 600 /swapfile

    if ! file /swapfile 2>/dev/null | grep -q 'swap file'; then
        run_step "Formatando swap" mkswap /swapfile
    fi

    if ! swapon --show=NAME --noheadings | grep -qx '/swapfile'; then
        run_step "Ativando swap" swapon /swapfile
    fi

    if ! grep -qE '^/swapfile[[:space:]]' /etc/fstab; then
        echo '/swapfile none swap sw 0 0' >>/etc/fstab
    fi

    sysctl vm.swappiness=20 >>"$LOG_FILE" 2>&1 || true
    cat >/etc/sysctl.d/99-velix-memory.conf <<'EOF'
vm.swappiness=20
vm.vfs_cache_pressure=50
EOF

    success "Swap ativo: $(free -h | awk '/Swap:/ {print $2}')"
}

install_dependencies() {
    section "Preparando o servidor"
    export DEBIAN_FRONTEND=noninteractive

    run_step "Atualizando lista de pacotes" apt-get update -y
    run_step "Instalando dependências" apt-get install -y \
        ca-certificates curl dnsutils git gnupg jq lsb-release openssl \
        rsync iptables fail2ban iproute2 util-linux openssh-client
}

detect_public_ip() {
    section "Detectando rede"
    start_spinner "Detectando endereço IP público"

    set +e
    SERVER_IP="$(curl -4 -fsSL --connect-timeout 8 https://api.ipify.org 2>>"$LOG_FILE")"
    [ -n "$SERVER_IP" ] || SERVER_IP="$(curl -4 -fsSL --connect-timeout 8 https://ifconfig.me 2>>"$LOG_FILE")"
    [ -n "$SERVER_IP" ] || SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
    set -e

    if [ -n "$SERVER_IP" ]; then
        stop_spinner 0
        success "Endereço detectado: ${SERVER_IP}"
    else
        stop_spinner 1
        SERVER_IP="127.0.0.1"
        warning "Não foi possível detectar o IP automaticamente."
    fi
}

# Atualizar não é reinstalar: se já existe um .env completo no diretório de
# instalação, todas as respostas já foram dadas uma vez e estão gravadas lá.
# Perguntar de novo (diretório, e-mail, senha, domínio, porta) só cria chance de
# o usuário digitar algo diferente e reconfigurar o que estava funcionando.
existing_installation() {
    local env_file="${INSTALL_DIR}/.env"
    [ -f "$env_file" ] || return 1
    [ -n "$(get_env_value WEB_ORIGIN "$env_file")" ] || return 1
    [ -n "$(get_env_value VELIX_ADMIN_EMAIL "$env_file")" ] || return 1
}

load_existing_configuration() {
    section "Atualizando instalação existente"

    ENV_FILE="${INSTALL_DIR}/.env"
    OVERRIDE_FILE="${INSTALL_DIR}/docker-compose.override.yml"

    ADMIN_EMAIL="$(get_env_value VELIX_ADMIN_EMAIL "$ENV_FILE")"
    ADMIN_PASSWORD="$(get_env_value VELIX_ADMIN_PASSWORD "$ENV_FILE")"
    VELIX_DOMAIN="$(get_env_value VELIX_DOMAIN "$ENV_FILE")"
    ACME_EMAIL="$(get_env_value TRAEFIK_ACME_EMAIL "$ENV_FILE")"
    PANEL_PORT="$(get_env_value VELIX_HTTP_PORT "$ENV_FILE")"
    WEB_ORIGIN="$(get_env_value WEB_ORIGIN "$ENV_FILE")"

    [ -n "$PANEL_PORT" ] || PANEL_PORT="$DEFAULT_PANEL_PORT"
    [ -n "$VELIX_DOMAIN" ] && USE_DOMAIN="true" || USE_DOMAIN="false"

    echo "  Diretório:       ${INSTALL_DIR}"
    echo "  Administrador:   ${ADMIN_EMAIL}"
    echo "  URL:             ${WEB_ORIGIN}"
    if [ "$USE_DOMAIN" = "true" ]; then
        echo "  Proxy:           Traefik (SSL Let's Encrypt)"
    else
        echo "  Porta:           ${PANEL_PORT}"
    fi
    echo
    success "Configuração existente reaproveitada — nenhuma pergunta necessária"
    echo -e "${GRAY}  Para reconfigurar do zero, remova ${ENV_FILE} e rode novamente.${NC}"
}

collect_configuration() {
    section "Configuração inicial"

    INSTALL_DIR="$(ask "Diretório de instalação" "$INSTALL_DIR")"
    ENV_FILE="${INSTALL_DIR}/.env"
    OVERRIDE_FILE="${INSTALL_DIR}/docker-compose.override.yml"

    # Sem /dev/tty (ex.: disparado por um serviço systemd de primeiro boot,
    # como o instalador da ISO faz) `ask`/`ask_secret`/`ask_yes_no` já
    # devolvem o valor padrão sem perguntar nada — mas os laços `while true`
    # abaixo continuam rodando pra sempre quando o padrão não passa na
    # validação (ex.: domínio vazio nunca valida), porque cada volta pede de
    # novo e recebe a mesma string vazia de novo. Em vez de reescrever esse
    # fluxo interativo, aqui é o único ponto que muda: sem tty, usa as env
    # vars abaixo (mesmo padrão de VELIX_LICENSE_KEY/VELIX_ADMIN_URL) e falha
    # rápido com `fatal` em vez de girar em loop.
    if [ "$HAS_TTY" = "false" ]; then
        ADMIN_EMAIL="${VELIX_ADMIN_EMAIL:-$DEFAULT_ADMIN_EMAIL}"
        validate_email "$ADMIN_EMAIL" || fatal "VELIX_ADMIN_EMAIL inválido: ${ADMIN_EMAIL}"

        if [ -n "${VELIX_ADMIN_PASSWORD:-}" ]; then
            ADMIN_PASSWORD="$VELIX_ADMIN_PASSWORD"
            validate_password "$ADMIN_PASSWORD" || fatal "VELIX_ADMIN_PASSWORD precisa ter pelo menos 8 caracteres."
        else
            ADMIN_PASSWORD="$(openssl rand -base64 48 | tr -d '/+=' | cut -c1-20)"
            GENERATED_ADMIN_PASSWORD="true"
        fi

        if [ -n "${VELIX_DOMAIN:-}" ]; then
            USE_DOMAIN="true"
            VELIX_DOMAIN="$(echo "$VELIX_DOMAIN" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#/$##')"
            validate_domain "$VELIX_DOMAIN" || fatal "VELIX_DOMAIN inválido: ${VELIX_DOMAIN}"
            ACME_EMAIL="${VELIX_ACME_EMAIL:-$ADMIN_EMAIL}"
            validate_email "$ACME_EMAIL" || fatal "VELIX_ACME_EMAIL inválido: ${ACME_EMAIL}"
            WEB_ORIGIN="https://${VELIX_DOMAIN}"
            PANEL_PORT="3000"
        else
            USE_DOMAIN="false"
            PANEL_PORT="${VELIX_PANEL_PORT:-$DEFAULT_PANEL_PORT}"
            validate_port "$PANEL_PORT" || fatal "VELIX_PANEL_PORT inválido: ${PANEL_PORT}"
            WEB_ORIGIN="http://${SERVER_IP}:${PANEL_PORT}"
            VELIX_DOMAIN=""
            ACME_EMAIL=""
        fi

        section "Resumo"
        echo "  Diretório:       ${INSTALL_DIR}"
        echo "  Servidor:        ${SERVER_IP}"
        echo "  Administrador:   ${ADMIN_EMAIL}"
        echo "  URL:             ${WEB_ORIGIN}"
        if [ "$USE_DOMAIN" = "true" ]; then
            echo "  Proxy:           Traefik"
            echo "  SSL:             Let's Encrypt"
        else
            echo "  Porta:           ${PANEL_PORT}"
        fi
        return
    fi

    while true; do
        ADMIN_EMAIL="$(ask "E-mail do administrador" "$DEFAULT_ADMIN_EMAIL")"
        validate_email "$ADMIN_EMAIL" && break
        warning "Informe um endereço de e-mail válido."
    done

    while true; do
        ADMIN_PASSWORD="$(ask_secret "Senha do administrador, deixe vazio para gerar")"

        if [ -z "$ADMIN_PASSWORD" ]; then
            ADMIN_PASSWORD="$(openssl rand -base64 48 | tr -d '/+=' | cut -c1-20)"
            GENERATED_ADMIN_PASSWORD="true"
            break
        fi

        validate_password "$ADMIN_PASSWORD" && break
        warning "A senha precisa ter pelo menos 8 caracteres."
    done

    if ask_yes_no "Deseja configurar um domínio com SSL automático?" "s"; then
        USE_DOMAIN="true"

        while true; do
            VELIX_DOMAIN="$(ask "Domínio do painel, sem http ou https" "")"
            VELIX_DOMAIN="$(echo "$VELIX_DOMAIN" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#/$##')"
            validate_domain "$VELIX_DOMAIN" && break
            warning "Domínio inválido. Exemplo: velix.example.com"
        done

        while true; do
            ACME_EMAIL="$(ask "E-mail para o certificado SSL" "$ADMIN_EMAIL")"
            validate_email "$ACME_EMAIL" && break
            warning "Informe um endereço de e-mail válido."
        done

        WEB_ORIGIN="https://${VELIX_DOMAIN}"
        PANEL_PORT="3000"
    else
        USE_DOMAIN="false"

        while true; do
            PANEL_PORT="$(ask "Porta de acesso ao painel" "$DEFAULT_PANEL_PORT")"
            validate_port "$PANEL_PORT" && break
            warning "Informe uma porta entre 1 e 65535."
        done

        WEB_ORIGIN="http://${SERVER_IP}:${PANEL_PORT}"
        VELIX_DOMAIN=""
        ACME_EMAIL=""
    fi

    section "Resumo"
    echo "  Diretório:       ${INSTALL_DIR}"
    echo "  Servidor:        ${SERVER_IP}"
    echo "  Administrador:   ${ADMIN_EMAIL}"
    echo "  URL:             ${WEB_ORIGIN}"

    if [ "$USE_DOMAIN" = "true" ]; then
        echo "  Proxy:           Traefik"
        echo "  SSL:             Let's Encrypt"
    else
        echo "  Porta:           ${PANEL_PORT}"
    fi

    echo
    ask_yes_no "Confirma a instalação?" "s" || fatal "Instalação cancelada."
}

install_docker() {
    section "Configurando Docker"

    if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
        success "Docker já está instalado"
        success "$(docker compose version)"
        systemctl enable --now docker >>"$LOG_FILE" 2>&1 || true
        return
    fi

    run_step "Preparando repositório do Docker" install -m 0755 -d /etc/apt/keyrings

    # shellcheck disable=SC1091
    source /etc/os-release
    local os_id="${ID}"
    local codename="${VERSION_CODENAME}"

    run_shell_step "Importando chave do Docker" \
        "curl -fsSL https://download.docker.com/linux/${os_id}/gpg -o /etc/apt/keyrings/docker.asc"

    chmod a+r /etc/apt/keyrings/docker.asc

    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${os_id} ${codename} stable" \
        >/etc/apt/sources.list.d/docker.list

    run_step "Atualizando repositórios do Docker" apt-get update -y
    run_step "Instalando Docker Engine" apt-get install -y \
        docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    run_step "Ativando serviço Docker" systemctl enable --now docker
    success "$(docker compose version)"
}

# Traefik 3.3.x negocia a API do Docker na versão 1.24, que engines recentes
# (Docker 29+) já não aceitam ("client version 1.24 is too old"). A imagem
# traefik:v3.7 usada em generate_compose_override() corrige isso, mas só se o
# Docker instalado também for recente o bastante — checa os dois lados aqui,
# antes de subir os containers, em vez de deixar falhar num healthcheck confuso.
version_ge() {
    [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]
}

check_traefik_compatibility() {
    section "Verificando compatibilidade Docker/Traefik"

    local docker_version docker_api_version
    # `|| true`: se o daemon não responder, `docker version` sai com status
    # != 0 e a própria atribuição derrubaria o script aqui (set -e), antes de
    # chegar no `fatal` de baixo — que existe exatamente pra dar uma mensagem
    # legível nesse caso, em vez de um erro genérico de linha do bash.
    docker_version="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
    docker_api_version="$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null || true)"

    [ -n "$docker_version" ] || fatal "Não foi possível obter a versão do Docker (o daemon está rodando?)."

    version_ge "$docker_version" "$MIN_DOCKER_VERSION" \
        || fatal "Docker ${docker_version} é muito antigo (mínimo: ${MIN_DOCKER_VERSION}). Atualize o Docker Engine antes de continuar."

    version_ge "$docker_api_version" "$MIN_DOCKER_API_VERSION" \
        || fatal "API do Docker ${docker_api_version} é muito antiga (mínimo: ${MIN_DOCKER_API_VERSION}). Atualize o Docker Engine antes de continuar."

    success "Docker ${docker_version} (API ${docker_api_version}) compatível com Traefik v3.7"

    docker compose version >/dev/null 2>&1 || fatal "Docker Compose não foi instalado corretamente."
    success "$(docker --version)"
    success "$(docker compose version)"
}

is_velix_source_directory() {
    local directory="$1"
    [ -f "${directory}/docker-compose.yml" ] &&
    [ -d "${directory}/apps/api" ] &&
    [ -d "${directory}/apps/web" ]
}

copy_local_source() {
    mkdir -p "$INSTALL_DIR"

    # .git vai junto de propósito (era excluído): sem um checkout de verdade em
    # INSTALL_DIR, o botão "Atualizar" do painel não teria de onde puxar código.
    run_step "Copiando arquivos do Velix" rsync -a --delete \
        --exclude='.env' \
        --exclude='.env.backup.*' \
        --exclude='docker-compose.override.yml' \
        --exclude='node_modules/' \
        --exclude='.next/' \
        --exclude='dist/' \
        "${SCRIPT_DIR}/" "${INSTALL_DIR}/"
}

# Mesma lógica do velix-self-update: o diretório de instalação é uma cópia do
# repositório, não um espaço de edição. `pull --ff-only` transformava qualquer
# divergência (histórico reescrito, arquivo mexido no servidor) em falha; aqui
# ela é descartada. Arquivos não rastreados — .env, override, volumes — não são
# tocados por `reset --hard`.
update_existing_repository() {
    local branch
    branch="$(git -C "$INSTALL_DIR" symbolic-ref --short HEAD 2>/dev/null || echo main)"

    run_step "Buscando atualizações do repositório" git -C "$INSTALL_DIR" fetch --prune origin
    run_step "Aplicando versão do repositório" git -C "$INSTALL_DIR" reset --hard "origin/${branch}"
}

clone_repository() {
    run_step "Baixando repositório do Velix" git clone "$REPO_URL" "$INSTALL_DIR"
}

prepare_source() {
    section "Preparando arquivos do Velix"

    if [ "$SCRIPT_DIR" = "$INSTALL_DIR" ]; then
        success "Instalador executado no diretório final"
    elif is_velix_source_directory "$SCRIPT_DIR"; then
        copy_local_source
    elif [ -d "${INSTALL_DIR}/.git" ]; then
        update_existing_repository
    elif is_velix_source_directory "$INSTALL_DIR"; then
        success "Instalação existente encontrada em ${INSTALL_DIR}"
    elif [ -e "$INSTALL_DIR" ] && [ "$(find "$INSTALL_DIR" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l)" -gt 0 ]; then
        fatal "O diretório ${INSTALL_DIR} não está vazio."
    else
        clone_repository
    fi

    is_velix_source_directory "$INSTALL_DIR" || fatal "Os arquivos necessários do Velix não foram encontrados."

    ENV_FILE="${INSTALL_DIR}/.env"
    OVERRIDE_FILE="${INSTALL_DIR}/docker-compose.override.yml"
    success "Arquivos preparados em ${INSTALL_DIR}"
}

get_env_value() {
    local key="$1"
    local file="$2"
    awk -F= -v key="$key" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$file" 2>/dev/null || true
}

write_env_file() {
    local postgres_password="$1"
    local jwt_secret="$2"
    local credential_secret="$3"
    local cf_dns_api_token="$4"
    local firebase_service_account_json="$5"
    local velix_admin_url="$6"
    local velix_license_key="$7"
    local velix_local_server_id="$8"

    cat >"$ENV_FILE" <<EOF
POSTGRES_PASSWORD=${postgres_password}
JWT_SECRET=${jwt_secret}
VELIX_CREDENTIAL_SECRET=${credential_secret}
# Gravado pela API (não pelo instalador) quando uma conta Cloudflare é
# conectada e este servidor usa o Traefik compartilhado com o painel — ver
# TraefikService.syncSharedProxyCloudflareToken. Preservado abaixo em
# generate_environment() pelo mesmo motivo que os segredos acima: este arquivo
# é reescrito do zero a cada instalação/atualização, e sem preservar, toda
# atualização apagaria o token e o SSL das aplicações voltaria a quebrar.
CF_DNS_API_TOKEN=${cf_dns_api_token}
# Chave de conta de serviço do Firebase (JSON numa linha só — sem quebras de
# linha reais, só \n escapado dentro do campo private_key) que habilita push
# notification (ver PushService.getSender()). Valor padrão vem da URL em
# DEFAULT_FIREBASE_CONFIG_URL no topo deste script — só é diferente disso se
# alguém sobrescrever à mão no .env pra usar outro projeto Firebase.
# Preservada pelo mesmo motivo do CF_DNS_API_TOKEN acima: sem isso, toda
# atualização voltaria a gravar o padrão por cima de uma troca manual.
FIREBASE_SERVICE_ACCOUNT_JSON=${firebase_service_account_json}
WEB_ORIGIN=${WEB_ORIGIN}
NEXT_PUBLIC_APP_URL=${WEB_ORIGIN}
VELIX_ADMIN_EMAIL=${ADMIN_EMAIL}
VELIX_ADMIN_PASSWORD=${ADMIN_PASSWORD}
VELIX_DOMAIN=${VELIX_DOMAIN}
VELIX_HTTP_PORT=${PANEL_PORT}
TRAEFIK_ACME_EMAIL=${ACME_EMAIL}
VELIX_UPDATED_BY=${VELIX_UPDATED_BY}
VELIX_INSTALL_DIR=${INSTALL_DIR}
VELIX_LOCAL_SERVER=true
VELIX_LOCAL_NAME=${VELIX_LOCAL_NAME}
VELIX_LOCAL_SSH_USER=root
VELIX_LOCAL_SSH_PORT=${VELIX_LOCAL_SSH_PORT}
VELIX_LOCAL_KEY_FILE=/host/velix/.velix-local-key
VELIX_LOCAL_PUBLIC_IP=${SERVER_IP}
# Id do servidor deste nó no cadastro do painel — gravado pela API na primeira
# subida e reescrito na cópia do painel reserva (cluster). Preservado aqui pelo
# mesmo motivo dos segredos acima.
VELIX_LOCAL_SERVER_ID=${velix_local_server_id}
# Preenchidos só quando esta instalação foi feita a partir do instalador do
# velix-admin (curl ... | VELIX_LICENSE_KEY=xxx bash) — habilitam o
# LicenseCheckinService (apps/api/src/license) a reportar versão e status
# pra central de licenças. Vazios, o serviço nem tenta chamar rede nenhuma.
VELIX_ADMIN_URL=${velix_admin_url}
VELIX_LICENSE_KEY=${velix_license_key}
EOF
}

generate_environment() {
    section "Gerando configurações"

    # Quem está rodando o instalador — a API grava isso no histórico de
    # atualizações. SUDO_USER é o usuário real por trás do sudo; sem sudo (root
    # direto) sobra o próprio usuário efetivo.
    # Respeita um valor já definido no ambiente: é assim que o velix-self-update
    # informa quem clicou no botão do painel, em vez do root do systemd.
    VELIX_UPDATED_BY="${VELIX_UPDATED_BY:-${SUDO_USER:-$(id -un)}@$(hostname -s 2>/dev/null || echo servidor)}"
    VELIX_LOCAL_NAME="$(hostname -s 2>/dev/null || echo "Este servidor")"

    local postgres_password=""
    local jwt_secret=""
    local credential_secret=""
    local cf_dns_api_token=""
    local firebase_service_account_json=""
    local velix_admin_url=""
    local velix_license_key=""
    local velix_local_server_id=""

    if [ -f "$ENV_FILE" ]; then
        local backup_file="${ENV_FILE}.backup.$(date +%Y%m%d-%H%M%S)"
        cp "$ENV_FILE" "$backup_file"

        postgres_password="$(get_env_value POSTGRES_PASSWORD "$ENV_FILE")"
        jwt_secret="$(get_env_value JWT_SECRET "$ENV_FILE")"
        credential_secret="$(get_env_value VELIX_CREDENTIAL_SECRET "$ENV_FILE")"
        cf_dns_api_token="$(get_env_value CF_DNS_API_TOKEN "$ENV_FILE")"
        firebase_service_account_json="$(get_env_value FIREBASE_SERVICE_ACCOUNT_JSON "$ENV_FILE")"
        velix_admin_url="$(get_env_value VELIX_ADMIN_URL "$ENV_FILE")"
        velix_license_key="$(get_env_value VELIX_LICENSE_KEY "$ENV_FILE")"
        velix_local_server_id="$(get_env_value VELIX_LOCAL_SERVER_ID "$ENV_FILE")"

        warning "Configuração anterior encontrada"
        success "Backup criado em ${backup_file}"
    fi

    # Só vêm do ambiente (bootstrap do velix-admin) na primeira instalação —
    # depois disso, sempre preservados a partir do .env acima, igual aos
    # outros segredos: uma atualização nunca deve apagar a licença já ligada.
    [ -n "$velix_admin_url" ] || velix_admin_url="${VELIX_ADMIN_URL:-}"
    [ -n "$velix_license_key" ] || velix_license_key="${VELIX_LICENSE_KEY:-}"

    if [ -z "$postgres_password" ]; then
        postgres_password="$(openssl rand -hex 32)"
    fi

    if [ -z "$jwt_secret" ]; then
        jwt_secret="$(openssl rand -hex 48)"
    fi

    if [ -z "$credential_secret" ]; then
        credential_secret="$(openssl rand -hex 48)"
    fi

    # Sem valor padrão gerado aqui, de propósito: um token do Cloudflare não é
    # algo que o instalador tem como criar sozinho. Fica vazio até a API gravá-lo.

    # Aqui sim tem valor padrão — ver o comentário em cima de
    # DEFAULT_FIREBASE_CONFIG_URL pra entender a troca consciente que isso
    # representa (chave compartilhada entre instalações). Busca externa, não
    # falha a instalação se o download não rolar (rede restrita, URL fora do ar).
    #
    # `tr -d '\n'` colapsa pra uma linha só antes de gravar no .env, não
    # importa como o gist estiver formatado — `write_env_file` grava esse
    # valor direto (sem aspas) numa linha `FIREBASE_SERVICE_ACCOUNT_JSON=...`,
    # e um JSON com quebras de linha reais vira várias linhas soltas no .env,
    # que o `docker compose --env-file` não sabe interpretar (cada linha dele
    # é lida como uma variável nova) — quebrando o "docker compose config" de
    # toda instalação nova, não só o Firebase. JSON não liga pra espaço/quebra
    # entre tokens, então remover as quebras não muda o conteúdo; os `\n`
    # dentro da `private_key` já vêm escapados (`\` + `n` literais, não um
    # byte de quebra de linha de verdade) e não são afetados por este `tr`.
    if [ -z "$firebase_service_account_json" ]; then
        firebase_service_account_json="$(curl -fsSL --max-time 10 "$DEFAULT_FIREBASE_CONFIG_URL" 2>/dev/null | tr -d '\n' || true)"
    fi

    write_env_file "$postgres_password" "$jwt_secret" "$credential_secret" "$cf_dns_api_token" "$firebase_service_account_json" "$velix_admin_url" "$velix_license_key" "$velix_local_server_id"
    chmod 600 "$ENV_FILE"
    chown root:root "$ENV_FILE"

    success "Variáveis e segredos gerados"
}

# Datadir do Postgres do painel quando o servidor do painel está replicado
# (ver apps/api/src/replication/panel-postgres.util.ts): o volume
# velix_postgres_data vira bind pra este subvolume btrfs via override.
PANEL_PG_REPL_DIR="/var/lib/velix/repl/@live/velix-postgres/data"

# Descobre ANTES de reescrever o override se o banco do painel mora no
# subvolume replicado. Sem isto, toda atualização reescrevia o override sem o
# bloco velix_postgres_data, o Postgres subia num volume Docker novo e VAZIO e
# o painel voltava como instalação em branco (dados reais parados no btrfs).
detect_panel_pg_bind() {
    PANEL_PG_BIND=""
    if [ -f "$OVERRIDE_FILE" ] && grep -q "@live/velix-postgres/data" "$OVERRIDE_FILE" 2>/dev/null; then
        PANEL_PG_BIND="$(awk '/device:.*@live\/velix-postgres\/data/ {print $2; exit}' "$OVERRIDE_FILE")"
        [ -n "$PANEL_PG_BIND" ] || PANEL_PG_BIND="$PANEL_PG_REPL_DIR"
        return 0
    fi
    # Override já perdido por uma versão antiga, mas o volume Docker não existe
    # e o subvolume tem dados: o banco de verdade está lá.
    if [ -d "$PANEL_PG_REPL_DIR" ] && [ -n "$(ls -A "$PANEL_PG_REPL_DIR" 2>/dev/null)" ] \
        && ! docker volume inspect velix_postgres_data >/dev/null 2>&1; then
        PANEL_PG_BIND="$PANEL_PG_REPL_DIR"
        return 0
    fi
    if [ -d "$PANEL_PG_REPL_DIR" ] && [ -n "$(ls -A "$PANEL_PG_REPL_DIR" 2>/dev/null)" ]; then
        warning "Há um banco do painel no armazenamento replicado (${PANEL_PG_REPL_DIR}), mas o painel usa outro volume. Nada foi alterado — confira antes de reativar a replicação deste servidor."
    fi
}

append_panel_pg_bind() {
    [ -n "$PANEL_PG_BIND" ] || return 0
    local entry="  velix_postgres_data:\n    driver: local\n    driver_opts:\n      type: none\n      o: bind\n      device: ${PANEL_PG_BIND}"
    if grep -q '^volumes:' "$OVERRIDE_FILE"; then
        awk -v ins="$entry" '{ print } /^volumes:[[:space:]]*$/ && !d { print ins; d=1 }' "$OVERRIDE_FILE" >"${OVERRIDE_FILE}.velix-tmp"
        grep -q '^  velix_postgres_data:' "${OVERRIDE_FILE}.velix-tmp" || fatal "Falha ao preservar o banco replicado do painel no override."
        mv "${OVERRIDE_FILE}.velix-tmp" "$OVERRIDE_FILE"
    else
        printf '\nvolumes:\n%b\n' "$entry" >>"$OVERRIDE_FILE"
    fi
    success "Banco do painel mantido no armazenamento replicado"
}

# Páginas de sistema do Velix (container velix-pages, nginx estático): o
# Traefik mostra "Recuperando os serviços" no lugar do "Bad Gateway"/404 cru
# quando o painel ou um projeto está reiniciando ou trocando de servidor. A
# fonte é apps/api/system-pages/ — a mesma que a API grava nos outros
# servidores (ver systemPagesFiles em apps/api/src/traefik/traefik.util.ts).
install_system_pages() {
    local src="${INSTALL_DIR}/apps/api/system-pages" dst="${INSTALL_DIR}/traefik/pages"
    [ -d "$src" ] || { warning "Páginas de sistema não encontradas em ${src}"; return 0; }
    mkdir -p "${dst}/html/_velix" "${dst}/conf" "${INSTALL_DIR}/traefik/dynamic"
    install -m 644 "${src}/docker-compose.yml" "${dst}/docker-compose.yml"
    install -m 644 "${src}/index.html" "${dst}/html/index.html"
    install -m 644 "${src}/default.conf" "${dst}/conf/default.conf"
    install -m 644 "${src}/velix-system-pages.yml" "${INSTALL_DIR}/traefik/dynamic/velix-system-pages.yml"
    # Lista de domínios conhecidos (SHA-256): o vigia do cluster reescreve com
    # todos os domínios; aqui só garante o do painel numa instalação nova.
    if [ ! -s "${dst}/html/_velix/known-hosts.txt" ] && [ -n "${VELIX_DOMAIN:-}" ]; then
        printf '%s' "$VELIX_DOMAIN" | tr 'A-Z' 'a-z' | sha256sum | cut -d' ' -f1 >"${dst}/html/_velix/known-hosts.txt"
        chmod 644 "${dst}/html/_velix/known-hosts.txt"
    fi
}

start_system_pages() {
    [ -f "${INSTALL_DIR}/traefik/pages/docker-compose.yml" ] || return 0
    # Projeto próprio SEMPRE (-p velix-pages): este script exporta
    # COMPOSE_PROJECT_NAME=velix-system, e o compose das páginas herdava o nome
    # do painel — com --remove-orphans, apagava Traefik, api, web e postgres
    # como "sobras" (NS1 fora por ~5 min na atualização pra 1.40.50). Container
    # criado assim antes fica com o projeto errado: sai e é recriado.
    local proj
    proj="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' velix-pages 2>/dev/null || true)"
    [ -n "$proj" ] && [ "$proj" != "velix-pages" ] && docker rm -f velix-pages >>"$LOG_FILE" 2>&1
    if (cd "${INSTALL_DIR}/traefik/pages" && docker compose -p velix-pages up -d --remove-orphans >>"$LOG_FILE" 2>&1); then
        docker exec velix-pages nginx -s reload >/dev/null 2>&1 || true
        success "Página de recuperação dos serviços ativa"
    else
        warning "Não foi possível subir a página de recuperação (velix-pages) — o painel funciona normalmente sem ela"
    fi
}

generate_compose_override() {
    section "Configurando acesso ao painel"

    detect_panel_pg_bind

    if [ "$USE_DOMAIN" = "true" ]; then
        # O Traefik do Velix passa a ser também o proxy das aplicações do painel.
        # O diretório precisa existir antes do container subir (bind mount de
        # caminho inexistente vira um diretório vazio de propriedade do root, e
        # o Traefik acusa provedor de arquivo inválido), e a rede precisa existir
        # porque o compose a declara como externa.
        mkdir -p "${INSTALL_DIR}/traefik/dynamic"
        docker network create velix-proxy >/dev/null 2>&1 || true

        # Marca que este Traefik atende o painel: é o que a API usa pra saber
        # que não precisa instalar outro neste servidor (ver TraefikService).
        touch "${INSTALL_DIR}/traefik/.velix-shared-proxy"

        # Antes do override: a rota do painel abaixo usa o middleware de erro
        # definido em velix-system-pages.yml.
        install_system_pages
    fi

    if [ "$USE_DOMAIN" = "true" ]; then
        cat >"$OVERRIDE_FILE" <<'YAML'
services:
  web:
    labels:
      - "traefik.enable=true"
      - "traefik.docker.network=velix_proxy"
      - "traefik.http.routers.velix-http.rule=Host(`${VELIX_DOMAIN}`)"
      - "traefik.http.routers.velix-http.entrypoints=web"
      - "traefik.http.routers.velix-http.middlewares=velix-force-https"
      - "traefik.http.middlewares.velix-force-https.redirectscheme.scheme=https"
      - "traefik.http.middlewares.velix-force-https.redirectscheme.permanent=true"
      - "traefik.http.routers.velix.rule=Host(`${VELIX_DOMAIN}`)"
      - "traefik.http.routers.velix.entrypoints=websecure"
      - "traefik.http.routers.velix.tls=true"
      - "traefik.http.routers.velix.tls.certresolver=letsencrypt"
      - "traefik.http.routers.velix.middlewares=velix-panel-error-fallback@file"
      - "traefik.http.services.velix.loadbalancer.server.port=3000"

  traefik:
    image: traefik:v3.7
    container_name: velix-traefik
    restart: unless-stopped
    command:
      - "--api.dashboard=false"
      - "--api.insecure=false"
      - "--providers.docker=true"
      - "--providers.docker.exposedbydefault=false"
      # Provedor de arquivo: é o que permite o painel publicar aplicações com
      # domínio NESTE servidor. Sem ele, o Traefik do Velix leria só labels do
      # Docker, e as rotas que o painel escreve em arquivo seriam ignoradas —
      # obrigando a instalar um segundo Traefik que colidiria nas portas 80/443.
      - "--providers.file.directory=/etc/traefik/dynamic"
      - "--providers.file.watch=true"
      - "--entrypoints.web.address=:80"
      - "--entrypoints.websecure.address=:443"
      - "--certificatesresolvers.letsencrypt.acme.email=${TRAEFIK_ACME_EMAIL}"
      - "--certificatesresolvers.letsencrypt.acme.storage=/letsencrypt/acme.json"
      - "--certificatesresolvers.letsencrypt.acme.httpchallenge=true"
      - "--certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web"
      # Resolvedor com o nome que as rotas do painel referenciam — mas desafio
      # diferente do "letsencrypt" acima, de propósito. DNS-01 via Cloudflare
      # em vez de HTTP-01: um domínio com o proxy laranja da Cloudflare ligado
      # nunca completa HTTP-01 (o desafio bate no edge da Cloudflare, não neste
      # servidor), e HTTP-01 puro depende da porta 80 estar alcançável de fora
      # sem nenhum intermediário — DNS-01 funciona nos dois casos e é o mesmo
      # método que o Traefik instalado pelo painel já usa em servidores
      # remotos (ver TraefikService.installTraefik). O token só passa a existir
      # de verdade quando uma conta Cloudflare é conectada — a API grava
      # CF_DNS_API_TOKEN neste .env e reinicia só o serviço traefik quando isso
      # acontece (ver TraefikService.syncSharedProxyCloudflareToken). Sem
      # conta conectada, o valor fica vazio e a emissão para apps deste
      # resolvedor simplesmente não completa — sem quebrar o "letsencrypt" do
      # painel, que não depende de nada disso.
      - "--certificatesresolvers.velix-le.acme.email=${TRAEFIK_ACME_EMAIL}"
      - "--certificatesresolvers.velix-le.acme.storage=/letsencrypt/acme-dns.json"
      - "--certificatesresolvers.velix-le.acme.dnschallenge=true"
      - "--certificatesresolvers.velix-le.acme.dnschallenge.provider=cloudflare"
      - "--certificatesresolvers.velix-le.acme.dnschallenge.resolvers=1.1.1.1:53,8.8.8.8:53"
      - "--ping=true"
      - "--log.level=INFO"
      - "--accesslog=true"
    environment:
      - CF_DNS_API_TOKEN=${CF_DNS_API_TOKEN:-}
    # Apps instalados no próprio servidor (UniFi OS Server, fora do Docker):
    # as rotas usam o IP da ponte, mas o nome fica disponível como nos outros nós.
    extra_hosts:
      - "host.docker.internal:host-gateway"
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - velix_letsencrypt:/letsencrypt
      - ${VELIX_INSTALL_DIR:-/opt/velix}/traefik/dynamic:/etc/traefik/dynamic:ro
    networks:
      - velix_proxy
      - velix-proxy
    healthcheck:
      test: ["CMD", "traefik", "healthcheck", "--ping"]
      interval: 10s
      timeout: 5s
      retries: 10
      start_period: 10s

volumes:
  velix_letsencrypt:
    name: velix_letsencrypt

networks:
  # Rede onde as aplicações implantadas pelo painel entram. Criada aqui como
  # externa porque quem a cria primeiro é o motor de implantação; declarar sem
  # `external` faria o compose criar uma segunda rede com nome prefixado.
  velix-proxy:
    name: velix-proxy
    external: true
YAML
        success "Traefik e HTTPS configurados"
    else
        cat >"$OVERRIDE_FILE" <<'YAML'
services:
  web:
    ports:
      - "${VELIX_HTTP_PORT:-3000}:3000"
YAML
        success "Painel configurado na porta ${PANEL_PORT}"
    fi

    append_panel_pg_bind

    chmod 600 "$OVERRIDE_FILE"
    chown root:root "$OVERRIDE_FILE"
}

check_dns() {
    # `return` sem argumento propaga o status do último comando — que aqui é
    # exatamente o teste que acabou de falhar (instalação sem domínio, o
    # caminho mais comum). Sob `set -e`, essa função é chamada crua em
    # main() (sem `if`/`||`), então devolver 1 por engano derrubava a
    # instalação inteira logo depois de gerar a config, com todo domínio
    # próprio funcionando normalmente — só o caso sem domínio quebrava.
    [ "$USE_DOMAIN" = "true" ] || return 0
    # Numa atualização o domínio já respondeu antes; revalidar só rende uma
    # pergunta a mais quando o DNS está atrás de proxy (Cloudflare, por ex.).
    [ "$UPDATE_MODE" = "true" ] && return

    section "Verificando domínio"

    local resolved_ips=""
    resolved_ips="$(dig +short A "$VELIX_DOMAIN" 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || true)"

    if echo "$resolved_ips" | grep -qx "$SERVER_IP"; then
        success "${VELIX_DOMAIN} aponta para ${SERVER_IP}"
        return
    fi

    warning "O domínio ainda não aponta para o IP detectado."
    echo
    echo "Configure o seguinte registro DNS:"
    echo "  Tipo: A"
    echo "  Nome: ${VELIX_DOMAIN}"
    echo "  IP:   ${SERVER_IP}"
    echo

    if [ -n "$resolved_ips" ]; then
        echo "IP encontrado atualmente:"
        echo "$resolved_ips" | sed 's/^/  /'
        echo
    fi

    warning "O Velix poderá iniciar, mas o certificado ficará pendente."
    ask_yes_no "Deseja continuar mesmo assim?" "s" || fatal "Instalação cancelada para correção do DNS."
}

check_required_ports() {
    # Numa atualização a porta está ocupada pelo próprio Velix que está no ar —
    # avisar sobre isso e pedir confirmação seria só ruído.
    [ "$UPDATE_MODE" = "true" ] && return

    section "Verificando portas"

    local ports=()
    [ "$USE_DOMAIN" = "true" ] && ports=(80 443) || ports=("$PANEL_PORT")

    local port
    for port in "${ports[@]}"; do
        if ss -H -lnt "sport = :${port}" 2>/dev/null | grep -q .; then
            warning "A porta ${port} já está sendo utilizada."
            ask_yes_no "Deseja continuar mesmo com a porta ${port} ocupada?" "n" ||
                fatal "Libere a porta ${port} antes de continuar."
        else
            success "Porta ${port} disponível"
        fi
    done
}

# Uma porta por linha, não separadas por espaço: este script roda com
# IFS=$'\n\t' (ver topo), então `for port in $(public_ports)` NÃO quebraria em
# espaços — viraria uma palavra só, "80 443", e o ufw responderia "Bad port".
public_ports() {
    if [ "$USE_DOMAIN" = "true" ]; then
        printf '80\n443\n'
    else
        printf '%s\n' "$PANEL_PORT"
    fi
}

# Mesma lista numa linha só, pra exibir e pra embutir no script de firewall.
public_ports_inline() {
    public_ports | tr '\n' ' '
}

# Portas publicadas por containers entram pelo FORWARD e são NATeadas antes do
# INPUT — ou seja, o UFW não as vê e um "ufw deny" não bloqueia nada que o
# compose exponha. DOCKER-USER é a única chain consultada pelo Docker antes das
# regras dele e preservada entre reinícios do daemon, então é onde a política
# externa dos containers precisa morar. O script é reaplicado a cada boot pelo
# ExecStartPre do velix.service, já que o iptables não persiste sozinho.
write_firewall_script() {
    cat >"$FIREWALL_SCRIPT" <<EOF
#!/usr/bin/env bash
# Gerado pelo install.sh do Velix — reaplicado a cada boot por velix.service.
#
# Para liberar outras portas de containers deste host, adicione-as a PORTS e
# rode: systemctl restart velix
PORTS="$(public_ports_inline)"
EOF

    cat >>"$FIREWALL_SCRIPT" <<'EOF'

set -eu

iptables -w -N DOCKER-USER 2>/dev/null || true
iptables -w -F DOCKER-USER

# Interface de saída padrão: só o tráfego que chega por ela é considerado
# externo. Tráfego entre containers e da rede interna continua livre.
WAN="$(ip route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}')"

iptables -w -A DOCKER-USER -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT

for port in $PORTS; do
    iptables -w -A DOCKER-USER -p tcp --dport "$port" -j ACCEPT
done

if [ -n "$WAN" ]; then
    iptables -w -A DOCKER-USER -i "$WAN" -j DROP
fi

iptables -w -A DOCKER-USER -j RETURN
EOF

    chmod 700 "$FIREWALL_SCRIPT"
}

# Uma única ferramenta: iptables direto, na chain DOCKER-USER. O UFW saiu daqui
# — ele é um frontend do próprio iptables, então manter os dois era escrever nas
# mesmas tabelas por dois caminhos diferentes, com o instalador dependendo do
# estado de um serviço que ele não controla.
#
# O que este instalador NÃO gerencia é a chain INPUT (tráfego para o host, não
# para os containers). É de propósito: só o dono da máquina sabe o que mais ela
# serve — SSH numa porta trocada, SMTP, DNS, um serviço legado — e uma política
# padrão DROP escrita às cegas aqui derrubaria isso junto, sem aviso e sem
# retorno fácil num servidor remoto. Regras de host continuam por sua conta;
# o fail2ban configurado logo abaixo também escreve na INPUT e segue valendo.
configure_firewall() {
    section "Configurando firewall"

    write_firewall_script
    run_step "Aplicando regras de iptables aos containers" "$FIREWALL_SCRIPT"
    success "Portas liberadas nos containers: $(public_ports_inline)"
    echo -e "${GRAY}  Regras em DOCKER-USER, reaplicadas a cada boot pelo velix.service.${NC}"
    echo -e "${GRAY}  Tráfego para o próprio host (SSH, e-mail, etc.) não é alterado.${NC}"
}

# Permite instalar aplicações no próprio servidor onde o Velix roda, sem
# cadastrar nada à mão.
#
# O painel fala com qualquer servidor por SSH — inclusive com este. Em vez de
# criar um "modo local" paralelo em cada operação (deploy, Traefik, banco,
# terminal), o que dobraria o código e obrigaria a escrever todo recurso novo
# duas vezes, geramos um par de chaves e autorizamos a pública no próprio host.
# A API então trata a máquina local como mais um servidor gerenciado.
#
# Isso dá à API acesso SSH ao host. É o mesmo poder que ela já tem sobre
# qualquer servidor cadastrado, agora apontado pra si mesma — a diferença é que
# aqui a decisão é explícita. Pra desativar: remova VELIX_LOCAL_SERVER do .env,
# apague a chave em ${INSTALL_DIR}/.velix-local-key e a linha correspondente em
# /root/.ssh/authorized_keys.
configure_local_server() {
    section "Habilitando o próprio servidor"

    local key_file="${INSTALL_DIR}/.velix-local-key"
    local authorized="/root/.ssh/authorized_keys"

    if [ ! -f "$key_file" ]; then
        run_step "Gerando chave de acesso local" ssh-keygen -t ed25519 -N "" -C "velix-local" -f "$key_file"
    fi

    mkdir -p /root/.ssh
    chmod 700 /root/.ssh
    touch "$authorized"
    chmod 600 "$authorized"

    local pubkey
    pubkey="$(cat "${key_file}.pub")"
    if ! grep -qF "$pubkey" "$authorized"; then
        echo "$pubkey" >>"$authorized"
        success "Chave do Velix autorizada em ${authorized}"
    else
        success "Chave do Velix já autorizada"
    fi

    # A chave é lida pela API por dentro do volume; 600 e dono root bastam,
    # já que o container roda como root e o host não expõe o diretório.
    chmod 600 "$key_file"

    # Porta real do sshd, não o padrão 22 chutado: quem troca a porta do SSH
    # por segurança teria o servidor local nascendo quebrado.
    VELIX_LOCAL_SSH_PORT="$(awk '/^[[:space:]]*Port[[:space:]]+[0-9]+/ {print $2; exit}' /etc/ssh/sshd_config 2>/dev/null || true)"
    [ -n "$VELIX_LOCAL_SSH_PORT" ] || VELIX_LOCAL_SSH_PORT=22

    # PermitRootLogin no bloqueia até chave — melhor avisar agora do que deixar
    # o painel mostrar "offline" sem explicação.
    if grep -qE '^[[:space:]]*PermitRootLogin[[:space:]]+no' /etc/ssh/sshd_config 2>/dev/null; then
        warning "PermitRootLogin está como \"no\" — o Velix não vai conseguir se conectar a este servidor."
        warning "Ajuste para \"prohibit-password\" em /etc/ssh/sshd_config e rode: systemctl reload ssh"
    fi

    success "Este servidor aparecerá no painel na porta ${VELIX_LOCAL_SSH_PORT}"
}

configure_fail2ban() {
    section "Configurando fail2ban"

    command -v fail2ban-server >/dev/null 2>&1 || {
        warning "fail2ban não encontrado; proteção contra força bruta não foi ativada"
        return
    }

    # backend=systemd porque Ubuntu 24.04+ não instala rsyslog e o jail padrão
    # (auto) procura /var/log/auth.log, que não existe — o serviço sobe mas o
    # jail fica sem ler nada. banaction=iptables-multiport funciona com ou sem
    # UFW ativo, e as regras ficam em chains próprias do fail2ban.
    cat >/etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime   = 1h
findtime  = 10m
maxretry  = 5
banaction = iptables-multiport

[sshd]
enabled = true
backend = systemd
EOF

    run_step "Ativando fail2ban" systemctl enable fail2ban
    run_step "Reiniciando fail2ban" systemctl restart fail2ban
    success "Jail sshd ativo: 5 tentativas em 10 min, banimento de 1 hora"
}

# Atualização pelo painel sem dar o socket do Docker pra API.
#
# A API roda dentro de um dos containers que a atualização substitui — ela não
# pode conduzir o próprio rebuild. A saída comum é montar /var/run/docker.sock
# no container, o que equivale a entregar root do host pra aplicação web.
# Aqui o caminho é outro: a API só escreve um arquivo de pedido no diretório de
# instalação (que ela já enxerga por volume), e quem age é o host — um path
# unit do systemd que dispara UM script fixo, sem parâmetros vindos da rede.
# O pior caso de um comprometimento da API é disparar a atualização oficial.
write_self_update_units() {
    cat >"$SELF_UPDATE_SCRIPT" <<EOF
#!/usr/bin/env bash
# Gerado pelo install.sh do Velix — disparado pelo velix-updater.path.
set -Eeuo pipefail

INSTALL_DIR="${INSTALL_DIR}"
EOF

    cat >>"$SELF_UPDATE_SCRIPT" <<'SCRIPT'
REQUEST="${INSTALL_DIR}/.velix-update-request"
STATUS="${INSTALL_DIR}/.velix-update-status"
UPDATE_LOG="${INSTALL_DIR}/.velix-update.log"

[ -f "$REQUEST" ] || exit 0

requested_by="$(tr ',' '\n' <"$REQUEST" | grep '"requestedBy"' | cut -d'"' -f4 | head -n1)"
[ -n "$requested_by" ] || requested_by="painel"
from_version="$(cat "${INSTALL_DIR}/apps/api/VERSION" 2>/dev/null || echo '')"

# Vem do instante em que o painel gravou o pedido (ver SelfUpdateService.request),
# não de agora — é o que permite ao painel mostrar "há quanto tempo" mesmo depois
# de um F5, já que o timer do navegador reinicia a cada carregamento da página
# mas este valor sobrevive gravado em disco.
requested_at="$(tr ',' '\n' <"$REQUEST" | grep '"requestedAt"' | cut -d'"' -f4 | head -n1)"
[ -n "$requested_at" ] || requested_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

write_status() {
    cat >"$STATUS" <<JSON
{"state":"$1","requestedBy":"${requested_by}","fromVersion":"${from_version}","startedAt":"${requested_at}","message":"$2","updatedAt":"$(date -u '+%Y-%m-%dT%H:%M:%SZ')"}
JSON
    chmod 644 "$STATUS"
}

# write_status ANTES de apagar o REQUEST — não depois. Entre remover o pedido
# e este primeiro status "running" existir, GET /updates/apply/status não via
# nem o pedido (removido) nem um status novo (ainda não escrito), e caía no
# fallback de ler o STATUS de uma execução ANTERIOR — se essa execução
# anterior tinha terminado com sucesso, a tela de atualização mostrava
# "Atualizado" por um instante antes de virar "Atualizando" de verdade.
write_status running "Iniciando a atualização"
rm -f "$REQUEST"

: >"$UPDATE_LOG"
chmod 644 "$UPDATE_LOG"

write_status running "Baixando a nova versão"

# Baixa via velix-admin (Velix Cloud), não `git fetch`/`git reset` direto no
# GitHub — o repositório é privado, e a instalação nunca tem um token do
# GitHub próprio (só o velix-admin tem, ver handleDownloadLatest no
# repositório dele); é por isso que o instalador também baixa por aqui
# (handleInstallScript). Rodar `git fetch` contra um remoto privado sem
# credencial é exatamente o que fazia a atualização falhar com "Falha ao
# contatar o GitHub".
#
# O pacote é extraído num diretório temporário e aplicado assim:
#  - o conteúdo geral é sobrescrito por cima (cp -a), preservando .env,
#    docker-compose.override.yml e os arquivos de estado desta atualização,
#    que não fazem parte do pacote;
#  - APENAS em apps/api e apps/web, um `rsync --delete` remove arquivos que
#    sumiram do repositório. `tar -x`/`cp` só sobrescrevem — um .ts/.tsx órfão
#    de uma versão anterior fica no disco e o `docker build` (COPY . .) tenta
#    compilá-lo, quebrando a atualização. O prune fica restrito a essas duas
#    árvores de propósito: apps/<slug> são apps implantados pelo usuário e não
#    vêm no pacote.
admin_url="$(awk -F= '$1 == "VELIX_ADMIN_URL" { sub(/^[^=]*=/, ""); print; exit }' "${INSTALL_DIR}/.env" 2>/dev/null)"
admin_url="${admin_url:-https://velix.needbr.com}"
admin_url="${admin_url%/}"

package="$(mktemp)"
if ! curl -fsSL "${admin_url}/api/v1/download/latest" -o "$package" >>"$UPDATE_LOG" 2>&1; then
    write_status error "Falha ao baixar a nova versão do Velix Cloud"
    rm -f "$package"
    exit 1
fi

# Versão de agora guardada antes de mexer em qualquer coisa: código do painel
# e as imagens dele. Se a nova não subir, volta sozinha (rollback, lá embaixo).
prev_dir="${INSTALL_DIR}/.velix-prev"
rm -rf "$prev_dir" && mkdir -p "$prev_dir"
tar -C "$INSTALL_DIR" --exclude='node_modules' --exclude='.next' --exclude='dist' \
    -czf "${prev_dir}/code.tgz" apps/api apps/web install.sh docker-compose.yml >>"$UPDATE_LOG" 2>&1 || rm -f "${prev_dir}/code.tgz"
for img in velix-system-api velix-system-web; do
    docker image inspect "${img}:latest" >/dev/null 2>&1 && docker tag "${img}:latest" "${img}:velix-prev" >>"$UPDATE_LOG" 2>&1
done

extract_dir="$(mktemp -d)"
if ! tar -xzf "$package" -C "$extract_dir" --strip-components=1 >>"$UPDATE_LOG" 2>&1; then
    write_status error "Falha ao extrair a nova versão"
    rm -rf "$package" "$extract_dir"
    exit 1
fi
rm -f "$package"

if ! cp -a "${extract_dir}/." "${INSTALL_DIR}/" >>"$UPDATE_LOG" 2>&1; then
    write_status error "Falha ao aplicar a nova versão"
    rm -rf "$extract_dir"
    exit 1
fi

for sub in apps/api apps/web; do
    [ -d "${extract_dir}/${sub}" ] || continue
    if ! rsync -a --delete \
        --exclude='.env' \
        --exclude='node_modules/' --exclude='.next/' --exclude='dist/' \
        "${extract_dir}/${sub}/" "${INSTALL_DIR}/${sub}/" >>"$UPDATE_LOG" 2>&1; then
        write_status error "Falha ao aplicar os arquivos de ${sub}"
        rm -rf "$extract_dir"
        exit 1
    fi
done
rm -rf "$extract_dir"

# Painel de pé de verdade: banco, api e web saudáveis e, com domínio, o
# Traefik rodando e respondendo pelo domínio do painel.
panel_ok() {
    local c dom code
    for c in velix-postgres velix-api velix-web; do
        [ "$(docker inspect -f '{{.State.Status}}{{if .State.Health}} {{.State.Health.Status}}{{end}}' "$c" 2>/dev/null)" = "running healthy" ] || return 1
    done
    dom="$(awk -F= '$1 == "VELIX_DOMAIN" { sub(/^[^=]*=/, ""); print; exit }' "${INSTALL_DIR}/.env" 2>/dev/null)"
    if [ -n "$dom" ]; then
        [ "$(docker inspect -f '{{.State.Status}}' velix-traefik 2>/dev/null)" = "running" ] || return 1
        code="$(curl -ks -o /dev/null -m 5 -w '%{http_code}' -H "Host: ${dom}" https://127.0.0.1/ 2>/dev/null || true)"
        case "$code" in 2*|3*|401) ;; *) return 1;; esac
    fi
    return 0
}
wait_panel() {
    local i
    for i in $(seq 1 "${PANEL_WAIT_TRIES:-40}"); do panel_ok && return 0; sleep "${PANEL_WAIT_SLEEP:-3}"; done
    return 1
}
# Volta pra versão guardada antes de aplicar: código e imagens anteriores, sem
# rebuild. O banco fica como está (migrações do Prisma só acrescentam).
rollback() {
    if [ ! -f "${prev_dir}/code.tgz" ]; then
        write_status error "A versão nova não subiu e não havia cópia da anterior pra voltar — veja .velix-update.log"
        exit 1
    fi
    write_status running "A versão nova não subiu — voltando para a ${from_version}"
    tar -xzf "${prev_dir}/code.tgz" -C "$INSTALL_DIR" >>"$UPDATE_LOG" 2>&1
    for img in velix-system-api velix-system-web; do
        docker image inspect "${img}:velix-prev" >/dev/null 2>&1 && docker tag "${img}:velix-prev" "${img}:latest" >>"$UPDATE_LOG" 2>&1
    done
    (cd "$INSTALL_DIR" && COMPOSE_PROJECT_NAME=velix-system docker compose up -d --no-build >>"$UPDATE_LOG" 2>&1) || true
    if wait_panel; then
        write_status error "A versão nova não subiu — o painel voltou para a ${from_version} sozinho. Veja .velix-update.log"
    else
        write_status error "A versão nova não subiu e a volta para a ${from_version} também não — veja .velix-update.log"
    fi
    exit 1
}

write_status running "Reconstruindo e reiniciando os serviços"
install_rc=0
VELIX_UPDATED_BY="$requested_by" INSTALL_DIR="$INSTALL_DIR" bash "${INSTALL_DIR}/install.sh" >>"$UPDATE_LOG" 2>&1 || install_rc=$?

# Confere o painel de verdade depois de aplicar (antes, um instalador que
# terminava "ok" com o Traefik e o painel apagados virava "sucesso" — NS1,
# atualização pra 1.40.50). Sobe de novo uma vez; se ainda não, volta.
write_status running "Conferindo o painel"
if ! wait_panel; then
    (cd "$INSTALL_DIR" && COMPOSE_PROJECT_NAME=velix-system docker compose up -d --no-build >>"$UPDATE_LOG" 2>&1) || true
    wait_panel || rollback
fi
if [ "$install_rc" -ne 0 ]; then
    write_status error "Falha ao aplicar a atualização — o painel continua no ar. Veja .velix-update.log"
    exit 1
fi

write_status success "Atualização concluída"
SCRIPT

    chmod 700 "$SELF_UPDATE_SCRIPT"

    # PathChanged em vez de um serviço que fica de pé esperando: o host não
    # mantém processo nenhum enquanto ninguém pede atualização.
    cat >/etc/systemd/system/velix-updater.path <<EOF
[Unit]
Description=Observa pedidos de atualização do painel Velix

[Path]
PathExists=${INSTALL_DIR}/.velix-update-request
Unit=velix-updater.service

[Install]
WantedBy=multi-user.target
EOF

    cat >/etc/systemd/system/velix-updater.service <<EOF
[Unit]
Description=Aplica a atualização do Velix pedida pelo painel
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=${SELF_UPDATE_SCRIPT}
TimeoutStartSec=0
EOF

    run_step "Ativando atualização pelo painel" systemctl enable --now velix-updater.path
}

create_systemd_service() {
    section "Criando serviço automático"

    cat >"$SYSTEMD_FILE" <<EOF
[Unit]
Description=Velix Infrastructure Platform
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=${INSTALL_DIR}
Environment=COMPOSE_PROJECT_NAME=velix-system
Environment=COMPOSE_PARALLEL_LIMIT=$(compose_parallel_limit)
ExecStartPre=-${FIREWALL_SCRIPT}
ExecStart=/usr/bin/docker compose --env-file ${ENV_FILE} up -d --remove-orphans
ExecReload=/usr/bin/docker compose --env-file ${ENV_FILE} up -d --remove-orphans
ExecStop=/usr/bin/docker compose --env-file ${ENV_FILE} stop
TimeoutStartSec=0
TimeoutStopSec=180

[Install]
WantedBy=multi-user.target
EOF

    run_step "Atualizando serviços do sistema" systemctl daemon-reload
    run_step "Ativando inicialização automática" systemctl enable velix.service
}

deploy_velix() {
    section "Instalando o Velix"
    cd "$INSTALL_DIR"

    export COMPOSE_PROJECT_NAME=velix-system
    export COMPOSE_PARALLEL_LIMIT="$(compose_parallel_limit)"
    export DOCKER_BUILDKIT=1

    # Sem isso o painel mostra "—" no commit pra sempre. Vem do checkout de
    # onde o instalador foi executado; se não for um repositório git, fica vazio
    # e o comportamento é o de antes.
    export GIT_COMMIT="$(git -C "$SCRIPT_DIR" rev-parse --short HEAD 2>/dev/null || echo '')"
    export BUILD_DATE="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

    run_step "Validando Docker Compose" docker compose --env-file "$ENV_FILE" config
    run_step "Baixando imagens externas" docker compose --env-file "$ENV_FILE" pull --ignore-buildable

    run_step "Construindo aplicação" docker compose --env-file "$ENV_FILE" build --pull

    # Migração pontual (só afeta quem atualiza de uma versão anterior a esta):
    # os containers da instalação raiz têm nome fixo (container_name: velix-
    # postgres/velix-api/velix-web no docker-compose.yml) e antes rodavam sob
    # o project name "velix". Agora o project name é "velix-system" (ver
    # docker-compose.yml), então o `up` abaixo tentaria criar containers com
    # esses mesmos nomes — e o Docker recusa por "nome já em uso" porque os
    # antigos pertencem a outro project label.
    #
    # Checa OS TRÊS CONTAINERS ESPECÍFICOS por nome (não "tudo que estiver no
    # project label velix") de propósito: um projeto de usuário chamado
    # "Velix" no catálogo cai exatamente no mesmo project label "velix" (é o
    # próprio slug), e `docker compose -p velix down` derrubaria esse projeto
    # inteiro (ex.: um serviço "velix-admin" implantado dentro dele) a cada
    # atualização, achando que era lixo do sistema antigo — bug real que já
    # aconteceu. Volumes nomeados (velix_postgres_data etc.) não são tocados
    # de qualquer forma, então nenhum dado do sistema é perdido nem com este
    # fix mais restrito.
    old_system_containers=""
    for name in velix-postgres velix-api velix-web; do
        if docker inspect "$name" >/dev/null 2>&1; then
            label="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$name" 2>/dev/null)"
            [ "$label" = "velix" ] && old_system_containers="$old_system_containers $name"
        fi
    done
    old_system_containers="$(echo "$old_system_containers" | xargs)"
    if [ -n "$old_system_containers" ]; then
        run_step "Migrando containers do sistema pro novo nome interno" docker rm -f $old_system_containers
    fi

    run_step "Iniciando containers" docker compose --env-file "$ENV_FILE" up -d --remove-orphans
    run_step "Atualizando serviço Velix" systemctl restart velix.service
    if [ "$USE_DOMAIN" = "true" ]; then start_system_pages; fi
}

container_state() {
    local container="$1"
    docker inspect -f '{{.State.Status}}' "$container" 2>/dev/null || true
}

# postgres, api e web têm HEALTHCHECK real definido (ver docker-compose.yml)
# — "running" sozinho não prova nada, um container pode estar "running" no
# instante exato entre dois ciclos de um restart loop. Containers sem
# healthcheck (nenhum definido) contam como ok assim que estão "running",
# senão o script travaria esperando um sinal que nunca chega.
container_healthy() {
    local container="$1"
    local health
    health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container" 2>/dev/null || true)"
    [ "$health" = "healthy" ] || [ "$health" = "none" ]
}

# Banco, api, web (e o Traefik, com domínio) de pé e saudáveis agora?
system_services_up() {
    local c
    for c in velix-postgres velix-api velix-web; do
        [ "$(container_state "$c")" = "running" ] && container_healthy "$c" || return 1
    done
    if [ "$USE_DOMAIN" = "true" ]; then
        [ "$(container_state velix-traefik)" = "running" ] || return 1
    fi
    return 0
}

wait_for_containers() {
    section "Verificando serviços"

    local attempt round

    # Duas rodadas: se depois da primeira algum serviço do sistema sumiu ou
    # parou, sobe de novo pelo compose (sem --remove-orphans, sem apagar nada)
    # e confere outra vez. Antes só avisava — na atualização do NS1 pra
    # 1.40.50 o Traefik e o painel tinham sido apagados e ficaram fora ~5 min
    # até alguém subir na mão.
    for round in 1 2; do
        for attempt in $(seq 1 60); do
            if system_services_up; then
                [ "$USE_DOMAIN" = "true" ] && success "Traefik em execução"
                success "Banco de dados em execução"
                success "API em execução"
                success "Painel web em execução"
                return
            fi
            sleep 3
        done
        [ "$round" = 1 ] || break
        warning "Algum serviço do sistema não está de pé — subindo de novo"
        (cd "$INSTALL_DIR" && COMPOSE_PROJECT_NAME=velix-system docker compose --env-file "$ENV_FILE" up -d >>"$LOG_FILE" 2>&1) || true
    done

    warning "Algum serviço ainda não está em execução."
    (cd "$INSTALL_DIR" && docker compose --env-file "$ENV_FILE" ps) || true
    echo
    warning "Verifique os logs:"
    echo "  cd ${INSTALL_DIR}"
    echo "  docker compose --env-file .env logs --tail=200"
}

wait_for_panel() {
    section "Testando painel"

    local check_url attempt status=1

    if [ "$USE_DOMAIN" = "true" ]; then
        # Testa localmente pelo Traefik usando o Host correto, sem depender da propagação DNS.
        check_url="https://127.0.0.1"
    else
        check_url="http://127.0.0.1:${PANEL_PORT}"
    fi

    start_spinner "Aguardando resposta do painel"
    set +e

    # O curl fica dentro do `if`: falha numa tentativa (o painel ainda subindo,
    # Traefik reiniciando) não pode disparar o trap de ERR — só tentar de novo.
    for attempt in $(seq 1 80); do
        if [ "$USE_DOMAIN" = "true" ]; then
            if curl -kfsS --max-time 5 -H "Host: ${VELIX_DOMAIN}" "$check_url" >/dev/null 2>>"$LOG_FILE"; then status=0; else status=1; fi
        else
            if curl -fsS --max-time 5 "$check_url" >/dev/null 2>>"$LOG_FILE"; then status=0; else status=1; fi
        fi

        [ "$status" -eq 0 ] && break
        sleep 3
    done

    set -e
    stop_spinner "$status"

    if [ "$status" -eq 0 ]; then
        success "O painel respondeu corretamente"
    else
        warning "O painel ainda não respondeu pela URL configurada."
        warning "Os containers podem ainda estar inicializando."
        echo
        echo "Veja os logs com:"
        echo "  cd ${INSTALL_DIR}"
        echo "  docker compose --env-file .env logs -f"
    fi
}

show_result() {
    if [ "$UPDATE_MODE" = "true" ]; then
        section "Atualização concluída"
        echo -e "${GREEN}${BOLD}  ✔ Velix atualizado para ${VELIX_VERSION}${NC}"

        # Rede de segurança: normalmente é o velix-self-update (disparado pelo
        # painel) quem grava "success" aqui. Mas quando alguém roda este script
        # direto no servidor pra destravar uma atualização que travou no meio
        # (ex.: o processo do host morreu antes de terminar), este arquivo fica
        # preso em "running" pra sempre — e sem "success"/"error" a tela de
        # atualização nunca mostra o botão de fechar. Escrever aqui também cobre
        # esse caso, sem depender de quem chamou o script.
        local status_file="${INSTALL_DIR}/.velix-update-status"
        local started_at
        # `|| true`: sem esse arquivo (justamente o caso que este bloco existe
        # pra cobrir — rodar o update direto, fora do painel), o grep não acha
        # nada e sai com status 1, derrubando o script inteiro bem depois da
        # atualização já ter terminado com sucesso.
        started_at="$(grep -o '"startedAt":"[^"]*"' "$status_file" 2>/dev/null | cut -d'"' -f4 || true)"
        [ -n "$started_at" ] || started_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
        cat >"$status_file" <<JSON
{"state":"success","requestedBy":"${VELIX_UPDATED_BY}","fromVersion":"","startedAt":"${started_at}","message":"Atualização concluída","updatedAt":"$(date -u '+%Y-%m-%dT%H:%M:%SZ')"}
JSON
        chmod 644 "$status_file" 2>/dev/null || true
    else
        section "Instalação concluída"
        echo -e "${GREEN}${BOLD}  ✔ Velix instalado com sucesso${NC}"
    fi
    echo
    echo -e "  ${CYAN}┃${NC} URL:             ${BOLD}${WEB_ORIGIN}${NC}"
    echo -e "  ${CYAN}┃${NC} Administrador:   ${ADMIN_EMAIL}"
    if [ "$UPDATE_MODE" = "true" ]; then
        echo -e "  ${CYAN}┃${NC} Senha:           (inalterada)"
    else
        echo -e "  ${CYAN}┃${NC} Senha:           ${BOLD}${YELLOW}${ADMIN_PASSWORD}${NC}"
    fi
    echo
    echo "  Diretório:       ${INSTALL_DIR}"
    echo "  Configuração:    ${ENV_FILE}"
    echo "  Log:             ${LOG_FILE}"

    if [ "$USE_DOMAIN" = "true" ]; then
        echo "  Proxy:           Traefik"
        echo "  SSL:             Let's Encrypt"
    else
        echo "  Porta:           ${PANEL_PORT}"
    fi

    echo
    echo -e "${BOLD}Comandos úteis${NC}"
    echo
    echo "  cd ${INSTALL_DIR} && docker compose --env-file .env ps"
    echo "  cd ${INSTALL_DIR} && docker compose --env-file .env logs -f"
    echo "  tail -f ${LOG_FILE}"
    echo "  systemctl restart velix"
    echo "  iptables -S DOCKER-USER"
    echo "  fail2ban-client status sshd"
    echo

    if [ "$UPDATE_MODE" != "true" ]; then
        warning "Guarde a senha administrativa em local seguro."
    fi
    warning "O arquivo .env contém senhas e segredos do sistema."
    echo
    echo -e "${GRAY}  Concluído em $(elapsed_since_start) · ${STEP_COUNTER} etapas executadas${NC}"
}

acquire_lock() {
    # Duas execuções ao mesmo tempo — atualização pelo painel cruzando com um
    # `sudo ./install.sh` manual por SSH, ou o mesmo comando disparado duas
    # vezes — competem por apt, Docker e RAM sem gerar erro nenhum: só trava
    # tudo, mais grave ainda num servidor com pouca memória. `flock -n` recusa
    # na hora se outro processo já segura o lock, em vez de deixar os dois
    # avançarem em paralelo.
    exec 200>"$LOCK_FILE"
    if ! flock -n 200; then
        local holder
        # fuser separa os PIDs com espaço; sem isto saíam grudados ("1355114386...").
        holder="$(fuser "$LOCK_FILE" 2>/dev/null | xargs | tr ' ' ',')"
        fatal "Já existe uma instalação ou atualização do Velix em andamento${holder:+ (PID ${holder})}.
  Acompanhe:  tail -f ${LOG_FILE}
  Se ela travou (ex.: a conexão SSH caiu no meio), encerre e rode de novo:  sudo pkill -f install.sh"
    fi
}

main() {
    acquire_lock
    prepare_log
    show_banner
    require_root
    detect_system
    check_hardware
    install_dependencies
    ensure_swap
    detect_public_ip
    if existing_installation; then
        UPDATE_MODE="true"
        load_existing_configuration
    else
        collect_configuration
    fi
    install_docker
    check_traefik_compatibility
    prepare_source
    check_required_ports
    configure_local_server
    generate_environment
    generate_compose_override
    check_dns
    configure_firewall
    configure_fail2ban
    create_systemd_service
    write_self_update_units
    deploy_velix
    wait_for_containers
    wait_for_panel
    show_result
}

main "$@"

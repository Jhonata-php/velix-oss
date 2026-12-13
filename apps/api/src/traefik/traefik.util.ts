/**
 * Funções puras de renderização/parse da config do Traefik — separadas do
 * serviço (que faz I/O via SSH) justamente pra serem testáveis sem servidor.
 * Ver traefik.util.spec.ts pra o self-check.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const VELIX_ROOT = '/opt/velix';
export const TRAEFIK_DIR = `${VELIX_ROOT}/traefik`;
export const TRAEFIK_DYNAMIC_DIR = `${TRAEFIK_DIR}/dynamic`;
export const TRAEFIK_CERTS_DIR = `${TRAEFIK_DIR}/certs`;
export const TRAEFIK_LOGS_DIR = `${TRAEFIK_DIR}/logs`;
export const PROXY_NETWORK = 'velix-proxy';
// v3.3 não conversa com o Docker 29 (API mínima 1.40): o provedor docker parava
// e rota por label (painel reserva) dava 404. Mesma versão do Traefik do painel.
export const TRAEFIK_IMAGE = 'traefik:v3.7';
export const TRAEFIK_CONTAINER = 'velix-traefik';

/** Marcador escrito pelo install.sh quando o Traefik do próprio Velix também
 * atende as aplicações do painel — ver generate_compose_override(). É o que
 * distingue "há um Traefik aqui que eu posso usar" de "há um Traefik aqui que
 * não é meu". */
export const SHARED_PROXY_MARKER = `${TRAEFIK_DIR}/.velix-shared-proxy`;

/** Nome determinístico e válido de router/service no Traefik a partir do id do domínio. */
export function routerName(domainId: string): string {
  return `velix-${domainId.replace(/-/g, '')}`;
}

/** Nome fixo do router/service e do arquivo dinâmico do domínio do PRÓPRIO
 * painel — diferente dos domínios de aplicação (um arquivo por `domain.id`),
 * aqui só existe um candidato de cada vez, então o nome fixo faz o arquivo
 * novo sobrescrever o antigo sozinho quando o hostname candidato muda. */
export const PANEL_DOMAIN_ROUTER_NAME = 'velix-panel';

/**
 * O Let's Encrypt rejeita a criação da conta ACME inteira (não só um domínio)
 * se o email de contato não tiver um TLD público válido — `.local`/`.test`/
 * sem ponto etc. Isso já causou uma instalação real quebrar silenciosamente
 * (toda emissão de certificado falhava sem nenhum sinal na tela), por isso
 * validado aqui antes de gravar a config, não só no formulário do frontend.
 */
const INVALID_EMAIL_TLDS = new Set(['local', 'test', 'localhost', 'internal', 'lan', 'example']);

export function isValidAcmeEmail(email: string): boolean {
  const match = /^[^\s@]+@[^\s@]+\.([a-z]{2,})$/i.exec(email.trim());
  if (!match) return false;
  return !INVALID_EMAIL_TLDS.has(match[1].toLowerCase());
}

/** Arquivo estático do Traefik (traefik.yml). DNS-01 via Cloudflare, HTTP->HTTPS,
 * dashboard/API inseguros DESLIGADOS por padrão (nunca expor sem auth). */
export function renderStaticConfig(acmeEmail: string): string {
  return `global:
  checkNewVersion: false
  sendAnonymousUsage: false

entryPoints:
  web:
    address: ":80"
    http:
      redirections:
        entryPoint:
          to: websecure
          scheme: https
          permanent: true
  websecure:
    address: ":443"

providers:
  docker:
    endpoint: "unix:///var/run/docker.sock"
    exposedByDefault: false
    network: ${PROXY_NETWORK}
  file:
    directory: /etc/traefik/dynamic
    watch: true

certificatesResolvers:
  velix-le:
    acme:
      email: ${acmeEmail}
      storage: /etc/traefik/certs/acme.json
      dnsChallenge:
        provider: cloudflare
        resolvers:
          - "1.1.1.1:53"
          - "8.8.8.8:53"

api:
  dashboard: false
  insecure: false

log:
  level: INFO
  filePath: /var/log/traefik/traefik.log

accessLog:
  filePath: /var/log/traefik/access.log
`;
}

/** docker-compose.yml do serviço Traefik gerenciado pelo Velix. */
export function renderComposeFile(): string {
  return `services:
  traefik:
    image: ${TRAEFIK_IMAGE}
    container_name: ${TRAEFIK_CONTAINER}
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    environment:
      - CF_DNS_API_TOKEN=\${CF_DNS_API_TOKEN}
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - ${TRAEFIK_DIR}/traefik.yml:/etc/traefik/traefik.yml:ro
      - ${TRAEFIK_DYNAMIC_DIR}:/etc/traefik/dynamic
      - ${TRAEFIK_CERTS_DIR}:/etc/traefik/certs
      - ${TRAEFIK_LOGS_DIR}:/var/log/traefik
    networks:
      - ${PROXY_NETWORK}

networks:
  ${PROXY_NETWORK}:
    external: true
`;
}

/** Arquivo dinâmico de um domínio (dynamic/<domainId>.yml). Nesta fase o alvo é
 * uma porta já publicada no host (host.docker.internal); quando o módulo
 * Aplicações existir, vira o nome do container na rede velix-proxy. */
export function renderDynamicRoute(opts: { name: string; hostname: string; targetPort: number }): string {
  return `http:
  routers:
    ${opts.name}:
      rule: "Host(\`${opts.hostname}\`)"
      entryPoints:
        - websecure
      service: ${opts.name}
      tls:
        certResolver: velix-le
  services:
    ${opts.name}:
      loadBalancer:
        servers:
          - url: "http://host.docker.internal:${opts.targetPort}"
`;
}

/** Nome do arquivo dinâmico compartilhado por TODOS os domínios de aplicação
 * (não é um domínio de verdade, por isso o nome fixo em vez de um domain.id) —
 * ver `renderSystemPagesConfig`. */
export const VELIX_SYSTEM_PAGES_FILE = 'velix-system-pages.yml';
const VELIX_ERROR_MIDDLEWARE = 'velix-error-fallback';
/** Variante do painel: sem o 503, que a API do painel usa com mensagem própria. */
export const VELIX_PANEL_ERROR_MIDDLEWARE = 'velix-panel-error-fallback';
const VELIX_MAINTENANCE_SERVICE = 'velix-maintenance-svc';

/** Páginas de sistema no nó: projeto Compose próprio (`velix-pages`, nginx
 * estático) com `html/` e `conf/` — ver apps/api/system-pages/. */
export const SYSTEM_PAGES_DIR = `${TRAEFIK_DIR}/pages`;
export const PAGES_CONTAINER = 'velix-pages';
/** Lista de SHA-256 dos domínios do cluster, lida pela página no catch-all. */
export const KNOWN_HOSTS_PATH = `${SYSTEM_PAGES_DIR}/html/_velix/known-hosts.txt`;

/** Fonte única das páginas de sistema: arquivos em apps/api/system-pages/,
 * lidos daqui (src/traefik e dist/traefik ficam ambos a dois níveis da raiz da
 * api) e copiados pelo install.sh no servidor do painel. */
function readSystemPagesAsset(name: string): string {
  return readFileSync(join(__dirname, '..', '..', 'system-pages', name), 'utf8');
}

/**
 * Config compartilhada por todos os domínios: middlewares `errors` que trocam
 * 502/503/504 (painel: 502/504) pela página "Recuperando os serviços", o
 * router catch-all `velix-unregistered` (domínio sem rota neste servidor — o
 * "404 page not found" cru do Traefik; no meio de uma troca do cluster a
 * página reconhece o domínio e mostra "recuperando") e o serviço da página de
 * manutenção (velix-web, que lê título/descrição do banco).
 *
 * As páginas de erro vêm do container `velix-pages`, e não do velix-web: na
 * troca do cluster e em reinício do painel justamente o web está fora, e o
 * Traefik devolvia o "Bad Gateway" cru. Escrita na instalação do Traefik, a
 * cada domínio anexado, na mudança de servidor e pelo preparo do cluster.
 */
export function renderSystemPagesConfig(): string {
  return readSystemPagesAsset('velix-system-pages.yml');
}

/** Arquivos das páginas de sistema num nó (todos 644; o compose sobe com
 * `pagesUpCommand`). */
export function systemPagesFiles(): { path: string; content: string; mode: string }[] {
  return [
    { path: `${SYSTEM_PAGES_DIR}/docker-compose.yml`, content: readSystemPagesAsset('docker-compose.yml'), mode: '644' },
    { path: `${SYSTEM_PAGES_DIR}/html/index.html`, content: readSystemPagesAsset('index.html'), mode: '644' },
    { path: `${SYSTEM_PAGES_DIR}/conf/default.conf`, content: readSystemPagesAsset('default.conf'), mode: '644' },
    { path: `${TRAEFIK_DYNAMIC_DIR}/${VELIX_SYSTEM_PAGES_FILE}`, content: renderSystemPagesConfig(), mode: '644' },
  ];
}

/** Sobe (ou atualiza) o container das páginas e recarrega o nginx — idempotente,
 * não toca no Traefik nem no painel. */
export function pagesUpCommand(): string {
  return (
    `sudo docker network create ${PROXY_NETWORK} >/dev/null 2>&1; ` +
    // projeto próprio sempre (ver start_system_pages no install.sh: herdar
    // COMPOSE_PROJECT_NAME=velix-system apagou o Traefik e o painel do NS1);
    // container de antes com outro projeto sai e é recriado
    `P=$(sudo docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' ${PAGES_CONTAINER} 2>/dev/null); ` +
    `[ -n "$P" ] && [ "$P" != "${PAGES_CONTAINER}" ] && sudo docker rm -f ${PAGES_CONTAINER} >/dev/null 2>&1; ` +
    `cd ${SYSTEM_PAGES_DIR} && sudo docker compose -p ${PAGES_CONTAINER} up -d --remove-orphans && ` +
    `(sudo docker exec ${PAGES_CONTAINER} nginx -s reload >/dev/null 2>&1 || true)`
  );
}

/** SHA-256 (hex, minúsculo) de cada domínio, um por linha — a página compara
 * com o do endereço aberto sem que os nomes fiquem expostos a quem visitar. */
export function renderKnownHosts(hostnames: string[]): string {
  const hashes = new Set(
    hostnames
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean)
      .map((h) => createHash('sha256').update(h).digest('hex')),
  );
  return [...hashes].sort().join('\n') + '\n';
}

/** Arquivo dinâmico de domínio vinculado a uma aplicação implantada pelo Velix —
 * roteia direto pro nome do container na rede velix-proxy (os dois estão na
 * mesma rede Docker), em vez de host.docker.internal. */
export function renderDynamicRouteToContainer(opts: {
  name: string;
  hostname: string;
  containerName: string;
  containerPort: number;
  /** Liga a página "Recuperando os serviços" quando o container não responde
   * (502/503/504). `'panel'` é o domínio do próprio painel: só 502/504. */
  errorPage?: boolean | 'panel';
  /** Modo de manutenção: todo visitante vê a página de manutenção, exceto os
   * IPs de `allowedIps`, que continuam vendo o container real. Lista vazia =
   * ninguém fica de fora. */
  maintenance?: { allowedIps: string[] };
}): string {
  if (opts.maintenance) {
    const ips = opts.maintenance.allowedIps.map((ip) => ip.trim()).filter(Boolean);
    const hasAllowlist = ips.length > 0;

    // Os dois routers competem pelo MESMO hostname — o de exceção precisa de
    // prioridade explícita maior, porque "Host && ClientIP" só é uma regra
    // mais longa que "Host" em texto (o desempate por especificidade do
    // Traefik), não uma garantia; explícito aqui não depende de contar
    // caracteres pra continuar correto.
    const allowRouter = hasAllowlist
      ? `    ${opts.name}:
      rule: "Host(\`${opts.hostname}\`) && ClientIP(${ips.map((ip) => `\`${ip}\``).join(', ')})"
      entryPoints:
        - websecure
      priority: 100
      service: ${opts.name}
      tls:
        certResolver: velix-le
`
      : '';

    const allowService = hasAllowlist
      ? `    ${opts.name}:
      loadBalancer:
        servers:
          - url: "http://${opts.containerName}:${opts.containerPort}"
`
      : '';

    return `http:
  middlewares:
    ${opts.name}-maintenance-path:
      replacePath:
        path: "/api/_velix/maintenance"
  routers:
${allowRouter}    ${opts.name}-maintenance:
      rule: "Host(\`${opts.hostname}\`)"
      entryPoints:
        - websecure
      priority: 1
      middlewares:
        - ${opts.name}-maintenance-path
      service: ${VELIX_MAINTENANCE_SERVICE}
      tls:
        certResolver: velix-le
${hasAllowlist ? '  services:\n' + allowService : ''}`;
  }

  const middlewaresYaml = opts.errorPage
    ? `
      middlewares:
        - ${opts.errorPage === 'panel' ? VELIX_PANEL_ERROR_MIDDLEWARE : VELIX_ERROR_MIDDLEWARE}`
    : '';

  return `http:
  routers:
    ${opts.name}:
      rule: "Host(\`${opts.hostname}\`)"
      entryPoints:
        - websecure
      service: ${opts.name}${middlewaresYaml}
      tls:
        certResolver: velix-le
  services:
    ${opts.name}:
      loadBalancer:
        servers:
          - url: "http://${opts.containerName}:${opts.containerPort}"
`;
}

/**
 * Rota de um app instalado direto no host (catálogo "host-install", ex.:
 * UniFi OS Server na 11443) — fora da rede velix-proxy, o Traefik chega pelo
 * IP da ponte do Docker no servidor (`host`; o Traefik do servidor do painel
 * não resolve host.docker.internal). O app só fala HTTPS com certificado autoassinado,
 * então `insecureSkipVerify` vale SÓ neste salto interno (servidor → ele
 * mesmo); o visitante continua com o Let's Encrypt do domínio.
 */
export function renderDynamicRouteToHostHttps(opts: { name: string; hostname: string; port: number; host?: string }): string {
  const t = `${opts.name}-host`;
  return `http:
  routers:
    ${opts.name}:
      rule: "Host(\`${opts.hostname}\`)"
      entryPoints:
        - websecure
      service: ${opts.name}
      middlewares:
        - ${VELIX_ERROR_MIDDLEWARE}
      tls:
        certResolver: velix-le
  services:
    ${opts.name}:
      loadBalancer:
        passHostHeader: true
        serversTransport: ${t}
        servers:
          - url: "https://${opts.host || 'host.docker.internal'}:${opts.port}"
  serversTransports:
    ${t}:
      insecureSkipVerify: true
`;
}

/** Arquivo da rota de repasse de um domínio (fora do padrão `<id>.yml`, então
 * o reconcileRoutes não a apaga junto com as rotas normais). */
export function forwardRouteFile(domainId: string): string {
  return `velix-fwd-${domainId}.yml`;
}

/**
 * Rota de repasse no servidor de ORIGEM durante uma mudança planejada: parte
 * da Cloudflare ainda manda visitantes pra cá por alguns segundos depois da
 * troca do DNS — antes a rota era apagada na hora e eles viam 404. Repassa por
 * HTTPS pro Traefik do destino com o mesmo nome (SNI + Host), que tem o
 * certificado do domínio. Temporária: some sozinha depois de alguns minutos
 * (reconcileRoutes). insecureSkipVerify porque o destino pode ainda estar
 * emitindo o certificado — é um salto de minutos entre os dois nós.
 */
export function renderForwardRoute(opts: { name: string; hostname: string; targetIp: string }): string {
  const n = `${opts.name}-fwd`;
  return `http:
  routers:
    ${n}:
      rule: "Host(\`${opts.hostname}\`)"
      entryPoints:
        - websecure
      service: ${n}
      tls:
        certResolver: velix-le
  services:
    ${n}:
      loadBalancer:
        passHostHeader: true
        serversTransport: ${n}
        servers:
          - url: "https://${opts.targetIp}"
  serversTransports:
    ${n}:
      serverName: "${opts.hostname}"
      insecureSkipVerify: true
`;
}

/** Extrai a versão do output de `traefik version` (ex.: "Version: 3.3.1"). */
export function parseTraefikVersion(output: string): string | null {
  const match = output.match(/Version:\s*v?([0-9]+\.[0-9]+\.[0-9]+)/i);
  return match ? match[1] : null;
}

/** Container do Traefik está rodando? (saída de `docker ps --filter ... --format '{{.Status}}'`) */
export function isContainerUp(statusOutput: string): boolean {
  return statusOutput.toLowerCase().includes('up');
}

/**
 * Substitui (ou adiciona) uma variável num conteúdo de .env, preservando todo
 * o resto do arquivo linha a linha.
 *
 * Usado por `syncSharedProxyCloudflareToken` para gravar CF_DNS_API_TOKEN no
 * .env do servidor local sem tocar em nenhuma outra linha — POSTGRES_PASSWORD,
 * JWT_SECRET e o resto continuam exatamente como estavam. Função pura de
 * propósito: testável sem SSH, e reaproveitável se algum outro fluxo precisar
 * editar uma variável remota sem reescrever o arquivo inteiro à mão.
 */
export function upsertEnvVar(envContent: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const hadTrailingNewline = envContent.endsWith('\n');
  const lines = envContent.split('\n');
  // split deixa uma string vazia no fim quando o conteúdo termina em \n —
  // removida aqui e reposta no final, senão a chave nova entraria depois dela.
  if (hadTrailingNewline && lines[lines.length - 1] === '') lines.pop();

  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx === -1) lines.push(line);
  else lines[idx] = line;

  return lines.join('\n') + (hadTrailingNewline || idx === -1 ? '\n' : '');
}

/** Lê o valor de uma chave num `.env` (par com `upsertEnvVar`) — null se ausente. */
export function getEnvVar(envContent: string, key: string): string | null {
  const line = envContent.split('\n').find((l) => l.startsWith(`${key}=`));
  return line === undefined ? null : line.slice(key.length + 1);
}

/** Traduz o log do Traefik (ACME/Cloudflare) para o motivo, em português, de o certificado não sair. */
export function explainAcmeLog(log: string): string | null {
  const lines = log.split('\n').filter((l) => /error|unable|failed|invalid|limit/i.test(l));
  if (lines.length === 0) return null;
  const text = lines.slice(-6).join('\n');
  if (/rate ?limit|too many (certificates|failed)/i.test(text)) return "O Let's Encrypt limitou os pedidos para este domínio (muitas tentativas). Aguarde algumas horas e tente de novo.";
  if (/CF_DNS_API_TOKEN|api token.*(missing|empty)|credentials.*(missing|empty)|missing.*(token|credentials)/i.test(text)) return 'O Traefik deste servidor está sem o token da Cloudflare. Reconecte a Cloudflare em Configurações e tente de novo.';
  if (/zone could not be found|could not find zone|no zone/i.test(text)) return 'A zona (DNS) deste domínio não está na conta Cloudflare conectada.';
  if (/(invalid|bad).*(token|credential|api)|authentication error|\b(9109|10000|6003|6103)\b|\b403\b|forbidden/i.test(text)) return 'A Cloudflare recusou o token (inválido ou sem permissão). Crie um token com Zone → DNS → Edit e Zone → Zone → Read e reconecte em Configurações.';
  if (/propagat|time limit exceeded|NXDOMAIN/i.test(text)) return 'O desafio DNS do certificado não propagou a tempo — confira o DNS do domínio e tente verificar de novo.';
  const last = lines[lines.length - 1];
  const msg = /(?:error|msg)="([^"]+)"/i.exec(last)?.[1] ?? last;
  return `Erro ao emitir o certificado: ${msg.slice(0, 200)}`;
}

/** A imagem do Traefik gravada no compose do servidor é mais antiga que a atual? (v3.3 não fala com o Docker 29:
 * "client version 1.24 is too old" — o provedor do Docker quebra e o log enche de erro.) */
export function traefikNeedsUpgrade(currentImage: string | null | undefined): boolean {
  if (!currentImage) return false;
  return currentImage.trim() !== TRAEFIK_IMAGE;
}

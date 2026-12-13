/** Funções puras do motor de implantação — sem I/O, testáveis sem servidor.
 * Ver applications.util.spec.ts (`npx ts-node src/applications/applications.util.spec.ts`). */

import * as jsYaml from 'js-yaml';
import type { PublishProtocol } from './port-publish.util';

export const APPS_ROOT = '/opt/velix/apps';

/** Slugs que a instala\u00e7\u00e3o raiz do pr\u00f3prio Velix j\u00e1 usa como project name
 * do Docker Compose (ver docker-compose.yml na raiz do reposit\u00f3rio) \u2014 um
 * projeto de usu\u00e1rio com esse slug rodaria `docker compose -p <slug>`
 * compartilhando o MESMO project name da instala\u00e7\u00e3o do sistema, e toda
 * atualiza\u00e7\u00e3o (`--remove-orphans`) apagaria os containers desse projeto
 * achando que eram \u00f3rf\u00e3os. "velix" est\u00e1 aqui por precau\u00e7\u00e3o hist\u00f3rica (era
 * o project name antes da corre\u00e7\u00e3o); "velix-system" \u00e9 o atual. */
// api/web: o código do painel mora em /opt/velix/apps/api e /web, a mesma pasta
// dos projetos — um projeto com esse nome cairia em cima dele (e do reserva).
export const RESERVED_PROJECT_SLUGS = new Set(['velix', 'velix-system', 'api', 'web']);

const COMBINING_DIACRITICS = /[\u0300-\u036f]/g;

/** Nome de diretório/projeto Docker Compose a partir do nome dado pelo usuário. */
export function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .normalize('NFD')
    .replace(COMBINING_DIACRITICS, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'app';
}

export function appDir(slug: string): string {
  return `${APPS_ROOT}/${slug}`;
}

/** Nome de serviço único dentro de um projeto (ex.: derivado do nome do
 * repositório Git) — dois repositórios implantados no mesmo projeto não podem
 * virar os dois "app". Mesmo padrão de desambiguação de `uniqueSlug`. */
export function uniqueServiceName(base: string, existingNames: string[]): string {
  const clean = slugify(base);
  if (!existingNames.includes(clean)) return clean;
  for (let i = 2; i < 100; i++) {
    const candidate = `${clean}-${i}`;
    if (!existingNames.includes(candidate)) return candidate;
  }
  return `${clean}-${Date.now()}`;
}

/** `docker ps --format '{{.Names}}|{{.Status}}'` → nome do container → texto
 * bruto do status (ex.: "Up 3 hours", "Exited (0) 2 days ago"). */
export function parseContainerStatuses(psOutput: string): Map<string, string> {
  return new Map(
    psOutput
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, ...rest] = line.split('|');
        return [name, rest.join('|')] as const;
      }),
  );
}

/** Nomes de container na saída de `docker ps` que começam com `${slug}_` —
 * fallback pra quando não há lista guardada de containers do projeto
 * (`Application.containerNames`/`ProjectService`, ambos adicionados depois
 * que alguns projetos já existiam, sem backfill retroativo). Todo container
 * do Velix segue esse padrão de nome (`renderCompose`/`GitDeployService`
 * sempre montam `${slug}_${serviceName}`), então o prefixo sozinho já basta
 * pra achar os containers de um projeto sem precisar de nenhum dado extra. */
export function containersByPrefix(psOutput: string, slug: string): string[] {
  const prefix = `${slug}_`;
  return [...parseContainerStatuses(psOutput).keys()].filter((name) => name.startsWith(prefix));
}

/** Todos os containers esperados aparecem "Up" na saída de
 * `docker ps --format '{{.Names}}|{{.Status}}'`? */
export function allContainersUp(psOutput: string, expectedNames: string[]): boolean {
  const statusByName = parseContainerStatuses(psOutput);
  return expectedNames.every((name) => (statusByName.get(name) ?? '').toLowerCase().includes('up'));
}

/** Status agregado de um projeto a partir do status real (docker ps) de cada
 * um dos seus serviços — usado pra corrigir `Application.status`/
 * `ProjectService.status` quando ficam desatualizados em relação ao Docker de
 * verdade (ex.: a API reiniciou no meio de um evento, ou o container caiu e
 * subiu de novo por conta própria, sem passar pelas ações do Velix). Todos
 * rodando → RUNNING; nenhum rodando → STOPPED; misto → ERROR (estado que
 * merece atenção, não é nem "no ar" nem "totalmente parado"). */
export function aggregateContainerStatus(containerNames: string[], psOutput: string): 'RUNNING' | 'STOPPED' | 'ERROR' {
  const statusByName = parseContainerStatuses(psOutput);
  const upCount = containerNames.filter((name) => (statusByName.get(name) ?? '').toLowerCase().includes('up')).length;
  if (upCount === containerNames.length) return 'RUNNING';
  if (upCount === 0) return 'STOPPED';
  return 'ERROR';
}

/** Mesma regra de `aggregateContainerStatus` (tudo rodando → RUNNING, nada
 * rodando → STOPPED, misto → ERROR), mas a partir do `ProjectService.status`
 * já salvo no banco em vez de reconsultar o Docker — usado depois de uma ação
 * num único serviço (`ApplicationsService.serviceAction`) pra manter
 * `Application.status` coerente na hora, sem esperar o próximo ciclo do
 * `reconcileServerApplications` (até 2min de atraso, o que fazia a lista de
 * projetos mostrar a cor errada até lá). */
export function aggregateStatusFromServiceStatuses(statuses: string[]): 'RUNNING' | 'STOPPED' | 'ERROR' {
  const runningCount = statuses.filter((s) => s === 'RUNNING').length;
  if (runningCount === 0) return 'STOPPED';
  if (runningCount === statuses.length) return 'RUNNING';
  return 'ERROR';
}

const DOCKER_SIZE_UNIT_TO_MB: Record<string, number> = { b: 1 / 1024 / 1024, kib: 1 / 1024, mib: 1, gib: 1024, tib: 1024 * 1024 };

/** "165.1MiB" → 165.1 (em MB). Unidade de `docker stats --format '{{.MemUsage}}'`. */
function parseDockerSizeMb(text: string): number | null {
  const m = text.trim().match(/^([\d.]+)\s*([a-zA-Z]+)$/);
  if (!m) return null;
  const mult = DOCKER_SIZE_UNIT_TO_MB[m[2].toLowerCase()];
  if (mult === undefined) return null;
  return Number(m[1]) * mult;
}

/** "165.1MiB / 11.65GiB" → memória usada/total em MB — formato de
 * `docker stats --format '{{.MemUsage}}'`. */
export function parseMemUsage(memUsage: string | null | undefined): { usedMb: number | null; totalMb: number | null } {
  if (!memUsage) return { usedMb: null, totalMb: null };
  const [usedRaw, totalRaw] = memUsage.split('/').map((s) => s.trim());
  return {
    usedMb: usedRaw ? parseDockerSizeMb(usedRaw) : null,
    totalMb: totalRaw ? parseDockerSizeMb(totalRaw) : null,
  };
}

/** "4.47%" → 4.47 — formato de `docker stats --format '{{.CPUPerc}}'`. */
export function parseCpuPercent(cpuPerc: string | null | undefined): number | null {
  if (!cpuPerc) return null;
  const n = Number(cpuPerc.replace('%', '').trim());
  return Number.isFinite(n) ? n : null;
}

// Unidades decimais (1000, não 1024) — `docker stats` usa esse padrão pra
// rede/bloco (`NetIO`/`BlockIO`), diferente de `MemUsage` (binário, ver
// DOCKER_SIZE_UNIT_TO_MB acima).
const DOCKER_SIZE_UNIT_TO_KB: Record<string, number> = { b: 1 / 1000, kb: 1, mb: 1000, gb: 1000 * 1000, tb: 1000 * 1000 * 1000 };

function parseDockerDecimalSizeKb(text: string): number | null {
  const m = text.trim().match(/^([\d.]+)\s*([a-zA-Z]+)$/);
  if (!m) return null;
  const mult = DOCKER_SIZE_UNIT_TO_KB[m[2].toLowerCase()];
  if (mult === undefined) return null;
  return Number(m[1]) * mult;
}

/** "796B / 1.26kB" → recebido/enviado em KB — formato de
 * `docker stats --format '{{.NetIO}}'`. */
export function parseNetIo(netIo: string | null | undefined): { rxKb: number | null; txKb: number | null } {
  if (!netIo) return { rxKb: null, txKb: null };
  const [rxRaw, txRaw] = netIo.split('/').map((s) => s.trim());
  return {
    rxKb: rxRaw ? parseDockerDecimalSizeKb(rxRaw) : null,
    txKb: txRaw ? parseDockerDecimalSizeKb(txRaw) : null,
  };
}

/** `ServiceMetricSample.netRxKb`/`netTxKb` guardam o total acumulado desde
 * que o container subiu (é o que `docker stats` reporta, não dá pra pedir
 * "só desde a última leitura"), então pra virar um sparkline de tráfego de
 * verdade precisa da TAXA — diferença entre amostras consecutivas dividida
 * pelo tempo entre elas. Primeira amostra (sem anterior pra comparar) e
 * queda no total (container reiniciou, contador zerou) viram `null` em vez
 * de um número negativo sem sentido. */
export function computeNetworkThroughputKb(
  samples: { netRxKb: number | null; netTxKb: number | null; capturedAt: Date }[],
): (number | null)[] {
  return samples.map((sample, i) => {
    if (i === 0) return null;
    const prev = samples[i - 1];
    if (sample.netRxKb == null || sample.netTxKb == null || prev.netRxKb == null || prev.netTxKb == null) return null;
    const elapsedSec = (sample.capturedAt.getTime() - prev.capturedAt.getTime()) / 1000;
    if (elapsedSec <= 0) return null;
    const deltaKb = sample.netRxKb - prev.netRxKb + (sample.netTxKb - prev.netTxKb);
    return deltaKb >= 0 ? deltaKb / elapsedSec : null;
  });
}

/** Parseia `docker inspect <container> --format '{{json .Config.ExposedPorts}}'`
 * (ex.: `{"3001/tcp":{}}`, ou `null` quando a imagem não declara nenhuma porta) —
 * fallback quando o manifesto não lista as portas do serviço. */
export function parseExposedPorts(dockerInspectOutput: string): { port: number; protocol: string }[] {
  try {
    const parsed = JSON.parse(dockerInspectOutput.trim());
    if (!parsed || typeof parsed !== 'object') return [];
    return Object.keys(parsed)
      .map((key) => {
        const [port, protocol] = key.split('/');
        return { port: Number(port), protocol: protocol || 'tcp' };
      })
      .filter((p) => Number.isFinite(p.port));
  } catch {
    return [];
  }
}

/** IPv4 loopback (127.0.0.0/8) codificado como no `local_address` de
 * `/proc/net/tcp`: os 4 bytes do endereço vêm em ordem little-endian, então o
 * PRIMEIRO octeto do IP de verdade é sempre os 2 últimos caracteres hex da
 * string (ex.: 127.0.0.1 → "0100007F", onde "7F" = 127). Uma porta só ouvindo
 * em loopback não é alcançável por fora do container (o Traefik conecta pela
 * rede Docker, não por loopback), então não serve como sugestão de domínio. */
function isLoopbackIPv4Hex(addressHex: string): boolean {
  return addressHex.length === 8 && addressHex.slice(-2).toUpperCase() === '7F';
}

/**
 * Portas TCP em LISTEN de verdade dentro do container, a partir do conteúdo
 * de `/proc/net/tcp`+`/proc/net/tcp6` (`docker exec <container> cat
 * /proc/net/tcp /proc/net/tcp6`). Existe porque `Config.ExposedPorts`
 * (`parseExposedPorts` acima) só reflete o que o Dockerfile declarou com
 * `EXPOSE` — muita imagem não declara nada (ou declara errado) mesmo com o
 * processo escutando normalmente, e a porta certa nunca aparecia como opção
 * na tela de domínio. Ler `/proc` direto reflete a realidade do processo,
 * não os metadados da imagem, e não depende de `netstat`/`ss` estarem
 * instalados (funciona em qualquer imagem Linux com um shell básico).
 */
export function parseListeningTcpPorts(procNetOutput: string): number[] {
  const ports = new Set<number>();
  for (const rawLine of procNetOutput.split('\n')) {
    const cols = rawLine.trim().split(/\s+/);
    // sl local_address rem_address st ...
    if (cols.length < 4) continue;
    const [, localAddress, , state] = cols;
    if (!localAddress?.includes(':') || state?.toUpperCase() !== '0A') continue; // 0A = TCP_LISTEN
    const [addressHex, portHex] = localAddress.split(':');
    if (isLoopbackIPv4Hex(addressHex)) continue;
    const port = parseInt(portHex, 16);
    if (Number.isInteger(port) && port > 0 && port < 65536) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

/**
 * Identificador de container vindo da URL, antes de entrar num comando shell.
 *
 * `containerId` chega como parâmetro de rota e era interpolado direto em
 * `sudo docker <ação> ${containerId}` executado por SSH como root. Um valor
 * como `abc%3B%20curl...` decodifica para `abc; curl...` e o `;` encerra o
 * comando — execução arbitrária como root no servidor gerenciado, por qualquer
 * usuário autenticado do painel.
 *
 * O Docker aceita nome (letras, números, `_`, `.`, `-`) ou hash hexadecimal, e
 * nada mais. Recusar o resto é mais simples e mais seguro que tentar escapar.
 */
export function isValidContainerRef(value: string): boolean {
  if (!value || value.length > 128) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}

interface ComposeFragment {
  servicesPart: string;
  /** Uma entrada = a linha da chave (`  <nome>:`) mais as linhas mais
   * indentadas que vierem abaixo dela. Agrupado, e não linha a linha, porque
   * volume replicado tem corpo (`driver: local`, `driver_opts:`, ...) e
   * deduplicar por LINHA colapsaria os corpos idênticos de dois volumes num
   * só, deixando o segundo volume com um bloco órfão e o YAML inválido. */
  volumeEntries: string[];
}

/** `renderCompose`/`renderGitCompose` sempre produzem o mesmo formato
 * determinístico (`services:\n<blocos>\n\n[volumes:\n<linhas>\n\n]networks:\n
 * velix-proxy:\n external: true\n`) — extrai as partes sem precisar de um
 * parser de YAML de verdade. */
// Só remove linhas em branco nas pontas — nunca espaços, porque a indentação
// da primeira linha (`  nome-do-serviço:`) faz parte do YAML.
function trimBlankLines(text: string): string {
  return text.replace(/^\n+/, '').replace(/\s+$/, '');
}

function parseComposeFragment(compose: string): ComposeFragment {
  const body = compose.replace(/^services:\n/, '');
  const volumesIdx = body.indexOf('\nvolumes:\n');
  if (volumesIdx === -1) {
    const networksIdx = body.indexOf('\nnetworks:\n');
    const servicesPart = trimBlankLines(networksIdx === -1 ? body : body.slice(0, networksIdx));
    return { servicesPart, volumeEntries: [] };
  }
  const servicesPart = trimBlankLines(body.slice(0, volumesIdx));
  const afterVolumes = body.slice(volumesIdx + '\nvolumes:\n'.length);
  const volumesEndIdx = afterVolumes.indexOf('\nnetworks:\n');
  const volumesBody = volumesEndIdx === -1 ? afterVolumes : afterVolumes.slice(0, volumesEndIdx);
  const volumeEntries: string[] = [];
  for (const line of volumesBody.split('\n').map((l) => l.trimEnd())) {
    if (line.trim().length === 0) continue;
    // Chave de topo do bloco (exatamente 2 espaços) abre uma entrada nova; o
    // que vier mais indentado é corpo da entrada aberta.
    if (/^ {2}\S/.test(line) || volumeEntries.length === 0) volumeEntries.push(line);
    else volumeEntries[volumeEntries.length - 1] += `\n${line}`;
  }
  return { servicesPart, volumeEntries };
}

/**
 * Um projeto pode reunir serviços de implantações diferentes (manifestos do
 * catálogo distintos, ou catálogo + Git) — mas o servidor só entende UM
 * `docker-compose.yml` por projeto (`docker compose -p <slug> up -d`). Junta
 * os composes já renderizados de cada implantação num compose só: um
 * `services:` com os blocos de todas, um `volumes:` deduplicado (dois
 * manifestos usando por acaso o mesmo nome de volume geram uma linha só,
 * igual ao comportamento já existente dentro de um manifesto), e um único
 * `networks: velix-proxy: external: true` no fim.
 */
export function mergeComposeFragments(composes: string[]): string {
  const fragments = composes.filter((c) => c.trim().length > 0).map(parseComposeFragment);
  if (fragments.length === 0) return '';

  const servicesBlock = fragments.map((f) => f.servicesPart).join('\n\n');
  const volumeEntries = Array.from(new Set(fragments.flatMap((f) => f.volumeEntries)));
  const volumesBlock = volumeEntries.length > 0 ? `\nvolumes:\n${volumeEntries.join('\n')}\n` : '';

  return `services:\n${servicesBlock}\n${volumesBlock}\nnetworks:\n  velix-proxy:\n    external: true\n`;
}

/**
 * Overrides de container que a aba "Avançado" da tela de serviço grava por
 * serviço (ver `ProjectService.advancedConfig`). De propósito SEM `replicas`:
 * todo serviço do Velix nasce com `container_name` fixo (Traefik, terminal,
 * stats e ações de start/stop/restart apontam pra esse nome) — e o Docker
 * Compose recusa `replicas > 1` junto com `container_name` fixo. Suportar
 * réplicas de verdade exigiria trocar esse roteamento inteiro pra DNS de
 * serviço (nome do serviço, não do container), o que muda terminal/stats/
 * ações também; não é só mais um campo, por isso fica de fora por enquanto.
 */
export interface AdvancedServiceConfig {
  /** `init: true` no compose — processo PID 1 (tini) reaping zumbis; sem
   * efeito nenhum além do sinalizador em si. */
  init?: boolean;
  /** Sobrescreve o CMD da imagem — string crua, forma shell do compose
   * (o Docker tokeniza sozinho, igual ao Dockerfile `CMD`). */
  command?: string;
  capAdd?: string[];
  capDrop?: string[];
  sysctls?: Record<string, string>;
  /** Teto de memória do container (MB) — `mem_limit`. Passou disso, o kernel
   * mata o processo do container, não o servidor inteiro. */
  memoryMb?: number;
  /** Teto de CPU em núcleos (0.5 = meio núcleo) — `cpus`. */
  cpus?: number;
  /** `network_mode: service:<outro-serviço>` — divide a rede do outro (ex.:
   * sidecar de egress). Só esta forma: `host`/`none` ficam de fora. */
  networkMode?: string;
}

/** Chaves que o Docker recusa num container com `network_mode: service:`/
 * `container:` — todas mexem na rede do próprio container, que não existe. */
const SHARED_NETWORK_CONFLICTS = ['networks', 'ports', 'expose', 'hostname', 'domainname', 'mac_address', 'dns', 'dns_search', 'extra_hosts', 'links'];

/** Serviço dono da rede quando a aba Avançado usa `network_mode:
 * service:<nome>`; `null` se o serviço tem rede própria. */
export function networkOwnerName(config: AdvancedServiceConfig | null | undefined): string | null {
  const match = config?.networkMode?.trim().match(/^service:(.+)$/);
  return match ? match[1] : null;
}

/**
 * Container pra onde a rota do Traefik de um serviço aponta. Serviço com rede
 * compartilhada não entra na rede `velix-proxy` (nem tem nome DNS nela) — quem
 * responde pela porta é o container do dono da rede, que divide a mesma pilha.
 */
export function routeContainerName(
  serviceName: string,
  services: { name: string; containerName: string; advancedConfig?: unknown }[],
): string | undefined {
  const service = services.find((s) => s.name === serviceName);
  if (!service) return undefined;
  const owner = networkOwnerName(service.advancedConfig as AdvancedServiceConfig | null);
  return (owner && services.find((s) => s.name === owner)?.containerName) || service.containerName;
}

/**
 * Aplica os overrides de `AdvancedServiceConfig` em cima do compose já
 * mesclado do projeto (saída de `mergeComposeFragments`) — chamado bem antes
 * de gravar o docker-compose.yml no servidor, depois de toda a lógica de
 * deploy/merge já ter rodado. Usa um parser de YAML de verdade (js-yaml, não
 * a manipulação de texto ingênua do resto deste arquivo) porque aqui
 * precisamos editar campos DENTRO do bloco de um serviço específico, não só
 * colar blocos inteiros um atrás do outro.
 *
 * Serviço sem entrada em `configs` (ou config vazia) sai idêntico ao que
 * entrou — não passa pelo round-trip do YAML, então zero risco de reformatar
 * serviços que ninguém tocou na aba Avançado.
 */
export function applyAdvancedConfigsToCompose(composeYaml: string, configs: Record<string, AdvancedServiceConfig | null | undefined>): string {
  const relevant = Object.entries(configs).filter(([, c]) => c && Object.keys(c).length > 0);
  if (!composeYaml.trim() || relevant.length === 0) return composeYaml;

  const doc = jsYaml.load(composeYaml) as { services?: Record<string, Record<string, unknown>> } | undefined;
  if (!doc?.services) return composeYaml;

  // Só re-serializa (e arrisca reformatar) se algum config bateu com um
  // serviço que existe de verdade no compose — config órfã de um serviço já
  // removido do projeto não pode custar um round-trip de YAML à toa.
  let touched = false;
  for (const [serviceName, config] of relevant) {
    const service = doc.services[serviceName];
    if (!service || !config) continue;
    touched = true;

    if (config.init) service.init = true;
    else delete service.init;

    if (config.command?.trim()) service.command = config.command.trim();
    else delete service.command;

    if (config.capAdd?.length) service.cap_add = config.capAdd;
    else delete service.cap_add;

    if (config.capDrop?.length) service.cap_drop = config.capDrop;
    else delete service.cap_drop;

    if (config.sysctls && Object.keys(config.sysctls).length > 0) service.sysctls = config.sysctls;
    else delete service.sysctls;

    if (config.memoryMb && config.memoryMb > 0) service.mem_limit = `${Math.round(config.memoryMb)}m`;
    else delete service.mem_limit;

    if (config.cpus && config.cpus > 0) service.cpus = Math.round(config.cpus * 100) / 100;
    else delete service.cpus;

    if (config.networkMode?.trim()) {
      service.network_mode = config.networkMode.trim();
      // O Docker recusa rede compartilhada junto de qualquer coisa que mexa na
      // rede do próprio container ("conflicting options: port exposing and the
      // container type network mode") — a rede, as portas e o hostname são os
      // do serviço dono. Porta publicada passa pro dono (mesma pilha de rede,
      // então o processo do sidecar responde nela igual).
      const owner = networkOwnerName(config);
      const ownerService = owner ? doc.services[owner] : undefined;
      if (Array.isArray(service.ports) && service.ports.length > 0 && ownerService) {
        const ownerPorts = Array.isArray(ownerService.ports) ? (ownerService.ports as unknown[]) : [];
        ownerService.ports = Array.from(new Set([...ownerPorts, ...(service.ports as unknown[])]));
      }
      for (const key of SHARED_NETWORK_CONFLICTS) delete service[key];
    } else delete service.network_mode;
  }

  if (!touched) return composeYaml;
  return jsYaml.dump(doc, { lineWidth: -1, noRefs: true });
}

/**
 * CIDR IPv4 pra restringir origem de uma porta publicada (ex.:
 * "203.0.113.4/32" pra um IP só, "10.0.0.0/24" pra um bloco). Só IPv4 de
 * propósito: os manifestos/infra do Velix são majoritariamente IPv4 hoje, e
 * validar IPv6 também deixaria passar formatos que a regra de ufw montada
 * em `syncPublishedPortFirewallCommand` não sabe lidar direito.
 */
export function isValidCidr(value: string): boolean {
  const match = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!match) return false;
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  return octets.every((o) => o >= 0 && o <= 255) && prefix >= 0 && prefix <= 32;
}

/**
 * Comando ufw pra sincronizar a regra de firewall de uma porta publicada —
 * sempre remove a regra anterior antes de aplicar a nova (mesmo que só a
 * origem tenha mudado, não a porta), pra nunca acumular regra órfã de uma
 * porta/origem que este serviço não usa mais. `null` quando não há nada pra
 * sincronizar (nunca publicado e continua sem publicar).
 *
 * Abrir a porta no firewall é aditivo ao bind do Docker, não substituto: o
 * container já escuta em todas as interfaces assim que publicado (`docker
 * run -p`), então SEM ufw ativo a porta já está acessível de fora — esta
 * regra só existe pra quando o servidor tem uma política padrão de negar
 * entrada (ufw ativo com default deny), o caso mais comum em servidor
 * gerenciado. Restringir por CIDR é responsabilidade do firewall — o Docker
 * não tem como filtrar por origem no bind em si.
 */
export function syncPublishedPortFirewallCommand(opts: {
  previousPort: number | null;
  previousCidr: string | null;
  /** Protocolo com que a porta anterior foi publicada — `null` (registro
   * antigo, de antes de existir a coluna) = TCP, que era o único possível. */
  previousProtocol?: PublishProtocol | null;
  port: number | null;
  cidr: string | null;
  protocol?: PublishProtocol;
}): string | null {
  const rule = (port: number, cidr: string | null, proto: 'tcp' | 'udp') =>
    cidr ? `allow from ${cidr} to any port ${port} proto ${proto}` : `allow ${port}/${proto}`;
  const protos = (p: PublishProtocol | null | undefined): ('tcp' | 'udp')[] => (p === 'both' ? ['tcp', 'udp'] : [p ?? 'tcp']);

  const commands: string[] = [];
  if (opts.previousPort) {
    // "|| true": apagar uma regra que não existe (nunca foi aplicada, ex.:
    // ufw instalado depois de já ter publicado a porta) sai com erro no ufw
    // — é limpeza best-effort, não pode derrubar o comando inteiro por isso.
    for (const proto of protos(opts.previousProtocol)) {
      commands.push(`sudo ufw delete ${rule(opts.previousPort, opts.previousCidr, proto)} || true`);
    }
  }
  if (opts.port) {
    for (const proto of protos(opts.protocol)) {
      commands.push(`sudo ufw ${rule(opts.port, opts.cidr, proto)}`);
    }
  }
  return commands.length > 0 ? commands.join(' && ') : null;
}

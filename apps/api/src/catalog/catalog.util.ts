/**
 * Formato nativo do Velix pra descrever uma aplicação implantável — todo
 * template, seja do catálogo oficial (hoje) ou de uma fonte externa (quando
 * existir), é convertido pra isso antes de qualquer implantação. Funções
 * puras (sem I/O) pra serem testáveis sem servidor — ver catalog.util.spec.ts.
 * A única exceção impura é `generateSecretValue` (usa random real).
 */

import { randomBytes } from 'crypto';
import { bindVolumesToSubvolume } from '../applications/replication-volumes.util';
import { portMappingLines, type PublishProtocol } from '../applications/port-publish.util';

export interface VelixManifestVolume {
  /** Nome lógico do volume — vira `${appSlug}_${name}` no compose renderizado. */
  name: string;
  containerPath: string;
}

export interface VelixManifestPort {
  port: number;
  protocol?: 'tcp' | 'udp';
  /** Porta sugerida por padrão quando o usuário associa um domínio a este serviço. */
  recommended?: boolean;
}

export interface VelixManifestConfigFile {
  /** Caminho DENTRO do container onde o arquivo é bind-montado (read-only). O
   * basename vira o nome do arquivo gravado no host em `config/<serviço>/`. */
  containerPath: string;
  /** Conteúdo do arquivo — interpola `{{secret:CHAVE}}`, `{{var:CHAVE}}` e
   * `{{service:NOME}}` igual ao `environment` de um serviço. */
  content: string;
}

export interface VelixManifestTlsCert {
  /** Caminho do certificado dentro do container (bind read-only). */
  certPath: string;
  /** Caminho da chave privada dentro do container (bind read-only). */
  keyPath: string;
  /** CN do par self-signed gerado no deploy; padrão `<slug> <serviço>`. */
  commonName?: string;
}

export interface VelixManifestVariable {
  /** Referenciada como `{{var:CHAVE}}` no `environment` de qualquer serviço do manifesto. */
  key: string;
  label: string;
  description?: string;
  type: 'text' | 'password' | 'number' | 'boolean' | 'select';
  options?: string[];
  default?: string;
  required?: boolean;
}

export interface VelixManifestService {
  /** Nome do serviço dentro do compose (ex.: "app"). */
  name: string;
  /** Nome de exibição do papel deste container no app (ex.: "Banco de dados") —
   * sem isso, cai num nome padrão por `name` (db, server, web...). */
  label?: string;
  image: string;
  /** Valores podem referenciar `{{secret:CHAVE}}` (ver `secrets` do manifesto),
   * `{{service:NOME}}` (nome de container de outro serviço do mesmo app) e
   * `{{var:CHAVE}}` (ver `variables` do serviço). */
  environment?: Record<string, string>;
  /** Valores configuráveis pelo usuário no assistente de implantação. */
  variables?: VelixManifestVariable[];
  volumes?: VelixManifestVolume[];
  /** Arquivos de configuração gravados no host (`config/<serviço>/<arquivo>`)
   * e bind-montados read-only no container. Usado por apps que precisam de um
   * arquivo de config próprio em vez de só variáveis de ambiente (ex.:
   * `mosquitto.conf`). Ver `renderConfigFiles`. */
  configFiles?: VelixManifestConfigFile[];
  /** Pede um certificado TLS self-signed gerado no deploy (openssl no
   * servidor), gravado em `config/<serviço>/tls/` e bind-montado read-only.
   * Ver `tlsCertSpecs`/`opensslSelfSignedCommand`. */
  tlsCert?: VelixManifestTlsCert;
  command?: string;
  /** Portas internas do container — usadas pelo assistente de domínio pra sugerir a porta certa. */
  ports?: VelixManifestPort[];
  /** Sinalizadores que a análise de segurança verifica antes de permitir implantar. */
  privileged?: boolean;
  networkMode?: 'host' | 'bridge';
  dockerSocket?: boolean;
  /** `cap_add` — lista fechada de capabilities Linux permitidas (ver
   * ALLOWED_CAPABILITIES em scanSecurityRisks); qualquer outra é bloqueada
   * na validação, não silenciosamente ignorada. Bem mais estreito que
   * `privileged` (que dá TODAS as capabilities de uma vez). */
  capabilities?: string[];
  /** `sysctls` do container — mesmo raciocínio de `capabilities`: específico
   * o bastante (rede) pra não ser um jeito disfarçado de pedir privileged. */
  sysctls?: Record<string, string>;
  /** Serviço opcional — o usuário escolhe incluir ou não na etapa "Componentes" do
   * assistente. Serviços sem essa flag (ou `false`) são sempre incluídos. */
  optional?: boolean;
  /** Nomes de outros serviços do mesmo manifesto que este serviço precisa pra funcionar
   * — viram `depends_on` no compose renderizado. Se um serviço opcional depende de outro
   * opcional ainda não selecionado, `resolveIncludedServices` inclui a dependência junto. */
  dependsOn?: string[];
}

export interface VelixManifestSecret {
  /** Referenciada como `{{secret:CHAVE}}` no `environment` de qualquer serviço do manifesto. */
  key: string;
  /** Bytes de aleatoriedade (base64url) — padrão 24 (~32 caracteres). */
  length?: number;
}

export interface VelixManifest {
  slug: string;
  name: string;
  description: string;
  category: string;
  version: string;
  icon: string;
  author: string;
  documentationUrl?: string;
  /** Repositório do projeto — mostrado na tela de detalhes do catálogo. */
  repositoryUrl?: string;
  /** Site oficial, quando diferente da documentação. */
  websiteUrl?: string;
  /** Capturas de tela do próprio projeto. Só URLs de fontes que o projeto já
   * publica (README no GitHub, site oficial) — o Velix não hospeda imagem de
   * aplicação de terceiro. */
  screenshots?: string[];
  minResources: { memoryMb: number };
  /** Apps cujos containers precisam andar juntos na mesma versão (ex.: Zabbix
   * server + web). `options` são as versões testadas; `tags` diz, por serviço,
   * como a versão vira tag da imagem (`{v}` = a versão escolhida). Sem isto, a
   * troca de versão só mexe no serviço principal. */
  versioning?: { default: string; options: string[]; tags: Record<string, string> };
  services: VelixManifestService[];
  /** Segredos gerados uma vez no deploy e injetados via arquivo de env (nunca no compose salvo). */
  secrets?: VelixManifestSecret[];
  /** Nome do serviço (em `services`) que recebe o domínio quando o usuário associa um. */
  primaryService: string;
  /** Porta dentro do container que o Traefik roteia (mesma coisa que o `ports[].recommended`
   * do `primaryService` — mantido pra compatibilidade com os manifestos de fase anterior). */
  primaryPort: number;
}

/** Porta que um app instalado no host abre. `public` = liberada pra internet
 * no ufw; as demais ficam só no servidor (ou, a da interface, só pras redes
 * Docker de onde o Traefik chega). */
export interface HostInstallPort {
  port: number;
  protocol: 'tcp' | 'udp';
  label: string;
  public: boolean;
  /** Sem ela o app não funciona — porta ocupada vira bloqueio na pré-checagem, não aviso. */
  required?: boolean;
}

/**
 * Tipo de catálogo "instalação oficial no servidor": o app NÃO é um compose —
 * roda com o instalador do próprio fabricante (scripts em
 * apps/api/host-scripts/<slug>/), fora do Docker do Velix. O UniFi OS Server
 * é o primeiro: a Ubiquiti não publica imagem Docker, só o instalador.
 */
export interface HostInstallManifest {
  kind: 'host-install';
  slug: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  author: string;
  documentationUrl?: string;
  websiteUrl?: string;
  minResources: { cpus: number; memoryMb: number; diskGb: number };
  recommendedResources: { cpus: number; memoryMb: number; diskGb: number };
  /** Sistemas testados (id do /etc/os-release + versão mínima) — fora disso é aviso, não bloqueio. */
  supportedOs: { id: string; minVersion: string }[];
  /** Versão mínima do Podman pedida pelo fabricante. */
  minPodman: string;
  /** Feed oficial de versões do fabricante (fw-update.ui.com, por produto). */
  versionFeed: { product: string };
  /** Porta HTTPS própria da interface — o Traefik publica no domínio do usuário. */
  uiPort: number;
  ports: HostInstallPort[];
  /** Avisos mostrados antes de instalar e na tela do projeto. */
  notes: string[];
  /** Comandos (como root) que o vigia do cluster usa: ligar no nó que
   * assume, desligar na cerca e conferir se está ligado. */
  cluster: { start: string; stop: string; check: string };
}

export type SecurityRiskLevel = 'low' | 'medium' | 'high' | 'blocked';

export interface SecurityFinding {
  level: SecurityRiskLevel;
  message: string;
}

/**
 * Capabilities Linux que um manifesto pode pedir via `capabilities` — lista
 * fechada, não uma allowlist de sugestão. Qualquer coisa fora daqui é
 * `blocked`, do mesmo jeito que `privileged`. Começa só com o que um
 * manifesto de verdade já precisa (WireGuard Easy, que cria interface de
 * rede — não dá pra rodar sem NET_ADMIN); adicionar outra só quando um
 * manifesto real precisar, não por especulação.
 */
const ALLOWED_CAPABILITIES = new Set(['NET_ADMIN']);

/** Analisa o manifesto por sinais de risco conhecidos antes de permitir a implantação. */
export function scanSecurityRisks(manifest: VelixManifest): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const service of manifest.services) {
    if (service.privileged) {
      findings.push({ level: 'blocked', message: `Serviço "${service.name}" pede modo privileged — bloqueado por padrão.` });
    }
    if (service.networkMode === 'host') {
      findings.push({ level: 'high', message: `Serviço "${service.name}" usa network_mode: host — expõe todas as portas do servidor.` });
    }
    if (service.dockerSocket) {
      findings.push({
        level: 'medium',
        message: `Serviço "${service.name}" acessa o socket do Docker — dá controle total sobre containers do servidor. Necessário pra ferramentas de gerenciamento de containers; confirme que confia na imagem.`,
      });
    }
    for (const cap of service.capabilities ?? []) {
      if (!ALLOWED_CAPABILITIES.has(cap)) {
        findings.push({ level: 'blocked', message: `Serviço "${service.name}" pede a capability "${cap}", fora da lista permitida — bloqueado por padrão.` });
      } else {
        findings.push({ level: 'medium', message: `Serviço "${service.name}" pede a capability "${cap}" (necessária pra função do app, ex.: criar interface de rede).` });
      }
    }
    if (/:latest$/.test(service.image) || !service.image.includes(':')) {
      findings.push({ level: 'low', message: `Serviço "${service.name}" não fixa uma versão da imagem (tag "latest").` });
    }
  }
  return findings;
}

export function highestRiskLevel(findings: SecurityFinding[]): SecurityRiskLevel {
  if (findings.some((f) => f.level === 'blocked')) return 'blocked';
  if (findings.some((f) => f.level === 'high')) return 'high';
  if (findings.some((f) => f.level === 'medium')) return 'medium';
  if (findings.some((f) => f.level === 'low')) return 'low';
  return 'low';
}

export interface ManifestValidation {
  ok: boolean;
  errors: string[];
}

/** Validação estrutural — o manifesto referencia o que diz referenciar. */
export function validateManifest(manifest: VelixManifest): ManifestValidation {
  const errors: string[] = [];
  if (manifest.services.length === 0) errors.push('Manifesto sem nenhum serviço.');
  if (!manifest.services.some((s) => s.name === manifest.primaryService)) {
    errors.push(`primaryService "${manifest.primaryService}" não corresponde a nenhum serviço declarado.`);
  }
  const names = new Set<string>();
  for (const s of manifest.services) {
    if (names.has(s.name)) errors.push(`Nome de serviço duplicado: "${s.name}".`);
    names.add(s.name);
    if (!s.image.trim()) errors.push(`Serviço "${s.name}" sem imagem.`);
  }
  for (const s of manifest.services) {
    for (const dep of s.dependsOn ?? []) {
      if (!names.has(dep)) errors.push(`Serviço "${s.name}" depende de "${dep}", que não existe no manifesto.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Serviços sempre incluídos no deploy (não aparecem como opção no assistente). */
export function requiredServices(manifest: VelixManifest): VelixManifestService[] {
  return manifest.services.filter((s) => !s.optional);
}

/** Serviços que o usuário pode escolher incluir ou não na etapa "Componentes". */
export function optionalServices(manifest: VelixManifest): VelixManifestService[] {
  return manifest.services.filter((s) => s.optional);
}

/**
 * Obrigatórios + opcionais escolhidos, com as dependências deles resolvidas em
 * cascata (se um opcional selecionado depende de outro opcional, este último
 * entra junto mesmo sem estar na lista — senão o compose citaria um serviço
 * ausente). Ordem não importa aqui, só o conjunto final.
 */
export function resolveIncludedServices(manifest: VelixManifest, selectedOptional: string[] = []): VelixManifestService[] {
  const byName = new Map(manifest.services.map((s) => [s.name, s]));
  const included = new Set<string>(requiredServices(manifest).map((s) => s.name));
  for (const name of selectedOptional) if (byName.has(name)) included.add(name);

  let changed = true;
  while (changed) {
    changed = false;
    for (const name of Array.from(included)) {
      for (const dep of byName.get(name)?.dependsOn ?? []) {
        if (!included.has(dep)) {
          included.add(dep);
          changed = true;
        }
      }
    }
  }

  return manifest.services.filter((s) => included.has(s.name));
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

const SECRET_REF = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;
const SERVICE_REF = /\{\{service:([A-Za-z0-9_-]+)\}\}/g;
const VAR_REF = /\{\{var:([A-Za-z0-9_]+)\}\}/g;

/** Resolve `{{secret:CHAVE}}`, `{{service:NOME}}` e `{{var:CHAVE}}` num valor de variável de ambiente. */
export function interpolate(
  value: string,
  appSlug: string,
  secretsMap: Record<string, string>,
  variablesMap: Record<string, string> = {},
): string {
  return value
    .replace(SECRET_REF, (_, key) => secretsMap[key] ?? '')
    .replace(SERVICE_REF, (_, name) => `${appSlug}_${name}`)
    .replace(VAR_REF, (_, key) => variablesMap[key] ?? '');
}

/** Junta o valor enviado pelo usuário com o padrão de cada variável declarada no manifesto. */
export function resolveVariables(manifest: VelixManifest, userValues: Record<string, string> = {}): Record<string, string> {
  const map: Record<string, string> = {};
  for (const s of manifest.services) {
    for (const v of s.variables ?? []) map[v.key] = userValues[v.key] ?? v.default ?? '';
  }
  return map;
}

/** Troca só a tag de uma referência de imagem Docker, sem confundir com a
 * porta de um registry privado (`host:5000/repo`, onde o `:` antes da `/`
 * não é tag nenhuma). Sem tag nenhuma hoje, só adiciona. */
export function withImageTag(image: string, tag: string): string {
  const lastColon = image.lastIndexOf(':');
  if (lastColon === -1) return `${image}:${tag}`;
  const afterColon = image.slice(lastColon + 1);
  if (afterColon.includes('/')) return `${image}:${tag}`;
  return `${image.slice(0, lastColon)}:${tag}`;
}

/** Aplica as duas customizações que o assistente de implantação permite por
 * cima do manifesto do catálogo — versão de imagem diferente da fixada no
 * manifesto, e variáveis de ambiente extras não declaradas por ele — sempre
 * só no serviço principal (`primaryService`), que é quem a tela de
 * "Variáveis" trata como o alvo dessas duas opções. Sem override nenhum,
 * devolve o manifesto original sem clonar nada. */
export function applyDeployCustomizations(
  manifest: VelixManifest,
  overrides: { imageTag?: string; extraEnv?: Record<string, string> },
): VelixManifest {
  const hasImageTag = !!overrides.imageTag?.trim();
  const hasExtraEnv = !!overrides.extraEnv && Object.keys(overrides.extraEnv).length > 0;
  if (!hasImageTag && !hasExtraEnv) return manifest;
  const versioning = manifest.versioning;

  return {
    ...manifest,
    services: manifest.services.map((s) => {
      // App versionado: todos os containers da família trocam juntos, senão
      // server e web ficam em versões diferentes e o app não sobe.
      const template = versioning?.tags[s.name];
      if (hasImageTag && template) {
        const image = withImageTag(s.image, template.replace('{v}', overrides.imageTag!.trim()));
        return s.name === manifest.primaryService && hasExtraEnv ? { ...s, image, environment: { ...s.environment, ...overrides.extraEnv } } : { ...s, image };
      }
      if (s.name !== manifest.primaryService) return s;
      return {
        ...s,
        image: hasImageTag ? withImageTag(s.image, overrides.imageTag!.trim()) : s.image,
        environment: hasExtraEnv ? { ...s.environment, ...overrides.extraEnv } : s.environment,
      };
    }),
  };
}

/** Todas as variáveis configuráveis do manifesto (todos os serviços), pra montar o formulário do assistente. */
export function allVariables(manifest: VelixManifest): VelixManifestVariable[] {
  return manifest.services.flatMap((s) => s.variables ?? []);
}

/** Único ponto impuro deste arquivo — geração de senha/token aleatório de verdade. */
export function generateSecretValue(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

/** Gera o valor de cada segredo declarado no manifesto (uma vez por deploy) —
 * ou usa o valor que o usuário digitou, quando ele escolheu não deixar
 * gerar automático (ex.: senha root customizada na hora de criar um banco). */
export function resolveSecrets(manifest: VelixManifest, overrides: Record<string, string> = {}): Record<string, string> {
  const map: Record<string, string> = {};
  for (const s of manifest.secrets ?? []) map[s.key] = overrides[s.key]?.trim() || generateSecretValue(s.length);
  return map;
}

function renderEnvironment(env: Record<string, string> | undefined, appSlug: string, variablesMap: Record<string, string>): string {
  if (!env || Object.keys(env).length === 0) return '';
  const lines = Object.entries(env).map(([k, v]) => `  - ${k}=${interpolate(v, appSlug, {}, variablesMap)}`);
  return `\n    environment:\n${indent(lines.join('\n'), 2)}`;
}

function renderVolumes(
  appSlug: string,
  volumes?: VelixManifestVolume[],
  extra?: { name: string; containerPath: string }[],
  /** Linhas de bind já formatadas (`- ./host:/container:ro`) — arquivos de
   * config e certificados, que moram no diretório do app no host, não em
   * volumes Docker nomeados. Vêm primeiro pra ficarem visíveis no topo. */
  binds?: string[],
): string {
  const named = [...(volumes ?? []), ...(extra ?? [])].map((v) => `  - ${appSlug}_${v.name}:${v.containerPath}`);
  const all = [...(binds ?? []), ...named];
  if (all.length === 0) return '';
  return `\n    volumes:\n${indent(all.join('\n'), 2)}`;
}

export interface ServiceBindMount {
  /** Caminho no host, relativo ao diretório do app (o compose roda com `cd` lá). */
  hostRelPath: string;
  containerPath: string;
  kind: 'config' | 'tls-cert' | 'tls-key';
}

/** Bind mounts read-only de um serviço: um por `configFiles` e dois para o
 * `tlsCert` (cert + chave). Fonte única de verdade compartilhada entre o
 * `renderCompose` (que emite as linhas) e o pipeline de deploy (que grava os
 * arquivos de config e gera o certificado). */
export function serviceBindMounts(service: VelixManifestService): ServiceBindMount[] {
  const mounts: ServiceBindMount[] = [];
  for (const f of service.configFiles ?? []) {
    const base = f.containerPath.slice(f.containerPath.lastIndexOf('/') + 1);
    mounts.push({ hostRelPath: `config/${service.name}/${base}`, containerPath: f.containerPath, kind: 'config' });
  }
  if (service.tlsCert) {
    mounts.push({ hostRelPath: `config/${service.name}/tls/cert.pem`, containerPath: service.tlsCert.certPath, kind: 'tls-cert' });
    mounts.push({ hostRelPath: `config/${service.name}/tls/key.pem`, containerPath: service.tlsCert.keyPath, kind: 'tls-key' });
  }
  return mounts;
}

function renderBindLines(service: VelixManifestService): string[] {
  return serviceBindMounts(service).map((m) => `  - ./${m.hostRelPath}:${m.containerPath}:ro`);
}

/** A validação de `capabilities` (lista fechada, `blocked` fora dela) já
 * rodou antes de chegar aqui — ver `scanSecurityRisks`/`applications.service.ts`.
 * Esta função só renderiza, não decide se pode. */
function renderCapabilities(capabilities?: string[]): string {
  if (!capabilities || capabilities.length === 0) return '';
  const lines = capabilities.map((c) => `  - ${c}`);
  return `\n    cap_add:\n${indent(lines.join('\n'), 2)}`;
}

function renderSysctls(sysctls?: Record<string, string>): string {
  if (!sysctls || Object.keys(sysctls).length === 0) return '';
  const lines = Object.entries(sysctls).map(([k, v]) => `  - ${k}=${v}`);
  return `\n    sysctls:\n${indent(lines.join('\n'), 2)}`;
}

/**
 * Renderiza o docker-compose.yml da implantação — string pura, sem I/O.
 * Quando o manifesto declara segredos, NENHUM serviço leva `environment:` inline
 * (mesmo os sem segredo) — todos passam por `env_file` pra manter o compose
 * salvo em texto puro no banco livre de qualquer valor sensível. Os arquivos de
 * env de verdade (com os valores resolvidos) são gerados por `renderServiceEnvFiles`
 * e escritos no servidor separadamente, nunca guardados no banco.
 */
function renderDependsOn(dependsOn: string[] | undefined, includedNames: Set<string>): string {
  const deps = (dependsOn ?? []).filter((d) => includedNames.has(d));
  if (deps.length === 0) return '';
  return `\n    depends_on:\n${deps.map((d) => `      - ${d}`).join('\n')}`;
}

/** Publica a porta do container num host port — usado só quando o usuário
 * pede explicitamente ("Publicar porta" na tela do serviço), pra acessar o
 * banco direto de um cliente de fora sem passar pelo Traefik (que só roteia
 * HTTP/HTTPS, não protocolos de banco). Sem isso, todo serviço fica só na
 * rede interna `velix-proxy`, de propósito (menos superfície exposta).
 * `/udp` no sufixo quando a porta recomendada do serviço é UDP (ex.: a porta
 * de dados do WireGuard) — sem isso a publicação sempre saía como TCP, e uma
 * porta UDP publicada como TCP simplesmente não recebe nenhum pacote. */
function renderHostPort(hostPort: HostPortSpec | undefined, ports: VelixManifestPort[] | undefined): string {
  const spec = typeof hostPort === 'number' ? { port: hostPort } : hostPort;
  // Porta interna escolhida pelo usuário vence a resolvida pelo manifesto.
  const port = spec?.containerPort
    ? (ports?.find((p) => p.port === spec.containerPort) ?? { port: spec.containerPort })
    : resolveContainerPort(ports, spec?.protocol);
  if (!spec?.port || !port) return '';
  const protocol: PublishProtocol = spec.protocol ?? port.protocol ?? 'tcp';
  return `\n    ports:\n${portMappingLines(spec.port, port.port, protocol)}`;
}

/** Porta do container a publicar. Sem protocolo pedido, a recomendada (ou a
 * primeira) do manifesto — comportamento de sempre. Com protocolo pedido,
 * prefere uma porta declarada nesse protocolo (ex.: qBittorrent 6881/udp em
 * vez da web 8080), caindo na recomendada se o manifesto não declara nenhuma.
 * 'both' procura uma porta UDP declarada (quem pede TCP+UDP quase sempre
 * está mirando o serviço UDP, ex.: 6881 do BitTorrent). */
export function resolveContainerPort(ports: VelixManifestPort[] | undefined, protocol?: PublishProtocol): VelixManifestPort | undefined {
  const fallback = ports?.find((p) => p.recommended) ?? ports?.[0];
  if (!protocol || !ports) return fallback;
  const wanted = protocol === 'both' ? 'udp' : protocol;
  const matches = (p: VelixManifestPort) => (p.protocol ?? 'tcp') === wanted;
  if (fallback && matches(fallback)) return fallback;
  return ports.find(matches) ?? fallback;
}

/** Porta do host por serviço — número puro mantém o comportamento antigo
 * (protocolo vem do manifesto). */
export type HostPortSpec = number | { port: number; protocol?: PublishProtocol; containerPort?: number };

export function renderCompose(
  manifest: VelixManifest,
  appSlug: string,
  variablesMap: Record<string, string> = {},
  selectedOptional: string[] = [],
  hostPorts: Record<string, HostPortSpec> = {},
  /** Nome real do volume Docker já existente a reaproveitar em vez de criar um
   * novo (chave = nome do volume no manifesto, ex.: "db-data") — usado só ao
   * mover um deployment pra outro projeto (`moveDeployment`). Sem isso, o
   * volume nasceria vazio com o nome derivado do slug novo, perdendo acesso
   * aos dados gravados sob o slug antigo. */
  volumeNameOverrides: Record<string, string> = {},
  /** Nomes curtos dos volumes a REPLICAR (por serviço): esses saem como
   * `driver_opts` bind apontando pro subvolume btrfs `@live/<slug>/<volume>`;
   * os demais continuam volumes Docker nomeados comuns. Lista vazia = YAML
   * idêntico ao de hoje. Granularidade é o volume/serviço, não o projeto. */
  replicatedVolumes: string[] = [],
  /** Volumes Docker nomeados que o usuário adicionou à mão pela aba
   * Armazenamento, além dos que o manifesto declara. Chave = nome do serviço.
   * Reaplicado em todo call site pra não sumir quando o compose é recalculado
   * a partir do manifesto. Mapa vazio = YAML idêntico ao de hoje. */
  extraVolumes: Record<string, { name: string; containerPath: string }[]> = {},
): string {
  const usesSecrets = (manifest.secrets?.length ?? 0) > 0;
  const included = resolveIncludedServices(manifest, selectedOptional);
  const includedNames = new Set(included.map((s) => s.name));

  const serviceBlocks = included
    .map((s) => {
      const containerName = `${appSlug}_${s.name}`;
      const command = s.command ? `\n    command: ${s.command}` : '';
      const envBlock =
        usesSecrets && s.environment && Object.keys(s.environment).length > 0
          ? `\n    env_file:\n      - ./secrets/${s.name}.env`
          : renderEnvironment(s.environment, appSlug, variablesMap);
      const portBlock = renderHostPort(hostPorts[s.name], s.ports);
      return `  ${s.name}:
    image: ${s.image}
    container_name: ${containerName}
    restart: unless-stopped${command}${envBlock}${renderVolumes(appSlug, s.volumes, extraVolumes[s.name], renderBindLines(s))}${renderCapabilities(s.capabilities)}${renderSysctls(s.sysctls)}${renderDependsOn(s.dependsOn, includedNames)}${portBlock}
    networks:
      - velix-proxy`;
    })
    .join('\n\n');

  // Nome de volume repetido entre serviços (ex.: `app` e `cron` compartilhando o
  // mesmo diretório do Nextcloud) deve virar UM volume top-level só, não um por serviço.
  const volumeNames = Array.from(
    new Set(
      included.flatMap((s) => [
        ...(s.volumes ?? []).map((v) => v.name),
        ...(extraVolumes[s.name] ?? []).map((v) => v.name),
      ]),
    ),
  );
  const replSet = new Set(replicatedVolumes);
  const volumesBlock =
    volumeNames.length === 0
      ? ''
      : `\nvolumes:\n${volumeNames
          .map((n) =>
            // Volume replicado: bind pro subvolume btrfs. volumeNameOverrides
            // (reaproveitar volume Docker de outro projeto) não se aplica —
            // volume replicado nasce com dados frescos no subvolume.
            replSet.has(n)
              ? bindVolumesToSubvolume([n], appSlug)
              : volumeNameOverrides[n]
                ? `  ${appSlug}_${n}:\n    name: ${volumeNameOverrides[n]}`
                : `  ${appSlug}_${n}:`,
          )
          .join('\n')}\n`;

  return `services:
${serviceBlocks}
${volumesBlock}
networks:
  velix-proxy:
    external: true
`;
}

/** Conteúdo de cada arquivo `secrets/<serviço>.env` — com os valores JÁ resolvidos.
 * Só existe quando o manifesto declara segredos (ver `renderCompose`). */
export function renderServiceEnvFiles(
  manifest: VelixManifest,
  appSlug: string,
  secretsMap: Record<string, string>,
  variablesMap: Record<string, string> = {},
  selectedOptional: string[] = [],
): Record<string, string> {
  if (!manifest.secrets || manifest.secrets.length === 0) return {};
  const included = resolveIncludedServices(manifest, selectedOptional);
  const files: Record<string, string> = {};
  for (const s of included) {
    if (!s.environment || Object.keys(s.environment).length === 0) continue;
    const lines = Object.entries(s.environment).map(([k, v]) => `${k}=${interpolate(v, appSlug, secretsMap, variablesMap)}`);
    files[s.name] = lines.join('\n') + '\n';
  }
  return files;
}

/** Conteúdo de cada arquivo de config declarado por `configFiles`, com as
 * referências (`{{secret}}`/`{{var}}`/`{{service}}`) já resolvidas. Chave =
 * caminho relativo ao diretório do app no host (ex.:
 * `config/mosquitto/mosquitto.conf`), igual ao `hostRelPath` de
 * `serviceBindMounts`. O pipeline de deploy grava cada um antes do `up`. */
export function renderConfigFiles(
  manifest: VelixManifest,
  appSlug: string,
  secretsMap: Record<string, string> = {},
  variablesMap: Record<string, string> = {},
  selectedOptional: string[] = [],
): Record<string, string> {
  const included = resolveIncludedServices(manifest, selectedOptional);
  const files: Record<string, string> = {};
  for (const s of included) {
    for (const m of serviceBindMounts(s)) {
      if (m.kind !== 'config') continue;
      const file = s.configFiles?.find((f) => f.containerPath === m.containerPath);
      if (file) files[m.hostRelPath] = interpolate(file.content, appSlug, secretsMap, variablesMap);
    }
  }
  return files;
}

export interface TlsCertSpec {
  /** Caminhos relativos ao diretório do app no host (iguais ao `hostRelPath`). */
  certRelPath: string;
  keyRelPath: string;
  commonName: string;
}

/** Certificados TLS self-signed a gerar no deploy — um por serviço com
 * `tlsCert`. Caminhos relativos ao diretório do app; o pipeline passa cada um
 * por `opensslSelfSignedCommand`. */
export function tlsCertSpecs(manifest: VelixManifest, appSlug: string, selectedOptional: string[] = []): TlsCertSpec[] {
  const included = resolveIncludedServices(manifest, selectedOptional);
  const specs: TlsCertSpec[] = [];
  for (const s of included) {
    if (!s.tlsCert) continue;
    specs.push({
      certRelPath: `config/${s.name}/tls/cert.pem`,
      keyRelPath: `config/${s.name}/tls/key.pem`,
      commonName: s.tlsCert.commonName ?? `${appSlug} ${s.name}`,
    });
  }
  return specs;
}

/** Comando shell (idempotente) que gera o par self-signed no servidor via
 * openssl, só se ainda não existir — string pura, sem I/O, pra ser testável.
 * `dir` é o diretório absoluto do app no servidor. O CN é higienizado pra não
 * quebrar o `-subj` (sem `/`, aspas ou caracteres de controle). Modo 644 nos
 * dois porque o mosquitto roda como uid 1883 dentro do container e precisa ler
 * os arquivos bind-montados do host. */
export function opensslSelfSignedCommand(dir: string, spec: TlsCertSpec): string {
  const cert = `${dir}/${spec.certRelPath}`;
  const key = `${dir}/${spec.keyRelPath}`;
  const certDir = cert.slice(0, cert.lastIndexOf('/'));
  const cn = spec.commonName.replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 64) || 'Velix';
  return (
    `sudo mkdir -p ${certDir} && [ -f ${cert} ] || ` +
    `(sudo openssl req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${cert} ` +
    `-days 3650 -subj "/CN=${cn}" && sudo chmod 644 ${cert} ${key})`
  );
}

const DB_NAME_ENV_KEYS = ['MYSQL_DATABASE', 'MARIADB_DATABASE', 'POSTGRES_DB'];

/**
 * Nome real do banco de um serviço implantado — lê o valor efetivo da env que
 * define o banco no manifesto, em vez de assumir que existe uma variável
 * `DATABASE_NAME` preenchida pelo usuário. Vários manifestos do catálogo
 * fixam o nome do banco direto no `environment` (ex.: Ghost, WordPress,
 * Nextcloud usam `MYSQL_DATABASE: 'ghost'`/`'wordpress'`/`'nextcloud'`, sem
 * variável nenhuma) — backup, console, túnel e import de `.sql` caíam todos
 * no fallback errado `'app'` pra esses bancos e falhavam com "Unknown
 * database". `'app'` continua sendo o fallback final: cobre implantações Git
 * (sem manifesto) e o caso normal de `DATABASE_NAME` como variável mesmo.
 */
export function resolvedDatabaseName(
  manifest: VelixManifest | null,
  serviceName: string,
  variablesMap: Record<string, string> = {},
): string {
  const service = manifest?.services.find((s) => s.name === serviceName);
  const envKey = DB_NAME_ENV_KEYS.find((k) => service?.environment?.[k]);
  const resolved = envKey ? interpolate(service!.environment![envKey], '', {}, variablesMap) : '';
  return resolved || variablesMap.DATABASE_NAME || 'app';
}

/** Nome do container que recebe tráfego do Traefik quando um domínio é associado. */
export function primaryContainerName(manifest: VelixManifest, appSlug: string): string {
  return `${appSlug}_${manifest.primaryService}`;
}

/** Portas internas conhecidas de um serviço (do manifesto), com a recomendada primeiro. */
export function servicePorts(manifest: VelixManifest, serviceName: string): VelixManifestPort[] {
  const service = manifest.services.find((s) => s.name === serviceName);
  const ports = service?.ports ?? [];
  return [...ports].sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended));
}

const ROLE_LABELS: Record<string, string> = {
  db: 'Banco de dados',
  database: 'Banco de dados',
  postgres: 'Banco de dados',
  mysql: 'Banco de dados',
  mariadb: 'Banco de dados',
  mongo: 'Banco de dados',
  redis: 'Cache',
  cache: 'Cache',
  server: 'Servidor',
  web: 'Interface web',
  app: 'Aplicação',
  worker: 'Worker',
  queue: 'Fila',
};

/** Papel legível de um container do manifesto ("Banco de dados", "Servidor"...). */
export function serviceRoleLabel(service: { name: string; label?: string }): string {
  if (service.label) return service.label;
  return ROLE_LABELS[service.name.toLowerCase()] ?? service.name.charAt(0).toUpperCase() + service.name.slice(1);
}

/** Padrão de "forma" de uma tag: dígitos viram \d+ (ex.: `v2.2.1` → ^v\d+\.\d+\.\d+$, `alpine-7.0.31` → ^alpine-\d+\.\d+\.\d+$). */
function tagShape(tag: string): RegExp {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+/g, '\\d+');
  return new RegExp(`^${escaped}$`);
}

const numbersOf = (t: string) => (t.match(/\d+/g) ?? []).map(Number);

/** De todas as tags do registro, as que têm a mesma "forma" da tag atual (estáveis, sem -rc/-beta), da mais nova
 * pra mais antiga. Sem tag atual reconhecível, devolve as que parecem versão (x.y[.z]). */
export function pickVersionTags(currentTag: string, tags: string[], limit = 20): string[] {
  const shape = tagShape(currentTag);
  const stable = (t: string) => !/(rc|beta|alpha|dev|nightly|edge|snapshot|preview|latest|main|master|sha|unstable)/i.test(t);
  const matches = tags.filter((t) => shape.test(t) && stable(t));
  const picked = matches.length > 0 ? matches : tags.filter((t) => /^v?\d+(\.\d+){1,3}$/.test(t));
  const sorted = [...new Set(picked)].sort((a, b) => {
    const x = numbersOf(a);
    const y = numbersOf(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (y[i] ?? -1) - (x[i] ?? -1);
      if (d !== 0) return d;
    }
    return 0;
  });
  return sorted.slice(0, limit);
}

/** Imagem de cada serviço como está NO SERVIDOR (guardada no deploy): refazer o compose a partir do manifesto do
 * catálogo sem isto voltava a versão pro padrão do catálogo (ex.: Grafana escolhido em 10.4 virava 11.4 ao
 * publicar uma porta). */
export function applyStoredImages(manifest: VelixManifest, stored: { name: string; image: string }[]): VelixManifest {
  const byName = new Map(stored.map((s) => [s.name, s.image]));
  return { ...manifest, services: manifest.services.map((s) => ({ ...s, image: byName.get(s.name) ?? s.image })) };
}

/** Separa "repo" e "tag" de uma referência de imagem (sem tag = latest). */
export function splitImage(image: string): { repo: string; tag: string } {
  const last = image.lastIndexOf(':');
  if (last === -1 || image.slice(last + 1).includes('/')) return { repo: image, tag: 'latest' };
  return { repo: image.slice(0, last), tag: image.slice(last + 1) };
}

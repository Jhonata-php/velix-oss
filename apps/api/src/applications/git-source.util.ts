/** Funções puras do fluxo de implantação a partir de repositório Git — sem I/O,
 * testáveis sem servidor. Ver git-source.util.spec.ts. */

import { bindVolumesToSubvolume } from './replication-volumes.util';
import { portMappingLines, type PublishProtocol } from './port-publish.util';

export type BuildMethod = 'dockerfile' | 'nixpacks';

export interface GitSource {
  repoUrl: string;
  gitRef: string;
  buildMethod: BuildMethod;
  dockerfilePath?: string;
  token?: string;
}

const ALLOWED_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'];

/**
 * Só HTTPS e só forjas conhecidas.
 *
 * A URL entra num comando `git clone` executado por SSH no servidor do usuário.
 * Aceitar esquemas arbitrários abriria `ext::`, `file://` e afins — o transporte
 * `ext::` do git executa um comando local, o que transformaria este campo numa
 * execução remota de comando disfarçada de URL. Restringir a lista é mais
 * simples e mais seguro que tentar escapar tudo depois.
 */
export function validateRepoUrl(raw: string): { ok: true; url: string; host: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Informe a URL completa do repositório (ex.: https://github.com/usuario/projeto)' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Use uma URL https:// — outros esquemas não são aceitos por segurança' };
  }
  if (!ALLOWED_HOSTS.includes(parsed.hostname)) {
    return { ok: false, error: `Repositórios são aceitos apenas de: ${ALLOWED_HOSTS.join(', ')}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Não coloque usuário ou senha na URL — use o campo de token de acesso' };
  }
  // Sem query nem fragmento: nada além de host + caminho tem sentido aqui, e
  // deixar passar só amplia o que precisa ser validado.
  const path = parsed.pathname.replace(/\.git$/, '').replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(path)) {
    return { ok: false, error: 'Caminho do repositório inválido — esperado usuário/projeto' };
  }

  return { ok: true, url: `https://${parsed.hostname}/${path}.git`, host: parsed.hostname };
}

/** Branch, tag ou commit. Sem espaços nem caracteres que o shell interprete. */
export function validateGitRef(raw: string): boolean {
  const ref = raw.trim();
  if (!ref || ref.length > 120) return false;
  if (/^-/.test(ref)) return false; // não pode virar flag do git
  return /^[A-Za-z0-9._\/-]+$/.test(ref);
}

/** Caminho relativo dentro do repositório, sem escapar dele. */
export function validateDockerfilePath(raw: string): boolean {
  const path = raw.trim();
  if (!path || path.length > 200) return false;
  if (path.startsWith('/') || path.includes('..')) return false;
  return /^[A-Za-z0-9._\/-]+$/.test(path);
}

/**
 * URL de clone com o token embutido, para repositório privado.
 *
 * Vai para dentro de um comando remoto, então o token é codificado — um `@` ou
 * `/` no meio dele quebraria o parsing da URL e vazaria pedaços do segredo pro
 * lugar errado. O formato `x-access-token:<token>@host` é o que GitHub, GitLab
 * e Bitbucket aceitam para tokens pessoais.
 */
export function cloneUrlWithToken(url: string, token?: string): string {
  if (!token?.trim()) return url;
  const parsed = new URL(url);
  return `https://x-access-token:${encodeURIComponent(token.trim())}@${parsed.hostname}${parsed.pathname}`;
}

/** owner/repo de uma URL do GitHub já validada por validateRepoUrl — usado
 * tanto pra criar/remover o webhook clássico (GitDeployService) quanto pra
 * casar o `repository.full_name` de um evento do GitHub App com a
 * implantação certa (GitHubAppWebhookController). Só GitHub tem qualquer um
 * dos dois mecanismos de webhook usados aqui. */
export function parseGitHubOwnerRepo(repoUrl: string): { owner: string; repo: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(repoUrl);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'github.com') return null;
  const path = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  const [owner, repo] = path.split('/');
  return owner && repo ? { owner, repo } : null;
}

/** Esconde o token de qualquer linha de log antes dela chegar ao navegador. */
export function redactToken(line: string, token?: string): string {
  if (!token?.trim()) return line;
  const encoded = encodeURIComponent(token.trim());
  return line.split(token.trim()).join('***').split(encoded).join('***');
}

export interface RenderGitComposeOptions {
  slug: string;
  /** Nome do serviço dentro do compose — igual ao `name` de um serviço do
   * catálogo. Precisa ser único dentro do projeto: dois repositórios
   * implantados no mesmo projeto não podem virar os dois "app". */
  serviceName: string;
  image: string;
  port: number;
  env: Record<string, string>;
  volumes: { name: string; containerPath: string }[];
  proxyNetwork: string;
  /** App replicada: o bloco `volumes:` top-level sai como `driver_opts` bind
   * pro subvolume btrfs `@live/<slug>/<volume>` (sem a linha `name:`, que um
   * bind com driver_opts não pode fixar). Compose idêntico ao de hoje quando
   * ausente/false. */
  replicationEnabled?: boolean;
}

/**
 * Compose de uma aplicação construída a partir de código: um serviço só, com a
 * imagem já construída no servidor. Não reaproveita `renderCompose` do catálogo
 * porque lá a fonte é sempre uma imagem de registro e o formato é dirigido pelo
 * manifesto — aqui não há manifesto nenhum.
 */
export function renderGitCompose(opts: RenderGitComposeOptions): string {
  const container = `${opts.slug}_${opts.serviceName}`;
  const lines = [
    'services:',
    `  ${opts.serviceName}:`,
    `    image: ${opts.image}`,
    `    container_name: ${container}`,
    '    restart: unless-stopped',
  ];

  const envEntries = Object.entries(opts.env);
  if (envEntries.length > 0) {
    lines.push('    environment:');
    for (const [key, value] of envEntries) {
      // Aspas simples com escape de aspa simples: valor do usuário não pode
      // encerrar a string e injetar chave YAML nova.
      lines.push(`      ${key}: '${String(value).split("'").join("''")}'`);
    }
  }

  if (opts.volumes.length > 0) {
    lines.push('    volumes:');
    for (const v of opts.volumes) lines.push(`      - ${opts.slug}_${v.name}:${v.containerPath}`);
  }

  lines.push('    expose:', `      - "${opts.port}"`);
  lines.push('    networks:', `      - ${opts.proxyNetwork}`);

  if (opts.volumes.length > 0) {
    lines.push('', 'volumes:');
    if (opts.replicationEnabled) {
      lines.push(bindVolumesToSubvolume(opts.volumes.map((v) => v.name), opts.slug));
    } else {
      for (const v of opts.volumes) lines.push(`  ${opts.slug}_${v.name}:`, `    name: ${opts.slug}_${v.name}`);
    }
  }

  lines.push('', 'networks:', `  ${opts.proxyNetwork}:`, '    external: true');

  return lines.join('\n') + '\n';
}

/** Nome de variável de ambiente válido (aceito por shell e Docker). */
export function validateEnvKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

/**
 * Decide o que um pedido de redeploy faz quando já há um deploy do mesmo
 * projeto rodando (ver GitDeployService.redeploy). Pura pra ser testável:
 *  - 'run'       → não há nada rodando, roda agora
 *  - 'supersede' → é manual: marca o atual como substituído, corta o build,
 *                  e passa na frente
 *  - 'queue'     → é webhook: vira o único pendente (substitui webhook pendente)
 *  - 'covered'   → é webhook e já há um MANUAL pendente — ignora
 */
export function decideRedeployAction(
  hasActive: boolean,
  isManual: boolean,
  pendingTrigger: 'manual' | 'webhook' | 'rollback' | 'auto-heal' | undefined,
): 'run' | 'supersede' | 'queue' | 'covered' {
  if (!hasActive) return 'run';
  if (isManual) return 'supersede';
  // rollback pendente é decisão de operador, igual a um deploy manual
  return pendingTrigger === 'manual' || pendingTrigger === 'rollback' ? 'covered' : 'queue';
}

/**
 * Nome de volume aceito pelo Docker E seguro pra entrar num comando de shell
 * sem aspas: o nome vindo do cliente termina em `sudo mkdir -p <dir>` e
 * `sudo rsync <src> <dst>` no fluxo de replicação, então um `;` ou `$(...)`
 * aqui seria execução de comando como root no servidor.
 */
export function validateVolumeName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name);
}

/**
 * Caminho de montagem DENTRO do container, informado pelo usuário. Entra no
 * `docker-compose.yml` e, por tabela, num `docker compose` no servidor — então
 * é estrito: absoluto, só `[A-Za-z0-9_./-]`, sem `//`, sem segmento `..`,
 * comprimento limitado, e diferente da raiz nua.
 */
export function validateContainerPath(path: string): boolean {
  if (typeof path !== 'string' || path.length < 2 || path.length > 255) return false;
  if (!/^\/[A-Za-z0-9_./-]+$/.test(path)) return false;
  if (path.includes('//')) return false;
  return !path.split('/').includes('..');
}

/**
 * Extrai porta e volumes de volta de um compose gerado por `renderGitCompose` —
 * é o que permite reeditar só as variáveis de ambiente sem esquecer o resto do
 * serviço, já que hoje porta e volumes só existem dentro do texto do compose
 * (nada disso fica em coluna própria do banco). Só entende o formato que a
 * própria função acima escreve — não é um parser de YAML genérico.
 */
export function parseGitComposeMeta(compose: string, slug: string): { port: number; volumes: { name: string; containerPath: string }[] } {
  // Porta interna vem de `expose:` (nunca publicada) OU `ports:` (publicada
  // via setPublishedPort/setGitComposeHostPort, que troca um bloco pelo
  // outro) — sem cobrir os dois, publicar uma porta uma vez quebraria esta
  // função pra sempre nesse deployment (updateEnv depende dela pra saber a
  // porta ao regravar o compose com env novo).
  const exposeMatch = compose.match(/\n {4}expose:\n {6}- "(\d+)"/);
  const portsMatch = compose.match(/\n {4}ports:\n {6}- "\d+:(\d+)(?:\/(?:tcp|udp))?"/);
  const port = exposeMatch ? Number(exposeMatch[1]) : portsMatch ? Number(portsMatch[1]) : 0;

  const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const volumeLineRe = new RegExp(`^ {6}- ${escapedSlug}_([^:]+):(.+)$`);
  const volumes: { name: string; containerPath: string }[] = [];
  for (const line of compose.split('\n')) {
    const m = line.match(volumeLineRe);
    if (m) volumes.push({ name: m[1], containerPath: m[2] });
  }

  return { port, volumes };
}

/**
 * Publica/despublica a porta no compose de UM deployment Git — nunca
 * reconstrói o compose inteiro via `renderGitCompose` de novo, porque isso
 * perderia env vars/volumes que só existem ali, não numa coluna própria
 * (ver comentário de `parseGitComposeMeta`). `port` é a porta do app (a do
 * `expose:`, que o Traefik usa) e continua lá sempre; o `ports:` entra logo
 * depois mapeando `hostPort` → `containerPort` (padrão: a própria porta do
 * app). Compose antigo com `ports:` NO LUGAR do `expose:` é normalizado.
 * `protocol` 'udp' sai com sufixo `/udp`; 'both' vira duas linhas (mesma
 * porta em TCP e UDP) — sem sufixo o Docker publica só TCP.
 */
export function setGitComposeHostPort(
  compose: string,
  port: number,
  hostPort: number | null,
  protocol: PublishProtocol = 'tcp',
  containerPort: number = port,
): string {
  const exposeBlock = `    expose:\n      - "${port}"`;
  const portsRe = /\n {4}ports:(?:\n {6}- "\d+:\d+(?:\/(?:tcp|udp))?")+/;
  const out = compose.replace(portsRe, compose.includes(exposeBlock) ? '' : `\n${exposeBlock}`);
  if (!out.includes(exposeBlock)) return compose;
  return hostPort ? out.replace(exposeBlock, `${exposeBlock}\n    ports:\n${portMappingLines(hostPort, containerPort, protocol)}`) : out;
}

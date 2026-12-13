/**
 * Apps instalados direto no servidor pelo instalador oficial do fabricante
 * (catálogo "host-install" — hoje só o UniFi OS Server). Funções puras, sem
 * I/O — ver host-apps.util.spec.ts. Os scripts que rodam no servidor ficam em
 * apps/api/host-scripts/<slug>/ e são testados de verdade com comandos falsos
 * em host-scripts.spec.ts.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import type { HostInstallManifest, HostInstallPort } from '../catalog/catalog.util';

// ---------- versões (feed oficial fw-update.ui.com) ----------

export interface HostAppVersion {
  version: string;
  createdAt: string;
  url: string;
  sha256: string;
  sizeBytes: number;
}

export type HostPlatform = 'linux-x64' | 'linux-arm64';

/** Feed de versões oficiais da Ubiquiti — público, sem login. */
export function firmwareFeedUrl(product: string, platform: HostPlatform): string {
  return `https://fw-update.ui.com/api/firmware?filter=eq~~product~~${encodeURIComponent(product)}&filter=eq~~platform~~${platform}&sort=-version&limit=100`;
}

const numbersOf = (v: string) => v.replace(/^v/, '').split(/[.+-]/).slice(0, 3).map((n) => Number(n) || 0);

export function compareVersions(a: string, b: string): number {
  const x = numbersOf(a);
  const y = numbersOf(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** Só o canal "release" (estável), da plataforma pedida, link e sha256 presentes
 * e vindo dos servidores da Ubiquiti — da mais nova pra mais antiga. */
export function parseFirmwareFeed(body: unknown, platform: HostPlatform): HostAppVersion[] {
  const items = (body as { _embedded?: { firmware?: unknown[] } } | null)?._embedded?.firmware ?? [];
  const out = new Map<string, HostAppVersion>();
  for (const raw of items) {
    const i = raw as {
      version?: string;
      channel?: string;
      platform?: string;
      created?: string;
      file_size?: number;
      sha256_checksum?: string;
      _links?: { data?: { href?: string } };
    };
    const url = i._links?.data?.href ?? '';
    if (i.channel !== 'release' || i.platform !== platform || !i.version || !i.sha256_checksum) continue;
    if (!/^[a-f0-9]{64}$/.test(i.sha256_checksum) || !isUbiquitiDownload(url)) continue;
    const version = i.version.replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(version) || out.has(version)) continue;
    out.set(version, { version, createdAt: i.created ?? '', url, sha256: i.sha256_checksum, sizeBytes: i.file_size ?? 0 });
  }
  return [...out.values()].sort((a, b) => compareVersions(b.version, a.version));
}

export function isUbiquitiDownload(url: string): boolean {
  return /^https:\/\/(fw-download\.ubnt\.com|dl\.ui\.com)\//.test(url);
}

/**
 * Instalador colado à mão (UniFi OS Server 6 em Early Access, que ainda não
 * está no feed estável): só link dos servidores da Ubiquiti, da plataforma do
 * servidor, com o sha256 publicado nas notas de versão — sem isso o
 * install.sh nem roda. A versão sai do próprio nome do arquivo.
 */
export function customInstaller(url: string, sha256: string, platform: HostPlatform): HostAppVersion | string {
  const u = url.trim();
  const sha = sha256.trim().toLowerCase();
  if (!isUbiquitiDownload(u)) return 'O link precisa ser dos servidores da Ubiquiti (fw-download.ubnt.com ou dl.ui.com).';
  if (!u.includes(platform)) return `O link não é do instalador ${platform} — confira a arquitetura do servidor.`;
  if (!/^[a-f0-9]{64}$/.test(sha)) return 'Cole o SHA256 do instalador (64 caracteres), publicado junto do link nas notas de versão.';
  const version = u.match(new RegExp(`${platform}-(\\d+\\.\\d+\\.\\d+)`))?.[1] ?? u.match(/-(\d+\.\d+\.\d+)[-.]/)?.[1];
  if (!version) return 'Não achei o número da versão no link.';
  return { version, createdAt: '', url: u, sha256: sha, sizeBytes: 0 };
}

/** Qual UniFi Network vem com cada geração do UniFi OS Server — a 6 é a do Network 11 (PostgreSQL). */
export function networkGeneration(version: string): string {
  const major = numbersOf(version)[0];
  if (major >= 6) return 'UniFi Network 11 (PostgreSQL)';
  return 'UniFi Network 9/10 (MongoDB)';
}

/** `uname -m` → plataforma do feed. */
export function platformOf(arch: string): HostPlatform | null {
  if (arch === 'x86_64' || arch === 'amd64') return 'linux-x64';
  if (arch === 'aarch64' || arch === 'arm64') return 'linux-arm64';
  return null;
}

// ---------- pré-checagem ----------

/** Saída "chave=valor" dos scripts (precheck/control/install). */
export function parseKv(output: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of output.split('\n')) {
    const m = line.match(/^([a-z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

export type CheckLevel = 'ok' | 'warn' | 'block';

export interface PrecheckItem {
  level: CheckLevel;
  title: string;
  detail: string;
}

export interface PrecheckResult {
  ok: boolean;
  platform: HostPlatform | null;
  installedVersion: string | null;
  items: PrecheckItem[];
}

/** Firewall da nuvem, fora do servidor — só dá pra avisar onde liberar. */
export const CLOUD_FIREWALL: Record<string, { name: string; where: string }> = {
  oracle: { name: 'Oracle Cloud', where: 'Networking › Virtual Cloud Networks › Security Lists (ou no Network Security Group da instância)' },
  aws: { name: 'AWS', where: 'no Security Group da instância' },
  gcp: { name: 'Google Cloud', where: 'VPC network › Firewall' },
  azure: { name: 'Azure', where: 'no Network Security Group da VM' },
};

export function portSpec(p: Pick<HostInstallPort, 'port' | 'protocol'>): string {
  return `${p.port}/${p.protocol}`;
}

/**
 * Transforma a saída do precheck.sh em itens de tela. Bloqueia só o que faz o
 * instalador falhar de certeza (sem root, arquitetura sem instalador, pouca
 * memória/disco abaixo do mínimo, porta obrigatória ocupada por outro
 * programa); o resto é aviso — inclusive "servidor já roda projetos do
 * Velix", que é aviso FORTE mas não proíbe (a pessoa pode saber o que faz).
 */
export function evaluatePrecheck(output: string, manifest: HostInstallManifest): PrecheckResult {
  const f = parseKv(output);
  const items: PrecheckItem[] = [];
  const add = (level: CheckLevel, title: string, detail: string) => items.push({ level, title, detail });
  const installed = f.installed || null;

  const os = manifest.supportedOs.find((o) => o.id === f.os_id);
  if (!os) {
    add('warn', 'Sistema não testado', `${f.os_name || f.os_id || 'Sistema desconhecido'} — o instalador é testado em ${manifest.supportedOs.map((o) => `${o.id} ${o.minVersion}+`).join(', ')}.`);
  } else if (compareVersions(f.os_version || '0', os.minVersion) < 0) {
    add('warn', 'Sistema antigo', `${f.os_name} — recomendado ${os.id} ${os.minVersion} ou mais novo.`);
  } else {
    add('ok', 'Sistema', f.os_name || `${f.os_id} ${f.os_version}`);
  }

  const platform = platformOf(f.arch ?? '');
  if (!platform) add('block', 'Arquitetura sem instalador', `${f.arch || '?'} — a Ubiquiti só publica o instalador pra x86_64 e arm64.`);

  if (f.systemd !== 'yes') add('block', 'Sem systemd', 'O UniFi OS Server roda como serviço do systemd.');
  if (f.sudo !== 'yes') add('block', 'Sem acesso root', 'O usuário SSH precisa ser root ou ter sudo sem senha — o instalador oficial roda como root.');

  const cpus = Number(f.cpus) || 0;
  const mem = Number(f.mem_mb) || 0;
  const disk = Number(f.disk_free_gb) || 0;
  const { minResources: min, recommendedResources: rec } = manifest;
  // ~5% de folga: um servidor "de 4 GB" mostra uns 3.8 GB em MemTotal.
  if (mem < min.memoryMb * 0.9) add('block', 'Memória insuficiente', `${(mem / 1024).toFixed(1)} GB — o mínimo é ${min.memoryMb / 1024} GB (recomendado ${rec.memoryMb / 1024} GB).`);
  else if (mem < rec.memoryMb * 0.9) add('warn', 'Memória no limite', `${(mem / 1024).toFixed(1)} GB — funciona, mas a Ubiquiti recomenda ${rec.memoryMb / 1024} GB.`);
  else add('ok', 'Memória', `${(mem / 1024).toFixed(1)} GB`);
  if (disk < min.diskGb && !installed) add('block', 'Pouco disco livre', `${disk} GB livres — o mínimo é ${min.diskGb} GB (recomendado ${rec.diskGb} GB).`);
  else if (disk < rec.diskGb) add('warn', 'Disco no limite', `${disk} GB livres — recomendado ${rec.diskGb} GB.`);
  else add('ok', 'Disco', `${disk} GB livres`);
  if (cpus < min.cpus) add('warn', 'Poucos processadores', `${cpus} vCPU — o mínimo é ${min.cpus} (recomendado ${rec.cpus}).`);
  else add('ok', 'Processadores', `${cpus} vCPU`);

  if (f.podman) {
    if (compareVersions(f.podman, manifest.minPodman) < 0)
      add('block', 'Podman antigo', `Podman ${f.podman} — a Ubiquiti pede ${manifest.minPodman}+ (com a rede "pasta"). Atualize o sistema (Ubuntu 24.04+/Debian 13+ já trazem) e cheque de novo.`);
    else add('ok', 'Podman', f.podman);
  } else {
    add('ok', 'Podman', 'não instalado — o Velix instala antes de rodar o instalador');
  }

  const containers = Number(f.docker_containers) || 0;
  if (f.velix_traefik === 'yes' || containers > 0) {
    add(
      'warn',
      'Servidor compartilhado',
      `Este servidor já roda ${containers} container(s)${f.velix_traefik === 'yes' ? ', incluindo o Traefik do Velix' : ''}. A Ubiquiti recomenda servidor dedicado: o UniFi OS Server usa vários GB de memória e as portas abaixo. Se puder, use outro servidor.`,
    );
  }

  const busy: string[] = [];
  for (const p of manifest.ports) {
    const owner = f[`port_${p.port}_${p.protocol}`];
    if (!owner) continue;
    // Já é o próprio UniFi (reinstalação/troca de versão): porta ocupada é esperado.
    if (installed) continue;
    busy.push(`${portSpec(p)} (${owner})`);
    if (p.required) add('block', `Porta ${portSpec(p)} ocupada`, `"${owner}" já usa a porta — ${p.label.toLowerCase()} não funcionaria.`);
  }
  const optionalBusy = busy.filter((b) => !manifest.ports.some((p) => p.required && b.startsWith(`${portSpec(p)} `)));
  if (optionalBusy.length) add('warn', 'Portas ocupadas', `${optionalBusy.join(', ')} — esses recursos do UniFi ficam indisponíveis.`);
  if (busy.length === 0 && !installed) add('ok', 'Portas', `${manifest.ports.length} portas livres`);

  if (installed) add('ok', 'Já instalado', `UniFi OS Server ${installed} — rodar o instalador troca a versão e mantém os dados.`);
  if (f.ufw === 'active') add('ok', 'Firewall (ufw)', 'ativo — o Velix libera as portas dos aparelhos e a da interface só para o Traefik.');
  else if (f.iptables_block === 'yes')
    add('ok', 'Firewall (iptables)', 'rejeita o que não foi liberado — o Velix abre as portas do UniFi antes dessa regra e salva pra voltar no boot.');
  const cloud = CLOUD_FIREWALL[f.cloud ?? ''];
  if (cloud) {
    const ports = manifest.ports.filter((p) => p.public && p.required).map(portSpec).join(' e ');
    add('warn', `${cloud.name}: firewall da nuvem`, `Libere ${ports} (e, se quiser, as demais portas públicas) em ${cloud.where}. Isso fica fora do servidor — o Velix não alcança.`);
  }

  return { ok: !items.some((i) => i.level === 'block'), platform, installedVersion: installed, items };
}

// ---------- scripts no servidor ----------

const SCRIPTS_DIR = join(__dirname, '..', '..', 'host-scripts');

export type HostScript = 'precheck' | 'install' | 'uninstall' | 'control' | 'backup' | 'firewall' | 'inspect';

/** Conteúdo de host-scripts/<slug>/<script>.sh (src/ e dist/ ficam a dois níveis da raiz da api). */
export function readHostScript(slug: string, script: HostScript): string {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('slug inválido');
  return readFileSync(join(SCRIPTS_DIR, slug, `${script}.sh`), 'utf8');
}

/** Aspas simples de shell — nada dentro é interpretado. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Comando SSH que roda o script como root com as variáveis dadas, passando o
 * corpo por heredoc (nada gravado no servidor). O marcador do heredoc é
 * citado, então o script chega cru — sem expansão do shell de fora.
 */
export function scriptCommand(body: string, env: Record<string, string> = {}): string {
  for (const k of Object.keys(env)) if (!/^[A-Z][A-Z0-9_]*$/.test(k)) throw new Error(`variável inválida: ${k}`);
  if (body.includes('\nVELIX_HOST_SCRIPT_EOF\n')) throw new Error('script contém o marcador do heredoc');
  const vars = Object.entries(env).map(([k, v]) => `${k}=${shellQuote(v)}`).join(' ');
  return `sudo env ${vars} bash -s <<'VELIX_HOST_SCRIPT_EOF'\n${body}\nVELIX_HOST_SCRIPT_EOF`;
}

export function installEnv(manifest: HostInstallManifest, v: HostAppVersion, keepUpdater: boolean): Record<string, string> {
  return {
    UOS_VERSION: v.version,
    UOS_URL: v.url,
    UOS_SHA256: v.sha256,
    PUBLIC_PORTS: publicPortsEnv(manifest),
    UI_PORT: String(manifest.uiPort),
    KEEP_UPDATER: keepUpdater ? '1' : '0',
    MIN_PODMAN: manifest.minPodman,
  };
}

export function publicPortsEnv(manifest: HostInstallManifest): string {
  return manifest.ports.filter((p) => p.public).map(portSpec).join(' ');
}

/** Todas as portas, pro precheck procurar quem já escuta nelas. */
export function allPortsEnv(manifest: HostInstallManifest): string {
  return manifest.ports.map(portSpec).join(' ');
}

/** Linha "VELIX_RESULT k=v ..." que o install/uninstall imprime no fim. */
export function parseResultLine(output: string): Record<string, string> {
  const line = output.split('\n').reverse().find((l) => l.startsWith('VELIX_RESULT '));
  if (!line) return {};
  return Object.fromEntries(
    line
      .slice('VELIX_RESULT '.length)
      .split(/\s+/)
      .map((kv) => kv.split('='))
      .filter((p) => p.length === 2 && p[0]),
  );
}

// ---------- recursos e logs (inspect.sh) ----------

/** "1.234GB", "512.3MiB", "800kB" → MB. */
export function sizeToMb(text: string): number | null {
  const m = text.trim().match(/^([\d.]+)\s*([kKmMgGtT]?)i?[bB]?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const mult: Record<string, number> = { '': 1 / (1024 * 1024), k: 1 / 1024, m: 1, g: 1024, t: 1024 * 1024 };
  return Math.round(n * (mult[m[2].toLowerCase()] ?? 1) * 10) / 10;
}

export interface HostAppStats {
  active: string;
  since: string | null;
  restarts: number;
  version: string | null;
  autoUpdate: boolean;
  containers: { name: string; cpuPercent: number | null; memMb: number | null; memLimitMb: number | null; memPercent: number | null }[];
  host: { memTotalMb: number | null; memUsedMb: number | null; load: number[]; cpus: number | null };
  dataDisk: string | null;
}

export function parseStats(output: string): HostAppStats {
  const kv = parseKv(output);
  const num = (v: string | undefined) => (v && !Number.isNaN(Number(v)) ? Number(v) : null);
  const pct = (v: string | undefined) => num(v?.replace('%', '').trim());
  const containers = output
    .split('\n')
    .filter((l) => l.startsWith('container='))
    .map((l) => {
      const [name, cpu, mem, memPct] = l.slice('container='.length).split('|');
      const [used, limit] = (mem ?? '').split('/');
      return { name: name?.trim() ?? '', cpuPercent: pct(cpu), memMb: sizeToMb(used ?? ''), memLimitMb: sizeToMb(limit ?? ''), memPercent: pct(memPct) };
    })
    .filter((c) => c.name);
  const since = kv.since && !/^n\/a$/i.test(kv.since) ? kv.since : null;
  return {
    active: kv.active || 'unknown',
    since,
    restarts: num(kv.restarts) ?? 0,
    version: kv.version || null,
    autoUpdate: kv.updater === 'enabled',
    containers,
    host: {
      memTotalMb: num(kv.host_mem_total_mb),
      memUsedMb: num(kv.host_mem_used_mb),
      load: (kv.host_load ?? '').split(/\s+/).map(Number).filter((n) => !Number.isNaN(n)),
      cpus: num(kv.host_cpus),
    },
    dataDisk: kv.data_disk || null,
  };
}

export type LogSource = 'service' | 'container' | 'network';
export type LogLevel = 'error' | 'warn' | 'info';

/** Nível de uma linha de log (journal, saída do container, server.log do UniFi). */
export function logLevel(line: string): LogLevel {
  if (/\b(ERROR|FATAL|SEVERE|CRIT(ICAL)?|PANIC)\b|\bException\b|\bfailed\b|\bfalhou\b/i.test(line)) return 'error';
  if (/\bWARN(ING)?\b/i.test(line)) return 'warn';
  return 'info';
}

export function parseLogs(output: string): { lines: { text: string; level: LogLevel }[]; errors: number; warnings: number } {
  const lines = output
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.trim())
    .map((text) => ({ text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text, level: logLevel(text) }));
  return { lines, errors: lines.filter((l) => l.level === 'error').length, warnings: lines.filter((l) => l.level === 'warn').length };
}

// ---------- rota até o app ----------

/** Pergunta ao servidor o IP da ponte do Docker (docker0) — é por ele que o Traefik chega no app. */
export const HOST_GATEWAY_COMMAND = "sudo docker network inspect bridge -f '{{range .IPAM.Config}}{{.Gateway}} {{end}}' 2>/dev/null";

export function parseGateway(out: string): string | null {
  return out.split(/\s+/).find((x) => /^\d{1,3}(\.\d{1,3}){3}$/.test(x)) ?? null;
}

/** Endereço do app visto pelo Traefik do servidor dado; sem registro, o nome de sempre. */
export function gatewayFor(gateways: unknown, serverId: string): string {
  const map = gateways && typeof gateways === 'object' ? (gateways as Record<string, unknown>) : {};
  const ip = map[serverId];
  return typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : 'host.docker.internal';
}

// ---------- domínios ----------

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeHostname(input: string): string | null {
  const h = input.trim().toLowerCase().replace(/\.$/, '');
  return HOSTNAME_RE.test(h) ? h : null;
}

/**
 * Adoção por domínio. O aparelho fala com a controladora por HTTP na 8080
 * (inform) e usa STUN na 3478/udp — a Cloudflare não repassa nenhuma das
 * duas, por isso o registro tem que ser "somente DNS" (nuvem cinza),
 * apontando direto pro IP do servidor.
 */
export function informUrl(hostname: string): string {
  return `http://${hostname}:8080/inform`;
}

export function setInformCommand(hostname: string): string {
  return `set-inform ${informUrl(hostname)}`;
}

/** Nome sugerido pro registro de adoção a partir do domínio da interface
 * (unifi.exemplo.com → inform.unifi.exemplo.com). */
export function suggestInformHostname(uiHostname: string): string {
  return `inform.${uiHostname}`;
}

// ---------- UniFi Network Integration API ----------

/** Base da Integration API do UniFi Network dentro do UniFi OS. A chave é a
 * gerada no próprio console (Configurações › Integrações), não a do unifi.ui.com. */
export function integrationBase(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/proxy/network/integration/v1`;
}

export interface UnifiDevice {
  id: string;
  name: string;
  model: string;
  mac: string;
  ip: string | null;
  /** online | offline | pending (adotando, atualizando...) */
  state: 'online' | 'offline' | 'pending';
  rawState: string;
  firmware: string | null;
  firmwareUpdatable: boolean;
  /** ap | switch | gateway | other — pelas features declaradas pela API. */
  kind: 'ap' | 'switch' | 'gateway' | 'other';
}

export interface UnifiSiteSnapshot {
  id: string;
  name: string;
  devices: UnifiDevice[];
  clients: { total: number; wired: number; wireless: number; vpn: number };
}

export interface UnifiSnapshot {
  networkVersion: string | null;
  sites: UnifiSiteSnapshot[];
  totals: { devices: number; online: number; offline: number; pending: number; clients: number; firmwareOutdated: number };
}

export function deviceKind(features: unknown, model: string): UnifiDevice['kind'] {
  const list = Array.isArray(features) ? features.map(String) : features && typeof features === 'object' ? Object.keys(features) : [];
  const has = (k: string) => list.some((x) => x.toLowerCase() === k);
  if (has('accesspoint')) return 'ap';
  if (has('switching')) return /^(UXG|UDM|UCG|UDR|USG|UX)/i.test(model) ? 'gateway' : 'switch';
  if (/^(UXG|UDM|UCG|UDR|USG)/i.test(model)) return 'gateway';
  return 'other';
}

export function normalizeDevice(raw: unknown): UnifiDevice {
  const d = raw as Record<string, unknown>;
  const rawState = String(d.state ?? '').toUpperCase();
  const state: UnifiDevice['state'] = rawState === 'ONLINE' ? 'online' : rawState === 'OFFLINE' || rawState === 'DISCONNECTED' ? 'offline' : 'pending';
  const model = String(d.model ?? '');
  return {
    id: String(d.id ?? ''),
    name: String(d.name || d.macAddress || 'Aparelho'),
    model,
    mac: String(d.macAddress ?? ''),
    ip: d.ipAddress ? String(d.ipAddress) : null,
    state,
    rawState,
    firmware: d.firmwareVersion ? String(d.firmwareVersion) : null,
    firmwareUpdatable: d.firmwareUpdatable === true,
    kind: deviceKind(d.features, model),
  };
}

export function countClients(list: unknown[]): UnifiSiteSnapshot['clients'] {
  const c = { total: 0, wired: 0, wireless: 0, vpn: 0 };
  for (const raw of list) {
    const type = String((raw as { type?: string }).type ?? '').toUpperCase();
    c.total++;
    if (type === 'WIRED') c.wired++;
    else if (type === 'WIRELESS') c.wireless++;
    else if (type === 'VPN') c.vpn++;
  }
  return c;
}

export function buildSnapshot(networkVersion: string | null, sites: UnifiSiteSnapshot[]): UnifiSnapshot {
  const devices = sites.flatMap((s) => s.devices);
  return {
    networkVersion,
    sites,
    totals: {
      devices: devices.length,
      online: devices.filter((d) => d.state === 'online').length,
      offline: devices.filter((d) => d.state === 'offline').length,
      pending: devices.filter((d) => d.state === 'pending').length,
      clients: sites.reduce((n, s) => n + s.clients.total, 0),
      firmwareOutdated: devices.filter((d) => d.firmwareUpdatable).length,
    },
  };
}

/** Página da Integration API: `{ offset, limit, count, totalCount, data }`. */
export function pageData(body: unknown): { data: unknown[]; totalCount: number } {
  const b = body as { data?: unknown[]; totalCount?: number } | null;
  const data = Array.isArray(b?.data) ? b!.data : [];
  return { data, totalCount: typeof b?.totalCount === 'number' ? b!.totalCount : data.length };
}

const KIND_LABEL: Record<UnifiDevice['kind'], string> = { ap: 'Access point', switch: 'Switch', gateway: 'Gateway', other: 'Aparelho UniFi' };

/**
 * Condições de alerta dos aparelhos (mesmo formato do AlertsService: abre
 * quando aparece, "Resolvido" quando some — é isso que dá o "caiu" e o
 * "voltou" no push/Telegram). Só aparelho offline: "adotando"/"atualizando"
 * passa sozinho e viraria ruído. Snapshot velho demais (API sem responder)
 * vira um alerta só da controladora, não um por aparelho.
 */
export function unifiAlertConditions(
  install: { id: string; projectName: string; snapshot: UnifiSnapshot | null; snapshotAt: Date | null; snapshotError: string | null },
  now = new Date(),
): { fingerprint: string; title: string; body: string }[] {
  const out: { fingerprint: string; title: string; body: string }[] = [];
  const stale = !install.snapshotAt || now.getTime() - install.snapshotAt.getTime() > 15 * 60_000;
  if (install.snapshotError && stale) {
    out.push({
      fingerprint: `unifi-api:${install.id}`,
      title: `UniFi sem resposta: ${install.projectName}`,
      body: `O Velix não consegue ler a controladora UniFi (${install.snapshotError}).`,
    });
    return out;
  }
  for (const site of install.snapshot?.sites ?? []) {
    for (const d of site.devices) {
      if (d.state !== 'offline') continue;
      out.push({
        fingerprint: `unifi-device:${install.id}:${d.id || d.mac}`,
        title: `${KIND_LABEL[d.kind]} caiu: ${d.name}`,
        body: `${d.name} (${d.model}${d.ip ? `, ${d.ip}` : ''}) está offline na controladora UniFi de ${install.projectName}${install.snapshot!.sites.length > 1 ? `, site ${site.name}` : ''}.`,
      });
    }
  }
  return out;
}

/** Nome do arquivo de backup no destino: projeto + data + nome original. */
export function backupFileName(projectSlug: string, original: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const safe = original.replace(/[^A-Za-z0-9._-]/g, '_');
  return `unifi-${projectSlug}-${stamp}-${safe}`;
}

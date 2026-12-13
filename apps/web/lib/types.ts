export interface DatabaseInstanceSummary {
  id: string;
  name: string;
  engine: string;
  containerName: string;
  port: number;
  role: 'STANDALONE' | 'PRIMARY' | 'REPLICA';
  status: string;
  databaseName: string;
  version: string | null;
}

export interface ServerMetrics {
  uptimeText: string | null;
  /** % de CPU calculado entre duas leituras (null na primeira). */
  cpuPercent?: number | null;
  loadAvg: [number, number, number] | null;
  memTotalMb: number | null;
  memUsedMb: number | null;
  diskTotal?: string | null;
  diskUsed?: string | null;
  diskPercent: string | null;
}

export interface ServerSummary {
  id: string;
  name: string;
  /** Servidor onde o próprio Velix roda — registrado pelo instalador. */
  isLocal?: boolean;
  publicIp: string | null;
  privateIp: string | null;
  sshPort: number;
  sshUser: string;
  authMethod: 'PASSWORD' | 'PRIVATE_KEY';
  status: 'PENDING' | 'ONLINE' | 'OFFLINE' | 'ERROR';
  osName: string | null;
  dockerInstalled: boolean;
  traefikInstalled: boolean;
  platformState: string;
  metrics: ServerMetrics | null;
}

/** Espelho/standby de um servidor inteiro (btrfs send/receive por SSH). Resposta
 * de `GET /servers/:id/mirror` — `null` quando o servidor não tem espelho. */
export interface ServerMirrorStatus {
  targetServerId: string;
  targetServerName: string;
  status: 'PREPARING' | 'SYNCING' | 'HEALTHY' | 'DEGRADED' | 'ERROR' | 'PROMOTED';
  lastSyncAt: string | null;
  lastSyncError: string | null;
  snapshotIntervalSec: number;
  imageSizeGb: number;
  subs: { sub: string; ts: string; lastOk?: string; error: string }[];
  /** Espaço da imagem btrfs no primário — null se não deu pra ler. */
  usage: { usedBytes: number; totalBytes: number } | null;
  lastStageAt: string | null;
  lastStageError: string | null;
  promotedAt: string | null;
  apps: { applicationId: string; name: string; slug: string; services: { name: string; replicated: boolean }[] }[];
  /** false quando o painel não conseguiu ler o status no primário agora. */
  sourceReachable?: boolean;
  /** Espelho parte do servidor do próprio painel — o banco do Velix vai junto. */
  includesPanelDatabase: boolean;
  /** Bancos protegidos que ainda gravam no modo lento (cópia + compressão). */
  slowDatabases?: string[];
}

export interface CatalogInstallInfo {
  serverId: string;
  serverName: string;
  applicationId: string;
  status: string;
  hostname: string | null;
}

export interface CatalogApplicationSummary {
  slug: string;
  name: string;
  description: string;
  category: string;
  version: string;
  icon: string;
  author: string;
  source: string;
  trust: string;
  riskLevel: 'low' | 'medium' | 'high' | 'blocked';
  trending: boolean;
  servicesCount: number;
  minResources: { memoryMb: number };
  installed: CatalogInstallInfo[];
  /** 'host-install' = instalador oficial do fabricante direto no servidor (UniFi OS Server). */
  kind?: 'compose' | 'host-install';
}

export interface CatalogManifestVariable {
  key: string;
  label: string;
  description?: string;
  type: 'text' | 'password' | 'number' | 'boolean' | 'select';
  options?: string[];
  default?: string;
  required?: boolean;
}

export interface CatalogManifestPort {
  port: number;
  protocol?: 'tcp' | 'udp';
  recommended?: boolean;
}

export interface CatalogManifestVolume {
  name: string;
  containerPath: string;
}

export interface CatalogManifestService {
  name: string;
  label?: string | null;
  image: string;
  volumes: CatalogManifestVolume[];
  ports: CatalogManifestPort[];
  variables: CatalogManifestVariable[];
  optional: boolean;
  dependsOn: string[];
}

export interface ProjectService {
  id: string;
  applicationId: string;
  deploymentId: string;
  name: string;
  /** Apelido de exibição (ex.: "n8n") — `name` continua sendo a chave real
   * do compose/container/rota, nunca editável. */
  displayName: string | null;
  image: string;
  containerName: string;
  required: boolean;
  /** Os volumes DESTE serviço vivem num subvolume btrfs replicado pro standby. */
  replicationEnabled?: boolean;
  status: 'DEPLOYING' | 'RUNNING' | 'STOPPED' | 'ERROR';
  publishedPort: number | null;
  publishedPortAllowedCidr: string | null;
  /** null = TCP (publicações de antes de existir a escolha). */
  publishedPortProtocol?: 'tcp' | 'udp' | 'both' | null;
  advancedConfig: AdvancedServiceConfig | null;
  createdAt: string;
  updatedAt: string;
}

/** Overrides de container da aba "Avançado" — sem `replicas` de propósito
 * (conflita com o `container_name` fixo que Traefik/terminal/stats usam pra
 * achar o container; ver comentário em applications.util.ts no backend). */
export interface AdvancedServiceConfig {
  memoryMb?: number;
  cpus?: number;
  init?: boolean;
  command?: string;
  capAdd?: string[];
  capDrop?: string[];
  sysctls?: Record<string, string>;
  networkMode?: string;
}

export interface ProjectDeployment {
  id: string;
  applicationId: string;
  sourceType: string;
  manifestSlug: string | null;
  manifestVersion: string | null;
  selectedServices: string[];
  repoUrl: string | null;
  gitRef: string | null;
  buildMethod: string | null;
  dockerfilePath: string | null;
  gitAccountId: string | null;
  autoDeploy: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDeploymentRun {
  id: string;
  deploymentId: string | null;
  trigger: string;
  status: 'RUNNING' | 'SUCCESS' | 'ERROR' | 'SUPERSEDED';
  commitSha: string | null;
  commitMessage: string | null;
  triggeredByUserId: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ProjectDeploymentRunDetail extends ProjectDeploymentRun {
  applicationId: string;
  log: string | null;
}

export interface ProjectDomain {
  id: string;
  hostname: string;
  status: string;
  lastError: string | null;
  serviceName: string | null;
  targetPort: number;
  maintenanceEnabled: boolean;
  maintenanceTitle: string | null;
  maintenanceDescription: string | null;
  maintenanceAllowedIps: string | null;
  /** Monitor de site (GET https:// a cada minuto). */
  lastProbeAt?: string | null;
  lastProbeOk?: boolean | null;
  lastProbeMs?: number | null;
  lastProbeError?: string | null;
  probeFailures?: number;
}

export interface EndpointPort {
  port: number;
  protocol: string;
  recommended: boolean;
  source: 'template' | 'container';
}

export interface EndpointServiceInfo {
  serviceName: string;
  containerName: string;
  image: string;
  running: boolean;
  ports: EndpointPort[];
}

export interface ProjectDetail {
  id: string;
  serverId: string;
  server: { id: string; name: string; isLocal: boolean };
  name: string;
  slug: string;
  description: string | null;
  environment: 'PRODUCTION' | 'STAGING' | 'DEVELOPMENT' | 'LAB';
  tags: string[];
  status: 'EMPTY' | 'DEPLOYING' | 'RUNNING' | 'STOPPED' | 'ERROR' | 'REMOVING';
  lastError: string | null;
  deployedAt: string;
  domains: ProjectDomain[];
  deployments: ProjectDeployment[];
  services: ProjectService[];
  /** App instalado no servidor pelo instalador oficial (UniFi OS Server) — detalhes em /host-apps/:id. */
  hostInstall?: { kind: string; status: HostAppStatus; version: string | null } | null;
}

export type HostAppStatus = 'INSTALLING' | 'RUNNING' | 'STOPPED' | 'ERROR' | 'UNINSTALLING';

export interface HostAppPort {
  port: number;
  protocol: 'tcp' | 'udp';
  label: string;
  public: boolean;
  required?: boolean;
}

export interface HostAppVersion {
  version: string;
  createdAt: string;
  url: string;
  sha256: string;
  sizeBytes: number;
}

export interface HostPrecheck {
  ok: boolean;
  platform: 'linux-x64' | 'linux-arm64' | null;
  installedVersion: string | null;
  items: { level: 'ok' | 'warn' | 'block'; title: string; detail: string }[];
  versions: HostAppVersion[];
  traefikInstalled: boolean;
  publicIp: string | null;
  cloudflare: boolean;
}

export interface UnifiDevice {
  id: string;
  name: string;
  model: string;
  mac: string;
  ip: string | null;
  state: 'online' | 'offline' | 'pending';
  rawState: string;
  firmware: string | null;
  firmwareUpdatable: boolean;
  kind: 'ap' | 'switch' | 'gateway' | 'other';
}

export interface UnifiSnapshot {
  networkVersion: string | null;
  sites: { id: string; name: string; devices: UnifiDevice[]; clients: { total: number; wired: number; wireless: number; vpn: number } }[];
  totals: { devices: number; online: number; offline: number; pending: number; clients: number; firmwareOutdated: number };
}

export interface HostAppDetail {
  applicationId: string;
  kind: string;
  name: string;
  status: HostAppStatus;
  version: string | null;
  /** Geração do UniFi Network que vem com essa versão do UniFi OS Server. */
  network: string | null;
  platform: string | null;
  lastError: string | null;
  server: { id: string; name: string; publicIp: string | null };
  ui: { hostname: string | null; url: string | null; status: string | null; lastError: string | null };
  inform: { hostname: string | null; url: string | null; command: string | null; dnsManaged: boolean };
  ports: HostAppPort[];
  notes: string[];
  integration: { configured: boolean; snapshot: UnifiSnapshot | null; snapshotAt: string | null; error: string | null };
  backup: { enabled: boolean; destinationIds: string[]; lastAt: string | null; lastFile: string | null; lastError: string | null };
  cluster: {
    peer: { id: string; name: string } | null;
    standby: { id: string; name: string; version: string | null; backupAt: string | null; backupFile: string | null } | null;
    restorePending: boolean;
  };
}

export interface CatalogSecurityFinding {
  level: 'low' | 'medium' | 'high' | 'blocked';
  message: string;
}

export interface CatalogApplicationDetail extends CatalogApplicationSummary {
  documentationUrl?: string;
  repositoryUrl?: string;
  websiteUrl?: string;
  screenshots: string[];
  services: CatalogManifestService[];
  primaryService: string;
  primaryPort: number;
  /** Apps cujos containers andam na mesma versão (ex.: Zabbix): versões testadas. */
  versioning?: { default: string; options: string[] } | null;
  secretKeys: string[];
  /** Só nos apps 'host-install'. */
  host?: {
    minResources: { cpus: number; memoryMb: number; diskGb: number };
    recommendedResources: { cpus: number; memoryMb: number; diskGb: number };
    supportedOs: { id: string; minVersion: string }[];
    uiPort: number;
    ports: HostAppPort[];
    notes: string[];
  };
  validation: { ok: boolean; errors: string[] };
  securityFindings: CatalogSecurityFinding[];
}

export interface DatabaseListItem {
  id: string;
  applicationId: string;
  name: string;
  image: string;
  containerName: string;
  status: 'DEPLOYING' | 'RUNNING' | 'STOPPED' | 'ERROR';
  publishedPort: number | null;
  createdAt: string;
  project: { id: string; name: string; slug: string };
  server: { id: string; name: string };
  hasSchedule: boolean;
}

export interface DatabaseBackupRoutine {
  id: string;
  name: string;
  image: string;
  project: { id: string; name: string; slug: string };
  server: { id: string; name: string };
  scheduledAt: string;
  retentionDays: number;
  destination: { id: string; label: string } | null;
  lastRun: { status: 'RUNNING' | 'SUCCESS' | 'ERROR'; startedAt: string; error: string | null } | null;
}

export interface BackupDestinationSummary {
  id: string;
  label: string;
  protocol: 'ftp' | 'sftp' | 's3';
  host: string | null;
  port: number | null;
  username: string;
  remotePath: string;
  bucket: string | null;
  region: string | null;
  createdAt: string;
}

export interface DatabaseBackupConfig {
  projectServiceId: string;
  scheduledAt: string | null;
  retentionDays: number;
  destinationId: string | null;
  database: string | null;
}

export interface DatabaseBackupRun {
  id: string;
  projectServiceId: string;
  trigger: 'scheduled' | 'manual';
  status: 'RUNNING' | 'SUCCESS' | 'ERROR';
  fileName: string | null;
  sizeBytes: number | null;
  uploadedRemote: boolean;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface VolumeBackupConfig {
  id: string;
  projectServiceId: string;
  volumeName: string;
  scheduledAt: string | null;
  retentionDays: number;
  destinationId: string | null;
}

export interface VolumeBackupRun {
  id: string;
  configId: string;
  trigger: 'scheduled' | 'manual';
  status: 'RUNNING' | 'SUCCESS' | 'ERROR';
  fileName: string | null;
  sizeBytes: number | null;
  uploadedRemote: boolean;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ServiceVolume {
  name: string;
  source: string;
  destination: string;
  type: 'volume' | 'bind';
  /** 'manual' = adicionado pelo usuário na aba Armazenamento (tem botão de
   * remover); 'manifest' = veio do catálogo/repo, gerido de fora. */
  managed?: 'manifest' | 'manual';
  /** Nome curto do volume manual — o que a rota de remover espera. */
  managedName?: string | null;
  config: VolumeBackupConfig | null;
}

export interface DatabaseTableInfo {
  name: string;
  rowCount: number | null;
}

export interface DatabaseRowsResult {
  columns: string[];
  primaryKeys: string[];
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DatabaseQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowsAffected: number | null;
  truncated: boolean;
}

export interface DatabaseQueryLogEntry {
  id: string;
  query: string;
  ok: boolean;
  rowCount: number | null;
  error: string | null;
  executedAt: string;
  userName: string;
}

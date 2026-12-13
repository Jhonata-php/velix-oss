import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { scanSecurityRisks, highestRiskLevel, validateManifest, pickVersionTags, splitImage, type VelixManifest } from './catalog.util';
import { uptimeKumaManifest } from './manifests/uptime-kuma';
import { grafanaManifest } from './manifests/grafana';
import { prometheusManifest } from './manifests/prometheus';
import { postgresqlManifest } from './manifests/postgresql';
import { mysqlManifest } from './manifests/mysql';
import { redisManifest } from './manifests/redis';
import { minioManifest } from './manifests/minio';
import { giteaManifest } from './manifests/gitea';
import { wordpressManifest } from './manifests/wordpress';
import { n8nManifest } from './manifests/n8n';
import { nextcloudManifest } from './manifests/nextcloud';
import { mariadbManifest } from './manifests/mariadb';
import { mongodbManifest } from './manifests/mongodb';
import { vaultwardenManifest } from './manifests/vaultwarden';
import { jellyfinManifest } from './manifests/jellyfin';
import { photoprismManifest } from './manifests/photoprism';
import { navidromeManifest } from './manifests/navidrome';
import { audiobookshelfManifest } from './manifests/audiobookshelf';
import { nodeRedManifest } from './manifests/node-red';
import { ghostManifest } from './manifests/ghost';
import { paperlessNgxManifest } from './manifests/paperless-ngx';
import { ollamaManifest } from './manifests/ollama';
import { openWebuiManifest } from './manifests/open-webui';
import { homeAssistantManifest } from './manifests/home-assistant';
import { homeAssistantMqttManifest } from './manifests/home-assistant-mqtt';
import { keycloakManifest } from './manifests/keycloak';
import { qbittorrentManifest } from './manifests/qbittorrent';
import { immichManifest } from './manifests/immich';
import { adminerManifest } from './manifests/adminer';
import { zabbixManifest } from './manifests/zabbix';
import { wgEasyManifest } from './manifests/wg-easy';
import { fireflyIiiManifest } from './manifests/firefly-iii';
import { bookstackManifest } from './manifests/bookstack';
import { linkwardenManifest } from './manifests/linkwarden';
import { umamiManifest } from './manifests/umami';
import { plankaManifest } from './manifests/planka';
import { kenerManifest } from './manifests/kener';
import { evolutionApiManifest } from './manifests/evolution-api';
import { chatwootManifest } from './manifests/chatwoot';
import { listmonkManifest } from './manifests/listmonk';
import { matomoManifest } from './manifests/matomo';
import { mattermostManifest } from './manifests/mattermost';
import { odooManifest } from './manifests/odoo';
import { wikijsManifest } from './manifests/wikijs';
import { docmostManifest } from './manifests/docmost';
import { openprojectManifest } from './manifests/openproject';
import { meilisearchManifest } from './manifests/meilisearch';
import { activepiecesManifest } from './manifests/activepieces';
import { evolutionGoManifest } from './manifests/evolution-go';
import { wahaManifest } from './manifests/waha';
import { glpiManifest } from './manifests/glpi';
import { mauticManifest } from './manifests/mautic';
import { dolibarrManifest } from './manifests/dolibarr';
import { snipeItManifest } from './manifests/snipe-it';
import { prestashopManifest } from './manifests/prestashop';
import { leantimeManifest } from './manifests/leantime';
import { hasuraManifest } from './manifests/hasura';
import { minifluxManifest } from './manifests/miniflux';
import { joplinServerManifest } from './manifests/joplin-server';
import { onlyofficeManifest } from './manifests/onlyoffice';
import { shlinkManifest } from './manifests/shlink';
import { QUICK_MANIFESTS } from './manifests/quick-apps';
import { HOST_INSTALL_MANIFESTS, hostManifest } from './host-manifests';
import type { HostInstallManifest } from './catalog.util';

/**
 * Catálogo oficial do Velix — hoje é uma lista embutida no código (curada e
 * versionada junto do projeto, sem nada externo pra sincronizar). Fontes
 * externas (Portainer, Coolify, CasaOS...) viram um `CatalogSource` com
 * sincronização própria quando existirem — arquitetura deliberadamente
 * adiada até haver mais de uma fonte real, pra não construir tabela sem leitor.
 */
const OFFICIAL_MANIFESTS: VelixManifest[] = [
  uptimeKumaManifest,
  grafanaManifest,
  prometheusManifest,
  postgresqlManifest,
  mysqlManifest,
  redisManifest,
  minioManifest,
  giteaManifest,
  wordpressManifest,
  n8nManifest,
  nextcloudManifest,
  mariadbManifest,
  mongodbManifest,
  vaultwardenManifest,
  jellyfinManifest,
  photoprismManifest,
  navidromeManifest,
  audiobookshelfManifest,
  nodeRedManifest,
  ghostManifest,
  paperlessNgxManifest,
  ollamaManifest,
  openWebuiManifest,
  homeAssistantManifest,
  homeAssistantMqttManifest,
  keycloakManifest,
  qbittorrentManifest,
  immichManifest,
  adminerManifest,
  zabbixManifest,
  wgEasyManifest,
  fireflyIiiManifest,
  bookstackManifest,
  linkwardenManifest,
  umamiManifest,
  plankaManifest,
  kenerManifest,
  evolutionApiManifest,
  chatwootManifest,
  listmonkManifest,
  matomoManifest,
  mattermostManifest,
  odooManifest,
  wikijsManifest,
  docmostManifest,
  openprojectManifest,
  meilisearchManifest,
  activepiecesManifest,
  evolutionGoManifest,
  wahaManifest,
  glpiManifest,
  mauticManifest,
  dolibarrManifest,
  snipeItManifest,
  prestashopManifest,
  leantimeManifest,
  hasuraManifest,
  minifluxManifest,
  joplinServerManifest,
  onlyofficeManifest,
  shlinkManifest,
  ...QUICK_MANIFESTS,
];

/**
 * "Em alta" é curadoria, não métrica — o Velix não coleta instalação de
 * ninguém pra ranquear nada. É uma lista de slugs mantida à mão aqui em vez de
 * um campo em cada manifesto: assim dá pra mexer na vitrine (entrar, sair,
 * reordenar) sem tocar em 100 arquivos de definição de aplicação.
 */
const TRENDING_SLUGS = new Set([
  'immich',
  'homepage',
  'beszel',
  'dockge',
  'pocket-id',
  'stirling-pdf',
  'glance',
  'mealie',
  'actual-budget',
  'memos',
  'searxng',
  'forgejo',
  'adguard-home',
  'portainer',
  'nocodb',
  'it-tools',
  'n8n',
  'ollama',
  'open-webui',
  'uptime-kuma',
  'vaultwarden',
  'jellyfin',
  'paperless-ngx',
  'nextcloud',
  'linkwarden',
  'homarr',
  'umami',
  'planka',
  'firefly-iii',
  'homebox',
  'kener',
  'dozzle',
  'evolution-api',
  'evolution-go',
  'glpi',
  'chatwoot',
  'activepieces',
  'docmost',
]);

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
  source: 'velix-official';
  trust: 'official';
  /** 'compose' = implantado como serviço Docker do projeto; 'host-install' =
   * instalador oficial do fabricante direto no servidor (UniFi OS Server). */
  kind: 'compose' | 'host-install';
  riskLevel: ReturnType<typeof highestRiskLevel>;
  trending: boolean;
  servicesCount: number;
  minResources: VelixManifest['minResources'];
  installed: CatalogInstallInfo[];
}

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /** Cruza o catálogo com o que está de fato implantado em qualquer servidor —
   * é isso que decide se o card mostra "Instalar" ou "Abrir", não um campo solto no frontend. */
  private async installStateByManifestSlug(): Promise<Map<string, CatalogInstallInfo[]>> {
    const apps = await this.prisma.application.findMany({
      where: { status: { not: 'REMOVING' } },
      include: {
        server: { select: { id: true, name: true } },
        domains: { where: { status: 'ACTIVE' }, take: 1 },
        deployments: { select: { manifestSlug: true } },
      },
    });
    const map = new Map<string, CatalogInstallInfo[]>();
    for (const app of apps) {
      // Um projeto pode ter várias implantações de manifestos diferentes — cada
      // uma conta pra "instalado" só no manifesto que ela de fato é.
      for (const deployment of app.deployments) {
        if (!deployment.manifestSlug) continue;
        const list = map.get(deployment.manifestSlug) ?? [];
        list.push({
          serverId: app.serverId,
          serverName: app.server.name,
          applicationId: app.id,
          status: app.status,
          hostname: app.domains[0]?.hostname ?? null,
        });
        map.set(deployment.manifestSlug, list);
      }
    }
    return map;
  }

  private toSummary(manifest: VelixManifest, installed: CatalogInstallInfo[] = []): CatalogApplicationSummary {
    return {
      slug: manifest.slug,
      name: manifest.name,
      description: manifest.description,
      category: manifest.category,
      version: manifest.version,
      icon: manifest.icon,
      author: manifest.author,
      source: 'velix-official',
      trust: 'official',
      kind: 'compose',
      riskLevel: highestRiskLevel(scanSecurityRisks(manifest)),
      trending: TRENDING_SLUGS.has(manifest.slug),
      servicesCount: manifest.services.length,
      minResources: manifest.minResources,
      installed,
    };
  }

  async list(): Promise<CatalogApplicationSummary[]> {
    const installState = await this.installStateByManifestSlug();
    return [
      ...OFFICIAL_MANIFESTS.map((m) => this.toSummary(m, installState.get(m.slug) ?? [])),
      ...HOST_INSTALL_MANIFESTS.map((m) => this.toHostSummary(m, installState.get(m.slug) ?? [])),
    ];
  }

  private toHostSummary(m: HostInstallManifest, installed: CatalogInstallInfo[] = []): CatalogApplicationSummary {
    return {
      slug: m.slug,
      name: m.name,
      description: m.description,
      category: m.category,
      version: 'instalador oficial',
      icon: m.icon,
      author: m.author,
      source: 'velix-official',
      trust: 'official',
      kind: 'host-install',
      // Roda como root com o instalador do fabricante, fora do Docker — o
      // risco é do mesmo tamanho de rodar o instalador à mão.
      riskLevel: 'high',
      trending: false,
      servicesCount: 1,
      minResources: { memoryMb: m.minResources.memoryMb },
      installed,
    };
  }

  getManifest(slug: string): VelixManifest {
    const manifest = this.getManifestSafe(slug);
    if (!manifest) throw new NotFoundException(`Aplicação "${slug}" não encontrada no catálogo`);
    return manifest;
  }

  /** Mesma busca de `getManifest`, mas `null` em vez de lançar — pra chamadas
   * internas (nome do banco pra backup/console/túnel) que não podem derrubar
   * a operação inteira só porque o manifesto de origem mudou de versão ou
   * saiu do catálogo; nesses casos o chamador cai pro fallback dele mesmo. */
  getManifestSafe(slug: string): VelixManifest | null {
    return OFFICIAL_MANIFESTS.find((m) => m.slug === slug) ?? null;
  }

  private readonly tagCache = new Map<string, { at: number; tags: string[] }>();

  /** Versões que dá pra instalar/atualizar: a lista testada do manifesto (apps em família) ou as tags mais novas do
   * registro (Docker Hub / ghcr) com a mesma forma da tag do catálogo. Sem rede/registro: só a do catálogo. */
  async versions(slug: string): Promise<{ current: string; options: string[]; source: 'manifest' | 'registry' | 'none' }> {
    const manifest = this.getManifest(slug);
    if (manifest.versioning) return { current: manifest.versioning.default, options: manifest.versioning.options, source: 'manifest' };
    const primary = manifest.services.find((s) => s.name === manifest.primaryService) ?? manifest.services[0];
    const { repo, tag } = splitImage(primary.image);
    const tags = await this.registryTags(repo);
    const options = pickVersionTags(tag, tags);
    if (!options.includes(tag)) options.push(tag);
    return { current: tag, options, source: tags.length > 0 ? 'registry' : 'none' };
  }

  /** Tags públicas de uma imagem (cache de 6 h; falha de rede = lista vazia). */
  async registryTags(repo: string): Promise<string[]> {
    const hit = this.tagCache.get(repo);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.tags;
    let tags: string[] = [];
    try {
      const first = repo.split('/')[0];
      const get = async (url: string, headers: Record<string, string> = {}) => {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(8_000) });
        return res.ok ? res.json() : null;
      };
      if (!first.includes('.')) {
        const path = repo.includes('/') ? repo : `library/${repo}`;
        for (let page = 1; page <= 3; page++) {
          const body = (await get(`https://hub.docker.com/v2/repositories/${path}/tags?page_size=100&page=${page}&ordering=last_updated`)) as { results?: { name: string }[]; next?: string | null } | null;
          tags.push(...(body?.results ?? []).map((t) => t.name));
          if (!body?.next) break;
        }
      } else if (first === 'ghcr.io' || first === 'lscr.io') {
        const path = first === 'lscr.io' ? repo.replace('lscr.io/', '') : repo.replace('ghcr.io/', '');
        const token = ((await get(`https://ghcr.io/token?scope=repository:${path}:pull`)) as { token?: string } | null)?.token;
        if (token) {
          const body = (await get(`https://ghcr.io/v2/${path}/tags/list?n=1000`, { Authorization: `Bearer ${token}` })) as { tags?: string[] } | null;
          tags = body?.tags ?? [];
        }
      }
    } catch {
      tags = [];
    }
    if (tags.length > 0) this.tagCache.set(repo, { at: Date.now(), tags });
    return tags;
  }

  async getDetail(slug: string) {
    const host = hostManifest(slug);
    if (host) {
      const installState = await this.installStateByManifestSlug();
      return {
        ...this.toHostSummary(host, installState.get(slug) ?? []),
        documentationUrl: host.documentationUrl,
        websiteUrl: host.websiteUrl,
        repositoryUrl: undefined,
        screenshots: [],
        host: {
          minResources: host.minResources,
          recommendedResources: host.recommendedResources,
          supportedOs: host.supportedOs,
          uiPort: host.uiPort,
          ports: host.ports,
          notes: host.notes,
        },
        versioning: null,
        services: [],
        primaryService: host.slug,
        primaryPort: host.uiPort,
        secretKeys: [],
        validation: { ok: true, errors: [] },
        securityFindings: [
          { level: 'high', message: 'O instalador oficial da Ubiquiti roda como root no servidor e instala o Podman — fora do Docker do Velix.' },
          { level: 'medium', message: `Abre ${host.ports.filter((p) => p.public).length} portas pra internet (adoção, STUN, portal de convidados).` },
        ],
      };
    }
    const manifest = this.getManifest(slug);
    const findings = scanSecurityRisks(manifest);
    const installState = await this.installStateByManifestSlug();
    return {
      ...this.toSummary(manifest, installState.get(manifest.slug) ?? []),
      documentationUrl: manifest.documentationUrl,
      repositoryUrl: manifest.repositoryUrl,
      websiteUrl: manifest.websiteUrl,
      screenshots: manifest.screenshots ?? [],
      versioning: manifest.versioning ? { default: manifest.versioning.default, options: manifest.versioning.options } : null,
      services: manifest.services.map((s) => ({
        name: s.name,
        label: s.label ?? null,
        image: s.image,
        volumes: s.volumes ?? [],
        ports: s.ports ?? [],
        variables: s.variables ?? [],
        optional: !!s.optional,
        dependsOn: s.dependsOn ?? [],
      })),
      primaryService: manifest.primaryService,
      primaryPort: manifest.primaryPort,
      // Só o nome de cada segredo — o valor nunca existe fora do deploy de verdade.
      secretKeys: (manifest.secrets ?? []).map((s) => s.key),
      validation: validateManifest(manifest),
      securityFindings: findings,
    };
  }
}

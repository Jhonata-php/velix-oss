import { Injectable, Logger } from '@nestjs/common';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { LicenseSettingsService } from '../license/license-settings.service';

export interface ReleaseInfo {
  version: string;
  publishedAt: string | null;
  /** HTML já sanitizado — seguro pra `dangerouslySetInnerHTML` sem sanitização extra no frontend. */
  changelogHtml: string;
  downloadUrl: string | null;
}

export type ReleaseCheckResult = { ok: true; release: ReleaseInfo | null } | { ok: false; error: string };

interface CloudVersion {
  version: string;
  changelog: string | null;
  downloadUrl: string | null;
  publishedAt: string;
}

// 10min: mesma cadência do check-in (LicenseCheckinService), sem motivo pra
// consultar mais rápido que isso.
const CACHE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Histórico de versões publicadas — consultado no Velix Cloud (velix-admin,
 * `GET /api/v1/versions/public`, autenticado pela mesma license_key do
 * check-in) em vez de bater direto no GitHub. Antes cada instalação
 * precisava do próprio UPDATE_GITHUB_TOKEN pra não esbarrar no rate limit da
 * API pública do GitHub; o velix-admin já mantém essa lista sincronizada
 * (ver versionsync no repositório dele), então cada instalação só lê dali.
 */
@Injectable()
export class CloudReleaseService {
  private readonly logger = new Logger(CloudReleaseService.name);
  private cache: { releases: ReleaseInfo[]; expiresAt: number } | null = null;

  constructor(private readonly settings: LicenseSettingsService) {}

  /** Todas as versões publicadas, mais recente primeiro (ordem já vem assim
   * do velix-admin). */
  async listReleases(force = false): Promise<{ ok: true; releases: ReleaseInfo[] } | { ok: false; error: string }> {
    if (!force && this.cache && this.cache.expiresAt > Date.now()) {
      return { ok: true, releases: this.cache.releases };
    }

    const { adminUrl, licenseKey } = await this.settings.resolve();
    if (!adminUrl || !licenseKey) {
      return { ok: false, error: 'Instalação ainda não conectada ao Velix Cloud.' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`${adminUrl}/api/v1/versions/public`, {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${licenseKey}` },
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === 'AbortError';
      this.logger.warn(`Falha ao consultar versões no Velix Cloud: ${err instanceof Error ? err.message : err}`);
      return {
        ok: false,
        error: timedOut ? 'Tempo esgotado ao consultar o Velix Cloud.' : 'Não foi possível conectar ao Velix Cloud.',
      };
    } finally {
      clearTimeout(timeout);
    }

    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: 'Licença do Velix Cloud inválida ou revogada.' };
    }
    if (!res.ok) {
      this.logger.warn(`Velix Cloud respondeu ${res.status} ao listar versões.`);
      return { ok: false, error: `Velix Cloud respondeu com erro (${res.status}).` };
    }

    const raw = (await res.json()) as CloudVersion[];
    const releases = raw.map(
      (v): ReleaseInfo => ({
        version: v.version,
        publishedAt: v.publishedAt,
        changelogHtml: renderChangelog(v.changelog),
        downloadUrl: v.downloadUrl,
      }),
    );

    this.cache = { releases, expiresAt: Date.now() + CACHE_TTL_MS };
    return { ok: true, releases };
  }

  async getLatestRelease(opts: { force?: boolean } = {}): Promise<ReleaseCheckResult> {
    const result = await this.listReleases(opts.force);
    if (!result.ok) return result;
    return { ok: true, release: result.releases[0] ?? null };
  }
}

function renderChangelog(markdown: string | null): string {
  if (!markdown) return '';
  const rawHtml = marked.parse(markdown, { async: false }) as string;
  return sanitizeHtml(rawHtml, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(['h1', 'h2', 'img']),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      img: ['src', 'alt'],
      a: ['href', 'name', 'target', 'rel'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer', target: '_blank' }),
    },
  });
}

import { request } from 'https';
import { buildSnapshot, countClients, integrationBase, normalizeDevice, pageData, type UnifiSiteSnapshot, type UnifiSnapshot } from './host-apps.util';

/**
 * Cliente mínimo da Integration API do UniFi Network (chave local, header
 * X-API-KEY). `insecure` só quando se fala direto com IP:11443 (certificado
 * autoassinado do UniFi OS); pelo domínio do Velix o certificado é válido.
 */
export class UnifiApi {
  constructor(
    private readonly origin: string,
    private readonly apiKey: string,
    private readonly insecure = false,
  ) {}

  get<T = unknown>(path: string, timeoutMs = 15_000): Promise<T> {
    const url = new URL(`${integrationBase(this.origin)}${path}`);
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        { method: 'GET', headers: { 'X-API-KEY': this.apiKey, Accept: 'application/json' }, rejectUnauthorized: !this.insecure, timeout: timeoutMs },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status === 401 || status === 403) return reject(new Error('chave de API recusada pelo UniFi (gere uma chave local em Configurações › Integrações)'));
            if (status === 404) return reject(new Error('Integration API não encontrada — confira se o UniFi Network está instalado e atualizado'));
            if (status < 200 || status >= 300) return reject(new Error(`UniFi respondeu HTTP ${status}`));
            try {
              resolve(JSON.parse(body) as T);
            } catch {
              reject(new Error('resposta do UniFi não é JSON'));
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('UniFi não respondeu a tempo')));
      req.on('error', reject);
      req.end();
    });
  }

  /** Lista paginada inteira (até `max` itens). */
  async all(path: string, max = 1000): Promise<unknown[]> {
    const out: unknown[] = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let offset = 0; offset < max; offset += 200) {
      const page = pageData(await this.get(`${path}${sep}offset=${offset}&limit=200`));
      out.push(...page.data);
      if (page.data.length < 200 || out.length >= page.totalCount) break;
    }
    return out;
  }

  async snapshot(): Promise<UnifiSnapshot> {
    const info = (await this.get<{ applicationVersion?: string }>('/info').catch(() => null)) ?? null;
    const sites = (await this.all('/sites', 200)) as { id: string; name?: string; internalReference?: string }[];
    const out: UnifiSiteSnapshot[] = [];
    for (const site of sites) {
      const devices = (await this.all(`/sites/${encodeURIComponent(site.id)}/devices`)).map(normalizeDevice);
      const clients = countClients(await this.all(`/sites/${encodeURIComponent(site.id)}/clients`, 5000));
      out.push({ id: site.id, name: site.name || site.internalReference || 'Default', devices, clients });
    }
    return buildSnapshot(info?.applicationVersion ?? null, out);
  }
}

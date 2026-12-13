import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { isIP } from 'net';
import maxmind, { type AsnResponse, type CityResponse } from 'maxmind';

export interface IpGeo {
  lat: number;
  lon: number;
  country: string | null;
  countryCode: string | null;
  city: string | null;
}

export interface IpInfo {
  location: string | null;
  provider: string | null;
}

// Bases gratuitas da DB-IP (CC BY 4.0): sem chave nem cadastro, ficam no
// servidor — o IP de quem tenta entrar não sai pra serviço nenhum.
const FILES = { city: 'dbip-city-lite', asn: 'dbip-asn-lite' } as const;
const MAX_AGE_MS = 35 * 24 * 60 * 60 * 1000; // DB-IP publica uma por mês

/** Localização e provedor de um IP, pra mostrar no pedido de aprovação de login. */
@Injectable()
export class GeoIpService implements OnModuleInit {
  private readonly logger = new Logger(GeoIpService.name);
  private readonly dir = `${process.env.VELIX_HOST_DIR ?? '/tmp'}/data/geoip`;

  onModuleInit() {
    // Em segundo plano: a API sobe sem esperar ~65 MB de download.
    void this.refresh();
  }

  async lookup(ip: string): Promise<IpInfo> {
    if (!isIP(ip)) return { location: null, provider: null };
    if (isPrivate(ip)) return { location: 'Rede local', provider: null };
    // ponytail: abre a base a cada consulta (~130 MB lidos e soltos) — login
    // pedindo aprovação é raro; manter em memória custaria isso o tempo todo.
    const [city, asn] = await Promise.all([this.read<CityResponse>(FILES.city, ip), this.read<AsnResponse>(FILES.asn, ip)]);
    const name = (n?: { 'pt-BR'?: string; en?: string }) => n?.['pt-BR'] ?? n?.en;
    // Set: "Rio de Janeiro, Rio de Janeiro" (cidade = estado) vira uma vez só.
    const location = [...new Set([name(city?.city?.names), city?.subdivisions?.[0] && name(city.subdivisions[0].names), name(city?.country?.names)])]
      .filter(Boolean)
      .join(', ');
    return { location: location || null, provider: asn?.autonomous_system_organization ?? null };
  }

  /** Vários IPs de uma vez, abrindo a base uma vez só (o `lookup` abre a cada chamada). Sem base ainda: vazio. */
  async locateMany(ips: string[]): Promise<Map<string, IpGeo>> {
    const out = new Map<string, IpGeo>();
    const path = `${this.dir}/${FILES.city}.mmdb`;
    if (!existsSync(path)) return out;
    try {
      const reader = await maxmind.open<CityResponse>(path, { cache: { max: 1000 } });
      for (const ip of ips) {
        if (!isIP(ip) || isPrivate(ip)) continue;
        const r = reader.get(ip);
        if (r?.location?.latitude === undefined || r.location.longitude === undefined) continue;
        const name = (n?: { 'pt-BR'?: string; en?: string }) => n?.['pt-BR'] ?? n?.en ?? null;
        out.set(ip, {
          lat: r.location.latitude,
          lon: r.location.longitude,
          country: name(r.country?.names),
          countryCode: r.country?.iso_code ?? null,
          city: name(r.city?.names),
        });
      }
    } catch (err) {
      this.logger.warn(`geoip: ${err instanceof Error ? err.message : err}`);
    }
    return out;
  }

  private async read<T extends CityResponse | AsnResponse>(file: string, ip: string): Promise<T | null> {
    const path = `${this.dir}/${file}.mmdb`;
    if (!existsSync(path)) return null;
    try {
      const reader = await maxmind.open<T>(path, { cache: { max: 1 } });
      return reader.get(ip);
    } catch (err) {
      this.logger.warn(`geoip ${file}: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }

  private async refresh() {
    try {
      mkdirSync(this.dir, { recursive: true });
      for (const file of Object.values(FILES)) {
        const path = `${this.dir}/${file}.mmdb`;
        if (existsSync(path) && Date.now() - statSync(path).mtimeMs < MAX_AGE_MS) continue;
        await this.download(file, path);
      }
    } catch (err) {
      this.logger.warn(`Base de localização por IP indisponível: ${err instanceof Error ? err.message : err}`);
    }
  }

  private async download(file: string, path: string) {
    // A do mês corrente pode ainda não ter saído nos primeiros dias.
    const now = new Date();
    const months = [0, 1].map((back) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    });
    for (const month of months) {
      const res = await fetch(`https://download.db-ip.com/free/${file}-${month}.mmdb.gz`);
      if (!res.ok || !res.body) continue;
      const tmp = `${path}.tmp`;
      await pipeline(Readable.fromWeb(res.body as never), createGunzip(), createWriteStream(tmp));
      renameSync(tmp, path);
      this.logger.log(`Base ${file} (${month}) atualizada.`);
      return;
    }
    throw new Error(`não foi possível baixar ${file}`);
  }
}

export function isPrivate(ip: string): boolean {
  return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip);
}

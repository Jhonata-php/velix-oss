import { BadRequestException, Injectable } from '@nestjs/common';
import { GeoIpService } from '../auth/geoip.service';
import { ServersService } from '../servers/servers.service';
import { SshService } from '../ssh/ssh.service';
import { TRAEFIK_CONTAINER, TRAEFIK_LOGS_DIR } from '../traefik/traefik.util';
import { PrismaService } from '../prisma/prisma.service';
import { routerLabel, CONNECTIONS_COMMAND, parseConnections, serviceLabel, banCommand, banRefusal, FirewallState, LIST_COMMAND, parseAccessLine, parseBanTarget, parseFirewallOutput, setupCommand, unbanCommand } from './firewall.util';

@Injectable()
export class SecurityService {
  constructor(
    private readonly servers: ServersService,
    private readonly ssh: SshService,
    private readonly geo: GeoIpService,
    private readonly prisma: PrismaService,
  ) {}

  /** "all" = todos os servidores cadastrados; senão, só o escolhido. */
  private async targets(id: string): Promise<{ id: string; name: string; isLocal: boolean }[]> {
    const all = (await this.servers.findAll()) as { id: string; name: string; isLocal?: boolean }[];
    const list = all.map((s) => ({ id: s.id, name: s.name, isLocal: !!s.isLocal }));
    return id === 'all' ? list : list.filter((s) => s.id === id);
  }

  private async firewallOf(serverId: string): Promise<FirewallState> {
    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const res = await this.ssh.runCommand(options, LIST_COMMAND, 30_000);
    if (!res.ok && !res.stdout) throw new BadRequestException(`Não foi possível ler o firewall: ${res.stderr || res.message}`);
    const state = parseFirewallOutput(res.stdout);
    // Reinício do servidor (ou alguém mexeu nas regras): as regras somem mas o arquivo fica — reaplica.
    if (!state.applied) await this.ssh.runCommand(options, `${setupCommand()} && sudo /usr/local/sbin/velix-bans-apply`, 30_000);
    return { ...state, applied: true };
  }

  /** Estado do firewall de um servidor ou de todos; um servidor fora do ar não derruba os outros. */
  async firewall(id: string) {
    const targets = await this.targets(id);
    const servers = await Promise.all(
      targets.map(async (t) => {
        try {
          return { ...t, state: await this.firewallOf(t.id), error: null as string | null };
        } catch (err) {
          return { ...t, state: null, error: err instanceof Error ? err.message : 'Falha ao ler o firewall' };
        }
      }),
    );
    return { servers };
  }

  async ban(id: string, rawIp: string, reason: string, callerIp: string) {
    const target = parseBanTarget(rawIp ?? '');
    if (!target) throw new BadRequestException('Informe um IP válido (ex.: 203.0.113.5) ou uma faixa (ex.: 203.0.113.0/24).');
    const targets = await this.targets(id);
    const errors: string[] = [];
    await Promise.all(
      targets.map(async (t) => {
        const { server, options } = await this.servers.getServerWithConnectOptions(t.id);
        const refusal = banRefusal(target, [callerIp, server.publicIp ?? '', server.hostname ?? '']);
        if (refusal) return errors.push(`${t.name}: ${refusal}`);
        const res = await this.ssh.runCommand(options, banCommand(target, reason ?? ''), 30_000);
        if (!res.ok) errors.push(`${t.name}: ${res.stderr || res.message}`);
      }),
    );
    if (errors.length === targets.length && errors.length > 0) throw new BadRequestException(errors.join(' | '));
    return this.firewall(id);
  }

  async unban(id: string, rawIp: string) {
    const target = parseBanTarget(rawIp ?? '');
    if (!target) throw new BadRequestException('IP inválido.');
    const targets = await this.targets(id);
    await Promise.all(
      targets.map(async (t) => {
        const { options } = await this.servers.getServerWithConnectOptions(t.id);
        await this.ssh.runCommand(options, unbanCommand(target), 30_000);
      }),
    );
    return this.firewall(id);
  }

  /** Linhas do access.log de um servidor: o arquivo do Traefik instalado pelo painel ou, no Traefik
   * compartilhado do servidor do Velix (que escreve na saída do container), o `docker logs`. */
  private async accessLines(serverId: string, minutes: number): Promise<string> {
    const { options } = await this.servers.getServerWithConnectOptions(serverId);
    const file = await this.ssh.runCommand(options, `sudo tail -n 30000 ${TRAEFIK_LOGS_DIR}/access.log 2>/dev/null`, 30_000);
    if (file.stdout.trim()) return file.stdout;
    const logs = await this.ssh.runCommand(options, `sudo docker logs --since ${Math.ceil(minutes)}m ${TRAEFIK_CONTAINER} 2>&1 | tail -n 30000`, 45_000);
    return logs.stdout;
  }

  /** Quem está acessando os domínios: access.log do Traefik de um servidor (ou de todos) + localização do IP. */
  async access(id: string, rawMinutes = 60) {
    const minutes = Math.min(Math.max(rawMinutes, 5), 1440);
    const targets = await this.targets(id);
    const since = Date.now() - minutes * 60_000;
    const hostById = new Map((await this.prisma.domain.findMany({ select: { id: true, hostname: true } })).map((d) => [d.id.replace(/-/g, ''), d.hostname]));
    const perServer = await Promise.all(
      targets.map(async (t) => {
        try {
          const raw = await this.accessLines(t.id, minutes);
          const { options } = await this.servers.getServerWithConnectOptions(t.id);
          const conns = parseConnections((await this.ssh.runCommand(options, CONNECTIONS_COMMAND, 15_000)).stdout);
          const events = raw
            .split('\n')
            .map(parseAccessLine)
            .filter((e): e is NonNullable<typeof e> => !!e && e.at.getTime() >= since);
          return { t, events, conns, hasLog: raw.length > 0, error: null as string | null };
        } catch (err) {
          return { t, events: [], conns: [], hasLog: false, error: err instanceof Error ? err.message : 'falha' };
        }
      }),
    );

    const byIp = new Map<string, { ip: string; hits: number; errors: number; last: Date; routers: Set<string>; servers: Set<string> }>();
    const byRouter = new Map<string, number>();
    let total = 0;
    for (const { t, events } of perServer) {
      for (const e of events) {
        total++;
        const cur = byIp.get(e.ip) ?? { ip: e.ip, hits: 0, errors: 0, last: e.at, routers: new Set<string>(), servers: new Set<string>() };
        cur.hits++;
        if (e.status >= 400) cur.errors++;
        if (e.at > cur.last) cur.last = e.at;
        const label = routerLabel(e.router, hostById);
        cur.routers.add(label);
        cur.servers.add(t.name);
        byIp.set(e.ip, cur);
        byRouter.set(label, (byRouter.get(label) ?? 0) + 1);
      }
    }
    const top = [...byIp.values()].sort((a, b) => b.hits - a.hits).slice(0, 200);

    // Conexões diretas ao servidor (SSH, bancos, e-mail...), por IP — independentes do Traefik.
    const byConn = new Map<string, { ip: string; count: number; services: Set<string>; servers: Set<string> }>();
    for (const { t, conns } of perServer) {
      for (const c of conns) {
        const cur = byConn.get(c.ip) ?? { ip: c.ip, count: 0, services: new Set<string>(), servers: new Set<string>() };
        cur.count++;
        cur.services.add(serviceLabel(c.port));
        cur.servers.add(t.name);
        byConn.set(c.ip, cur);
      }
    }
    const conns = [...byConn.values()].sort((a, b) => b.count - a.count).slice(0, 100);
    const geo = await this.geo.locateMany([...top.map((t) => t.ip), ...conns.map((c) => c.ip)]);

    const countries = new Map<string, { code: string | null; name: string; hits: number }>();
    const visitors = top.map((t) => {
      const g = geo.get(t.ip) ?? null;
      const key = g?.countryCode ?? '??';
      const c = countries.get(key) ?? { code: g?.countryCode ?? null, name: g?.country ?? 'Desconhecido', hits: 0 };
      c.hits += t.hits;
      countries.set(key, c);
      return { ip: t.ip, hits: t.hits, errors: t.errors, last: t.last, domains: [...t.routers].slice(0, 3), servers: [...t.servers], geo: g };
    });
    return {
      minutes,
      total,
      uniqueIps: byIp.size,
      hasLog: perServer.some((p) => p.hasLog || p.conns.length > 0),
      geoReady: geo.size > 0 || top.length === 0,
      servers: perServer.map((p) => ({ id: p.t.id, name: p.t.name, hits: p.events.length, connections: p.conns.length, hasLog: p.hasLog, error: p.error })),
      connections: conns.map((c) => ({ ip: c.ip, count: c.count, services: [...c.services], servers: [...c.servers], geo: geo.get(c.ip) ?? null })),
      totalConnections: perServer.reduce((n, p) => n + p.conns.length, 0),
      visitors,
      countries: [...countries.values()].sort((a, b) => b.hits - a.hits).slice(0, 12),
      routers: [...byRouter].map(([name, hits]) => ({ name, hits })).sort((a, b) => b.hits - a.hits).slice(0, 12),
    };
  }
}

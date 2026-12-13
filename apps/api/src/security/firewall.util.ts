import { isIPv4 } from 'net';
import { isPrivate } from '../auth/geoip.service';

export const BANS_FILE = '/etc/velix/bans.txt';
export const APPLY_SCRIPT = '/usr/local/sbin/velix-bans-apply';
const UNIT_FILE = '/etc/systemd/system/velix-bans.service';

export interface Ban {
  ip: string;
  since: string;
  reason: string;
}

/** IPv4 ou faixa CIDR (/8 a /32) — só isso entra num comando do servidor, então nada de shell vaza. */
export function parseBanTarget(input: string): string | null {
  const t = input.trim();
  const [ip, mask, extra] = t.split('/');
  if (extra !== undefined || !isIPv4(ip)) return null;
  if (mask !== undefined && !/^(8|9|[12]\d|3[0-2])$/.test(mask)) return null;
  return t;
}

/** Recusa o que derrubaria o próprio acesso: IP de rede local/loopback e o IP de quem está pedindo. */
export function banRefusal(target: string, protectedIps: string[]): string | null {
  const ip = target.split('/')[0];
  if (isPrivate(ip) || ip === '0.0.0.0') return 'Esse endereço é de rede local — banir isso derrubaria o próprio servidor.';
  if (target.endsWith('/8') || /\/(9|1\d)$/.test(target)) return 'Faixa grande demais — use /20 a /32.';
  const mine = protectedIps.find((p) => p && (p === ip || (target.includes('/') && sameNet(p, target))));
  return mine ? `Esse é o IP ${mine} (o seu acesso ou o do servidor) — não dá para banir.` : null;
}

function sameNet(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split('/');
  const toInt = (a: string) => a.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
  if (!isIPv4(ip)) return false;
  const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (toInt(ip) & mask) === (toInt(base) & mask);
}

/** Script (idempotente) que recria a chain VELIX-BAN a partir do arquivo e a liga na INPUT e na DOCKER-USER
 * (esta pega o tráfego dos containers). Roda no boot por um serviço systemd. */
export function applyScriptBody(): string {
  return `#!/bin/sh
# Gerado pelo Velix: reaplica os bloqueios de ${BANS_FILE}
iptables -N VELIX-BAN 2>/dev/null
iptables -F VELIX-BAN
while IFS="$(printf '\\t')" read -r ip since reason; do
  [ -n "$ip" ] && iptables -A VELIX-BAN -s "$ip" -j DROP
done < ${BANS_FILE}
iptables -C INPUT -j VELIX-BAN 2>/dev/null || iptables -I INPUT 1 -j VELIX-BAN
if iptables -L DOCKER-USER -n >/dev/null 2>&1; then
  iptables -C DOCKER-USER -j VELIX-BAN 2>/dev/null || iptables -I DOCKER-USER 1 -j VELIX-BAN
fi
exit 0
`;
}

function unitBody(): string {
  return `[Unit]
Description=Bloqueios de IP do Velix
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=${APPLY_SCRIPT}
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`;
}

/** Prepara o servidor (arquivo, script e serviço de boot) — seguro rodar sempre. */
export function setupCommand(): string {
  const script = Buffer.from(applyScriptBody()).toString('base64');
  const unit = Buffer.from(unitBody()).toString('base64');
  return [
    'sudo mkdir -p /etc/velix',
    `sudo touch ${BANS_FILE}`,
    `echo ${script} | base64 -d | sudo tee ${APPLY_SCRIPT} >/dev/null`,
    `sudo chmod 755 ${APPLY_SCRIPT}`,
    `echo ${unit} | base64 -d | sudo tee ${UNIT_FILE} >/dev/null`,
    'sudo systemctl daemon-reload',
    'sudo systemctl enable velix-bans.service >/dev/null 2>&1 || true',
  ].join(' && ');
}

export function banCommand(target: string, reason: string, now = new Date()): string {
  const safeReason = reason.replace(/[^\p{L}\p{N} .,_\-()]/gu, '').slice(0, 80);
  // grep -v antes de acrescentar: banir duas vezes o mesmo IP não duplica a linha
  return `${setupCommand()} && sudo sed -i '\\|^${target.replace(/[./]/g, '\\$&')}\\t|d' ${BANS_FILE} && printf '%s\\t%s\\t%s\\n' '${target}' '${now.toISOString()}' '${safeReason}' | sudo tee -a ${BANS_FILE} >/dev/null && sudo ${APPLY_SCRIPT}`;
}

export function unbanCommand(target: string): string {
  const ip = target.split('/')[0];
  return `sudo sed -i '\\|^${target.replace(/[./]/g, '\\$&')}\\t|d' ${BANS_FILE} 2>/dev/null; [ -x ${APPLY_SCRIPT} ] && sudo ${APPLY_SCRIPT}; command -v fail2ban-client >/dev/null 2>&1 && sudo fail2ban-client unban ${ip} >/dev/null 2>&1; true`;
}

export const LIST_COMMAND = [
  `echo '##BANS'; cat ${BANS_FILE} 2>/dev/null`,
  `echo '##F2B'; if command -v fail2ban-client >/dev/null 2>&1; then for j in $(sudo fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr -d ','); do echo "J:$j"; sudo fail2ban-client status $j 2>/dev/null | sed -n 's/.*Banned IP list:[[:space:]]*//p'; done; fi`,
  `echo '##PORTS'; ss -tlnH 2>/dev/null | awk '{print $4}'`,
  `echo '##APPLIED'; sudo iptables -S VELIX-BAN 2>/dev/null | grep -c -- '-A' ; true`,
].join('; ');

export interface Jail {
  name: string;
  banned: string[];
}

export interface FirewallState {
  bans: Ban[];
  jails: Jail[];
  fail2ban: boolean;
  /** Portas TCP em escuta no servidor, sem repetir (0.0.0.0 e :: viram "pública"). */
  ports: { port: number; scope: 'public' | 'local' }[];
  applied: boolean;
}

export function parseFirewallOutput(out: string): FirewallState {
  const sections: Record<string, string[]> = {};
  let cur = '';
  for (const line of out.split('\n')) {
    const m = /^##(\w+)$/.exec(line.trim());
    if (m) {
      cur = m[1];
      sections[cur] = [];
    } else if (cur) sections[cur].push(line);
  }
  const bans: Ban[] = (sections.BANS ?? [])
    .map((l) => l.split('\t'))
    .filter((p) => p[0] && parseBanTarget(p[0]))
    .map(([ip, since, reason]) => ({ ip, since: since ?? '', reason: reason ?? '' }));

  const jails: Jail[] = [];
  for (const line of sections.F2B ?? []) {
    const j = /^J:(.+)$/.exec(line.trim());
    if (j) jails.push({ name: j[1], banned: [] });
    else if (jails.length) jails[jails.length - 1].banned = line.split(/\s+/).filter((ip) => parseBanTarget(ip));
  }

  const ports = new Map<number, 'public' | 'local'>();
  for (const addr of sections.PORTS ?? []) {
    const m = /^(.*):(\d+)$/.exec(addr.trim());
    if (!m) continue;
    const scope = /^(127\.|\[::1\]|::1$)/.test(m[1]) ? 'local' : 'public';
    const port = Number(m[2]);
    if (ports.get(port) !== 'public') ports.set(port, scope);
  }
  return {
    bans,
    jails,
    fail2ban: (sections.F2B ?? []).length > 0,
    ports: [...ports].map(([port, scope]) => ({ port, scope })).sort((a, b) => a.port - b.port),
    applied: Number((sections.APPLIED ?? [])[0] ?? 0) > 0 || bans.length === 0,
  };
}

export interface AccessEvent {
  ip: string;
  at: Date;
  method: string;
  path: string;
  status: number;
  router: string;
}

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** Uma linha do access.log do Traefik (formato comum: IP - - [data] "GET /x HTTP/1.1" 200 123 "-" "-" 4 "router@docker" "url" 3ms). */
export function parseAccessLine(line: string): AccessEvent | null {
  const m = /^(\S+) \S+ \S+ \[(\d+)\/(\w+)\/(\d+):(\d+):(\d+):(\d+) ([+-]\d{4})\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "[^"]*" "[^"]*" \d+ "([^"]*)"/.exec(line);
  if (!m || !isIPv4(m[1])) return null;
  const [, ip, d, mon, y, hh, mm, ss, tz, method, path, status, router] = m;
  const sign = tz[0] === '-' ? -1 : 1;
  const offsetMin = sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5)));
  const at = new Date(Date.UTC(Number(y), MONTHS[mon] ?? 0, Number(d), Number(hh), Number(mm), Number(ss)) - offsetMin * 60_000);
  return { ip, at, method, path: path.split('?')[0], status: Number(status), router: router.replace(/@.*$/, '') };
}

/** Conexões TCP estabelecidas agora (fora o Traefik: SSH, bancos, e-mail...). `ss` sem filtro de porta. */
export const CONNECTIONS_COMMAND = "ss -H -tn state established 2>/dev/null | awk '{print $3, $4}'";

const SERVICE_PORTS: Record<number, string> = {
  22: 'SSH',
  21: 'FTP',
  25: 'E-mail (SMTP)',
  465: 'E-mail (SMTP)',
  587: 'E-mail (SMTP)',
  143: 'E-mail (IMAP)',
  993: 'E-mail (IMAP)',
  53: 'DNS',
  80: 'Web',
  443: 'Web',
  3306: 'MySQL',
  5432: 'PostgreSQL',
  6379: 'Redis',
  27017: 'MongoDB',
  51820: 'WireGuard',
};

export const serviceLabel = (port: number) => SERVICE_PORTS[port] ?? `porta ${port}`;

export interface Connection {
  ip: string;
  port: number;
}

/** Só conexões vindas de IP público (docker, loopback e rede local ficam de fora). */
export function parseConnections(out: string): Connection[] {
  const res: Connection[] = [];
  for (const line of out.split('\n')) {
    const [local, peer] = line.trim().split(/\s+/);
    if (!local || !peer) continue;
    const port = Number(local.slice(local.lastIndexOf(':') + 1));
    const ip = peer.replace(/^\[(?:::ffff:)?/, '').replace(/\]?:\d+$/, '').replace(/^::ffff:/, '');
    if (!isIPv4(ip) || isPrivate(ip) || !Number.isFinite(port)) continue;
    res.push({ ip, port });
  }
  return res;
}

/** Nome legível de uma rota do Traefik: rotas dos domínios cadastrados se chamam `velix-<id sem traços>`;
 * o painel e o "catch-all" (acesso por IP ou nome que não existe) têm nomes fixos. */
export function routerLabel(router: string, hostById: Map<string, string>): string {
  if (router === 'velix-unregistered') return 'Domínio não cadastrado (acesso por IP)';
  if (['velix', 'velix-panel', 'velix-http'].includes(router)) return 'Painel do Velix';
  const m = /^velix-([0-9a-f]{32})$/.exec(router);
  if (m) return hostById.get(m[1]) ?? 'Domínio removido';
  return router.replace(/-router$/, '');
}

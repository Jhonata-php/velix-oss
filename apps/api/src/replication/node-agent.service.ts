import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Server } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SshService, SshConnectOptions } from '../ssh/ssh.service';
import { buildConnectOptions } from '../ssh/connect-options.util';
import { shellSingleQuote } from '../database/mysql.util';
import { READ_HOST_KEYS_COMMAND, parseHostKeys, pinHostKeysCommand } from './peer-host-key.util';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { LicenseSettingsService } from '../license/license-settings.service';
import { PushService } from '../push/push.service';
import { appDir } from '../applications/applications.util';
import { decryptCredential } from '../ssh/crypto.util';
import { ReplicationService } from './replication.service';
import { PanelStandbyService } from './panel-standby.service';
import { NODE_AGENT_PATH, NODE_CONF, NODE_DIR, NODE_KEY, NODE_RPC_PATH, NODE_UNIT, REPL_MOUNT } from './repl-paths';
import { adoptPanelCommand, adoptRestartCommand, renderPanelRoute } from './panel-standby.util';
import { KNOWN_HOSTS_PATH, pagesUpCommand, renderKnownHosts, systemPagesFiles } from '../traefik/traefik.util';
import { parseTimelineLines } from './cluster-timeline.util';
import { hostManifest } from '../catalog/host-manifests';
import {
  nodeRpcAuthorizedKeysLine,
  renderAppDns,
  renderHostAppFile,
  renderAppManifest,
  renderNodeAgent,
  renderNodeConf,
  renderNodeRpc,
  renderNodeUnits,
  renderChannels,
} from './node-agent.template';

const SLUG_RE = /^[A-Za-z0-9_-]+$/;

export interface NodeAgentState {
  serverId: string;
  installed: boolean;
  /** up | down | ssh-down | isolated | unknown — como ESTE nó vê o outro. */
  peerState: string;
  peerDownSince: string | null;
  taken: string[];
  lastLog: string[];
  reachable: boolean;
}

/**
 * Lado do painel do vigia do cluster (ver node-agent.template.ts):
 *  - instala e mantém o vigia nos dois nós de cada par (chaves, scripts,
 *    configuração, o que cada um assumiria e as rotas/DNS de cada projeto);
 *  - registra no banco o que um vigia assumiu sozinho (o painel pode ter
 *    estado fora do ar junto com o nó que caiu);
 *  - "cerca" o nó que volta: para lá os projetos que o outro assumiu.
 */
@Injectable()
export class NodeAgentService {
  private readonly logger = new Logger(NodeAgentService.name);
  private syncing = false;
  private reconciling = false;
  /** Por nó: hash que a última sincronização calculou e o erro dela — o
   * checklist "Pronto para failover?" compara com o `.sync-hash` do nó. */
  readonly expectedHash = new Map<string, string>();
  readonly syncErrors = new Map<string, string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ssh: SshService,
    private readonly replication: ReplicationService,
    @Optional() private readonly cloudflare?: CloudflareService,
    @Optional() private readonly license?: LicenseSettingsService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly panelStandby?: PanelStandbyService,
  ) {
    // Mudança de projeto de servidor / preparo novo → manifestos dos vigias
    // em dia na hora (sem esperar o cron).
    this.replication.onClusterChange = () => {
      void this.syncAll().catch(() => undefined);
    };
  }

  /** Pares de nós ligados por replicação (em qualquer sentido). */
  async pairs(): Promise<[Server, Server][]> {
    const mirrors = await this.prisma.serverMirror.findMany({ include: { sourceServer: true, targetServer: true } });
    const seen = new Set<string>();
    const out: [Server, Server][] = [];
    for (const m of mirrors) {
      const key = [m.sourceServerId, m.targetServerId].sort().join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([m.sourceServer, m.targetServer]);
    }
    return out;
  }

  @Cron('*/5 * * * *')
  async syncAll(): Promise<{ synced: string[]; errors: string[] }> {
    if (this.syncing) return { synced: [], errors: [] };
    this.syncing = true;
    const synced: string[] = [];
    const errors: string[] = [];
    try {
      const settings = await this.prisma.clusterSettings.upsert({ where: { id: 'default' }, create: { id: 'default' }, update: {} });
      const shared = await this.sharedSecrets();
      for (const [a, b] of await this.pairs()) {
        for (const [node, peer] of [
          [a, b],
          [b, a],
        ] as const) {
          try {
            await this.syncNode(node, peer, settings, shared);
            synced.push(node.name);
            this.syncErrors.delete(node.id);
          } catch (e) {
            const msg = `${node.name}: ${e instanceof Error ? e.message : String(e)}`;
            errors.push(msg);
            this.syncErrors.set(node.id, e instanceof Error ? e.message : String(e));
            this.logger.warn(`vigia do cluster — ${msg}`);
          }
        }
      }
    } finally {
      this.syncing = false;
    }
    return { synced, errors };
  }

  private async sharedSecrets() {
    const cfToken = this.cloudflare && (await this.cloudflare.hasAccount()) ? await this.cloudflare.getTokenForDnsChallenge().catch(() => '') : '';
    const creds = await this.license?.resolve().catch(() => null);
    const muted = (await this.prisma.user.findMany({ where: { notificationMuted: { has: 'server' } }, select: { id: true } })).map((u) => u.id);
    const tokens = (
      await this.prisma.deviceToken.findMany({ where: muted.length ? { userId: { notIn: muted } } : {}, select: { fcmToken: true } })
    )
      .map((d) => d.fcmToken)
      .filter((t) => /^[A-Za-z0-9:_-]+$/.test(t));
    // Canais da equipe (Telegram/Discord/webhook): ficam fora dos servidores,
    // então o aviso de queda chega mesmo com o Velix Cloud no nó que caiu.
    const channels: { type: string; url: string; chatId: string }[] = [];
    for (const c of await this.prisma.alertChannel.findMany({ where: { enabled: true } })) {
      try {
        const cfg = JSON.parse(decryptCredential(c.configEnc)) as Record<string, string>;
        if (c.type === 'telegram' && cfg.botToken && cfg.chatId) channels.push({ type: 'telegram', url: cfg.botToken, chatId: cfg.chatId });
        else if ((c.type === 'discord' || c.type === 'webhook') && cfg.url) channels.push({ type: c.type, url: cfg.url, chatId: '' });
      } catch {
        // canal com configuração ilegível: fica de fora
      }
    }
    return {
      cfToken,
      pushUrl: creds?.adminUrl && creds.licenseKey ? `${creds.adminUrl}/api/v1/push/send` : '',
      pushKey: creds?.licenseKey ?? '',
      tokens,
      channels,
      cf: cfToken ? new CloudflareLookup(this.cloudflare!) : null,
    };
  }

  private async syncNode(
    node: Server,
    peer: Server,
    settings: { failoverMode: string; failoverAfterSec: number; switchDns: boolean },
    shared: { cfToken: string; pushUrl: string; pushKey: string; tokens: string[]; channels: { type: string; url: string; chatId: string }[]; cf: CloudflareLookup | null },
  ) {
    const opts = this.opts(node);
    const peerOpts = this.opts(peer);

    // Projetos do OUTRO nó com cópia preparada AQUI — o que este assumiria.
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: peer.id } });
    const apps =
      mirror?.targetServerId === node.id
        ? await this.prisma.application.findMany({
            where: { serverId: peer.id, services: { some: { replicationEnabled: true } } },
            select: { id: true, slug: true, name: true, services: { where: { replicationEnabled: true }, select: { name: true } } },
          })
        : [];
    const files: { path: string; content: string; mode: string }[] = [];
    for (const app of apps) {
      if (!SLUG_RE.test(app.slug)) continue;
      files.push({
        path: `${NODE_DIR}/apps/${app.slug}.env`,
        content: renderAppManifest({ slug: app.slug, name: app.name, owner: peer.name, services: app.services.map((s) => s.name) }),
        mode: '644',
      });
      const domains = await this.prisma.domain.findMany({
        where: { applicationId: app.id },
        select: { cloudflareZoneId: true, cloudflareRecordId: true, hostname: true, createDnsRecord: true },
      });
      const records: { zoneId: string; recordId: string; hostname: string }[] = [];
      for (const d of domains) {
        if (d.createDnsRecord && d.cloudflareZoneId && d.cloudflareRecordId) {
          records.push({ zoneId: d.cloudflareZoneId, recordId: d.cloudflareRecordId, hostname: d.hostname });
          continue;
        }
        // Domínio cujo DNS foi criado fora do Velix: se o registro A está na
        // Cloudflare e aponta pro servidor dono, o vigia troca ele também.
        // Apontando pra outro lugar, não é deste servidor — não mexe.
        const rec = await shared.cf?.findA(d.hostname).catch(() => null);
        if (rec && peer.publicIp && rec.content === peer.publicIp) records.push({ zoneId: rec.zoneId, recordId: rec.id, hostname: d.hostname });
      }
      files.push({ path: `${NODE_DIR}/apps/${app.slug}.dns`, content: renderAppDns(records), mode: '600' });
      for (const r of await this.replication.appRouteFiles([app.id], () => undefined)) {
        files.push({ path: `${NODE_DIR}/routes/${app.slug}/${r.id}.yml`, content: r.content, mode: '644' });
      }
    }
    // Apps instalados no host (UniFi OS Server): não passam pela replicação
    // btrfs — o standby fica instalado e parado. Este nó assume o do outro se
    // for o standby dele; e os dois nós sabem desligar o app na cerca.
    const hostApps = await Promise.resolve(
      this.prisma.hostInstall?.findMany({
        where: { standbyServerId: { not: null }, application: { serverId: { in: [node.id, peer.id] } } },
        select: { kind: true, standbyServerId: true, informHostname: true, informZoneId: true, informRecordId: true, application: { select: { id: true, slug: true, name: true, serverId: true } } },
      }),
    ).catch(() => []);
    const hostSlugs: string[] = [];
    for (const h of hostApps ?? []) {
      const app = h.application;
      const manifest = hostManifest(h.kind);
      if (!manifest || !SLUG_RE.test(app.slug)) continue;
      const pairOk = (app.serverId === node.id && h.standbyServerId === peer.id) || (app.serverId === peer.id && h.standbyServerId === node.id);
      if (!pairOk) continue;
      hostSlugs.push(app.slug);
      files.push({ path: `${NODE_DIR}/host/${app.slug}.env`, content: renderHostAppFile({ stop: manifest.cluster.stop, check: manifest.cluster.check }), mode: '644' });
      if (app.serverId !== peer.id) continue;
      files.push({
        path: `${NODE_DIR}/apps/${app.slug}.env`,
        content: renderAppManifest({ slug: app.slug, name: app.name, owner: peer.name, services: [], hostStart: manifest.cluster.start }),
        mode: '644',
      });
      const records: { zoneId: string; recordId: string; hostname: string }[] = [];
      const domains = await this.prisma.domain.findMany({ where: { applicationId: app.id }, select: { cloudflareZoneId: true, cloudflareRecordId: true, hostname: true, createDnsRecord: true } });
      for (const d of domains) if (d.createDnsRecord && d.cloudflareZoneId && d.cloudflareRecordId) records.push({ zoneId: d.cloudflareZoneId, recordId: d.cloudflareRecordId, hostname: d.hostname });
      // o registro de adoção (inform, sem proxy) muda junto: é por ele que os aparelhos acham a controladora
      if (h.informHostname && h.informZoneId && h.informRecordId) records.push({ zoneId: h.informZoneId, recordId: h.informRecordId, hostname: h.informHostname });
      files.push({ path: `${NODE_DIR}/apps/${app.slug}.dns`, content: renderAppDns(records), mode: '600' });
      for (const r of await this.replication.appRouteFiles([app.id], () => undefined)) {
        files.push({ path: `${NODE_DIR}/routes/${app.slug}/${r.id}.yml`, content: r.content, mode: '644' });
      }
    }
    // Painel do Velix: se o outro nó é o do painel, este sobe o painel também
    // (por último, só com a cópia pronta — ver PanelStandbyService) e troca o
    // DNS do domínio do painel. Igual a um projeto, com compose em /opt/velix.
    const panelHere = peer.isLocal && mirror?.targetServerId === node.id;
    if (panelHere) {
      files.push({
        path: `${NODE_DIR}/apps/velix-system.env`,
        content: renderAppManifest({
          slug: 'velix-system',
          name: 'Painel do Velix',
          owner: peer.name,
          services: ['postgres', 'api', 'web'],
          composeDir: '/opt/velix',
          own: 'velix-postgres',
          readyFile: '/opt/velix/.panel-ready',
          last: true,
        }),
        mode: '644',
      });
      const panelDomain = process.env.VELIX_DOMAIN?.trim();
      const rec = panelDomain ? await shared.cf?.findA(panelDomain).catch(() => null) : null;
      const records = rec && peer.publicIp && rec.content === peer.publicIp ? [{ zoneId: rec.zoneId, recordId: rec.id, hostname: panelDomain! }] : [];
      files.push({ path: `${NODE_DIR}/apps/velix-system.dns`, content: renderAppDns(records), mode: '600' });
      // Rota do painel como arquivo (o vigia copia na queda): Traefik antigo do
      // nó não lê label com Docker 29, arquivo funciona em qualquer versão.
      if (panelDomain) {
        files.push({ path: `${NODE_DIR}/routes/velix-system/velix-panel.yml`, content: renderPanelRoute(panelDomain), mode: '644' });
      }
    }
    // Páginas "Recuperando os serviços" nos dois nós (velix-pages): no meio de
    // uma troca é o que aparece no lugar do Bad Gateway/404 cru do Traefik. A
    // lista (só hashes) é o que faz o catch-all reconhecer um domínio do
    // cluster que ainda não tem rota aqui.
    const clusterHosts = await this.prisma.domain.findMany({
      where: { application: { serverId: { in: [node.id, peer.id] } } },
      select: { hostname: true },
    });
    const panelHost = process.env.VELIX_DOMAIN?.trim();
    files.push(...systemPagesFiles(), {
      path: KNOWN_HOSTS_PATH,
      content: renderKnownHosts([...clusterHosts.map((d) => d.hostname), ...(panelHost ? [panelHost] : [])]),
      mode: '644',
    });
    const units = renderNodeUnits();
    const conf = renderNodeConf({
      nodeName: node.name,
      nodeIp: node.publicIp ?? '',
      peerName: peer.name,
      peerHost: peer.publicIp || peer.privateIp || peer.hostname || '',
      peerIp: peer.publicIp ?? '',
      peerPort: peer.sshPort ?? 22,
      peerUser: peer.sshUser,
      mode: settings.failoverMode === 'auto' ? 'auto' : 'confirm',
      afterSec: settings.failoverAfterSec,
      switchDns: settings.switchDns,
      cfToken: shared.cfToken,
      pushUrl: shared.pushUrl,
      pushKey: shared.pushKey,
    });
    const base = [
      { path: NODE_AGENT_PATH, content: renderNodeAgent(), mode: '755' },
      { path: NODE_CONF, content: conf, mode: '600' },
      { path: `${NODE_DIR}/push-tokens`, content: shared.tokens.join('\n') + '\n', mode: '600' },
      { path: `${NODE_DIR}/channels`, content: renderChannels(shared.channels), mode: '600' },
      { path: `/etc/systemd/system/${NODE_UNIT}.service`, content: units.service, mode: '644' },
      { path: `/etc/systemd/system/${NODE_UNIT}.timer`, content: units.timer, mode: '644' },
      { path: `/etc/systemd/system/${NODE_UNIT}-shutdown.service`, content: units.shutdown, mode: '644' },
      { path: `/etc/systemd/system/${NODE_UNIT}-boot.service`, content: units.boot, mode: '644' },
    ];
    const all = [...base, ...files];
    // host key do par entra no hash: par reinstalado no mesmo IP refaz o sync e troca a chave guardada
    const peerProbe = await this.ssh.runCommand(peerOpts, `test -x ${NODE_RPC_PATH} && echo yes || echo no; ${READ_HOST_KEYS_COMMAND}`, 15_000).catch(() => null);
    const peerHasRpc = peerProbe?.stdout.split('\n')[0].trim() === 'yes';
    const peerKeys = parseHostKeys(peerProbe?.stdout ?? '');
    const peerHost = peer.publicIp || peer.privateIp || peer.hostname || '';
    const hash = createHash('sha256')
      .update(all.map((f) => `${f.path}\0${f.mode}\0${f.content}`).join('\0'))
      .update(peer.id)
      .update(peerKeys.join('\n'))
      .digest('hex');
    this.expectedHash.set(node.id, hash);

    const cur = await this.ssh.runCommand(opts, `sudo cat ${NODE_DIR}/.sync-hash 2>/dev/null || true`, 15_000);
    if (cur.ok && cur.stdout.trim() === hash && peerHasRpc) return;

    const pin = pinHostKeysCommand(peerHost, peer.sshPort ?? 22, peerKeys);
    if (pin) await this.run(opts, pin, `guardar a host key de ${peer.name}`);

    // chave própria do vigia + comando restrito no outro nó
    const key = await this.run(
      opts,
      `sudo mkdir -p ${NODE_DIR}/.ssh ${NODE_DIR}/apps ${NODE_DIR}/host ${NODE_DIR}/routes ${NODE_DIR}/taken ${NODE_DIR}/outbox /etc/velix && sudo chmod 700 ${NODE_DIR}/.ssh && ` +
        `(sudo test -f ${NODE_KEY} || sudo ssh-keygen -q -t ed25519 -N '' -C velix-node -f ${NODE_KEY}) && sudo cat ${NODE_KEY}.pub`,
      'preparar chave do vigia',
    );
    const pub = key.stdout.trim().split('\n').pop() ?? '';
    if (!pub.startsWith('ssh-ed25519 ')) throw new Error('chave do vigia inválida');
    await this.writeFile(peerOpts, NODE_RPC_PATH, renderNodeRpc(), '755');
    const line = nodeRpcAuthorizedKeysLine(pub);
    await this.run(
      peerOpts,
      [
        'mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys',
        `grep -vF ${shellSingleQuote(pub)} ~/.ssh/authorized_keys > ~/.ssh/authorized_keys.velix-tmp; [ $? -le 1 ] || { rm -f ~/.ssh/authorized_keys.velix-tmp; exit 1; }`,
        'mv ~/.ssh/authorized_keys.velix-tmp ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
        `echo ${shellSingleQuote(line)} >> ~/.ssh/authorized_keys`,
      ].join('\n'),
      `autorizar o vigia de ${node.name} em ${peer.name}`,
    );

    for (const f of all) await this.writeFile(opts, f.path, f.content, f.mode);
    // manifestos/rotas de projetos que não são mais do outro nó saem
    // o painel rodando NESTE nó (queda) também guarda o manifesto: a devolução usa o .dns dele
    const keep = new Set([...apps.map((a) => a.slug), ...hostSlugs.filter((x) => hostApps.some((h) => h.application.slug === x && h.application.serverId === peer.id)), ...(panelHere || node.isLocal ? ['velix-system'] : [])]);
    const list = await this.ssh.runCommand(opts, `sudo ls -1 ${NODE_DIR}/apps 2>/dev/null || true`, 15_000);
    const stale = Array.from(new Set(list.stdout.split('\n').map((l) => l.trim().replace(/\.(env|dns)$/, ''))))
      .filter((s) => s && SLUG_RE.test(s) && !keep.has(s));
    if (stale.length) {
      await this.ssh.runCommand(opts, stale.map((s) => `sudo rm -rf ${NODE_DIR}/apps/${s}.env ${NODE_DIR}/apps/${s}.dns ${NODE_DIR}/routes/${s}`).join('; '), 15_000);
    }
    // host/<projeto>.env de app do host que saiu do par (desinstalado, sem standby)
    const hostList = await this.ssh.runCommand(opts, `sudo ls -1 ${NODE_DIR}/host 2>/dev/null || true`, 15_000);
    const staleHost = hostList.stdout.split('\n').map((l) => l.trim().replace(/\.env$/, '')).filter((x) => x && SLUG_RE.test(x) && !hostSlugs.includes(x));
    if (staleHost.length) await this.ssh.runCommand(opts, staleHost.map((x) => `sudo rm -f ${NODE_DIR}/host/${x}.env`).join('; '), 15_000);
    const pages = await this.ssh.runCommand(opts, pagesUpCommand(), 180_000).catch(() => null);
    if (!pages?.ok) this.logger.warn(`${node.name}: páginas de sistema (velix-pages) não subiram — ${(pages?.stderr || pages?.message || '').trim().slice(0, 200)}`);
    await this.run(opts, `sudo systemctl daemon-reload && sudo systemctl enable --now ${NODE_UNIT}.timer ${NODE_UNIT}-shutdown.service >/dev/null 2>&1 && sudo systemctl enable ${NODE_UNIT}-boot.service >/dev/null 2>&1 && echo ${hash} | sudo tee ${NODE_DIR}/.sync-hash >/dev/null`, 'ligar o vigia');
  }

  /** Como cada vigia vê o outro agora (tela do cluster). */
  async states(): Promise<NodeAgentState[]> {
    const nodes = new Map<string, Server>();
    for (const [a, b] of await this.pairs()) {
      nodes.set(a.id, a);
      nodes.set(b.id, b);
    }
    return Promise.all(
      Array.from(nodes.values()).map(async (n): Promise<NodeAgentState> => {
        const r = await this.ssh
          .runCommand(
            this.opts(n),
            `test -x ${NODE_AGENT_PATH} && echo installed; sudo cat ${NODE_DIR}/peer-state 2>/dev/null; echo; echo ---; sudo ls -1 ${NODE_DIR}/taken 2>/dev/null; echo ---; sudo tail -n 8 ${NODE_DIR}/agent.log 2>/dev/null; true`,
            10_000,
          )
          .catch(() => null);
        if (!r?.ok) return { serverId: n.id, installed: false, peerState: 'unknown', peerDownSince: null, taken: [], lastLog: [], reachable: false };
        const [head, taken, log] = r.stdout.split('---\n');
        const lines = head.split('\n').map((l) => l.trim()).filter(Boolean);
        const installed = lines[0] === 'installed';
        const [state, since] = (lines[installed ? 1 : 0] ?? 'unknown').split(' ');
        return {
          serverId: n.id,
          installed,
          peerState: state || 'unknown',
          peerDownSince: state === 'down' && since ? new Date(Number(since) * 1000).toISOString() : null,
          taken: (taken ?? '').split('\n').map((l) => l.trim()).filter((s) => SLUG_RE.test(s)),
          lastLog: (log ?? '').split('\n').filter(Boolean).slice(-8),
          reachable: true,
        };
      }),
    );
  }

  /**
   * A cada minuto: o que os vigias assumiram sozinhos entra no banco (o
   * projeto passa a ser do nó que assumiu, a cópia vira de sentido) e o nó
   * antigo é cercado assim que responder.
   */
  @Cron('* * * * *')
  async reconcile(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      await this.collectTimelines().catch((e) => this.logger.warn(`linha do tempo do cluster: ${e instanceof Error ? e.message : e}`));
      await this.recordAgentTakeovers();
      await this.fenceReturnedNodes();
      await this.failBack();
      await this.panelHome();
    } catch (e) {
      this.logger.warn(`cluster: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.reconciling = false;
    }
  }

  /** Última linha já guardada de cada nó — só o que veio depois vai pro banco. */
  private readonly timelineSeen = new Map<string, number>();

  /**
   * Linha do tempo dos vigias (timeline.jsonl dos dois nós) pro banco. Lê o
   * fim do arquivo a cada minuto; linha repetida não duplica (chave = hash).
   * Nó fora do ar: fica pra quando ele voltar (o arquivo guarda ~2000 linhas).
   */
  async collectTimelines() {
    const nodes = new Map<string, Server>();
    for (const [a, b] of await this.pairs()) for (const n of [a, b]) nodes.set(n.id, n);
    for (const node of nodes.values()) {
      const r = await this.ssh.runCommand(this.opts(node), `sudo tail -n 500 ${NODE_DIR}/timeline.jsonl 2>/dev/null; true`, 10_000).catch(() => null);
      if (!r?.ok || !r.stdout.trim()) continue;
      const seen = this.timelineSeen.get(node.id) ?? 0;
      const rows = parseTimelineLines(r.stdout)
        .map((l) => ({
          key: createHash('sha256').update(`${node.id}\0${JSON.stringify(l)}`).digest('hex'),
          serverId: node.id,
          ts: new Date(l.ts),
          type: l.type,
          app: l.app,
          detail: l.detail,
        }))
        // margem de 2 min: linhas do mesmo segundo/escritas fora de ordem entram
        .filter((x) => x.ts.getTime() >= seen - 120_000);
      if (!rows.length) continue;
      await this.prisma.clusterTimelineEntry.createMany({ data: rows, skipDuplicates: true });
      this.timelineSeen.set(node.id, Math.max(seen, ...rows.map((x) => x.ts.getTime())));
    }
  }

  private async recordAgentTakeovers() {
    // Agendador reinstalado UMA vez no fim, com todos os projetos já no dono
    // novo — por projeto, ele recriava a marca de dono dos que ainda não
    // tinham sido atualizados e a cerca do nó antigo rodava (e avisava) de novo.
    const daemons = new Set<string>();
    for (const [a, b] of await this.pairs()) {
      for (const node of [a, b]) {
        const r = await this.ssh
          .runCommand(this.opts(node), `for f in ${NODE_DIR}/taken/*; do [ -f "$f" ] && echo "== $(basename $f)" && cat "$f"; done 2>/dev/null; true`, 10_000)
          .catch(() => null);
        if (!r?.ok || !r.stdout.trim()) continue;
        for (const block of r.stdout.split('== ').slice(1)) {
          const [slug, ...rest] = block.split('\n');
          if (!SLUG_RE.test(slug.trim())) continue;
          if (slug.trim() === 'velix-system') {
            // painel do Velix assumido: registra uma vez (vale pra faixa no topo e pra volta)
            const other = node.id === a.id ? b : a;
            const open = await this.prisma.clusterEvent.findFirst({ where: { kind: 'panel-failover', toServerId: node.id, failedBackAt: null } });
            if (!open) {
              await this.prisma.clusterEvent.create({ data: { kind: 'panel-failover', appName: 'Painel do Velix', fromServerId: other.id, toServerId: node.id } });
              this.logger.log(`${node.name} assumiu o painel do Velix.`);
            }
            continue;
          }
          const info = Object.fromEntries(rest.map((l) => l.split('=')).filter((p) => p.length >= 2).map(([k, ...v]) => [k, v.join('=')]));
          const app = await this.prisma.application.findUnique({ where: { slug: slug.trim() }, select: { id: true, name: true, serverId: true } });
          if (!app || app.serverId === node.id) continue;
          const from = app.serverId;
          await this.prisma.application.update({ where: { id: app.id }, data: { serverId: node.id } });
          await this.prisma.domain.updateMany({ where: { applicationId: app.id }, data: { serverId: node.id, status: 'PENDING' } });
          await this.prisma.clusterEvent.create({
            data: {
              kind: 'agent-failover',
              applicationId: app.id,
              appName: app.name,
              fromServerId: from,
              toServerId: node.id,
              detail: [info.reason, info.dns_fail && info.dns_fail !== '0' ? `${info.dns_fail} domínio(s) sem troca de DNS` : null].filter(Boolean).join(' · ') || null,
              createdAt: info.at && !Number.isNaN(Date.parse(info.at)) ? new Date(info.at) : undefined,
            },
          });
          this.logger.log(`${node.name} assumiu "${app.name}" sozinho — banco atualizado.`);
          daemons.add(from);
          if (await this.prisma.serverMirror.findUnique({ where: { sourceServerId: node.id } })) daemons.add(node.id);
        }
      }
    }
    for (const id of daemons) await this.replication.installDaemon(id).catch(() => undefined);
  }

  /** Para no nó antigo o que o outro assumiu, assim que ele responder. */
  async fenceReturnedNodes() {
    const pending = await this.prisma.clusterEvent.findMany({ where: { fencedAt: null, kind: { in: ['failover', 'agent-failover'] } } });
    const fencedNow = new Map<string, string[]>();
    for (const ev of pending) {
      const app = ev.applicationId
        ? await this.prisma.application.findUnique({ where: { id: ev.applicationId }, select: { slug: true, serverId: true, name: true } })
        : null;
      const [from, to] = await Promise.all([
        this.prisma.server.findUnique({ where: { id: ev.fromServerId } }),
        this.prisma.server.findUnique({ where: { id: ev.toServerId } }),
      ]);
      if (!app || !from || !to || app.serverId === from.id) {
        // projeto apagado ou que já voltou de propósito: nada a cercar
        await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { fencedAt: new Date() } });
        continue;
      }
      const fromOpts = this.opts(from);
      const alive = await this.ssh.runCommand(fromOpts, 'echo ok', 10_000).then((r) => r.ok).catch(() => false);
      if (!alive) continue;
      const slug = app.slug;
      const r = await this.ssh.runCommand(
        fromOpts,
        [
          `RUN=$(sudo docker ps -q --filter label=com.docker.compose.project=${slug})`,
          `if sudo test -e ${REPL_MOUNT}/.own-${slug} || [ -n "$RUN" ]; then`,
          `  (cd ${appDir(slug)} 2>/dev/null && sudo docker compose -p ${slug} stop) || sudo docker stop $RUN || true`,
          `  sudo touch ${REPL_MOUNT}/.fenced-${slug}; sudo rm -f ${REPL_MOUNT}/.own-${slug}; echo fenced`,
          'fi',
        ].join('\n'),
        300_000,
      );
      if (!r.ok) continue;
      // rotas antigas saem do Traefik do nó antigo
      const routes = await this.replication.appRouteFiles([ev.applicationId!], () => undefined);
      if (routes.length) await this.ssh.runCommand(fromOpts, `sudo rm -f ${routes.map((x) => x.path).join(' ')}`, 15_000).catch(() => undefined);
      await this.ssh.runCommand(this.opts(to), `sudo rm -f ${NODE_DIR}/taken/${slug}`, 15_000).catch(() => undefined);
      await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { fencedAt: new Date() } });
      if (r.stdout.includes('fenced')) {
        this.logger.log(`${from.name} voltou: "${app.name}" parado lá (continua em ${to.name}).`);
        const k = `${from.name}→${to.name}`;
        fencedNow.set(k, [...(fencedNow.get(k) ?? []), app.name]);
      }
    }
    // um aviso por servidor que voltou, não um por projeto
    for (const [k, names] of fencedNow) {
      const [fromName, toName] = k.split('→');
      await this.push
        ?.sendToAll({ title: `${fromName} voltou`, body: `Continuam em ${toName}: ${names.join(', ')}. Em ${fromName} ficaram parados e viraram a cópia.` }, 'server')
        .catch(() => undefined);
    }
  }

  /** Evento aberto do painel fora da origem (este painel roda no nó reserva). */
  private openPanelEvent() {
    return this.prisma.clusterEvent.findFirst({ where: { kind: 'panel-failover', failedBackAt: null }, orderBy: { createdAt: 'desc' } });
  }

  /**
   * Painel e a volta dele:
   * - rodando na origem (não é o reserva) há mais de 5 min: a queda acabou —
   *   fecha o evento (5 min: se o outro nó ainda tivesse o painel, a cerca já
   *   teria parado este);
   * - rodando no reserva: marca quando a origem voltou e, passado o tempo da
   *   volta automática, com os projetos já de volta e a cópia em dia, devolve.
   */
  async panelHome() {
    const ev = await this.openPanelEvent();
    if (!ev) return;
    if (process.env.VELIX_PANEL_STANDBY !== 'true') {
      const local = await this.prisma.server.findFirst({ where: { isLocal: true }, select: { id: true, publicIp: true } });
      if (local?.id === ev.fromServerId && process.uptime() > 300) {
        // o vigia do outro nó já devia ter trocado o DNS; se não trocou (sem
        // arquivo de DNS, Cloudflare fora), o painel daqui corrige antes de fechar
        if (!(await this.panelDnsHere(local.publicIp))) return;
        await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { failedBackAt: new Date() } });
      }
      return;
    }
    const from = await this.prisma.server.findUnique({ where: { id: ev.fromServerId } });
    if (!from) return;
    const alive = await this.ssh.runCommand(this.opts(from), 'echo ok', 10_000).then((r) => r.ok).catch(() => false);
    if (!alive) {
      if (ev.fencedAt) await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { fencedAt: null } });
      return;
    }
    if (!ev.fencedAt) {
      await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { fencedAt: new Date() } });
      return;
    }
    const settings = await this.prisma.clusterSettings.findUnique({ where: { id: 'default' } });
    const minutes = settings?.failbackAfterMin ?? 0;
    if (!minutes || ev.detail === 'manter' || Date.now() - ev.fencedAt.getTime() < minutes * 60_000) return;
    // os projetos voltam antes; o painel por último
    const appsAway = await this.prisma.clusterEvent.count({ where: { kind: { in: ['failover', 'agent-failover'] }, failedBackAt: null } });
    if (appsAway) return;
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: ev.toServerId } });
    const fresh = mirror && !mirror.lastSyncError && mirror.lastSyncAt && Date.now() - mirror.lastSyncAt.getTime() < Math.max(mirror.snapshotIntervalSec * 3, 300) * 1000;
    if (!fresh) return;
    if (Date.now() - (this.failbackTriedAt.get('painel') ?? 0) < 30 * 60_000) return;
    this.failbackTriedAt.set('painel', Date.now());
    const r = await this.returnPanel();
    if (!r.ok) this.logger.warn(`Volta automática do painel adiada: ${r.error}`);
  }

  /** Registro A do domínio do painel apontando pra este nó (corrige se precisar). false = ainda não. */
  private async panelDnsHere(ip: string | null): Promise<boolean> {
    const domain = process.env.VELIX_DOMAIN?.trim();
    if (!domain || !ip || !this.cloudflare || !(await this.cloudflare.hasAccount().catch(() => false))) return true;
    try {
      const rec = await new CloudflareLookup(this.cloudflare).findA(domain);
      if (!rec || rec.content === ip) return true;
      await this.cloudflare.updateRecord(rec.zoneId, rec.id, { content: ip });
      this.logger.warn(`DNS do painel (${domain}) ainda em ${rec.content} — trocado pra ${ip}.`);
      return true;
    } catch (e) {
      this.logger.warn(`DNS do painel: não deu pra conferir (${(e as Error).message}).`);
      return false;
    }
  }

  /** Devolve o painel pra origem agora — quem executa é o vigia deste nó (o painel para no meio). */
  async returnPanel(): Promise<{ ok: boolean; error?: string }> {
    const ev = process.env.VELIX_PANEL_STANDBY === 'true' ? await this.openPanelEvent() : null;
    if (!ev) {
      return { ok: false, error: 'O painel já está no servidor de origem.' };
    }
    const local = await this.prisma.server.findFirst({ where: { isLocal: true } });
    if (!local) return { ok: false, error: 'Servidor local não encontrado.' };
    // Painel atualizado aqui no reserva: a origem recebe esta versão antes
    // (código + imagens, minutos) — segue em segundo plano e só devolve depois.
    const origin = await this.prisma.server.findUnique({ where: { id: ev.fromServerId } });
    if (!origin) return { ok: false, error: 'O servidor de origem do painel não está mais cadastrado — torne este o servidor do painel.' };
    if (this.panelSyncing) return { ok: true };
    const installed = await this.hasPanelInstall(origin);
    if (installed === null) return { ok: false, error: `Sem acesso a ${origin.name} agora — tente de novo em instantes.` };
    if (!installed) {
      return { ok: false, error: `${origin.name} não tem o painel instalado (servidor novo no lugar da origem) — devolver derrubaria o painel. Torne este o servidor do painel.` };
    }
    if (this.panelStandby && (await this.panelStandby.originBehind(origin).catch(() => false))) {
      this.logger.log(`Levando a versão atual do painel para ${origin.name} antes de devolver.`);
      this.panelSyncing = true;
      void this.panelStandby
        .syncToOrigin(origin, () => undefined)
        .then(() => this.requestPanelReturn(local))
        .catch((e) => this.logger.warn(`Devolução do painel adiada — ${origin.name} não recebeu a versão nova: ${e instanceof Error ? e.message : e}`))
        .finally(() => (this.panelSyncing = false));
      return { ok: true };
    }
    return this.requestPanelReturn(local);
  }

  /** Origem recebendo a versão do painel (segundo plano) — não começa outra junto. */
  private panelSyncing = false;

  private async requestPanelReturn(local: Server): Promise<{ ok: boolean; error?: string }> {
    this.logger.log('Devolvendo o painel para o servidor de origem.');
    const r = await this.ssh.runCommand(this.opts(local), `sudo setsid nohup ${NODE_AGENT_PATH} devolver-painel >/dev/null 2>&1 < /dev/null &`, 15_000);
    return r.ok ? { ok: true } : { ok: false, error: r.stderr || r.message || 'falha ao pedir a devolução' };
  }

  /** Mantém o painel onde está: cancela a volta automática desta queda. */
  async keepPanelHere(): Promise<{ ok: boolean }> {
    const ev = await this.openPanelEvent();
    if (ev) await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { detail: 'manter' } });
    return { ok: true };
  }

  /**
   * O servidor tem a instalação do painel (.env e compose em /opt/velix)?
   * Servidor recadastrado no lugar da origem (máquina nova, mesmo IP) não tem —
   * devolver pra ele parou o painel aqui e nada subiu lá (WC-01, 24/10).
   * null = sem acesso agora.
   */
  private async hasPanelInstall(server: Server): Promise<boolean | null> {
    const r = await this.ssh
      .runCommand(this.opts(server), 'sudo test -f /opt/velix/.env && sudo test -f /opt/velix/docker-compose.yml && echo sim || echo nao', 15_000)
      .catch(() => null);
    if (!r?.ok) return null;
    return r.stdout.trim().split('\n').pop() === 'sim';
  }

  /**
   * Não há pra onde devolver o painel: a origem da queda saiu do cadastro
   * (aposentada) ou o servidor que está lá agora nunca teve o painel.
   */
  async panelHomeGone(): Promise<boolean> {
    if (process.env.VELIX_PANEL_STANDBY !== 'true') return false;
    const ev = await this.openPanelEvent();
    if (!ev) return true;
    const from = await this.prisma.server.findUnique({ where: { id: ev.fromServerId } });
    if (!from) return true;
    return (await this.hasPanelInstall(from)) === false;
  }

  /**
   * Este nó vira a casa do painel: só com o painel no reserva e a origem
   * excluída (ver adoptPanelCommand). A queda fecha e o painel reinicia fora
   * do modo reserva — aí o preparo normal deixa a cópia dele no outro nó.
   */
  async adoptPanelHome(): Promise<{ ok: boolean; error?: string }> {
    if (process.env.VELIX_PANEL_STANDBY !== 'true') return { ok: false, error: 'O painel já está no servidor de origem.' };
    if (!(await this.panelHomeGone())) {
      return { ok: false, error: 'O servidor de origem ainda tem o painel instalado — devolva o painel ou mantenha ele aqui.' };
    }
    const local = await this.prisma.server.findFirst({ where: { isLocal: true } });
    if (!local) return { ok: false, error: 'Servidor local não encontrado.' };
    const opts = this.opts(local);
    const r = await this.ssh.runCommand(opts, adoptPanelCommand({ panelRoot: '/opt/velix', nodeDir: NODE_DIR, mount: REPL_MOUNT }), 30_000);
    if (!r.ok) return { ok: false, error: `Não deu pra tirar o painel do modo reserva: ${(r.stderr || r.stdout || r.message || '').trim().slice(-300)}` };
    const ev = await this.openPanelEvent();
    if (ev) await this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { failedBackAt: new Date(), detail: 'adotado' } });
    // uma devolução que não subiu deixava o outro nó marcado como dono do banco
    // do painel — a cópia dele seria recusada aqui a cada ciclo
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: local.id } });
    const peer = mirror ? await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } }) : null;
    if (peer) await this.ssh.runCommand(this.opts(peer), `sudo rm -f ${REPL_MOUNT}/.own-velix-postgres`, 15_000).catch(() => undefined);
    this.logger.log(`${local.name} agora é o servidor do painel — reiniciando fora do modo reserva.`);
    const restart = await this.ssh.runCommand(opts, adoptRestartCommand('/opt/velix'), 15_000);
    return restart.ok ? { ok: true } : { ok: false, error: restart.stderr || restart.message || 'falha ao reiniciar o painel' };
  }

  /**
   * Mudança PLANEJADA do painel pro outro nó do cluster, que vira a casa dele
   * (o daqui vira o reserva). Só com o reserva pronto lá na versão daqui e a
   * cópia em dia; quem executa é o vigia daqui (`mover-painel`), que religa o
   * painel aqui se o outro não subir. Instalação completa (install.sh) não
   * sai do lugar: o Traefik dela é do projeto do painel e o preparo do
   * reserva reescreveria a configuração dela.
   */
  async movePanel(): Promise<{ ok: boolean; error?: string; to?: string }> {
    if (process.env.VELIX_PANEL_STANDBY === 'true') return { ok: false, error: 'O painel está no reserva por causa de uma queda — devolva ou torne este o servidor do painel.' };
    if (await this.openPanelEvent()) return { ok: false, error: 'Há uma queda do painel em aberto — resolva ela antes de mover.' };
    if (!this.panelStandby) return { ok: false, error: 'Painel reserva indisponível.' };
    const local = await this.prisma.server.findFirst({ where: { isLocal: true } });
    if (!local) return { ok: false, error: 'Servidor local não encontrado.' };
    const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: local.id } });
    const peer = mirror && !mirror.promotedAt ? await this.prisma.server.findUnique({ where: { id: mirror.targetServerId } }) : null;
    if (!mirror || !peer) return { ok: false, error: 'Este servidor não tem cópia em outro nó do cluster.' };
    const fresh = !mirror.lastSyncError && mirror.lastSyncAt && Date.now() - mirror.lastSyncAt.getTime() < Math.max(mirror.snapshotIntervalSec * 3, 300) * 1000;
    if (!fresh) return { ok: false, error: `A cópia para ${peer.name} não está em dia — espere ela ficar em dia antes de mover.` };
    const standby = await this.panelStandby.status().catch(() => null);
    if (!standby?.ready) return { ok: false, error: `O painel reserva em ${peer.name} não está pronto nesta versão — prepare ele antes.` };
    if ((await this.hasPanelInstall(peer)) !== true) return { ok: false, error: `${peer.name} não tem o painel instalado.` };
    const opts = this.opts(local);
    const kind = await this.ssh
      .runCommand(opts, `sudo grep -q 'painel reserva do cluster' /opt/velix/docker-compose.override.yml && echo reserva || echo completa`, 15_000)
      .catch(() => null);
    if (kind?.stdout.trim() !== 'reserva') {
      return { ok: false, error: `${local.name} tem a instalação completa do Velix (com o Traefik dela) — o painel não sai dela.` };
    }
    // marca de dono do banco do painel que tenha sobrado lá recusaria a última cópia
    await this.ssh.runCommand(this.opts(peer), `sudo rm -f ${REPL_MOUNT}/.own-velix-postgres`, 15_000).catch(() => undefined);
    await this.prisma.clusterEvent.create({ data: { kind: 'move', appName: 'Painel do Velix', fromServerId: local.id, toServerId: peer.id, fencedAt: new Date() } });
    this.logger.log(`Movendo o painel para ${peer.name}.`);
    const r = await this.ssh.runCommand(opts, `sudo setsid nohup ${NODE_AGENT_PATH} mover-painel >/dev/null 2>&1 < /dev/null &`, 15_000);
    return r.ok ? { ok: true, to: peer.name } : { ok: false, error: r.stderr || r.message || 'falha ao pedir a mudança' };
  }

  /** Última tentativa de volta por projeto — falhou, espera antes de tentar de novo. */
  private readonly failbackTriedAt = new Map<string, number>();

  /**
   * Volta automática (ClusterSettings.failbackAfterMin): depois de um failover,
   * com o servidor de origem de volta há esse tempo (cerca feita), respondendo
   * agora e com a cópia de volta pra ele em dia, o projeto volta numa mudança
   * PLANEJADA (moveApp manda as escritas finais antes — nada se perde).
   */
  async failBack() {
    const settings = await this.prisma.clusterSettings.findUnique({ where: { id: 'default' } });
    const minutes = settings?.failbackAfterMin ?? 0;
    if (!minutes) return;
    const events = await this.prisma.clusterEvent.findMany({
      where: { kind: { in: ['failover', 'agent-failover'] }, failedBackAt: null, fencedAt: { not: null, lt: new Date(Date.now() - minutes * 60_000) } },
      orderBy: { createdAt: 'asc' },
    });
    const back = new Map<string, string[]>();
    for (const ev of events) {
      const done = () => this.prisma.clusterEvent.update({ where: { id: ev.id }, data: { failedBackAt: new Date() } });
      const app = ev.applicationId ? await this.prisma.application.findUnique({ where: { id: ev.applicationId }, select: { id: true, name: true, serverId: true } }) : null;
      // apagado, já voltou ou mudou de novo depois: nada a fazer por este evento
      if (!app || app.serverId !== ev.toServerId) {
        await done();
        continue;
      }
      const newer = await this.prisma.clusterEvent.findFirst({ where: { applicationId: app.id, createdAt: { gt: ev.createdAt } } });
      if (newer) {
        await done();
        continue;
      }
      if (Date.now() - (this.failbackTriedAt.get(app.id) ?? 0) < 30 * 60_000) continue;
      const from = await this.prisma.server.findUnique({ where: { id: ev.fromServerId } });
      if (!from) continue;
      const alive = await this.ssh.runCommand(this.opts(from), 'echo ok', 10_000).then((r) => r.ok).catch(() => false);
      if (!alive) continue;
      // a cópia de volta (de quem assumiu pro de origem) precisa estar em dia
      const mirror = await this.prisma.serverMirror.findUnique({ where: { sourceServerId: ev.toServerId } });
      const fresh =
        mirror && mirror.targetServerId === from.id && !mirror.promotedAt && !mirror.lastSyncError && mirror.lastSyncAt &&
        Date.now() - mirror.lastSyncAt.getTime() < Math.max(mirror.snapshotIntervalSec * 3, 300) * 1000;
      if (!fresh) continue;
      this.failbackTriedAt.set(app.id, Date.now());
      try {
        // em grupo: quem usa o mesmo banco volta junto, banco primeiro
        await this.replication.moveAppGroup(app.id, from.id, { updateDns: settings!.switchDns }, () => undefined);
        await done();
        this.logger.log(`"${app.name}" voltou pra ${from.name} (volta automática).`);
        back.set(from.name, [...(back.get(from.name) ?? []), app.name]);
      } catch (e) {
        this.logger.warn(`volta automática de "${app.name}" pra ${from.name} falhou: ${e instanceof Error ? e.message : e} — tento de novo em 30 min.`);
      }
    }
    for (const [name, apps] of back) {
      await this.push?.sendToAll({ title: `${name} voltou a ser o principal`, body: `De volta em ${name}: ${apps.join(', ')}.` }, 'server').catch(() => undefined);
    }
  }

  private opts(server: Server): SshConnectOptions {
    return buildConnectOptions(server);
  }

  private async run(opts: SshConnectOptions, command: string, label: string) {
    const r = await this.ssh.runCommand(opts, command, 60_000);
    if (!r.ok) throw new Error(`${label}: ${(r.stderr || r.stdout || r.message || '').trim().slice(0, 300)}`);
    return r;
  }

  private async writeFile(opts: SshConnectOptions, path: string, content: string, mode: string) {
    const dir = path.slice(0, path.lastIndexOf('/'));
    await this.ssh.runCommand(opts, `sudo mkdir -p ${dir}`, 15_000);
    const w = await this.ssh.writeRemoteFile(opts, path, content, mode);
    if (!w.ok) throw new Error(`gravar ${path}: ${w.message}`);
  }
}

/** Busca de registros A na Cloudflare, com cache por sincronização. */
class CloudflareLookup {
  private zones: { id: string; name: string }[] | null = null;
  private records = new Map<string, { id: string; name: string; type: string; content: string }[]>();
  constructor(private readonly cf: CloudflareService) {}

  async findA(hostname: string): Promise<{ zoneId: string; id: string; content: string } | null> {
    this.zones ??= (await this.cf.listZones()) as { id: string; name: string }[];
    const zone = this.zones.filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0];
    if (!zone) return null;
    if (!this.records.has(zone.id)) this.records.set(zone.id, (await this.cf.listRecords(zone.id)) as { id: string; name: string; type: string; content: string }[]);
    const r = this.records.get(zone.id)!.find((x) => x.name === hostname && x.type === 'A');
    return r ? { zoneId: zone.id, id: r.id, content: r.content } : null;
  }
}

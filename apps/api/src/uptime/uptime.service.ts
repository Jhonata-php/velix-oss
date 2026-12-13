import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { connect as tlsConnect } from 'node:tls';
import { CERT_CHECK_INTERVAL_MS, DOMAIN_OWNERSHIP_SELECT, isDown, isMonitoredDomain, isUp, nextProbeState, uptimeDayKey } from './uptime.util';
import { StatusPageService } from './status-page.service';

const PROBE_TIMEOUT_MS = 10_000;
const CONCURRENCY = 8;

/**
 * Monitor de site: o painel sabia se o CONTAINER estava de pé, não se o SITE
 * respondia (DNS errado, certificado vencido, Traefik caído, app travado
 * devolvendo 502). A cada minuto faz um GET https://<domínio> de verdade, do
 * lado de fora, e grava o resultado no próprio Domain.
 */
@Injectable()
export class UptimeService {
  private readonly logger = new Logger(UptimeService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly statusPage: StatusPageService,
  ) {}

  @Cron('* * * * *')
  async probeAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Domínio em manutenção responde a página de manutenção de propósito.
      const all = await this.prisma.domain.findMany({
        where: { maintenanceEnabled: false },
        select: { id: true, hostname: true, probeFailures: true, downSince: true, certCheckedAt: true, showOnStatusPage: true, ...DOMAIN_OWNERSHIP_SELECT },
      });
      const domains = all.filter(isMonitoredDomain);
      // Domínio que não aponta mais pra nada (projeto apagado, serviço
      // removido, projeto parado) não é sondado — e o "fora do ar" que ficou
      // de antes é zerado, senão continuava aparecendo pra sempre.
      const stale = all.filter((d) => !isMonitoredDomain(d) && (d.probeFailures > 0 || d.downSince));
      if (stale.length) {
        await this.prisma.domain.updateMany({ where: { id: { in: stale.map((d) => d.id) } }, data: { probeFailures: 0, downSince: null } });
      }
      for (let i = 0; i < domains.length; i += CONCURRENCY) {
        await Promise.all(domains.slice(i, i + CONCURRENCY).map((d) => this.probe(d)));
      }
    } catch (err) {
      this.logger.warn(`monitor de sites falhou: ${err instanceof Error ? err.message : err}`);
    } finally {
      this.running = false;
    }
  }

  /** Histórico além de 120 dias não aparece em lugar nenhum. */
  @Cron('17 4 * * *')
  async pruneHistory(): Promise<void> {
    const cutoff = uptimeDayKey(new Date(Date.now() - 120 * 86400_000));
    await this.prisma.domainUptimeDay.deleteMany({ where: { day: { lt: cutoff } } }).catch(() => undefined);
  }

  private async probe(d: { id: string; hostname: string; probeFailures: number; downSince: Date | null; certCheckedAt: Date | null; showOnStatusPage: boolean }) {
    const started = Date.now();
    let status: number | null = null;
    let error: string | null = null;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      const res = await fetch(`https://${d.hostname}/`, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'Velix-Uptime/1.0' },
      });
      clearTimeout(timer);
      status = res.status;
      // não baixa o corpo inteiro de um site pesado
      await res.body?.cancel().catch(() => undefined);
      if (!isUp(status)) error = `HTTP ${status}`;
    } catch (err) {
      const e = err as Error & { cause?: { code?: string } };
      const code = e.cause?.code;
      error =
        e.name === 'AbortError'
          ? 'sem resposta em 10 s'
          : code === 'ENOTFOUND'
            ? 'domínio não resolve (DNS)'
            : code === 'ECONNREFUSED'
              ? 'conexão recusada na porta 443'
              : code?.startsWith('ERR_TLS') || code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
                ? 'certificado HTTPS inválido ou vencido'
                : (code ?? e.message).slice(0, 200);
    }
    const ok = isUp(status);
    const next = nextProbeState(d, ok, new Date());
    await this.prisma.domain
      .update({
        where: { id: d.id },
        data: {
          lastProbeAt: new Date(),
          lastProbeOk: ok,
          lastProbeStatus: status,
          lastProbeMs: Date.now() - started,
          lastProbeError: ok ? null : error,
          probeFailures: next.probeFailures,
          downSince: next.downSince,
        },
      })
      .catch(() => undefined);

    // Caiu ou voltou: avisa quem se inscreveu na página de status
    if (d.showOnStatusPage && isDown(d) !== isDown(next)) {
      await this.statusPage.notifyTransition(d.hostname, isDown(next), d.downSince ?? next.downSince);
    }

    // Histórico do dia (o "% no ar" da página de status)
    await this.prisma.domainUptimeDay
      .upsert({
        where: { domainId_day: { domainId: d.id, day: uptimeDayKey(new Date()) } },
        create: { domainId: d.id, day: uptimeDayKey(new Date()), okCount: ok ? 1 : 0, total: 1 },
        update: { total: { increment: 1 }, ...(ok ? { okCount: { increment: 1 } } : {}) },
      })
      .catch(() => undefined);

    if (!d.certCheckedAt || Date.now() - d.certCheckedAt.getTime() > CERT_CHECK_INTERVAL_MS) {
      const expiresAt = await this.readCertExpiry(d.hostname);
      await this.prisma.domain
        .update({ where: { id: d.id }, data: { certCheckedAt: new Date(), ...(expiresAt ? { certExpiresAt: expiresAt } : {}) } })
        .catch(() => undefined);
    }
  }

  /** Validade do certificado que o domínio apresenta de verdade na porta 443.
   * `rejectUnauthorized: false` de propósito: um certificado já vencido ou
   * autoassinado também precisa ter a data lida. */
  private readCertExpiry(hostname: string): Promise<Date | null> {
    return new Promise((resolve) => {
      const socket = tlsConnect({ host: hostname, port: 443, servername: hostname, rejectUnauthorized: false, timeout: PROBE_TIMEOUT_MS }, () => {
        const cert = socket.getPeerCertificate();
        socket.end();
        const t = cert?.valid_to ? new Date(cert.valid_to) : null;
        resolve(t && !Number.isNaN(t.getTime()) ? t : null);
      });
      socket.on('error', () => resolve(null));
      socket.on('timeout', () => {
        socket.destroy();
        resolve(null);
      });
    });
  }
}

import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PushService } from '../push/push.service';
import { GeoIpService } from './geoip.service';
import { describeUserAgent } from './user-agent.util';

// Tempo pra pegar o celular e decidir. Depois disso o navegador pede de novo.
const TTL_MS = 2 * 60_000;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Aprovação de login pelo app: depois da senha certa, o painel manda uma
 * notificação pros aparelhos do usuário; quem estiver logado no app vê de onde
 * vem a tentativa e aprova ou nega. O navegador fica perguntando (poll) com um
 * token que só ele conhece.
 */
@Injectable()
export class LoginApprovalService {
  private readonly logger = new Logger(LoginApprovalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly geo: GeoIpService,
    private readonly moduleRef: ModuleRef,
  ) {}

  async start(user: { id: string; email: string }, ip: string, userAgent: string, rememberMe: boolean) {
    const { location, provider } = await this.geo.lookup(ip).catch(() => ({ location: null, provider: null }));
    const pollToken = randomBytes(32).toString('base64url');
    const approval = await this.prisma.loginApproval.create({
      data: { userId: user.id, pollTokenHash: hash(pollToken), ip, userAgent, location, provider, rememberMe, expiresAt: new Date(Date.now() + TTL_MS) },
    });

    // PushModule já importa AuthModule — buscar na hora evita a dependência circular.
    const push = this.moduleRef.get(PushService, { strict: false });
    const where = location ?? ip;
    void push
      .sendToUser(user.id, {
        title: 'Alguém está entrando no Velix',
        body: `${describeUserAgent(userAgent)} · ${where}. Toque para aprovar ou negar.`,
        data: { type: 'login_approval', url: `/approve-login/${approval.id}` },
      })
      .catch((err) => this.logger.warn(`push de aprovação: ${err instanceof Error ? err.message : err}`));

    return { id: approval.id, pollToken, expiresAt: approval.expiresAt };
  }

  /** O navegador que digitou a senha pergunta como está. 'approved' só sai uma vez. */
  async poll(id: string, pollToken: string): Promise<{ status: 'pending' | 'denied' | 'expired' } | { status: 'approved'; userId: string; rememberMe: boolean }> {
    const a = await this.prisma.loginApproval.findUnique({ where: { id } });
    if (!a || a.pollTokenHash !== hash(pollToken ?? '')) return { status: 'expired' };
    if (a.status === 'denied') return { status: 'denied' };
    if (a.status === 'approved') {
      // updateMany com o status na condição: dois polls simultâneos não geram duas sessões.
      const { count } = await this.prisma.loginApproval.updateMany({ where: { id, status: 'approved' }, data: { status: 'used' } });
      return count ? { status: 'approved', userId: a.userId, rememberMe: a.rememberMe } : { status: 'expired' };
    }
    if (a.status !== 'pending' || a.expiresAt < new Date()) return { status: 'expired' };
    return { status: 'pending' };
  }

  /** Detalhes pra tela de aprovação — só o dono da conta vê. */
  async get(id: string, userId: string) {
    const a = await this.prisma.loginApproval.findFirst({ where: { id, userId } });
    if (!a) throw new NotFoundException('Pedido de acesso não encontrado neste painel.');
    const expired = a.status === 'pending' && a.expiresAt < new Date();
    return {
      id: a.id,
      status: expired ? 'expired' : a.status === 'used' ? 'approved' : a.status,
      ip: a.ip,
      location: a.location,
      provider: a.provider,
      device: describeUserAgent(a.userAgent),
      createdAt: a.createdAt,
      expiresAt: a.expiresAt,
    };
  }

  async decide(id: string, userId: string, approve: boolean, ip: string, userAgent: string) {
    const { count } = await this.prisma.loginApproval.updateMany({
      where: { id, userId, status: 'pending', expiresAt: { gt: new Date() } },
      data: { status: approve ? 'approved' : 'denied', decidedAt: new Date() },
    });
    if (!count) throw new BadRequestException('Este pedido já foi respondido ou expirou.');
    await this.audit.record({ event: approve ? 'LOGIN_APPROVED' : 'LOGIN_DENIED', userId, ip, userAgent, metadata: { approvalId: id } });
    return this.get(id, userId);
  }
}

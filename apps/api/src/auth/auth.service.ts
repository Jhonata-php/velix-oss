import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from './session.service';
import { AccountLockService } from './account-lock.service';
import { TotpService } from './totp.service';
import { LoginApprovalService } from './login-approval.service';
import { validatePassword } from './password-policy.util';

const SESSION_TTL_DEFAULT = '12h';
const SESSION_TTL_REMEMBER_ME = '30d';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly lock: AccountLockService,
    private readonly totp: TotpService,
    private readonly approvals: LoginApprovalService,
  ) {}

  async login(rawEmail: string, password: string, ip: string, userAgent: string, rememberMe = false, totpCode?: string) {
    // E-mail é normalizado (comparação case/whitespace-insensitive); a senha
    // nunca é — um espaço no fim pode ser parte intencional da senha do usuário.
    const email = rawEmail.trim().toLowerCase();

    // Antes de conferir a senha: continuar validando numa conta travada
    // devolveria, pelo tempo de resposta, a informação de que a senha estava
    // certa — exatamente o que o bloqueio existe pra negar.
    const lockedMinutes = await this.lock.lockedMinutes(email);
    if (lockedMinutes > 0) {
      await this.audit.record({ event: 'RATE_LIMIT_BLOCKED', email, ip, userAgent, metadata: { scope: 'account-lock' } });
      throw new UnauthorizedException(
        `Muitas tentativas falhas. Tente novamente em ${lockedMinutes} minuto${lockedMinutes === 1 ? '' : 's'}.`,
      );
    }

    const user = await this.prisma.user.findUnique({ where: { email } });
    const valid = user ? await bcrypt.compare(password, user.passwordHash) : false;

    await this.recordAttempt(email, ip, valid);
    await this.audit.record({
      event: valid ? 'LOGIN_SUCCESS' : 'LOGIN_FAILED',
      userId: user?.id,
      email,
      ip,
      userAgent,
    });

    if (!user || !valid) {
      await this.lock.registerFailure(email, ip);
      throw new UnauthorizedException('E-mail ou senha inválidos.');
    }

    // Segundo fator depois da senha, nunca antes: pedir o código a quem nem
    // acertou a senha revelaria que aquele e-mail existe e tem 2FA ativo.
    if (user.totpEnabledAt || user.loginApprovalAt) {
      if (!totpCode) {
        // Aprovação pelo app ligada: em vez de pedir o código, manda a
        // notificação. Resposta 200 sem sessão — o navegador passa a perguntar
        // em /auth/login/approval. O código continua aceito como alternativa.
        if (user.loginApprovalAt) {
          // `totp`: a tela oferece "usar o código do autenticador" ou, sem ele, "código de recuperação".
          return { approval: { ...(await this.approvals.start(user, ip, userAgent, rememberMe)), totp: !!user.totpEnabledAt } };
        }
        // 'totp_required' é o que o frontend usa pra pedir o código sem tratar
        // como erro de credencial.
        throw new UnauthorizedException({ message: 'Código de verificação necessário', reason: 'totp_required' });
      }
      if (!(await this.totp.verifyForLogin(user.id, totpCode))) {
        await this.lock.registerFailure(email, ip);
        throw new UnauthorizedException({ message: 'Código de verificação inválido', reason: 'totp_invalid' });
      }
    }

    await this.lock.registerSuccess(email);

    return this.issueSession(user, ip, userAgent, rememberMe);
  }

  /** Troca um token de pareamento (ver DevicePairingTokenService) por uma sessão de verdade —
   * mesmo formato de resposta do login, sem senha/2FA porque quem gerou o QR já provou
   * identidade no navegador. Sessão de longa duração (como "lembrar de mim"): o ponto do
   * pareamento é não pedir login de novo toda hora no celular. */
  async pairingLogin(userId: string, ip: string, userAgent: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    await this.audit.record({ event: 'LOGIN_SUCCESS', userId: user.id, email: user.email, ip, userAgent, metadata: { via: 'device_pairing' } });
    return this.issueSession(user, ip, userAgent, true);
  }

  /** O navegador que digitou a senha pergunta se o app já aprovou. Aprovado → sessão. */
  async pollApproval(id: string, pollToken: string, ip: string, userAgent: string) {
    const result = await this.approvals.poll(id, pollToken);
    if (result.status !== 'approved') return { status: result.status };
    const user = await this.prisma.user.findUnique({ where: { id: result.userId } });
    if (!user) return { status: 'expired' as const };
    await this.lock.registerSuccess(user.email);
    await this.audit.record({ event: 'LOGIN_SUCCESS', userId: user.id, email: user.email, ip, userAgent, metadata: { via: 'app_approval', approvalId: id } });
    return { status: 'approved' as const, ...(await this.issueSession(user, ip, userAgent, result.rememberMe)) };
  }

  private async issueSession(
    user: { id: string; email: string; name: string; role: string },
    ip: string,
    userAgent: string,
    rememberMe: boolean,
  ) {
    const session = await this.sessions.create(user.id, ip, userAgent);
    const expiresIn = rememberMe ? SESSION_TTL_REMEMBER_ME : SESSION_TTL_DEFAULT;
    const token = await this.jwt.signAsync({ sub: user.id, email: user.email, role: user.role, sid: session.id }, { expiresIn });

    return {
      accessToken: token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    };
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    return { id: user.id, name: user.name, email: user.email, role: user.role };
  }

  /** Nome e e-mail da própria conta. Trocar o e-mail (que é o login) pede a
   * senha atual — sessão esquecida aberta não pode tomar a conta. */
  async updateProfile(userId: string, input: { name?: string; email?: string; currentPassword?: string }, ip: string, userAgent: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');
    const data: { name?: string; email?: string } = {};

    const name = input.name?.trim();
    if (name !== undefined && name !== user.name) {
      if (!name) throw new BadRequestException('Informe seu nome.');
      data.name = name;
    }

    const email = input.email?.trim().toLowerCase();
    if (email !== undefined && email !== user.email.toLowerCase()) {
      if (!input.currentPassword || !(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
        throw new BadRequestException('Para trocar o e-mail, confirme com a sua senha atual.');
      }
      const taken = await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, NOT: { id: userId } } });
      if (taken) throw new BadRequestException('Já existe outro usuário com esse e-mail.');
      data.email = email;
    }

    if (Object.keys(data).length > 0) {
      await this.prisma.user.update({ where: { id: userId }, data });
      await this.audit.record({ event: 'PROFILE_UPDATED', userId, ip, userAgent, metadata: { fields: Object.keys(data) } });
    }
    return this.me(userId);
  }

  async logout(sessionId: string, userId: string, ip: string, userAgent: string) {
    await this.sessions.revoke(sessionId, userId);
    await this.audit.record({ event: 'LOGOUT', userId, ip, userAgent });
  }

  async logoutAll(userId: string, ip: string, userAgent: string) {
    await this.sessions.revokeAllForUser(userId);
    await this.audit.record({ event: 'LOGOUT_ALL', userId, ip, userAgent });
  }

  async listSessions(userId: string, currentSessionId: string) {
    const sessions = await this.sessions.listActive(userId);
    return sessions.map((s) => ({
      id: s.id,
      ip: s.ip,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      current: s.id === currentSessionId,
    }));
  }

  async revokeSession(sessionId: string, userId: string, ip: string, userAgent: string) {
    await this.sessions.revoke(sessionId, userId);
    await this.audit.record({ event: 'SESSION_REVOKED', userId, ip, userAgent, metadata: { sessionId } });
  }

  /** "Encerrar todas as outras sessões" — mantém a sessão atual viva (diferente de logoutAll). */
  async revokeOtherSessions(userId: string, currentSessionId: string, ip: string, userAgent: string) {
    await this.sessions.revokeAllForUser(userId, currentSessionId);
    await this.audit.record({ event: 'LOGOUT_ALL', userId, ip, userAgent, metadata: { keptCurrentSession: true } });
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string, currentSessionId: string, ip: string, userAgent: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Sua sessão expirou. Entre novamente.');

    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) throw new BadRequestException('Senha atual incorreta.');

    const policyError = validatePassword(newPassword, user.email);
    if (policyError) throw new BadRequestException(policyError);

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });

    // Mantém a sessão atual (o usuário continua logado onde acabou de trocar
    // a senha), mas derruba qualquer outro dispositivo/sessão esquecido.
    await this.sessions.revokeAllForUser(userId, currentSessionId);
    await this.audit.record({ event: 'PASSWORD_CHANGED', userId, ip, userAgent });
  }

  private async recordAttempt(email: string, ip: string, success: boolean) {
    this.logger.log(`login ${success ? 'sucesso' : 'falha'} email=${email} ip=${ip}`);
    try {
      await this.prisma.loginAttempt.create({ data: { email, ip, success } });
    } catch (err) {
      // Falha ao gravar auditoria não pode derrubar o login em si.
      this.logger.warn(`não foi possível gravar tentativa de login: ${err instanceof Error ? err.message : err}`);
    }
  }
}

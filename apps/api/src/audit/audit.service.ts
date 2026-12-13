import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type AuditEvent =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILED'
  | 'LOGIN_APPROVED'
  | 'LOGIN_DENIED'
  | 'LOGIN_APPROVAL_ENABLED'
  | 'LOGIN_APPROVAL_DISABLED'
  | 'PASSWORD_RECOVERY_REQUESTED'
  | 'PASSWORD_RESET_COMPLETED'
  | 'PASSWORD_CHANGED'
  | 'PROFILE_UPDATED'
  | 'LOGOUT'
  | 'LOGOUT_ALL'
  | 'SESSION_REVOKED'
  | 'TOKEN_EXPIRED'
  | 'RATE_LIMIT_BLOCKED'
  | 'TOTP_ENABLED'
  | 'TOTP_DISABLED'
  | 'TOTP_RECOVERY_USED'
  | 'ACCOUNT_LOCKED'
  | 'USER_CREATED'
  | 'USER_ROLE_CHANGED'
  | 'USER_REMOVED'
  /** Operação no canal /ops (deploy, instalação, replicação...) — metadata.op */
  | 'OPERATION'
  /** Mudança feita pela tela (HTTP) ou por uma IA via MCP — metadata.label
   * (as do MCP têm também metadata.via = 'mcp' e o nome do token) */
  | 'ACTION'
  | 'API_TOKEN_CREATED'
  | 'API_TOKEN_REVOKED'
  /** Conexão autorizada pelo login no navegador (OAuth do MCP). */
  | 'OAUTH_AUTHORIZED'
  /** Consulta de uma IA via MCP — fora da linha do tempo (seria ruído), mas
   * fica no registro: ferramenta, argumentos e nome do token. */
  | 'MCP_READ';

interface RecordInput {
  event: AuditEvent;
  userId?: string | null;
  email?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

// Nunca passar senha, hash, token bruto, cookie ou Authorization em
// `metadata` — este serviço grava tudo que recebe, a responsabilidade de
// nunca colocar dado sensível aqui é de quem chama.
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(input: RecordInput) {
    try {
      await this.prisma.auditLog.create({
        data: {
          event: input.event,
          userId: input.userId ?? null,
          email: input.email ?? null,
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
          metadata: (input.metadata ?? undefined) as never,
        },
      });
    } catch (err) {
      // Falha ao gravar auditoria nunca pode derrubar o fluxo principal.
      this.logger.warn(`falha ao gravar auditoria (${input.event}): ${err instanceof Error ? err.message : err}`);
    }
  }
}

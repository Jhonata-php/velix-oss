import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { roleAtLeast } from '../auth/roles.guard';
import { apiTokenDisplayPrefix, ApiTokenScope, generateApiToken, hashApiToken, isApiTokenFormat, isApiTokenScope } from './api-token.util';
import { LicenseStateService } from '../license/license-state.service';

/** Quem está chamando o MCP — preenchido pelo ApiTokenGuard. */
export interface McpAuth {
  tokenId: string;
  tokenName: string;
  scope: ApiTokenScope;
  userId: string;
  email: string;
  /** Papel ATUAL do dono do token (lido a cada chamada). */
  role: string;
}

export const MAX_TOKENS_PER_USER = 20;
/** Atualizar `lastUsedAt` a cada chamada é escrita demais — uma IA faz dezenas por minuto. */
const TOUCH_EVERY_MS = 60_000;

@Injectable()
export class ApiTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly license?: LicenseStateService,
  ) {}

  /** Tokens manuais e conexões pelo navegador (OAuth) na mesma lista — `via` diz qual é. */
  async list(userId: string) {
    const rows = await this.prisma.apiToken.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, prefix: true, scope: true, createdAt: true, lastUsedAt: true, oauthClientId: true, refreshExpiresAt: true },
    });
    const now = Date.now();
    return rows
      // conexão OAuth abandonada (refresh vencido) não volta mais — não tem por que aparecer
      .filter((r) => !r.oauthClientId || (r.refreshExpiresAt && r.refreshExpiresAt.getTime() > now))
      .map(({ oauthClientId, refreshExpiresAt: _, ...r }) => ({ ...r, via: oauthClientId ? ('oauth' as const) : ('manual' as const) }));
  }

  /** Devolve o token em claro — única vez que ele existe fora do cliente. */
  async create(user: { sub: string; email: string; role: string }, input: { name?: unknown; scope?: unknown }, ip?: string | null) {
    this.license?.assertFeature('mcp');
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
    if (!name) throw new BadRequestException('Dê um nome ao token (ex.: "Claude no notebook").');
    const scope = input.scope ?? 'read';
    if (!isApiTokenScope(scope)) throw new BadRequestException('Escopo inválido — use "read" ou "write".');
    // Um token não pode fazer mais do que o dono faz pela tela.
    if (scope === 'write' && !roleAtLeast(user.role, 'operator')) {
      throw new ForbiddenException('Seu perfil é só de leitura — não dá pra criar token com ações.');
    }
    const active = await this.prisma.apiToken.count({ where: { userId: user.sub, revokedAt: null } });
    if (active >= MAX_TOKENS_PER_USER) throw new BadRequestException(`Limite de ${MAX_TOKENS_PER_USER} tokens ativos — revogue algum antes.`);

    const token = generateApiToken();
    const row = await this.prisma.apiToken.create({
      data: { userId: user.sub, name, scope, tokenHash: hashApiToken(token), prefix: apiTokenDisplayPrefix(token) },
      select: { id: true, name: true, prefix: true, scope: true, createdAt: true, lastUsedAt: true },
    });
    await this.audit.record({ event: 'API_TOKEN_CREATED', userId: user.sub, email: user.email, ip, metadata: { tokenId: row.id, tokenName: name, scope } });
    return { ...row, token };
  }

  async revoke(user: { sub: string; email: string }, id: string, ip?: string | null) {
    const row = await this.prisma.apiToken.findUnique({ where: { id } });
    if (!row || row.userId !== user.sub || row.revokedAt) throw new NotFoundException('Token não encontrado.');
    await this.prisma.apiToken.update({ where: { id }, data: { revokedAt: new Date() } });
    await this.audit.record({ event: 'API_TOKEN_REVOKED', userId: user.sub, email: user.email, ip, metadata: { tokenId: id, tokenName: row.name } });
    return { ok: true };
  }

  /** null = não autentica (formato errado, inexistente ou revogado). */
  async authenticate(raw: string): Promise<McpAuth | null> {
    if (!isApiTokenFormat(raw)) return null;
    const row = await this.prisma.apiToken.findUnique({
      where: { tokenHash: hashApiToken(raw) },
      include: { user: { select: { id: true, email: true, role: true } } },
    });
    if (!row || row.revokedAt || !row.user) return null;
    // só os de OAuth expiram (o cliente renova pelo refresh); o manual vale até revogar
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
      void this.prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    }
    return {
      tokenId: row.id,
      tokenName: row.name,
      scope: isApiTokenScope(row.scope) ? row.scope : 'read',
      userId: row.user.id,
      email: row.user.email,
      role: row.user.role,
    };
  }
}

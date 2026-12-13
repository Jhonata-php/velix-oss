import { Injectable, Optional } from '@nestjs/common';
import { LicenseStateService } from '../license/license-state.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { roleAtLeast } from '../auth/roles.guard';
import { apiTokenDisplayPrefix, ApiTokenScope, generateApiToken, hashApiToken, isApiTokenScope } from './api-token.util';
import { MAX_TOKENS_PER_USER } from './api-token.service';
import {
  ACCESS_TOKEN_TTL_MS,
  AUTH_CODE_TTL_MS,
  describeRedirect,
  isAllowedRedirectUri,
  isOwnResource,
  isS256Challenge,
  matchRedirectUri,
  randomBytesId,
  randomToken,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_MS,
  requestedScope,
  safeEqual,
  scopeString,
  sha256,
  verifyPkce,
  withParams,
} from './oauth.util';

/** Erro no formato do OAuth (`{ error, error_description }`), não no do Nest. */
export class OAuthError extends Error {
  constructor(
    public readonly error: string,
    public readonly description: string,
    public readonly status = 400,
  ) {
    super(description);
  }
}

export interface AuthorizeParams {
  client_id?: unknown;
  redirect_uri?: unknown;
  response_type?: unknown;
  code_challenge?: unknown;
  code_challenge_method?: unknown;
  scope?: unknown;
  state?: unknown;
  resource?: unknown;
}

/**
 * Resultado de conferir o pedido de autorização:
 * - `fatal`: cliente ou redirect_uri inválidos — mostra o erro na tela, NUNCA
 *   redireciona (seria mandar a pessoa pra um endereço que ninguém registrou);
 * - `redirect`: o resto dos erros volta pro cliente pelo redirect_uri;
 * - `ok`: pode mostrar o consentimento.
 */
export type AuthorizeCheck =
  | { kind: 'fatal'; message: string }
  | { kind: 'redirect'; redirectTo: string; message: string }
  | {
      kind: 'ok';
      client: { id: string; name: string };
      redirectUri: string;
      redirectLabel: string;
      codeChallenge: string;
      scope: ApiTokenScope;
      state?: string;
    };

type SessionUser = { sub: string; email: string; role: string };

const MAX_REDIRECT_URIS = 10;
/** Cliente registrado que nunca terminou um login some depois de um dia. */
const STALE_CLIENT_MS = 24 * 60 * 60_000;

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

@Injectable()
export class OAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly license?: LicenseStateService,
  ) {}

  // ---------- registro dinâmico (RFC 7591) ----------

  async register(body: Record<string, unknown>) {
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
      throw new OAuthError('invalid_redirect_uri', 'Informe de 1 a 10 redirect_uris.');
    }
    if (!uris.every(isAllowedRedirectUri)) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uri precisa ser https, http em localhost ou o esquema de um app.');
    }
    const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code', 'refresh_token'];
    if (!grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
      throw new OAuthError('invalid_client_metadata', 'Só authorization_code e refresh_token.');
    }
    const responseTypes = Array.isArray(body.response_types) ? body.response_types : ['code'];
    if (!responseTypes.every((r) => r === 'code')) throw new OAuthError('invalid_client_metadata', 'Só response_type "code".');
    // RFC 7591: sem dizer nada, o padrão é client_secret_basic.
    const authMethod = body.token_endpoint_auth_method ?? 'client_secret_basic';
    if (authMethod !== 'none' && authMethod !== 'client_secret_post' && authMethod !== 'client_secret_basic') {
      throw new OAuthError('invalid_client_metadata', 'token_endpoint_auth_method não suportado.');
    }
    const name = (str(body.client_name) ?? 'Assistente de IA').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Assistente de IA';

    await this.cleanup();

    const clientId = 'vlxc_' + randomBytesId();
    const secret = authMethod === 'none' ? null : randomToken('vlxs_');
    const row = await this.prisma.oAuthClient.create({
      data: { id: clientId, name, redirectUris: uris as string[], secretHash: secret ? sha256(secret) : null },
    });
    return {
      client_id: row.id,
      client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: row.name,
      redirect_uris: row.redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
    };
  }

  /** Registro dinâmico é aberto: sem faxina, viraria depósito de lixo. */
  private async cleanup() {
    const now = new Date();
    await this.prisma.oAuthCode.deleteMany({ where: { expiresAt: { lt: now } } });
    await this.prisma.oAuthClient.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - STALE_CLIENT_MS) }, tokens: { none: {} }, codes: { none: {} } },
    });
  }

  // ---------- autorização (tela de consentimento) ----------

  async checkAuthorize(p: AuthorizeParams, origin: string): Promise<AuthorizeCheck> {
    const clientId = str(p.client_id);
    const client = clientId ? await this.prisma.oAuthClient.findUnique({ where: { id: clientId } }) : null;
    if (!client) return { kind: 'fatal', message: 'Este aplicativo não está registrado neste painel. Volte ao assistente e conecte de novo.' };

    let redirectUri = str(p.redirect_uri);
    if (!redirectUri && client.redirectUris.length === 1) redirectUri = client.redirectUris[0];
    if (!redirectUri || !matchRedirectUri(redirectUri, client.redirectUris)) {
      return { kind: 'fatal', message: 'O endereço de retorno não confere com o que o aplicativo registrou.' };
    }

    const state = str(p.state);
    const fail = (error: string, message: string): AuthorizeCheck => ({
      kind: 'redirect',
      message,
      redirectTo: withParams(redirectUri!, { error, error_description: message, state, iss: origin }),
    });
    if (p.response_type !== 'code') return fail('unsupported_response_type', 'Só response_type=code.');
    if (p.code_challenge_method !== 'S256' || !isS256Challenge(p.code_challenge)) {
      return fail('invalid_request', 'PKCE com S256 é obrigatório.');
    }
    if (!isOwnResource(p.resource, origin)) return fail('invalid_target', 'Este painel só emite token para o próprio MCP.');

    return {
      kind: 'ok',
      client: { id: client.id, name: client.name },
      redirectUri,
      redirectLabel: describeRedirect(redirectUri),
      codeChallenge: p.code_challenge,
      scope: requestedScope(p.scope),
      state,
    };
  }

  /** A pessoa respondeu na tela: devolve pra onde o navegador vai. */
  async decide(user: SessionUser, p: AuthorizeParams & { decision?: unknown }, origin: string, ip?: string | null) {
    const check = await this.checkAuthorize(p, origin);
    if (check.kind === 'fatal') throw new OAuthError('invalid_request', check.message);
    if (check.kind === 'redirect') return { redirectTo: check.redirectTo };

    const back = (params: Record<string, string | undefined>) => withParams(check.redirectUri, { ...params, state: check.state, iss: origin });
    if (p.decision === 'deny') return { redirectTo: back({ error: 'access_denied', error_description: 'Acesso negado no painel.' }) };
    // Conectar assistente novo é Pro; as conexões que já existem seguem funcionando.
    this.license?.assertFeature('mcp');
    if (!isApiTokenScope(p.decision)) throw new OAuthError('invalid_request', 'Escolha "só leitura" ou "leitura e ações".');
    // Uma conexão não pode fazer mais do que o dono faz pela tela.
    if (p.decision === 'write' && !roleAtLeast(user.role, 'operator')) {
      throw new OAuthError('access_denied', 'Seu perfil é só de leitura — escolha "só leitura".', 403);
    }
    // a conexão anterior deste mesmo aplicativo é substituída na troca do código
    // (NULL = token manual; o `not` do SQL deixaria esses de fora da conta)
    const active = await this.prisma.apiToken.count({
      where: { userId: user.sub, revokedAt: null, OR: [{ oauthClientId: null }, { oauthClientId: { not: check.client.id } }] },
    });
    if (active >= MAX_TOKENS_PER_USER) {
      throw new OAuthError('access_denied', `Limite de ${MAX_TOKENS_PER_USER} conexões ativas — revogue alguma em Configurações → Assistentes de IA.`, 403);
    }

    const code = randomToken('vlxa_');
    await this.prisma.oAuthCode.create({
      data: {
        codeHash: sha256(code),
        clientId: check.client.id,
        userId: user.sub,
        redirectUri: check.redirectUri,
        codeChallenge: check.codeChallenge,
        scope: p.decision,
        expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
      },
    });
    await this.audit.record({
      event: 'OAUTH_AUTHORIZED',
      userId: user.sub,
      email: user.email,
      ip,
      metadata: { clientId: check.client.id, clientName: check.client.name, scope: p.decision },
    });
    return { redirectTo: back({ code }) };
  }

  // ---------- token ----------

  /** Autenticação do cliente: público (só client_id) ou com segredo (post/basic). */
  private async authenticateClient(body: Record<string, unknown>, basic?: { id: string; secret: string }) {
    const clientId = basic?.id ?? str(body.client_id);
    const secret = basic?.secret ?? str(body.client_secret);
    const client = clientId ? await this.prisma.oAuthClient.findUnique({ where: { id: clientId } }) : null;
    if (!client) throw new OAuthError('invalid_client', 'Cliente desconhecido.', 401);
    if (client.secretHash && (!secret || !safeEqual(sha256(secret), client.secretHash))) {
      throw new OAuthError('invalid_client', 'Segredo do cliente inválido.', 401);
    }
    return client;
  }

  async token(body: Record<string, unknown>, basic?: { id: string; secret: string }) {
    const client = await this.authenticateClient(body, basic);
    if (body.grant_type === 'authorization_code') return this.exchangeCode(client, body);
    if (body.grant_type === 'refresh_token') return this.refresh(client, body);
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code ou refresh_token.');
  }

  private async exchangeCode(client: { id: string; name: string }, body: Record<string, unknown>) {
    const code = str(body.code);
    const row = code ? await this.prisma.oAuthCode.findUnique({ where: { codeHash: sha256(code) } }) : null;
    const invalid = new OAuthError('invalid_grant', 'Código inválido, expirado ou já usado.');
    if (!row || row.clientId !== client.id) throw invalid;
    // Uso único mesmo com duas trocas ao mesmo tempo: só um update acha usedAt vazio.
    const claimed = await this.prisma.oAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw invalid;
    if (row.expiresAt.getTime() <= Date.now()) throw invalid;
    if (str(body.redirect_uri) !== row.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri diferente do usado na autorização.');
    if (!verifyPkce(body.code_verifier, row.codeChallenge)) throw new OAuthError('invalid_grant', 'code_verifier não confere (PKCE).');

    const user = await this.prisma.user.findUnique({ where: { id: row.userId }, select: { id: true } });
    if (!user) throw invalid;
    const scope: ApiTokenScope = isApiTokenScope(row.scope) ? row.scope : 'read';

    // Logar de novo com o mesmo aplicativo substitui a conexão antiga em vez de acumular.
    await this.prisma.apiToken.updateMany({ where: { userId: user.id, oauthClientId: client.id, revokedAt: null }, data: { revokedAt: new Date() } });
    const issued = this.issue();
    await this.prisma.apiToken.create({
      data: {
        userId: user.id,
        name: client.name,
        scope,
        oauthClientId: client.id,
        tokenHash: hashApiToken(issued.accessToken),
        prefix: apiTokenDisplayPrefix(issued.accessToken),
        expiresAt: issued.expiresAt,
        refreshHash: sha256(issued.refreshToken),
        refreshExpiresAt: issued.refreshExpiresAt,
      },
    });
    return this.response(issued, scope);
  }

  private async refresh(client: { id: string }, body: Record<string, unknown>) {
    const presented = str(body.refresh_token);
    const invalid = new OAuthError('invalid_grant', 'Refresh token inválido, expirado ou revogado.');
    if (!presented?.startsWith(REFRESH_TOKEN_PREFIX)) throw invalid;
    const hash = sha256(presented);
    const row = await this.prisma.apiToken.findUnique({ where: { refreshHash: hash }, include: { user: { select: { id: true, email: true } } } });

    if (!row) {
      // Refresh já trocado aparecendo de novo = cópia vazada: derruba a conexão inteira.
      const reused = await this.prisma.apiToken.findFirst({ where: { previousRefreshHash: hash, revokedAt: null } });
      if (reused) {
        await this.prisma.apiToken.update({ where: { id: reused.id }, data: { revokedAt: new Date() } });
        await this.audit.record({ event: 'API_TOKEN_REVOKED', userId: reused.userId, metadata: { tokenId: reused.id, tokenName: reused.name, reason: 'refresh_reuse' } });
      }
      throw invalid;
    }
    if (row.oauthClientId !== client.id || row.revokedAt || !row.refreshExpiresAt || row.refreshExpiresAt.getTime() <= Date.now()) throw invalid;

    const issued = this.issue();
    // rotação: troca access e refresh juntos, e só se ninguém trocou antes (corrida)
    const rotated = await this.prisma.apiToken.updateMany({
      where: { id: row.id, refreshHash: hash, revokedAt: null },
      data: {
        tokenHash: hashApiToken(issued.accessToken),
        prefix: apiTokenDisplayPrefix(issued.accessToken),
        expiresAt: issued.expiresAt,
        refreshHash: sha256(issued.refreshToken),
        previousRefreshHash: hash,
        refreshExpiresAt: issued.refreshExpiresAt,
      },
    });
    if (rotated.count !== 1) throw invalid;
    return this.response(issued, isApiTokenScope(row.scope) ? row.scope : 'read');
  }

  private issue() {
    const now = Date.now();
    return {
      accessToken: generateApiToken(),
      refreshToken: randomToken(REFRESH_TOKEN_PREFIX),
      expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
    };
  }

  private response(issued: ReturnType<OAuthService['issue']>, scope: ApiTokenScope) {
    return {
      access_token: issued.accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: issued.refreshToken,
      scope: scopeString(scope),
    };
  }

  // ---------- revogação (RFC 7009) ----------

  /** Sempre "ok", mesmo pra token desconhecido (a RFC pede pra não revelar). */
  async revoke(body: Record<string, unknown>, basic?: { id: string; secret: string }) {
    const client = await this.authenticateClient(body, basic);
    const token = str(body.token);
    if (!token) return;
    const row = token.startsWith(REFRESH_TOKEN_PREFIX)
      ? await this.prisma.apiToken.findUnique({ where: { refreshHash: sha256(token) } })
      : await this.prisma.apiToken.findUnique({ where: { tokenHash: hashApiToken(token) } });
    if (!row || row.oauthClientId !== client.id || row.revokedAt) return;
    await this.prisma.apiToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    await this.audit.record({ event: 'API_TOKEN_REVOKED', userId: row.userId, metadata: { tokenId: row.id, tokenName: row.name, via: 'oauth' } });
  }
}

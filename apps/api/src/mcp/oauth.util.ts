import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import type { ApiTokenScope } from './api-token.util';

/**
 * Peças puras do servidor OAuth do MCP (OAuth 2.1 + PKCE, como pede a
 * especificação de autorização do MCP). Sem banco aqui — o que dá pra testar
 * sem subir nada mora neste arquivo.
 */

export const OAUTH_SCOPES = ['read', 'write'] as const;
export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
/** Renovado a cada uso: quem usa o assistente toda semana nunca precisa logar de novo. */
export const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60_000;
export const AUTH_CODE_TTL_MS = 2 * 60_000;
export const REFRESH_TOKEN_PREFIX = 'vlxr_';

export function randomToken(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url');
}

/** Identificador de cliente: aleatório, sem significado. */
export function randomBytesId(): string {
  return randomBytes(16).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** PKCE S256 (RFC 7636): base64url(sha256(verifier)) === challenge. "plain" não é aceito. */
export function verifyPkce(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEqual(createHash('sha256').update(verifier).digest('base64url'), challenge);
}

/** sha256 em base64url sempre tem 43 caracteres. */
export function isS256Challenge(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
}

/**
 * "write" só se o cliente pedir (scope com "write"). Escopos desconhecidos são
 * ignorados — cada cliente inventa os seus (`mcp`, `openid`...) e recusar
 * travaria a conexão por nada. De qualquer forma quem decide é a pessoa, na
 * tela de consentimento.
 */
export function requestedScope(scope: unknown): ApiTokenScope {
  if (typeof scope !== 'string') return 'read';
  return scope.split(/\s+/).includes('write') ? 'write' : 'read';
}

/** O `scope` que volta no token: "write" sempre inclui leitura. */
export function scopeString(scope: ApiTokenScope): string {
  return scope === 'write' ? 'read write' : 'read';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/**
 * redirect_uri aceito no registro: https; http só em loopback (Claude Code,
 * Codex — RFC 8252); ou esquema próprio de app (cursor://...). Nunca
 * javascript:/data:/file:, nunca com #fragmento.
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 2000) return false;
  const url = parseUrl(raw);
  if (!url || url.hash || FORBIDDEN_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === 'https:') return !!url.hostname;
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname);
  // esquema de app: "cursor:", "com.exemplo.app:" — nada de esquema de uma letra (C:\...)
  return /^[a-z][a-z0-9+.-]+:$/.test(url.protocol);
}

/**
 * O redirect_uri do pedido tem que ser um dos registrados, exatamente. Única
 * folga: em loopback a porta pode mudar (RFC 8252 §7.3) — o app abre uma porta
 * livre a cada login.
 */
export function matchRedirectUri(requested: string, registered: string[]): boolean {
  if (registered.includes(requested)) return true;
  const req = parseUrl(requested);
  if (!req || req.protocol !== 'http:' || !LOOPBACK_HOSTS.has(req.hostname)) return false;
  return registered.some((r) => {
    const reg = parseUrl(r);
    return (
      !!reg &&
      reg.protocol === 'http:' &&
      reg.hostname === req.hostname &&
      reg.pathname === req.pathname &&
      reg.search === req.search
    );
  });
}

/** Como a tela de consentimento mostra pra onde o login volta. */
export function describeRedirect(raw: string): string {
  const url = parseUrl(raw);
  if (!url) return raw;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return 'este computador (localhost)';
  if (url.protocol === 'https:') return url.host;
  return `app ${url.protocol.replace(/:$/, '')}`;
}

/** Junta parâmetros no redirect_uri sem perder a query que ele já tenha. */
export function withParams(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * Endereço público do painel, como o cliente enxerga. Atrás do Traefik o
 * Host chega intacto pelo server.js e o protocolo vem em X-Forwarded-Proto
 * (`trust proxy` em main.ts); sem domínio é o próprio http://IP:3000.
 */
export function publicOrigin(req: Pick<Request, 'protocol' | 'headers'>): string {
  return `${req.protocol || 'http'}://${req.headers.host ?? 'localhost'}`;
}

/** RFC 8707: se o cliente disser pra qual recurso quer o token, tem que ser este MCP. */
export function isOwnResource(resource: unknown, origin: string): boolean {
  if (resource === undefined || resource === '') return true;
  if (typeof resource !== 'string') return false;
  const url = parseUrl(resource);
  const own = parseUrl(origin);
  return !!url && !!own && url.host === own.host && url.pathname.replace(/\/+$/, '') === '/api/mcp';
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Velix',
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    // a tela de consentimento é uma página do painel (usa o login de lá, 2FA incluso)
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    authorization_response_iss_parameter_supported: true,
  };
}

/** `WWW-Authenticate` do 401 do /api/mcp — é por aqui que o cliente descobre o login. */
export function wwwAuthenticate(origin: string, error?: 'invalid_token'): string {
  const parts = [`resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`, `scope="read write"`];
  if (error) parts.unshift(`error="${error}"`);
  return `Bearer ${parts.join(', ')}`;
}

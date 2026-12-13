import { createHash, randomBytes } from 'crypto';

/** Tokens de API (MCP) — formato próprio, nunca confundível com o JWT da sessão. */
export const API_TOKEN_PREFIX = 'vlx_';

export type ApiTokenScope = 'read' | 'write';

export function isApiTokenScope(v: unknown): v is ApiTokenScope {
  return v === 'read' || v === 'write';
}

/** 32 bytes aleatórios em base64url: `vlx_` + 43 caracteres. */
export function generateApiToken(): string {
  return API_TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function hashApiToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Formato válido antes de ir ao banco — um JWT (eyJ...) nunca passa daqui. */
export function isApiTokenFormat(token: string): boolean {
  return /^vlx_[A-Za-z0-9_-]{43}$/.test(token);
}

/** O que a lista mostra pra pessoa reconhecer o token sem revelar o resto. */
export function apiTokenDisplayPrefix(token: string): string {
  return token.slice(0, API_TOKEN_PREFIX.length + 6);
}

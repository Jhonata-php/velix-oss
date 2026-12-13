import { Body, Controller, Get, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { JwtAuthGuard, AuthenticatedUser } from '../auth/jwt-auth.guard';
import { AuthorizeParams, OAuthError, OAuthService } from './oauth.service';
import { authorizationServerMetadata, protectedResourceMetadata, publicOrigin } from './oauth.util';

type AuthedRequest = Request & { user: AuthenticatedUser };

/** `Authorization: Basic base64(client_id:client_secret)` — RFC 6749 §2.3.1 (cada parte em form-urlencoded). */
function basicAuth(req: Request): { id: string; secret: string } | undefined {
  const header = req.headers.authorization;
  if (!header?.startsWith('Basic ')) return undefined;
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 0) return undefined;
  const dec = (s: string) => decodeURIComponent(s.replace(/\+/g, ' '));
  try {
    return { id: dec(decoded.slice(0, i)), secret: dec(decoded.slice(i + 1)) };
  } catch {
    return undefined;
  }
}

function sendOAuthError(res: Response, err: unknown) {
  if (!(err instanceof OAuthError)) throw err;
  if (err.status === 401) res.set('WWW-Authenticate', 'Basic realm="velix"');
  res.status(err.status).set('Cache-Control', 'no-store').json({ error: err.error, error_description: err.description });
}

/**
 * Login pelo navegador pros assistentes de IA (OAuth 2.1 da especificação do
 * MCP): o cliente só precisa da URL /api/mcp — o 401 de lá aponta pros
 * metadados, ele se registra sozinho, abre o navegador em /oauth/authorize
 * (página do painel, com o login normal) e troca o código aqui.
 *
 * Os /.well-known/* ficam na raiz do domínio: o server.js do web repassa pra
 * /api/oauth/metadata/* (ver apps/web/server.js).
 */
@Controller('oauth')
@UseGuards(ThrottlerGuard)
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  @Get('metadata/resource')
  resourceMetadata(@Req() req: Request) {
    return protectedResourceMetadata(publicOrigin(req));
  }

  @Get('metadata/server')
  serverMetadata(@Req() req: Request) {
    return authorizationServerMetadata(publicOrigin(req));
  }

  @Post('register')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async register(@Body() body: Record<string, unknown>, @Res() res: Response) {
    try {
      res.status(201).set('Cache-Control', 'no-store').json(await this.oauth.register(body ?? {}));
    } catch (err) {
      sendOAuthError(res, err);
    }
  }

  @Post('token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async token(@Req() req: Request, @Body() body: Record<string, unknown>, @Res() res: Response) {
    try {
      const out = await this.oauth.token(body ?? {}, basicAuth(req));
      res.status(200).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(out);
    } catch (err) {
      sendOAuthError(res, err);
    }
  }

  @Post('revoke')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async revoke(@Req() req: Request, @Body() body: Record<string, unknown>, @Res() res: Response) {
    try {
      await this.oauth.revoke(body ?? {}, basicAuth(req));
      res.status(200).json({});
    } catch (err) {
      sendOAuthError(res, err);
    }
  }

  /** A tela de consentimento pergunta se o pedido é válido antes de mostrar qualquer coisa. */
  @Get('authorize')
  @UseGuards(JwtAuthGuard)
  async check(@Req() req: AuthedRequest, @Query() query: AuthorizeParams) {
    const check = await this.oauth.checkAuthorize(query, publicOrigin(req));
    if (check.kind !== 'ok') return check;
    return {
      kind: 'ok',
      client: { name: check.client.name },
      redirectLabel: check.redirectLabel,
      scope: check.scope,
      user: { email: req.user.email, role: req.user.role },
    };
  }

  @Post('authorize')
  @UseGuards(JwtAuthGuard)
  async decide(@Req() req: AuthedRequest, @Body() body: AuthorizeParams & { decision?: unknown }, @Res() res: Response) {
    try {
      res.json(await this.oauth.decide(req.user, body ?? {}, publicOrigin(req), req.ip ?? null));
    } catch (err) {
      if (!(err instanceof OAuthError)) throw err;
      // pra tela: mesmo formato de erro do resto da API (`message`)
      res.status(err.status === 401 ? 400 : err.status).json({ statusCode: err.status, message: err.description });
    }
  }
}

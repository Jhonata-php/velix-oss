import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiTokenService, McpAuth } from './api-token.service';
import { publicOrigin, wwwAuthenticate } from './oauth.util';

export type McpRequest = Request & { mcpAuth?: McpAuth };

/**
 * Só nas rotas do MCP. Aceita apenas token de API (vlx_...) — nunca o JWT da
 * sessão do painel, e o JwtAuthGuard das outras rotas também não aceita token
 * de API (não é um JWT). Um token vazado, portanto, só fala MCP.
 *
 * Fica em `req.mcpAuth`, não em `req.user`: o HttpAuditInterceptor grava
 * qualquer POST com `req.user` — aqui quem audita é o McpToolRunner, por
 * ferramenta, com o nome do token.
 *
 * O 401 leva `WWW-Authenticate` apontando os metadados OAuth: é assim que o
 * Claude, o Codex e o Cursor descobrem sozinhos o login pelo navegador quando
 * a pessoa só colou a URL. Token de OAuth tem o mesmo formato do manual — só
 * expira (e o cliente renova pelo refresh).
 */
@Injectable()
export class ApiTokenGuard implements CanActivate {
  constructor(private readonly tokens: ApiTokenService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<McpRequest>();
    const res = http.getResponse<Response>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      res.setHeader?.('WWW-Authenticate', wwwAuthenticate(publicOrigin(req)));
      throw new UnauthorizedException('Faça login pelo navegador (o assistente abre sozinho) ou use um token de Configurações → Assistentes de IA.');
    }
    const auth = await this.tokens.authenticate(header.slice('Bearer '.length).trim());
    if (!auth) {
      res.setHeader?.('WWW-Authenticate', wwwAuthenticate(publicOrigin(req), 'invalid_token'));
      throw new UnauthorizedException('Token de API inválido, expirado ou revogado.');
    }
    req.mcpAuth = auth;
    return true;
  }
}

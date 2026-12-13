import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard, AuthenticatedUser } from '../auth/jwt-auth.guard';
import { ApiTokenService } from './api-token.service';

type AuthedRequest = Request & { user: AuthenticatedUser };

/** Tokens do próprio usuário — cada um vê e revoga só os seus. */
@Controller('api-tokens')
@UseGuards(JwtAuthGuard)
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokenService) {}

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.tokens.list(req.user.sub);
  }

  @Post()
  create(@Req() req: AuthedRequest, @Body() body: { name?: unknown; scope?: unknown }) {
    return this.tokens.create(req.user, body ?? {}, req.ip ?? null);
  }

  @Delete(':id')
  revoke(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.tokens.revoke(req.user, id, req.ip ?? null);
  }
}

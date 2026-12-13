import { Body, Controller, Get, Param, Post, Req, Res, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { JwtAuthGuard, AuthenticatedUser } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { SupportService } from './support.service';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from './support.util';

type AuthedRequest = Request & { user: AuthenticatedUser };

// Anexos vêm por multipart (o corpo JSON da API tem teto de 100 KB). Teto do
// multer um pouco acima do nosso: quem passa de 8 MB recebe a mensagem em
// português de attachmentsFromUploads, não o "File too large" do multer.
const uploads = FilesInterceptor('files', MAX_ATTACHMENTS + 1, {
  storage: memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES + 512 * 1024, files: MAX_ATTACHMENTS + 1 },
});

/** Suporte por chamado — qualquer pessoa da equipe do painel pode abrir e responder. */
@Controller('support')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('status')
  status() {
    return this.support.status();
  }

  @Get('diagnostics')
  diagnostics() {
    return this.support.diagnosticsPreview();
  }

  @Get('tickets')
  list() {
    return this.support.list();
  }

  @Post('tickets')
  @UseInterceptors(uploads)
  create(@Req() req: AuthedRequest, @Body() body: Record<string, unknown>, @UploadedFiles() files?: Express.Multer.File[]) {
    return this.support.create(req.user, body, files);
  }

  @Get('tickets/:id')
  get(@Param('id') id: string) {
    return this.support.get(id);
  }

  @Post('tickets/:id/messages')
  @UseInterceptors(uploads)
  reply(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: { body?: string }, @UploadedFiles() files?: Express.Multer.File[]) {
    return this.support.reply(req.user, id, body.body ?? '', files);
  }

  @Post('tickets/:id/status')
  setStatus(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: { status?: string }) {
    return this.support.setStatus(req.user, id, body.status ?? '');
  }

  @Get('attachments/:id')
  async attachment(@Param('id') id: string, @Res() res: Response) {
    const a = await this.support.attachment(id);
    res.setHeader('Content-Type', a.contentType);
    res.setHeader('Content-Disposition', a.disposition);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.end(a.data);
  }
}

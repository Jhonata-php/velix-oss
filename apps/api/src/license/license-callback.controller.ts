import { Controller, Get, Logger, Query, Res } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { LicenseCheckinService } from './license-checkin.service';
import { LicenseSettingsService, resolveCloudUrl } from './license-settings.service';

/**
 * Etapa final do fluxo "Conectar com Velix Cloud" (ver LicenseController) —
 * o navegador chega aqui vindo do velix-admin, não de uma sessão logada
 * deste painel, então **sem** JwtAuthGuard de propósito. Mesmo padrão de
 * GitHubAppCallbackController: autenticação é o `state` assinado, não sessão.
 */
@Controller('license')
export class LicenseCallbackController {
  private readonly logger = new Logger(LicenseCallbackController.name);

  constructor(
    private readonly checkin: LicenseCheckinService,
    private readonly settings: LicenseSettingsService,
    private readonly jwt: JwtService,
  ) {}

  private settingsUrl(params: Record<string, string>) {
    const base = (process.env.WEB_ORIGIN ?? '').replace(/\/$/, '');
    const query = new URLSearchParams({ tab: 'license', ...params });
    return `${base}/settings?${query.toString()}`;
  }

  @Get('callback')
  async callback(@Query('code') code: string, @Query('state') state: string, @Res() res: Response) {
    try {
      if (!code || !state) throw new Error('Resposta incompleta do Velix Cloud.');

      const payload = await this.jwt.verifyAsync<{ purpose: string; instanceId: string }>(state);
      if (payload.purpose !== 'license-connect' || payload.instanceId !== this.checkin.instanceId) {
        throw new Error('State inválido ou de outra instalação.');
      }

      const cloudUrl = resolveCloudUrl();

      const exchangeRes = await fetch(`${cloudUrl}/api/v1/instances/exchange-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (!exchangeRes.ok) {
        const body = (await exchangeRes.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? `O Velix Cloud recusou a troca do código (HTTP ${exchangeRes.status}).`);
      }
      const { licenseKey } = (await exchangeRes.json()) as { licenseKey: string };
      if (!licenseKey) throw new Error('O Velix Cloud não devolveu uma licença válida.');

      await this.settings.save(cloudUrl, licenseKey);
      return res.redirect(this.settingsUrl({ cloud: 'success' }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao conectar com o Velix Cloud.';
      this.logger.warn(`Conexão com Velix Cloud falhou: ${message}`);
      return res.redirect(this.settingsUrl({ cloud: 'error', message }));
    }
  }
}

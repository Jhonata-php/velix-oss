import { BadRequestException, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MinRole, RolesGuard } from '../auth/roles.guard';
import { LicenseCheckinService } from './license-checkin.service';
import { LicenseSettingsService, resolveCloudUrl } from './license-settings.service';
import { LicenseStateService } from './license-state.service';

interface LicenseConnectState {
  purpose: 'license-connect';
  instanceId: string;
}

@Controller('license')
@UseGuards(JwtAuthGuard, RolesGuard)
export class LicenseController {
  constructor(
    private readonly checkin: LicenseCheckinService,
    private readonly settings: LicenseSettingsService,
    private readonly jwt: JwtService,
    private readonly licenseState: LicenseStateService,
  ) {}

  /**
   * Plano em vigor, uso contra o limite e pra onde mandar quem quer mudar de
   * plano — alimenta "Configurações › Plano e licença" e os avisos.
   */
  @Get('plan')
  async plan() {
    const cloudUrl = resolveCloudUrl();
    return {
      ...this.licenseState.get(),
      usage: await this.licenseState.usage(),
      connected: await this.settings.isConnected(),
      verified: this.licenseState.isVerified(),
      rejectReason: this.licenseState.rejectReason(),
      pricingUrl: `${cloudUrl}/#planos`,
      accountUrl: `${cloudUrl}/conta`,
    };
  }

  @Get('status')
  async status() {
    const { adminUrl } = await this.settings.resolve();
    return {
      instanceId: this.checkin.instanceId,
      connected: await this.settings.isConnected(),
      adminUrl: adminUrl || null,
    };
  }

  /**
   * Etapa 1 do fluxo "Conectar com Velix Cloud" — mesmo padrão do "Conectar
   * com GitHub" (ver GitHubAppService): `state` é um JWT assinado com o
   * mesmo JWT_SECRET do painel, sem tabela nova pra guardar pedido pendente.
   * O navegador segue pro velix-admin com esse state; ele só devolve de
   * volta no callback, sem entender o conteúdo — LicenseCallbackController
   * é quem valida.
   */
  @Post('connect/start')
  @MinRole('operator')
  async connectStart() {
    if (!this.checkin.instanceId) {
      throw new BadRequestException('JWT_SECRET não configurado — não dá pra gerar o identificador desta instalação.');
    }

    const cloudUrl = resolveCloudUrl();
    const webOrigin = (process.env.WEB_ORIGIN ?? '').trim().replace(/\/+$/, '');
    if (!webOrigin) {
      throw new BadRequestException('O endereço público do painel (WEB_ORIGIN) não está configurado.');
    }

    const state = await this.jwt.signAsync(
      { purpose: 'license-connect', instanceId: this.checkin.instanceId } satisfies LicenseConnectState,
      { expiresIn: '15m' },
    );

    const callbackUrl = `${webOrigin}/api/license/callback`;
    const targetUrl = `${cloudUrl}/conectar-instancia?${new URLSearchParams({
      instanceId: this.checkin.instanceId,
      state,
      callbackUrl,
    }).toString()}`;

    return { targetUrl };
  }
}

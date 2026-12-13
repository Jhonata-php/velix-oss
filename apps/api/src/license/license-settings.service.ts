import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const ADMIN_URL_KEY = 'license.adminUrl';
const LICENSE_KEY_KEY = 'license.licenseKey';

/**
 * Central de licenças oficial da Velix — todo Velix "de fábrica"
 * se auto-registra aqui (ver LicenseCheckinService.tryAutoRegister), sem
 * precisar que ninguém digite endereço nenhum. VELIX_CLOUD_URL sobrescreve
 * pra quem roda um velix-admin próprio (fork, self-host, ambiente de teste).
 */
const DEFAULT_CLOUD_URL = 'https://velix.needbr.com';

export function resolveCloudUrl(): string {
  return (process.env.VELIX_CLOUD_URL ?? '').trim().replace(/\/+$/, '') || DEFAULT_CLOUD_URL;
}

/**
 * adminUrl/licenseKey gravados pelo fluxo "Conectar com Velix Cloud"
 * (LicenseController) prevalecem sobre VELIX_ADMIN_URL/VELIX_LICENSE_KEY do
 * .env — assim conectar pelo botão não exige reiniciar o container com
 * variável de ambiente nova, mas quem já configurava via .env (instalação
 * "solta", sem passar pelo botão) continua funcionando sem mudar nada.
 */
@Injectable()
export class LicenseSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(): Promise<{ adminUrl: string; licenseKey: string }> {
    const [adminUrlSetting, licenseKeySetting] = await Promise.all([
      this.prisma.setting.findUnique({ where: { key: ADMIN_URL_KEY } }),
      this.prisma.setting.findUnique({ where: { key: LICENSE_KEY_KEY } }),
    ]);

    const adminUrl = adminUrlSetting?.value || process.env.VELIX_ADMIN_URL?.trim().replace(/\/+$/, '') || '';
    const licenseKey = licenseKeySetting?.value || process.env.VELIX_LICENSE_KEY?.trim() || '';
    return { adminUrl, licenseKey };
  }

  async isConnected(): Promise<boolean> {
    const { adminUrl, licenseKey } = await this.resolve();
    return !!adminUrl && !!licenseKey;
  }

  async save(adminUrl: string, licenseKey: string): Promise<void> {
    const cleanAdminUrl = adminUrl.trim().replace(/\/+$/, '');
    await this.prisma.setting.upsert({
      where: { key: ADMIN_URL_KEY },
      create: { key: ADMIN_URL_KEY, value: cleanAdminUrl },
      update: { value: cleanAdminUrl },
    });
    await this.prisma.setting.upsert({
      where: { key: LICENSE_KEY_KEY },
      create: { key: LICENSE_KEY_KEY, value: licenseKey.trim() },
      update: { value: licenseKey.trim() },
    });
  }
}

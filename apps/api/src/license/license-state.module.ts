import { Global, Module } from '@nestjs/common';
import { LicenseStateService } from './license-state.service';

/**
 * Global pra qualquer serviço com ponto de criação poder perguntar "cabe no
 * plano?" sem importar o LicenseModule inteiro (e sem ciclo de módulos).
 */
@Global()
@Module({
  providers: [LicenseStateService],
  exports: [LicenseStateService],
})
export class LicenseStateModule {}

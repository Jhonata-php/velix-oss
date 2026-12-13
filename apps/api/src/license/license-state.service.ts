import { HttpException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  FREE_STATE,
  type LicenseFeature,
  type LicenseState,
  type LimitKey,
  canAdd,
  cloudPublicKeys,
  featureBlockedBody,
  hasFeature,
  limitBlockedBody,
  parseCachedState,
  verifyLicenseBlock,
} from './license-state.util';

const STATE_KEY = 'license.state';

/**
 * Plano em vigor nesta instalação. Vem do bloco `license` do check-in
 * (LicenseCheckinService.apply), conferido com a chave fixada e guardado em
 * Setting — o cache. Sem resposta do Cloud vale o cache, sem prazo: o painel
 * nunca rebaixa ninguém por falta de sinal, só quando o Cloud responde,
 * assinado, com outro plano.
 *
 * Os serviços chamam assertCanAdd/assertFeature só nos pontos de CRIAÇÃO
 * (servidor, usuário, cluster, destino externo, canal de alerta, conexão
 * MCP). Nada aqui desliga o que já existe.
 */
@Injectable()
export class LicenseStateService implements OnModuleInit {
  private readonly logger = new Logger(LicenseStateService.name);
  private state: LicenseState = FREE_STATE;
  private lastRejectReason: string | null = null;
  /**
   * Rede de segurança da implantação: enquanto esta instalação nunca recebeu
   * uma licença VERIFICADA (cache vazio — chave do Cloud ainda não fixada,
   * instalação sem Cloud), nada é bloqueado. Bloquear sem nunca ter
   * confirmado o plano poderia travar quem paga por causa de configuração.
   */
  private verified = false;

  constructor(private readonly prisma: PrismaService) {}

  /** Mesmo id do LicenseCheckinService (derivado do JWT_SECRET). */
  private readonly instanceId = process.env.JWT_SECRET
    ? createHash('sha256').update(process.env.JWT_SECRET).digest('hex').slice(0, 32)
    : null;

  async onModuleInit() {
    const row = await this.prisma.setting.findUnique({ where: { key: STATE_KEY } }).catch(() => null);
    this.state = parseCachedState(row?.value);
    this.verified = this.state.issuedAt != null;
  }

  get(): LicenseState {
    return this.state;
  }

  /** Já recebeu ao menos uma licença conferida? Sem isso, não bloqueia nada. */
  isVerified(): boolean {
    return this.verified;
  }

  /** Por que o último bloco foi recusado (aparece na tela pra diagnóstico). */
  rejectReason(): string | null {
    return this.lastRejectReason;
  }

  /** Recebe o bloco do check-in. true se o plano mudou. */
  async apply(block: unknown): Promise<boolean> {
    if (block == null || !this.instanceId) return false;
    const result = verifyLicenseBlock(block, { publicKeys: cloudPublicKeys(), instanceId: this.instanceId, lastIssuedAt: this.state.issuedAt });
    if (!result.ok) {
      if (result.reason !== 'licença mais antiga que a guardada' && result.reason !== this.lastRejectReason) {
        this.logger.warn(`Licença do Velix Cloud recusada: ${result.reason}. Mantendo o plano ${this.state.planName}.`);
      }
      this.lastRejectReason = result.reason === 'licença mais antiga que a guardada' ? this.lastRejectReason : result.reason;
      return false;
    }
    this.lastRejectReason = null;
    const changed = result.state.plan !== this.state.plan || result.state.status !== this.state.status;
    this.state = result.state;
    this.verified = true;
    const value = JSON.stringify(result.state);
    await this.prisma.setting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value }, update: { value } });
    if (changed) this.logger.log(`Plano desta instalação: ${result.state.planName} (${result.state.status}).`);
    return changed;
  }

  /** Quanto já existe de cada coisa que tem limite. */
  async usage(): Promise<Record<LimitKey, number>> {
    const [maxServers, maxUsers] = await Promise.all([this.prisma.server.count(), this.prisma.user.count()]);
    return { maxServers, maxUsers };
  }

  async assertCanAdd(limit: LimitKey): Promise<void> {
    if (!this.verified || this.state.limits[limit] == null) return;
    const current = (await this.usage())[limit];
    if (!canAdd(this.state, limit, current)) throw new HttpException(limitBlockedBody(this.state, limit, current), 402);
  }

  assertFeature(feature: LicenseFeature): void {
    if (this.verified && !hasFeature(this.state, feature)) throw new HttpException(featureBlockedBody(this.state, feature), 402);
  }
}

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { VersionService } from '../version/version.service';
import { PushService } from '../push/push.service';
import { CloudReleaseService, ReleaseInfo } from './cloud-release.service';
import { compareSemver } from './semver.util';

export interface UpdateCheckSummary {
  installedVersion: string;
  updateAvailable: boolean;
  release: ReleaseInfo | null;
  error: string | null;
  checkedAt: string;
}

export type TimelineEntry =
  | {
      id: string;
      type: 'update';
      at: string;
      fromVersion: string | null;
      toVersion: string;
      appliedBy: string;
    }
  | {
      id: string;
      type: 'check';
      at: string;
      installedVersion: string;
      latestVersion: string | null;
      updateAvailable: boolean;
      error: string | null;
    };

@Injectable()
export class UpdateService implements OnModuleInit {
  private readonly logger = new Logger(UpdateService.name);
  private checkInFlight: Promise<UpdateCheckSummary> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly version: VersionService,
    private readonly cloud: CloudReleaseService,
    private readonly push: PushService,
  ) {}

  /**
   * A atualização acontece fora do painel (instalador rodando por SSH), então
   * não dá pra registrá-la no momento em que é disparada — mas o start da API
   * com uma versão diferente da última conhecida é o momento exato em que ela
   * terminou, e não tem como acontecer sem que uma troca tenha ocorrido.
   * `VELIX_UPDATED_BY` é gravado no .env pelo install.sh com o usuário que
   * rodou o sudo; se a atualização foi feita por fora dele, fica desconhecido.
   */
  async onModuleInit() {
    const toVersion = this.version.getVersion();
    try {
      const last = await this.prisma.updateEvent.findFirst({ orderBy: { appliedAt: 'desc' } });
      if (last?.toVersion === toVersion) return;

      await this.prisma.updateEvent.create({
        data: {
          fromVersion: last?.toVersion ?? null,
          toVersion,
          appliedBy: process.env.VELIX_UPDATED_BY?.trim() || 'desconhecido',
        },
      });
      this.logger.log(`Versão registrada: ${last?.toVersion ?? 'instalação inicial'} -> ${toVersion}`);
      // Atualização concluída (não a instalação inicial): avisa no celular.
      // Espera um pouco — no boot, licença/Velix Cloud ainda estão subindo.
      if (last?.toVersion) {
        setTimeout(() => {
          this.push
            .sendToAll(
              {
                title: `Velix atualizado para a v${toVersion}`,
                body: `A atualização da v${last.toVersion} terminou e o painel já está no ar.`,
                data: { type: 'update', version: toVersion, url: '/updates' },
              },
              'update',
            )
            .catch((err) => this.logger.warn(`Falha ao avisar a atualização concluída: ${err instanceof Error ? err.message : err}`));
        }, 30_000).unref?.();
      }
    } catch (err) {
      // Nunca derrubar a API por causa do registro de histórico.
      this.logger.warn(`Não foi possível registrar a versão instalada: ${err instanceof Error ? err.message : err}`);
    }
  }

  getCurrent() {
    return this.version.getInfo();
  }

  /**
   * Sem isso, uma release nova só era percebida quando alguém tinha o painel
   * aberto pra disparar a consulta (o cache de 10min do GitHubReleaseService
   * só é renovado por uma chamada de verdade) — sessão fechada = badge de
   * atualização nunca aparece, por mais tempo que passe. Roda a cada 10min,
   * force:true, garantindo que o cache e o histórico (`UpdateCheck`) fiquem
   * frescos mesmo sem ninguém com o painel aberto — de hora em hora (o
   * intervalo original) deixava passar até 1h de defasagem, perceptível
   * demais pra quem publica uma versão e espera ver o aviso aparecer.
   */
  @Cron('*/10 * * * *')
  async scheduledCheck() {
    await this.check({ force: true }).catch((err) =>
      this.logger.warn(`Verificação agendada de atualização falhou: ${err instanceof Error ? err.message : err}`),
    );
  }

  /**
   * O cron de 10min (`scheduledCheck`) e uma chamada manual (`POST
   * /updates/check`) podem cair quase juntos — sem deduplicar, os dois liam
   * o mesmo `previous.latestVersion` antes de qualquer um gravar o próprio
   * `UpdateCheck`, então os dois viam "mudou de versão" e mandavam o push de
   * aviso duplicado. Uma chamada já em andamento é reaproveitada em vez de
   * disparar outra em paralelo.
   */
  async check(opts: { force?: boolean } = {}): Promise<UpdateCheckSummary> {
    if (this.checkInFlight) return this.checkInFlight;
    this.checkInFlight = this.performCheck(opts).finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async performCheck(opts: { force?: boolean } = {}): Promise<UpdateCheckSummary> {
    const installedVersion = this.version.getVersion();
    const result = await this.cloud.getLatestRelease(opts);
    const checkedAt = new Date();

    if (!result.ok) {
      await this.prisma.updateCheck.create({
        data: { installedVersion, updateAvailable: false, error: result.error, checkedAt },
      });
      return { installedVersion, updateAvailable: false, release: null, error: result.error, checkedAt: checkedAt.toISOString() };
    }

    const release = result.release;
    const updateAvailable = !!release && compareSemver(release.version, installedVersion) > 0;

    // Notifica só na TRANSIÇÃO pra uma versão nova — sem isso, cada rodada do
    // cron de 10min (scheduledCheck) mandaria push de novo enquanto a
    // atualização pendente não fosse aplicada.
    if (updateAvailable && release) {
      const previous = await this.prisma.updateCheck.findFirst({ orderBy: { checkedAt: 'desc' } });
      if (previous?.latestVersion !== release.version) {
        this.push
          .sendToAll({
            title: 'Nova atualização do Velix',
            body: `A versão ${release.version} já está disponível.`,
            data: { type: 'update', version: release.version, url: '/updates' },
          }, 'update')
          .catch((err) => this.logger.warn(`Falha ao notificar nova versão: ${err instanceof Error ? err.message : err}`));
      }
    }

    await this.prisma.updateCheck.create({
      data: {
        installedVersion,
        latestVersion: release?.version ?? null,
        updateAvailable,
        releaseUrl: release?.downloadUrl ?? null,
        publishedAt: release?.publishedAt ? new Date(release.publishedAt) : null,
        checkedAt,
      },
    });

    return { installedVersion, updateAvailable, release, error: null, checkedAt: checkedAt.toISOString() };
  }

  /**
   * Histórico de versões publicadas, com a instalada marcada. É o que permite a
   * tela mostrar "o que mudou desde a minha versão" em vez de só a última.
   */
  async releases() {
    const installedVersion = this.version.getVersion();
    const result = await this.cloud.listReleases();

    if (!result.ok) return { installedVersion, error: result.error, releases: [] };

    return {
      installedVersion,
      error: null,
      releases: result.releases.map((r) => ({
        ...r,
        installed: r.version === installedVersion,
        // "newer" é o que a tela usa pra separar o que ainda falta aplicar do
        // que já ficou pra trás — comparar string de versão no frontend daria
        // 1.10.0 < 1.9.0.
        newer: compareSemver(r.version, installedVersion) > 0,
      })),
    };
  }

  /**
   * Linha do tempo única: atualizações aplicadas e verificações, ordenadas
   * juntas. São duas tabelas porque respondem a perguntas diferentes ("quando
   * mudou de versão" x "quando olhamos o GitHub"), mas na tela quem lê quer um
   * histórico só, e as atualizações são a parte que interessa.
   */
  async history(limit = 20) {
    const take = Math.min(Math.max(limit, 1), 100);
    const [events, checks] = await Promise.all([
      this.prisma.updateEvent.findMany({ orderBy: { appliedAt: 'desc' }, take }),
      this.prisma.updateCheck.findMany({ orderBy: { checkedAt: 'desc' }, take }),
    ]);

    const timeline: TimelineEntry[] = [
      ...events.map((e) => ({
        id: e.id,
        type: 'update' as const,
        at: e.appliedAt.toISOString(),
        fromVersion: e.fromVersion,
        toVersion: e.toVersion,
        appliedBy: e.appliedBy,
      })),
      ...checks.map((c) => ({
        id: c.id,
        type: 'check' as const,
        at: c.checkedAt.toISOString(),
        installedVersion: c.installedVersion,
        latestVersion: c.latestVersion,
        updateAvailable: c.updateAvailable,
        error: c.error,
      })),
    ];

    return timeline.sort((a, b) => b.at.localeCompare(a.at)).slice(0, take);
  }
}

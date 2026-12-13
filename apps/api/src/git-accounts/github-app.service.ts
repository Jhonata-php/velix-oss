import { BadGatewayException, BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { encryptCredential, decryptCredential } from '../ssh/crypto.util';
import { buildManifest } from './github-app.util';
import { parseGitHubOwnerRepo } from '../applications/git-source.util';

interface ManifestConversion {
  id: number;
  slug: string;
  client_id: string;
  client_secret: string;
  webhook_secret: string;
  pem: string;
}

interface StoredCredentials {
  clientId: string;
  clientSecret: string;
  privateKeyPem: string;
  webhookSecret: string;
}

interface InstallationTokenResponse {
  token: string;
}

interface GitHubRepo {
  full_name: string;
  private: boolean;
  default_branch: string;
}

interface GitHubBranch {
  name: string;
}

const GITHUB_API = 'https://api.github.com';

/**
 * Conecta uma conta do GitHub sem o usuário precisar gerar um token à mão:
 * o Velix registra um GitHub App novo pra essa conexão (fluxo de manifest —
 * https://docs.github.com/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
 * e depois pede pra instalar esse App nos repositórios desejados. Três
 * passos, cada um uma ida e volta com o navegador do usuário — ver
 * github-app-callback.controller.ts pros dois de retorno.
 *
 * O `state` de cada etapa é um JWT assinado com o mesmo segredo/serviço já
 * usado pro login (`JwtService`/`JWT_SECRET`) — sem tabela nova pra guardar
 * pedidos pendentes, e sem novo segredo pra gerenciar. Curta duração (15min)
 * porque o usuário faz tudo isso numa sessão só, em segundos a minutos.
 */
@Injectable()
export class GitHubAppService {
  private readonly logger = new Logger(GitHubAppService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  private webOrigin(): string {
    const origin = process.env.WEB_ORIGIN;
    if (!origin) {
      throw new BadRequestException('O endereço público do painel (WEB_ORIGIN) não está configurado — conectar com o GitHub precisa dele.');
    }
    return origin;
  }

  /** Etapa 1: monta o manifest + a URL pra onde o navegador deve ser enviado. */
  async startManifest(label: string) {
    const trimmed = label?.trim();
    if (!trimmed) throw new BadRequestException('Dê um nome para identificar esta conta');

    const webOrigin = this.webOrigin();
    const randomSuffix = randomBytes(4).toString('hex');
    const manifest = buildManifest({ label: trimmed, randomSuffix, webOrigin });
    const state = await this.jwt.signAsync({ purpose: 'github-app-create', label: trimmed }, { expiresIn: '15m' });

    return {
      manifest,
      targetUrl: `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`,
    };
  }

  /** Etapa 2 (callback público — ver github-app-callback.controller.ts): o
   * App acabou de ser criado no GitHub. Troca o `code` temporário pelas
   * credenciais reais, salva a conta (ainda sem instalação) e devolve a URL
   * pra instalar o App em repositórios. */
  async handleAppCreated(code: string, state: string) {
    const payload = await this.verifyState(state, 'github-app-create');

    const res = await fetch(`${GITHUB_API}/app-manifests/${encodeURIComponent(code)}/conversions`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      throw new BadGatewayException('O GitHub recusou a criação do App — tente conectar de novo.');
    }
    const data = (await res.json()) as ManifestConversion;

    const credentials: StoredCredentials = {
      clientId: data.client_id,
      clientSecret: data.client_secret,
      privateKeyPem: data.pem,
      webhookSecret: data.webhook_secret,
    };

    const account = await this.prisma.gitAccount.create({
      data: {
        label: payload.label,
        host: 'github.com',
        authMethod: 'github_app',
        githubAppId: String(data.id),
        githubAppSlug: data.slug,
        credentialsEnc: encryptCredential(JSON.stringify(credentials)),
      },
    });

    const installState = await this.jwt.signAsync({ purpose: 'github-app-install', accountId: account.id }, { expiresIn: '15m' });
    return { installUrl: `https://github.com/apps/${data.slug}/installations/new?state=${encodeURIComponent(installState)}` };
  }

  /** Etapa 3 (callback público): o usuário terminou de escolher em quais
   * repositórios instalar o App. Grava o `installationId` — só a partir
   * daqui a conta consegue gerar token pra clonar de verdade. */
  async handleInstalled(installationId: string, state: string) {
    const payload = await this.verifyState(state, 'github-app-install');
    if (!installationId) throw new BadRequestException('installation_id ausente na resposta do GitHub');

    const account = await this.prisma.gitAccount.findUnique({ where: { id: payload.accountId } });
    if (!account) throw new NotFoundException('Conta do GitHub não encontrada — o passo anterior pode ter expirado');

    await this.prisma.gitAccount.update({
      where: { id: account.id },
      data: { installationId },
    });

    await this.autoLinkOrphanedDeployments(account.id).catch((err) =>
      this.logger.warn(`Falha ao vincular implantações órfãs à conta "${account.label}" (${account.id}): ${err instanceof Error ? err.message : err}`),
    );
  }

  /**
   * Vincula sozinho toda implantação Git sem conta associada cujo
   * repositório passou a estar acessível por esta instalação — sem isto,
   * conectar uma conta nova (ex.: pra corrigir um repositório que virou
   * privado sem token nenhum guardado) exigia um segundo passo manual
   * ("Configurar autodeploy" → Associar) que ninguém lembrava de fazer,
   * mesmo já tendo acabado de aprovar o acesso àquele exato repositório no
   * GitHub segundos antes.
   *
   * Só toca implantação SEM conta nenhuma (`gitAccountId: null`) — uma que já
   * usa outra conta não é "órfã", é uma escolha explícita de alguém, e trocar
   * sozinho seria surpreendente. Melhor esforço: uma instalação recém-criada
   * não pode falhar por causa disto.
   */
  private async autoLinkOrphanedDeployments(accountId: string): Promise<void> {
    const repos = await this.listRepositories(accountId);
    if (repos.length === 0) return;
    const accessible = new Set(repos.map((r) => r.fullName.toLowerCase()));

    const orphaned = await this.prisma.projectDeployment.findMany({
      where: { sourceType: 'git', gitAccountId: null, repoUrl: { not: null } },
    });

    for (const deployment of orphaned) {
      const parsed = deployment.repoUrl ? parseGitHubOwnerRepo(deployment.repoUrl) : null;
      if (!parsed) continue;
      const fullName = `${parsed.owner}/${parsed.repo}`.toLowerCase();
      if (!accessible.has(fullName)) continue;

      await this.prisma.projectDeployment.update({ where: { id: deployment.id }, data: { gitAccountId: accountId } });
      this.logger.log(`Implantação ${deployment.id} (${fullName}) vinculada automaticamente à conta recém-instalada.`);
    }
  }

  /**
   * JWT de App (RS256, assinado com a chave privada do App) — autentica
   * como o App em si, não como uma instalação (usado tanto pra trocar por
   * um token de instalação quanto pra `PATCH /app/hook/config`).
   *
   * `this.jwt` (injetado) tem `secret: JWT_SECRET` fixado no módulo, e o
   * JwtService do @nestjs/jwt prioriza `this.options.secret` sobre
   * `options.privateKey` em QUALQUER chamada dessa instância (ver
   * getSecretKey em node_modules/@nestjs/jwt/dist/jwt.service.js) — ou
   * seja, um `signAsync({..., privateKey: ...})` nele silenciosamente
   * assina com o JWT_SECRET do painel em vez da chave do GitHub App, e o
   * `jsonwebtoken` por baixo rejeita na hora ("secretOrPrivateKey must be
   * an asymmetric key when using RS256") — endpoint caía com 500. Uma
   * instância nova, sem `secret` nenhum no options, deixa `privateKey`
   * passar de verdade.
   */
  private buildAppJwt(privateKeyPem: string, githubAppId: string): Promise<string> {
    return new JwtService({}).signAsync(
      {},
      {
        algorithm: 'RS256',
        privateKey: privateKeyPem,
        issuer: githubAppId,
        expiresIn: '10m',
      },
    );
  }

  /**
   * Atualiza a "Webhook URL" de todo App conectado pro domínio atual do
   * painel — chamada no cutover de domínio (ver
   * TraefikService.promotePanelDomain). Sem isto, trocar o domínio do painel
   * deixa o webhook de cada App preso no domínio antigo pra sempre (o GitHub
   * grava essa URL na criação do App via manifest e nunca mais a atualiza
   * sozinho), e todo autodeploy via "Conectar com GitHub" para de receber
   * push silenciosamente — só descobre quem for investigar por que um
   * repositório específico parou de reimplantar sozinho.
   *
   * Melhor esforço por conta: uma instalação revogada ou uma chave
   * corrompida não pode impedir as outras contas de serem corrigidas, nem
   * travar o cutover de domínio em si (a troca do painel já validou DNS/TLS
   * antes de chegar aqui — não vale a pena reverter tudo por causa de um
   * webhook de App que só afeta autodeploy, não o painel estar no ar).
   */
  async updateAllWebhookUrls(webOrigin: string): Promise<void> {
    const accounts = await this.prisma.gitAccount.findMany({
      where: { authMethod: 'github_app', githubAppId: { not: null }, credentialsEnc: { not: null } },
    });
    if (accounts.length === 0) return;

    const base = webOrigin.replace(/\/$/, '');
    const webhookUrl = `${base}/api/webhooks/github-app`;

    for (const account of accounts) {
      try {
        const credentials = JSON.parse(decryptCredential(account.credentialsEnc!)) as StoredCredentials;
        const appJwt = await this.buildAppJwt(credentials.privateKeyPem, account.githubAppId!);

        const res = await fetch(`${GITHUB_API}/app/hook/config`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${appJwt}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: webhookUrl, content_type: 'json' }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          this.logger.warn(`Falha ao atualizar webhook do App "${account.label}" (${account.id}) pra ${webhookUrl}: ${body?.message ?? res.status}`);
          continue;
        }
        this.logger.log(`Webhook do App "${account.label}" (${account.id}) atualizado pra ${webhookUrl}.`);
      } catch (err) {
        this.logger.warn(`Falha ao atualizar webhook do App "${account.label}" (${account.id}): ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  /** Token de instalação de curta duração (~1h, a mesma validade que o
   * GitHub dá) — gerado a cada chamada, nunca guardado: diferente de um PAT,
   * expira rápido, então não faz sentido cifrar e reaproveitar do banco. */
  async resolveInstallationToken(account: { id: string; installationId: string | null; githubAppId: string | null; credentialsEnc: string | null }): Promise<string> {
    if (!account.installationId || !account.githubAppId || !account.credentialsEnc) {
      throw new BadRequestException('Esta conta do GitHub ainda não terminou a instalação — reconecte em Configurações.');
    }
    const credentials = JSON.parse(decryptCredential(account.credentialsEnc)) as StoredCredentials;
    const appJwt = await this.buildAppJwt(credentials.privateKeyPem, account.githubAppId);

    const res = await fetch(`${GITHUB_API}/app/installations/${account.installationId}/access_tokens`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${appJwt}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      throw new BadGatewayException('Falha ao gerar token de acesso do GitHub App — a instalação pode ter sido revogada do lado do GitHub.');
    }
    const data = (await res.json()) as InstallationTokenResponse;
    return data.token;
  }

  /** Repositórios que a instalação enxerga — pra trocar "cole a URL" por
   * "escolha da lista" no assistente de implantar do repositório. */
  async listRepositories(accountId: string): Promise<{ fullName: string; private: boolean; defaultBranch: string }[]> {
    const account = await this.getGitHubAppAccount(accountId);
    const token = await this.resolveInstallationToken(account);

    const res = await fetch(`${GITHUB_API}/installation/repositories?per_page=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new BadGatewayException('Falha ao listar repositórios da instalação do GitHub.');
    const data = (await res.json()) as { repositories: GitHubRepo[] };
    return data.repositories.map((r) => ({ fullName: r.full_name, private: r.private, defaultBranch: r.default_branch }));
  }

  /** Branches de UM repositório dentro da instalação — `owner/repo` já
   * validado no controller (mesmo formato aceito por validateRepoUrl). */
  async listBranches(accountId: string, owner: string, repo: string): Promise<string[]> {
    const account = await this.getGitHubAppAccount(accountId);
    const token = await this.resolveInstallationToken(account);

    const res = await fetch(`${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new BadGatewayException('Falha ao listar branches do repositório.');
    const data = (await res.json()) as GitHubBranch[];
    return data.map((b) => b.name);
  }

  /** Conta dona de uma instalação — é assim que GitHubAppWebhookController
   * descobre de qual conexão um evento veio, já que a URL do webhook é uma
   * só (compartilhada por todas as instalações), diferente do webhook
   * clássico por repositório que tem uma URL com segredo por implantação. */
  async findAccountByInstallation(installationId: string) {
    return this.prisma.gitAccount.findFirst({ where: { installationId, authMethod: 'github_app' } });
  }

  /** Segredo gerado pelo próprio GitHub na criação do App (data.webhook_secret
   * na conversão do manifest) — autentica os eventos entregues no webhook
   * central da instalação, sem precisar de um segredo próprio nosso. */
  async resolveWebhookSecret(account: { credentialsEnc: string | null }): Promise<string | null> {
    if (!account.credentialsEnc) return null;
    const credentials = JSON.parse(decryptCredential(account.credentialsEnc)) as StoredCredentials;
    return credentials.webhookSecret ?? null;
  }

  private async getGitHubAppAccount(accountId: string) {
    const account = await this.prisma.gitAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException('Conta do GitHub não encontrada');
    if (account.authMethod !== 'github_app') {
      throw new BadRequestException('Listar repositórios só está disponível para contas conectadas via "Conectar com GitHub"');
    }
    return account;
  }

  private async verifyState(state: string, expectedPurpose: string): Promise<any> {
    if (!state) throw new UnauthorizedException('Requisição inválida — falta o state');
    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(state);
    } catch {
      throw new UnauthorizedException('Link expirado ou inválido — tente conectar de novo');
    }
    if (payload?.purpose !== expectedPurpose) {
      throw new UnauthorizedException('Requisição inválida');
    }
    return payload;
  }
}

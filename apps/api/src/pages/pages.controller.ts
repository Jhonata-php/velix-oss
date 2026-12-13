import { Controller, Get, Header, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { VELIX_LOGO_BASE64 } from './velix-logo-base64';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Casca HTML comum das páginas de sistema do Velix (fora do ar, manutenção,
 * domínio não cadastrado) — servidas pelo Traefik no lugar do container real
 * (ver traefik.util.ts, `renderSystemPagesConfig`/`renderDynamicRouteToContainer`).
 * Cartão centrado, sem jogo, no estilo das páginas de erro do Easypanel/Coolify.
 * A logo vem embutida em base64 de propósito: estas páginas às vezes SÃO a
 * resposta que o Traefik devolve justamente porque o backend de verdade está
 * fora do ar — uma <img> apontando pra outra rota do mesmo domínio cairia no
 * mesmo 502. */
function shell(opts: {
  title: string;
  badgeLabel: string;
  badgeColor: string;
  heading: string;
  description: string;
  extraScript?: string;
}): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(opts.title)}</title>
<style>
  :root {
    --velix-primary: #6d5dfc;
    --velix-primary-dark: #5b4dd6;
    --bg: #f4f5fb;
    --card-bg: #ffffff;
    --text: #1c1d2e;
    --muted: #6b6d85;
    --border: #e5e6f2;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b0c18;
      --card-bg: #14152b;
      --text: #f2f2fa;
      --muted: #9698b8;
      --border: #262845;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 24px;
  }
  @keyframes velix-fade-in {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }
  .card {
    width: 100%;
    max-width: 420px;
    text-align: center;
    animation: velix-fade-in 0.35s ease-out;
  }
  .logo {
    width: 48px;
    height: 48px;
    border-radius: 12px;
    margin: 0 auto 24px;
    display: block;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    margin-bottom: 20px;
    color: ${opts.badgeColor};
  }
  .badge::before {
    content: "";
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: ${opts.badgeColor};
  }
  h1 {
    font-size: 20px;
    font-weight: 650;
    margin: 0 0 10px;
    letter-spacing: -0.01em;
  }
  p.desc {
    color: var(--muted);
    font-size: 14.5px;
    line-height: 1.6;
    margin: 0;
  }
  .footer {
    margin-top: 32px;
    font-size: 12px;
    color: var(--muted);
  }
  .footer strong { color: var(--velix-primary); font-weight: 600; }
</style>
</head>
<body>
  <div class="card">
    <img class="logo" src="data:image/png;base64,${VELIX_LOGO_BASE64}" alt="Velix" />
    <span class="badge">${escapeHtml(opts.badgeLabel)}</span>
    <h1>${escapeHtml(opts.heading)}</h1>
    <p class="desc">${escapeHtml(opts.description)}</p>
    <div class="footer">Hospedado com <strong>Velix</strong></div>
  </div>
  ${opts.extraScript ?? ''}
</body>
</html>
`;
}

/** Verifica de tempos em tempos se o serviço voltou e recarrega sozinho —
 * só faz sentido na página de "fora do ar" (a de manutenção continuaria
 * "voltando" pra ela mesma até o admin desligar o modo, então não entra lá). */
const AUTO_RETRY_SCRIPT = `
<script>
(function () {
  setInterval(function () {
    fetch(location.href, { method: 'GET', cache: 'no-store' })
      .then(function (r) { if (r.status < 500) location.reload(); })
      .catch(function () {});
  }, 8000);
})();
</script>
`;

@Controller('_velix')
export class PagesController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Servida pelo Traefik (middleware `errors`) quando o container real de um
   * domínio responde 502/503/504 — ver `renderSystemPagesConfig`. O Host
   * chega preservado, mas aqui não precisamos dele: a mensagem é sempre a
   * mesma, não há nada pra personalizar por domínio numa página de "caiu".
   */
  @Get('unavailable')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  unavailable(@Res() res: Response) {
    res.status(200).send(
      shell({
        title: 'Serviço indisponível — Velix',
        badgeLabel: 'Fora do ar',
        badgeColor: '#e2554a',
        heading: 'Serviço temporariamente fora do ar',
        description:
          'O site está passando por uma instabilidade e deve voltar em instantes. Esta página recarrega sozinha assim que o serviço responder.',
        extraScript: AUTO_RETRY_SCRIPT,
      }),
    );
  }

  /**
   * Servida pelo Traefik pra QUALQUER domínio que não casa com nenhum router
   * de domínio real (catch-all `velix-unregistered`, ver renderSystemPagesConfig).
   * É o "404 page not found" do Traefik trocado por uma página do Velix: o DNS
   * aponta pra este servidor mas o domínio nunca foi cadastrado no painel.
   */
  @Get('unregistered')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  unregistered(@Res() res: Response) {
    res.status(404).send(
      shell({
        title: 'Domínio não cadastrado — Velix',
        badgeLabel: 'Domínio não cadastrado',
        badgeColor: '#d69a1f',
        heading: 'Domínio não cadastrado',
        description:
          'Este domínio aponta para um servidor Velix, mas ainda não foi configurado em nenhum painel. Se você é o responsável, adicione-o no painel para publicar o site.',
      }),
    );
  }

  /**
   * Servida pelo Traefik pra TODO request de um domínio com manutenção
   * ligada (via `replacePath`, ver renderDynamicRouteToContainer) — o Host
   * original chega preservado, e é por ele que descobrimos qual domínio (e
   * qual título/descrição customizados) mostrar.
   */
  @Get('maintenance')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async maintenance(@Req() req: Request, @Res() res: Response) {
    const hostname = (req.headers.host ?? '').split(':')[0].trim().toLowerCase();
    const domain = hostname ? await this.prisma.domain.findUnique({ where: { hostname } }) : null;

    const title = domain?.maintenanceTitle?.trim() || 'Em manutenção';
    const description =
      domain?.maintenanceDescription?.trim() || 'Estamos fazendo uma manutenção rápida por aqui. Volte daqui a pouco.';

    res.status(503).send(
      shell({
        title: `${title} — Velix`,
        badgeLabel: 'Manutenção',
        badgeColor: '#d69a1f',
        heading: title,
        description,
      }),
    );
  }
}

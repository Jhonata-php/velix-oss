/**
 * Self-check das funções puras do Traefik — sem framework, roda com:
 *   npx ts-node src/traefik/traefik.util.spec.ts
 * (mesmo estilo do prisma/seed.ts, que também roda via ts-node).
 */
import assert from 'node:assert';
import {
  renderDynamicRoute,
  renderDynamicRouteToContainer,
  renderStaticConfig,
  renderSystemPagesConfig,
  parseTraefikVersion,
  isContainerUp,
  isValidAcmeEmail,
  routerName,
  renderForwardRoute,
  forwardRouteFile,
  upsertEnvVar, explainAcmeLog, traefikNeedsUpgrade, TRAEFIK_IMAGE,
  systemPagesFiles, pagesUpCommand, renderKnownHosts, KNOWN_HOSTS_PATH, SYSTEM_PAGES_DIR } from './traefik.util';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';

// routerName: prefixo "velix-" + id sem hífens (nome válido de router no Traefik)
assert.equal(routerName('a1b2-c3d4-e5'), 'velix-a1b2c3d4e5');

// dynamic route contém hostname, porta e o resolver de TLS
const dyn = renderDynamicRoute({ name: 'velixabc', hostname: 'app.exemplo.com', targetPort: 3001 });
assert.ok(dyn.includes('Host(`app.exemplo.com`)'), 'deve conter a regra de Host');
assert.ok(dyn.includes('http://host.docker.internal:3001'), 'deve apontar pra porta no host');
assert.ok(dyn.includes('certResolver: velix-le'), 'deve usar o resolver velix-le');

// dynamic route pra aplicação: aponta pro nome do container, não pro host
const dynApp = renderDynamicRouteToContainer({ name: 'velixdef', hostname: 'kuma.exemplo.com', containerName: 'meuapp_app', containerPort: 3001 });
assert.ok(dynApp.includes('Host(`kuma.exemplo.com`)'));
assert.ok(dynApp.includes('http://meuapp_app:3001'), 'deve apontar pro nome do container na rede velix-proxy');
assert.ok(!dynApp.includes('host.docker.internal'), 'não deve usar o alvo de porta-no-host pra aplicações');

// static config: HTTP->HTTPS, dashboard/api inseguros desligados, email do ACME
const stat = renderStaticConfig('admin@exemplo.com');
assert.ok(stat.includes('scheme: https'), 'deve redirecionar pra https');
assert.ok(stat.includes('email: admin@exemplo.com'), 'deve conter o email do ACME');
assert.ok(/dashboard:\s*false/.test(stat), 'dashboard deve estar desligado');
assert.ok(/insecure:\s*false/.test(stat), 'api insegura deve estar desligada');
assert.ok(stat.includes('provider: cloudflare'), 'DNS-01 via cloudflare');

// parse de versão
assert.equal(parseTraefikVersion('Version: 3.3.1\nCodename: saintnectaire'), '3.3.1');
assert.equal(parseTraefikVersion('Version:\tv3.3.0'), '3.3.0');
assert.equal(parseTraefikVersion('sem versão aqui'), null);

// status do container
assert.equal(isContainerUp('Up 3 hours'), true);
assert.equal(isContainerUp('Exited (0) 2 minutes ago'), false);
assert.equal(isContainerUp(''), false);

// email de contato ACME: rejeita TLDs não-públicos (bug real que travava toda
// emissão de certificado silenciosamente) e aceita e-mails válidos de verdade
assert.equal(isValidAcmeEmail('admin@velix.local'), false);
assert.equal(isValidAcmeEmail('admin@velix.test'), false);
assert.equal(isValidAcmeEmail('sememail'), false);
assert.equal(isValidAcmeEmail('sem@dominio'), false);
assert.equal(isValidAcmeEmail('admin@meudominio.com'), true);
assert.equal(isValidAcmeEmail('  admin@meudominio.com.br  '), true);

// upsertEnvVar — regressão do SSL quebrado no servidor local: grava
// CF_DNS_API_TOKEN sem tocar em mais nada do .env.
{
  const original = 'POSTGRES_PASSWORD=abc\nJWT_SECRET=def\nWEB_ORIGIN=https://x.com\n';

  // chave nova: aparece no fim, resto idêntico
  const withToken = upsertEnvVar(original, 'CF_DNS_API_TOKEN', 'tok123');
  assert.ok(withToken.includes('CF_DNS_API_TOKEN=tok123'));
  assert.ok(withToken.includes('POSTGRES_PASSWORD=abc'));
  assert.ok(withToken.includes('JWT_SECRET=def'));
  assert.ok(withToken.includes('WEB_ORIGIN=https://x.com'));
  assert.equal((withToken.match(/CF_DNS_API_TOKEN=/g) ?? []).length, 1);

  // chave já existente: substitui no lugar, não duplica, resto continua igual
  const replaced = upsertEnvVar(withToken, 'CF_DNS_API_TOKEN', 'tok456');
  assert.ok(replaced.includes('CF_DNS_API_TOKEN=tok456'));
  assert.ok(!replaced.includes('tok123'));
  assert.equal((replaced.match(/CF_DNS_API_TOKEN=/g) ?? []).length, 1);
  assert.ok(replaced.includes('POSTGRES_PASSWORD=abc'), 'outras variáveis não podem ser afetadas');

  // idempotente: aplicar o mesmo valor de novo não muda nada
  assert.equal(upsertEnvVar(replaced, 'CF_DNS_API_TOKEN', 'tok456'), replaced);

  // arquivo sem \n final continua sem \n final quando só substitui (não anexa)
  const noNewline = 'A=1\nB=2';
  const stillNoNewline = upsertEnvVar(noNewline, 'A', '9');
  assert.equal(stillNoNewline, 'A=9\nB=2');

  // não confunde CF_DNS_API_TOKEN com uma chave que só começa parecido
  const tricky = upsertEnvVar('CF_DNS_API_TOKEN_OLD=x\n', 'CF_DNS_API_TOKEN', 'novo');
  assert.ok(tricky.includes('CF_DNS_API_TOKEN_OLD=x'), 'prefixo parecido não pode ser sobrescrito');
  assert.ok(tricky.includes('CF_DNS_API_TOKEN=novo'));
}

// páginas de sistema: middlewares de erro + catch-all servidos pelo velix-pages (não pelo velix-web, que cai na troca)
const sysPages = renderSystemPagesConfig();
assert.ok(sysPages.includes('errors:'), 'deve usar o middleware nativo de custom error pages');
assert.ok(sysPages.includes('"502-504"'), 'só erros de gateway — 500 de verdade da aplicação passa');
assert.ok(!sysPages.includes('500-599'), 'não pode esconder o 500 das aplicações');
assert.ok(sysPages.includes('/_velix/recovering'), 'deve apontar pra página "Recuperando os serviços"');
assert.ok(sysPages.includes('http://velix-pages:80'), 'fallback aponta pro container estático velix-pages');
assert.ok(sysPages.includes('velix-maintenance-svc') && sysPages.includes('http://velix-web:3000'), 'manutenção continua no velix-web');
const panelMw = sysPages.slice(sysPages.indexOf('    velix-panel-error-fallback:'), sysPages.indexOf('  routers:'));
assert.ok(panelMw.includes('"502"') && panelMw.includes('"504"') && !panelMw.includes('503'), 'painel: sem 503 (a API usa com mensagem própria)');
// catch-all: domínio sem rota aqui (no meio de uma troca) vai pra página, não pro 404 cru
assert.ok(sysPages.includes('HostRegexp(`^.+$`)'), 'router catch-all deve casar qualquer host');
assert.ok(/priority:\s*1\b/.test(sysPages), 'catch-all deve ter a prioridade mais baixa (perde pra qualquer Host real)');
assert.ok(sysPages.includes('tls: {}'), 'catch-all no websecure precisa de TLS (cert default, domínio sem cert próprio)');
assert.ok(yaml.load(sysPages), 'YAML válido');

// arquivos no nó: compose próprio, html, conf do nginx e o dinâmico do Traefik
const pageFiles = systemPagesFiles();
assert.deepEqual(pageFiles.map((f) => f.path), [
  `${SYSTEM_PAGES_DIR}/docker-compose.yml`,
  `${SYSTEM_PAGES_DIR}/html/index.html`,
  `${SYSTEM_PAGES_DIR}/conf/default.conf`,
  '/opt/velix/traefik/dynamic/velix-system-pages.yml',
]);
const pagesCompose = pageFiles[0].content;
assert.ok(pagesCompose.includes('container_name: velix-pages') && pagesCompose.includes('name: velix-pages'), 'projeto e container próprios');
assert.ok(pagesCompose.includes('external: true') && pagesCompose.includes('velix-proxy'), 'na rede do proxy (o Traefik enxerga)');
assert.ok(/image: nginx:\d+\.\d+-alpine/.test(pagesCompose), 'imagem nginx com versão fixa');
const html = pageFiles[1].content;
assert.ok(html.includes('lang="pt-BR"') && html.includes('Recuperando os serviços'), 'página em pt-BR');
assert.ok(html.includes('Este serviço está sendo reiniciado ou trocado de servidor. Volta em instantes.'));
assert.ok(!/(src|href)=["']https?:/.test(html) && !/url\(\s*["']?https?:/.test(html), 'nada externo (sem CDN)');
assert.ok(html.includes('data:image/png;base64,iVBOR'), 'logo embutida');
assert.ok(html.includes('location.hostname'), 'mostra o domínio acessado');
assert.ok(html.includes('location.reload()'), 'recarrega sozinha');
assert.ok(html.includes('prefers-color-scheme: dark'), 'claro e escuro como o painel');
assert.ok(html.includes('__VELIX_MODE__') && html.includes('/_velix/known-hosts.txt'), 'modo trocado pelo nginx + lista do cluster');
assert.ok(Buffer.byteLength(html) < 32_000, 'leve');
const nginxConf = pageFiles[2].content;
assert.ok(nginxConf.includes("sub_filter '__VELIX_MODE__' 'recovering'") && nginxConf.includes("sub_filter '__VELIX_MODE__' 'unregistered'"));
assert.ok(nginxConf.includes('location = /_velix/recovering'), 'casa com o query do middleware');
assert.ok(/error_page 503 \/_velix\/unregistered-page;\s*return 503;/.test(nginxConf), 'catch-all responde 503 (temporário), não 404');
assert.ok(nginxConf.includes('X-Velix-Page'), 'marca a resposta, pra página saber que o serviço ainda não voltou');
assert.equal(pageFiles[3].content, sysPages);
// projeto SEMPRE explícito: herdar COMPOSE_PROJECT_NAME=velix-system fazia o
// --remove-orphans apagar o Traefik e o painel (NS1, atualização pra 1.40.50)
assert.ok(pagesUpCommand().includes(`cd ${SYSTEM_PAGES_DIR} && sudo docker compose -p velix-pages up -d --remove-orphans`), 'sobe o projeto próprio');
assert.ok(pagesUpCommand().indexOf('docker rm -f velix-pages') < pagesUpCommand().indexOf('compose -p velix-pages'), 'container de projeto errado sai antes');
{
  // o mesmo no instalador, que exporta COMPOSE_PROJECT_NAME=velix-system
  const sh = readFileSync(join(__dirname, '../../../../install.sh'), 'utf8');
  const fn = sh.slice(sh.indexOf('start_system_pages() {'), sh.indexOf('\n}\n', sh.indexOf('start_system_pages() {')));
  assert.ok(/docker compose -p velix-pages up -d/.test(fn), 'instalador: projeto próprio');
  assert.ok(!/docker compose up -d/.test(fn), 'instalador: nunca sem -p');
}
assert.ok(pagesUpCommand().includes('nginx -s reload'), 'recarrega o nginx quando a conf muda');

// lista de domínios conhecidos: só hashes, sem duplicar, ignorando caixa
const known = renderKnownHosts(['App.Exemplo.com', 'app.exemplo.com', ' ', 'painel.exemplo.com']);
const knownLines = known.trim().split('\n');
assert.equal(knownLines.length, 2);
assert.ok(knownLines.includes(createHash('sha256').update('app.exemplo.com').digest('hex')));
assert.ok(!known.includes('exemplo'), 'nunca o nome em claro');
assert.ok(KNOWN_HOSTS_PATH.startsWith(`${SYSTEM_PAGES_DIR}/html/_velix/`), 'servido pelo nginx em /_velix/known-hosts.txt');

// install.sh: servidor do painel instala as mesmas páginas e liga o middleware na rota do painel
const installSh = readFileSync(join(__dirname, '..', '..', '..', '..', 'install.sh'), 'utf8');
assert.ok(installSh.includes('traefik.http.routers.velix.middlewares=velix-panel-error-fallback@file'), 'rota do painel com a página de recuperação');
for (const f of ['docker-compose.yml', 'index.html', 'default.conf', 'velix-system-pages.yml']) {
  assert.ok(installSh.includes(`\${src}/${f}`), `install.sh copia ${f}`);
}
assert.ok(installSh.indexOf('install_system_pages\n') < installSh.indexOf('cat >"$OVERRIDE_FILE"'), 'middleware gravado antes da rota que o usa');
assert.ok(installSh.includes('start_system_pages;'), 'install.sh sobe o velix-pages');

// domínio candidato do painel: middleware do painel (sem 503)
const dynPanel = renderDynamicRouteToContainer({ name: 'velix-panel', hostname: 'p.exemplo.com', containerName: 'velix-web', containerPort: 3000, errorPage: 'panel' });
assert.ok(dynPanel.includes('- velix-panel-error-fallback'));

// domínio de aplicação com a página de offline ligada: middleware aplicado ao router real
const dynErr = renderDynamicRouteToContainer({
  name: 'velixerr',
  hostname: 'app.exemplo.com',
  containerName: 'meuapp_app',
  containerPort: 3001,
  errorPage: true,
});
assert.ok(dynErr.includes('velix-error-fallback'), 'deve referenciar o middleware de erro compartilhado');
assert.ok(dynErr.includes('http://meuapp_app:3001'), 'continua apontando pro container real');

// manutenção sem allowlist: só o router de manutenção, sem exceção nenhuma
const dynMaintNoAllow = renderDynamicRouteToContainer({
  name: 'velixmnt',
  hostname: 'app.exemplo.com',
  containerName: 'meuapp_app',
  containerPort: 3001,
  maintenance: { allowedIps: [] },
});
assert.ok(dynMaintNoAllow.includes('velix-maintenance-svc'), 'deve rotear pro serviço de manutenção compartilhado');
assert.ok(dynMaintNoAllow.includes('replacePath'), 'deve forçar o path da página de manutenção');
assert.ok(!dynMaintNoAllow.includes('ClientIP'), 'sem IPs liberados não deve ter router de exceção');

// manutenção com allowlist: dois routers — exceção (IP liberado, prioridade maior) e manutenção (todo o resto)
const dynMaintAllow = renderDynamicRouteToContainer({
  name: 'velixmnt2',
  hostname: 'app.exemplo.com',
  containerName: 'meuapp_app',
  containerPort: 3001,
  maintenance: { allowedIps: ['203.0.113.5', ' 198.51.100.9 '] },
});
assert.ok(dynMaintAllow.includes('ClientIP(`203.0.113.5`, `198.51.100.9`)'), 'IPs liberados viram uma regra ClientIP (aparados de espaços)');
assert.ok(dynMaintAllow.includes('priority: 100') && dynMaintAllow.includes('priority: 1'), 'router de exceção deve ter prioridade maior que o de manutenção');
assert.ok(dynMaintAllow.includes('http://meuapp_app:3001'), 'router de exceção continua apontando pro container real');

// explainAcmeLog: traduz o erro do ACME/Cloudflare pro motivo
assert.equal(explainAcmeLog('time="x" level=info msg="Starting"'), null);
assert.ok(explainAcmeLog('level=error msg="Unable to obtain ACME certificate" error="cloudflare: failed to find zone: Authentication error (10000)"')!.includes('recusou o token'));
assert.ok(explainAcmeLog('level=error error="acme: error: 429 :: rateLimited :: too many certificates"')!.includes('limitou'));
assert.ok(explainAcmeLog('level=error error="cloudflare: could not find zone for x.com"')!.includes('zona'));
assert.ok(explainAcmeLog('level=error error="CF_DNS_API_TOKEN is missing"')!.includes('sem o token'));

assert.equal(traefikNeedsUpgrade('traefik:v3.3'), true, 'v3.3 precisa subir');
assert.equal(traefikNeedsUpgrade(TRAEFIK_IMAGE), false, 'já na atual');
assert.equal(traefikNeedsUpgrade(null), false, 'sem compose próprio: não mexe');


// repasse da origem pro destino numa mudança planejada (SNI e Host do domínio)
{
  const f = renderForwardRoute({ name: 'velix-d1', hostname: 'app.exemplo.com', targetIp: '10.0.0.2' });
  assert.ok(f.includes('velix-d1-fwd:') && f.includes('rule: "Host(`app.exemplo.com`)"'));
  assert.ok(f.includes('url: "https://10.0.0.2"') && f.includes('serverName: "app.exemplo.com"') && f.includes('passHostHeader: true'));
  assert.equal(forwardRouteFile('d1'), 'velix-fwd-d1.yml');
}

console.log('traefik.util self-check OK');

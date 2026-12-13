/**
 * Self-check das funções puras da implantação por repositório — sem framework:
 *   npx ts-node src/applications/git-source.util.spec.ts
 */
import assert from 'node:assert';
import {
  validateRepoUrl,
  validateGitRef,
  validateDockerfilePath,
  cloneUrlWithToken,
  redactToken,
  renderGitCompose,
  setGitComposeHostPort,
  validateEnvKey,
  validateVolumeName,
  validateContainerPath,
  decideRedeployAction,
  parseGitComposeMeta,
  parseGitHubOwnerRepo,
} from './git-source.util';

// --- URL do repositório -----------------------------------------------------

const ok = validateRepoUrl('https://github.com/usuario/projeto');
assert.equal(ok.ok, true);
assert.equal(ok.ok && ok.url, 'https://github.com/usuario/projeto.git');

// sufixo .git e barras extras não mudam o resultado
assert.equal(validateRepoUrl('https://github.com/usuario/projeto.git/').ok, true);

// esquemas perigosos: `ext::` do git executa comando local — é execução remota
// de comando disfarçada de URL
assert.equal(validateRepoUrl('ext::sh -c whoami').ok, false);
assert.equal(validateRepoUrl('file:///etc/passwd').ok, false);
assert.equal(validateRepoUrl('git@github.com:usuario/projeto.git').ok, false);
assert.equal(validateRepoUrl('http://github.com/usuario/projeto').ok, false);

// host fora da lista
assert.equal(validateRepoUrl('https://exemplo.com/usuario/projeto').ok, false);

// credencial embutida na URL tem que ser recusada — o campo certo é o de token
assert.equal(validateRepoUrl('https://user:senha@github.com/a/b').ok, false);

// caminho que não é usuário/projeto
assert.equal(validateRepoUrl('https://github.com/usuario').ok, false);
assert.equal(validateRepoUrl('https://github.com/a/b/c').ok, false);

// --- ref do git -------------------------------------------------------------

assert.equal(validateGitRef('main'), true);
assert.equal(validateGitRef('feature/x-1'), true);
assert.equal(validateGitRef('v1.2.3'), true);
assert.equal(validateGitRef('a1b2c3d'), true);
assert.equal(validateGitRef(''), false);
assert.equal(validateGitRef('main; rm -rf /'), false);
assert.equal(validateGitRef('$(whoami)'), false);
assert.equal(validateGitRef('main branch'), false);
// não pode começar com '-', senão o git trata como flag
assert.equal(validateGitRef('--upload-pack=evil'), false);

// --- caminho do Dockerfile --------------------------------------------------

assert.equal(validateDockerfilePath('Dockerfile'), true);
assert.equal(validateDockerfilePath('docker/prod.Dockerfile'), true);
assert.equal(validateDockerfilePath('/etc/passwd'), false);
assert.equal(validateDockerfilePath('../../../etc/passwd'), false);
assert.equal(validateDockerfilePath('Dockerfile; cat /etc/shadow'), false);

// --- token no clone ---------------------------------------------------------

assert.equal(cloneUrlWithToken('https://github.com/a/b.git'), 'https://github.com/a/b.git');
assert.equal(
  cloneUrlWithToken('https://github.com/a/b.git', 'abc123'),
  'https://x-access-token:abc123@github.com/a/b.git',
);
// token com caracteres que quebrariam o parsing da URL
assert.equal(
  cloneUrlWithToken('https://github.com/a/b.git', 'ab/c@d'),
  'https://x-access-token:ab%2Fc%40d@github.com/a/b.git',
);

// --- redação do token nos logs ----------------------------------------------

assert.equal(redactToken('clonando https://x-access-token:segredo@github.com/a/b', 'segredo'), 'clonando https://x-access-token:***@github.com/a/b');
// a forma codificada também tem que sumir, senão o log vaza o token escapado
assert.ok(!redactToken('url: https://x-access-token:ab%2Fc@github.com', 'ab/c').includes('ab%2Fc'));
assert.equal(redactToken('sem token aqui'), 'sem token aqui');

// --- compose gerado ---------------------------------------------------------

const compose = renderGitCompose({
  slug: 'meuapp',
  serviceName: 'app',
  image: 'velix/meuapp:latest',
  port: 3000,
  env: { NODE_ENV: 'production' },
  volumes: [{ name: 'data', containerPath: '/data' }],
  proxyNetwork: 'velix-proxy',
});

assert.ok(compose.includes('image: velix/meuapp:latest'));
assert.ok(compose.includes('container_name: meuapp_app'));
assert.ok(compose.includes("NODE_ENV: 'production'"));
assert.ok(compose.includes('- meuapp_data:/data'));
assert.ok(compose.includes('external: true'));

// --- replicação: volume top-level vira bind mount no subvolume @live -------
// sem a flag (ou com ela false) o YAML é byte-idêntico ao de hoje
assert.equal(
  renderGitCompose({
    slug: 'meuapp',
    serviceName: 'app',
    image: 'velix/meuapp:latest',
    port: 3000,
    env: { NODE_ENV: 'production' },
    volumes: [{ name: 'data', containerPath: '/data' }],
    proxyNetwork: 'velix-proxy',
    replicationEnabled: false,
  }),
  compose,
);
const gitComposeReplicado = renderGitCompose({
  slug: 'meuapp',
  serviceName: 'app',
  image: 'velix/meuapp:latest',
  port: 3000,
  env: { NODE_ENV: 'production' },
  volumes: [{ name: 'data', containerPath: '/data' }],
  proxyNetwork: 'velix-proxy',
  replicationEnabled: true,
});
assert.ok(gitComposeReplicado.includes('device: /var/lib/velix/repl/@live/meuapp/data'), 'volume aponta pro subvolume @live');
assert.ok(gitComposeReplicado.includes('  meuapp_data:'), 'chave do volume top-level preservada');
assert.ok(gitComposeReplicado.includes('- meuapp_data:/data'), 'mount dentro do serviço inalterado');
assert.ok(!gitComposeReplicado.includes('name: meuapp_data'), 'driver_opts bind não pina name:');
// round-trip continua funcionando (lê refs do serviço + expose, não o bloco top-level)
assert.deepEqual(parseGitComposeMeta(gitComposeReplicado, 'meuapp'), { port: 3000, volumes: [{ name: 'data', containerPath: '/data' }] });

// valor com aspa simples não pode encerrar a string e injetar YAML
const injected = renderGitCompose({
  slug: 'x',
  serviceName: 'app',
  image: 'i',
  port: 80,
  env: { EVIL: "a'\nprivileged: true" },
  volumes: [],
  proxyNetwork: 'n',
});
assert.ok(!/^\s*privileged: true$/m.test(injected), 'valor de env conseguiu injetar chave no compose');

// --- nome de variável de ambiente -------------------------------------------

assert.equal(validateEnvKey('NODE_ENV'), true);
assert.equal(validateEnvKey('_PRIVATE'), true);
assert.equal(validateEnvKey('a1'), true);
assert.equal(validateEnvKey('1NODE'), false); // não pode começar com número
assert.equal(validateEnvKey('NODE-ENV'), false); // hífen não é aceito em shell
assert.equal(validateEnvKey(''), false);
assert.equal(validateEnvKey('NODE ENV'), false);

// --- extrair porta/volumes de volta do compose (round-trip com renderGitCompose) --

const meta = parseGitComposeMeta(compose, 'meuapp');
assert.equal(meta.port, 3000);
assert.deepEqual(meta.volumes, [{ name: 'data', containerPath: '/data' }]);

// sem volumes: lista vazia, não quebra
const noVolumesCompose = renderGitCompose({
  slug: 'x',
  serviceName: 'app',
  image: 'i',
  port: 8080,
  env: {},
  volumes: [],
  proxyNetwork: 'n',
});
assert.deepEqual(parseGitComposeMeta(noVolumesCompose, 'x'), { port: 8080, volumes: [] });

// --- owner/repo do GitHub (webhook clássico + roteamento do GitHub App) -----

assert.deepEqual(parseGitHubOwnerRepo('https://github.com/usuario/projeto.git'), { owner: 'usuario', repo: 'projeto' });
assert.deepEqual(parseGitHubOwnerRepo('https://github.com/usuario/projeto'), { owner: 'usuario', repo: 'projeto' });
assert.equal(parseGitHubOwnerRepo('https://gitlab.com/usuario/projeto'), null);
assert.equal(parseGitHubOwnerRepo('não é uma url'), null);

// --- nome de volume (entra em comando de shell como root na replicação) -----

assert.ok(validateVolumeName('data'));
assert.ok(validateVolumeName('meu-vol_2.0'));
assert.ok(!validateVolumeName(''));
assert.ok(!validateVolumeName('_data'), 'não pode começar com sublinhado');
assert.ok(!validateVolumeName('data; rm -rf /'));
assert.ok(!validateVolumeName('$(id)'));
assert.ok(!validateVolumeName('a b'));
assert.ok(!validateVolumeName('../escapa'));
assert.ok(!validateVolumeName('a'.repeat(64)), 'máximo de 63 caracteres');
assert.ok(validateVolumeName('a'.repeat(63)));

// --- serialização de redeploy por projeto -----------------------------------

assert.equal(decideRedeployAction(false, false, undefined), 'run', 'nada rodando → roda agora');
assert.equal(decideRedeployAction(false, true, undefined), 'run');
assert.equal(decideRedeployAction(true, true, undefined), 'supersede', 'manual com deploy rodando → substitui');
assert.equal(decideRedeployAction(true, true, 'webhook'), 'supersede', 'manual passa na frente de webhook pendente');
assert.equal(decideRedeployAction(true, false, undefined), 'queue', 'webhook com deploy rodando → fila');
assert.equal(decideRedeployAction(true, false, 'webhook'), 'queue', 'webhook substitui webhook pendente');
assert.equal(decideRedeployAction(true, false, 'manual'), 'covered', 'webhook não rebaixa manual pendente');

// --- validateContainerPath (fronteira de shell) ---
for (const ok of ['/app/storage', '/data', '/var/lib/app_1/data-x']) {
  assert.ok(validateContainerPath(ok), `${ok} deveria valer`);
}
for (const bad of ['app/storage', '/', '/a b', '/a:/b', '/a/../b', '/a/$(x)', '', '/a'.repeat(200), '/a//b']) {
  assert.ok(!validateContainerPath(bad), `${bad} deveria ser rejeitado`);
}

// publicar porta no compose Git: UDP ganha sufixo, 'both' vira duas linhas,
// e dá pra trocar de protocolo/despublicar sem perder a porta interna.
{
  const base = compose;
  const udp = setGitComposeHostPort(base, 3000, 5000, 'udp');
  assert.ok(udp.includes('ports:\n      - "5000:3000/udp"'), 'UDP deveria sair com sufixo /udp');
  assert.equal(parseGitComposeMeta(udp, 'meuapp').port, 3000, 'porta interna lida de volta com sufixo /udp');
  const both = setGitComposeHostPort(udp, 3000, 5000, 'both');
  assert.ok(both.includes('ports:\n      - "5000:3000"\n      - "5000:3000/udp"'), 'both = TCP + UDP');
  const tcp = setGitComposeHostPort(both, 3000, 6000, 'tcp');
  assert.ok(tcp.includes('ports:\n      - "6000:3000"\n') && !tcp.includes('/udp'), 'voltar pra TCP remove a linha UDP');
  assert.equal(setGitComposeHostPort(both, 3000, null), base, 'despublicar volta ao expose original');
  // porta interna diferente da do app: expose (Traefik) fica, ports mapeia pra outra
  const other = setGitComposeHostPort(base, 3000, 7000, 'tcp', 9000);
  assert.ok(other.includes('expose:\n      - "3000"\n    ports:\n      - "7000:9000"\n'), 'mapeia pra porta interna escolhida');
  assert.equal(parseGitComposeMeta(other, 'meuapp').port, 3000, 'porta do app continua 3000');
  assert.equal(setGitComposeHostPort(other, 3000, null), base, 'despublicar volta ao original');
  // formato antigo (ports no lugar do expose) é normalizado
  const legacy = base.replace('    expose:\n      - "3000"', '    ports:\n      - "5000:3000"');
  assert.equal(setGitComposeHostPort(legacy, 3000, null), base, 'formato antigo despublica certo');
}

console.log('git-source.util self-check OK');

// rollback: tag por commit e fila tratando rollback como manual
{
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { shaImageTag } = require('./git-deploy.service');
  assert.equal(shaImageTag('velix/loja-web:latest', 'ab12cd34ef567890aa'), 'velix/loja-web:sha-ab12cd34ef56');
  assert.equal(shaImageTag('registry.local:5000/x/y:latest', 'abcdef1234567'), 'registry.local:5000/x/y:sha-abcdef123456');
  assert.equal(decideRedeployAction(true, false, 'rollback'), 'covered');
  console.log('rollback self-check OK');
}

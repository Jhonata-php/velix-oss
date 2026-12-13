/**
 * Self-check do servidor OAuth do MCP — sem framework:
 *   npx ts-node src/mcp/oauth.spec.ts
 * PKCE, código de uso único e expiração, refresh com rotação (e reuso
 * derrubando a conexão), escopo, redirect_uri registrado, metadados.
 */
import assert from 'node:assert';
import { createHash, randomBytes } from 'crypto';
import { ApiTokenService } from './api-token.service';
import { OAuthError, OAuthService } from './oauth.service';
import {
  authorizationServerMetadata,
  isAllowedRedirectUri,
  isOwnResource,
  matchRedirectUri,
  protectedResourceMetadata,
  requestedScope,
  verifyPkce,
} from './oauth.util';

type R = Record<string, any>;

/** Prisma de mentira: só o que o OAuthService usa, com `where` simples (igualdade, null, lt, NOT, none). */
function fakePrisma(users: { id: string; email: string; role: string }[]) {
  const db: Record<string, R[]> = { oAuthClient: [], oAuthCode: [], apiToken: [] };
  const matches = (row: R, where: R = {}, table: string): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return (v as R[]).some((w) => matches(row, w, table));
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('lt' in v) return row[k] < v.lt;
        if ('not' in v) return row[k] != null && row[k] !== v.not; // como no SQL: NULL não passa
        if ('none' in v) {
          const child = k === 'tokens' ? 'apiToken' : 'oAuthCode';
          const fk = k === 'tokens' ? 'oauthClientId' : 'clientId';
          return !db[child].some((c) => c[fk] === row.id);
        }
      }
      return (row[k] ?? null) === v;
    });
  let seq = 0;
  const model = (table: string) => ({
    findUnique: async ({ where, include }: R) => {
      const row = db[table].find((r) => matches(r, where, table));
      if (!row) return null;
      return include?.user ? { ...row, user: users.find((u) => u.id === row.userId) ?? null } : { ...row };
    },
    findFirst: async ({ where }: R) => db[table].find((r) => matches(r, where, table)) ?? null,
    findMany: async ({ where }: R) => db[table].filter((r) => matches(r, where, table)),
    count: async ({ where }: R) => db[table].filter((r) => matches(r, where, table)).length,
    create: async ({ data }: R) => {
      const row = { id: `${table}${++seq}`, createdAt: new Date(), revokedAt: null, usedAt: null, lastUsedAt: null, ...data };
      db[table].push(row);
      return { ...row };
    },
    update: async ({ where, data }: R) => Object.assign(db[table].find((r) => matches(r, where, table))!, data),
    updateMany: async ({ where, data }: R) => {
      const hit = db[table].filter((r) => matches(r, where, table));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
    deleteMany: async ({ where }: R) => {
      const before = db[table].length;
      db[table] = db[table].filter((r) => !matches(r, where, table));
      return { count: before - db[table].length };
    },
  });
  const prisma = {
    oAuthClient: model('oAuthClient'),
    oAuthCode: model('oAuthCode'),
    apiToken: model('apiToken'),
    user: { findUnique: async ({ where }: R) => users.find((u) => u.id === where.id) ?? null },
  };
  return { prisma, db };
}

const events: R[] = [];
const audit = { record: async (e: R) => void events.push(e) };

const ORIGIN = 'https://painel.x.com';
const ana = { sub: 'u1', email: 'ana@x.com', role: 'operator' };
const leo = { sub: 'u2', email: 'leo@x.com', role: 'viewer' };

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function oauthError(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (e: unknown) => e instanceof OAuthError && e.error === code, `esperava ${code}`);
}

(async () => {
  // ---- peças puras ----
  const { verifier, challenge } = pkce();
  assert.ok(verifyPkce(verifier, challenge), 'PKCE S256 confere');
  assert.ok(!verifyPkce(pkce().verifier, challenge), 'outro verifier não confere');
  assert.ok(!verifyPkce(challenge.slice(0, 20), challenge), 'verifier curto demais');
  assert.ok(!verifyPkce(undefined, challenge));

  assert.ok(isAllowedRedirectUri('http://localhost:33418/callback'), 'loopback http (Claude Code)');
  assert.ok(isAllowedRedirectUri('http://127.0.0.1:5555/cb'));
  assert.ok(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback'), 'claude.ai e o app do celular');
  assert.ok(isAllowedRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback'), 'esquema de app (Cursor)');
  assert.ok(!isAllowedRedirectUri('http://evil.com/cb'), 'http fora de loopback');
  assert.ok(!isAllowedRedirectUri('javascript:alert(1)'));
  assert.ok(!isAllowedRedirectUri('data:text/html,x'));
  assert.ok(!isAllowedRedirectUri('https://claude.ai/cb#frag'), 'sem fragmento');

  assert.ok(matchRedirectUri('http://localhost:5000/callback', ['http://localhost:4000/callback']), 'loopback: porta pode mudar');
  assert.ok(!matchRedirectUri('http://localhost:5000/outro', ['http://localhost:4000/callback']), 'loopback: caminho não');
  assert.ok(!matchRedirectUri('https://claude.ai/api/mcp/auth_callback2', ['https://claude.ai/api/mcp/auth_callback']), 'https: exato');

  assert.equal(requestedScope(undefined), 'read');
  assert.equal(requestedScope('read write'), 'write');
  assert.equal(requestedScope('mcp openid'), 'read', 'escopo desconhecido não trava');

  assert.ok(isOwnResource(undefined, ORIGIN));
  assert.ok(isOwnResource(`${ORIGIN}/api/mcp`, ORIGIN));
  assert.ok(!isOwnResource('https://outro.com/api/mcp', ORIGIN), 'token pra outro recurso não');

  const prm = protectedResourceMetadata(ORIGIN);
  assert.equal(prm.resource, `${ORIGIN}/api/mcp`);
  assert.deepEqual(prm.authorization_servers, [ORIGIN]);
  const asm = authorizationServerMetadata(ORIGIN);
  assert.equal(asm.issuer, ORIGIN);
  assert.deepEqual(asm.code_challenge_methods_supported, ['S256'], 'só S256');
  assert.equal(asm.authorization_endpoint, `${ORIGIN}/oauth/authorize`);

  // ---- fluxo completo ----
  const { prisma, db } = fakePrisma([
    { id: 'u1', email: 'ana@x.com', role: 'operator' },
    { id: 'u2', email: 'leo@x.com', role: 'viewer' },
  ]);
  const oauth = new OAuthService(prisma as never, audit as never);
  const tokens = new ApiTokenService(prisma as never, audit as never);

  // registro dinâmico
  await oauthError(oauth.register({ redirect_uris: ['http://evil.com/cb'] }), 'invalid_redirect_uri');
  await oauthError(oauth.register({}), 'invalid_redirect_uri');
  await oauthError(oauth.register({ redirect_uris: ['https://a.com/cb'], grant_types: ['password'] }), 'invalid_client_metadata');
  const REDIRECT = 'http://localhost:33418/callback';
  const client = await oauth.register({ client_name: 'Claude Code (velix)', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' });
  assert.ok(client.client_id.startsWith('vlxc_'));
  assert.ok(!('client_secret' in client), 'cliente público não ganha segredo');

  const params = (extra: R = {}) => ({
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st4te',
    ...extra,
  });

  // checagem do pedido
  assert.equal((await oauth.checkAuthorize(params({ client_id: 'vlxc_nope' }), ORIGIN)).kind, 'fatal', 'cliente desconhecido: erro na tela');
  assert.equal((await oauth.checkAuthorize(params({ redirect_uri: 'http://localhost:1/outro' }), ORIGIN)).kind, 'fatal', 'redirect não registrado: nunca redireciona');
  const noPkce = await oauth.checkAuthorize(params({ code_challenge: undefined }), ORIGIN);
  assert.equal(noPkce.kind, 'redirect', 'sem PKCE volta pro cliente com erro');
  assert.ok(noPkce.kind === 'redirect' && noPkce.redirectTo.includes('error=invalid_request') && noPkce.redirectTo.includes('state=st4te'));
  assert.equal((await oauth.checkAuthorize(params({ code_challenge_method: 'plain' }), ORIGIN)).kind, 'redirect', 'plain recusado');
  assert.equal((await oauth.checkAuthorize(params({ resource: 'https://outro.com/api/mcp' }), ORIGIN)).kind, 'redirect');
  const ok = await oauth.checkAuthorize(params({ scope: 'read write' }), ORIGIN);
  assert.ok(ok.kind === 'ok' && ok.client.name === 'Claude Code (velix)' && ok.scope === 'write');
  assert.ok(ok.kind === 'ok' && ok.redirectLabel === 'este computador (localhost)');

  // decisão
  const denied = await oauth.decide(ana, { ...params(), decision: 'deny' }, ORIGIN);
  assert.ok(denied.redirectTo.startsWith(REDIRECT) && denied.redirectTo.includes('error=access_denied'));
  await oauthError(oauth.decide(leo, { ...params(), decision: 'write' }, ORIGIN), 'access_denied'); // viewer não escolhe ações
  await oauthError(oauth.decide(ana, { ...params(), decision: 'admin' }, ORIGIN), 'invalid_request');

  async function authorize(user: typeof ana, decision: 'read' | 'write', p = pkce()) {
    const { redirectTo } = await oauth.decide(user, { ...params({ code_challenge: p.challenge }), decision }, ORIGIN);
    const url = new URL(redirectTo);
    assert.equal(url.searchParams.get('state'), 'st4te', 'state volta intacto');
    assert.equal(url.searchParams.get('iss'), ORIGIN, 'iss (RFC 9207)');
    return { code: url.searchParams.get('code')!, verifier: p.verifier };
  }

  const a1 = await authorize(ana, 'write');
  assert.ok(!JSON.stringify(db.oAuthCode).includes(a1.code), 'código guardado só como hash');
  const exchange = (code: string, codeVerifier: string, extra: R = {}) =>
    oauth.token({ grant_type: 'authorization_code', client_id: client.client_id, code, code_verifier: codeVerifier, redirect_uri: REDIRECT, ...extra });

  await oauthError(exchange(a1.code, pkce().verifier), 'invalid_grant'); // PKCE errado...
  await oauthError(exchange(a1.code, a1.verifier), 'invalid_grant'); // ...queima o código: uso único

  const a2 = await authorize(ana, 'write');
  await oauthError(exchange(a2.code, a2.verifier, { redirect_uri: 'http://localhost:9/callback' }), 'invalid_grant');
  const a3 = await authorize(ana, 'write');
  await oauthError(exchange(a3.code, a3.verifier, { client_id: 'vlxc_outro' }), 'invalid_client');
  const t1 = await exchange(a3.code, a3.verifier);
  assert.equal(t1.token_type, 'Bearer');
  assert.equal(t1.scope, 'read write');
  assert.equal(t1.expires_in, 3600);
  await oauthError(exchange(a3.code, a3.verifier), 'invalid_grant'); // de novo: já usado

  // código expirado
  const a4 = await authorize(ana, 'read');
  db.oAuthCode.at(-1)!.expiresAt = new Date(Date.now() - 1);
  await oauthError(exchange(a4.code, a4.verifier), 'invalid_grant');

  // o access token é um token de API normal: o mesmo guard/serviço autentica, com o escopo escolhido
  const auth1 = await tokens.authenticate(t1.access_token);
  assert.equal(auth1?.scope, 'write');
  assert.equal(auth1?.tokenName, 'Claude Code (velix)');
  const listed = await tokens.list('u1');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].via, 'oauth', 'aparece na mesma lista, marcada como login');

  // refresh com rotação
  const refresh = (rt: string, id = client.client_id) => oauth.token({ grant_type: 'refresh_token', client_id: id, refresh_token: rt });
  await oauthError(refresh(t1.refresh_token, 'vlxc_outro'), 'invalid_client');
  const t2 = await refresh(t1.refresh_token);
  assert.notEqual(t2.access_token, t1.access_token);
  assert.notEqual(t2.refresh_token, t1.refresh_token);
  assert.equal(t2.scope, 'read write', 'refresh mantém o escopo');
  assert.equal(await tokens.authenticate(t1.access_token), null, 'access antigo morre na rotação');
  assert.ok(await tokens.authenticate(t2.access_token));
  assert.equal(db.apiToken.filter((r) => !r.revokedAt).length, 1, 'continua uma conexão só');

  // reuso do refresh antigo = vazou: derruba a conexão
  await oauthError(refresh(t1.refresh_token), 'invalid_grant');
  assert.equal(await tokens.authenticate(t2.access_token), null, 'reuso revoga o token atual');
  await oauthError(refresh(t2.refresh_token), 'invalid_grant');

  // access expira; refresh vencido não renova
  const a5 = await authorize(ana, 'read');
  const t5 = await exchange(a5.code, a5.verifier);
  assert.equal(t5.scope, 'read');
  const row5 = db.apiToken.find((r) => !r.revokedAt)!;
  row5.expiresAt = new Date(Date.now() - 1);
  assert.equal(await tokens.authenticate(t5.access_token), null, 'access expirado');
  const t6 = await refresh(t5.refresh_token);
  assert.ok(await tokens.authenticate(t6.access_token), 'renovou');
  row5.refreshExpiresAt = new Date(Date.now() - 1);
  await oauthError(refresh(t6.refresh_token), 'invalid_grant');

  // limite de conexões conta tokens manuais também (menos a do próprio app, que vai ser trocada)
  for (let i = 0; i < 20; i++) await tokens.create(leo, { name: `manual ${i}` });
  await oauthError(oauth.decide(leo, { ...params(), decision: 'read' }, ORIGIN), 'access_denied');
  db.apiToken.filter((r) => r.userId === 'u2').forEach((r) => (r.revokedAt = new Date()));

  // logar de novo com o mesmo app substitui a conexão em vez de acumular
  const a7 = await authorize(ana, 'read');
  const t7 = await exchange(a7.code, a7.verifier);
  const a8 = await authorize(ana, 'read');
  const t8 = await exchange(a8.code, a8.verifier);
  assert.equal(await tokens.authenticate(t7.access_token), null);
  assert.ok(await tokens.authenticate(t8.access_token));
  assert.equal(db.apiToken.filter((r) => !r.revokedAt && r.userId === 'u1').length, 1);

  // revogar pela tela (mesma rota dos tokens manuais) derruba access e refresh
  const row8 = db.apiToken.find((r) => !r.revokedAt)!;
  await tokens.revoke(ana, row8.id);
  assert.equal(await tokens.authenticate(t8.access_token), null);
  await oauthError(refresh(t8.refresh_token), 'invalid_grant');

  // revogação pelo cliente (RFC 7009)
  const a9 = await authorize(ana, 'read');
  const t9 = await exchange(a9.code, a9.verifier);
  await oauth.revoke({ client_id: client.client_id, token: t9.refresh_token });
  assert.equal(await tokens.authenticate(t9.access_token), null);

  // cliente confidencial: segredo obrigatório no token
  const conf = await oauth.register({ client_name: 'claude.ai', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'client_secret_post' });
  assert.ok(conf.client_secret);
  const p10 = pkce();
  const { redirectTo } = await oauth.decide(
    ana,
    { client_id: conf.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: p10.challenge, code_challenge_method: 'S256', decision: 'read' },
    ORIGIN,
  );
  const code10 = new URL(redirectTo).searchParams.get('code')!;
  const body10 = { grant_type: 'authorization_code', client_id: conf.client_id, code: code10, code_verifier: p10.verifier, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' };
  await oauthError(oauth.token(body10), 'invalid_client');
  await oauthError(oauth.token({ ...body10, client_secret: 'vlxs_errado' }), 'invalid_client');
  await oauthError(oauth.token({ grant_type: 'authorization_code' }, { id: conf.client_id, secret: 'vlxs_errado' }), 'invalid_client');
  const t10 = await oauth.token({ ...body10, client_id: undefined }, { id: conf.client_id, secret: conf.client_secret! }); // Basic
  assert.ok(t10.access_token);

  // auditoria: a decisão fica registrada, sem segredo nenhum
  assert.ok(events.some((e) => e.event === 'OAUTH_AUTHORIZED' && e.metadata?.clientName === 'Claude Code (velix)'));
  assert.ok(!JSON.stringify(events).includes(t1.access_token));

  console.log('oauth self-check OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

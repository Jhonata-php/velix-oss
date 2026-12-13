/**
 * Self-check do token de API e do guard do MCP — sem framework:
 *   npx ts-node src/mcp/api-token.guard.spec.ts
 */
import assert from 'node:assert';
import { UnauthorizedException } from '@nestjs/common';
import { ApiTokenService } from './api-token.service';
import { ApiTokenGuard, McpRequest } from './api-token.guard';
import { generateApiToken, hashApiToken, isApiTokenFormat } from './api-token.util';

type Row = { id: string; userId: string; name: string; tokenHash: string; prefix: string; scope: string; revokedAt: Date | null; lastUsedAt: Date | null; createdAt: Date };

function fakePrisma(users: { id: string; email: string; role: string }[]) {
  const rows: Row[] = [];
  const prisma = {
    apiToken: {
      count: async ({ where }: { where: { userId: string } }) => rows.filter((r) => r.userId === where.userId && !r.revokedAt).length,
      create: async ({ data }: { data: Omit<Row, 'id' | 'revokedAt' | 'lastUsedAt' | 'createdAt'> }) => {
        const row: Row = { id: `t${rows.length + 1}`, revokedAt: null, lastUsedAt: null, createdAt: new Date(), ...data };
        rows.push(row);
        return row;
      },
      findUnique: async ({ where }: { where: { tokenHash?: string; id?: string } }) => {
        const row = rows.find((r) => (where.id ? r.id === where.id : r.tokenHash === where.tokenHash));
        return row ? { ...row, user: users.find((u) => u.id === row.userId) ?? null } : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(rows.find((r) => r.id === where.id)!, data),
    },
  };
  return { prisma, rows };
}

const events: { event: string; metadata?: Record<string, unknown> }[] = [];
const audit = { record: async (e: { event: string; metadata?: Record<string, unknown> }) => void events.push(e) };

let lastHeaders: Record<string, string> = {};
function ctx(req: Partial<McpRequest>) {
  lastHeaders = {};
  const res = { setHeader: (k: string, v: string) => void (lastHeaders[k] = v) };
  return { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as never;
}

async function rejects(guard: ApiTokenGuard, authorization?: string) {
  try {
    await guard.canActivate(ctx({ protocol: 'https', headers: { host: 'painel.x.com', ...(authorization ? { authorization } : {}) } }));
    return false;
  } catch (err) {
    assert.ok(err instanceof UnauthorizedException);
    // o 401 sempre ensina o caminho do login pelo navegador (OAuth do MCP)
    assert.match(lastHeaders['WWW-Authenticate'] ?? '', /^Bearer .*resource_metadata="https:\/\/painel\.x\.com\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
    return true;
  }
}

(async () => {
  // formato
  const sample = generateApiToken();
  assert.ok(isApiTokenFormat(sample), 'token gerado tem o formato esperado');
  assert.ok(!isApiTokenFormat('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abc'), 'JWT da sessão nunca passa como token de API');
  assert.notEqual(generateApiToken(), generateApiToken());

  const { prisma, rows } = fakePrisma([
    { id: 'u1', email: 'ana@x.com', role: 'operator' },
    { id: 'u2', email: 'leo@x.com', role: 'viewer' },
  ]);
  const service = new ApiTokenService(prisma as never, audit as never);
  const guard = new ApiTokenGuard(service);

  // criação: só o hash fica no banco; o token volta uma vez
  const created = await service.create({ sub: 'u1', email: 'ana@x.com', role: 'operator' }, { name: 'Claude', scope: 'write' });
  assert.ok(isApiTokenFormat(created.token));
  assert.equal(rows[0].tokenHash, hashApiToken(created.token));
  assert.ok(!JSON.stringify(rows).includes(created.token), 'token em claro não é guardado');
  assert.ok(created.token.startsWith(rows[0].prefix));
  assert.equal(events.at(-1)?.event, 'API_TOKEN_CREATED');
  assert.equal(events.at(-1)?.metadata?.tokenName, 'Claude');
  assert.ok(!JSON.stringify(events).includes(created.token), 'token em claro não vai pra auditoria');

  // viewer não cria token com ações; escopo inválido recusado
  await assert.rejects(service.create({ sub: 'u2', email: 'leo@x.com', role: 'viewer' }, { name: 'x', scope: 'write' }));
  await assert.rejects(service.create({ sub: 'u1', email: 'ana@x.com', role: 'operator' }, { name: 'x', scope: 'admin' }));
  await assert.rejects(service.create({ sub: 'u1', email: 'ana@x.com', role: 'operator' }, { name: '  ' }));
  const readOnly = await service.create({ sub: 'u2', email: 'leo@x.com', role: 'viewer' }, { name: 'Codex' });
  assert.equal(readOnly.scope, 'read', 'escopo padrão é leitura');

  // guard: sem header, formato errado, JWT, token desconhecido → 401
  assert.ok(await rejects(guard));
  assert.ok(await rejects(guard, 'Basic abc'));
  assert.ok(await rejects(guard, 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abc'));
  assert.ok(await rejects(guard, `Bearer ${generateApiToken()}`));

  // guard: token válido → identidade em req.mcpAuth (não em req.user)
  const req: Partial<McpRequest> & { user?: unknown } = { headers: { authorization: `Bearer ${created.token}` } };
  assert.equal(await guard.canActivate(ctx(req)), true);
  assert.deepEqual(req.mcpAuth, { tokenId: 't1', tokenName: 'Claude', scope: 'write', userId: 'u1', email: 'ana@x.com', role: 'operator' });
  assert.equal(req.user, undefined, 'não preenche req.user (o HttpAuditInterceptor gravaria cada POST)');
  await new Promise((r) => setImmediate(r));
  assert.ok(rows[0].lastUsedAt, 'marca o último uso');

  // token de OAuth (mesmo formato) expira; o manual não
  const expiring = await service.create({ sub: 'u1', email: 'ana@x.com', role: 'operator' }, { name: 'Via login' });
  const expRow = rows.find((r) => r.tokenHash === hashApiToken(expiring.token)) as Row & { expiresAt?: Date };
  expRow.expiresAt = new Date(Date.now() + 60_000);
  assert.equal(await guard.canActivate(ctx({ headers: { authorization: `Bearer ${expiring.token}` } })), true, 'dentro da validade entra');
  expRow.expiresAt = new Date(Date.now() - 1);
  assert.ok(await rejects(guard, `Bearer ${expiring.token}`), 'expirado não entra');
  assert.match(lastHeaders['WWW-Authenticate'], /error="invalid_token"/, 'expirado pede renovação');

  // revogar: só o dono; depois disso o guard recusa
  await assert.rejects(service.revoke({ sub: 'u2', email: 'leo@x.com' }, 't1'), 'outro usuário não revoga');
  await service.revoke({ sub: 'u1', email: 'ana@x.com' }, 't1');
  assert.equal(events.at(-1)?.event, 'API_TOKEN_REVOKED');
  assert.ok(await rejects(guard, `Bearer ${created.token}`), 'token revogado não entra');

  console.log('api-token.guard self-check OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

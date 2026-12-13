/**
 * Self-check do escopo read/write e da auditoria das ferramentas MCP:
 *   npx ts-node src/mcp/mcp-tool-runner.spec.ts
 */
import assert from 'node:assert';
import { denyReason, McpToolRunner, ToolError } from './mcp-tool-runner';
import type { McpAuth } from './api-token.service';

type Rec = { event: string; userId?: string | null; email?: string | null; metadata?: Record<string, unknown> };

function setup(scope: 'read' | 'write', role = 'operator') {
  const records: Rec[] = [];
  const auth: McpAuth = { tokenId: 'tok1', tokenName: 'Claude no notebook', scope, userId: 'u1', email: 'ana@x.com', role };
  const runner = new McpToolRunner(auth, { record: async (r: Rec) => void records.push(r) } as never, { ip: '10.0.0.1' });
  return { runner, records };
}

(async () => {
  // regras puras
  assert.equal(denyReason({ scope: 'read', role: 'viewer' }, { kind: 'read' }), null, 'leitura passa com qualquer escopo/papel');
  assert.ok(denyReason({ scope: 'read', role: 'admin' }, { kind: 'write' })?.includes('só de leitura'), 'escopo read nunca executa ação, nem de admin');
  assert.equal(denyReason({ scope: 'write', role: 'operator' }, { kind: 'write' }), null);
  assert.ok(denyReason({ scope: 'write', role: 'viewer' }, { kind: 'write' }), 'token write de quem virou viewer não age');
  assert.ok(denyReason({ scope: 'write', role: 'operator' }, { kind: 'write', minRole: 'admin' })?.includes('administradores'));
  assert.equal(denyReason({ scope: 'write', role: 'admin' }, { kind: 'write', minRole: 'admin' }), null);
  assert.ok(denyReason({ scope: 'write', role: 'superuser' }, { kind: 'write' }), 'papel desconhecido vale como viewer');

  // leitura: executa e grava MCP_READ com o nome do token
  {
    const { runner, records } = setup('read');
    const r = await runner.run('list_servers', { kind: 'read' }, { server: 'NS1' }, async () => ({ data: [{ name: 'NS1' }] }));
    assert.ok(!r.isError);
    assert.deepEqual(JSON.parse(r.content[0].text), [{ name: 'NS1' }]);
    assert.equal(records.length, 1);
    assert.equal(records[0].event, 'MCP_READ');
    assert.equal(records[0].userId, 'u1');
    assert.equal(records[0].metadata?.tokenName, 'Claude no notebook');
    assert.equal(records[0].metadata?.tool, 'list_servers');
    assert.deepEqual(records[0].metadata?.args, { server: 'NS1' });
    assert.equal(records[0].metadata?.ok, true);
  }

  // ação com token read: recusada, a função nem roda, e a recusa fica registrada
  {
    const { runner, records } = setup('read');
    let ran = false;
    const r = await runner.run('restart_service', { kind: 'write', title: 'Reiniciou um serviço' }, { project: 'loja', service: 'app' }, async () => {
      ran = true;
      return { data: 'x' };
    });
    assert.equal(ran, false, 'ação não executa sem escopo write');
    assert.equal(r.isError, true);
    assert.equal(records[0].event, 'ACTION');
    assert.equal(records[0].metadata?.denied, true);
    assert.equal(records[0].metadata?.ok, false);
    assert.equal(records[0].metadata?.label, 'Via IA (Claude no notebook): recusado — Reiniciou um serviço');
  }

  // ação com token write: executa e vira ACTION na linha do tempo
  {
    const { runner, records } = setup('write');
    const r = await runner.run('restart_service', { kind: 'write' }, { project: 'loja', service: 'app' }, async () => ({
      data: { ok: true },
      label: 'Reiniciou app em Loja',
      serverId: 's1',
    }));
    assert.ok(!r.isError);
    assert.equal(records[0].event, 'ACTION');
    assert.equal(records[0].metadata?.label, 'Via IA (Claude no notebook): Reiniciou app em Loja');
    assert.equal(records[0].metadata?.via, 'mcp');
    assert.equal(records[0].metadata?.tokenId, 'tok1');
    assert.equal(records[0].metadata?.serverId, 's1');
    assert.equal(records[0].metadata?.ok, true);
    assert.equal(typeof records[0].metadata?.durationMs, 'number');
  }

  // ação de admin com token write de operador: recusada
  {
    const { runner, records } = setup('write', 'operator');
    const r = await runner.run('request_velix_update', { kind: 'write', minRole: 'admin' }, {}, async () => ({ data: 'x' }));
    assert.equal(r.isError, true);
    assert.equal(records[0].metadata?.denied, true);
  }

  // falha: vira resultado de erro pra IA e fica registrada com o motivo
  {
    const { runner, records } = setup('read');
    const r = await runner.run('container_logs', { kind: 'read' }, { lines: 50, project: 'x'.repeat(500) }, async () => {
      throw new ToolError('Projeto "x" não encontrado.');
    });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'Projeto "x" não encontrado.');
    assert.equal(records[0].metadata?.ok, false);
    assert.equal(records[0].metadata?.error, 'Projeto "x" não encontrado.');
    assert.equal((records[0].metadata?.args as Record<string, unknown>).lines, 50);
    assert.equal(((records[0].metadata?.args as Record<string, unknown>).project as string).length, 120, 'argumento longo é cortado');
  }

  // ação que termina depois (deploy em segundo plano) também é registrada
  {
    const { runner, records } = setup('write');
    await runner.recordLater('redeploy_project', 'Redeploy de Loja concluído', true, undefined, 's1');
    assert.equal(records[0].event, 'ACTION');
    assert.equal(records[0].metadata?.label, 'Via IA (Claude no notebook): Redeploy de Loja concluído');
  }

  console.log('mcp-tool-runner self-check OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

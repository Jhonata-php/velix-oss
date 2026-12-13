/** Self-check: npx ts-node src/audit/http-audit.util.spec.ts */
import assert from 'node:assert';
import { httpActionLabel } from './http-audit.util';

assert.equal(httpActionLabel('GET', '/api/applications'), null, 'leitura não entra');
assert.equal(httpActionLabel('POST', '/api/auth/login'), null, 'login já tem evento próprio');
assert.equal(httpActionLabel('POST', '/api/mcp'), null, 'MCP audita por ferramenta, com o nome do token');
assert.equal(httpActionLabel('POST', '/api/api-tokens'), null, 'token tem evento próprio');
assert.equal(httpActionLabel('DELETE', '/api/applications/3f2a9c1e-1111-2222-3333-444455556666'), 'Removeu um projeto');
assert.equal(httpActionLabel('POST', '/api/servers/abc/reboot'), 'Reiniciou um servidor');
assert.equal(httpActionLabel('PATCH', '/api/scheduled-tasks/xyz'), 'Alterou uma tarefa agendada');
assert.ok(httpActionLabel('POST', '/api/qualquer/3f2a9c1e-1111-2222-3333-444455556666/coisa')!.includes('/…'), 'id vira …');
console.log('http-audit.util self-check OK');

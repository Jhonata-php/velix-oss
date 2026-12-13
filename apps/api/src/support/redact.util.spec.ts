/**
 * Self-check do filtro de segredos do diagnóstico de suporte:
 *   npx ts-node src/support/redact.util.spec.ts
 */
import assert from 'node:assert';
import { redactDeep, redactSecrets, tailLogLines } from './redact.util';

const cases: [string, string[], string[]][] = [
  // [entrada, o que NÃO pode sobrar, o que precisa continuar]
  ['DATABASE_URL=postgresql://velix:S3nh4Forte@velix-postgres:5432/velix', ['S3nh4Forte'], ['velix-postgres:5432']],
  ['erro ao conectar em postgres://app:abc123@db/app', ['abc123'], ['postgres://app:', '@db/app']],
  ['GET /api/x Authorization: Bearer abcdefghijklmnop123', ['abcdefghijklmnop123'], ['Bearer']],
  ['token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.c2lnbmF0dXJlLXRlc3Rl ok', ['eyJhbGciOiJIUzI1NiJ9'], [' ok']],
  ['licença vlx_809cfe486022606b3deff17242a77276ffdf89e9d1003e93 recusada', ['809cfe48'], ['recusada']],
  ['git clone https://ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345@github.com/x/y', ['ghp_ABCDEF'], ['github.com/x/y']],
  ['{"password":"hunter22","user":"ana"}', ['hunter22'], ['"user":"ana"']],
  ['JWT_SECRET=muito-secreto-mesmo SMTP_HOST=smtp.x.com', ['muito-secreto-mesmo'], ['SMTP_HOST=smtp.x.com']],
  ['asaas $aact_YTU5YTE0M2M2N2I4MTliNzk0YTI5N2U5MzdjNWZmNDQ6OjAwMDAwMDAwMDAwMDAwNzI1NTk= ok', ['YTU5YTE0'], [' ok']],
  ['aws AKIAIOSFODNN7EXAMPLE', ['AKIAIOSFODNN7EXAMPLE'], ['aws']],
  ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\nfim', ['b3BlbnNzaC1rZXktdjEAAAAA'], ['fim']],
  ['api_key: "sk_live_1234567890abcdef"', ['sk_live_1234567890abcdef'], ['api_key']],
];

for (const [input, gone, kept] of cases) {
  const out = redactSecrets(input);
  for (const g of gone) assert.ok(!out.includes(g), `vazou "${g}" em: ${out}`);
  for (const k of kept) assert.ok(out.includes(k), `perdeu "${k}" em: ${out}`);
}

// Texto comum continua igual.
const plain = '[Nest] 1 - LOG [ServersService] pixel-02: Connection timed out (porta 22)';
assert.strictEqual(redactSecrets(plain), plain);

// Objeto: campo com nome de segredo some inteiro; strings dentro são filtradas.
const deep = redactDeep({
  servers: [{ name: 'ns1', lastSyncError: 'rsync://u:p4ss@ns2/x falhou' }],
  apiToken: 'qualquer-coisa',
  at: new Date(0),
});
assert.strictEqual(deep.apiToken, '[removido]');
assert.ok(!JSON.stringify(deep).includes('p4ss'));
assert.ok(deep.at instanceof Date);

// Log: últimas N linhas, sem cor ANSI, já filtrado.
const log = ['linha 1', '\u001b[32mlinha 2\u001b[39m', '', 'senha=abc', 'linha 4'].join('\n');
assert.strictEqual(tailLogLines(log, 3), 'linha 2\nsenha=[removido]\nlinha 4');

console.log('redact.util: ok');

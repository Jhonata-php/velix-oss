/** Self-check: npx ts-node src/updates/self-update.service.spec.ts */
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'self-update-'));
process.env.VELIX_HOST_DIR = dir;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SelfUpdateService } = require('./self-update.service');
const svc = new SelfUpdateService();
const req = join(dir, '.velix-update-request');

// pedido recém-feito: o host ainda vai pegar
writeFileSync(req, JSON.stringify({ requestedBy: 'eu@x', requestedAt: new Date().toISOString() }));
assert.equal(svc.getStatus().state, 'requested');
assert.ok(existsSync(req));

// pedido parado há 3 min (servidor sem velix-updater): vira erro, sai do disco e fica gravado
const old = new Date(Date.now() - 3 * 60_000);
utimesSync(req, old, old);
const s = svc.getStatus();
assert.equal(s.state, 'error');
assert.ok(s.message.includes('atualizador do Velix não está instalado'), s.message);
assert.equal(s.requestedBy, 'eu@x');
assert.ok(!existsSync(req), 'pedido parado sai do disco');
assert.equal(svc.getStatus().state, 'error', 'continua erro na próxima consulta (lido do status)');
assert.ok(readFileSync(join(dir, '.velix-update-status'), 'utf8').includes('"state":"error"'));

// e dá pra pedir de novo
svc.request('eu@x');
assert.equal(svc.getStatus().state, 'requested');
console.log('self-update.service self-check OK');

/**
 * Self-check das regras puras do Suporte:
 *   npx ts-node src/support/support.util.spec.ts
 */
import assert from 'node:assert';
import { attachmentsFromUploads, isUnread, normalizeSections, parseSectionsField, parseNewTicket, pushTextFor, ticketsToNotify, type CloudTicket } from './support.util';

function throws(fn: () => unknown, msg: RegExp) {
  assert.throws(fn, (e: Error) => msg.test(e.message));
}

// --- parseNewTicket
const ok = parseNewTicket({ subject: '  Site   fora ', category: 'problem', body: ' caiu ', sections: JSON.stringify(['version', 'logs', 'xpto', 'logs']) });
assert.deepStrictEqual(ok, { subject: 'Site fora', body: 'caiu', category: 'problem', priority: 'normal', sections: ['version', 'logs'], attachments: [] });
throws(() => parseNewTicket({ subject: 'x', category: 'problem', body: 'b' }), /assunto/);
throws(() => parseNewTicket({ subject: 'Assunto', category: 'outra', body: 'b' }), /categoria/);
throws(() => parseNewTicket({ subject: 'Assunto', category: 'billing', priority: 'max', body: 'b' }), /Prioridade/);
throws(() => parseNewTicket({ subject: 'Assunto', category: 'billing', body: '  ' }), /Descreva/);

// --- seções
assert.deepStrictEqual(normalizeSections('logs'), []);
assert.deepStrictEqual(normalizeSections(['alerts', 'cluster']), ['alerts', 'cluster']);

// --- seções vindas do formulário
assert.deepStrictEqual(parseSectionsField('não é json'), []);
assert.deepStrictEqual(parseSectionsField(['servers']), ['servers']);

// --- anexos (multipart → base64)
const file = (name: string, bytes: number) => ({ originalname: name, size: bytes, buffer: Buffer.alloc(bytes, 65) });
assert.deepStrictEqual(attachmentsFromUploads([file('a.png', 3)]), [{ filename: 'a.png', data: 'QUFB' }]);
// nome UTF-8 que o multer entrega como latin1
assert.strictEqual(attachmentsFromUploads([file(Buffer.from('relatório.pdf', 'utf8').toString('latin1'), 1)])[0].filename, 'relatório.pdf');
assert.deepStrictEqual(attachmentsFromUploads(undefined), []);
throws(() => attachmentsFromUploads(new Array(7).fill(file('a', 1))), /No máximo/);
throws(() => attachmentsFromUploads([file('grande.png', 8 * 1024 * 1024 + 1)]), /8 MB/);
throws(() => attachmentsFromUploads([file('vazio.png', 0)]), /vazio/);

// --- quem avisar
const base: CloudTicket = {
  id: 't1', number: 7, subject: 'Site fora', category: 'problem', priority: 'high', status: 'answered', requesterName: 'Ana', requesterRef: 'u1',
  createdAt: '2026-10-19T10:00:00Z', updatedAt: '2026-10-19T10:00:00Z', lastMessageAt: '2026-10-19T10:00:00Z',
  teamUpdatedAt: '2026-10-19T11:00:00Z', resolvedAt: null, messageCount: 2, preview: 'Pode mandar o log?',
};
const now = new Date('2026-10-19T11:05:00Z');
const cached = new Map([
  ['t1', { id: 't1', notifiedTeamAt: new Date('2026-10-19T10:30:00Z') }],
  ['t2', { id: 't2', notifiedTeamAt: new Date('2026-10-19T11:00:00Z') }],
  ['t3', { id: 't3', notifiedTeamAt: null }],
]);
const remote: CloudTicket[] = [
  base, // equipe respondeu depois do último aviso → avisa
  { ...base, id: 't2' }, // já avisado
  { ...base, id: 't3', teamUpdatedAt: null }, // equipe nunca mexeu
  { ...base, id: 't4' }, // nunca visto, mudança recente → avisa
  { ...base, id: 't5', teamUpdatedAt: '2026-10-18T09:00:00Z' }, // nunca visto, velho → não
];
assert.deepStrictEqual(ticketsToNotify(remote, cached, now).map((t) => t.id), ['t1', 't4']);

// --- não lido
assert.strictEqual(isUnread(null, null), false);
assert.strictEqual(isUnread('2026-10-19T11:00:00Z', null), true);
assert.strictEqual(isUnread('2026-10-19T11:00:00Z', new Date('2026-10-19T11:01:00Z')), false);

// --- texto do push
assert.deepStrictEqual(pushTextFor(base), { title: 'Suporte respondeu · #7', body: 'Pode mandar o log?' });
assert.strictEqual(pushTextFor({ ...base, status: 'waiting_customer' }).title, 'Suporte precisa de você · #7');
assert.deepStrictEqual(pushTextFor({ ...base, status: 'resolved' }), { title: 'Chamado #7 resolvido', body: 'Site fora' });

console.log('support.util: ok');

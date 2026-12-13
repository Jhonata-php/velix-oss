/** Self-check: npx ts-node src/servers/local-server.service.spec.ts */
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'velix-local-'));
writeFileSync(join(dir, '.velix-local-key'), 'CHAVE');
writeFileSync(join(dir, '.env'), 'JWT_SECRET=x\nVELIX_LOCAL_SERVER=true\nVELIX_LOCAL_SERVER_ID=\n');
process.env.VELIX_CREDENTIAL_SECRET = '0123456789abcdef0123456789abcdef';
process.env.VELIX_LOCAL_SERVER = 'true';
process.env.VELIX_LOCAL_KEY_FILE = join(dir, '.velix-local-key');
process.env.VELIX_HOST_DIR = dir;
process.env.VELIX_LOCAL_PUBLIC_IP = '157.151.9.80';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { LocalServerService } = require('./local-server.service');

function fakePrisma(rows: any[]) {
  const updates: { id: string; data: any }[] = [];
  return {
    updates,
    server: {
      findMany: async () => rows,
      findFirst: async ({ where }: any) => rows.find((r) => r.isLocal === where.isLocal) ?? null,
      update: async ({ where, data }: any) => {
        updates.push({ id: where.id, data });
        Object.assign(rows.find((r) => r.id === where.id), data);
        return rows.find((r) => r.id === where.id);
      },
      create: async ({ data }: any) => {
        const row = { id: 'novo', ...data };
        rows.push(row);
        return row;
      },
    },
  };
}

(async () => {
  // 1) Sem id no .env: caminho antigo + grava o id no .env
  delete process.env.VELIX_LOCAL_SERVER_ID;
  let p = fakePrisma([{ id: 'ns1', isLocal: true, hostname: 'host.docker.internal', publicIp: '163.176.72.46' }]);
  await new LocalServerService(p as any).onModuleInit();
  assert.equal(p.updates[0].id, 'ns1');
  const env = readFileSync(join(dir, '.env'), 'utf8');
  assert.match(env, /^VELIX_LOCAL_SERVER_ID=ns1$/m, 'preenche a linha vazia que o instalador gravou');
  assert.equal(env.match(/VELIX_LOCAL_SERVER_ID=/g)!.length, 1, 'sem linha duplicada');

  // 2) Painel subiu no NS2: NS2 vira local, NS1 vai pro IP público
  process.env.VELIX_LOCAL_SERVER_ID = 'ns2';
  p = fakePrisma([
    { id: 'ns1', isLocal: true, hostname: 'host.docker.internal', publicIp: '163.176.72.46' },
    { id: 'ns2', isLocal: false, hostname: '157.151.9.80', publicIp: '157.151.9.80' },
  ]);
  await new LocalServerService(p as any).onModuleInit();
  const ns1 = p.updates.find((u) => u.id === 'ns1')!;
  const ns2 = p.updates.find((u) => u.id === 'ns2')!;
  assert.deepEqual(ns1.data, { isLocal: false, hostname: '163.176.72.46' });
  assert.equal(ns2.data.isLocal, true);
  assert.equal(ns2.data.hostname, 'host.docker.internal');

  // 3) Id que não existe no banco: não mexe em nada
  process.env.VELIX_LOCAL_SERVER_ID = 'fantasma';
  p = fakePrisma([{ id: 'ns1', isLocal: true, hostname: 'host.docker.internal', publicIp: '163.176.72.46' }]);
  await new LocalServerService(p as any).onModuleInit();
  assert.equal(p.updates.length, 0, 'id desconhecido não regrava ninguém');
  console.log('local-server.service self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

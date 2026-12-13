/** Self-check de "tornar este o servidor do painel": npx ts-node src/replication/panel-adopt.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adoptPanelCommand } from './panel-standby.util';
import { NodeAgentService } from './node-agent.service';

// comando de verdade, com sudo falso e pastas temporárias no lugar de /opt/velix etc.
{
  const t = mkdtempSync(join(tmpdir(), 'adopt-'));
  const root = join(t, 'velix'), node = join(t, 'node'), mount = join(t, 'repl');
  for (const d of [join(t, 'bin'), root, join(node, 'taken'), join(node, 'apps'), join(node, 'routes', 'velix-system'), join(node, 'apps-x'), mount]) mkdirSync(d, { recursive: true });
  writeFileSync(join(t, 'bin', 'sudo'), '#!/bin/bash\nexec "$@"\n');
  chmodSync(join(t, 'bin', 'sudo'), 0o755);
  writeFileSync(join(root, '.env'), 'A=1\nVELIX_PANEL_STANDBY=true\nVELIX_LOCAL_NAME=WC-02\n');
  for (const f of [join(node, 'taken', 'velix-system'), join(node, 'taken', 'wchat'), join(node, 'apps', 'velix-system.env'), join(node, 'apps', 'velix-system.dns'), join(node, 'apps', 'wchat.env'), join(root, '.panel-ready'), join(mount, '.fenced-velix-postgres')]) writeFileSync(f, 'x');
  const run = () => execFileSync('bash', ['-c', adoptPanelCommand({ panelRoot: root, nodeDir: node, mount })], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } });
  run();
  const env = readFileSync(join(root, '.env'), 'utf8');
  assert.ok(env.includes('VELIX_PANEL_STANDBY=false') && !env.includes('=true') && env.includes('VELIX_LOCAL_NAME=WC-02'), env);
  assert.ok(!existsSync(join(node, 'taken', 'velix-system')) && existsSync(join(node, 'taken', 'wchat')), 'só o painel sai de "assumido"');
  assert.ok(!existsSync(join(node, 'apps', 'velix-system.env')) && !existsSync(join(node, 'routes', 'velix-system')) && existsSync(join(node, 'apps', 'wchat.env')));
  assert.ok(!existsSync(join(root, '.panel-ready')), 'este nó não é mais reserva do painel');
  assert.ok(existsSync(join(mount, '.own-velix-postgres')) && !existsSync(join(mount, '.fenced-velix-postgres')), 'banco do painel é deste nó');
  run(); // de novo não quebra
  writeFileSync(join(root, '.env'), 'A=1\n');
  run();
  assert.ok(readFileSync(join(root, '.env'), 'utf8').includes('VELIX_PANEL_STANDBY=false'), 'sem a linha: acrescenta');
}

// serviço: só com o painel no reserva e a origem fora do cadastro
async function adopt(o: { standby: boolean; originExists: boolean; originInstalled?: boolean; ok?: boolean }) {
  process.env.VELIX_PANEL_STANDBY = o.standby ? 'true' : 'false';
  const updates: any[] = [];
  const cmds: string[] = [];
  const prisma: any = {
    clusterEvent: { findFirst: async () => ({ id: 'e1', fromServerId: 'velho', toServerId: 'wc02' }), update: async ({ data }: any) => updates.push(data) },
    server: {
      findUnique: async ({ where }: any) => (where.id === 'wc01' ? { id: 'wc01', name: 'WC-01' } : o.originExists ? { id: 'velho', name: 'WC-01' } : null),
      findFirst: async () => ({ id: 'wc02', name: 'WC-02' }),
    },
    serverMirror: { findUnique: async () => ({ targetServerId: 'wc01' }) },
  };
  const ssh: any = {
    runCommand: async (_o: any, c: string) => {
      if (c.includes('docker-compose.yml')) return { ok: true, stdout: o.originInstalled ? 'sim' : 'nao', stderr: '' };
      cmds.push(c);
      return { ok: o.ok ?? true, stdout: '', stderr: 'falhou' };
    },
  };
  const svc = new NodeAgentService(prisma, ssh, {} as any);
  (svc as any).opts = () => ({});
  return { r: await svc.adoptPanelHome(), updates, cmds };
}

(async () => {
  let x = await adopt({ standby: true, originExists: false });
  assert.deepEqual(x.r, { ok: true });
  assert.equal(x.updates[0].detail, 'adotado');
  assert.ok(x.updates[0].failedBackAt instanceof Date);
  assert.ok(x.cmds[0].includes('VELIX_PANEL_STANDBY=false') && x.cmds.at(-1)!.includes('--force-recreate api web'), 'muda o .env antes e reinicia depois');
  assert.ok(x.cmds.some((c) => c.includes('rm -f') && c.includes('.own-velix-postgres')), 'o outro nó deixa de ser dono do banco do painel');

  x = await adopt({ standby: true, originExists: true, originInstalled: false });
  assert.equal(x.r.ok, true, 'servidor novo no lugar da origem (sem o painel): adota');

  x = await adopt({ standby: true, originExists: true, originInstalled: true });
  assert.equal(x.r.ok, false, 'origem com o painel instalado: devolve ou mantém, não adota');
  assert.equal(x.cmds.length, 0);

  x = await adopt({ standby: false, originExists: false });
  assert.equal(x.r.ok, false, 'fora do reserva não há o que adotar');

  x = await adopt({ standby: true, originExists: false, ok: false });
  assert.equal(x.r.ok, false);
  assert.equal(x.updates.length, 0, 'comando falhou: a queda continua aberta e o painel não reinicia');
  assert.equal(x.cmds.length, 1);
  console.log('panel-adopt ok');
})();

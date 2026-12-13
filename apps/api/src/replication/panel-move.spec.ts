/** Self-check da mudança planejada do painel (vigia de verdade, docker/ssh falsos): npx ts-node src/replication/panel-move.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderNodeAgent } from './node-agent.template';
import { NodeAgentService } from './node-agent.service';

type Peer = { installed?: boolean; result?: 'ok' | 'falha' | 'nada'; cycleFails?: boolean };

function setup(peer: Peer = {}) {
  const t = mkdtempSync(join(tmpdir(), 'move-'));
  for (const d of ['bin', 'mount', 'node/apps', 'node/inbox', 'node/routes/velix-system', 'opt/velix/traefik/dynamic', 'opt/velix/apps']) mkdirSync(join(t, d), { recursive: true });
  writeFileSync(join(t, 'node.env'), `NODE_NAME='WC-02'\nNODE_IP='2.2.2.2'\nPEER_NAME='WC-01'\nPEER_HOST='127.0.0.1'\nPEER_IP='1.1.1.1'\nPEER_PORT='1'\nPEER_USER='x'\nMODE='auto'\nAFTER_SEC='30'\nSWITCH_DNS='1'\nCF_TOKEN=''\nPUSH_URL=''\nPUSH_KEY=''\n`);
  writeFileSync(join(t, 'opt/velix/.env'), 'A=1\nVELIX_PANEL_STANDBY=false\n');
  writeFileSync(join(t, 'opt/velix/docker-compose.yml'), 'services: {}\n');
  writeFileSync(join(t, 'opt/velix/traefik/dynamic/velix-panel.yml'), 'x');
  writeFileSync(join(t, 'node/routes/velix-system/velix-panel.yml'), 'rota');
  writeFileSync(join(t, 'mount/.own-velix-postgres'), '');
  // outro nó: painel-assumir anota; painel-status muda depois dele (ou nunca, com "nada")
  const after = peer.result === 'nada' ? 'ok 100' : `${peer.result ?? 'ok'} 200`;
  writeFileSync(
    join(t, 'bin', 'ssh'),
    `#!/bin/bash\necho "$*" >> ${t}/ssh.calls\ncase "$*" in\n  *painel-instalado) echo ${peer.installed === false ? 'nao' : 'sim'};;\n  *painel-assumir) touch ${t}/assumir; echo ok;;\n  *painel-status) if [ -e ${t}/assumir ]; then echo "${after}"; else echo "ok 100"; fi;;\n  *status) echo "VELIX_NODE ok taken=";;\n  *) echo ok;;\nesac\n`,
  );
  writeFileSync(join(t, 'bin', 'systemctl'), `#!/bin/bash\necho "$*" >> ${t}/systemctl.calls\n${peer.cycleFails ? 'case "$*" in "start velix-repl.service") exit 1;; esac\n' : ''}exit 0\n`);
  writeFileSync(join(t, 'bin', 'docker'), `#!/bin/bash\necho "$*" >> ${t}/docker.calls\nexit 0\n`);
  writeFileSync(join(t, 'bin', 'sleep'), '#!/bin/bash\nexit 0\n');
  // sed -i do GNU (servidores) no sed do macOS
  writeFileSync(join(t, 'bin', 'sed'), `#!/bin/bash\nif [ "$1" = "-i" ] && [ "$(uname)" = Darwin ]; then shift; exec /usr/bin/sed -i '' "$@"; fi\nexec /usr/bin/sed "$@"\n`);
  for (const f of ['ssh', 'systemctl', 'docker', 'sleep', 'sed']) chmodSync(join(t, 'bin', f), 0o755);
  const script = renderNodeAgent()
    .replace(/\/etc\/velix\/node\.env/g, join(t, 'node.env'))
    .replace(/\/var\/lib\/velix\/node/g, join(t, 'node'))
    .replace(/\/var\/lib\/velix\/repl/g, join(t, 'mount'))
    .replace(/\/opt\/velix/g, join(t, 'opt/velix'))
    .replace(/flock -w 120 8 \|\| exit 0/, 'true');
  writeFileSync(join(t, 'agent.sh'), script);
  const run = (cmd: string) => {
    try {
      execFileSync('bash', [join(t, 'agent.sh'), cmd], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` }, stdio: 'pipe' });
      return 0;
    } catch (e: any) {
      return e.status as number;
    }
  };
  const read = (p: string) => (existsSync(join(t, p)) ? readFileSync(join(t, p), 'utf8') : '');
  const has = (p: string) => existsSync(join(t, p));
  return { t, run, read, has };
}

// deu certo: parou aqui, cópia final, o outro subiu → este vira o reserva
{
  const s = setup();
  assert.equal(s.run('mover-painel'), 0, s.read('node/agent.log'));
  const d = s.read('docker.calls');
  assert.ok(d.includes('compose -p velix-system stop web api') && d.includes('compose -p velix-system stop postgres'), 'para o painel aqui');
  assert.ok(!d.includes('up -d'), 'não religa aqui');
  assert.ok(s.read('systemctl.calls').includes('start velix-repl.service'), 'manda a última cópia do banco');
  assert.ok(s.read('ssh.calls').includes('painel-assumir'));
  assert.ok(!s.has('mount/.own-velix-postgres') && s.has('mount/.fenced-velix-postgres'), 'banco do painel deixa de ser deste nó');
  assert.ok(s.read('opt/velix/.env').includes('VELIX_PANEL_STANDBY=true'), 'este nó vira o reserva');
  assert.ok(!s.has('opt/velix/traefik/dynamic/velix-panel.yml'), 'rota do painel sai daqui');
  assert.ok(s.read('node/timeline.jsonl').includes('panel-move-done'));
}

// o outro falhou ao subir: religa aqui, nada muda
for (const result of ['falha', 'nada'] as const) {
  const s = setup({ result });
  assert.equal(s.run('mover-painel'), 1);
  assert.ok(s.read('docker.calls').includes('compose -p velix-system up -d postgres api web'), `${result}: religa aqui`);
  assert.ok(s.has('mount/.own-velix-postgres') && !s.has('mount/.fenced-velix-postgres'), `${result}: banco continua deste nó`);
  assert.ok(s.read('opt/velix/.env').includes('VELIX_PANEL_STANDBY=false'), `${result}: continua a casa do painel`);
  assert.ok(s.read('node/timeline.jsonl').includes('panel-move-fail'));
}

// cópia final falhou: nem pede pro outro subir
{
  const s = setup({ cycleFails: true });
  assert.equal(s.run('mover-painel'), 1);
  assert.ok(!s.read('ssh.calls').includes('painel-assumir'), 'sem a última cópia não manda subir lá');
  assert.ok(s.read('docker.calls').includes('up -d postgres api web') && s.has('mount/.own-velix-postgres'));
}

// outro sem o painel instalado: nem para
{
  const s = setup({ installed: false });
  assert.equal(s.run('mover-painel'), 1);
  assert.equal(s.read('docker.calls'), '', 'não mexe no painel daqui');
}

// painel aqui por queda: mover não vale (é a devolução)
{
  const s = setup();
  mkdirSync(join(s.t, 'node/taken'), { recursive: true });
  writeFileSync(join(s.t, 'node/taken/velix-system'), '');
  assert.equal(s.run('mover-painel'), 1);
  assert.equal(s.read('docker.calls'), '');
}

// lado que recebe (reserva): sai do modo reserva, rota, sobe, conta pro outro e esquece o manifesto
{
  const s = setup();
  writeFileSync(join(s.t, 'opt/velix/.env'), 'A=1\nVELIX_PANEL_STANDBY=true\n');
  writeFileSync(join(s.t, 'node/apps/velix-system.env'), "OWNER='WC-01'\n");
  writeFileSync(join(s.t, 'node/inbox/painel-assumir'), '');
  require('node:fs').unlinkSync(join(s.t, 'mount/.own-velix-postgres'));
  require('node:fs').unlinkSync(join(s.t, 'opt/velix/traefik/dynamic/velix-panel.yml'));
  s.run('check');
  assert.ok(s.read('docker.calls').includes('compose -p velix-system up -d postgres api web'), s.read('node/agent.log'));
  assert.ok(s.read('opt/velix/.env').includes('VELIX_PANEL_STANDBY=false'), 'vira a casa do painel');
  assert.ok(s.has('opt/velix/traefik/dynamic/velix-panel.yml'), 'rota do painel aqui');
  assert.ok(s.has('mount/.own-velix-postgres'));
  assert.ok(s.read('node/painel-status').startsWith('ok '), 'o outro vê que subiu');
  assert.ok(!s.has('node/apps/velix-system.env'), 'não "assume" o painel que já é daqui');
}

// API: só com tudo certo; quem executa é o vigia daqui
async function move(o: { standby?: boolean; openEvent?: boolean; syncAgoSec?: number; ready?: boolean; peerInstalled?: boolean; install?: 'reserva' | 'completa' } = {}) {
  process.env.VELIX_PANEL_STANDBY = o.standby ? 'true' : 'false';
  const cmds: string[] = [];
  const events: any[] = [];
  const prisma: any = {
    clusterEvent: { findFirst: async () => (o.openEvent ? { id: 'e' } : null), create: async ({ data }: any) => events.push(data) },
    server: { findFirst: async () => ({ id: 'wc02', name: 'WC-02' }), findUnique: async () => ({ id: 'wc01', name: 'WC-01' }) },
    serverMirror: { findUnique: async () => ({ targetServerId: 'wc01', promotedAt: null, lastSyncError: null, lastSyncAt: new Date(Date.now() - (o.syncAgoSec ?? 30) * 1000), snapshotIntervalSec: 60 }) },
  };
  const ssh: any = {
    runCommand: async (_o: any, c: string) => {
      cmds.push(c);
      if (c.includes('docker-compose.yml')) return { ok: true, stdout: o.peerInstalled === false ? 'nao' : 'sim' };
      if (c.includes('painel reserva do cluster')) return { ok: true, stdout: o.install ?? 'reserva' };
      return { ok: true, stdout: '' };
    },
  };
  const standby: any = { status: async () => ({ ready: o.ready ?? true, peer: 'WC-01' }) };
  const svc = new NodeAgentService(prisma, ssh, {} as any, undefined, undefined, undefined, standby);
  (svc as any).opts = () => ({});
  return { r: await svc.movePanel(), cmds, events };
}

(async () => {
  let x = await move();
  assert.deepEqual(x.r, { ok: true, to: 'WC-01' });
  assert.ok(x.cmds.at(-1)!.includes('mover-painel'), 'dispara o vigia daqui');
  assert.equal(x.events[0].appName, 'Painel do Velix');
  assert.ok(x.cmds.some((c) => c.includes('rm -f') && c.includes('.own-velix-postgres')), 'tira marca de dono que sobrou lá');
  for (const [o, why] of [
    [{ standby: true }, 'no reserva por queda'],
    [{ openEvent: true }, 'queda em aberto'],
    [{ syncAgoSec: 3600 }, 'cópia atrasada'],
    [{ ready: false }, 'reserva não pronto'],
    [{ peerInstalled: false }, 'outro sem o painel'],
    [{ install: 'completa' }, 'instalação completa não sai'],
  ] as const) {
    x = await move(o as any);
    assert.equal(x.r.ok, false, why);
    assert.ok(!x.cmds.some((c) => c.includes('mover-painel')), `${why}: não dispara`);
  }
  console.log('panel-move ok');
})();

/** Self-check do TimeMachineService com SSH e banco falsos: npx ts-node src/replication/time-machine.service.spec.ts */
import assert from 'node:assert';
process.env.VELIX_CREDENTIAL_SECRET = '0123456789abcdef0123456789abcdef';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TimeMachineService } = require('./time-machine.service');

const LIVE = '/var/lib/velix/repl/@live';
const NS1 = { id: 'ns1', name: 'NS1' };
const NS2 = { id: 'ns2', name: 'NS2' };
const inspect = JSON.stringify([
  { Config: { Image: 'postgres:16', Env: ['POSTGRES_PASSWORD=x'], Cmd: ['postgres'] }, Mounts: [{ Type: 'bind', Source: `${LIVE}/loja/pgdata`, Destination: '/var/lib/postgresql/data' }] },
]);

function setup(opts: { probeOk?: boolean; dies?: boolean; restoreLog?: string[]; noRecv?: boolean } = {}) {
  const cmds: { host: string; c: string }[] = [];
  const writes: string[] = [];
  const checks: any[] = [];
  let restorePolls = 0;
  const prisma: any = {
    application: {
      findUnique: async () => ({
        id: 'a1',
        name: 'Loja',
        slug: 'loja',
        serverId: 'ns1',
        services: [
          { name: 'db', image: 'postgres:16', containerName: 'loja-db-1', replicationEnabled: true },
          { name: 'web', image: 'nginx', containerName: 'loja-web-1', replicationEnabled: true },
        ],
      }),
    },
    server: { findUnique: async () => NS1 },
    serverMirror: { findUnique: async () => ({ sourceServerId: 'ns1', targetServerId: 'ns2', targetServer: NS2, promotedAt: null, keepMinutes: 60, keepHours: 24, keepDays: 7 }) },
    replicationCheck: {
      create: async ({ data }: any) => checks.push(data),
      findMany: async () => [],
      deleteMany: async () => undefined,
    },
  };
  const ssh: any = {
    writeRemoteFile: async (o: any, path: string) => {
      writes.push(`${o.host}:${path}`);
      return { ok: true };
    },
    runCommand: async (o: any, c: string) => {
      cmds.push({ host: o.host, c });
      const ok = (stdout = '') => ({ ok: true, stdout, stderr: '' });
      if (c.includes(' list ')) return ok(`OWN ${o.host === 'ns1' ? 1 : 0}\nS 20261019T140205Z\nS 20261019T140305Z\nU 20261018T090000Z\n${opts.noRecv ? '' : 'R 20261019T140300Z\n'}`);
      if (c.includes('docker ps -a')) return ok(`velix-tm-loja-x|9999999999|20261019T140205Z|db|running|postgres:16\nvelix-tm-verify-loja-y|1|recv-x|db|running|postgres:16\noutro|0|x|y|running|nginx`);
      if (c.startsWith('sudo docker inspect -f')) return ok(opts.dies ? 'exited' : 'running');
      if (c.startsWith('sudo docker inspect')) return ok(inspect);
      if (c.includes(' clone ')) return ok(`OK /var/lib/velix/repl/@sandbox/${c.split(' ').pop()!.replace(/'/g, '')}`);
      if (c.includes(' drop ')) return ok('OK');
      if (c.startsWith('sudo docker run')) return ok('abc');
      if (c.startsWith('sudo docker exec')) return opts.probeOk === false ? { ok: false, stdout: '', stderr: 'não aceita conexão' } : ok('bancos: 3');
      if (c.startsWith('sudo docker logs')) return ok('FATAL: could not open file');
      if (c.includes('setsid nohup')) return ok();
      if (c.startsWith('sudo cat /tmp/velix-tm-restore')) {
        restorePolls++;
        const log = opts.restoreLog ?? ['▸ parando o projeto', 'UNDO 20261019T150000Z', 'OK restaurado para 20261019T140205Z'];
        return ok(log.slice(0, restorePolls * 2).join('\n'));
      }
      return ok();
    },
  };
  // conexão SSH falsa: o "host" é o id do servidor
  const replication: any = {
    toConnectOptions: (s: any) => ({ host: s.id }),
    runExclusive: (_: string, fn: () => Promise<any>) => fn(),
    installDaemon: async () => ({ ok: true }),
  };
  return { svc: new TimeMachineService(prisma, ssh, replication), cmds, writes, checks };
}

(async () => {
  // linha do tempo: pontos, desfazer e só as cópias abertas pela tela (verificação fica de fora)
  {
    const t = setup();
    const tl = await t.svc.timeline('a1');
    assert.equal(tl.own, true);
    assert.deepEqual(tl.points.map((p: any) => p.ts), ['20261019T140305Z', '20261019T140205Z'], 'mais novo primeiro');
    assert.equal(tl.undo.length, 1);
    assert.deepEqual(tl.sandboxes.map((s: any) => s.id), ['loja-x']);
    assert.deepEqual(tl.databases.map((d: any) => d.name), ['db'], 'só banco protegido abre cópia');
    assert.ok(t.writes.includes('ns1:/usr/local/bin/velix-repl-tm.sh'), 'grava o script no servidor');
    await t.svc.timeline('a1');
    assert.equal(t.writes.length, 1, 'script igual não é regravado a cada clique');
  }
  // cópia isolada: clona, sobe sem rede, espera responder
  {
    const t = setup();
    const r = await t.svc.openSandbox('a1', { point: '20261019T140205Z', service: 'db', ttlMin: 30 });
    assert.equal(r.ready, true);
    assert.match(r.detail, /bancos: 3/);
    const run = t.cmds.find((x) => x.c.startsWith('sudo docker run'))!.c;
    assert.ok(run.includes('--network none') && run.includes(`/@sandbox/${r.id}/pgdata`), run);
    assert.ok(run.includes('rm -f /tmp/velix-tm-'), 'arquivo de variáveis apagado logo depois');
    await assert.rejects(t.svc.openSandbox('a1', { point: '../../x', service: 'db' }), /Ponto inválido/);
    await assert.rejects(t.svc.openSandbox('a1', { point: '20261019T140205Z', service: 'web' }), /banco protegido/);
  }
  // banco que cai na cópia: apaga tudo e diz o motivo
  {
    const t = setup({ dies: true });
    await assert.rejects(t.svc.openSandbox('a1', { point: '20261019T140205Z', service: 'db' }), /o banco parou \(exited\): FATAL/);
    assert.ok(t.cmds.some((x) => x.c.includes(' drop ')), 'clone apagado');
  }
  // cópia conferida: usa a ÚLTIMA cópia recebida no outro nó e registra
  {
    const t = setup();
    const r = await t.svc.verifyOne('a1', 'db');
    assert.equal(r.ok, true);
    assert.equal(t.checks[0].ok, true);
    assert.equal(t.checks[0].snapshot, '20261019T140300Z');
    assert.equal(t.checks[0].targetServerId, 'ns2');
    assert.ok(t.cmds.filter((x) => x.c.includes(' clone ')).every((x) => x.host === 'ns2' && x.c.includes("'recv-20261019T140300Z'")), 'clona no nó da cópia');
    assert.ok(t.cmds.some((x) => x.host === 'ns2' && x.c.includes(' drop ')), 'e apaga no fim');
    assert.ok(!t.cmds.some((x) => x.host === 'ns1' && (x.c.includes('docker run') || x.c.includes(' clone '))), 'produção intocada');
  }
  {
    const t = setup({ noRecv: true });
    const r = await t.svc.verifyOne('a1', 'db');
    assert.equal(r.ok, false);
    assert.match(t.checks[0].detail, /nenhuma cópia recebida em NS2/);
  }
  // restauração: roda destacada no servidor, repassa o log, devolve o ponto de desfazer
  {
    const t = setup();
    const log: string[] = [];
    const r = await t.svc.restore('a1', '20261019T140205Z', (s: string) => log.push(s));
    assert.deepEqual(r, { ok: true, undo: '20261019T150000Z' });
    const go = t.cmds.find((x) => x.c.includes('setsid nohup'))!.c;
    assert.ok(go.includes("restore 'loja' '20261019T140205Z' '/opt/velix/apps/loja'"), go);
    assert.ok(log.join('').includes('OK restaurado') && !log.join('').includes('UNDO '), 'linha UNDO é interna');
    await assert.rejects(t.svc.restore('a1', 'recv-20261019T140205Z', () => undefined), /Ponto inválido/);
  }
  {
    const t = setup({ restoreLog: ['▸ parando o projeto', 'ERRO o projeto não subiu com os dados desse ponto — voltei pro estado de antes'] });
    const r = await t.svc.restore('a1', 'undo-20261018T090000Z', () => undefined);
    assert.equal(r.ok, false);
    assert.match(r.error, /voltei pro estado de antes/);
  }
  console.log('time-machine.service self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

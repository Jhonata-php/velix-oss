/** Self-check: npx ts-node src/replication/replication.service.spec.ts */
import assert from 'node:assert';
import { ReplicationService } from './replication.service';
import { FakeSsh } from './fake-ssh';

function makePrisma() {
  const state: any = { mirrorUpserts: [], mirrorUpdates: [], mirrorDeletes: [], deploymentUpdates: [] };
  return {
    state,
    server: {
      findUnique: ({ where: { id } }: any) =>
        Promise.resolve({
          id, isLocal: false,
          publicIp: id === 's1' ? '10.0.0.1' : '10.0.0.2',
          sshUser: 'root', sshPort: 22, authMethod: 'PASSWORD', credentialEnc: 'enc', status: 'CONNECTED',
          platformState: 'READY',
        }),
      findFirst: () => Promise.resolve(null),
    },
    serverMirror: {
      upsert: (a: any) => { state.mirrorUpserts.push(a); return Promise.resolve({}); },
      update: (a: any) => { state.mirrorUpdates.push(a); return Promise.resolve({}); },
      // Depois do upsert do enableMirror o espelho EXISTE — é o que o
      // installDaemon chamado no fim vai reler.
      findUnique: () =>
        Promise.resolve(
          state.mirrorUpserts.length > 0
            ? { sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 }
            : null,
        ),
      delete: (a: any) => { state.mirrorDeletes.push(a); return Promise.resolve({}); },
    },
    application: {
      findMany: () => Promise.resolve([]),
      findFirst: () => Promise.resolve({ composeRendered: 'services:\n  web: {}\n', slug: 'meuapp' }),
    },
    projectDeployment: {
      findMany: () => Promise.resolve([]),
      update: (a: any) => { state.deploymentUpdates.push(a); return Promise.resolve({}); },
    },
    projectService: { findMany: () => Promise.resolve([]) },
  } as any;
}

async function run() {
  // caminho feliz: prepara os dois servidores + troca de chave + status SYNCING
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    const svc = new ReplicationService(ssh as any, prisma);
    // decriptação de credencial: stubar o helper pra não depender de VELIX_CREDENTIAL_SECRET
    (svc as any).toConnectOptions = (srv: any) => ({ host: srv.publicIp, username: srv.sshUser });
    await svc.enableMirror('s1', 's2', { imageSizeGb: 20 });
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('truncate -s 20G /var/lib/velix/repl.img'), 'cria imagem');
    // prova que o prep rodou nos DOIS servidores, não só num
    assert.equal(ssh.cmds().filter((c) => c.includes('blkid')).length, 2, 'formata btrfs nos dois servidores');
    assert.ok(cmds.includes('ssh-keygen') && cmds.includes('/var/lib/velix/repl/.ssh/id_ed25519'), 'gera chave no source');
    assert.ok(cmds.includes('authorized_keys'), 'instala chave no target');
    // REESCREVE a linha em vez de "acrescenta só se a chave não estiver lá":
    // num standby provisionado pela versão antiga a chave já casa, e o `||`
    // deixava a linha velha (com eval → shell root) viva pra sempre.
    assert.ok(cmds.includes('grep -vF'), 'apaga qualquer linha antiga desta chave');
    assert.ok(cmds.includes('mv ~/.ssh/authorized_keys.velix-tmp ~/.ssh/authorized_keys'));
    assert.ok(!/grep -qF [^\n]*authorized_keys \|\|/.test(cmds), 'não pula a instalação quando a chave já existe');
    assert.ok(
      cmds.indexOf('grep -vF') < cmds.indexOf('command="/usr/local/bin/velix-repl-receive"'),
      'apaga a linha antiga antes de acrescentar a nova',
    );
    // chave restrita: comando FIXO, sem eval do que o primário mandar
    assert.ok(cmds.includes('command="/usr/local/bin/velix-repl-receive",no-port-forwarding'), 'linha de chave com comando fixo');
    assert.ok(!cmds.includes('eval'), 'sem eval do comando original');
    // wrapper de recebimento + área de staging no destino (sem eles o btrfs
    // receive batizaria o subvolume com o timestamp e o standby ficaria vazio)
    assert.ok(cmds.includes('tee /usr/local/bin/velix-repl-receive'), 'grava o wrapper no destino');
    assert.ok(cmds.includes('chmod 755 /usr/local/bin/velix-repl-receive'));
    assert.ok(cmds.includes('btrfs subvolume create /var/lib/velix/repl/@recv'), 'cria o @recv no destino');
    assert.ok(
      cmds.indexOf('tee /usr/local/bin/velix-repl-receive') < cmds.indexOf('authorized_keys'),
      'wrapper antes da chave: a chave já aponta pra ele',
    );
    // sem isto o timer nunca liga e nada é replicado
    assert.ok(cmds.includes('systemctl enable --now velix-repl.timer'), 'instala o daemon no fim');
    assert.ok(cmds.includes('/usr/local/bin/velix-repl-cycle.sh'));
    assert.ok(
      !cmds.includes('@live/velix-postgres') && !cmds.includes('compression none'),
      'sem passos de Postgres do painel quando o servidor não é local',
    );
    const last = prisma.state.mirrorUpdates.filter((u: any) => u.data.status).at(-1);
    assert.equal(last.data.status, 'SYNCING');
  }
  // origem == destino
  {
    const svc = new ReplicationService(new FakeSsh() as any, makePrisma());
    await assert.rejects(() => svc.enableMirror('s1', 's1'), /diferente/);
  }
  // destino sem plataforma pronta: sem Traefik lá, o failover entregaria
  // container de pé e site fora do ar — recusa antes de tocar em qualquer coisa
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({
        id, isLocal: false, publicIp: '10.0.0.1', sshUser: 'root', sshPort: 22,
        authMethod: 'PASSWORD', credentialEnc: 'enc',
        platformState: id === 's2' ? 'NOT_PREPARED' : 'READY',
      });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await assert.rejects(() => svc.enableMirror('s1', 's2'), /Traefik do Velix rodando/);
    assert.deepEqual(ssh.cmds().length, 1, 'só a checagem do Traefik no destino');
    assert.ok(ssh.cmds()[0].includes('velix-traefik'));
    assert.equal(prisma.state.mirrorUpserts.length, 0, 'nem linha de espelho criada');
  }
  // enableMirror a partir do servidor LOCAL: migra o Postgres do painel pro
  // subvolume por padrão (alreadyMigrated → FakeSsh devolve stdout '' → "no")
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({
        id, isLocal: id === 's1',
        publicIp: id === 's1' ? '10.0.0.1' : '10.0.0.2',
        sshUser: 'root', sshPort: 22, authMethod: 'PASSWORD', credentialEnc: 'enc', status: 'CONNECTED',
        platformState: 'READY',
      });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = (srv: any) => ({ host: srv.publicIp, username: srv.sshUser });
    await svc.enableMirror('s1', 's2', { imageSizeGb: 20 });
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('@live/velix-postgres/data'), 'migra o Postgres do painel quando isLocal');
    assert.ok(cmds.includes('compression none') && !cmds.includes('chattr +C'), 'datadir sem compressão (com CoW) antes do rsync');
    assert.ok(cmds.includes('docker compose -p velix-system up -d postgres'));
    assert.equal(prisma.state.mirrorUpdates.filter((u: any) => u.data.status).at(-1).data.status, 'SYNCING');
  }
  // migração do Postgres do painel falhando no meio: o banco do PRÓPRIO painel
  // está parado ali, então o up -d tem que rodar de qualquer jeito e o
  // status=ERROR só é gravado DEPOIS que o banco voltou
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({
        id, isLocal: id === 's1', publicIp: '10.0.0.1', sshUser: 'root', sshPort: 22,
        authMethod: 'PASSWORD', credentialEnc: 'enc', platformState: 'READY',
      });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    // deixa tudo passar até o rsync do datadir e derruba esse passo
    const realRun = ssh.runCommand.bind(ssh);
    ssh.runCommand = ((o: any, c: string, t?: number, cb?: any) => {
      if (c.includes('rsync -aH --delete') && c.includes('@live/velix-postgres/data')) {
        ssh.calls.push({ command: c });
        return Promise.resolve({ ok: false, stdout: '', stderr: 'disco cheio', message: '' });
      }
      return realRun(o, c, t, cb);
    }) as any;
    await assert.rejects(() => svc.enableMirror('s1', 's2'), /banco do painel foi restaurado/i);
    const cmds = ssh.cmds();
    const restore = cmds.filter((c) => c.includes('up -d postgres'));
    assert.equal(restore.length, 1, 'sobe o Postgres de volta mesmo com o passo falhando');
    assert.ok(!cmds.some((c) => c.includes('velix-repl.timer')), 'não segue pro daemon com o espelho quebrado');
    const last = prisma.state.mirrorUpdates.at(-1);
    assert.equal(last.data.status, 'ERROR');
    assert.ok(/restaurado/.test(last.data.lastSyncError));
  }
  // installDaemon: grava o script de ciclo + units systemd e liga o timer no primário
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({ id, isLocal: id === 's1', publicIp: '10.0.0.1', sshUser: 'root', sshPort: 22, authMethod: 'PASSWORD', credentialEnc: 'enc' });
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    // um serviço replicado no projeto "meuapp" → o subvolume @live/meuapp entra no ciclo
    prisma.projectService.findMany = () => Promise.resolve([{ application: { slug: 'meuapp' } }]);
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = (srv: any) => ({ host: srv.publicIp });
    await svc.installDaemon('s1');
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('/usr/local/bin/velix-repl-cycle.sh'));
    assert.ok(cmds.includes('ALL="meuapp velix-postgres"'), 'inclui velix-postgres quando isLocal');
    assert.ok(cmds.includes('systemctl enable --now velix-repl.timer'));
    assert.ok(cmds.includes('OnUnitInactiveSec=60s'));
    assert.ok(cmds.includes('systemctl restart velix-repl.timer'), 'reaplica o intervalo');
    assert.ok(cmds.includes('-p 22 '), 'porta SSH do standby no ciclo');
  }
  // getStatus: ciclo recente e sem erro → HEALTHY, lastSyncAt = ranAt do status.json
  {
    const ranAt = new Date().toISOString();
    const ssh = new FakeSsh();
    ssh.nextResults = [{ ok: true, stdout: `{"ranAt":"${ranAt}","subs":[{"sub":"meuapp","ts":"20260827T150000Z","error":""}]}` }];
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({
      sourceServerId: 's1', targetServerId: 's2', status: 'SYNCING', lastSyncAt: null, lastSyncError: null,
      snapshotIntervalSec: 60, imageSizeGb: 20, targetServer: { id: 's2', name: 'Standby' },
    });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const st = await svc.getStatus('s1');
    assert.equal(st?.targetServerName, 'Standby');
    assert.deepEqual(st?.subs[0], { sub: 'meuapp', ts: '20260827T150000Z', error: '' });
    assert.equal(st?.status, 'HEALTHY');
    assert.equal(st?.lastSyncAt?.toISOString(), new Date(ranAt).toISOString());
    assert.equal(st?.lastSyncError, null);
  }
  // getStatus: sub com erro no último ciclo → DEGRADED com o erro do sub
  {
    const ranAt = new Date().toISOString();
    const ssh = new FakeSsh();
    ssh.nextResults = [{ ok: true, stdout: `{"ranAt":"${ranAt}","subs":[{"sub":"meuapp","ts":"x","error":"receive incremental falhou"}]}` }];
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({
      sourceServerId: 's1', targetServerId: 's2', status: 'SYNCING', lastSyncAt: null, lastSyncError: null,
      snapshotIntervalSec: 60, imageSizeGb: 20, targetServer: { id: 's2', name: 'Standby' },
    });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const st = await svc.getStatus('s1');
    assert.equal(st?.status, 'DEGRADED');
    assert.equal(st?.lastSyncError, 'receive incremental falhou');
  }
  // getStatus: último ciclo velho (> 3 intervalos) → DEGRADED mesmo sem erro
  {
    const ranAt = new Date(Date.now() - 10 * 60_000).toISOString();
    const ssh = new FakeSsh();
    ssh.nextResults = [{ ok: true, stdout: `{"ranAt":"${ranAt}","subs":[{"sub":"meuapp","ts":"x","error":""}]}` }];
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({
      sourceServerId: 's1', targetServerId: 's2', status: 'SYNCING', lastSyncAt: null, lastSyncError: null,
      snapshotIntervalSec: 60, imageSizeGb: 20, targetServer: { id: 's2', name: 'Standby' },
    });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const st = await svc.getStatus('s1');
    assert.equal(st?.status, 'DEGRADED');
    assert.ok(/timer velix-repl/.test(st?.lastSyncError ?? ''));
  }
  // getStatus: ERROR do provisionamento tem precedência sobre o status.json limpo
  {
    const ssh = new FakeSsh();
    ssh.nextResults = [{ ok: true, stdout: `{"ranAt":"${new Date().toISOString()}","subs":[]}` }];
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({
      sourceServerId: 's1', targetServerId: 's2', status: 'ERROR', lastSyncAt: null, lastSyncError: 'formatar btrfs: falhou',
      snapshotIntervalSec: 60, imageSizeGb: 20, targetServer: { id: 's2', name: 'Standby' },
    });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const st = await svc.getStatus('s1');
    assert.equal(st?.status, 'ERROR');
    assert.equal(st?.lastSyncError, 'formatar btrfs: falhou');
  }
  // getStatus: sem espelho → null
  {
    const svc = new ReplicationService(new FakeSsh() as any, makePrisma());
    assert.equal(await svc.getStatus('s1'), null);
  }
  // getStatus: status.json ilegível → mantém campos do banco, subs: []
  {
    const ssh = new FakeSsh();
    ssh.nextResults = [{ ok: false, stderr: 'no such file' }];
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({
      sourceServerId: 's1', targetServerId: 's2', status: 'SYNCING', lastSyncAt: null, lastSyncError: null,
      snapshotIntervalSec: 60, imageSizeGb: 20, targetServer: { id: 's2', name: 'Standby' },
    });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const st = await svc.getStatus('s1');
    assert.equal(st?.status, 'SYNCING');
    assert.deepEqual(st?.subs, []);
  }
  // disableMirror: desliga o timer no primário e remove a linha — nada destrutivo
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    let deleted = false;
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2' });
    prisma.serverMirror.delete = () => { deleted = true; return Promise.resolve({}); };
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.disableMirror('s1');
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('systemctl disable --now velix-repl.timer'));
    assert.ok(!cmds.includes('umount') && !cmds.includes('subvolume delete'));
    assert.ok(deleted);
  }
  // prepareAppSubvolume: cria o subvolume @live/<slug> (idempotente) + mkdir de cada volume
  {
    const ssh = new FakeSsh();
    const svc = new ReplicationService(ssh as any, makePrisma());
    (svc as any).toConnectOptions = () => ({});
    await svc.prepareAppSubvolume('s1', 'meuapp', ['data', 'config']);
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('btrfs subvolume create /var/lib/velix/repl/@live/meuapp'));
    assert.ok(cmds.includes('mkdir -p /var/lib/velix/repl/@live/meuapp/data'));
    assert.ok(cmds.includes('mkdir -p /var/lib/velix/repl/@live/meuapp/config'));
    assert.ok(!cmds.includes('chattr') && !cmds.includes('compression none'), 'volume comum mantém CoW/compressão');
  }
  // banco de dados: pasta do volume nasce sem compressão, com CoW (sem CoW travou o kernel)
  {
    const ssh = new FakeSsh();
    const svc = new ReplicationService(ssh as any, makePrisma());
    (svc as any).toConnectOptions = () => ({});
    await svc.prepareAppSubvolume('s1', 'meudb', ['data'], true);
    assert.ok(ssh.cmds().join('\n').includes('mkdir -p /var/lib/velix/repl/@live/meudb/data && sudo btrfs property set /var/lib/velix/repl/@live/meudb/data compression none'));
    const { isDatabaseImage } = await import('./replication.service');
    for (const img of ['mysql:8', 'mariadb:11', 'postgres:16-alpine', 'bitnami/postgresql:16', 'mongo:7', 'redis:7']) assert.ok(isDatabaseImage(img), img);
    for (const img of ['n8nio/n8n', 'wordpress:6', 'nginx', 'ghcr.io/user/app-mysql-ui']) assert.ok(!isDatabaseImage(img), img);
  }
  // ---- Replicação POR SERVIÇO ----------------------------------------------
  // Fragmento de compose de um serviço "db" com o volume "data".
  const fragDb =
    'services:\n  db:\n    image: pg\n    volumes:\n      - meuapp_data:/var/lib/data\n\nvolumes:\n  meuapp_data:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
  const svcRow = (o: any = {}) => ({
    id: 'svc1', name: 'db', replicationEnabled: false,
    application: { id: 'a1', slug: 'meuapp', serverId: 's1' },
    deployment: { id: 'd1', composeRendered: fragDb },
    ...o,
  });

  // stageOnStandby: no TARGET do mirror, sobe e derruba SÓ os serviços dados
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2' });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.stageOnStandby('s1', 'meuapp', ['db', 'cron']);
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('writeRemoteFile /opt/velix/apps/meuapp/docker-compose.yml'));
    assert.ok(cmds.includes('docker network create velix-proxy 2>/dev/null || true'));
    assert.ok(cmds.indexOf('network create velix-proxy') < cmds.indexOf('compose -p meuapp create'));
    // só os serviços nomeados, e só criados (nunca ligados no reserva)
    assert.ok(/cd \/opt\/velix\/apps\/meuapp && sudo docker compose -p meuapp create db cron/.test(cmds));
    assert.ok(!/compose -p meuapp up -d/.test(cmds), 'reserva não liga o container');
    assert.ok(/cd \/opt\/velix\/apps\/meuapp && sudo docker compose -p meuapp stop db cron/.test(cmds));
  }
  // stageOnStandby com lista vazia → não encena nada
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2' });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.stageOnStandby('s1', 'meuapp', []);
    assert.ok(!/docker compose -p meuapp (up -d|create)/.test(ssh.cmds().join('\n')));
  }
  // migrateServiceToReplicated: remove SÓ o container do serviço, migra o
  // volume DELE, reescreve o fragmento, sobe, instala o daemon e encena o
  // serviço no standby
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    let svcUpdate: any = null;
    prisma.projectService.findUnique = () => Promise.resolve(svcRow());
    prisma.projectService.update = (a: any) => { svcUpdate = a; return Promise.resolve({}); };
    prisma.projectService.findMany = () => Promise.resolve([{ name: 'db', deploymentId: 'd1', application: { slug: 'meuapp' } }]);
    prisma.projectDeployment.findMany = () => Promise.resolve([{ id: 'd1', composeRendered: fragDb }]);
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    prisma.application.update = () => Promise.resolve({});
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.migrateServiceToReplicated('svc1', () => {});
    const cmds = ssh.cmds().join('\n');
    // `rm -sf db` — só esse container, não o projeto todo
    assert.ok(/docker compose -p meuapp rm -sf db/.test(cmds));
    // catálogo: sem `name:` → nome real com duplo prefixo; origem do inspect
    assert.ok(cmds.includes("docker volume inspect -f '{{.Mountpoint}}' meuapp_meuapp_data"));
    assert.ok(cmds.includes('sudo rsync -aH --numeric-ids --delete "$SRC/" /var/lib/velix/repl/@live/meuapp/data/'));
    assert.ok(cmds.includes('sudo docker volume rm meuapp_meuapp_data'));
    assert.ok(/docker compose -p meuapp up -d db$/m.test(cmds), 'sobe só o serviço migrado');
    assert.ok(cmds.includes('systemctl enable --now velix-repl.timer'));
    assert.equal(svcUpdate.data.replicationEnabled, true);
    // ordem: pré-cópia (no ar) → rm container → cópia final → remove volume → sobe
    const idx = (s: string) => cmds.indexOf(s);
    const last = (s: string) => cmds.lastIndexOf(s);
    assert.ok(idx('rsync -aH --numeric-ids --delete') < idx('rm -sf db'), 'pré-cópia com o serviço no ar');
    assert.ok(idx('rm -sf db') < last('rsync -aH --numeric-ids --delete'), 'cópia final com ele parado');
    assert.ok(last('rsync -aH --numeric-ids --delete') < idx('docker volume rm meuapp_meuapp_data'));
    assert.ok(idx('docker volume rm meuapp_meuapp_data') < idx('docker compose -p meuapp up -d'));
  }
  // rebuildReplicatedCompose: bind SÓ nos volumes do serviço replicado, entre
  // vários fragmentos — o serviço não-replicado do MESMO projeto fica intacto
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    let appUpdate: any = null;
    const fragCache =
      'services:\n  cache:\n    image: redis\n    volumes:\n      - meuapp_c:/c\n\nvolumes:\n  meuapp_c:\n\nnetworks:\n  velix-proxy:\n    external: true\n';
    prisma.projectService.findUnique = () => Promise.resolve(svcRow());
    prisma.projectService.update = () => Promise.resolve({});
    // só "db" replicado; "cache" não
    prisma.projectService.findMany = ({ where }: any) =>
      where?.replicationEnabled
        ? Promise.resolve([{ name: 'db', deploymentId: 'd1', application: { slug: 'meuapp' } }])
        : Promise.resolve([{ name: 'db', advancedConfig: null }, { name: 'cache', advancedConfig: null }]);
    prisma.projectDeployment.findMany = () => Promise.resolve([
      { id: 'd1', composeRendered: fragDb },
      { id: 'd2', composeRendered: fragCache },
    ]);
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    prisma.application.update = (a: any) => { appUpdate = a; return Promise.resolve({}); };
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.migrateServiceToReplicated('svc1', () => {});

    // só o fragmento do "db" foi regravado com bind
    const updById: Record<string, string> = {};
    for (const u of prisma.state.deploymentUpdates) updById[u.where.id] = u.data.composeRendered;
    assert.ok((updById.d1 ?? '').includes('device: /var/lib/velix/repl/@live/meuapp/data'));
    assert.equal(updById.d2, undefined, 'fragmento do cache NÃO foi tocado');
    const written = ssh.writes.find((w) => w.path === '/opt/velix/apps/meuapp/docker-compose.yml')?.content ?? '';
    assert.ok(written.includes('device: /var/lib/velix/repl/@live/meuapp/data'));
    assert.ok(!written.includes('@live/meuapp/c'), 'cache continua volume Docker comum');
    assert.equal(written, appUpdate.data.composeRendered, 'cache do projeto == compose do servidor');
  }
  // migrateServiceToReplicated: serviço Git (`name:` explícito) → nome real sem duplo prefixo
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    const fragGit =
      'services:\n  app:\n    image: x\n    volumes:\n      - meuapp_data:/data\n\nvolumes:\n  meuapp_data:\n    name: meuapp_data\n\nnetworks:\n  velix-proxy:\n    external: true\n';
    prisma.projectService.findUnique = () => Promise.resolve(svcRow({ name: 'app', deployment: { id: 'd1', composeRendered: fragGit } }));
    prisma.projectService.update = () => Promise.resolve({});
    prisma.projectService.findMany = () => Promise.resolve([{ name: 'app', deploymentId: 'd1', application: { slug: 'meuapp' } }]);
    prisma.projectDeployment.findMany = () => Promise.resolve([{ id: 'd1', composeRendered: fragGit }]);
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    prisma.application.update = () => Promise.resolve({});
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.migrateServiceToReplicated('svc1', () => {});
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes("docker volume inspect -f '{{.Mountpoint}}' meuapp_data "), 'nome real sem duplo prefixo');
  }
  // migrateServiceToReplicated: serviço JÁ replicado com os dados no subvolume → não mexe em nada
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    const boundFrag = fragDb.replace(
      'volumes:\n  meuapp_data:\n',
      'volumes:\n  meuapp_data:\n    driver: local\n    driver_opts:\n      type: none\n      o: bind\n      device: /var/lib/velix/repl/@live/meuapp/data\n',
    );
    prisma.projectService.findUnique = () => Promise.resolve(svcRow({ replicationEnabled: true, deployment: { id: 'd1', composeRendered: boundFrag } }));
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const logs: string[] = [];
    await svc.migrateServiceToReplicated('svc1', (s) => logs.push(s));
    assert.ok(!/docker compose/.test(ssh.cmds().join('\n')), 'não mexeu nos containers');
    assert.ok(!/rsync/.test(ssh.cmds().join('\n')), 'não copiou nada');
    assert.ok(/já está replicado/.test(logs.join('')));
  }
  // migrateServiceToReplicated: marcado como replicado mas com o volume FORA do
  // subvolume (bug antigo) → migra de verdade agora
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.projectService.findUnique = () => Promise.resolve(svcRow({ replicationEnabled: true }));
    prisma.projectService.findMany = () => Promise.resolve([{ name: 'db', deploymentId: 'd1', application: { slug: 'meuapp' } }]);
    prisma.projectService.update = () => Promise.resolve({});
    prisma.projectDeployment.findMany = () => Promise.resolve([{ id: 'd1', composeRendered: fragDb }]);
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    prisma.application.update = () => Promise.resolve({});
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const logs: string[] = [];
    await svc.migrateServiceToReplicated('svc1', (s) => logs.push(s));
    const cmds = ssh.cmds().join('\n');
    assert.ok(/corrigindo agora/.test(logs.join('')));
    assert.ok(cmds.includes('sudo docker volume rm meuapp_meuapp_data'), 'dados movidos pro subvolume');
  }
  // migrateServiceToReplicated: sem ServerMirror → falha ANTES de remover o container
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.projectService.findUnique = () => Promise.resolve(svcRow());
    prisma.serverMirror.findUnique = () => Promise.resolve(null);
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await assert.rejects(() => svc.migrateServiceToReplicated('svc1', () => {}), /standby|replicação/i);
    assert.ok(!/rm -sf/.test(ssh.cmds().join('\n')), 'não removeu container');
  }
  // migrateServiceToReplicated: passo SSH falhando → flag NÃO marcada, fragmentos intactos
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    let svcUpdated = false;
    prisma.projectService.findUnique = () => Promise.resolve(svcRow());
    prisma.projectService.update = () => { svcUpdated = true; return Promise.resolve({}); };
    prisma.projectService.findMany = () => Promise.resolve([{ name: 'db', deploymentId: 'd1', application: { slug: 'meuapp' } }]);
    prisma.projectDeployment.findMany = () => Promise.resolve([{ id: 'd1', composeRendered: fragDb }]);
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    const realRun = ssh.runCommand.bind(ssh);
    ssh.runCommand = ((o: any, c: string, t?: number, cb?: any) => {
      if (c.includes('rsync -aH --numeric-ids --delete')) {
        ssh.calls.push({ command: c });
        return Promise.resolve({ ok: false, stdout: '', stderr: 'disco cheio', message: '' });
      }
      return realRun(o, c, t, cb);
    }) as any;
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await assert.rejects(() => svc.migrateServiceToReplicated('svc1', () => {}), /copiar o volume|migrar o volume/i);
    assert.equal(svcUpdated, false, 'flag do serviço não marcada com a migração falhando');
    assert.equal(prisma.state.deploymentUpdates.length, 0, 'nem reescreveu os fragmentos');
  }
  // setServiceReplication(false): desliga a flag do serviço e re-renderiza o
  // daemon — NÃO copia dados de volta nem apaga o subvolume
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    let updated: any = null;
    prisma.projectService.findUnique = () => Promise.resolve({ id: 'svc1', name: 'db', application: { serverId: 's1', slug: 'meuapp' } });
    prisma.projectService.update = (a: any) => { updated = a; return Promise.resolve({}); };
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60 });
    prisma.projectService.findMany = () => Promise.resolve([]);
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    const logs: string[] = [];
    await svc.setServiceReplication('svc1', false, (s) => logs.push(s));
    const cmds = ssh.cmds().join('\n');
    assert.equal(updated.data.replicationEnabled, false);
    const log = logs.join('');
    // os dados ficam no subvolume e o serviço segue usando-os (re-render preserva o bind)
    assert.ok(/nenhum dado foi movido nem apagado/.test(log));
    assert.ok(cmds.includes('systemctl enable --now velix-repl.timer'), 're-renderiza o daemon');
    assert.ok(!/rsync/.test(cmds), 'sem cópia de volta');
    assert.ok(!/docker volume rm/.test(cmds), 'não destrói volume Docker');
    // as ÚNICAS ações por SSH são a re-instalação do daemon (tee dos scripts +
    // systemctl) — nada que apague dados fora dos templates.
    assert.ok(ssh.cmds().every((c) => /tee |systemctl |daemon-reload|chmod 755|cat \S+\.pub/.test(c)), 'só passos de re-instalação do daemon');
  }
  // standby com SSH fora da 22: o ciclo tem que usar a porta cadastrada
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({
        id, name: id, isLocal: false, publicIp: id === 's1' ? '10.0.0.1' : null, privateIp: id === 's2' ? '192.168.0.2' : null,
        sshUser: 'deploy', sshPort: id === 's2' ? 2222 : 22, authMethod: 'PASSWORD', credentialEnc: 'enc', platformState: 'READY',
      });
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 120 });
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.installDaemon('s1');
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('-p 2222 '), 'porta do standby no ssh do ciclo');
    assert.ok(cmds.includes('deploy@192.168.0.2'), 'cai pro IP privado quando não há público');
    assert.ok(cmds.includes('OnUnitInactiveSec=120s'));
  }
  // ---- moveApp (cluster) ------------------------------------------------------
  const moveFixture = (opts: { sourceAlive: boolean; failUp?: boolean; failFinal?: boolean }) => {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    const st: any = { appUpdates: [], domainMoves: [], dns: [], events: [], ups: 0 };
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({
        id, name: id === 's1' ? 'NS1' : 'NS2', isLocal: false,
        publicIp: id === 's1' ? '10.0.0.1' : '10.0.0.2', sshUser: 'root', sshPort: 22,
        authMethod: 'PASSWORD', credentialEnc: 'enc', platformState: 'READY',
      });
    prisma.application.findUnique = () =>
      Promise.resolve({
        id: 'a1', slug: 'meuapp', name: 'Meu App', serverId: 's1',
        services: [{ name: 'db', replicationEnabled: true }, { name: 'web', replicationEnabled: true }, { name: 'cache', replicationEnabled: false }],
      });
    prisma.application.update = (a: any) => { st.appUpdates.push(a); return Promise.resolve({}); };
    prisma.application.findFirst = () => Promise.resolve({ id: 'a1', composeRendered: 'services:\n  db:\n    image: pg\n  web:\n    image: nginx\n' });
    // espelho s1 → s2 (e nenhum de volta)
    prisma.serverMirror.findUnique = ({ where: { sourceServerId } }: any) =>
      Promise.resolve(sourceServerId === 's1' ? { sourceServerId: 's1', targetServerId: 's2', snapshotIntervalSec: 60, lastSyncAt: new Date() } : null);
    prisma.projectService.findMany = (a: any) =>
      Promise.resolve(a?.select?.containerName ? [{ applicationId: 'a1', name: 'web', containerName: 'meuapp_web' }] : []);
    prisma.projectDeployment.findMany = () => Promise.resolve([]);
    prisma.domain = {
      findMany: () =>
        Promise.resolve([
          { id: 'd1', applicationId: 'a1', hostname: 'app.exemplo.com', serviceName: 'web', targetPort: 3000,
            createDnsRecord: true, proxied: true, cloudflareZoneId: 'z1', cloudflareRecordId: 'r1', maintenanceEnabled: false },
        ]),
      update: () => Promise.resolve({}),
      updateMany: (a: any) => { st.domainMoves.push(a); return Promise.resolve({}); },
    };
    prisma.clusterEvent = { create: (a: any) => { st.events.push(a); return Promise.resolve({}); } };
    const cf = {
      hasAccount: () => Promise.resolve(true),
      updateRecord: (zone: string, rec: string, data: any) => { st.dns.push({ zone, rec, data }); st.dnsAt = ssh.calls.length; return Promise.resolve({ id: rec }); },
    };
    const realRun = ssh.runCommand.bind(ssh);
    ssh.runCommand = ((o: any, c: string, t?: number, cb?: any) => {
      const reply = (ok: boolean, stdout = '') => { ssh.calls.push({ command: `[${o.host}] ${c}` }); return Promise.resolve({ ok, stdout, stderr: ok ? '' : 'falhou', message: '' }); };
      if (c === 'echo ok') return reply(o.host === '10.0.0.2' || opts.sourceAlive, 'ok');
      if (c.includes('test -f /opt/velix/apps/meuapp/docker-compose.yml')) return reply(true, 'yes\n');
      if (c.includes('VELIX_HEALTHY')) return reply(true, 'VELIX_HEALTHY\n');
      if (c.includes('velix-repl-cycle.sh meuapp')) {
        return reply(true, JSON.stringify({ ranAt: 'x', subs: [{ sub: 'meuapp', error: opts.failFinal ? 'envio completo falhou: rede' : '', bytes: '2048', secs: '1' }] }));
      }
      // o preparo só cria (create) no NS2; o up -d é o de verdade
      if (opts.failUp && o.host === '10.0.0.2' && /compose -p meuapp up -d/.test(c) && ++st.ups === 1) return reply(false);
      ssh.calls.push({ command: `[${o.host}] ${c}` });
      return realRun(o, c, t, cb).then((r: any) => { ssh.calls.pop(); return r; });
    }) as any;
    const svc = new ReplicationService(ssh as any, prisma, cf as any);
    (svc as any).toConnectOptions = (srv: any) => ({ host: srv.publicIp });
    return { ssh, svc, st };
  };

  // failover: NS1 fora → NS2 vira dono ANTES de subir, sobe só os protegidos,
  // rota + DNS + banco; a cerca fica pendente pra quando NS1 voltar
  {
    const { ssh, svc, st } = moveFixture({ sourceAlive: false });
    await assert.rejects(() => svc.moveApp('a1', 's2', {}, () => {}), /Assumir/, 'sem allowFailover recusa com o NS1 fora');
    const r = await svc.moveApp('a1', 's2', { allowFailover: true }, () => {});
    assert.equal(r.ok, true);
    assert.equal(r.mode, 'failover');
    const cmds = ssh.cmds();
    const idx = (needle: string) => cmds.findIndex((c) => c.includes(needle));
    assert.ok(idx('[10.0.0.2] sudo touch /var/lib/velix/repl/.own-meuapp') >= 0, 'NS2 vira dono');
    assert.ok(idx('.own-meuapp') < idx('compose -p meuapp up -d db web'), 'dono ANTES de subir');
    assert.ok(cmds.some((c) => /\[10\.0\.0\.2\].*compose -p meuapp up -d db web$/.test(c)), 'sobe só os protegidos, no NS2');
    assert.ok(!cmds.some((c) => c.startsWith('[10.0.0.1]') && /compose/.test(c)), 'nem tenta mexer no NS1 fora do ar');
    assert.ok(ssh.writes.some((w) => w.path === '/opt/velix/traefik/dynamic/d1.yml' && w.content.includes('meuapp_web')), 'rota no NS2');
    assert.deepEqual(st.dns[0], { zone: 'z1', rec: 'r1', data: { content: '10.0.0.2', proxied: true } });
    assert.equal(st.appUpdates[0].data.serverId, 's2');
    assert.equal(st.domainMoves[0].data.serverId, 's2');
    assert.equal(st.events[0].data.kind, 'failover');
    assert.equal(st.events[0].data.fencedAt, null, 'cerca pendente até o NS1 voltar');
    assert.ok(r.warnings.some((w) => /cache/.test(w)), 'avisa do serviço não protegido');
    assert.ok(r.warnings.some((w) => /NS2 ainda não copia/.test(w)), 'avisa que falta a cópia de volta');
  }
  // volta planejada sem queda (18/10): espera o app responder no destino,
  // troca a rota da origem por repasse pro destino e SÓ ENTÃO troca o DNS
  {
    const { ssh, svc, st } = moveFixture({ sourceAlive: true });
    const r = await svc.moveApp('a1', 's2', {}, () => {});
    assert.equal(r.ok, true);
    const cmds = ssh.cmds();
    const idx = (needle: string) => cmds.findIndex((c) => c.includes(needle));
    const health = idx('VELIX_HEALTHY');
    assert.ok(health > idx('compose -p meuapp up -d db web'), 'confere depois de subir');
    assert.ok(cmds[health].startsWith('[10.0.0.2]') && cmds[health].includes('--resolve app.exemplo.com:443:127.0.0.1'), 'confere pelo Traefik do destino');
    assert.ok(health < st.dnsAt, 'DNS só depois do app responder');
    const fwd = ssh.writes.find((w) => w.path === '/opt/velix/traefik/dynamic/velix-fwd-d1.yml');
    assert.ok(fwd && fwd.content.includes('https://10.0.0.2') && fwd.content.includes('serverName: "app.exemplo.com"'), 'repasse na origem pro destino');
    assert.ok(cmds.some((c) => c.startsWith('[10.0.0.1]') && c.includes('rm -f /opt/velix/traefik/dynamic/d1.yml')), 'rota normal sai da origem');
    assert.ok(cmds.some((c) => c.startsWith('[10.0.0.2]') && c.includes('rm -f /opt/velix/traefik/dynamic/velix-fwd-d1.yml')), 'repasse antigo sai do destino');
  }
  // planejada: prepara, para no NS1, cópia final SÓ do projeto, troca o dono, sobe no NS2
  {
    const { ssh, svc, st } = moveFixture({ sourceAlive: true });
    const r = await svc.moveApp('a1', 's2', { updateDns: false }, () => {});
    assert.equal(r.ok, true);
    assert.equal(r.mode, 'planned');
    const cmds = ssh.cmds();
    const idx = (needle: string) => cmds.findIndex((c) => c.includes(needle));
    assert.ok(idx('[10.0.0.1] cd /opt/velix/apps/meuapp && sudo docker compose -p meuapp stop db web') >= 0, 'para no NS1');
    assert.ok(idx('compose -p meuapp stop db web') < idx('velix-repl-cycle.sh meuapp'), 'para ANTES da cópia final');
    assert.ok(idx('velix-repl-cycle.sh meuapp') < idx('[10.0.0.1] sudo rm -f /var/lib/velix/repl/.own-meuapp'), 'NS1 deixa de ser dono depois da cópia final');
    // (o preparo também faz um up+stop no NS2; o que vale é o último up)
    const lastUp = cmds.map((c) => c.includes('[10.0.0.2] cd /opt/velix/apps/meuapp && sudo docker compose -p meuapp up -d db web')).lastIndexOf(true);
    assert.ok(idx('[10.0.0.1] sudo rm -f /var/lib/velix/repl/.own-meuapp') < lastUp);
    assert.ok(cmds.some((c) => c.startsWith('[10.0.0.1] sudo rm -f /opt/velix/traefik/dynamic/d1.yml')), 'rota sai do NS1');
    assert.equal(st.dns.length, 0, 'DNS desmarcado não mexe');
    assert.ok(st.events[0].data.fencedAt instanceof Date, 'planejada já sai cercada');
    assert.equal(st.events[0].data.kind, 'move');
  }
  // planejada com a cópia final falhando → volta a rodar no NS1, nada muda
  {
    const { ssh, svc, st } = moveFixture({ sourceAlive: true, failFinal: true });
    await assert.rejects(() => svc.moveApp('a1', 's2', {}, () => {}), /cópia final falhou/);
    const cmds = ssh.cmds();
    assert.ok(cmds.some((c) => c.startsWith('[10.0.0.1]') && c.includes('compose -p meuapp start db web')), 'religa no NS1');
    assert.ok(!cmds.some((c) => c.startsWith('[10.0.0.2] sudo touch /var/lib/velix/repl/.own-meuapp')), 'NS2 não virou dono');
    assert.equal(st.appUpdates.length, 0, 'banco intacto');
  }
  // planejada com o NS2 falhando ao subir → para no NS2, religa no NS1
  {
    const { ssh, svc, st } = moveFixture({ sourceAlive: true, failUp: true });
    await assert.rejects(() => svc.moveApp('a1', 's2', {}, () => {}), /voltou a rodar em NS1/);
    const cmds = ssh.cmds();
    assert.ok(cmds.some((c) => c.startsWith('[10.0.0.1]') && c.includes('sudo touch /var/lib/velix/repl/.own-meuapp')), 'NS1 volta a ser dono');
    assert.ok(cmds.some((c) => c.startsWith('[10.0.0.1]') && c.includes('compose -p meuapp start db web')));
    assert.equal(st.appUpdates.length, 0);
  }
  // stageOnStandby leva a imagem construída no primário quando o standby não tem
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.serverMirror.findUnique = () => Promise.resolve({ sourceServerId: 's1', targetServerId: 's2' });
    prisma.application.findFirst = () =>
      Promise.resolve({ composeRendered: 'services:\n  web:\n    image: velix/meuapp-web:latest\n' });
    const realRun = ssh.runCommand.bind(ssh);
    let inspectCalls = 0;
    ssh.runCommand = ((o: any, c: string, t?: number, cb?: any) => {
      if (c.includes('docker image inspect')) {
        ssh.calls.push({ command: c });
        inspectCalls++;
        // 1ª chamada = primário (tem), 2ª = standby (não tem)
        return Promise.resolve({ ok: true, stdout: inspectCalls === 1 ? 'velix/meuapp-web:latest=sha256:abc\n' : 'velix/meuapp-web:latest=\n', stderr: '', message: '' });
      }
      return realRun(o, c, t, cb);
    }) as any;
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.stageOnStandby('s1', 'meuapp', ['web']);
    const cmds = ssh.cmds().join('\n');
    assert.ok(cmds.includes('docker save velix/meuapp-web:latest | ssh -i /var/lib/velix/repl/.ssh/id_ed25519 -p 22'), 'envia a imagem');
    assert.ok(cmds.includes('__velix_image_load__'));
    assert.ok(cmds.indexOf('docker save') < cmds.indexOf('compose -p meuapp create web'), 'imagem antes de criar o container');
  }
  // destino marcado "não preparado" mas com o Traefik do Velix de pé (servidor
  // do próprio painel): segue e corrige o estado em vez de recusar
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    const serverUpdates: any[] = [];
    prisma.server.findUnique = ({ where: { id } }: any) =>
      Promise.resolve({ id, name: id, isLocal: false, publicIp: '10.0.0.1', sshUser: 'root', sshPort: 22, authMethod: 'PASSWORD', credentialEnc: 'enc', platformState: id === 's2' ? 'NOT_PREPARED' : 'READY' });
    prisma.server.update = (a: any) => { serverUpdates.push(a); return Promise.resolve({}); };
    ssh.nextResults = [{ ok: true, stdout: 'Up 3 days' }];
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.enableMirror('s1', 's2');
    assert.equal(serverUpdates[0]?.data.platformState, 'READY', 'corrige o estado do standby');
  }
  // todo heredoc gravado nos servidores fecha numa linha `EOF` sozinha — com
  // `EOF && chmod` a linha ia parar dentro do script (wrapper quebrado no standby)
  {
    const ssh = new FakeSsh();
    const prisma = makePrisma();
    prisma.state.mirrorUpserts.push({});
    const svc = new ReplicationService(ssh as any, prisma);
    (svc as any).toConnectOptions = () => ({});
    await svc.installDaemon('s1');
    const heredocs = ssh.cmds().filter((c) => c.includes("<<'EOF'"));
    assert.ok(heredocs.length >= 4);
    for (const c of heredocs) assert.ok(c.split('\n').includes('EOF'), `heredoc sem fechamento: ${c.slice(0, 80)}`);
  }
  // armazenamento cresce sozinho nos dois lados (a regra existia mas nada chamava)
  {
    const G = 1024 ** 3;
    const ssh = new FakeSsh();
    const ns1 = { id: 'a', name: 'NS1' };
    const ns2 = { id: 'b', name: 'NS2' };
    const prisma = { serverMirror: { findMany: async () => [{ sourceServer: ns1, targetServer: ns2 }, { sourceServer: ns2, targetServer: ns1 }] } };
    const svc = new ReplicationService(ssh as any, prisma as any);
    (svc as any).toConnectOptions = (s: { name: string }) => ({ name: s.name });
    // NS1 cheio (0 livre de 20 GB, 136 GB no disco) · NS2 com folga
    ssh.nextResults = [
      { ok: true, stdout: `VELIX_CAP 0 ${20 * G} ${20 * G} ${136 * G}\n` },
      { ok: true, stdout: '' },
      { ok: true, stdout: `VELIX_CAP ${15 * G} ${5 * G} ${20 * G} ${100 * G}\n` },
    ];
    await svc.autoGrowStorage();
    const grows = ssh.cmds().filter((c) => c.includes('truncate -s'));
    assert.deepEqual(grows.length, 1, 'cresce só o que está cheio, uma vez por servidor (par nos dois sentidos)');
    assert.ok(grows[0].includes('truncate -s 30G'), grows[0]);
  }
  console.log('replication.service self-check OK');
}
run();

/** Self-check: npx ts-node src/control/control-channel.service.spec.ts */
import assert from 'node:assert';
import { createHash } from 'crypto';

process.env.JWT_SECRET = 'segredo-de-teste';
process.env.VELIX_DISABLE_REMOTE_CONTROL = '';

import { ControlChannelService } from './control-channel.service';

const EXPECTED_INSTANCE_ID = createHash('sha256').update('segredo-de-teste').digest('hex').slice(0, 32);

/** WebSocket falso: grava `sent`, deixa disparar eventos na mão. */
class FakeWs {
  static OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  closed = false;
  private handlers: Record<string, ((...a: unknown[]) => void)[]> = {};
  on(ev: string, cb: (...a: unknown[]) => void) {
    (this.handlers[ev] ??= []).push(cb);
    return this;
  }
  emit(ev: string, ...args: unknown[]) {
    (this.handlers[ev] ?? []).forEach((cb) => cb(...args));
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.closed = true;
  }
}

/** Uma rejeição não tratada aqui é exatamente o bug F1 — falha o self-check. */
let unhandled: unknown = null;
process.on('unhandledRejection', (e) => {
  unhandled = e;
});

const fakeVersion = { getVersion: () => '9.9.9' } as any;
const fakeSettings = { resolve: async () => ({ adminUrl: '', licenseKey: '' }) } as any;
const fakePrisma = {
  server: {
    findFirst: async () => ({ metrics: { cpuPercent: 5, memUsedMb: 100, memTotalMb: 200, diskPercent: '40%' } }),
    findMany: async () => [{ id: 's1', name: 'NS1', status: 'ONLINE' }],
  },
  application: { groupBy: async () => [{ status: 'RUNNING', _count: 3 }] },
  serverMirror: {
    findMany: async () => [
      {
        sourceServerId: 's1', targetServerId: 's2', status: 'SYNCING', lastSyncAt: new Date('2026-08-28T10:00:00Z'),
        lastSyncError: null, snapshotIntervalSec: 60, promotedAt: null,
        sourceServer: { name: 'NS1' }, targetServer: { name: 'NS2' },
      },
    ],
  },
  projectService: { findMany: async () => [{ application: { serverId: 's1' } }] },
} as any;

function newSvc(prisma: any = fakePrisma, settings: any = fakeSettings) {
  const svc = new ControlChannelService(prisma, settings, fakeVersion);
  (svc as any).licenseKey = 'LK-123';
  (svc as any).adminUrl = 'http://cloud.example';
  return svc;
}

/** Liga um FakeWs e captura o callback que o `open` passa pro setInterval. */
function connectCapturingTick(svc: any, ws: FakeWs): () => void {
  svc.makeSocket = () => ws;
  const real = global.setInterval;
  let cb: () => void = () => undefined;
  (global as any).setInterval = (fn: () => void) => {
    cb = fn;
    return { unref() {}, close() {} };
  };
  try {
    svc.connect();
    ws.emit('open');
  } finally {
    (global as any).setInterval = real;
  }
  return () => cb();
}

async function run() {
// --- buildHello ---
{
  const svc = newSvc();
  const hello = svc.buildHello();
  assert.deepEqual(hello, { t: 'hello', licenseKey: 'LK-123', instanceId: EXPECTED_INSTANCE_ID, version: '9.9.9' });
}

// --- on 'open' → primeiro frame enviado é o hello ---
{
  const svc = newSvc();
  const ws = new FakeWs();
  (svc as any).makeSocket = () => ws;
  svc.connect();
  ws.emit('open');
  const first = JSON.parse(ws.sent[0]);
  assert.equal(first.t, 'hello');
  assert.equal(first.licenseKey, 'LK-123');
  assert.equal(first.instanceId, EXPECTED_INSTANCE_ID);
  assert.equal(first.version, '9.9.9');
  svc.onModuleDestroy();
}

// --- ping → pong com o mesmo ts ---
{
  const svc = newSvc();
  const ws = new FakeWs();
  (svc as any).makeSocket = () => ws;
  svc.connect();
  ws.emit('open');
  ws.sent.length = 0;
  ws.emit('message', JSON.stringify({ t: 'ping', ts: 123 }));
  const pong = JSON.parse(ws.sent[0]);
  assert.deepEqual(pong, { t: 'pong', ts: 123 });
  svc.onModuleDestroy();
}

// --- tick() direto → event/status com data.version; nada quando socket não está OPEN ---
{
  const svc = newSvc();
  const ws = new FakeWs();
  (svc as any).makeSocket = () => ws;
  svc.connect();
  ws.emit('open');
  ws.sent.length = 0;
  await svc.tick();
  const evt = JSON.parse(ws.sent[0]);
  assert.equal(evt.t, 'event');
  assert.equal(evt.kind, 'status');
  assert.equal(evt.data.version, '9.9.9');
  assert.deepEqual(evt.data.servers, [{ id: 's1', name: 'NS1', status: 'ONLINE' }]);

  ws.sent.length = 0;
  ws.readyState = 3; // CLOSED
  await svc.tick();
  assert.equal(ws.sent.length, 0, 'tick() não envia com socket fora de OPEN');
  svc.onModuleDestroy();
}

// --- welcome com sig inválido → marca flag, loga, não derruba, não lança ---
{
  const svc = newSvc();
  const ws = new FakeWs();
  (svc as any).makeSocket = () => ws;
  svc.connect();
  ws.emit('open');
  assert.doesNotThrow(() =>
    ws.emit('message', JSON.stringify({ t: 'welcome', controlPublicKey: 'chave-que-nao-e-pem', sig: 'assinatura-ruim' })),
  );
  assert.equal((svc as any).lastWelcomeSigOk, false);
  assert.equal(ws.closed, false, 'SP1a não derruba a conexão por sig ruim');
  svc.onModuleDestroy();
}

// --- VELIX_DISABLE_REMOTE_CONTROL=true → onModuleInit não chama makeSocket ---
{
  process.env.VELIX_DISABLE_REMOTE_CONTROL = 'true';
  const svc = newSvc();
  let made = false;
  (svc as any).makeSocket = () => {
    made = true;
    return new FakeWs();
  };
  await svc.onModuleInit();
  assert.equal(made, false);
  process.env.VELIX_DISABLE_REMOTE_CONTROL = '';
}

// --- F1: tick() que rejeita não escapa do callback do setInterval ---
{
  const prismaQuebrado = {
    ...fakePrisma,
    server: {
      ...fakePrisma.server,
      findMany: async () => {
        throw new Error('banco fora do ar');
      },
    },
  } as any;
  const svc = newSvc(prismaQuebrado);
  const ws = new FakeWs();
  const fireTick = connectCapturingTick(svc as any, ws);

  await assert.rejects(() => svc.tick(), /banco fora do ar/, 'tick() em si rejeita');
  unhandled = null;
  assert.doesNotThrow(() => fireTick(), 'o callback do intervalo não lança');
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(unhandled, null, 'tick() rejeitando não pode virar rejeição não tratada');
  svc.onModuleDestroy();
}

// --- F2: backoff só reseta no welcome, nunca no open ---
{
  const svc = newSvc();
  const ws = new FakeWs();
  (svc as any).makeSocket = () => ws;
  (svc as any).reconnectDelay = 32_000; // já vinha em backoff
  svc.connect();
  ws.emit('open');
  assert.equal((svc as any).reconnectDelay, 32_000, 'open sozinho (licença revogada) não reseta o backoff');
  ws.emit('close');
  assert.equal((svc as any).reconnectDelay, 32_000, 'close depois de open sem welcome mantém o backoff crescido');
  svc.onModuleDestroy();

  const svc2 = newSvc();
  const ws2 = new FakeWs();
  (svc2 as any).makeSocket = () => ws2;
  (svc2 as any).reconnectDelay = 32_000;
  svc2.connect();
  ws2.emit('open');
  ws2.emit('message', JSON.stringify({ t: 'welcome', controlPublicKey: 'chave-que-nao-e-pem', sig: 'ruim' }));
  assert.equal((svc2 as any).reconnectDelay, 1_000, 'handshake completo reseta o backoff');
  svc2.onModuleDestroy();
}

// --- F3: status gigante é cortado antes de ir pro socket ---
{
  const muitos = Array.from({ length: 5_000 }, (_, i) => ({
    id: `srv-${String(i).padStart(6, '0')}-${'x'.repeat(24)}`,
    name: `Servidor de produção número ${i} ${'y'.repeat(48)}`,
    status: 'ONLINE',
  }));
  const prismaGrande = { ...fakePrisma, server: { ...fakePrisma.server, findMany: async () => muitos } } as any;
  const svc = newSvc(prismaGrande);
  const ws = new FakeWs();
  (svc as any).makeSocket = () => ws;
  svc.connect();
  ws.emit('open');
  ws.sent.length = 0;
  await svc.tick();
  const evt = JSON.parse(ws.sent[0]);
  assert.equal(evt.data.servers.length, 200, 'a lista de servidores é cortada em 200');
  assert.ok(JSON.stringify(evt.data).length <= 512 * 1024, 'o payload enviado fica abaixo do teto');
  svc.onModuleDestroy();
}

// --- F8: sem credencial no boot → agenda retry e conecta quando ela aparece ---
{
  let credencial = { adminUrl: '', licenseKey: '' };
  const settings = { resolve: async () => credencial } as any;
  const svc = newSvc(fakePrisma, settings);
  let made = 0;
  (svc as any).makeSocket = () => {
    made += 1;
    return new FakeWs();
  };
  await svc.onModuleInit();
  assert.equal(made, 0, 'sem credencial não abre socket');
  assert.notEqual((svc as any).credentialTimer, null, 'agendou nova tentativa');

  credencial = { adminUrl: 'http://cloud.example', licenseKey: 'LK-999' };
  await (svc as any).tryStart(); // simula o disparo do timer
  assert.equal(made, 1, 'com credencial disponível o canal sobe sem esperar restart');
  assert.equal((svc as any).licenseKey, 'LK-999');

  svc.onModuleDestroy();
  assert.equal((svc as any).credentialTimer, null, 'onModuleDestroy cancela o timer de credencial');
}

// --- versão nova publicada: só frame assinado dispara a verificação ---
{
  const { generateKeyPairPem, signFrameForTest } = await import('./control-signature.util');
  const keys = generateKeyPairPem();
  let checks = 0;
  const moduleRef: any = { get: () => ({ check: async () => void checks++ }) };
  const svc = new ControlChannelService(fakePrisma, fakeSettings, fakeVersion, moduleRef);
  (svc as any).controlPublicKey = keys.publicKeyPem;
  svc.handleFrame(JSON.stringify({ t: 'event', kind: 'version', version: '9.9.9' }));
  svc.handleFrame(JSON.stringify({ t: 'event', kind: 'version', version: '9.9.9', sig: 'falsa' }));
  assert.equal(checks, 0, 'sem assinatura válida não verifica');
  svc.handleFrame(JSON.stringify(signFrameForTest({ t: 'event', kind: 'version', version: '9.9.9' }, keys.privateKeyPem)));
  assert.equal(checks, 1, 'assinado pelo Velix Cloud verifica na hora');
}

await new Promise((r) => setImmediate(r));
assert.equal(unhandled, null, 'nenhuma rejeição não tratada durante o self-check');
console.log('control-channel.service self-check OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

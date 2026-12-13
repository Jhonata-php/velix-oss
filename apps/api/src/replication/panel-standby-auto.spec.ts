/** Self-check: npx ts-node src/replication/panel-standby-auto.spec.ts */
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autoPrepareStep, imageIdsCommand, parseImageIds, parseStandbyProbe, standbyNeed, standbyNeedKey, standbyProbeCommand, type StandbyInspect } from './panel-standby.util';

const dir = mkdtempSync(join(tmpdir(), 'velix-standby-auto-'));
writeFileSync(join(dir, '.env'), 'POSTGRES_PASSWORD=p\nVELIX_LOCAL_SERVER_ID=ns1\nVELIX_LOCAL_NAME=NS1\n');
process.env.VELIX_HOST_DIR = dir;
process.env.VELIX_CREDENTIAL_SECRET = '0123456789abcdef0123456789abcdef';
delete process.env.VELIX_PANEL_STANDBY;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PanelStandbyService } = require('./panel-standby.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { encryptCredential } = require('../ssh/crypto.util');

const IMGS = { 'velix-system-api:latest': 'sha256:a1', 'velix-system-web:latest': 'sha256:w1', 'postgres:16-alpine': 'sha256:p1' };
const imgOut = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k} ${v}`).join('\n');

// ---- partes puras ----------------------------------------------------------

assert.ok(imageIdsCommand().includes("docker image inspect -f '{{.Id}}' velix-system-api:latest"));
assert.ok(imageIdsCommand(true).includes('sudo docker image inspect') && imageIdsCommand(true).includes('postgres:16-alpine'));
assert.deepEqual(parseImageIds('velix-system-api:latest sha256:a\nvelix-system-web:latest \nlixo x\n'), { 'velix-system-api:latest': 'sha256:a', 'velix-system-web:latest': '' });
assert.equal(parseImageIds('ok'), null, 'sem as imagens na saída: não dá pra comparar');
assert.ok(standbyProbeCommand('/opt/velix/.panel-ready').startsWith('sudo cat /opt/velix/.panel-ready'));

const marker = (version: string, configHash = 'h') => JSON.stringify({ version, configHash, preparedAt: '2026-10-25T10:00:00.000Z' });
const probe = parseStandbyProbe(`${marker('1.40.70')}\n##img\n${imgOut(IMGS)}\n`);
assert.equal(probe.ready?.version, '1.40.70');
assert.deepEqual(probe.images, IMGS);
assert.deepEqual(parseStandbyProbe(marker('1.40.70')).images, null, 'sem a seção de imagens: desconhecido');
assert.equal(parseStandbyProbe('\n##img\n').ready, null);

const base: StandbyInspect = { ready: JSON.parse(marker('1.40.71')), version: '1.40.71', configHash: 'h', panelImages: IMGS, peerImages: IMGS };
assert.deepEqual(standbyNeed(base), { kind: 'skip' });
assert.deepEqual(standbyNeed({ ...base, ready: null }), { kind: 'full', reason: 'ainda não preparado' });
assert.deepEqual(standbyNeed({ ...base, ready: JSON.parse(marker('1.40.70')) }), { kind: 'full', reason: 'na versão 1.40.70, painel na 1.40.71' }, 'depois de atualizar');
// limpeza do Docker no reserva apagou as imagens que não rodam lá
assert.deepEqual(standbyNeed({ ...base, peerImages: { ...IMGS, 'velix-system-web:latest': '' } }), { kind: 'full', reason: 'imagens do painel faltando no reserva (web)' });
assert.deepEqual(standbyNeed({ ...base, peerImages: { ...IMGS, 'velix-system-api:latest': 'sha256:velha' } }), { kind: 'full', reason: 'imagens do reserva diferentes das do painel (api)' });
assert.deepEqual(standbyNeed({ ...base, peerImages: null }), { kind: 'skip' }, 'sem ler as imagens: não acusa');
assert.deepEqual(standbyNeed({ ...base, configHash: 'outra' }), { kind: 'config', reason: 'configuração do painel mudou' });

const old = { ...base, ready: JSON.parse(marker('1.40.70')) };
const key = standbyNeedKey(standbyNeed(old), old);
assert.equal(standbyNeedKey({ kind: 'skip' }, base), '');
assert.notEqual(standbyNeedKey(standbyNeed({ ...old, version: '1.40.72' }), { ...old, version: '1.40.72' }), key, 'versão nova = situação nova');
assert.deepEqual(autoPrepareStep({ need: standbyNeed(old), key, failedKey: null, running: false }), { run: true, pending: true });
assert.deepEqual(autoPrepareStep({ need: standbyNeed(old), key, failedKey: key, running: false }), { run: false, pending: false }, 'falhou nesta situação: não repete');
assert.deepEqual(autoPrepareStep({ need: standbyNeed(old), key, failedKey: 'outra', running: true }), { run: false, pending: true });
assert.deepEqual(autoPrepareStep({ need: { kind: 'skip' }, key: '', failedKey: null, running: false }), { run: false, pending: false });

// ---- serviço: preparo sozinho depois de atualizar -------------------------

const srv = (id: string, name: string, ip: string, isLocal: boolean) => ({ id, name, publicIp: ip, hostname: ip, sshUser: 'root', sshPort: 22, authMethod: 'PRIVATE_KEY', credentialEnc: encryptCredential('k'), isLocal });
const NS1 = srv('ns1', 'NS1', '10.0.0.1', true);
const NS2 = srv('ns2', 'NS2', '10.0.0.2', false);

function setup(o: { ready?: string; peerImages?: Record<string, string>; saveOk?: boolean; version?: string }) {
  const cmds: string[] = [];
  let version = o.version ?? '1.40.71';
  const prisma: any = {
    server: { findFirst: async () => NS1, findUnique: async ({ where }: any) => (where.id === 'ns2' ? NS2 : NS1) },
    serverMirror: { findUnique: async () => ({ targetServerId: 'ns2', promotedAt: null }) },
  };
  const ssh: any = {
    runCommand: async (h: any, c: string) => {
      cmds.push(`${h.host}: ${c}`);
      if (c.includes('##img')) return { ok: true, stdout: `${o.ready ?? ''}\n##img\n${imgOut(o.peerImages ?? {})}\n`, stderr: '' };
      if (c.includes('docker image inspect')) return { ok: true, stdout: imgOut(IMGS), stderr: '' };
      if (c.includes('docker save')) return o.saveOk === false ? { ok: false, stdout: '', stderr: 'no space left on device' } : { ok: true, stdout: '', stderr: '' };
      if (c.includes('docker load')) o.peerImages = { ...IMGS };
      return { ok: true, stdout: 'ok', stderr: '' };
    },
    uploadFile: async () => ({ ok: true }),
    writeRemoteFile: async (_h: any, path: string, content: string) => {
      if (path.endsWith('.panel-ready')) o.ready = content;
      return { ok: true };
    },
  };
  const svc = new PanelStandbyService(prisma, ssh, { getVersion: () => version });
  const saves = () => cmds.filter((c) => c.includes('docker save')).length;
  return { svc, cmds, o, saves, setVersion: (v: string) => (version = v) };
}

(async () => {
  // reserva pronto nesta versão: a conferência não mexe em nada
  const first = setup({});
  await first.svc.auto();
  assert.equal(first.saves(), 1, 'nunca preparado: prepara completo sozinho');
  const readyMarker = first.o.ready!;
  const t0 = setup({ ready: readyMarker, peerImages: IMGS });
  await t0.svc.auto();
  assert.equal(t0.saves(), 0);
  let st = await t0.svc.status();
  assert.equal(st.ready, true);
  assert.equal(st.issue, null);
  assert.equal(st.autoPending, false);

  // painel atualizou (1.40.71 → 1.40.72): sozinho, sem clique, e fica pronto
  const t1 = setup({ ready: readyMarker, peerImages: IMGS, version: '1.40.72' });
  st = await t1.svc.status();
  assert.equal(st.ready, false);
  assert.equal(st.issue, 'na versão 1.40.71, painel na 1.40.72');
  assert.equal(st.autoPending, true, 'a auto-correção espera esta tentativa');
  await t1.svc.auto();
  assert.equal(t1.saves(), 1);
  st = await t1.svc.status();
  assert.equal(st.ready, true);
  assert.equal(st.version, '1.40.72');
  assert.equal(st.error, null);

  // imagens apagadas no reserva (mesma versão): prepara completo de novo
  const t2 = setup({ ready: readyMarker, peerImages: { ...IMGS, 'velix-system-api:latest': '' } });
  assert.match((await t2.svc.status()).issue, /faltando no reserva \(api\)/);
  await t2.svc.auto();
  assert.equal(t2.saves(), 1);
  assert.equal((await t2.svc.status()).ready, true);

  // falhou: mostra o motivo e não tenta em loop — daí em diante é a auto-correção
  const t3 = setup({ ready: readyMarker, peerImages: IMGS, version: '1.40.72', saveOk: false });
  await t3.svc.auto();
  st = await t3.svc.status();
  assert.match(st.error, /empacotar as imagens: no space left on device/);
  assert.ok(st.errorAt);
  assert.equal(st.autoPending, false, 'tentativa automática já feita');
  await t3.svc.auto();
  await t3.svc.auto();
  assert.equal(t3.saves(), 1, 'uma tentativa só por situação');
  // a auto-correção (ou o botão) consegue: limpa o erro
  t3.o.saveOk = true;
  assert.equal((await t3.svc.prepare({ full: true }, () => undefined)).ok, true);
  st = await t3.svc.status();
  assert.equal(st.error, null);
  assert.equal(st.ready, true);

  // falhou numa versão; versão nova chega: tenta de novo sozinho
  const t4 = setup({ ready: readyMarker, peerImages: IMGS, version: '1.40.72', saveOk: false });
  await t4.svc.auto();
  t4.o.saveOk = true;
  t4.setVersion('1.40.73');
  assert.equal((await t4.svc.status()).autoPending, true);
  await t4.svc.auto();
  assert.equal(t4.saves(), 2);
  assert.equal((await t4.svc.status()).error, null);

  // consertado por fora: o erro velho sai da tela na próxima conferência
  const t5 = setup({ ready: readyMarker, peerImages: IMGS, version: '1.40.72', saveOk: false });
  await t5.svc.auto();
  t5.setVersion('1.40.71');
  await t5.svc.auto();
  assert.equal((await t5.svc.status()).error, null);
  assert.equal(t5.saves(), 1);

  // no painel reserva (depois de uma queda) não prepara nada
  process.env.VELIX_PANEL_STANDBY = 'true';
  const t6 = setup({});
  await t6.svc.auto();
  assert.equal(t6.cmds.length, 0);
  delete process.env.VELIX_PANEL_STANDBY;

  console.log('panel-standby-auto self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

/** Self-check: npx ts-node src/monitoring/container-alerts.spec.ts */
import assert from 'node:assert';
import { ThresholdAlertService } from './threshold-alert.service';
import { quietContainers, releaseQuiet } from './quiet-containers';

const sent: { title: string; body: string }[] = [];
const states = new Map<string, { openedAt: Date; lastSeenAt: Date }>();
const prisma: any = {
  alertThresholdPreference: { findMany: async () => [{ userId: 'u1', serverId: null, cpuPercent: null, memoryPercent: null, temperatureCelsius: null, dockerScope: 'all', dockerEnabled: true }] },
  // apps_strix é do NS1; o NS2 só guarda a cópia
  application: { findFirst: async ({ where }: any) => (JSON.stringify(where).includes('apps_strix') ? { serverId: 'ns1' } : null) },
  server: { findUnique: async ({ where }: any) => ({ name: where.id.toUpperCase(), isLocal: false }) },
  // apps_loja está no meio de um deploy no NS1
  projectDeploymentRun: { count: async ({ where }: any) => (deployingNow && JSON.stringify(where).includes(deployingNow) ? 1 : 0) },
  alertState: {
    findUnique: async ({ where }: any) => states.get(where.fingerprint) ?? null,
    create: async ({ data }: any) => states.set(data.fingerprint, { openedAt: new Date(), lastSeenAt: new Date() }),
  },
};
let deployingNow: string | null = 'apps_loja';
const push: any = { sendToUser: async (_u: string, m: any) => sent.push(m) };
const svc = new ThresholdAlertService(prisma, push);
const ev = (name: string) => ({ kind: 'crashed', containerName: name, containerId: 'x', exitCode: 1 }) as any;

(async () => {
  // painel acabou de subir: a cerca parando containers não vira alerta
  await svc.handleDockerEvent('ns1', ev('outro_container'));
  assert.equal(sent.length, 0, 'nos primeiros 5 min depois de subir, parada de container não avisa');
  const realUptime = process.uptime;
  process.uptime = () => 3600;

  await svc.handleDockerEvent('ns2', ev('apps_strix'));
  assert.equal(sent.length, 0, 'cópia preparada no NS2 parando/travando não avisa');

  quietContainers(['apps_strix'], 60_000);
  await svc.handleDockerEvent('ns1', ev('apps_strix'));
  assert.equal(sent.length, 0, 'em silêncio (mudança/preparo) não avisa');
  releaseQuiet(['apps_strix'], -1);

  await svc.handleDockerEvent('ns1', ev('apps_strix'));
  await svc.handleDockerEvent('ns1', ev('apps_strix'));
  await svc.handleDockerEvent('ns1', ev('apps_strix'));
  assert.equal(sent.length, 1, 'travando em loop: um aviso só');
  assert.ok(sent[0].title.includes('NS1'));

  await svc.handleDockerEvent('ns1', ev('outro_container'));
  assert.equal(sent.length, 2, 'container diferente avisa normalmente');

  await svc.handleDockerEvent('ns1', ev('apps_loja'));
  assert.equal(sent.length, 2, 'container trocado pelo deploy do próprio app não avisa');

  // CPU a 100% por 2 min seguidos: durante deploy não avisa, fora dele sim.
  prisma.alertThresholdPreference.findMany = async () => [{ userId: 'u1', serverId: null, cpuPercent: 80, memoryPercent: null, temperatureCelsius: null, dockerScope: 'all', dockerEnabled: false }];
  const realNow = Date.now;
  let t = realNow();
  Date.now = () => t;
  const busyCpu = async (server: string) => {
    let total = 0;
    for (let i = 0; i < 30; i++) {
      total += 1000;
      t += 5000;
      await svc.handleSample(server, { cpuTotal: total, cpuIdle: 0, memTotalKb: null, memAvailKb: null, temperatureCelsius: null });
    }
  };
  deployingNow = '"serverId":"ns3"';
  await busyCpu('ns3');
  assert.equal(sent.length, 2, 'CPU alta durante deploy não avisa');
  deployingNow = null;
  await busyCpu('ns4');
  Date.now = realNow;
  assert.equal(sent.length, 3, 'CPU alta sem deploy avisa');
  assert.ok(sent[2].title.startsWith('CPU alta'));
  process.uptime = realUptime;
  console.log('container-alerts self-check OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

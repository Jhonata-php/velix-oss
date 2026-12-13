/** Self-check: npx ts-node src/auto-heal/auto-heal.service.spec.ts */
import assert from 'node:assert';
process.env.VELIX_CREDENTIAL_SECRET = '0123456789abcdef0123456789abcdef';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AutoHealService } = require('./auto-heal.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { encryptCredential } = require('../ssh/crypto.util');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CONFIRM_MS, RULES } = require('./auto-heal.util');

const srv = (id: string, name: string, ip: string, isLocal: boolean) => ({
  id, name, publicIp: ip, hostname: ip, sshUser: 'root', sshPort: 22, authMethod: 'PRIVATE_KEY', credentialEnc: encryptCredential('k'), isLocal, dockerInstalled: true, status: 'ONLINE',
});
const NS1 = srv('ns1', 'NS1', '10.0.0.1', true);
const NS2 = srv('ns2', 'NS2', '10.0.0.2', false);

function probe(traefik: string) {
  return [
    `C velix-traefik ${traefik === 'missing' ? 'missing' : `${traefik}|traefik|/opt/velix/traefik|traefik`}`,
    'C velix-pages running|velix-pages|/opt/velix/traefik/pages|pages',
    'C velix-postgres running|velix-system|/opt/velix|postgres',
    'C velix-web running|velix-system|/opt/velix|web',
    'F traefik 1',
    'F pages 1',
    'F shared ',
    'U inactive',
    '##end',
  ].join('\n');
}

/** Só uma regra ligada por teste. */
function only(rule: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ rules: Object.fromEntries(RULES.map((r: string) => [r, r === rule ? 'fix' : 'off'])), ...extra });
}

function setup(o: { settings: string; traefik?: () => string; upOk?: boolean; busy?: boolean; safe?: boolean; readiness?: any; optimize?: () => any; standby?: any }) {
  const states = new Map<string, any>();
  const events: any[] = [];
  const notices: any[] = [];
  const ups: string[] = [];
  let traefik = 'exited';
  const prisma: any = {
    setting: { findUnique: async () => ({ key: 'auto-heal', value: o.settings }) },
    autoHealState: {
      findMany: async (q?: any) => [...states.values()].filter((s) => !q?.where?.rule || s.rule === q.where.rule),
      findUnique: async (q: any) => states.get(q.where.key) ?? null,
      create: async (q: any) => {
        const s = { attempts: 0, lastAttemptAt: null, nextAttemptAt: null, gaveUpAt: null, lastError: null, waiting: null, alert: false, ...q.data };
        states.set(s.key, s);
        return { ...s };
      },
      update: async (q: any) => Object.assign(states.get(q.where.key), q.data),
      delete: async (q: any) => states.delete(q.where.key),
      deleteMany: async () => ({ count: 0 }),
    },
    autoHealEvent: { create: async (q: any) => events.push(q.data), deleteMany: async () => ({ count: 0 }), findMany: async () => events },
    server: {
      findMany: async () => [NS1, NS2],
      findFirst: async () => NS1,
      findUnique: async (q: any) => [NS1, NS2].find((s) => s.id === q.where.id) ?? null,
      findUniqueOrThrow: async (q: any) => [NS1, NS2].find((s) => s.id === q.where.id),
    },
  };
  const ssh: any = {
    runCommand: async (opts: any, cmd: string) => {
      if (cmd.includes('##end')) {
        // só o NS2 tem o Traefik parado
        return { ok: true, stdout: opts.host === '10.0.0.2' ? probe(o.traefik?.() ?? traefik) : probe('running'), stderr: '' };
      }
      if (cmd.includes('docker compose')) {
        ups.push(cmd);
        if (o.upOk !== false) traefik = 'running';
        return o.upOk === false ? { ok: false, stdout: '', stderr: 'Error: port 80 already allocated' } : { ok: true, stdout: '', stderr: '' };
      }
      return { ok: true, stdout: '', stderr: '' };
    },
  };
  const exclusiveCalls: string[] = [];
  const replication: any = {
    isBusy: () => !!o.busy,
    routesSafeNow: async () => o.safe !== false,
    runExclusive: async (id: string, fn: () => Promise<unknown>) => {
      exclusiveCalls.push(id);
      return fn();
    },
    optimizeDatabases: o.optimize ?? (async () => ({ ok: true, optimized: ['App / db'], failed: [] })),
  };
  const readiness: any = o.readiness ?? { get: async () => ({ pairs: [] }) };
  const svc = new AutoHealService(prisma, ssh, replication, readiness, o.standby ?? {}, {}, {}, { notify: async (c: any) => notices.push(c) });
  svc.settleMs = 0;
  const age = () => {
    // finge que o problema já foi visto há mais tempo que a confirmação e que o intervalo passou
    for (const s of states.values()) {
      s.firstSeenAt = new Date(Date.now() - CONFIRM_MS - 1000);
      if (s.nextAttemptAt) s.nextAttemptAt = new Date(Date.now() - 1000);
    }
  };
  const run = async () => {
    await svc.cycle();
    await svc.idle();
  };
  return { svc, states, events, notices, ups, age, run, exclusiveCalls };
}

(async () => {
  delete process.env.VELIX_PANEL_STANDBY;
  const KEY = 'containers:ns2:velix-traefik';

  // 1. Traefik parado no NS2: confirma, conserta, confere, registra e avisa
  {
    const t = setup({ settings: only('containers') });
    await t.run();
    assert.equal(t.states.get(KEY)?.waiting, 'confirmando (pode ser um reinício normal)');
    assert.equal(t.ups.length, 0, 'visto agora: ainda não mexe');
    t.age();
    await t.run();
    assert.equal(t.ups.length, 1);
    assert.equal(t.ups[0], `cd '/opt/velix/traefik' && sudo docker compose -p 'traefik' up -d 'traefik'`);
    assert.ok(!t.ups[0].includes('remove-orphans'));
    assert.deepEqual(t.exclusiveCalls, ['ns2'], 'mesma trava das operações de replicação');
    assert.equal(t.states.size, 0, 'resolvido some da lista');
    assert.equal(t.events.length, 1);
    assert.equal(t.events[0].outcome, 'fixed');
    assert.equal(t.events[0].serverName, 'NS2');
    assert.match(t.events[0].title, /Traefik parado em NS2/);
    assert.equal(t.notices.length, 1);
    assert.match(t.notices[0].title, /^Velix consertou: Traefik parado em NS2$/);
    assert.equal(t.notices[0].fingerprint, `autoheal-fixed:${KEY}`);
  }

  // 2. Limite de tentativas: 3 e para — alerta aberto, sem loop
  {
    const t = setup({ settings: only('containers'), upOk: false });
    await t.run();
    for (let i = 0; i < 3; i++) {
      t.age();
      await t.run();
    }
    assert.equal(t.ups.length, 3);
    const s = t.states.get(KEY);
    assert.equal(s.attempts, 3);
    assert.ok(s.gaveUpAt, 'desistiu');
    assert.equal(s.alert, true, 'alerta normal aberto');
    assert.match(s.lastError, /port 80 already allocated/);
    assert.deepEqual(t.events.map((e) => e.outcome), ['failed', 'failed', 'gave-up']);
    for (let i = 0; i < 4; i++) {
      t.age();
      await t.run();
    }
    assert.equal(t.ups.length, 3, 'depois de desistir não tenta mais');
    assert.equal(t.notices.length, 0, 'nada de "consertou"');
  }

  // 2b. intervalo crescente: sem envelhecer o próximo horário, não tenta de novo
  {
    const t = setup({ settings: only('containers'), upOk: false });
    await t.run();
    t.age();
    await t.run();
    assert.equal(t.ups.length, 1);
    const next = t.states.get(KEY).nextAttemptAt.getTime();
    assert.ok(next - Date.now() > 4 * 60_000, 'próxima em ~5 min');
    await t.run();
    assert.equal(t.ups.length, 1, 'esperando o intervalo');
    assert.match(t.states.get(KEY).waiting, /próxima tentativa às/);
  }

  // 3. Não conserta durante operação em andamento no servidor
  {
    const t = setup({ settings: only('containers'), busy: true });
    await t.run();
    t.age();
    await t.run();
    assert.equal(t.ups.length, 0);
    assert.match(t.states.get(KEY).waiting, /operação em andamento/);
    assert.equal(t.states.get(KEY).attempts, 0, 'espera não conta tentativa');
  }

  // 4. Troca do cluster em andamento (ou painel acabou de subir): nem confere
  {
    const t = setup({ settings: only('containers'), safe: false });
    await t.run();
    assert.equal(t.states.size, 0);
    process.env.VELIX_PANEL_STANDBY = 'true';
    const t2 = setup({ settings: only('containers') });
    await t2.run();
    assert.equal(t2.states.size, 0, 'painel rodando no reserva');
    delete process.env.VELIX_PANEL_STANDBY;
  }

  // 5. Só avisar: abre alerta depois de confirmado, nunca mexe
  {
    const t = setup({ settings: JSON.stringify({ rules: Object.fromEntries(RULES.map((r: string) => [r, r === 'containers' ? 'notify' : 'off'])) }) });
    await t.run();
    assert.equal(t.states.get(KEY).alert, false);
    t.age();
    await t.run();
    assert.equal(t.ups.length, 0);
    assert.equal(t.states.get(KEY).alert, true);
    assert.deepEqual(t.events.map((e) => e.outcome), ['detected']);
    await t.run();
    assert.equal(t.events.length, 1, 'registra uma vez só');
    // "Consertar agora" na tela é a confirmação
    const r = await t.svc.fixNow(KEY, 'u1');
    assert.deepEqual(r, { ok: true });
    assert.equal(t.ups.length, 1);
    assert.equal(t.events[1].trigger, 'manual');
    assert.equal(t.events[1].userId, 'u1');
  }

  // 6. Resolveu sozinho (alguém subiu na mão): some sem conserto
  {
    let st = 'exited';
    const t = setup({ settings: only('containers'), traefik: () => st });
    await t.run();
    st = 'running';
    await t.run();
    assert.equal(t.states.size, 0);
    assert.equal(t.events.length, 0, 'nada a registrar');
  }

  // 7. Banco no modo antigo: só dentro da janela de manutenção
  {
    const readiness = (slow: () => boolean) => ({
      get: async () => ({
        pairs: [
          {
            nodes: [{ id: 'ns1', name: 'NS1' }, { id: 'ns2', name: 'NS2' }],
            items: [
              {
                key: 'databases',
                details: [{ level: slow() ? 'fail' : 'ok', text: 'NS1: App / db grava no modo antigo (sem CoW ou com compressão).' }],
                actions: slow() ? [{ kind: 'optimize-databases', serverId: 'ns1', label: 'Ajustar agora em NS1' }] : [],
              },
            ],
          },
        ],
      }),
    });
    const h = new Date().getHours();
    const hh = (x: number) => `${String((x + 24) % 24).padStart(2, '0')}:00`;
    let slow = true;
    let optimized = 0;
    const optimize = async () => {
      optimized++;
      slow = false;
      return { ok: true, optimized: ['App / db'], failed: [] };
    };
    const out = setup({ settings: only('databases', { window: { start: hh(h + 2), end: hh(h + 3) } }), readiness: readiness(() => slow), optimize });
    await out.run();
    out.age();
    await out.run();
    assert.equal(optimized, 0, 'fora da janela não mexe no banco');
    assert.match(out.states.get('databases:ns1').waiting, /aguardando a janela de manutenção/);

    const inside = setup({ settings: only('databases', { window: { start: hh(h), end: hh(h + 1) } }), readiness: readiness(() => slow), optimize });
    await inside.run();
    inside.age();
    await inside.run();
    assert.equal(optimized, 1, 'dentro da janela ajusta');
    assert.equal(inside.events[0].outcome, 'fixed');
    assert.match(inside.events[0].detail, /App \/ db/);
  }

  // 8. Painel reserva: espera a tentativa automática depois de atualizar; ela
  //    falhou, a auto-correção tenta com limite e abre o alerta com o motivo
  {
    const st: any = { peer: 'NS2', reachable: true, ready: false, version: '1.40.70', panelVersion: '1.40.71', error: null, running: false, issue: 'na versão 1.40.70, painel na 1.40.71', autoPending: true };
    let prepares = 0;
    const standby = {
      status: async () => ({ ...st }),
      standbyUpdaterActive: async () => true,
      prepare: async () => {
        prepares++;
        st.error = 'empacotar as imagens: no space left on device';
        return { ok: false, error: st.error };
      },
    };
    const t = setup({ settings: only('panel-standby'), standby });
    await t.run();
    t.age();
    await t.run();
    assert.equal(t.states.size, 0, 'tentativa automática pendente: não é problema ainda');
    assert.equal(prepares, 0);
    // a automática falhou
    st.autoPending = false;
    st.error = 'empacotar as imagens: no space left on device';
    await t.run();
    assert.match(t.states.get('panel-standby').detail, /último preparo falhou: empacotar as imagens/);
    for (let i = 0; i < 4; i++) {
      t.age();
      await t.run();
    }
    assert.equal(prepares, 3, 'no máximo 3 tentativas — sem loop');
    const s = t.states.get('panel-standby');
    assert.ok(s.gaveUpAt && s.alert, 'desistiu e abriu o alerta');
    assert.ok(t.events.some((e: any) => e.outcome === 'gave-up' && /no space left/.test(e.detail)));
    // atualização nova: a automática volta a tentar; o alerta fica aberto até o reserva ficar pronto
    st.autoPending = true;
    st.error = null;
    await t.run();
    assert.equal(prepares, 3, 'espera a automática');
    assert.ok(t.states.has('panel-standby'));
    Object.assign(st, { autoPending: false, issue: null, ready: true, version: '1.40.71' });
    await t.run();
    assert.equal(t.states.has('panel-standby'), false, 'pronto: fecha');
    assert.equal(t.events.at(-1).outcome, 'fixed');
  }

  // 9. Tudo desligado: não confere nada
  {
    const t = setup({ settings: JSON.stringify({ enabled: false }) });
    await t.run();
    assert.equal(t.states.size, 0);
    assert.equal(t.ups.length, 0);
  }

  console.log('auto-heal.service: ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

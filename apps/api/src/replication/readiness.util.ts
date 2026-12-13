/**
 * "Pronto para failover?" — checklist por par do cluster. No teste real de
 * 17/10 cada problema só apareceu na hora da queda (bancos sem CoW travando o
 * kernel, imagem de 20 GB cheia, painel reserva sem atualizador, vigia
 * desatualizado); aqui eles aparecem antes. Tudo puro: o serviço junta uma
 * leitura SSH por nó (readinessProbeCommand) e o que já está no banco.
 */
import { capacityProbeCommand, formatGb, HOST_RESERVE_BYTES, imageLow, parseCapacityProbe, planAutoGrow } from './btrfs-prep.util';
import { nocowStatusCommand, slowDirs } from './nocow.util';
import { NODE_DIR, NODE_UNIT } from './repl-paths';

export type ReadinessLevel = 'ok' | 'warn' | 'fail';

export type ReadinessAction =
  | { kind: 'optimize-databases'; serverId: string; label: string }
  | { kind: 'prepare-standby'; serverId: string; label: string }
  | { kind: 'move-panel'; serverId: string; label: string }
  | { kind: 'sync-agents'; label: string };

export interface ReadinessItem {
  key: 'replication' | 'databases' | 'space' | 'panel-standby' | 'agent' | 'peers' | 'updater';
  title: string;
  level: ReadinessLevel;
  /** Uma linha por nó/sentido, com o que foi visto. */
  details: { level: ReadinessLevel; text: string }[];
  /** Por que isso importa numa queda. */
  why: string;
  /** O que fazer quando não está ok (null quando está). */
  fix: string | null;
  actions: ReadinessAction[];
}

export interface PairReadiness {
  nodes: { id: string; name: string }[];
  level: ReadinessLevel;
  items: ReadinessItem[];
  checkedAt: string;
}

const SECTIONS = ['cap', 'timer', 'boot', 'hash', 'peer', 'updater', 'nocow'] as const;
type Section = (typeof SECTIONS)[number];
export type ProbeOutput = Record<Section, string>;

/** Uma ida só por nó: espaço, vigia, como ele vê o par, atualizador e modo dos bancos. */
export function readinessProbeCommand(dbDirs: string[]): string {
  const part: Record<Section, string> = {
    cap: capacityProbeCommand(),
    timer: `systemctl is-active ${NODE_UNIT}.timer 2>/dev/null`,
    boot: `systemctl is-enabled ${NODE_UNIT}-boot.service 2>/dev/null`,
    hash: `sudo cat ${NODE_DIR}/.sync-hash 2>/dev/null`,
    peer: `sudo cat ${NODE_DIR}/peer-state 2>/dev/null`,
    updater: 'systemctl is-active velix-updater.path 2>/dev/null',
    nocow: nocowStatusCommand(dbDirs),
  };
  return SECTIONS.map((s) => `echo '##${s}'; ${part[s]}`).join('; ') + "; echo '##end'";
}

/** null = a saída não chegou inteira (sem acesso ao nó ou SSH caiu no meio). */
export function parseReadinessProbe(stdout: string): ProbeOutput | null {
  if (!/^##end$/m.test(stdout)) return null;
  const out = Object.fromEntries(SECTIONS.map((s) => [s, ''])) as ProbeOutput;
  let cur: Section | null = null;
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^##(\w+)$/);
    if (m) {
      cur = (SECTIONS as readonly string[]).includes(m[1]) ? (m[1] as Section) : null;
      continue;
    }
    if (cur) out[cur] += (out[cur] ? '\n' : '') + line;
  }
  for (const s of SECTIONS) out[s] = out[s].trim();
  return out;
}

export interface ReadinessNodeInput {
  id: string;
  name: string;
  /** Saída do readinessProbeCommand já lida; null = sem acesso. */
  probe: ProbeOutput | null;
  /** Bancos replicados que rodam neste nó (pastas dos volumes). */
  dbs: { label: string; dirs: string[] }[];
  /** Hash que o painel gravou na última sincronização do vigia (null = ainda não sincronizou desde que o painel subiu). */
  expectedHash: string | null;
  /** Erro da última sincronização do vigia neste nó. */
  agentSyncError: string | null;
  /** O painel roda (ou subiria, no reserva) aqui. */
  panelRole: 'origin' | 'standby' | null;
}

export interface ReadinessMirrorInput {
  sourceName: string;
  targetName: string;
  health: 'PREPARING' | 'SYNCING' | 'HEALTHY' | 'DEGRADED' | 'ERROR' | 'PROMOTED';
  lastSyncAt: Date | null;
  lastSyncError: string | null;
}

export interface ReadinessStandbyInput {
  /** O painel está rodando no reserva agora (depois de uma queda). */
  runningOnStandby: boolean;
  /** No reserva com a origem excluída ou sem o painel instalado: não há devolução — só "tornar este o servidor do painel". */
  homeGone?: boolean;
  panelServerId: string;
  status: {
    peer: string | null;
    /** false = sem acesso ao reserva agora. */
    reachable?: boolean;
    ready: boolean;
    version: string | null;
    panelVersion: string;
    preparedAt: string | null;
    error: string | null;
    running: boolean;
    /** O que falta (versão, imagens, marcador) — null quando pronto. */
    issue?: string | null;
    /** O preparo automático ainda vai tentar (em até 5 min). */
    autoPending?: boolean;
  } | null;
}

export interface ReadinessInput {
  nodes: [ReadinessNodeInput, ReadinessNodeInput];
  mirrors: ReadinessMirrorInput[];
  /** Só no par do servidor do painel. */
  standby: ReadinessStandbyInput | null;
}

const RANK: Record<ReadinessLevel, number> = { ok: 0, warn: 1, fail: 2 };
export function worst(levels: ReadinessLevel[]): ReadinessLevel {
  return levels.reduce<ReadinessLevel>((w, l) => (RANK[l] > RANK[w] ? l : w), 'ok');
}

function ago(d: Date | string, now: number): string {
  const min = Math.max(0, Math.round((now - new Date(d).getTime()) / 60_000));
  if (min < 1) return 'agora há pouco';
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `há ${h} h` : `há ${Math.round(h / 24)} dias`;
}

function item(base: Omit<ReadinessItem, 'level' | 'fix' | 'actions'>, fix: string, actions: ReadinessAction[] = []): ReadinessItem {
  const level = worst(base.details.map((d) => d.level));
  return { ...base, level, fix: level === 'ok' ? null : fix, actions: level === 'ok' ? [] : actions };
}

const noAccess = (n: ReadinessNodeInput) => ({ level: 'fail' as const, text: `${n.name}: sem acesso SSH agora — não deu pra conferir.` });

function replicationItem(input: ReadinessInput, now: number): ReadinessItem {
  const details: ReadinessItem['details'] = input.mirrors.map((m) => {
    const dir = `${m.sourceName} → ${m.targetName}`;
    switch (m.health) {
      case 'HEALTHY':
        return { level: 'ok', text: `${dir}: em dia${m.lastSyncAt ? `, último ciclo ${ago(m.lastSyncAt, now)}` : ''}.` };
      case 'PREPARING':
      case 'SYNCING':
        return { level: 'warn', text: `${dir}: primeira cópia ainda em andamento.` };
      case 'PROMOTED':
        return { level: 'warn', text: `${dir}: ${m.targetName} assumiu os projetos — a cópia volta ao normal depois da devolução.` };
      case 'ERROR':
        return { level: 'fail', text: `${dir}: o preparo da replicação falhou${m.lastSyncError ? ` (${m.lastSyncError})` : ''}.` };
      default:
        return {
          level: 'fail',
          text: `${dir}: ${m.lastSyncError ?? 'sem ciclo recente'}${m.lastSyncAt ? ` — último ciclo ${ago(m.lastSyncAt, now)}` : ''}.`,
        };
    }
  });
  const names = input.nodes.map((n) => n.name);
  for (const [a, b] of [names, [...names].reverse()]) {
    if (!input.mirrors.some((m) => m.sourceName === a)) details.push({ level: 'warn', text: `${a} não tem cópia em ${b}: se ${a} cair, os projetos dele param.` });
  }
  return item(
    {
      key: 'replication',
      title: 'Replicação em dia',
      details,
      why: 'Na queda o outro nó sobe a última cópia recebida — o que não chegou até lá se perde.',
    },
    'Abra o card de replicação do servidor com problema: o erro do último ciclo aparece lá. Sem ciclo recente, confira o timer velix-repl no servidor de origem.',
  );
}

function databasesItem(input: ReadinessInput): ReadinessItem {
  const details: ReadinessItem['details'] = [];
  const actions: ReadinessAction[] = [];
  for (const n of input.nodes) {
    if (!n.dbs.length) continue;
    if (!n.probe) {
      details.push(noAccess(n));
      continue;
    }
    const slow = new Set(slowDirs(n.probe.nocow, n.dbs.flatMap((d) => d.dirs)));
    const bad = n.dbs.filter((d) => d.dirs.some((dir) => slow.has(dir))).map((d) => d.label);
    if (bad.length) {
      details.push({ level: 'fail', text: `${n.name}: ${bad.join(', ')} ${bad.length === 1 ? 'grava' : 'gravam'} no modo antigo (sem CoW ou com compressão).` });
      actions.push({ kind: 'optimize-databases', serverId: n.id, label: `Ajustar agora em ${n.name}` });
    } else {
      details.push({ level: 'ok', text: `${n.name}: ${n.dbs.length} banco(s) replicado(s) no modo certo.` });
    }
  }
  if (!details.length) details.push({ level: 'ok', text: 'Nenhum banco de dados replicado.' });
  return item(
    {
      key: 'databases',
      title: 'Bancos no modo certo',
      details,
      why: 'Banco sem CoW travou o kernel no btrfs no teste de 17/10 (o servidor inteiro parou); com compressão cada escrita pesa na CPU e no disco.',
    },
    '"Ajustar agora" copia cada banco para uma pasta no modo certo — cada um fica parado ~1 min por GB, e volta pros dados originais sozinho se não subir.',
    actions,
  );
}

function spaceItem(input: ReadinessInput): ReadinessItem {
  const details: ReadinessItem['details'] = input.nodes.map((n) => {
    if (!n.probe) return noAccess(n);
    const p = parseCapacityProbe(n.probe.cap);
    if (!p || p.imageSize <= 0) return { level: 'fail', text: `${n.name}: não consegui medir o armazenamento replicado (a imagem está montada?).` };
    const inside = `${formatGb(p.fsFree)} livres de ${formatGb(p.imageSize)} na cópia`;
    const host = `${formatGb(p.hostAvail)} livres no disco`;
    if (p.hostAvail < HOST_RESERVE_BYTES) return { level: 'fail', text: `${n.name}: disco do servidor quase cheio — ${host}.` };
    if (imageLow(p)) {
      const grow = planAutoGrow(p);
      return grow
        ? { level: 'warn', text: `${n.name}: ${inside} — cresce sozinha para ${grow} GB em até 2 min (${host}).` }
        : { level: 'fail', text: `${n.name}: ${inside} e o disco não tem folga pra ela crescer (${host}).` };
    }
    if (p.hostAvail < 2 * HOST_RESERVE_BYTES) return { level: 'warn', text: `${n.name}: ${inside}, mas só ${host}.` };
    return { level: 'ok', text: `${n.name}: ${inside}, ${host}.` };
  });
  return item(
    {
      key: 'space',
      title: 'Espaço nos dois nós',
      details,
      why: 'No teste de 17/10 a imagem de 20 GB encheu e derrubou os bancos. Na queda o nó que fica roda os projetos dos dois — e a imagem é esparsa: tudo que entra nela ocupa o disco do servidor.',
    },
    'Libere espaço no disco do servidor (imagens Docker sem uso, backups locais antigos) ou aumente o disco. Com folga no disco a cópia cresce sozinha.',
  );
}

function standbyItem(s: ReadinessStandbyInput, now: number): ReadinessItem {
  const st = s.status;
  let d: { level: ReadinessLevel; text: string };
  if (s.runningOnStandby && s.homeGone)
    d = { level: 'fail', text: 'O servidor de origem do painel foi excluído ou não tem mais o painel instalado, e o painel segue aqui como reserva, sem cópia em outro nó. Use "Tornar este o servidor do painel" na faixa do topo.' };
  else if (s.runningOnStandby) d = { level: 'warn', text: 'O painel está rodando no servidor reserva agora — volta a ter reserva depois da devolução.' };
  else if (!st?.peer) d = { level: 'fail', text: 'O servidor do painel não tem cópia em outro nó — não há onde o painel subir.' };
  else if (st.running) d = { level: 'warn', text: `Preparando o painel reserva em ${st.peer} agora.` };
  else if (st.reachable === false) d = { level: 'fail', text: `${st.peer}: sem acesso SSH agora — não deu pra conferir o painel reserva.` };
  else if (st.autoPending && st.issue) d = { level: 'warn', text: `Reserva em ${st.peer}: ${st.issue} — o Velix prepara sozinho em até 5 min.` };
  else if (st.error) d = { level: 'fail', text: `Último preparo em ${st.peer} falhou: ${st.error}` };
  else if (st.issue) d = { level: 'fail', text: `Reserva em ${st.peer}: ${st.issue}.` };
  else if (!st.version) d = { level: 'fail', text: `Painel reserva ainda não preparado em ${st.peer}.` };
  else if (st.version !== st.panelVersion) d = { level: 'fail', text: `Reserva em ${st.peer} na versão ${st.version}, painel na ${st.panelVersion}.` };
  else d = { level: 'ok', text: `Pronto em ${st.peer}, versão ${st.version}${st.preparedAt ? ` (preparado ${ago(st.preparedAt, now)})` : ''}.` };
  return item(
    {
      key: 'panel-standby',
      title: 'Painel reserva pronto',
      details: [d],
      why: 'Se o servidor do painel cair, o vigia do outro nó sobe esta cópia do painel. Em outra versão, subiria código diferente contra o banco já migrado.',
    },
    'Ele se prepara sozinho depois de cada atualização (e confere a cada 5 min). Se falhar, a auto-correção tenta de novo algumas vezes e abre um alerta com o motivo; "Preparar painel reserva" tenta na hora e mostra o log.',
    s.runningOnStandby
      ? []
      : [
          { kind: 'prepare-standby', serverId: s.panelServerId, label: 'Preparar painel reserva' },
          ...(d.level === 'ok' && st?.peer ? [{ kind: 'move-panel' as const, serverId: s.panelServerId, label: `Mover o painel para ${st.peer}` }] : []),
        ],
  );
}

function agentItem(input: ReadinessInput): ReadinessItem {
  const details: ReadinessItem['details'] = input.nodes.map((n) => {
    if (!n.probe) return noAccess(n);
    const issues: string[] = [];
    let level: ReadinessLevel = 'ok';
    const bump = (l: ReadinessLevel, t: string) => {
      issues.push(t);
      level = worst([level, l]);
    };
    if (!n.probe.hash) bump('fail', 'vigia nunca instalado');
    else if (n.expectedHash && n.probe.hash !== n.expectedHash) bump('fail', `desatualizado${n.agentSyncError ? ` (${n.agentSyncError})` : ''}`);
    else if (!n.expectedHash) bump('warn', n.agentSyncError ? `última atualização falhou (${n.agentSyncError})` : 'aguardando a primeira conferência desde que o painel subiu');
    if (n.probe.timer !== 'active') bump('fail', `timer ${NODE_UNIT}.timer ${n.probe.timer || 'ausente'}`);
    if (n.probe.boot !== 'enabled') bump('fail', `unidade de boot ${n.probe.boot || 'ausente'}`);
    return { level, text: `${n.name}: ${issues.length ? issues.join('; ') : 'atualizado e ativo'}.` };
  });
  return item(
    {
      key: 'agent',
      title: 'Vigia atualizado e ativo',
      details,
      why: 'É o vigia que assume os projetos na queda, mesmo com o painel fora do ar. Sem o timer ele não confere o outro; sem a unidade de boot o nó que volta religa projetos que o outro já assumiu.',
    },
    'Use "Atualizar vigias": regrava o vigia, a configuração e liga o timer e a unidade de boot nos dois nós.',
    [{ kind: 'sync-agents', label: 'Atualizar vigias' }],
  );
}

function peersItem(input: ReadinessInput): ReadinessItem {
  const details: ReadinessItem['details'] = input.nodes.map((n, i) => {
    if (!n.probe) return noAccess(n);
    const other = input.nodes[1 - i].name;
    const [state] = n.probe.peer.split(/\s+/);
    switch (state) {
      case 'up':
        return { level: 'ok', text: `${n.name} vê ${other}.` };
      case 'ssh-down':
        return { level: 'warn', text: `${n.name} não entra por SSH em ${other} (o site responde, então não assume).` };
      case 'down':
        return { level: 'fail', text: `${n.name} acha que ${other} caiu.` };
      case 'isolated':
        return { level: 'fail', text: `${n.name} está sem internet — não assumiria nada.` };
      default:
        return { level: 'warn', text: `${n.name}: o vigia ainda não conferiu ${other}.` };
    }
  });
  return item(
    {
      key: 'peers',
      title: 'Os dois nós se enxergando',
      details,
      why: 'Cada vigia só assume quando vê a queda do outro de verdade. Um nó que já não enxerga o par agora pode assumir sem queda — ou não conseguir avisar e cercar o outro na hora.',
    },
    'Confira a rede entre os dois: a porta SSH de cada um liberada para o IP do outro e a chave do vigia autorizada ("Atualizar vigias" refaz a chave).',
    [{ kind: 'sync-agents', label: 'Atualizar vigias' }],
  );
}

function updaterItem(input: ReadinessInput): ReadinessItem {
  const details: ReadinessItem['details'] = input.nodes
    .filter((n) => n.panelRole)
    .map((n) => {
      const where = n.panelRole === 'origin' ? 'servidor do painel' : 'reserva';
      if (!n.probe) return noAccess(n);
      return n.probe.updater === 'active'
        ? { level: 'ok', text: `${n.name} (${where}): velix-updater.path ativo.` }
        : { level: 'fail', text: `${n.name} (${where}): velix-updater.path ${n.probe.updater || 'ausente'}.` };
    });
  return item(
    {
      key: 'updater',
      title: 'Atualizador onde o painel roda',
      details,
      why: 'Sem ele o botão "Atualizar" fica em "Pedido enviado" e nada acontece — inclusive com o painel rodando no reserva depois de uma queda.',
    },
    'No servidor do painel, rode de novo o install.sh. No reserva quem instala é o preparo do painel reserva (a cada 5 min, ou "Preparar painel reserva").',
  );
}

export function buildReadiness(input: ReadinessInput, now = Date.now()): PairReadiness {
  const items = [replicationItem(input, now), databasesItem(input), spaceItem(input)];
  if (input.standby) items.push(standbyItem(input.standby, now));
  items.push(agentItem(input), peersItem(input));
  if (input.standby) items.push(updaterItem(input));
  return {
    nodes: input.nodes.map((n) => ({ id: n.id, name: n.name })),
    level: worst(items.map((i) => i.level)),
    items,
    checkedAt: new Date(now).toISOString(),
  };
}

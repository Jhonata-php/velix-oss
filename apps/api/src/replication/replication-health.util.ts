/**
 * Saúde da replicação por projeto: atraso da cópia, quanto foi enviado por
 * ciclo e o alerta quando o atraso passa do limite. Tudo puro — o
 * ReplicationService grava as amostras a cada ciclo novo e o AlertsService
 * transforma `lagConditions` em alerta (Telegram/Discord/celular).
 */
import { snapDate } from './time-machine.util';

export interface StatusSub {
  sub: string;
  ts?: string;
  lastOk?: string;
  error?: string;
  note?: string;
  kind?: string;
  bytes?: string | number;
  secs?: string | number;
}

export interface SampleRow {
  sourceServerId: string;
  sub: string;
  at: Date;
  lagSec: number;
  bytes: bigint;
  secs: number;
  ok: boolean;
  kind: string;
}

/**
 * Uma amostra por projeto do status.json de um ciclo. Projeto sem dados ou
 * que roda no outro servidor não entra (não tem cópia saindo daqui). O
 * atraso é "hora do ciclo − hora do último snapshot que chegou do outro
 * lado": com o ciclo em dia fica perto da duração do envio; com falha ele
 * cresce a cada ciclo.
 */
export function samplesFromStatus(sourceServerId: string, ranAt: Date, subs: StatusSub[]): SampleRow[] {
  const out: SampleRow[] = [];
  for (const s of subs) {
    if (!s?.sub || s.note) continue;
    const ok = !s.error;
    const last = s.lastOk ? snapDate(s.lastOk) : null;
    const lagSec = last ? Math.max(0, Math.round((ranAt.getTime() - last.getTime()) / 1000)) : -1;
    const n = Number(s.bytes);
    out.push({
      sourceServerId,
      sub: s.sub,
      at: ranAt,
      lagSec,
      bytes: BigInt(Number.isFinite(n) && n > 0 ? Math.round(n) : 0),
      secs: Math.max(0, Math.round(Number(s.secs) || 0)),
      ok,
      kind: s.kind ?? '',
    });
  }
  return out;
}

/** Atraso agora: o da última amostra mais o tempo desde ela (ciclo parado também atrasa). */
export function lagNow(last: { at: Date; lagSec: number } | null, now = Date.now()): number | null {
  if (!last || last.lagSec < 0) return null;
  return last.lagSec + Math.max(0, Math.round((now - last.at.getTime()) / 1000));
}

export interface LagPoint {
  at: string;
  lagSec: number;
  bytes: number;
}

/**
 * Série pro gráfico: no máximo `buckets` pontos (pior atraso e soma dos
 * bytes de cada fatia), pra 6 h de ciclos de 1 min não virarem 360 pontos.
 */
export function downsample(rows: { at: Date; lagSec: number; bytes: bigint | number }[], buckets = 72, fromMs?: number, toMs = Date.now()): LagPoint[] {
  if (rows.length === 0) return [];
  const from = fromMs ?? rows[0].at.getTime();
  const span = Math.max(1, toMs - from);
  const acc = new Map<number, { lag: number; bytes: number; at: number }>();
  for (const r of rows) {
    const t = r.at.getTime();
    if (t < from || t > toMs) continue;
    const b = Math.min(buckets - 1, Math.floor(((t - from) / span) * buckets));
    const cur = acc.get(b) ?? { lag: 0, bytes: 0, at: t };
    cur.lag = Math.max(cur.lag, Math.max(0, r.lagSec));
    cur.bytes += Number(r.bytes);
    cur.at = Math.max(cur.at, t);
    acc.set(b, cur);
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ at: new Date(v.at).toISOString(), lagSec: v.lag, bytes: v.bytes }));
}

export interface LagCondition {
  fingerprint: string;
  title: string;
  body: string;
}

export function formatLag(sec: number): string {
  if (sec < 90) return `${sec} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86_400)} dias`;
}

/**
 * Alertas de replicação. Atraso: só com o servidor de origem respondendo (se
 * ele caiu, o alerta de servidor fora do ar e o vigia já falam). Cópia
 * conferida: a última verificação de cada banco falhou.
 */
export function replicationConditions(input: {
  now?: number;
  mirrors: { sourceServerId: string; sourceName: string; targetName: string; lagAlertSec: number; sourceOnline: boolean; promoted: boolean }[];
  latest: { sourceServerId: string; sub: string; at: Date; lagSec: number }[];
  appNames: Map<string, string>;
  checks: { applicationId: string; serviceName: string; ok: boolean; detail: string; targetName: string }[];
}): LagCondition[] {
  const now = input.now ?? Date.now();
  const out: LagCondition[] = [];
  for (const m of input.mirrors) {
    if (m.promoted || !m.sourceOnline || m.lagAlertSec <= 0) continue;
    for (const s of input.latest.filter((x) => x.sourceServerId === m.sourceServerId)) {
      const lag = lagNow(s, now);
      if (lag == null || lag <= m.lagAlertSec) continue;
      const name = input.appNames.get(s.sub) ?? s.sub;
      out.push({
        fingerprint: `repl-lag:${m.sourceServerId}:${s.sub}`,
        title: `Cópia atrasada: ${name}`,
        body: `A cópia de ${name} em ${m.targetName} está ${formatLag(lag)} atrás de ${m.sourceName} (limite ${formatLag(m.lagAlertSec)}). Se ${m.sourceName} cair agora, perde-se esse tempo de dados.`,
      });
    }
  }
  for (const c of input.checks) {
    if (c.ok) continue;
    const name = input.appNames.get(c.applicationId) ?? c.applicationId;
    out.push({
      fingerprint: `repl-verify:${c.applicationId}:${c.serviceName}`,
      title: `Cópia não conferida: ${name} / ${c.serviceName}`,
      body: `O banco da cópia em ${c.targetName} não subiu num teste isolado: ${c.detail || 'sem detalhe'}. O failover desse banco pode não funcionar.`,
    });
  }
  return out;
}

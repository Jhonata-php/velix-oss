/**
 * Expressão cron de 5 campos (minuto hora dia-do-mês mês dia-da-semana), no
 * fuso do servidor do painel. Suporta `*`, `n`, `a-b`, `*\/n`, `a-b/n` e
 * listas com vírgula — o que cobre todo uso comum ("0 3 * * *", "*\/15 * * * *",
 * "0 9 * * 1-5"). Sem nomes (JAN, MON) de propósito: menos coisa pra errar.
 */
const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7], // 0 e 7 = domingo
];

function parseField(field: string, [min, max]: [number, number]): Set<number> | null {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a;
      hi = b ?? (m[2] ? max : a);
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export interface CronSpec {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  dayRestricted: boolean;
  weekdayRestricted: boolean;
}

export function parseCron(expr: string): CronSpec | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const sets = fields.map((f, i) => parseField(f, RANGES[i]));
  if (sets.some((s) => s === null)) return null;
  const weekdays = sets[4]!;
  if (weekdays.has(7)) weekdays.add(0);
  return {
    minutes: sets[0]!,
    hours: sets[1]!,
    days: sets[2]!,
    months: sets[3]!,
    weekdays,
    dayRestricted: fields[2] !== '*',
    weekdayRestricted: fields[4] !== '*',
  };
}

/** Bate com o minuto `d`? Dia-do-mês e dia-da-semana seguem a regra do cron
 * clássico: se os dois estão restritos, basta UM bater. */
export function cronMatches(spec: CronSpec, d: Date): boolean {
  if (!spec.minutes.has(d.getMinutes()) || !spec.hours.has(d.getHours()) || !spec.months.has(d.getMonth() + 1)) return false;
  const dayOk = spec.days.has(d.getDate());
  const wdOk = spec.weekdays.has(d.getDay());
  if (spec.dayRestricted && spec.weekdayRestricted) return dayOk || wdOk;
  return dayOk && wdOk;
}

/** Próxima execução a partir de `from` (busca minuto a minuto, até 366 dias). */
export function nextRun(spec: CronSpec, from: Date): Date | null {
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (cronMatches(spec, d)) return d;
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

/** Descrição curta em português pros casos comuns (o resto mostra a expressão). */
export function describeCron(expr: string): string {
  const e = expr.trim().replace(/\s+/g, ' ');
  const pad = (n: string) => n.padStart(2, '0');
  let m: RegExpMatchArray | null;
  if (e === '* * * * *') return 'a cada minuto';
  if ((m = e.match(/^\*\/(\d+) \* \* \* \*$/))) return `a cada ${m[1]} minutos`;
  if ((m = e.match(/^(\d+) \* \* \* \*$/))) return `de hora em hora (minuto ${m[1]})`;
  if ((m = e.match(/^(\d+) \*\/(\d+) \* \* \*$/))) return `a cada ${m[2]} horas`;
  if ((m = e.match(/^(\d+) (\d+) \* \* \*$/))) return `todo dia às ${pad(m[2])}:${pad(m[1])}`;
  if ((m = e.match(/^(\d+) (\d+) \* \* 1-5$/))) return `dias úteis às ${pad(m[2])}:${pad(m[1])}`;
  if ((m = e.match(/^(\d+) (\d+) \* \* 0$/))) return `todo domingo às ${pad(m[2])}:${pad(m[1])}`;
  if ((m = e.match(/^(\d+) (\d+) (\d+) \* \*$/))) return `todo dia ${m[3]} às ${pad(m[2])}:${pad(m[1])}`;
  return e;
}

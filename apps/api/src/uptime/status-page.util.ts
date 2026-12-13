/** Regras puras da página de status pública — ver status-page.util.spec.ts. */

/**
 * Inscrição pública (sem login) = o painel vai fazer POST pra URL que o
 * visitante mandou. Só serviços de push conhecidos dos navegadores — sem isso
 * qualquer um usaria o painel pra disparar requisições pra onde quisesse.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export function isAllowedPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/** Limite de inscritos — a página é pública; sem teto, enche a tabela. */
export const MAX_STATUS_SUBSCRIBERS = 5000;

export function transitionMessage(hostname: string, nowDown: boolean, downSince: Date | null, now: Date) {
  if (nowDown) {
    return { title: `${hostname} está fora do ar`, body: 'Detectamos uma instabilidade e já estamos verificando.' };
  }
  const minutes = downSince ? Math.max(1, Math.round((now.getTime() - downSince.getTime()) / 60_000)) : null;
  return {
    title: `${hostname} voltou ao normal`,
    body: minutes ? `Funcionando de novo depois de ${minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${minutes} min`} fora do ar.` : 'Funcionando normalmente de novo.',
  };
}

export type PublicServiceStatus = 'up' | 'down' | 'maintenance' | 'unknown';

/** Situação de um conjunto de serviços: um fora do ar já marca o grupo. */
export function combinedStatus(statuses: PublicServiceStatus[]): 'up' | 'down' | 'maintenance' {
  if (statuses.includes('down')) return 'down';
  if (statuses.includes('maintenance')) return 'maintenance';
  return 'up';
}

/** Barra de um dia: % no ar, ou null sem dados. */
export interface DayBar {
  day: string;
  percent: number | null;
}

/**
 * Barras de uma pasta: em cada dia vale o PIOR serviço dela — se um dos sites
 * da loja caiu, a loja teve problema naquele dia (mesmo critério das páginas
 * de status conhecidas). Dia sem dado em nenhum serviço fica cinza.
 */
export function combineDayBars(members: DayBar[][]): DayBar[] {
  if (members.length === 0) return [];
  return members[0].map((d, i) => {
    const vals = members.map((m) => m[i]?.percent).filter((v): v is number => v != null);
    return { day: d.day, percent: vals.length ? Math.min(...vals) : null };
  });
}

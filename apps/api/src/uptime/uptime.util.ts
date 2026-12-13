/** Regras puras do monitor de site — ver uptime.util.spec.ts. */

/** Falhas seguidas antes de considerar o site fora do ar (1 min cada). Uma
 * falha isolada é soluço de rede/deploy; três é o site caído de verdade. */
export const DOWN_AFTER_FAILURES = 3;

/** Resposta HTTP abaixo de 500 = servidor respondeu (até 401/404 contam:
 * quem decide se a página existe é o app, o que importa aqui é estar no ar). */
export function isUp(status: number | null): boolean {
  return status !== null && status > 0 && status < 500;
}

export interface ProbeState {
  probeFailures: number;
  downSince: Date | null;
}

/** Próximo estado depois de uma sondagem. */
export function nextProbeState(prev: ProbeState, ok: boolean, now: Date): ProbeState {
  if (ok) return { probeFailures: 0, downSince: null };
  const failures = prev.probeFailures + 1;
  return {
    probeFailures: failures,
    downSince: prev.downSince ?? (failures >= DOWN_AFTER_FAILURES ? now : null),
  };
}

export function isDown(s: Pick<ProbeState, 'probeFailures'>): boolean {
  return s.probeFailures >= DOWN_AFTER_FAILURES;
}

/** Chave do dia (UTC) usada em DomainUptimeDay. */
export function uptimeDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Últimos `n` dias (UTC), do mais antigo pro de hoje. */
export function lastDayKeys(now: Date, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(uptimeDayKey(new Date(now.getTime() - i * 86400_000)));
  return out;
}

/** % no ar somando os dias com sondagem; null = nenhum dado ainda. */
export function uptimePercent(days: { okCount: number; total: number }[]): number | null {
  const total = days.reduce((a, d) => a + d.total, 0);
  if (total === 0) return null;
  const ok = days.reduce((a, d) => a + d.okCount, 0);
  return Math.floor((ok / total) * 10000) / 100;
}

/** Releitura do certificado: uma vez por hora basta (ele muda a cada ~60 dias). */
export const CERT_CHECK_INTERVAL_MS = 3600_000;
/** Let's Encrypt renova com 30 dias de antecedência — sobrando menos de 14,
 * a renovação automática está falhando. */
export const CERT_WARN_DAYS = 14;

export function certDaysLeft(expiresAt: Date, now: Date): number {
  return Math.floor((expiresAt.getTime() - now.getTime()) / 86400_000);
}

export function isCertExpiring(expiresAt: Date | null, now: Date): boolean {
  return !!expiresAt && certDaysLeft(expiresAt, now) < CERT_WARN_DAYS;
}

/** Projeto parado de propósito, vazio ou sendo removido: o site fora do ar é
 * esperado, não é alerta. */
const NOT_MONITORED_APP_STATUS = new Set(['STOPPED', 'EMPTY', 'REMOVING']);

export interface DomainOwnership {
  applicationId: string | null;
  serviceName: string | null;
  application: { status: string; services: { name: string }[] } | null;
}

/**
 * Só vale monitorar (e alertar) domínio que ainda aponta pra algo: tem
 * projeto, o serviço ainda existe nele e o projeto não está parado. Antes,
 * domínio de projeto apagado guardava o último "fora do ar" e aparecia pra
 * sempre na visão geral e nos alertas.
 */
export function isMonitoredDomain(d: DomainOwnership): boolean {
  if (!d.applicationId || !d.application) return false;
  if (NOT_MONITORED_APP_STATUS.has(d.application.status)) return false;
  if (d.serviceName && !d.application.services.some((s) => s.name === d.serviceName)) return false;
  return true;
}

/** Select do Prisma com o que `isMonitoredDomain` precisa. */
export const DOMAIN_OWNERSHIP_SELECT = {
  applicationId: true,
  serviceName: true,
  application: { select: { status: true, services: { select: { name: true } } } },
} as const;

/**
 * Horários em texto (notificações, alertas) no fuso de quem usa o painel —
 * o container roda em UTC e `toLocaleString('pt-BR')` sem fuso saía 3h
 * adiantado. VELIX_TIMEZONE (ou TZ) troca o fuso; padrão: Brasília.
 */
export function panelTimeZone(): string {
  return process.env.VELIX_TIMEZONE?.trim() || process.env.TZ?.trim() || 'America/Sao_Paulo';
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Fuso do processo inteiro: além dos textos, `getHours()` (horário dos backups,
 * da limpeza e das tarefas agendadas) passa a seguir o fuso escolhido — o Node
 * relê o TZ quando ele muda. Sem isso, "backup às 03:00" rodava 00:00 em Brasília.
 */
export function applyTimeZone(tz: string = panelTimeZone()): void {
  if (!isValidTimeZone(tz)) return;
  process.env.VELIX_TIMEZONE = tz;
  process.env.TZ = tz;
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: panelTimeZone() });
}

export function formatDateTime(date: Date): string {
  return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: panelTimeZone() });
}

/** "12 min", "1 h 05 min". */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')} min` : `${h} h`;
}

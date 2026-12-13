/**
 * Datas na tela no fuso escolhido em Configurações › Geral (padrão Brasília),
 * e não no do navegador — quem acessa de outro lugar vê o mesmo horário dos
 * backups, alertas e agendamentos.
 */
let zone = 'America/Sao_Paulo';

export function setPanelTimeZone(tz: string) {
  zone = tz;
}

export function panelTimeZone() {
  return zone;
}

type D = string | number | Date;

export function fmtDateTime(d: D, opts?: Intl.DateTimeFormatOptions) {
  return new Date(d).toLocaleString('pt-BR', { ...opts, timeZone: zone });
}

export function fmtDate(d: D, opts?: Intl.DateTimeFormatOptions) {
  return new Date(d).toLocaleDateString('pt-BR', { ...opts, timeZone: zone });
}

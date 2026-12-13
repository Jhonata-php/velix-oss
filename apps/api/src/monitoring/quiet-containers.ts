/**
 * Containers em silêncio: durante um preparo de cópia (sobe e para no
 * standby) ou uma mudança de servidor (para aqui, sobe lá), os eventos de
 * "parou/travou" desses containers são esperados — sem isto cada virada virava
 * uma enxurrada de notificações. Quem faz a operação liga o silêncio e, no
 * fim, desliga com uma folga; quem avisa o resultado é a própria operação.
 */
const until = new Map<string, number>();

export function quietContainers(names: string[], ms: number): void {
  const t = Date.now() + ms;
  for (const n of names) if (n) until.set(n, Math.max(until.get(n) ?? 0, t));
}

/** Fim da operação: mantém o silêncio só por mais `graceMs` (o container
 * ainda pode estar terminando de subir/parar). */
export function releaseQuiet(names: string[], graceMs = 60_000): void {
  const t = Date.now() + graceMs;
  for (const n of names) if (until.has(n)) until.set(n, t);
}

export function isQuiet(name: string): boolean {
  const t = until.get(name);
  if (!t) return false;
  if (t < Date.now()) {
    until.delete(name);
    return false;
  }
  return true;
}

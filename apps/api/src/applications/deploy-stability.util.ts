/**
 * Confirmação de que o container ficou de pé depois do deploy. "Up" uma vez no
 * `docker ps` não basta: com `restart: unless-stopped`, um app que quebra na
 * inicialização aparece "Up 1 second", cai e volta em loop — e o histórico
 * marcava sucesso. Aqui o deploy só passa se o container segue rodando, sem
 * reiniciar, por uma janela mínima (e saudável, quando a imagem tem
 * healthcheck).
 */

/** Janela mínima sem reinício pra considerar o deploy bem-sucedido. */
export const STABLE_WINDOW_MS = 25_000;
/** Com healthcheck ainda em "starting" no fim da janela, espera até aqui. */
export const STABLE_MAX_WAIT_MS = 120_000;
export const STABLE_POLL_MS = 5_000;

export interface ContainerStateSample {
  name: string;
  status: string;
  restarting: boolean;
  restartCount: number;
  startedAt: string;
  /** '' = imagem sem healthcheck. */
  health: string;
}

/** Uma linha por container: nome|status|restarting|restartCount|startedAt|health. */
export function stabilityInspectCommand(containers: string[]): string {
  const format = '{{.Name}}|{{.State.Status}}|{{.State.Restarting}}|{{.RestartCount}}|{{.State.StartedAt}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}';
  return `sudo docker inspect --format '${format}' ${containers.join(' ')}`;
}

export function parseStabilitySamples(output: string): Map<string, ContainerStateSample> {
  const samples = new Map<string, ContainerStateSample>();
  for (const line of output.split('\n')) {
    const cols = line.trim().split('|');
    if (cols.length < 6 || !cols[0]) continue;
    const [rawName, status, restarting, restartCount, startedAt, health] = cols;
    const name = rawName.replace(/^\//, '');
    samples.set(name, { name, status, restarting: restarting === 'true', restartCount: Number(restartCount) || 0, startedAt, health });
  }
  return samples;
}

export type StabilityVerdict = { state: 'stable' } | { state: 'waiting' } | { state: 'unstable'; container: string; reason: string };

/**
 * Compara a amostra atual com a primeira (logo depois do "Up"). Reinício =
 * `RestartCount` subiu, `StartedAt` mudou, ou o container está reiniciando /
 * parado. Só dá `stable` depois de `elapsedMs >= windowMs`, e com healthcheck
 * só quando ele já disse `healthy`.
 */
export function evaluateStability(
  baseline: Map<string, ContainerStateSample>,
  current: Map<string, ContainerStateSample>,
  expected: string[],
  elapsedMs: number,
  windowMs = STABLE_WINDOW_MS,
): StabilityVerdict {
  let healthPending = false;
  for (const name of expected) {
    const now = current.get(name);
    if (!now) return { state: 'unstable', container: name, reason: 'o container sumiu' };
    const before = baseline.get(name);
    if (now.restarting || now.status === 'restarting') return { state: 'unstable', container: name, reason: 'o container está reiniciando sem parar' };
    if (now.status !== 'running') return { state: 'unstable', container: name, reason: `o container parou (estado: ${now.status || 'desconhecido'})` };
    if (before && (now.restartCount > before.restartCount || now.startedAt !== before.startedAt)) {
      return { state: 'unstable', container: name, reason: 'o container caiu e foi reiniciado logo depois de subir' };
    }
    if (now.health === 'unhealthy') return { state: 'unstable', container: name, reason: 'o healthcheck do container está falhando' };
    if (now.health === 'starting') healthPending = true;
  }
  if (elapsedMs < windowMs || healthPending) return { state: 'waiting' };
  return { state: 'stable' };
}

/** Últimas linhas do log do container (stdout+stderr) pra ir junto do erro. */
export function containerLogTailCommand(container: string, lines = 30): string {
  return `sudo docker logs --tail ${lines} ${container} 2>&1`;
}

export function unstableDeployMessage(verdict: { container: string; reason: string }, logTail: string): string {
  const tail = logTail.trim();
  return `O deploy subiu, mas ${verdict.reason} (${verdict.container}).${tail ? `\nÚltimas linhas do log:\n${tail}` : ''}`;
}

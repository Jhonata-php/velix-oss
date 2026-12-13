/** Um servidor do cadastro, só com o que importa pra saber quem é "este servidor". */
export interface ServerIdentityRow {
  id: string;
  isLocal: boolean;
  hostname: string | null;
  publicIp: string | null;
}

export type LocalSwapPlan =
  | { mode: 'legacy' }
  | { mode: 'missing'; id: string }
  | { mode: 'swap'; localId: string; demote: { id: string; hostname: string | null }[] };

/**
 * Painel reserva (cluster): cada cópia do painel sabe em que servidor roda
 * pelo VELIX_LOCAL_SERVER_ID. Ao subir, esse vira o "local" e quem era local
 * antes volta a ser acessado de fora, pelo IP público — sem isso, o painel no
 * outro nó regravaria o cadastro do nó antigo com host.docker.internal e os
 * comandos dele iriam pra máquina errada.
 */
export function planLocalServerSwap(rows: ServerIdentityRow[], localId: string | undefined): LocalSwapPlan {
  const id = localId?.trim();
  if (!id) return { mode: 'legacy' };
  if (!rows.some((r) => r.id === id)) return { mode: 'missing', id };
  const demote = rows
    .filter((r) => r.isLocal && r.id !== id)
    .map((r) => ({ id: r.id, hostname: r.publicIp?.trim() || r.hostname }));
  return { mode: 'swap', localId: id, demote };
}

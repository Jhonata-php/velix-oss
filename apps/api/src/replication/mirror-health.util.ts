/**
 * Saúde do espelho a partir do que está no BANCO (sem SSH) — o que a
 * telemetria do velix-admin e qualquer listagem barata usam. O `getStatus` do
 * card deriva o mesmo a partir do status.json ao vivo; aqui vale o
 * `lastSyncAt`/`lastSyncError` que o cron `refreshMirrorHealth` grava a cada
 * minuto.
 *
 * `PREPARING`/`ERROR` são estados de provisionamento e têm precedência;
 * promovido vira `PROMOTED`. Sem sync há mais de 3 intervalos (mínimo 5 min,
 * mais 1 min de folga do próprio cron) é `DEGRADED`, igual ao card.
 */
export function deriveMirrorHealth(
  m: {
    status: string;
    promotedAt?: Date | null;
    lastSyncAt: Date | null;
    lastSyncError: string | null;
    snapshotIntervalSec: number;
    createdAt?: Date;
  },
  now = Date.now(),
): 'PREPARING' | 'SYNCING' | 'HEALTHY' | 'DEGRADED' | 'ERROR' | 'PROMOTED' {
  if (m.promotedAt) return 'PROMOTED';
  if (m.status === 'PREPARING' || m.status === 'ERROR') return m.status;
  if (!m.lastSyncAt) return 'SYNCING';
  const staleMs = (Math.max(m.snapshotIntervalSec * 3, 300) + 60) * 1000;
  if (m.lastSyncError || now - m.lastSyncAt.getTime() > staleMs) return 'DEGRADED';
  return 'HEALTHY';
}

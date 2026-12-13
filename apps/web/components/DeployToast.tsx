'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { DeployRunLogModal } from './DeployRunLogModal';

interface ActiveRun {
  id: string;
  applicationId: string;
  applicationName: string;
  deploymentId: string | null;
  trigger: string;
  startedAt: string;
}

/**
 * Aviso global de "deploy em andamento" — vive no layout do dashboard, não
 * numa tela de serviço específica, porque um autodeploy disparado por
 * webhook pode acontecer enquanto ninguém está olhando aquele projeto.
 * Fechar o modal de log (DeployRunLogModal) só fecha o modal — o card aqui
 * continua até o deploy terminar de verdade, porque ele não depende do
 * modal pra saber o estado (polling próprio de /deployment-runs/active).
 */
export function DeployToast() {
  const [runs, setRuns] = useState<ActiveRun[]>([]);
  const [openRun, setOpenRun] = useState<ActiveRun | null>(null);

  useEffect(() => {
    let cancelled = false;

    function load() {
      apiFetch<ActiveRun[]>('/deployment-runs/active')
        .then((data) => {
          if (!cancelled) setRuns(data);
        })
        .catch(() => {});
    }

    load();
    // 1.5s, não 4s: um autodeploy de build já cacheado pode terminar em
    // poucos segundos — com 4s de intervalo, um deploy de ~8s tinha uma
    // chance real de nunca aparecer aqui (começar e acabar entre dois polls).
    const interval = setInterval(load, 1_500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  if (runs.length === 0) return null;

  return (
    <>
      <div className="fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] z-40 space-y-2 md:inset-x-auto md:bottom-4 md:right-4">
        {runs.map((r) => (
          <div
            key={r.id}
            className="flex w-full items-center md:w-72 gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900"
          >
            <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{r.applicationName}</p>
              <p className="text-xs text-slate-400">{r.trigger === 'webhook' ? 'Autodeploy em andamento' : 'Implantando...'}</p>
            </div>
            <button onClick={() => setOpenRun(r)} className="btn-secondary shrink-0 px-2.5 py-1.5 text-xs">
              Ver logs
            </button>
          </div>
        ))}
      </div>

      {openRun && (
        <DeployRunLogModal
          applicationId={openRun.applicationId}
          runId={openRun.id}
          title={`Deploy — ${openRun.applicationName}`}
          onClose={() => setOpenRun(null)}
        />
      )}
    </>
  );
}

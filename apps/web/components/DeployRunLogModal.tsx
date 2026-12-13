'use client';

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { TerminalModal } from './TerminalChrome';
import { IconX } from './icons';

interface DeploymentRunDetail {
  id: string;
  status: string;
  log: string | null;
  finishedAt: string | null;
  error: string | null;
}

/**
 * Log de um deploy já em andamento, iniciado por qualquer um (outra sessão,
 * ou um webhook de autodeploy) — diferente de InstallLogModal/OpsLogPanel,
 * que só acompanha uma operação que o PRÓPRIO cliente disparou via
 * WebSocket. Aqui não tem canal ao vivo pra "entrar" numa operação alheia,
 * então é polling do log parcial (gravado a cada ~2s por
 * GitDeployService.updateDeploymentRunLog) — funciona pra abrir a partir do
 * toast global de "deploy em andamento" (ver DeployToast).
 */
export function DeployRunLogModal({
  applicationId,
  runId,
  title,
  onClose,
}: {
  applicationId: string;
  runId: string;
  title: string;
  onClose: () => void;
}) {
  const [run, setRun] = useState<DeploymentRunDetail | null>(null);
  const bodyRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      try {
        const data = await apiFetch<DeploymentRunDetail>(`/applications/${applicationId}/deployment-runs/${runId}`);
        if (cancelled) return;
        setRun(data);
        if (!data.finishedAt) timer = setTimeout(poll, 1_500);
      } catch {
        if (!cancelled) timer = setTimeout(poll, 3_000);
      }
    }

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [applicationId, runId]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [run?.log]);

  const statusLabel = !run
    ? 'Conectando...'
    : run.status === 'RUNNING'
      ? 'Em andamento'
      : run.status === 'SUCCESS'
        ? 'Concluído'
        : 'Falhou';

  return (
    <TerminalModal
      title={title}
      statusSlot={<span className="text-xs text-slate-400">{statusLabel}</span>}
      actions={
        <button onClick={onClose} aria-label="Fechar" className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
          <IconX className="h-4 w-4" />
        </button>
      }
      bodyClassName="p-3"
    >
      <pre ref={bodyRef} className="h-[60vh] overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-200">
        {run?.log || 'Aguardando log...'}
      </pre>
    </TerminalModal>
  );
}

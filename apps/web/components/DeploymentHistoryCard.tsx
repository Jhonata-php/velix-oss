'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { relativeTime } from '@/lib/relativeTime';
import type { ProjectDeploymentRun, ProjectDeploymentRunDetail } from '@/lib/types';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { IconCheckCircle, IconAlertTriangle, IconUser, IconRefresh, IconClock, IconPlay } from './icons';
import { TerminalModal } from './TerminalChrome';
import { InstallLogModal } from './InstallLogModal';
import { ConfirmModal } from './Modal';

function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return 'em andamento';
  const ms = Math.max(0, new Date(finishedAt).getTime() - new Date(startedAt).getTime());
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} segundo${seconds === 1 ? '' : 's'}`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${rest}s`;
}

function runTitle(run: ProjectDeploymentRun): string {
  const msg = run.commitMessage?.split('\n')[0]?.trim();
  if (run.trigger === 'rollback') return msg ? `Rollback: ${msg}` : 'Rollback para versão anterior';
  return msg || (run.trigger === 'webhook' ? 'Deploy automático (push)' : 'Deploy manual');
}

const TRIGGER_LABEL: Record<string, string> = { webhook: 'push', manual: 'manual', rollback: 'rollback' };

const ROW_TONE: Record<ProjectDeploymentRun['status'], string> = {
  SUCCESS: 'bg-green-50/70 dark:bg-green-500/5',
  ERROR: 'bg-red-50/70 dark:bg-red-500/5',
  RUNNING: 'bg-slate-50 dark:bg-slate-800/40',
  SUPERSEDED: 'bg-slate-50/60 dark:bg-slate-800/20',
};

const ICON_CHIP_TONE: Record<ProjectDeploymentRun['status'], string> = {
  SUCCESS: 'bg-green-500/15 text-green-600 dark:text-green-400',
  ERROR: 'bg-red-500/15 text-red-500 dark:text-red-400',
  RUNNING: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  SUPERSEDED: 'bg-slate-400/15 text-slate-400',
};

/**
 * Histórico de implantação de um serviço — cada clique em "Implantar" (ou
 * push que dispara o autodeploy) vira uma linha aqui, com o log completo
 * disponível em "Visualizar" (`DeploymentLogModal`).
 */
export function DeploymentHistoryCard({
  applicationId,
  deploymentId,
  reloadKey,
  serverId,
  onRolledBack,
}: {
  applicationId: string;
  deploymentId?: string | null;
  /** Muda pra forçar recarregar (ex.: depois que um novo deploy termina). */
  reloadKey?: unknown;
  /** Com serverId, os deploys que deram certo ganham "Voltar para esta versão". */
  serverId?: string;
  onRolledBack?: () => void;
}) {
  const [runs, setRuns] = useState<ProjectDeploymentRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewingRunId, setViewingRunId] = useState<string | null>(null);
  const [confirmRollback, setConfirmRollback] = useState<ProjectDeploymentRun | null>(null);
  const [rollingBack, setRollingBack] = useState<ProjectDeploymentRun | null>(null);

  function load() {
    apiFetch<ProjectDeploymentRun[]>(`/applications/${applicationId}/deployment-runs`)
      .then(setRuns)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar histórico'));
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [applicationId, reloadKey]);

  const filtered = deploymentId ? (runs ?? []).filter((r) => r.deploymentId === deploymentId) : runs ?? [];
  // A versão no ar = o deploy mais recente que deu certo.
  const currentRunId = filtered.find((r) => r.status === 'SUCCESS')?.id ?? null;
  const currentSha = filtered.find((r) => r.id === currentRunId)?.commitSha ?? null;

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-700">
        <div className="flex items-center gap-2">
          <IconClock className="h-4 w-4 text-slate-400" aria-hidden />
          <p className="section-label">Histórico de Implantação</p>
        </div>
        {filtered.length > 0 && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            {filtered.length} {filtered.length === 1 ? 'implantação' : 'implantações'}
          </span>
        )}
      </div>

      {error && (
        <div className="p-4">
          <Alert variant="error">{error}</Alert>
        </div>
      )}

      {!error && !runs && (
        <div className="space-y-2 p-4">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}

      {!error && runs && filtered.length === 0 && (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <span className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
            <IconPlay className="h-4 w-4" aria-hidden />
          </span>
          <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Nenhuma implantação ainda</p>
          <p className="max-w-sm text-xs text-slate-400">
            Cada vez que você clicar em Implantar (ou um push disparar o deploy automático), ela aparece aqui com o log completo e a opção de voltar versão.
          </p>
        </div>
      )}

      {!error && filtered.length > 0 && (
        <div className="divide-y divide-slate-100 dark:divide-slate-700">
          {filtered.map((run) => (
            <div key={run.id} className={`flex items-center justify-between gap-3 px-4 py-2.5 transition hover:brightness-110 ${ROW_TONE[run.status]}`}>
              <div className="flex min-w-0 items-center gap-3">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${ICON_CHIP_TONE[run.status]}`}>
                  {run.status === 'SUCCESS' && <IconCheckCircle className="h-4 w-4" aria-hidden />}
                  {run.status === 'ERROR' && <IconAlertTriangle className="h-4 w-4" aria-hidden />}
                  {run.status === 'RUNNING' && <IconRefresh className="h-4 w-4 animate-spin" aria-hidden />}
                  {run.status === 'SUPERSEDED' && <span className="text-xs" aria-hidden>—</span>}
                </span>
                <div className="min-w-0">
                  <p className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-slate-700 dark:text-slate-200">{runTitle(run)}</span>
                    {run.id === currentRunId && (
                      <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                        no ar
                      </span>
                    )}
                  </p>
                  <p className="flex items-center gap-1.5 truncate text-xs text-slate-400">
                    {run.commitSha && <span className="font-mono">{run.commitSha.slice(0, 7)}</span>}
                    {run.commitSha && <span>·</span>}
                    <span>{relativeTime(run.startedAt)}</span>
                    <span>·</span>
                    <span>{formatDuration(run.startedAt, run.finishedAt)}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <IconUser className="h-3 w-3 shrink-0" aria-hidden />
                      {TRIGGER_LABEL[run.trigger] ?? run.trigger}
                    </span>
                  </p>
                  {run.status === 'ERROR' && run.error && <p className="mt-0.5 truncate text-xs text-red-500/90">{run.error}</p>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {serverId && run.status === 'SUCCESS' && run.commitSha && run.id !== currentRunId && run.commitSha !== currentSha && (
                  <button onClick={() => setConfirmRollback(run)} className="btn-ghost px-2.5 py-1.5 text-xs" title="Implantar de novo exatamente este commit">
                    <span className="sm:hidden">Voltar</span>
                    <span className="hidden sm:inline">Voltar para esta versão</span>
                  </button>
                )}
                <button onClick={() => setViewingRunId(run.id)} className="btn-secondary px-3 py-1.5 text-xs">
                  Ver log
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {confirmRollback && (
        <ConfirmModal
          title="Voltar para esta versão"
          message={`O serviço volta para o commit ${confirmRollback.commitSha?.slice(0, 7)} (${relativeTime(confirmRollback.startedAt)}). Se a imagem dessa versão ainda estiver no servidor, a troca leva segundos; senão, ela é reconstruída a partir do Git. Variáveis de ambiente e volumes não mudam.`}
          confirmLabel="Voltar"
          onConfirm={() => {
            setRollingBack(confirmRollback);
            setConfirmRollback(null);
          }}
          onCancel={() => setConfirmRollback(null)}
        />
      )}

      {rollingBack && serverId && (
        <InstallLogModal
          serverId={serverId}
          op="service-rollback-git"
          params={{ runId: rollingBack.id }}
          title={`Voltando para ${rollingBack.commitSha?.slice(0, 7)}`}
          onClose={() => {
            setRollingBack(null);
            load();
            onRolledBack?.();
          }}
          onDone={() => {
            load();
            onRolledBack?.();
          }}
        />
      )}

      {viewingRunId && (
        <DeploymentLogModal applicationId={applicationId} runId={viewingRunId} onClose={() => setViewingRunId(null)} />
      )}
    </div>
  );
}

function DeploymentLogModal({ applicationId, runId, onClose }: { applicationId: string; runId: string; onClose: () => void }) {
  const [run, setRun] = useState<ProjectDeploymentRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<ProjectDeploymentRunDetail>(`/applications/${applicationId}/deployment-runs/${runId}`)
      .then(setRun)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar log'));
  }, [applicationId, runId]);

  return (
    <TerminalModal
      title={run ? runTitle(run) : 'Log da implantação'}
      actions={
        <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/5">
          Fechar
        </button>
      }
      bodyClassName="flex h-[50vh] min-h-[260px] flex-col overflow-hidden p-3"
    >
      {error && (
        <div className="p-1">
          <Alert variant="error">{error}</Alert>
        </div>
      )}
      {!error && !run && <p className="p-1 text-sm text-slate-400">Carregando...</p>}
      {!error && run && (
        <pre className="h-full flex-1 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-200">
          {run.log?.trim() || (run.error ?? 'Sem saída registrada para esta implantação.')}
        </pre>
      )}
    </TerminalModal>
  );
}

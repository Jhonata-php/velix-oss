'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useSelfUpdate } from '@/lib/useSelfUpdate';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from '@/components/Alert';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge, rowStatusBorderStyle } from '@/components/StatusBadge';
import { UpdateModal } from '@/components/UpdateModal';
import { ReleaseList, type ReleaseEntry } from '@/components/ReleaseList';
import { IconRefresh, IconDownload, IconCheck, IconAlertTriangle } from '@/components/icons';
import { fmtDateTime } from '@/lib/time';

interface VersionInfo {
  version: string;
  commit: string | null;
  buildDate: string | null;
  nodeVersion: string;
  uptimeSeconds: number;
}

interface ReleaseInfo {
  version: string;
  publishedAt: string | null;
  changelogHtml: string;
  downloadUrl: string | null;
}

interface UpdateCheckSummary {
  installedVersion: string;
  updateAvailable: boolean;
  release: ReleaseInfo | null;
  error: string | null;
  checkedAt: string;
}

type TimelineEntry =
  | { id: string; type: 'update'; at: string; fromVersion: string | null; toVersion: string; appliedBy: string }
  | {
      id: string;
      type: 'check';
      at: string;
      installedVersion: string;
      latestVersion: string | null;
      updateAvailable: boolean;
      error: string | null;
    };

interface ReleasesResponse {
  installedVersion: string;
  error: string | null;
  releases: ReleaseEntry[];
}

interface SelfUpdateStatus {
  available: boolean;
  state: 'idle' | 'requested' | 'running' | 'success' | 'error';
  message: string | null;
  requestedBy: string | null;
  fromVersion: string | null;
  startedAt: string | null;
  updatedAt: string | null;
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}min`;
  return `${minutes}min`;
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[10px] uppercase tracking-wider text-slate-400">{label}</p>
      <p className="truncate text-[13px] font-medium text-slate-700 dark:text-slate-200">{value}</p>
    </div>
  );
}

export default function UpdatesPage() {
  const [current, setCurrent] = useState<VersionInfo | null>(null);
  const [status, setStatus] = useState<UpdateCheckSummary | null>(null);
  const [history, setHistory] = useState<TimelineEntry[]>([]);
  const [checking, setChecking] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [selfUpdate, setSelfUpdate] = useState<SelfUpdateStatus | null>(null);
  const [releases, setReleases] = useState<ReleaseEntry[]>([]);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const selfUpdateWatch = useSelfUpdate();

  function loadHistory() {
    apiFetch<TimelineEntry[]>('/updates/history?limit=12').then(setHistory).catch(() => {});
  }

  // O backend já verifica sozinho a cada 10min (UpdateService.scheduledCheck)
  // — sem isso, essa checagem de fundo só aparecia na tela depois de recarregar
  // a página ou clicar em "Verificar novamente" manualmente, o que parecia
  // "só verifica se eu clicar" mesmo o servidor já tendo checado sozinho.
  function loadStatus() {
    apiFetch<UpdateCheckSummary>('/updates/latest').then(setStatus).catch(() => {});
  }

  useEffect(() => {
    apiFetch<VersionInfo>('/updates/current').then(setCurrent).catch(() => {});
    loadStatus();
    loadHistory();

    // Só pra saber se o botão de atualizar pode aparecer; quem detecta uma
    // atualização em andamento e mostra a tela cheia é o layout.
    apiFetch<SelfUpdateStatus>('/updates/apply/status').then(setSelfUpdate).catch(() => {});
    apiFetch<ReleasesResponse>('/updates/releases')
      .then((r) => setReleases(r.releases))
      .catch(() => {});
  }, []);

  useAutoRefresh(() => {
    loadStatus();
    loadHistory();
  }, 60_000);

  async function handleCheck() {
    setChecking(true);
    try {
      setStatus(await apiFetch<UpdateCheckSummary>('/updates/check', { method: 'POST' }));
      loadHistory();
    } finally {
      setChecking(false);
    }
  }

  async function handleApply() {
    setApplying(true);
    setApplyError(null);
    try {
      await apiFetch('/updates/apply', { method: 'POST' });
      setModalOpen(false);
      // O layout é quem mostra a tela cheia — avisar aqui evita esperar o
      // próximo ciclo da sonda, que é lento de propósito.
      selfUpdateWatch.start();
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : 'Não foi possível iniciar a atualização.');
    } finally {
      setApplying(false);
    }
  }

  const available = status?.updateAvailable && status.release ? status.release : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="page-title">Atualizações</h1>
        <p className="text-xs text-slate-400">Versão instalada e releases publicadas no Velix Cloud</p>
      </div>

      {/* Cartão único com versão, estado e ação — antes eram três cartões
          empilhados que diziam a mesma coisa em três alturas diferentes. */}
      <section className={`card overflow-hidden p-0 ${available ? 'border-indigo-400/60' : ''}`}>
        <div className="flex flex-wrap items-center gap-4 p-5">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Versão instalada</p>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                v{current?.version ?? '—'}
              </span>
              {available && (
                <span className="shrink-0">
                  <StatusBadge tone="info">atualização disponível</StatusBadge>
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {!status ? (
                'Consultando o Velix Cloud...'
              ) : status.error ? (
                <span className="flex items-center gap-1 text-amber-500">
                  <IconAlertTriangle className="h-3.5 w-3.5" aria-hidden /> {status.error}
                </span>
              ) : available ? (
                <>
                  A v{available.version} saiu {available.publishedAt ? relativeTime(available.publishedAt) : 'recentemente'}.
                </>
              ) : status.release ? (
                <span className="flex items-center gap-1 text-green-500">
                  <IconCheck className="h-3.5 w-3.5" aria-hidden /> Esta é a versão mais recente
                </span>
              ) : (
                'Nenhuma release publicada ainda'
              )}
            </p>
          </div>

          {/* No celular os botões vão pra linha de baixo, ocupando a largura —
              antes dividiam a linha com a versão e cobriam o selo. */}
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <button
              onClick={handleCheck}
              disabled={checking}
              aria-label="Verificar novamente"
              title="Verificar novamente"
              className="btn-secondary flex h-9 w-9 shrink-0 items-center justify-center p-0"
            >
              <IconRefresh className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} aria-hidden />
            </button>
            {available && (
              <button onClick={() => setModalOpen(true)} className="btn-primary flex h-9 flex-1 items-center justify-center gap-2 px-4 text-sm sm:flex-none">
                <IconDownload className="h-4 w-4" aria-hidden />
                Atualizar para v{available.version}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-slate-200 bg-slate-50/60 px-5 py-3 sm:grid-cols-4 dark:border-slate-700 dark:bg-slate-900/40">
          <Meta label="Commit" value={current?.commit?.slice(0, 7) ?? '—'} />
          <Meta label="Node" value={current?.nodeVersion ?? '—'} />
          {/* uptimeSeconds é o process.uptime() da API (ver VersionService) —
              tempo desde o último restart do container, não do servidor. */}
          <Meta label="API sem reiniciar" value={current ? formatUptime(current.uptimeSeconds) : '—'} />
          <Meta label="Verificado" value={status ? relativeTime(status.checkedAt) : '—'} />
        </div>
      </section>

      {status === null && <Skeleton className="h-24" />}

      {releases.length > 0 && (
        <ReleaseList releases={releases} canInstall={!!selfUpdate?.available && !!available} onInstall={() => setModalOpen(true)} />
      )}

      {status?.error && (
        <Alert variant="warning" title="Não foi possível consultar novas versões.">
          {status.error}
        </Alert>
      )}

      {/* Fechado por padrão: são dezenas de linhas "Sem novidades" idênticas,
          úteis pra diagnosticar mas não pra encarar toda vez que a tela abre. */}
      <details className="card overflow-hidden p-0">
        <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-slate-600 marker:text-slate-400 dark:text-slate-300">
          Histórico de atualizações e verificações
          {history.length > 0 && <span className="ml-1.5 text-xs font-normal text-slate-400">({history.length})</span>}
        </summary>
        <div className="border-t border-slate-200 dark:border-slate-700">
          {history.length === 0 ? (
            <p className="px-5 py-4 text-sm text-slate-400">Nenhuma verificação registrada ainda.</p>
          ) : (
            history.map((h) =>
              h.type === 'update' ? (
                <div
                  key={h.id}
                  className="flex items-center justify-between gap-3 border-b border-l-[3px] border-slate-100 bg-indigo-500/5 py-2.5 pl-4 pr-5 text-xs last:border-b-0 dark:border-slate-800"
                  style={rowStatusBorderStyle('success')}
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-700 dark:text-slate-200">
                      {h.fromVersion ? `Atualizado de v${h.fromVersion} para v${h.toVersion}` : `Instalado na v${h.toVersion}`}
                    </p>
                    <p className="truncate text-slate-400">
                      {fmtDateTime(h.at)} · por {h.appliedBy}
                    </p>
                  </div>
                </div>
              ) : (
                <div
                  key={h.id}
                  className="flex items-center justify-between gap-3 border-b border-l-[3px] border-slate-100 py-2 pl-4 pr-5 text-xs last:border-b-0 dark:border-slate-800"
                  style={rowStatusBorderStyle(h.error ? 'warning' : h.updateAvailable ? 'info' : 'neutral')}
                >
                  <span className="truncate text-slate-500 dark:text-slate-400">
                    {fmtDateTime(h.at)} · v{h.installedVersion}
                  </span>
                  {h.updateAvailable && !h.error && (
                    <span className="shrink-0 font-mono text-slate-400">v{h.latestVersion}</span>
                  )}
                </div>
              ),
            )
          )}
        </div>
      </details>

      {modalOpen && available && current && (
        <UpdateModal
          installedVersion={current.version}
          release={available}
          selfUpdateAvailable={!!selfUpdate?.available}
          applying={applying}
          error={applyError}
          onApply={handleApply}
          onClose={() => setModalOpen(false)}
        />
      )}
    </div>
  );
}

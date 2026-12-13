'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { apiFetch, getToken, clearToken, addServiceVolume, removeServiceVolume } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from '@/components/Alert';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge, rowStatusBorderStyle, type StatusTone } from '@/components/StatusBadge';
import { Modal, ConfirmModal } from '@/components/Modal';
import { LiveLogsPanel } from '@/components/LiveLogsPanel';
import { WebTerminal } from '@/components/WebTerminal';
import { AutoDeployModal } from '@/components/AutoDeployModal';
import { InstallLogModal } from '@/components/InstallLogModal';
import { MetricCard, MetricValue } from '@/components/MetricCard';
import { Sparkline } from '@/components/Sparkline';
import { SqlImportButton } from '@/components/SqlImportButton';
import { PublishPortControl } from '@/components/PublishPortControl';
import { Checkbox } from '@/components/Checkbox';
import { DeploymentHistoryCard } from '@/components/DeploymentHistoryCard';
import { ServiceReplicationToggle } from '@/components/ServiceReplicationToggle';
import { ScheduledTasksTab } from '@/components/ScheduledTasksTab';
import { MetricsStrip } from '@/components/MetricsStrip';
import { TabBar } from '@/components/TabBar';
import { ServiceSideNav, ServiceSwitcher } from '@/components/ServiceSideNav';
import {
  IconActivity,
  IconGithub,
  IconKey,
  IconGlobe,
  IconShield,
  IconDisk,
  IconSettings,
  IconRefresh,
  IconPower,
  IconTrash,
  IconPlus,
  IconExternalLink,
  IconCopy,
  IconCheck,
  IconEye,
  IconEyeOff,
  IconTerminal,
  IconPencil,
  IconPlay,
  IconClock,
  IconArrowRightLeft,
  IconAlertTriangle,
  IconHardDrive,
  IconDownload,
  IconFileText,
  IconZap,
} from '@/components/icons';
import type {
  ProjectDetail,
  ProjectService,
  ProjectDomain,
  EndpointServiceInfo,
  CatalogSecurityFinding,
  ServiceVolume,
  VolumeBackupRun,
  BackupDestinationSummary,
} from '@/lib/types';
import { fmtDateTime } from '@/lib/time';

type TabKey = 'overview' | 'source' | 'history' | 'environment' | 'domains' | 'security' | 'advanced' | 'storage' | 'tasks' | 'terminal';

/** Serviço dono da rede quando a aba Avançado usa `service:<nome>` — aí
 * porta e domínio ficam com o container dele (ver `networkOwnerName` na API). */
function sharedNetworkOwner(service: ProjectService): string | null {
  return service.advancedConfig?.networkMode?.trim().match(/^service:(.+)$/)?.[1] ?? null;
}

function SharedNetworkNotice({ owner }: { owner: string }) {
  return (
    <Alert variant="warning" title={`Rede compartilhada com "${owner}"`}>
      Este serviço usa a rede de <span className="font-mono">{owner}</span> (aba Avançado). Porta publicada e domínio saem pelo
      container de {owner}: a porta publicada aqui é gravada no {owner}, e o domínio aponta pra ele na porta escolhida.
    </Alert>
  );
}

/** Mesma heurística de `apps/api/src/terminal/container-shell.util.ts` (não
 * dá pra reaproveitar entre front e back) — só decide se mostra o botão
 * extra "Console do banco"; a decisão de verdade é sempre refeita no
 * backend antes de abrir o shell. */
function looksLikeDatabase(image: string): boolean {
  const img = image.toLowerCase();
  return ['postgres', 'mysql', 'mariadb', 'mongo', 'redis'].some((needle) => img.includes(needle));
}

const SERVICE_STATUS_TONE: Record<ProjectService['status'], StatusTone> = {
  DEPLOYING: 'info',
  RUNNING: 'success',
  STOPPED: 'neutral',
  ERROR: 'danger',
};

const SERVICE_STATUS_LABEL: Record<ProjectService['status'], string> = {
  DEPLOYING: 'implantando',
  RUNNING: 'ativo',
  STOPPED: 'parado',
  ERROR: 'erro',
};

const RISK_TONE: Record<CatalogSecurityFinding['level'], StatusTone> = {
  low: 'neutral',
  medium: 'warning',
  high: 'danger',
  blocked: 'danger',
};

/**
 * Painel de UM serviço dentro do projeto — abas equivalentes ao que existia
 * espalhado em modais (ProjectServicesModal/DomainManagerModal/
 * AppCredentialsModal) antes da reestruturação em projetos, mais uma barra
 * de ações sempre visível no topo (implantar, iniciar/parar, reiniciar,
 * terminal, abrir, remover) e uma linha de CPU/Memória/Rede logo abaixo, em
 * vez de escondidas dentro de aba. O histórico de implantação
 * (`DeploymentHistoryCard`, alimentado por `ProjectDeploymentRun` no
 * backend) mostra cada deploy/redeploy com log completo — "Redirecionamentos"
 * e "Scripts" do EasyPanel continuam fora de escopo por enquanto.
 */
export default function ServicePage() {
  const params = useParams<{ id: string; name: string }>();
  const router = useRouter();
  const serviceName = decodeURIComponent(params.name);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [redeploying, setRedeploying] = useState(false);
  const [redeployNoCache, setRedeployNoCache] = useState(false);
  const [historyReloadKey, setHistoryReloadKey] = useState(0);
  const [showMovePicker, setShowMovePicker] = useState(false);
  const [moveTargetAppId, setMoveTargetAppId] = useState('');
  const [moving, setMoving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [togglingAutoDeploy, setTogglingAutoDeploy] = useState(false);
  const [statsHours, setStatsHours] = useState(1);

  function load() {
    apiFetch<ProjectDetail>(`/applications/${params.id}`)
      .then(setProject)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, [params.id]);
  useAutoRefresh(load, 15_000);

  /** Atalho pra ligar/desligar autodeploy sem abrir "Configurar autodeploy" —
   * pra ajustar branch/webhook manual, o modal continua existindo na aba
   * Fonte; aqui é só o toggle rápido, que é o que se mexe no dia a dia. */
  async function toggleAutoDeployQuick(deploymentId: string, enabled: boolean) {
    setTogglingAutoDeploy(true);
    try {
      await apiFetch(`/applications/${params.id}/deployments/${deploymentId}/auto-deploy`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao alterar o autodeploy');
    } finally {
      setTogglingAutoDeploy(false);
    }
  }

  if (error && !project) return <Alert variant="error">{error}</Alert>;
  if (!project) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const service = project.services.find((s) => s.name === serviceName);
  if (!service) {
    return <Alert variant="error">Serviço &quot;{serviceName}&quot; não existe mais neste projeto.</Alert>;
  }
  const deployment = project.deployments.find((d) => d.id === service.deploymentId);
  const fromGit = deployment?.sourceType === 'git';
  const activeDomain = project.domains.find((d) => d.serviceName === service.name && d.status === 'ACTIVE');
  const running = service.status === 'RUNNING';
  // Rótulo mostrado (apelido ou nome cru) — `service.name` continua sendo a
  // chave funcional usada em toda URL/prop/comparação abaixo.
  const displayLabel = service.displayName ?? service.name;

  async function lifecycleAction(a: 'start' | 'stop' | 'restart') {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/applications/${project!.id}/services/${encodeURIComponent(service!.name)}/${a}`, { method: 'POST' });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao executar ação');
    } finally {
      setBusy(false);
    }
  }

  async function removeService() {
    setBusy(true);
    try {
      await apiFetch(`/applications/${project!.id}/deployments/${service!.deploymentId}`, { method: 'DELETE' });
      router.push(`/projects/${project!.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao remover serviço');
      setBusy(false);
      setConfirmRemove(false);
    }
  }

  async function saveDisplayName() {
    setSavingName(true);
    try {
      await apiFetch(`/applications/${project!.id}/services/${encodeURIComponent(service!.name)}`, {
        method: 'PATCH',
        body: JSON.stringify({ displayName: nameDraft }),
      });
      setRenaming(false);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao renomear serviço');
    } finally {
      setSavingName(false);
    }
  }

  const TABS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    { key: 'overview', label: 'Visão geral', icon: <IconActivity className="h-4 w-4" /> },
    ...(fromGit ? [{ key: 'source' as const, label: 'Fonte', icon: <IconGithub className="h-4 w-4" /> }] : []),
    ...(fromGit ? [{ key: 'history' as const, label: 'Histórico', icon: <IconClock className="h-4 w-4" /> }] : []),
    { key: 'environment', label: 'Ambiente', icon: <IconKey className="h-4 w-4" /> },
    { key: 'domains', label: 'Domínios', icon: <IconGlobe className="h-4 w-4" /> },
    { key: 'security', label: 'Segurança', icon: <IconShield className="h-4 w-4" /> },
    { key: 'advanced', label: 'Avançado', icon: <IconDisk className="h-4 w-4" /> },
    { key: 'storage', label: 'Armazenamento', icon: <IconHardDrive className="h-4 w-4" /> },
    { key: 'tasks', label: 'Tarefas', icon: <IconClock className="h-4 w-4" /> },
    { key: 'terminal', label: 'Terminal', icon: <IconTerminal className="h-4 w-4" /> },
  ];

  return (
    <div className="flex gap-8">
      <ServiceSideNav
        projectId={project.id}
        projectName={project.name}
        services={project.services}
        current={service.name}
        tabs={TABS}
        activeTab={tab}
        onSelectTab={(k) => setTab(k as TabKey)}
      />
      <div className="min-w-0 flex-1">
      <ServiceSwitcher projectId={project.id} services={project.services} current={service.name} />
      <div className="mb-4 flex min-w-0 flex-wrap items-center gap-2">
        <Link href={`/projects/${project.id}`} className="page-title truncate text-slate-400 transition hover:text-indigo-600 dark:text-slate-500">
          {project.name}
        </Link>
        <span className="page-title text-slate-300 dark:text-slate-700">/</span>
        {renaming ? (
          <>
            <input
              autoFocus
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveDisplayName();
                if (e.key === 'Escape') setRenaming(false);
              }}
              placeholder={service.name}
              className="page-title rounded-lg border border-slate-300 bg-transparent px-2 py-0.5 dark:border-slate-600"
            />
            <button
              onClick={saveDisplayName}
              disabled={savingName}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-green-600 disabled:opacity-50 dark:hover:bg-slate-800"
              aria-label="Salvar nome"
            >
              <IconCheck className="h-4 w-4" aria-hidden />
            </button>
            <button
              onClick={() => setRenaming(false)}
              disabled={savingName}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:hover:bg-slate-800"
              aria-label="Cancelar"
            >
              ✕
            </button>
          </>
        ) : (
          <>
            <h1 className="page-title">{displayLabel}</h1>
            <button
              onClick={() => {
                setNameDraft(displayLabel);
                setRenaming(true);
              }}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800"
              aria-label="Renomear serviço"
              title="Renomear"
            >
              <IconPencil className="h-3.5 w-3.5" aria-hidden />
            </button>
          </>
        )}
        <StatusBadge tone={SERVICE_STATUS_TONE[service.status]}>{SERVICE_STATUS_LABEL[service.status]}</StatusBadge>
      </div>

      <div className="card mb-4 flex flex-wrap items-center gap-2 p-2.5">
        {fromGit && (
          <>
            <button
              onClick={() => {
                setRedeployNoCache(false);
                setRedeploying(true);
              }}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-lg bg-green-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-green-700 disabled:opacity-50"
            >
              <IconPlay className="h-3.5 w-3.5" aria-hidden />
              Implantar
            </button>
            <button
              onClick={() => {
                setRedeployNoCache(true);
                setRedeploying(true);
              }}
              disabled={busy}
              title="Reconstrói a imagem do zero, ignorando o cache de build"
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <IconRefresh className="h-3.5 w-3.5" aria-hidden />
              sem cache
            </button>
          </>
        )}
        <span className="mx-0.5 h-6 w-px shrink-0 bg-slate-200 dark:bg-slate-700" aria-hidden />
        {running ? (
          <button
            onClick={() => lifecycleAction('stop')}
            disabled={busy}
            aria-label="Parar serviço"
            title="Parar serviço"
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <IconPower className="h-4 w-4" aria-hidden />
          </button>
        ) : (
          <button
            onClick={() => lifecycleAction('start')}
            disabled={busy}
            aria-label="Iniciar serviço"
            title="Iniciar serviço"
            className="rounded-lg p-2 text-indigo-600 transition hover:bg-indigo-50 disabled:opacity-50 dark:text-indigo-400 dark:hover:bg-indigo-500/10"
          >
            <IconPower className="h-4 w-4" aria-hidden />
          </button>
        )}
        <button
          onClick={() => lifecycleAction('restart')}
          disabled={busy}
          aria-label="Reiniciar serviço"
          title="Reiniciar serviço"
          className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <IconRefresh className="h-4 w-4" aria-hidden />
        </button>
        <button
          onClick={() => setTab('terminal')}
          aria-label="Abrir terminal"
          title="Terminal"
          className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <IconTerminal className="h-4 w-4" aria-hidden />
        </button>
        {fromGit && deployment && (
          <button
            onClick={() => toggleAutoDeployQuick(deployment.id, !deployment.autoDeploy)}
            disabled={togglingAutoDeploy}
            aria-label={deployment.autoDeploy ? 'Desligar autodeploy' : 'Ligar autodeploy'}
            aria-pressed={deployment.autoDeploy}
            title={
              deployment.autoDeploy
                ? 'Autodeploy ligado — reimplanta a cada push. Clique pra desligar (branch/webhook ficam em Fonte → Configurar autodeploy)'
                : 'Autodeploy desligado — clique pra ligar (branch/webhook ficam em Fonte → Configurar autodeploy)'
            }
            className={`rounded-lg p-2 transition disabled:opacity-50 ${
              deployment.autoDeploy
                ? 'bg-indigo-500/10 text-indigo-600 hover:bg-indigo-500/20 dark:text-indigo-400'
                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <IconZap className="h-4 w-4" aria-hidden />
          </button>
        )}
        {activeDomain && (
          <a
            href={`https://${activeDomain.hostname}`}
            target="_blank"
            rel="noreferrer"
            aria-label="Abrir domínio"
            title="Abrir domínio"
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <IconExternalLink className="h-4 w-4" aria-hidden />
          </a>
        )}
        <button
          onClick={() => setConfirmRemove(true)}
          aria-label="Remover serviço"
          title="Remover serviço"
          className="rounded-lg p-2 text-slate-400 transition hover:bg-red-500/10 hover:text-red-500"
        >
          <IconTrash className="h-4 w-4" aria-hidden />
        </button>
        {!fromGit && (
          <button
            onClick={() => setShowMovePicker(true)}
            aria-label="Mover pra outro projeto"
            title="Mover pra outro projeto"
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <IconArrowRightLeft className="h-4 w-4" aria-hidden />
          </button>
        )}
        <div className="ml-auto flex shrink-0 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/60">
          {STATS_RANGES.map((r) => (
            <button
              key={r.label}
              onClick={() => setStatsHours(r.hours)}
              className={`tab-pill ${statsHours === r.hours ? 'tab-pill-active' : ''}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-4">
        <ServiceStatsBar applicationId={project.id} serviceName={service.name} hours={statsHours} />
      </div>

      {error && (
        <div className="mb-4">
          <Alert variant="error">{error}</Alert>
        </div>
      )}

      <div className="flex flex-col gap-5">
        <div className="lg:hidden">
          <TabBar items={TABS} active={tab} onSelect={(k) => setTab(k as TabKey)} />
        </div>

        <div className="min-w-0">
          {tab === 'overview' && <OverviewTab project={project} service={service} onChange={load} />}
          {tab === 'source' && deployment && <SourceTab project={project} deployment={deployment} onChange={load} />}
          {tab === 'history' && (
            <DeploymentHistoryCard
              applicationId={project.id}
              deploymentId={service.deploymentId}
              reloadKey={historyReloadKey}
              serverId={project.server.id}
            />
          )}
          {tab === 'environment' && deployment && (
            <EnvironmentTab applicationId={project.id} deploymentId={deployment.id} sourceType={deployment.sourceType} onChange={load} />
          )}
          {tab === 'domains' && <DomainsTab project={project} service={service} onChange={load} />}
          {tab === 'security' && deployment && <SecurityTab applicationId={project.id} deploymentId={deployment.id} />}
          {tab === 'advanced' && <AdvancedTab applicationId={project.id} service={service} onChange={load} />}
          {tab === 'storage' && <StorageTab applicationId={project.id} serverId={project.server.id} service={service} />}
          {tab === 'tasks' && <ScheduledTasksTab applicationId={project.id} serviceName={service.name} />}
          {tab === 'terminal' && <ShellTab applicationId={project.id} service={service} />}
        </div>
      </div>

      {redeploying && (
        <InstallLogModal
          serverId={project.server.id}
          op="service-redeploy-git"
          params={{ deploymentId: service.deploymentId, noCache: redeployNoCache }}
          title={redeployNoCache ? `Reimplantando ${displayLabel} sem cache` : `Reimplantando ${displayLabel}`}
          onClose={() => {
            setRedeploying(false);
            load();
          }}
          onDone={() => {
            load();
            setHistoryReloadKey((k) => k + 1);
          }}
        />
      )}

      {confirmRemove && (
        <ConfirmModal
          title="Remover serviço"
          message={`Remover "${displayLabel}" deste projeto? Os containers e volumes desse serviço são apagados. O resto do projeto continua no ar.`}
          confirmLabel="Remover"
          danger
          loading={busy}
          onConfirm={removeService}
          onCancel={() => setConfirmRemove(false)}
        />
      )}

      {showMovePicker && (
        <MoveServiceModal
          currentApplicationId={project.id}
          currentServerId={project.server.id}
          onPick={(targetId) => {
            setMoveTargetAppId(targetId);
            setShowMovePicker(false);
            setMoving(true);
          }}
          onClose={() => setShowMovePicker(false)}
        />
      )}

      {moving && (
        <InstallLogModal
          serverId={project.server.id}
          op="service-move"
          params={{ deploymentId: service.deploymentId, targetApplicationId: moveTargetAppId }}
          title={`Movendo ${displayLabel}`}
          onClose={() => setMoving(false)}
          onDone={() => router.push(`/projects/${moveTargetAppId}/services/${encodeURIComponent(service.name)}`)}
        />
      )}
      </div>
    </div>
  );
}

interface MoveTargetProject {
  id: string;
  name: string;
  server: { id: string };
}

/** Lista só projetos do MESMO servidor — mover entre servidores exigiria
 * transferir dado de verdade (SSH-to-SSH), fora de escopo por enquanto (ver
 * docstring de `moveDeployment` no backend). */
function MoveServiceModal({
  currentApplicationId,
  currentServerId,
  onPick,
  onClose,
}: {
  currentApplicationId: string;
  currentServerId: string;
  onPick: (targetApplicationId: string) => void;
  onClose: () => void;
}) {
  const [projects, setProjects] = useState<MoveTargetProject[] | null>(null);
  const [selected, setSelected] = useState('');

  useEffect(() => {
    apiFetch<MoveTargetProject[]>('/applications')
      .then((list) => setProjects(list.filter((p) => p.id !== currentApplicationId && p.server.id === currentServerId)))
      .catch(() => setProjects([]));
  }, [currentApplicationId, currentServerId]);

  return (
    <Modal title="Mover pra outro projeto" onClose={onClose} maxWidth="max-w-sm">
      <div className="space-y-4">
        <p className="text-xs text-slate-400">
          O container é recriado no projeto de destino (nome e rede mudam) — os dados continuam, mas o serviço reinicia
          rapidamente. Só entre projetos do mesmo servidor.
        </p>
        {!projects ? (
          <Skeleton className="h-9" />
        ) : projects.length === 0 ? (
          <p className="text-sm text-slate-400">Nenhum outro projeto neste servidor.</p>
        ) : (
          <select value={selected} onChange={(e) => setSelected(e.target.value)} className="input" autoFocus>
            <option value="">Selecione um projeto...</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="btn-secondary px-3.5 py-2 text-sm">
            Cancelar
          </button>
          <button onClick={() => onPick(selected)} disabled={!selected} className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50">
            Mover
          </button>
        </div>
      </div>
    </Modal>
  );
}

function OverviewTab({
  project,
  service,
  onChange,
}: {
  project: ProjectDetail;
  service: ProjectService;
  onChange: () => void;
}) {
  const [endpoints, setEndpoints] = useState<EndpointServiceInfo[] | null>(null);

  useEffect(() => {
    apiFetch<EndpointServiceInfo[]>(`/applications/${project.id}/endpoints`)
      .then(setEndpoints)
      .catch(() => {});
  }, [project.id]);

  const endpoint = endpoints?.find((e) => e.serviceName === service.name);
  const isDb = looksLikeDatabase(service.image);

  return (
    <div className="space-y-4">
      <div className="card grid grid-cols-1 gap-4 p-4 text-sm sm:grid-cols-2">
        <div>
          <p className="text-xs text-slate-400">Imagem</p>
          <p className="truncate font-mono text-xs text-slate-700 dark:text-slate-200">{service.image}</p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Container</p>
          <p className="truncate font-mono text-xs text-slate-700 dark:text-slate-200">{service.containerName}</p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Rodando</p>
          <p className="text-slate-700 dark:text-slate-200">{endpoint?.running ? 'Sim' : 'Não'}</p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Portas internas</p>
          <p className="text-slate-700 dark:text-slate-200">
            {endpoint?.ports.length ? endpoint.ports.map((p) => `${p.port}/${p.protocol}`).join(', ') : '—'}
          </p>
        </div>
      </div>

      {isDb && (
        <div className="card space-y-3 p-3.5">
          <p className="section-label">Ferramentas de banco</p>
          <div className="flex flex-wrap gap-2">
            <SqlImportButton
              applicationId={project.id}
              serviceName={service.name}
              image={service.image}
              serverId={project.server.id}
            />
            <a href={`/databases/${service.id}`} className="btn-secondary flex items-center gap-1.5 px-3.5 py-2 text-sm">
              <IconGlobe className="h-4 w-4" aria-hidden />
              Gerenciar dados
            </a>
          </div>
        </div>
      )}

      {sharedNetworkOwner(service) && <SharedNetworkNotice owner={sharedNetworkOwner(service)!} />}

      <div className="card p-3.5">
        <PublishPortControl
          applicationId={project.id}
          serviceName={service.name}
          publishedPort={service.publishedPort}
          publishedPortAllowedCidr={service.publishedPortAllowedCidr}
          publishedPortProtocol={service.publishedPortProtocol}
          onChange={onChange}
        />
      </div>

      <ServiceReplicationToggle
        appId={project.id}
        serverId={project.server.id}
        serviceName={service.name}
        enabled={!!service.replicationEnabled}
        onChanged={onChange}
      />

      <LiveLogsPanel serverId={project.server.id} containerId={service.containerName} />
    </div>
  );
}

function SourceTab({
  project,
  deployment,
  onChange,
}: {
  project: ProjectDetail;
  deployment: NonNullable<ProjectDetail['deployments'][number]>;
  onChange: () => void;
}) {
  const [showAutoDeploy, setShowAutoDeploy] = useState(false);
  const [showEditSource, setShowEditSource] = useState(false);

  return (
    <div className="space-y-4">
      <div className="card space-y-2.5 p-4 text-sm">
        <Row label="Repositório" value={deployment.repoUrl?.replace('https://', '').replace('.git', '') ?? '—'} />
        <Row label="Branch/tag" value={deployment.gitRef ?? '—'} />
        <Row label="Build" value={deployment.buildMethod === 'nixpacks' ? 'Nixpacks' : 'Dockerfile'} />
        {deployment.buildMethod === 'dockerfile' && <Row label="Caminho do Dockerfile" value={deployment.dockerfilePath ?? 'Dockerfile'} />}
        <Row label="Autodeploy" value={deployment.autoDeploy ? 'Ativado' : 'Desativado'} />
      </div>

      <div className="flex flex-wrap gap-2">
        <button onClick={() => setShowEditSource(true)} className="btn-secondary flex items-center gap-1.5 px-3.5 py-2 text-sm">
          <IconPencil className="h-4 w-4" aria-hidden />
          Editar fonte
        </button>
        <button onClick={() => setShowAutoDeploy(true)} className="btn-secondary flex items-center gap-1.5 px-3.5 py-2 text-sm">
          <IconSettings className="h-4 w-4" aria-hidden />
          Configurar autodeploy
        </button>
      </div>

      {showAutoDeploy && (
        <AutoDeployModal
          applicationId={project.id}
          deploymentId={deployment.id}
          appName={project.name}
          onClose={() => {
            setShowAutoDeploy(false);
            onChange();
          }}
        />
      )}

      {showEditSource && (
        <EditSourceModal
          applicationId={project.id}
          deployment={deployment}
          onClose={() => setShowEditSource(false)}
          onSaved={() => {
            setShowEditSource(false);
            onChange();
          }}
        />
      )}
    </div>
  );
}

interface GitAccountOption {
  id: string;
  label: string;
  host: string;
  authMethod: string;
  tokenHint: string | null;
}

interface GitHubRepoOption {
  fullName: string;
  private: boolean;
  defaultBranch: string;
}

function EditSourceModal({
  applicationId,
  deployment,
  onClose,
  onSaved,
}: {
  applicationId: string;
  deployment: NonNullable<ProjectDetail['deployments'][number]>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [repoUrl, setRepoUrl] = useState(deployment.repoUrl ?? '');
  const [gitRef, setGitRef] = useState(deployment.gitRef ?? 'main');
  const [buildMethod, setBuildMethod] = useState<'dockerfile' | 'nixpacks'>(deployment.buildMethod === 'nixpacks' ? 'nixpacks' : 'dockerfile');
  const [dockerfilePath, setDockerfilePath] = useState(deployment.dockerfilePath ?? 'Dockerfile');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoDeployDisabled, setAutoDeployDisabled] = useState(false);

  // Mesmo padrão do GitDeployWizard: conta conectada via "Conectar com
  // GitHub" consegue listar os próprios repositórios/branches — troca "cole
  // a URL e digite a branch" por "escolha da lista", sem digitar nada errado.
  const [accounts, setAccounts] = useState<GitAccountOption[]>([]);
  const githubAppAccounts = useMemo(() => accounts.filter((a) => a.authMethod === 'github_app'), [accounts]);
  const [pickerMode, setPickerMode] = useState<'list' | 'manual'>('manual');
  const [gitAccountId, setGitAccountId] = useState(deployment.gitAccountId ?? '');
  const [repos, setRepos] = useState<GitHubRepoOption[] | null>(null);
  const [reposError, setReposError] = useState<string | null>(null);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [branches, setBranches] = useState<string[] | null>(null);

  useEffect(() => {
    apiFetch<GitAccountOption[]>('/git-accounts').then(setAccounts).catch(() => {});
  }, []);

  // Pré-seleciona a conta e o repositório atuais quando a implantação já
  // usa uma conta GitHub App — sem isso, trocar pra "Escolher da lista"
  // sempre começaria do zero mesmo já tendo repositório configurado.
  useEffect(() => {
    if (githubAppAccounts.length === 0) return;
    const parsed = repoUrl.match(/github\.com\/([^/]+\/[^/.]+)/i);
    if (parsed) setSelectedRepo(parsed[1]);
    if (deployment.gitAccountId && githubAppAccounts.some((a) => a.id === deployment.gitAccountId)) {
      setGitAccountId(deployment.gitAccountId);
      setPickerMode('list');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [githubAppAccounts.length]);

  useEffect(() => {
    if (pickerMode !== 'list' || !gitAccountId) return;
    setRepos(null);
    setReposError(null);
    apiFetch<GitHubRepoOption[]>(`/git-accounts/${gitAccountId}/repos`)
      .then(setRepos)
      .catch((e) => setReposError(e instanceof Error ? e.message : 'Falha ao listar repositórios'));
  }, [pickerMode, gitAccountId]);

  useEffect(() => {
    if (pickerMode !== 'list' || !selectedRepo || !gitAccountId) return;
    const [owner, name] = selectedRepo.split('/');
    setRepoUrl(`https://github.com/${selectedRepo}.git`);
    setBranches(null);
    apiFetch<string[]>(`/git-accounts/${gitAccountId}/repos/${owner}/${name}/branches`)
      .then(setBranches)
      .catch(() => setBranches(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerMode, selectedRepo, gitAccountId]);

  async function submit() {
    if (!repoUrl.trim() || !gitRef.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await apiFetch<{ autoDeployDisabled: boolean }>(`/applications/${applicationId}/deployments/${deployment.id}/source`, {
        method: 'PATCH',
        body: JSON.stringify({
          repoUrl: repoUrl.trim(),
          gitRef: gitRef.trim(),
          buildMethod,
          dockerfilePath,
          ...(pickerMode === 'list' && gitAccountId ? { gitAccountId } : {}),
        }),
      });
      if (result.autoDeployDisabled) {
        setAutoDeployDisabled(true);
        // Dá tempo da pessoa ler o aviso antes de fechar sozinho.
        setTimeout(onSaved, 1800);
        return;
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
      setSaving(false);
    }
  }

  return (
    <Modal title="Editar fonte" onClose={onClose} maxWidth="max-w-md">
      <div className="space-y-3">
        {error && <Alert variant="error">{error}</Alert>}
        {autoDeployDisabled ? (
          <Alert variant="warning">
            Repositório trocado — o autodeploy foi desativado porque o webhook antigo apontava pro repositório
            anterior. Reative em &quot;Configurar autodeploy&quot; quando quiser.
          </Alert>
        ) : (
          <>
            {githubAppAccounts.length > 0 && (
              <div className="flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/60">
                <button
                  type="button"
                  onClick={() => setPickerMode('list')}
                  className={`tab-pill flex-1 ${pickerMode === 'list' ? 'tab-pill-active' : ''}`}
                >
                  Escolher da lista
                </button>
                <button
                  type="button"
                  onClick={() => setPickerMode('manual')}
                  className={`tab-pill flex-1 ${pickerMode === 'manual' ? 'tab-pill-active' : ''}`}
                >
                  Colar URL manualmente
                </button>
              </div>
            )}

            {pickerMode === 'list' && githubAppAccounts.length > 0 ? (
              <>
                {githubAppAccounts.length > 1 && (
                  <label className="block text-sm">
                    <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Conta</span>
                    <select value={gitAccountId} onChange={(e) => setGitAccountId(e.target.value)} className="input">
                      {githubAppAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="block text-sm">
                  <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Repositório</span>
                  {reposError ? (
                    <Alert variant="error">{reposError}</Alert>
                  ) : repos === null ? (
                    <p className="text-sm text-slate-400">Carregando repositórios...</p>
                  ) : (
                    <select value={selectedRepo} onChange={(e) => setSelectedRepo(e.target.value)} className="input">
                      <option value="">Selecione...</option>
                      {repos.map((r) => (
                        <option key={r.fullName} value={r.fullName}>
                          {r.fullName} {r.private ? '(privado)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </label>

                {selectedRepo && (
                  <label className="block text-sm">
                    <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Branch, tag ou commit</span>
                    {branches === null ? (
                      <p className="text-sm text-slate-400">Carregando branches...</p>
                    ) : (
                      <select value={gitRef} onChange={(e) => setGitRef(e.target.value)} className="input">
                        {branches.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                )}
              </>
            ) : (
              <>
                <label className="block text-sm">
                  <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Repositório</span>
                  <input
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    placeholder="https://github.com/usuario/projeto"
                    className="input font-mono text-xs"
                  />
                </label>
                <label className="block text-sm">
                  <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Branch, tag ou commit</span>
                  <input value={gitRef} onChange={(e) => setGitRef(e.target.value)} placeholder="main" className="input" />
                </label>
              </>
            )}

            <label className="block text-sm">
              <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Build</span>
              <select value={buildMethod} onChange={(e) => setBuildMethod(e.target.value as 'dockerfile' | 'nixpacks')} className="input">
                <option value="dockerfile">Dockerfile</option>
                <option value="nixpacks">Nixpacks</option>
              </select>
            </label>
            {buildMethod === 'dockerfile' && (
              <label className="block text-sm">
                <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Caminho do Dockerfile</span>
                <input value={dockerfilePath} onChange={(e) => setDockerfilePath(e.target.value)} placeholder="Dockerfile" className="input font-mono text-xs" />
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button onClick={onClose} className="btn-secondary px-3.5 py-2 text-sm">
                Cancelar
              </button>
              <button
                onClick={submit}
                disabled={saving || !repoUrl.trim() || !gitRef.trim()}
                className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50"
              >
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function EnvironmentTab({
  applicationId,
  deploymentId,
  sourceType,
  onChange,
}: {
  applicationId: string;
  deploymentId: string;
  sourceType: string;
  onChange: () => void;
}) {
  const [credentials, setCredentials] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<Record<string, string>>(`/applications/${applicationId}/deployments/${deploymentId}/credentials`)
      .then(setCredentials)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }, [applicationId, deploymentId]);

  function copy(key: string, value: string) {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  }

  const entries = credentials ? Object.entries(credentials) : [];
  const isGit = sourceType === 'git';

  return (
    <div className="space-y-4">
      {error && <Alert variant="error">{error}</Alert>}
      {!credentials && !error && <Skeleton className="h-24" />}

      {credentials && entries.length > 0 && (
        <div className="card p-3.5">
          <div className="mb-3 flex items-center justify-between">
            <p className="section-label">Segredos gerados</p>
            <button onClick={() => setRevealed((v) => !v)} className="flex items-center gap-1 text-xs text-indigo-600 hover:underline dark:text-indigo-400">
              {revealed ? <IconEyeOff className="h-3.5 w-3.5" /> : <IconEye className="h-3.5 w-3.5" />}
              {revealed ? 'Ocultar valores' : 'Mostrar valores'}
            </button>
          </div>
          <div className="space-y-2">
            {entries.map(([key, value]) => (
              <div key={key} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
                <div className="min-w-0">
                  <p className="text-xs text-slate-500">{key}</p>
                  <p className="truncate font-mono text-sm">{revealed ? value : '••••••••••••'}</p>
                </div>
                <button onClick={() => copy(key, value)} className="shrink-0 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                  {copiedKey === key ? (
                    <span className="flex items-center gap-1"><IconCheck className="h-3.5 w-3.5" />Copiado</span>
                  ) : (
                    <span className="flex items-center gap-1"><IconCopy className="h-3.5 w-3.5" />Copiar</span>
                  )}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {credentials && isGit && <GitEnvEditor applicationId={applicationId} deploymentId={deploymentId} onChange={onChange} />}

      {credentials && !isGit && entries.length === 0 && <p className="text-sm text-slate-400">Este serviço não gerou segredos.</p>}
    </div>
  );
}

type EnvMode = 'list' | 'bulk';

function envToBulkText(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function bulkTextToEnv(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=');
        return i === -1 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
      })
      .filter(([k]) => k),
  );
}

/** Variáveis de ambiente de um serviço implantado a partir de repositório —
 * duas formas de editar a mesma lista: uma a uma (menos erro pra poucas
 * variáveis) ou tudo de uma vez em texto CHAVE=valor (mais rápido pra colar
 * um .env inteiro). Salvar recria o container sem reconstruir a imagem. */
function GitEnvEditor({ applicationId, deploymentId, onChange }: { applicationId: string; deploymentId: string; onChange: () => void }) {
  const [env, setEnv] = useState<Record<string, string> | null>(null);
  const [rows, setRows] = useState<{ key: string; value: string }[]>([]);
  const [bulkText, setBulkText] = useState('');
  const [mode, setMode] = useState<EnvMode>('list');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiFetch<Record<string, string>>(`/applications/${applicationId}/deployments/${deploymentId}/env`)
      .then((data) => {
        setEnv(data);
        setRows(Object.entries(data).map(([key, value]) => ({ key, value })));
        setBulkText(envToBulkText(data));
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }, [applicationId, deploymentId]);

  function switchMode(next: EnvMode) {
    if (next === mode) return;
    if (next === 'bulk') {
      setBulkText(envToBulkText(Object.fromEntries(rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value]))));
    } else {
      setRows(Object.entries(bulkTextToEnv(bulkText)).map(([key, value]) => ({ key, value })));
    }
    setMode(next);
  }

  function updateRow(i: number, field: 'key' | 'value', v: string) {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: v } : r)));
  }

  function removeRow(i: number) {
    setRows((prev) => prev.filter((_, idx) => idx !== i));
  }

  async function save() {
    const finalEnv =
      mode === 'bulk' ? bulkTextToEnv(bulkText) : Object.fromEntries(rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value]));
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await apiFetch(`/applications/${applicationId}/deployments/${deploymentId}/env`, {
        method: 'PATCH',
        body: JSON.stringify({ env: finalEnv }),
      });
      setEnv(finalEnv);
      setRows(Object.entries(finalEnv).map(([key, value]) => ({ key, value })));
      setBulkText(envToBulkText(finalEnv));
      setSaved(true);
      onChange();
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  if (!env) return <Skeleton className="h-24" />;

  return (
    <div className="card space-y-3 p-3.5">
      <div className="flex items-center justify-between">
        <p className="section-label">Variáveis de ambiente</p>
        <div className="flex gap-1 rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-700">
          <button
            onClick={() => switchMode('list')}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              mode === 'list' ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
            }`}
          >
            Uma a uma
          </button>
          <button
            onClick={() => switchMode('bulk')}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              mode === 'bulk' ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
            }`}
          >
            Editar tudo
          </button>
        </div>
      </div>

      {mode === 'list' ? (
        <div className="space-y-2">
          {rows.length === 0 && <p className="text-sm text-slate-400">Nenhuma variável definida.</p>}
          {rows.map((row, i) => (
            <div key={i} className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex flex-1 gap-2">
                <input
                  value={row.key}
                  onChange={(e) => updateRow(i, 'key', e.target.value)}
                  placeholder="CHAVE"
                  className="input h-9 flex-1 font-mono text-xs uppercase"
                />
                <input
                  value={row.value}
                  onChange={(e) => updateRow(i, 'value', e.target.value)}
                  placeholder="valor"
                  className="input h-9 flex-1 font-mono text-xs"
                />
              </div>
              <button
                onClick={() => removeRow(i)}
                className="flex shrink-0 items-center justify-center gap-1.5 self-end rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10 sm:self-auto"
                aria-label="Remover variável"
              >
                <IconTrash className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ))}
          <button
            onClick={() => setRows((prev) => [...prev, { key: '', value: '' }])}
            className="flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
          >
            <IconPlus className="h-3.5 w-3.5" aria-hidden />
            Adicionar variável
          </button>
        </div>
      ) : (
        <textarea
          value={bulkText}
          onChange={(e) => setBulkText(e.target.value)}
          placeholder={'CHAVE=valor\nOUTRA_CHAVE=outro valor'}
          rows={8}
          className="input font-mono text-xs"
        />
      )}

      {error && <Alert variant="error">{error}</Alert>}

      <div className="flex items-center justify-end gap-2">
        {saved && <span className="text-xs text-green-600 dark:text-green-400">Salvo — container recriado.</span>}
        <button onClick={save} disabled={saving} className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50">
          {saving ? 'Salvando...' : 'Salvar'}
        </button>
      </div>
      <p className="text-[11px] text-slate-400">Salvar recria o container com as novas variáveis — a imagem não é reconstruída.</p>
    </div>
  );
}

const DOMAIN_TONE: Record<string, StatusTone> = {
  ACTIVE: 'success',
  PENDING: 'info',
  ERROR: 'danger',
};

interface CloudflareZoneOption {
  id: string;
  name: string;
  status: string;
}

/** Rótulo curto e legível pra sugestão de domínio aleatório — não precisa ser
 * criptograficamente forte, só improvável de colidir com outro subdomínio já
 * usado na mesma zona. */
function randomDomainLabel(base: string): string {
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'app'}-${Math.random().toString(36).slice(2, 6)}`;
}

function DomainsTab({
  project,
  service,
  onChange,
}: {
  project: ProjectDetail;
  service: ProjectService;
  onChange: () => void;
}) {
  const [endpoints, setEndpoints] = useState<EndpointServiceInfo[] | null>(null);
  const [zones, setZones] = useState<CloudflareZoneOption[]>([]);
  const [formTarget, setFormTarget] = useState<'new' | ProjectDomain | null>(null);
  const [hostname, setHostname] = useState('');
  const [port, setPort] = useState<number | null>(null);
  const [createDnsRecord, setCreateDnsRecord] = useState(true);
  const [proxied, setProxied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  const [maintenanceTarget, setMaintenanceTarget] = useState<ProjectDomain | null>(null);
  const [maintEnabled, setMaintEnabled] = useState(false);
  const [maintTitle, setMaintTitle] = useState('');
  const [maintDescription, setMaintDescription] = useState('');
  const [maintAllowedIps, setMaintAllowedIps] = useState('');
  const [maintSaving, setMaintSaving] = useState(false);
  const [maintError, setMaintError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<EndpointServiceInfo[]>(`/applications/${project.id}/endpoints`)
      .then((list) => {
        setEndpoints(list);
        const endpoint = list.find((e) => e.serviceName === service.name);
        const recommended = endpoint?.ports.find((p) => p.recommended) ?? endpoint?.ports[0];
        if (recommended) setPort(recommended.port);
      })
      .catch(() => {});
    // Sem conta Cloudflare conectada, a API devolve 404 — sem problema, só
    // significa que o botão de gerar domínio aleatório fica escondido.
    apiFetch<CloudflareZoneOption[]>('/cloudflare/zones')
      .then(setZones)
      .catch(() => {});
  }, [project.id, service.name]);

  const domains = project.domains.filter((d) => d.serviceName === service.name);
  const endpoint = endpoints?.find((e) => e.serviceName === service.name);
  const isEditing = formTarget !== null && formTarget !== 'new';

  function openAdd() {
    setError(null);
    setHostname('');
    const recommended = endpoint?.ports.find((p) => p.recommended) ?? endpoint?.ports[0];
    setPort(recommended?.port ?? null);
    setCreateDnsRecord(true);
    setProxied(false);
    setFormTarget('new');
  }

  function openEdit(domain: ProjectDomain) {
    setError(null);
    setHostname(domain.hostname);
    setPort(domain.targetPort);
    setFormTarget(domain);
  }

  function generateRandom() {
    if (zones.length === 0) return;
    setHostname(`${randomDomainLabel(service.name)}.${zones[0].name}`);
  }

  async function submit() {
    if (!hostname.trim() || !port) return;
    setSaving(true);
    setError(null);
    try {
      if (formTarget && formTarget !== 'new') {
        await apiFetch(`/applications/${project.id}/domains/${formTarget.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ hostname: formTarget.hostname, serviceName: service.name, port }),
        });
      } else {
        await apiFetch(`/applications/${project.id}/domains`, {
          method: 'POST',
          body: JSON.stringify({ hostname: hostname.trim(), serviceName: service.name, port, createDnsRecord, proxied }),
        });
      }
      setFormTarget(null);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar domínio');
    } finally {
      setSaving(false);
    }
  }

  async function remove(domainId: string) {
    setRemovingId(domainId);
    setError(null);
    try {
      await apiFetch(`/domains/${domainId}`, { method: 'DELETE' });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao remover domínio');
    } finally {
      setRemovingId(null);
    }
  }

  async function verify(domainId: string) {
    setVerifyingId(domainId);
    setError(null);
    try {
      await apiFetch(`/domains/${domainId}/verify`);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao verificar domínio');
    } finally {
      setVerifyingId(null);
    }
  }

  function openMaintenance(domain: ProjectDomain) {
    setMaintError(null);
    setMaintenanceTarget(domain);
    setMaintEnabled(domain.maintenanceEnabled);
    setMaintTitle(domain.maintenanceTitle ?? '');
    setMaintDescription(domain.maintenanceDescription ?? '');
    setMaintAllowedIps((domain.maintenanceAllowedIps ?? '').split(',').filter(Boolean).join('\n'));
  }

  async function submitMaintenance() {
    if (!maintenanceTarget) return;
    setMaintSaving(true);
    setMaintError(null);
    try {
      await apiFetch(`/applications/${project.id}/domains/${maintenanceTarget.id}/maintenance`, {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: maintEnabled,
          title: maintTitle.trim() || undefined,
          description: maintDescription.trim() || undefined,
          allowedIps: maintAllowedIps
            .split('\n')
            .map((ip) => ip.trim())
            .filter(Boolean),
        }),
      });
      setMaintenanceTarget(null);
      onChange();
    } catch (e) {
      setMaintError(e instanceof Error ? e.message : 'Falha ao salvar modo de manutenção');
    } finally {
      setMaintSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {error && <Alert variant="error">{error}</Alert>}
      {sharedNetworkOwner(service) && <SharedNetworkNotice owner={sharedNetworkOwner(service)!} />}
      {domains.length === 0 ? (
        <p className="text-sm text-slate-400">Nenhum domínio associado a este serviço.</p>
      ) : (
        <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-700">
          {domains.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-3 border-l-[3px] py-2.5 pl-3.5 pr-4" style={rowStatusBorderStyle(DOMAIN_TONE[d.status] ?? 'neutral')}>
              <div className="flex min-w-0 items-center gap-2.5">
                <IconGlobe className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm font-medium text-slate-700 dark:text-slate-200">{d.hostname}</p>
                  <p className="flex flex-wrap items-center gap-x-2 font-mono text-xs text-slate-400">
                    <span>porta {d.targetPort}</span>
                    {d.lastProbeAt && !d.maintenanceEnabled && (
                      <span
                        className={`inline-flex items-center gap-1 font-sans ${d.lastProbeOk ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}
                        title={`Monitor de site: verificado ${relativeTime(d.lastProbeAt)}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${d.lastProbeOk ? 'bg-emerald-500' : 'bg-red-500'}`} />
                        {d.lastProbeOk
                          ? `no ar · ${d.lastProbeMs ?? '?'} ms`
                          : `${(d.probeFailures ?? 0) >= 3 ? 'fora do ar' : 'falhou'}${d.lastProbeError ? ` · ${d.lastProbeError}` : ''}`}
                      </span>
                    )}
                  </p>
                  {d.status === 'ERROR' && d.lastError && <p className="truncate text-xs text-red-500 dark:text-red-400">{d.lastError}</p>}
                  {d.status === 'PENDING' && (
                    <p className="truncate text-xs text-slate-400">Aguardando DNS/certificado — verificado automaticamente a cada poucos minutos</p>
                  )}
                  {d.maintenanceEnabled && (
                    <p className="flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                      <IconAlertTriangle className="h-3.5 w-3.5" aria-hidden />
                      Em manutenção
                    </p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  onClick={() => openMaintenance(d)}
                  title="Modo de manutenção"
                  className={`rounded-lg p-2 transition hover:bg-slate-100 dark:hover:bg-slate-700 ${
                    d.maintenanceEnabled ? 'text-amber-500' : 'text-slate-400 hover:text-indigo-600'
                  }`}
                  aria-label="Modo de manutenção"
                >
                  <IconAlertTriangle className="h-4 w-4" aria-hidden />
                </button>
                <a
                  href={`https://${d.hostname}`}
                  target="_blank"
                  rel="noreferrer"
                  title={d.status !== 'ACTIVE' ? 'Domínio ainda não verificado — pode não abrir ainda' : undefined}
                  className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-700"
                  aria-label="Abrir domínio"
                >
                  <IconExternalLink className="h-4 w-4" aria-hidden />
                </a>
                {d.status !== 'ACTIVE' && (
                  <button
                    onClick={() => verify(d.id)}
                    disabled={verifyingId === d.id}
                    title="Verificar agora"
                    className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-50 dark:hover:bg-slate-700"
                    aria-label="Verificar domínio"
                  >
                    <IconRefresh className={`h-4 w-4 ${verifyingId === d.id ? 'animate-spin' : ''}`} aria-hidden />
                  </button>
                )}
                <button
                  onClick={() => openEdit(d)}
                  className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-700"
                  aria-label="Editar domínio"
                >
                  <IconPencil className="h-4 w-4" aria-hidden />
                </button>
                <button
                  onClick={() => remove(d.id)}
                  disabled={removingId === d.id}
                  className="rounded-lg p-2 text-slate-400 transition hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-500/10"
                  aria-label="Remover domínio"
                >
                  <IconTrash className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {formTarget === null ? (
        <button onClick={openAdd} className="btn-secondary flex items-center gap-1.5 px-3.5 py-2 text-sm">
          <IconPlus className="h-4 w-4" aria-hidden />
          Adicionar domínio
        </button>
      ) : (
        <div className="card space-y-3 p-3.5">
          <p className="section-label">{isEditing ? 'Editar domínio' : 'Novo domínio'}</p>
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Domínio</span>
            <div className="flex gap-2">
              <input
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder="app.seudominio.com"
                disabled={isEditing}
                className="input disabled:opacity-60"
              />
              {!isEditing && zones.length > 0 && (
                <button
                  type="button"
                  onClick={generateRandom}
                  title={`Gerar domínio aleatório em ${zones[0].name}`}
                  className="btn-secondary flex shrink-0 items-center gap-1.5 px-3 text-sm"
                >
                  <IconRefresh className="h-4 w-4" aria-hidden />
                  Aleatório
                </button>
              )}
            </div>
            {isEditing && (
              <p className="mt-1.5 text-xs text-slate-400">
                O nome do domínio não pode ser trocado por aqui — remova e crie um novo se precisar de outro.
              </p>
            )}
          </label>
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Porta</span>
            <input
              type="number"
              min={1}
              max={65535}
              list="service-port-suggestions"
              value={port ?? ''}
              onChange={(e) => setPort(e.target.value ? Number(e.target.value) : null)}
              placeholder="ex.: 3000"
              className="input"
            />
            {endpoint && endpoint.ports.length > 0 && (
              <datalist id="service-port-suggestions">
                {endpoint.ports.map((p) => (
                  <option key={p.port} value={p.port}>
                    {p.port}/{p.protocol}
                    {p.recommended ? ' (recomendada)' : ''}
                  </option>
                ))}
              </datalist>
            )}
            <p className="mt-1.5 text-xs text-slate-400">
              {endpoint && endpoint.ports.length > 0
                ? 'Detectadas automaticamente no container — digite outra se nenhuma for a certa.'
                : endpoint && !endpoint.running
                  ? 'Container não está rodando — não deu pra detectar as portas automaticamente. Digite a porta manualmente.'
                  : 'Nenhuma porta detectada automaticamente — digite a porta manualmente.'}
            </p>
          </label>
          {!isEditing && (
            <Checkbox checked={createDnsRecord} onChange={setCreateDnsRecord} label="Criar registro DNS na Cloudflare automaticamente" />
          )}
          {!isEditing && createDnsRecord && (
            <Checkbox
              checked={proxied}
              onChange={setProxied}
              label="Ativar proxy da Cloudflare (nuvem laranja)"
              hint="— esconde o IP real e passa pela CDN/WAF"
              className="pl-6"
            />
          )}
          <div className="flex justify-end gap-2">
            <button onClick={() => setFormTarget(null)} className="btn-secondary px-3.5 py-2 text-sm">
              Cancelar
            </button>
            <button onClick={submit} disabled={saving || !hostname.trim() || !port} className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50">
              {saving ? 'Salvando...' : isEditing ? 'Salvar' : 'Criar'}
            </button>
          </div>
        </div>
      )}

      {maintenanceTarget && (
        <div className="card space-y-3 p-3.5">
          {maintError && <Alert variant="error">{maintError}</Alert>}
          <p className="section-label">Manutenção — {maintenanceTarget.hostname}</p>
          <Checkbox
            checked={maintEnabled}
            onChange={setMaintEnabled}
            label="Mostrar página de manutenção pra este domínio"
            hint="— quem acessar vê uma página bonita em vez do site, exceto os IPs liberados abaixo"
          />
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Título</span>
            <input
              value={maintTitle}
              onChange={(e) => setMaintTitle(e.target.value)}
              placeholder="Em manutenção"
              maxLength={120}
              className="input"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Descrição</span>
            <textarea
              value={maintDescription}
              onChange={(e) => setMaintDescription(e.target.value)}
              placeholder="Estamos fazendo uma manutenção rápida por aqui. Volte daqui a pouco."
              maxLength={2000}
              rows={3}
              className="input resize-none"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">IPs liberados (um por linha)</span>
            <textarea
              value={maintAllowedIps}
              onChange={(e) => setMaintAllowedIps(e.target.value)}
              placeholder={'203.0.113.5\n198.51.100.9'}
              rows={3}
              className="input resize-none font-mono text-xs"
            />
            <p className="mt-1.5 text-xs text-slate-400">Esses IPs continuam vendo o site normal mesmo com a manutenção ligada. Deixe em branco pra aplicar a todo mundo.</p>
          </label>
          <div className="flex justify-end gap-2">
            <button onClick={() => setMaintenanceTarget(null)} className="btn-secondary px-3.5 py-2 text-sm">
              Cancelar
            </button>
            <button onClick={submitMaintenance} disabled={maintSaving} className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50">
              {maintSaving ? 'Salvando...' : 'Salvar'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SecurityTab({ applicationId, deploymentId }: { applicationId: string; deploymentId: string }) {
  const [data, setData] = useState<{ risks: CatalogSecurityFinding[]; highest: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ risks: CatalogSecurityFinding[]; highest: string }>(`/applications/${applicationId}/deployments/${deploymentId}/security`)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }, [applicationId, deploymentId]);

  if (error) return <Alert variant="error">{error}</Alert>;
  if (!data) return <Skeleton className="h-24" />;
  if (data.risks.length === 0) return <p className="text-sm text-slate-400">Nenhum risco conhecido identificado neste serviço.</p>;

  return (
    <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-700">
      {data.risks.map((risk, i) => (
        <div key={i} className="flex items-start gap-3 border-l-[3px] py-2.5 pl-3.5 pr-4" style={rowStatusBorderStyle(RISK_TONE[risk.level])}>
          <p className="text-sm text-slate-700 dark:text-slate-200">{risk.message}</p>
        </div>
      ))}
    </div>
  );
}

interface ServiceStats {
  cpu: string | null;
  memory: string | null;
  network: string | null;
}

/** Busca o ponto atual (CPU/memória/rede) e o histórico de 1h de CPU/memória
 * pro sparkline — usado tanto na barra sempre visível quanto na aba
 * "Recursos" (`ServiceStatsBar`/`ResourcesTab`), que mostram os mesmos dados
 * em dois lugares diferentes da tela. */
const STATS_RANGES: { label: string; hours: number }[] = [
  { label: '1h', hours: 1 },
  { label: '6h', hours: 6 },
  { label: '24h', hours: 24 },
  { label: '7d', hours: 168 },
];

function useServiceStats(applicationId: string, serviceName: string, hours: number) {
  const [stats, setStats] = useState<ServiceStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cpuHistory, setCpuHistory] = useState<{ value: number; capturedAt: string }[]>([]);
  const [memHistory, setMemHistory] = useState<{ value: number; capturedAt: string }[]>([]);
  const [netHistory, setNetHistory] = useState<{ value: number; capturedAt: string }[]>([]);

  function load() {
    apiFetch<ServiceStats>(`/applications/${applicationId}/services/${encodeURIComponent(serviceName)}/stats`)
      .then(setStats)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));

    apiFetch<{ cpuPercent: number | null; memUsedMb: number | null; memTotalMb: number | null; networkKbPerSec: number | null; capturedAt: string }[]>(
      `/applications/${applicationId}/services/${encodeURIComponent(serviceName)}/stats/history?hours=${hours}`,
    )
      .then((samples) => {
        setCpuHistory(
          samples.filter((s) => s.cpuPercent != null).map((s) => ({ value: s.cpuPercent!, capturedAt: s.capturedAt })),
        );
        setMemHistory(
          samples
            .filter((s) => s.memTotalMb && s.memUsedMb != null)
            .map((s) => ({ value: (s.memUsedMb! / s.memTotalMb!) * 100, capturedAt: s.capturedAt })),
        );
        setNetHistory(
          samples.filter((s) => s.networkKbPerSec != null).map((s) => ({ value: s.networkKbPerSec!, capturedAt: s.capturedAt })),
        );
      })
      .catch(() => {});
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [applicationId, serviceName, hours]);
  useAutoRefresh(load, 5_000);

  return { stats, error, cpuHistory, memHistory, netHistory };
}

function ServiceMetricCards({
  stats,
  cpuHistory,
  memHistory,
  netHistory,
}: {
  stats: ServiceStats | null;
  cpuHistory: { value: number; capturedAt: string }[];
  memHistory: { value: number; capturedAt: string }[];
  netHistory: { value: number; capturedAt: string }[];
}) {
  return (
    <MetricsStrip
      items={[
        { label: 'CPU', value: stats?.cpu ?? '—', detail: 'uso agora', data: cpuHistory.map((s) => s.value), tone: 'violet' },
        {
          label: 'Memória',
          value: stats?.memory ?? '—',
          detail: memHistory.length > 0 ? `${memHistory[memHistory.length - 1].value.toFixed(0)}% do limite` : null,
          data: memHistory.map((s) => s.value),
          tone: 'amber',
        },
        { label: 'Rede (entrada / saída)', value: stats?.network ?? '—', detail: 'acumulado', data: netHistory.map((s) => s.value), tone: 'teal' },
      ]}
    />
  );
}

/** Sempre visível abaixo da barra de ações (não escondida numa aba) — pra dar
 * a visão rápida de CPU/Memória/Rede que o print de referência mostrava. O
 * seletor de período (1h/6h/24h/7d) mora na barra de ações acima (ver
 * `ServicePage`), não aqui — junto dos outros controles em vez de numa
 * segunda linha só pra ele. */
function ServiceStatsBar({ applicationId, serviceName, hours }: { applicationId: string; serviceName: string; hours: number }) {
  const { stats, cpuHistory, memHistory, netHistory } = useServiceStats(applicationId, serviceName, hours);
  return <ServiceMetricCards stats={stats} cpuHistory={cpuHistory} memHistory={memHistory} netHistory={netHistory} />;
}

/** IPs/palavras separados por vírgula ou quebra de linha — mesma tolerância
 * nos dois sentidos (edição rápida numa linha só, ou uma entrada por linha). */
function splitList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function parseSysctls(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of value.split('\n')) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

/**
 * Aba "Avançado" — overrides de container aplicados a partir do próximo
 * deploy/redeploy (ver `applyAdvancedConfigsToCompose` no backend). De
 * propósito SEM réplicas nem seleção de servidor: todo serviço do Velix tem
 * `container_name` fixo (Traefik/terminal/stats dependem disso), e o Docker
 * recusa `replicas > 1` junto com nome fixo — suportar de verdade exigiria
 * trocar esse roteamento inteiro, não só adicionar um campo. Seleção de
 * servidor também ficou de fora: um projeto inteiro roda num servidor só, e
 * trocar significaria migrar containers/volumes/domínios pra outra máquina —
 * um projeto à parte, não um campo desta aba.
 */
function AdvancedTab({ applicationId, service, onChange }: { applicationId: string; service: ProjectService; onChange: () => void }) {
  const cfg = service.advancedConfig;
  const [init, setInit] = useState(cfg?.init ?? false);
  const [command, setCommand] = useState(cfg?.command ?? '');
  const [capAdd, setCapAdd] = useState((cfg?.capAdd ?? []).join('\n'));
  const [capDrop, setCapDrop] = useState((cfg?.capDrop ?? []).join('\n'));
  const [sysctls, setSysctls] = useState(Object.entries(cfg?.sysctls ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'));
  const [memoryMb, setMemoryMb] = useState(cfg?.memoryMb ? String(cfg.memoryMb) : '');
  const [cpus, setCpus] = useState(cfg?.cpus ? String(cfg.cpus) : '');
  const [networkMode, setNetworkMode] = useState(cfg?.networkMode ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await apiFetch(`/applications/${applicationId}/services/${encodeURIComponent(service.name)}/advanced`, {
        method: 'PATCH',
        body: JSON.stringify({
          init,
          command: command.trim() || undefined,
          capAdd: splitList(capAdd),
          capDrop: splitList(capDrop),
          sysctls: parseSysctls(sysctls),
          memoryMb: memoryMb.trim() ? Math.round(Number(memoryMb)) : undefined,
          cpus: cpus.trim() ? Number(cpus.replace(',', '.')) : undefined,
          networkMode: networkMode.trim() || undefined,
        }),
      });
      setSaved(true);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar — o container pode não ter recriado');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card space-y-4 p-4">
      {error && <Alert variant="error">{error}</Alert>}
      <p className="text-xs text-slate-400">
        Aplicado recriando o container assim que você salvar. Réplicas e escolha de servidor ainda não estão disponíveis por aqui.
      </p>

      <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
        <p className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">Limites de recursos</p>
        <p className="mb-3 text-xs text-slate-400">
          Impede que este serviço consuma o servidor inteiro e derrube os outros. Em branco = sem limite.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-slate-500">Memória máxima (MB)</span>
            <input
              type="number"
              min={32}
              step={64}
              value={memoryMb}
              onChange={(e) => setMemoryMb(e.target.value)}
              placeholder="ex.: 512"
              className="input"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-slate-500">CPU máxima (núcleos)</span>
            <input
              inputMode="decimal"
              value={cpus}
              onChange={(e) => setCpus(e.target.value)}
              placeholder="ex.: 0.5 ou 2"
              className="input"
            />
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Checkbox
            checked={init}
            onChange={setInit}
            label="Tini Init"
            hint="— usa um processo PID 1 dedicado (tini) que evita containers zumbi"
          />

          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Comando</span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="ex.: node server.js"
              className="input font-mono text-xs"
            />
            <p className="mt-1.5 text-xs text-slate-400">Sobrescreve o comando padrão da imagem. Deixe em branco pra usar o original.</p>
          </label>

          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Modo de rede (network_mode)</span>
            <input
              value={networkMode}
              onChange={(e) => setNetworkMode(e.target.value)}
              placeholder="ex.: service:egress-guard"
              className="input font-mono text-xs"
            />
            <p className="mt-1.5 text-xs text-slate-400">
              Usa a rede de outro serviço deste projeto. Porta publicada e domínio deste serviço passam a sair pelo container do outro
              (o Docker não aceita porta própria com rede compartilhada). Em branco = rede normal.
            </p>
          </label>

          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Sysctls</span>
            <textarea
              value={sysctls}
              onChange={(e) => setSysctls(e.target.value)}
              placeholder={'net.core.somaxconn=1024'}
              rows={4}
              className="input resize-none font-mono text-xs"
            />
            <p className="mt-1.5 text-xs text-slate-400">Um por linha, no formato chave=valor.</p>
          </label>
        </div>

        <div className="space-y-4">
          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Adicionar capabilities (cap_add)</span>
            <textarea value={capAdd} onChange={(e) => setCapAdd(e.target.value)} placeholder={'NET_ADMIN\nSYS_PTRACE'} rows={3} className="input resize-none font-mono text-xs" />
          </label>

          <label className="block text-sm">
            <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Remover capabilities (cap_drop)</span>
            <textarea value={capDrop} onChange={(e) => setCapDrop(e.target.value)} placeholder={'ALL'} rows={3} className="input resize-none font-mono text-xs" />
          </label>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2">
        {saved && <span className="text-xs text-emerald-500">Salvo e aplicado.</span>}
        <button onClick={save} disabled={saving} className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50">
          {saving ? 'Aplicando...' : 'Salvar e recriar container'}
        </button>
      </div>
    </div>
  );
}

const VOLUME_RUN_TONE: Record<string, StatusTone> = { SUCCESS: 'success', RUNNING: 'info', ERROR: 'danger' };

function formatBackupSize(bytes: number | null) {
  if (bytes == null) return '—';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Baixa um backup de volume mantido só neste servidor — mesmo esquema de
 * `downloadBackup` da tela de bancos: a rota exige Bearer token, não cookie,
 * então não dá pra usar um `<a href>` puro. */
async function downloadVolumeBackup(configId: string, runId: string, fileName: string) {
  const token = getToken();
  const res = await fetch(`/api/volume-backup-configs/${configId}/runs/${runId}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) {
    clearToken();
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `/login?next=${next}`;
    }
    throw new Error('Sua sessão expirou. Entre novamente.');
  }
  if (!res.ok) throw new Error('Falha ao baixar o backup');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Backup de volume Docker — irmã da aba "Backups" de `databases/[id]/page.tsx`,
 * mas N volumes por serviço em vez de 1 banco: cada volume montado no
 * container tem sua própria agenda/destino/retenção, então a lista vem
 * primeiro (via `docker inspect`) e cada linha expande pro formulário só
 * quando o usuário for configurar aquele volume especificamente.
 */
function StorageTab({
  applicationId,
  serverId,
  service,
}: {
  applicationId: string;
  serverId: string;
  service: ProjectService;
}) {
  const [volumes, setVolumes] = useState<ServiceVolume[] | null>(null);
  const [destinations, setDestinations] = useState<BackupDestinationSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [volName, setVolName] = useState('');
  const [volPath, setVolPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  async function submitAdd() {
    setBusy(true);
    setFormErr(null);
    try {
      await addServiceVolume(applicationId, service.name, volName.trim(), volPath.trim());
      setAdding(false);
      setVolName('');
      setVolPath('');
      load();
    } catch (e) {
      setFormErr(e instanceof Error ? e.message : 'Falha ao adicionar o volume');
    } finally {
      setBusy(false);
    }
  }

  function load() {
    apiFetch<ServiceVolume[]>(`/applications/${applicationId}/services/${encodeURIComponent(service.name)}/volumes`)
      .then(setVolumes)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao listar os volumes'));
    apiFetch<BackupDestinationSummary[]>('/backup-destinations')
      .then(setDestinations)
      .catch(() => setDestinations([]));
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [applicationId, service.name]);

  if (error && !volumes) return <Alert variant="error">{error}</Alert>;
  if (!volumes) return <Skeleton className="h-40" />;

  return (
    <div className="card space-y-4 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="section-label">Volumes</p>
          <p className="mt-1 text-xs text-slate-400">
            Volumes nomeados sobrevivem a builds e redeploys. Cada um pode ter agenda, retenção e destino de backup próprios.
          </p>
        </div>
        {!adding && (
          <button onClick={() => setAdding(true)} className="btn-secondary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs">
            <IconPlus className="h-3.5 w-3.5" aria-hidden />
            Adicionar volume
          </button>
        )}
      </div>

      {adding && (
        <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">Nome do volume</span>
              <input value={volName} onChange={(e) => setVolName(e.target.value)} placeholder="uploads" className="input h-9" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">Caminho no container</span>
              <input value={volPath} onChange={(e) => setVolPath(e.target.value)} placeholder="/app/storage" className="input h-9" />
            </label>
          </div>
          <p className="text-xs text-slate-400">
            Se este serviço estiver replicado, o volume novo entra como volume comum — replicar é uma ação à parte na aba Replicação.
          </p>
          {formErr && <Alert variant="error">{formErr}</Alert>}
          <div className="flex gap-2">
            <button
              onClick={submitAdd}
              disabled={busy || !volName.trim() || !volPath.trim()}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              {busy ? 'Recriando o container...' : 'Adicionar'}
            </button>
            <button onClick={() => { setAdding(false); setFormErr(null); }} disabled={busy} className="btn-secondary px-3 py-1.5 text-xs">
              Cancelar
            </button>
          </div>
        </div>
      )}

      {error && <Alert variant="error">{error}</Alert>}
      {volumes.length === 0 ? (
        <p className="text-sm text-slate-400">Nenhum volume montado ainda. Adicione um acima para não perder dados no próximo build.</p>
      ) : (
        <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
          {volumes.map((v) => (
            <VolumeRow
              key={v.name}
              applicationId={applicationId}
              serviceName={service.name}
              projectServiceId={service.id}
              serverId={serverId}
              volume={v}
              destinations={destinations}
              expanded={expanded === v.name}
              onToggle={() => setExpanded((cur) => (cur === v.name ? null : v.name))}
              onChange={load}
            />
          ))}
        </div>
      )}
      {destinations.length === 0 && (
        <p className="text-xs text-slate-400">Nenhum destino de backup configurado ainda — adicione um em Configurações → Backup.</p>
      )}
    </div>
  );
}

function VolumeRow({
  applicationId,
  serviceName,
  projectServiceId,
  serverId,
  volume,
  destinations,
  expanded,
  onToggle,
  onChange,
}: {
  applicationId: string;
  serviceName: string;
  projectServiceId: string;
  serverId: string;
  volume: ServiceVolume;
  destinations: BackupDestinationSummary[];
  expanded: boolean;
  onToggle: () => void;
  onChange: () => void;
}) {
  const cfg = volume.config;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [scheduledAt, setScheduledAt] = useState(cfg?.scheduledAt ?? '');
  const [retentionDays, setRetentionDays] = useState(cfg?.retentionDays ?? 14);
  const [destinationId, setDestinationId] = useState(cfg?.destinationId ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<VolumeBackupRun[] | null>(null);
  const [running, setRunning] = useState(false);
  const [runningConfigId, setRunningConfigId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  function loadRuns(configId: string) {
    apiFetch<VolumeBackupRun[]>(`/volume-backup-configs/${configId}/runs`)
      .then(setRuns)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar o histórico'));
  }

  useEffect(() => {
    if (expanded && cfg) loadRuns(cfg.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, cfg?.id]);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
        throw new Error('Retenção precisa ser um número inteiro entre 1 e 365 dias.');
      }
      await apiFetch(`/project-services/${projectServiceId}/volumes/${encodeURIComponent(volume.name)}/backup-config`, {
        method: 'PATCH',
        body: JSON.stringify({
          scheduledAt: scheduledAt.trim() || null,
          retentionDays,
          destinationId: destinationId || null,
          mountSource: volume.source,
          mountType: volume.type,
        }),
      });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar agendamento');
    } finally {
      setSaving(false);
    }
  }

  async function handleDownload(runId: string, fileName: string) {
    if (!cfg) return;
    setDownloadingId(runId);
    setError(null);
    try {
      await downloadVolumeBackup(cfg.id, runId, fileName);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao baixar o backup');
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleRemove() {
    setRemoving(true);
    setError(null);
    try {
      await removeServiceVolume(applicationId, serviceName, volume.managedName || volume.name);
      setConfirmRemove(false);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao remover o volume');
      setRemoving(false);
    }
  }

  return (
    <div>
      <div className="flex items-center">
        <button
          onClick={onToggle}
          className="flex flex-1 items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition hover:bg-slate-50 dark:hover:bg-slate-800/40"
        >
          <div className="flex min-w-0 items-center gap-2">
            <IconHardDrive className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
            <span className="truncate font-mono text-xs text-slate-700 dark:text-slate-200">{volume.name}</span>
            <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {volume.type === 'bind' ? 'bind mount' : 'volume'}
            </span>
            <span className="truncate text-xs text-slate-400">{volume.destination}</span>
          </div>
          <span className="shrink-0 text-xs text-slate-400">
            {cfg?.scheduledAt ? `Agendado ${cfg.scheduledAt}` : 'Sem agendamento'}
          </span>
        </button>
        {volume.managed === 'manual' && (
          <button
            onClick={() => setConfirmRemove(true)}
            title="Remover volume"
            aria-label="Remover volume"
            className="shrink-0 px-2.5 text-slate-400 transition hover:text-red-500"
          >
            <IconTrash className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>

      {confirmRemove && (
        <ConfirmModal
          title="Remover volume"
          message={`Os dados guardados em "${volume.managedName || volume.name}" são apagados e o container é recriado sem esse volume. Não dá pra desfazer.`}
          confirmLabel="Remover"
          danger
          loading={removing}
          onConfirm={handleRemove}
          onCancel={() => setConfirmRemove(false)}
        />
      )}

      {expanded && (
        <div className="space-y-4 border-t border-slate-100 bg-slate-50/60 px-3 py-3 dark:border-slate-700 dark:bg-slate-800/20">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">Horário diário (opcional)</span>
              <input type="time" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} className="input h-9" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">Retenção (dias)</span>
              <input
                type="number"
                min={1}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value))}
                className="input h-9"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">Destino remoto (opcional)</span>
              <select value={destinationId} onChange={(e) => setDestinationId(e.target.value)} className="input h-9">
                <option value="">Só neste servidor</option>
                {destinations.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label} ({d.protocol.toUpperCase()})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {error && <Alert variant="error">{error}</Alert>}

          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => {
                if (!cfg) {
                  setError('Salve o agendamento antes de fazer o primeiro backup.');
                  return;
                }
                setRunningConfigId(cfg.id);
                setRunning(true);
              }}
              className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs"
            >
              <IconFileText className="h-3.5 w-3.5" aria-hidden />
              Fazer backup agora
            </button>
            <button onClick={handleSave} disabled={saving} className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50">
              {saving ? 'Salvando...' : 'Salvar agendamento'}
            </button>
          </div>

          {cfg && runs && (
            <div>
              <p className="mb-2 flex items-center gap-1.5 text-xs text-slate-400">
                <IconClock className="h-3.5 w-3.5" aria-hidden />
                Histórico
              </p>
              {runs.length === 0 ? (
                <p className="text-sm text-slate-400">Nenhum backup ainda.</p>
              ) : (
                <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
                  {runs.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-3 border-l-[3px] py-2 pl-2.5 pr-3 text-xs"
                      style={rowStatusBorderStyle(VOLUME_RUN_TONE[r.status] ?? 'neutral')}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-slate-700 dark:text-slate-200">{fmtDateTime(r.startedAt)}</p>
                        <p className="truncate text-slate-400">
                          {r.trigger === 'manual' ? 'Manual' : 'Agendado'} · {formatBackupSize(r.sizeBytes)}
                          {r.uploadedRemote ? ' · enviado ao destino' : ''}
                        </p>
                        {r.status === 'ERROR' && r.error && <p className="truncate text-red-500 dark:text-red-400">{r.error}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {r.status === 'SUCCESS' && !r.uploadedRemote && r.fileName && (
                          <button
                            onClick={() => handleDownload(r.id, r.fileName!)}
                            disabled={downloadingId === r.id}
                            aria-label="Baixar backup"
                            title="Baixar backup"
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-50 dark:hover:bg-slate-700"
                          >
                            <IconDownload className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {running && runningConfigId && (
        <InstallLogModal
          serverId={serverId}
          op="volume-backup-run"
          params={{ configId: runningConfigId }}
          title="Fazendo backup"
          onClose={() => setRunning(false)}
          onDone={() => {
            if (cfg) loadRuns(cfg.id);
            onChange();
          }}
        />
      )}
    </div>
  );
}

function ShellTab({ applicationId, service }: { applicationId: string; service: ProjectService }) {
  const [mode, setMode] = useState<'shell' | 'db'>('shell');
  const [shell, setShell] = useState<'sh' | 'bash'>('sh');
  const [session, setSession] = useState<{ mode: 'shell' | 'db'; shell: 'sh' | 'bash' } | null>(null);
  const showDbOption = looksLikeDatabase(service.image);

  if (session) {
    const wsPath = `/service-terminal?applicationId=${applicationId}&serviceName=${encodeURIComponent(service.name)}&mode=${session.mode}&shell=${session.shell}`;
    const title =
      session.mode === 'db'
        ? `Console — ${service.name}`
        : `Shell (${session.shell}) — ${service.name}`;
    return (
      <div className="space-y-3">
        <button onClick={() => setSession(null)} className="text-xs text-slate-400 hover:text-indigo-500">
          ← Trocar
        </button>
        <WebTerminal key={`${session.mode}-${session.shell}`} wsPath={wsPath} title={title} />
      </div>
    );
  }

  return (
    <div className="card max-w-md space-y-5 p-5">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
          <IconTerminal className="h-4.5 w-4.5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Abrir terminal</p>
          <p className="truncate text-xs text-slate-400">Acesso direto ao container de {service.name}</p>
        </div>
      </div>

      {showDbOption && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">O que abrir</p>
          <div className="flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/60">
            <button onClick={() => setMode('shell')} className={`tab-pill flex-1 ${mode === 'shell' ? 'tab-pill-active' : ''}`}>
              Shell
            </button>
            <button onClick={() => setMode('db')} className={`tab-pill flex-1 ${mode === 'db' ? 'tab-pill-active' : ''}`}>
              Console do banco
            </button>
          </div>
        </div>
      )}

      {mode === 'shell' && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">Shell</p>
          <div className="flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/60">
            <button onClick={() => setShell('sh')} className={`tab-pill flex-1 ${shell === 'sh' ? 'tab-pill-active' : ''}`}>
              sh
            </button>
            <button onClick={() => setShell('bash')} className={`tab-pill flex-1 ${shell === 'bash' ? 'tab-pill-active' : ''}`}>
              bash
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            Nem toda imagem tem bash — se a conexão falhar, tente sh (quase sempre disponível).
          </p>
        </div>
      )}

      <button onClick={() => setSession({ mode, shell })} className="btn-primary flex w-full items-center justify-center gap-2 py-2 text-sm">
        <IconTerminal className="h-4 w-4" aria-hidden />
        Conectar
      </button>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-slate-400">{label}</span>
      <span className="truncate text-right text-slate-700 dark:text-slate-200">{value}</span>
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from '@/components/Alert';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { StatusBadge, type StatusTone } from '@/components/StatusBadge';
import { Modal, ConfirmModal } from '@/components/Modal';
import { ChangeVersionModal } from '@/components/ChangeVersionModal';
import { GitDeployWizard } from '@/components/GitDeployWizard';
import { HostAppPanel } from '@/components/HostAppPanel';
import { ActionMenu, type ActionMenuItem } from '@/components/ActionMenu';
import { IconPlus, IconGithub, IconStore, IconServer, IconTrash, IconLayoutGrid, IconClock, IconGlobe, IconShield } from '@/components/icons';
import type { ProjectDeployment, ProjectDetail, ProjectService } from '@/lib/types';

const PROJECT_STATUS_TONE: Record<ProjectDetail['status'], StatusTone> = {
  EMPTY: 'neutral',
  DEPLOYING: 'info',
  RUNNING: 'success',
  STOPPED: 'neutral',
  ERROR: 'danger',
  REMOVING: 'warning',
};

const PROJECT_STATUS_LABEL: Record<ProjectDetail['status'], string> = {
  EMPTY: 'vazio',
  DEPLOYING: 'implantando',
  RUNNING: 'rodando',
  STOPPED: 'parado',
  ERROR: 'com erro',
  REMOVING: 'removendo',
};

const SERVICE_STATUS: Record<ProjectService['status'], { tone: StatusTone; label: string; dot: string }> = {
  RUNNING: { tone: 'success', label: 'rodando', dot: 'bg-green-500' },
  DEPLOYING: { tone: 'info', label: 'implantando', dot: 'bg-sky-400 animate-pulse' },
  STOPPED: { tone: 'neutral', label: 'parado', dot: 'bg-slate-400' },
  ERROR: { tone: 'danger', label: 'com erro', dot: 'bg-red-500' },
};

/** Cartão de um serviço na visão geral do projeto — antes a página só
 * mostrava o cabeçalho e os serviços ficavam escondidos nas abas do topo. */
function ServiceCard({ projectId, service, domains }: { projectId: string; service: ProjectService; domains: { hostname: string }[] }) {
  const st = SERVICE_STATUS[service.status] ?? SERVICE_STATUS.STOPPED;
  return (
    <Link
      href={`/projects/${projectId}/services/${encodeURIComponent(service.name)}`}
      className="card card-hover group flex min-w-0 flex-col gap-2 p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} aria-hidden />
          <span className="truncate text-sm font-medium text-slate-900 group-hover:text-indigo-600 dark:text-slate-100 dark:group-hover:text-indigo-400">
            {service.displayName || service.name}
          </span>
        </span>
        <span className="shrink-0 text-[11px] text-slate-400">{st.label}</span>
      </div>
      <p className="truncate font-mono text-[11px] text-slate-400" title={service.image}>
        {service.image}
      </p>
      {(domains.length > 0 || service.publishedPort || service.replicationEnabled) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {domains.slice(0, 2).map((d) => (
            <span key={d.hostname} className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <IconGlobe className="h-3 w-3 shrink-0" aria-hidden />
              <span className="truncate">{d.hostname}</span>
            </span>
          ))}
          {domains.length > 2 && <span className="text-slate-400">+{domains.length - 2}</span>}
          {service.publishedPort ? (
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300">:{service.publishedPort}</span>
          ) : null}
          {service.replicationEnabled && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-400">
              <IconShield className="h-3 w-3" aria-hidden />
              replicado
            </span>
          )}
        </div>
      )}
    </Link>
  );
}

const ROLE_LABELS: Record<string, string> = {
  db: 'Banco de dados',
  database: 'Banco de dados',
  postgres: 'Banco de dados',
  mysql: 'Banco de dados',
  mariadb: 'Banco de dados',
  redis: 'Cache',
  cache: 'Cache',
  server: 'Servidor',
  web: 'Interface web',
  app: 'Aplicação',
  worker: 'Worker',
};

/** Nome do aplicativo (grupo): o do serviço principal no catálogo, ou o repositório no Git. */
function groupTitle(dep: ProjectDeployment | undefined, services: ProjectService[]) {
  if (dep?.sourceType === 'git' && dep.repoUrl) return dep.repoUrl.replace(/\.git$/, '').split('/').filter(Boolean).pop() ?? 'Repositório';
  const main = services.find((s) => s.displayName && !s.displayName.includes(' · '));
  return main?.displayName || dep?.manifestSlug || services[0]?.displayName || services[0]?.name || 'Aplicativo';
}

/** Papel do container dentro do app: tira o prefixo "App · " ou usa o nome padrão (db → Banco de dados). */
function roleOf(service: ProjectService, title: string) {
  const dn = service.displayName;
  if (dn?.startsWith(`${title} · `)) return dn.slice(title.length + 3);
  if (dn && dn !== title) return dn;
  return ROLE_LABELS[service.name.toLowerCase()] ?? (dn || service.name);
}

/** Número da versão da imagem (`alpine-7.0.31` → `7.0.31`, `v2.2.1` → `2.2.1`); sem número, a tag crua. */
function versionOf(image: string) {
  const tag = image.slice(image.lastIndexOf(':') + 1);
  return tag.match(/\d+(\.\d+)+/)?.[0] ?? tag;
}

/** Um aplicativo do projeto (ex.: Zabbix) com os containers dele aninhados — em vez de
 * db / server / web soltos misturados com o resto do projeto. */
function AppGroup({ project, dep, services, onChanged }: { project: ProjectDetail; dep: ProjectDeployment | undefined; services: ProjectService[]; onChanged: () => void }) {
  const title = groupTitle(dep, services);
  const [versionOpen, setVersionOpen] = useState(false);
  const main = services.find((s) => s.displayName && !s.displayName.includes(' · ')) ?? services[0];
  const canChangeVersion = dep?.sourceType === 'catalog' && !!dep.manifestSlug && !!main;
  const worst = services.some((s) => s.status === 'ERROR') ? 'ERROR' : services.some((s) => s.status === 'DEPLOYING') ? 'DEPLOYING' : services.every((s) => s.status === 'RUNNING') ? 'RUNNING' : 'STOPPED';
  const st = SERVICE_STATUS[worst];
  const running = services.filter((s) => s.status === 'RUNNING').length;
  const domains = project.domains.filter((d) => services.some((s) => s.name === d.serviceName));
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-3.5 dark:border-slate-800">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-base font-semibold text-indigo-600 dark:text-indigo-400">{title.charAt(0).toUpperCase()}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
            <StatusBadge tone={st.tone}>{running}/{services.length} {services.length === 1 ? st.label : 'rodando'}</StatusBadge>
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
            {dep?.sourceType === 'git' ? <span className="inline-flex items-center gap-1"><IconGithub className="h-3 w-3" aria-hidden />repositório</span> : <span>catálogo{main ? ` · v${versionOf(main.image)}` : ''}</span>}
            {domains.slice(0, 2).map((d) => (
              <span key={d.hostname} className="inline-flex items-center gap-1">
                <IconGlobe className="h-3 w-3" aria-hidden />
                {d.hostname}
              </span>
            ))}
          </p>
        </div>
        {canChangeVersion && (
          <button onClick={() => setVersionOpen(true)} className="btn-secondary px-3 py-1.5 text-xs">
            Atualizar versão
          </button>
        )}
      </div>
      {versionOpen && dep && main && (
        <ChangeVersionModal
          projectId={project.id}
          deploymentId={dep.id}
          slug={dep.manifestSlug!}
          title={title}
          currentImage={main.image}
          onClose={() => setVersionOpen(false)}
          onDone={() => {
            setVersionOpen(false);
            onChanged();
          }}
        />
      )}
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {services.map((svc) => {
          const s = SERVICE_STATUS[svc.status] ?? SERVICE_STATUS.STOPPED;
          return (
            <li key={svc.id}>
              <Link href={`/projects/${project.id}/services/${encodeURIComponent(svc.name)}`} className="group flex items-center gap-3 px-3.5 py-2.5 transition hover:bg-slate-50 dark:hover:bg-white/5">
                <span className={`h-2 w-2 shrink-0 rounded-full ${s.dot}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-slate-800 group-hover:text-indigo-600 dark:text-slate-100 dark:group-hover:text-indigo-400">{roleOf(svc, title)}</span>
                  <span className="block truncate font-mono text-[11px] text-slate-400" title={svc.image}>{svc.image}</span>
                </span>
                {svc.publishedPort ? <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">:{svc.publishedPort}</span> : null}
                {svc.replicationEnabled && <IconShield className="h-3.5 w-3.5 text-emerald-500" aria-label="replicado" />}
                <span className="shrink-0 text-[11px] text-slate-400">{s.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Painel do projeto: a lista de serviços que ele reúne (cada um pode vir de
 * uma origem diferente — catálogo ou Git, ver `deploymentId`) e o ponto de
 * entrada pra adicionar mais um. Clicar num serviço abre a tela dele, com
 * abas (`/projects/[id]/services/[name]`).
 */
export default function ProjectPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAddChooser, setShowAddChooser] = useState(false);
  const [gitWizard, setGitWizard] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  function load() {
    apiFetch<ProjectDetail>(`/applications/${params.id}`)
      .then(setProject)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, [params.id]);
  useAutoRefresh(load, 15_000);

  async function removeProject() {
    setRemoving(true);
    try {
      await apiFetch(`/applications/${params.id}`, { method: 'DELETE' });
      router.push('/projects');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao remover projeto');
      setRemoving(false);
      setConfirmRemove(false);
    }
  }

  if (error && !project) {
    return <Alert variant="error">{error}</Alert>;
  }

  if (!project) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24" />
        <Skeleton className="h-16" />
      </div>
    );
  }

  const menuItems: ActionMenuItem[] = [
    { label: 'Remover projeto', icon: <IconTrash className="h-4 w-4" />, onClick: () => setConfirmRemove(true), danger: true },
  ];

  return (
    <div>
      <div className="card mb-5 flex flex-wrap items-start justify-between gap-3 p-3.5">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-base font-semibold text-indigo-600 dark:text-indigo-400">
            {project.name.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="page-title">{project.name}</h1>
              <StatusBadge tone={PROJECT_STATUS_TONE[project.status]}>{PROJECT_STATUS_LABEL[project.status]}</StatusBadge>
            </div>
            {project.description && <p className="mt-0.5 text-xs text-slate-400">{project.description}</p>}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
              <Link href={`/servers/${project.server.id}`} className="inline-flex items-center gap-1.5 hover:text-indigo-500">
                <IconServer className="h-3.5 w-3.5" aria-hidden />
                {project.server.isLocal ? 'este servidor' : project.server.name}
              </Link>
              <span className="inline-flex items-center gap-1.5">
                <IconClock className="h-3.5 w-3.5" aria-hidden />
                criado {relativeTime(project.deployedAt)}
              </span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button onClick={() => setShowAddChooser(true)} className="btn-primary flex items-center gap-1.5 px-3.5 py-2 text-sm">
            <IconPlus className="h-4 w-4" aria-hidden />
            Adicionar serviço
          </button>
          <ActionMenu items={menuItems} />
        </div>
      </div>

      {project.lastError && (
        <div className="mb-4">
          <Alert variant="error">{project.lastError}</Alert>
        </div>
      )}


      {project.hostInstall && (
        <div className="mb-4">
          <HostAppPanel projectId={project.id} projectName={project.name} onChanged={load} />
        </div>
      )}

      {project.services.length > 0 && (
        <div className="space-y-4">
          {[...new Set(project.services.map((svc) => svc.deploymentId))].map((depId) => (
            <AppGroup key={depId} project={project} dep={project.deployments.find((d) => d.id === depId)} services={project.services.filter((svc) => svc.deploymentId === depId)} onChanged={load} />
          ))}
        </div>
      )}

      {project.services.length === 0 && !project.hostInstall && (
        <EmptyState
          icon={<IconLayoutGrid className="h-5 w-5" />}
          title="Este projeto ainda não tem nenhum serviço"
          description="Adicione um serviço do catálogo ou implante direto do seu repositório."
          action={
            <button onClick={() => setShowAddChooser(true)} className="btn-primary px-3.5 py-2 text-sm">
              Adicionar serviço
            </button>
          }
        />
      )}

      {showAddChooser && (
        <Modal title="Adicionar serviço" onClose={() => setShowAddChooser(false)} maxWidth="max-w-sm">
          <div className="space-y-2">
            <button
              onClick={() => router.push(`/library?project=${project.id}`)}
              className="card flex w-full items-center gap-3 p-3.5 text-left transition hover:border-indigo-400/50"
            >
              <IconStore className="h-5 w-5 shrink-0 text-indigo-500" aria-hidden />
              <span>
                <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">Do catálogo</span>
                <span className="block text-xs text-slate-400">Escolha um aplicativo pronto da Biblioteca</span>
              </span>
            </button>
            <button
              onClick={() => {
                setShowAddChooser(false);
                setGitWizard(true);
              }}
              className="card flex w-full items-center gap-3 p-3.5 text-left transition hover:border-indigo-400/50"
            >
              <IconGithub className="h-5 w-5 shrink-0 text-slate-700 dark:text-slate-200" aria-hidden />
              <span>
                <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">Do repositório</span>
                <span className="block text-xs text-slate-400">Implante direto do seu código (Dockerfile ou Nixpacks)</span>
              </span>
            </button>
          </div>
        </Modal>
      )}

      {gitWizard && (
        <GitDeployWizard
          applicationId={project.id}
          projectServerId={project.server.id}
          onClose={() => setGitWizard(false)}
          onDeployed={() => {
            setGitWizard(false);
            load();
          }}
        />
      )}

      {confirmRemove && (
        <ConfirmModal
          title="Remover projeto"
          message={`Remover "${project.name}"? Todos os containers e volumes dos serviços deste projeto são apagados. Essa ação não pode ser desfeita.`}
          confirmLabel="Remover"
          danger
          loading={removing}
          onConfirm={removeProject}
          onCancel={() => setConfirmRemove(false)}
        />
      )}
    </div>
  );
}

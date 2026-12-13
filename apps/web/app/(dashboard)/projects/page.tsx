'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { Alert } from '@/components/Alert';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/Skeleton';
import { Toolbar } from '@/components/Toolbar';
import { CreateProjectModal } from '@/components/CreateProjectModal';
import { IconLayoutGrid, IconPlus } from '@/components/icons';
import { ProjectGroup, ProjectGrid, ProjectSection, type ProjectGroupService } from '@/components/ProjectGroup';

interface ProjectDomain {
  id: string;
  hostname: string;
  status: string;
}

interface ProjectDeploymentSummary {
  sourceType: string;
  manifestSlug: string | null;
}

interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: 'EMPTY' | 'DEPLOYING' | 'RUNNING' | 'STOPPED' | 'ERROR' | 'REMOVING';
  deployedAt: string;
  lastError: string | null;
  domains: ProjectDomain[];
  deployments: ProjectDeploymentSummary[];
  serviceCount?: number;
  replicatedServiceCount?: number;
  services?: ProjectGroupService[];
  server: { id: string; name: string; isLocal: boolean };
  environment?: string | null;
}

// Bolinha de status no card — mesmo padrão do EasyPanel/Coolify: verde
// rodando, cinza parado/vazio, vermelho erro, âmbar em transição.
const STATUS_DOT: Record<ProjectRow['status'], string> = {
  EMPTY: 'bg-slate-300 dark:bg-slate-600',
  DEPLOYING: 'bg-sky-500',
  RUNNING: 'bg-emerald-500',
  STOPPED: 'bg-slate-300 dark:bg-slate-600',
  ERROR: 'bg-red-500',
  REMOVING: 'bg-amber-500',
};

const STATUS_LABEL: Record<ProjectRow['status'], string> = {
  EMPTY: 'Vazio',
  DEPLOYING: 'Implantando',
  RUNNING: 'Rodando',
  STOPPED: 'Parado',
  ERROR: 'Erro',
  REMOVING: 'Removendo',
};

type StatusFilter = 'all' | 'RUNNING' | 'STOPPED' | 'ERROR';

const STATUS_TABS: { key: StatusFilter; label: string }[] = [
  { key: 'all', label: 'Todos' },
  { key: 'RUNNING', label: 'Rodando' },
  { key: 'STOPPED', label: 'Parados' },
  { key: 'ERROR', label: 'Com erro' },
];

/**
 * "O que eu tenho implantado?" só podia ser respondido abrindo servidor por
 * servidor, aba por aba. Esta tela junta tudo num lugar — um projeto por
 * linha, cada um podendo reunir vários serviços de origens diferentes (ver
 * `/projects/[id]`), por isso a listagem não mostra ícone de catálogo por
 * linha como a versão antiga (Aplicações) mostrava: um projeto pode não ter
 * um único "aplicativo" que o represente.
 */
export default function ProjectsPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [serverId, setServerId] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  // Atalho da busca ⌘K ("Adicionar servidor" / "Criar projeto") abre o formulário direto.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('novo') === '1') {
      setShowCreate(true);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  function load() {
    apiFetch<ProjectRow[]>('/applications')
      .then(setProjects)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, []);
  useAutoRefresh(load, 15_000);

  const servers = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects ?? []) map.set(p.server.id, p.server.name);
    return Array.from(map, ([id, name]) => ({ id, name }));
  }, [projects]);

  // Modo de exibição e ordem — lembrados no navegador.
  const [view, setView] = useState<'projects' | 'services'>('projects');
  const [sort, setSort] = useState<'name' | 'recent'>('name');
  useEffect(() => {
    try {
      const v = localStorage.getItem('velix_projects_view');
      const o = localStorage.getItem('velix_projects_sort');
      if (v === 'projects' || v === 'services') setView(v);
      if (o === 'name' || o === 'recent') setSort(o);
    } catch {
      /* sem armazenamento: fica o padrão */
    }
  }, []);
  function choose<T extends string>(key: string, value: T, set: (v: T) => void) {
    set(value);
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignora */
    }
  }

  const visible = useMemo(() => {
    let list = projects ?? [];
    if (status !== 'all') list = list.filter((p) => p.status === status);
    if (serverId) list = list.filter((p) => p.server.id === serverId);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.server.name.toLowerCase().includes(q) ||
          (p.services ?? []).some((s) => (s.displayName || s.name).toLowerCase().includes(q)) ||
          p.domains.some((d) => d.hostname.toLowerCase().includes(q)),
      );
    }
    return [...list].sort((a, b) =>
      sort === 'recent' ? new Date(b.deployedAt).getTime() - new Date(a.deployedAt).getTime() : a.name.localeCompare(b.name, 'pt-BR'),
    );
  }, [projects, status, serverId, search, sort]);

  // Cards agrupados pelo servidor onde rodam — o EasyPanel agrupa por
  // "workspace" nomeado; aqui o servidor já é o agrupador natural que existe
  // no modelo de dados, sem inventar um conceito novo só pra imitar o visual.
  const groupedByServer = useMemo(() => {
    const map = new Map<string, { server: ProjectRow['server']; items: ProjectRow[] }>();
    for (const p of visible) {
      const g = map.get(p.server.id);
      if (g) g.items.push(p);
      else map.set(p.server.id, { server: p.server, items: [p] });
    }
    return Array.from(map.values());
  }, [visible]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Projetos</h1>
          <p className="text-xs text-slate-400">
            {projects ? `${projects.length} projeto${projects.length === 1 ? '' : 's'}` : 'Tudo'} em todos os servidores gerenciados pelo Velix
          </p>
        </div>
        <button onClick={() => setShowCreate(true)} className="btn-primary flex shrink-0 items-center gap-1.5 px-3.5 py-2 text-sm">
          <IconPlus className="h-4 w-4" aria-hidden />
          Novo projeto
        </button>
      </div>

      <Toolbar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Buscar projeto, serviço ou domínio..."
        resultCount={projects ? `${visible.length} de ${projects.length}` : undefined}
        filters={
          <>
            <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800">
              {STATUS_TABS.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setStatus(t.key)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                    status === t.key ? 'bg-indigo-500 text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800">
              {(
                [
                  ['name', 'Nome'],
                  ['recent', 'Recente'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => choose('velix_projects_sort', k, setSort)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                    sort === k ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800">
              {(
                [
                  ['projects', 'Por projeto'],
                  ['services', 'Por serviço'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => choose('velix_projects_view', k, setView)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                    view === k ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {servers.length > 1 && (
              <select value={serverId} onChange={(e) => setServerId(e.target.value)} className="input h-8 w-auto py-0 text-xs">
                <option value="">Todos os servidores</option>
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </>
        }
      />

      {error && (
        <div className="mb-3">
          <Alert variant="error">{error}</Alert>
        </div>
      )}

      {projects === null ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<IconLayoutGrid className="h-5 w-5" />}
          title={projects.length === 0 ? 'Nenhum projeto ainda' : 'Nenhum projeto corresponde ao filtro'}
          description={projects.length === 0 ? 'Crie um projeto e implante serviços dentro dele — do catálogo ou do seu próprio repositório.' : undefined}
          action={
            projects.length === 0 ? (
              <button onClick={() => setShowCreate(true)} className="btn-primary px-3.5 py-2 text-sm">
                Novo projeto
              </button>
            ) : undefined
          }
        />
      ) : (
        view === 'services' ? (
          <div className="space-y-6">
            {visible.map((p) => (
              <ProjectSection key={p.id} project={p} showServer={servers.length > 1} />
            ))}
          </div>
        ) : (
          <ProjectGrid>
            {visible.map((p) => (
              <ProjectGroup key={p.id} project={p} showServer={servers.length > 1} />
            ))}
          </ProjectGrid>
        )
      )}

      {showCreate && (
        <CreateProjectModal
          onClose={() => setShowCreate(false)}
          onCreated={(id) => router.push(`/projects/${id}`)}
        />
      )}
    </div>
  );
}

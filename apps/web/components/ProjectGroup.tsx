'use client';

import Link from 'next/link';
import { IconPlus, IconShield, IconServer, IconChevronRight, IconGithub, IconGlobe } from './icons';
import { AppIcon } from './AppIcon';

export interface ProjectGroupService {
  name: string;
  displayName?: string | null;
  image: string;
  status: string;
  replicated?: boolean;
}

export interface ProjectGroupData {
  id: string;
  name: string;
  status: string;
  server?: { id: string; name: string; isLocal: boolean } | null;
  services?: ProjectGroupService[];
  deployedAt?: string | null;
  environment?: string | null;
  domains?: { hostname: string; serviceName?: string | null }[];
  /** App instalado no servidor (UniFi OS Server) — sem container, mostrado como uma linha própria. */
  hostInstall?: { kind: string; status: string; version: string | null; standbyServerId?: string | null } | null;
}

const HOST_APP_NAME: Record<string, string> = { 'unifi-os-server': 'UniFi OS Server' };
const HOST_APP_ICON: Record<string, string> = { 'unifi-os-server': 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/ubiquiti-unifi.svg' };
const HOST_STATUS: Record<string, keyof typeof STATUS_KEYS> = { RUNNING: 'RUNNING', INSTALLING: 'DEPLOYING', UNINSTALLING: 'DEPLOYING', STOPPED: 'STOPPED', ERROR: 'ERROR' };
const STATUS_KEYS = { RUNNING: 1, DEPLOYING: 1, STOPPED: 1, ERROR: 1 };

/** O app do host entra na conta como um "serviço" a mais (sem link de serviço — abre o projeto). */
function hostAsService(project: ProjectGroupData): ProjectGroupService | null {
  const h = project.hostInstall;
  if (!h) return null;
  return { name: '', displayName: HOST_APP_NAME[h.kind] ?? h.kind, image: HOST_APP_ICON[h.kind] ?? '', status: HOST_STATUS[h.status] ?? 'STOPPED', replicated: !!h.standbyServerId };
}

const STATUS: Record<string, { label: string; cls: string; dot: string }> = {
  RUNNING: { label: 'rodando', cls: 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-400', dot: 'bg-emerald-500' },
  DEPLOYING: { label: 'implantando', cls: 'text-sky-700 bg-sky-500/10 dark:text-sky-400', dot: 'bg-sky-400 animate-pulse' },
  STOPPED: { label: 'parado', cls: 'text-slate-500 bg-slate-500/10 dark:text-slate-400', dot: 'bg-slate-400' },
  ERROR: { label: 'com erro', cls: 'text-red-700 bg-red-500/10 dark:text-red-400', dot: 'bg-red-500' },
};

/** Logo do app a partir da imagem Docker (os SVGs de /app-icons). */
const ICON_ALIASES: Record<string, string> = {
  postgres: 'postgresql',
  postgresql: 'postgresql',
  mongo: 'mongodb',
  mongodb: 'mongodb',
  'uptime-kuma': 'uptime-kuma',
  'paperless-ngx': 'paperlessngx',
  'home-assistant': 'homeassistant',
  'node-red': 'nodered',
  'open-webui': 'openwebui',
};
const KNOWN_ICONS = new Set(['audiobookshelf', 'ghost', 'gitea', 'grafana', 'homeassistant', 'jellyfin', 'keycloak', 'mariadb', 'minio', 'mongodb', 'mysql', 'n8n', 'navidrome', 'nextcloud', 'nodered', 'ollama', 'openwebui', 'paperlessngx', 'photoprism', 'postgresql', 'prometheus', 'qbittorrent', 'redis', 'uptime-kuma', 'vaultwarden', 'wordpress']);
function iconFor(image: string): string | null {
  const kind = serviceKind(image).toLowerCase();
  const key = ICON_ALIASES[kind] ?? kind;
  return KNOWN_ICONS.has(key) ? `/app-icons/${key}.svg` : null;
}

/** "postgres:16" → "postgres"; imagem construída pelo Velix → "app". */
function serviceKind(image: string): string {
  if (image.startsWith('velix/')) return 'do repositório';
  const last = image.split('/').pop() ?? image;
  return last.split(':')[0].split('@')[0];
}

const ENV_LABEL: Record<string, string> = {
  STAGING: 'Homologação',
  DEVELOPMENT: 'Desenvolvimento',
  LAB: 'Laboratório',
};

/** Cor estável por projeto (a inicial no quadradinho do cartão). */
const TINTS = [
  'from-indigo-500 to-violet-600',
  'from-sky-500 to-cyan-600',
  'from-emerald-500 to-teal-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-fuchsia-500 to-purple-600',
];
function tintFor(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

function relativeShort(iso?: string | null) {
  if (!iso) return null;
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`;
  return `há ${Math.round(s / 86400)} d`;
}

/** Situação do projeto pelos serviços: "3/3 rodando", "1 com erro"… */
function summary(services: ProjectGroupService[], projectStatus: string) {
  if (services.length === 0) return { text: 'vazio', cls: 'text-slate-500 bg-slate-500/10', dot: 'bg-slate-400' };
  const err = services.filter((s) => s.status === 'ERROR').length;
  const deploying = services.filter((s) => s.status === 'DEPLOYING').length;
  const running = services.filter((s) => s.status === 'RUNNING').length;
  if (err) return { text: `${err} com erro`, cls: STATUS.ERROR.cls, dot: STATUS.ERROR.dot };
  if (deploying || projectStatus === 'DEPLOYING') return { text: 'implantando', cls: STATUS.DEPLOYING.cls, dot: STATUS.DEPLOYING.dot };
  if (running === services.length) return { text: `${running}/${services.length} rodando`, cls: STATUS.RUNNING.cls, dot: STATUS.RUNNING.dot };
  if (running === 0) return { text: 'parado', cls: STATUS.STOPPED.cls, dot: STATUS.STOPPED.dot };
  return { text: `${running}/${services.length} rodando`, cls: 'text-amber-700 bg-amber-500/10 dark:text-amber-400', dot: 'bg-amber-500' };
}

const MAX_SERVICES = 4;

/**
 * Projeto como CARTÃO numa grade: nome, servidor, situação geral, os serviços
 * (ícone, domínio, status) e o rodapé com último deploy e replicação. Antes
 * cada projeto era um título com uma linha de cartões — projeto de 1 serviço
 * ocupava a largura toda e deixava 2/3 da tela vazios.
 */
export function ProjectGroup({ project, showServer = true }: { project: ProjectGroupData; showServer?: boolean }) {
  const host = hostAsService(project);
  const services = [...(host ? [host] : []), ...(project.services ?? [])];
  const domainOf = (svc: string) => project.domains?.find((d) => d.serviceName === svc)?.hostname ?? null;
  const sum = summary(services, project.status);
  const replicated = services.filter((s) => s.replicated).length;
  const env = project.environment && ENV_LABEL[project.environment];
  const shown = services.slice(0, MAX_SERVICES);
  const href = `/projects/${project.id}`;

  return (
    <article className="card group/project flex min-w-0 flex-col overflow-hidden transition hover:border-slate-300 dark:hover:border-slate-700">
      <Link href={href} className="flex items-start gap-3 px-4 pb-3 pt-4">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-base font-semibold text-white ${tintFor(project.name)}`}>
          {project.name.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-slate-900 group-hover/project:text-indigo-600 dark:text-white dark:group-hover/project:text-indigo-400">
            {project.name}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            {showServer && project.server && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <IconServer className="h-3 w-3 shrink-0" />
                <span className="truncate">{project.server.name}</span>
              </span>
            )}
            {env && (
              <span className="shrink-0 rounded bg-amber-500/10 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:text-amber-400">{env}</span>
            )}
          </span>
        </span>
        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${sum.cls}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${sum.dot}`} />
          {sum.text}
        </span>
      </Link>

      <div className="flex-1 border-t border-slate-100 dark:border-slate-800">
        {services.length === 0 ? (
          <Link href={href} className="flex items-center justify-center gap-1.5 px-4 py-5 text-xs text-slate-400 transition hover:text-indigo-600">
            <IconPlus className="h-3.5 w-3.5" />
            Adicionar o primeiro serviço
          </Link>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {shown.map((s) => {
              const st = STATUS[s.status] ?? STATUS.STOPPED;
              const isHost = s === host;
              const domain = isHost ? (project.domains?.[0]?.hostname ?? null) : domainOf(s.name);
              return (
                <li key={s.name || 'host-app'}>
                  <Link
                    href={isHost ? href : `${href}/services/${encodeURIComponent(s.name)}`}
                    className="flex min-w-0 items-center gap-2.5 px-4 py-2 transition hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    {isHost ? (
                      <AppIcon icon={s.image} name={s.displayName ?? ''} size="xs" />
                    ) : s.image.startsWith('velix/') ? (
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        <IconGithub className="h-3.5 w-3.5" />
                      </span>
                    ) : (
                      <AppIcon icon={iconFor(s.image)} name={s.name} size="xs" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1 truncate text-[13px] font-medium text-slate-800 dark:text-slate-100">
                        <span className="truncate">{s.displayName || s.name}</span>
                        {s.replicated && <IconShield className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />}
                      </span>
                      <span className="flex min-w-0 items-center gap-1 truncate text-[11px] text-slate-400">
                        {domain ? (
                          <>
                            <IconGlobe className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{domain}</span>
                          </>
                        ) : (
                          <span className="truncate">{isHost ? `instalação oficial${project.hostInstall?.version ? ` · v${project.hostInstall.version}` : ''}` : serviceKind(s.image)}</span>
                        )}
                      </span>
                    </span>
                    <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} title={st.label} />
                  </Link>
                </li>
              );
            })}
            {services.length > MAX_SERVICES && (
              <li>
                <Link href={href} className="block px-4 py-2 text-[11px] font-medium text-slate-500 hover:text-indigo-600 dark:text-slate-400">
                  + {services.length - MAX_SERVICES} serviço(s)
                </Link>
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-slate-100 px-4 py-2 text-[11px] text-slate-400 dark:border-slate-800">
        {relativeShort(project.deployedAt) && <span>deploy {relativeShort(project.deployedAt)}</span>}
        {replicated > 0 && (
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <IconShield className="h-3 w-3" />
            {replicated === services.length ? 'replicado' : `${replicated}/${services.length} replicado(s)`}
          </span>
        )}
        <Link href={href} className="ml-auto inline-flex items-center gap-0.5 font-medium text-slate-500 transition hover:text-indigo-600 dark:text-slate-400">
          Abrir
          <IconChevronRight className="h-3 w-3" />
        </Link>
      </div>
    </article>
  );
}

/** Grade de cartões de projeto (lista de projetos e visão geral). */
export function ProjectGrid({ children, compact = false }: { children: React.ReactNode; compact?: boolean }) {
  return (
    <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${compact ? '' : 'xl:grid-cols-3'}`}>{children}</div>
  );
}

/**
 * Modo "por serviço" da lista de projetos: o projeto vira um cabeçalho e os
 * serviços, peças densas em até 4 colunas (nome, domínio/tipo, status) — bom
 * pra quem tem muitos serviços e quer ver tudo de uma vez.
 */
export function ProjectSection({ project, showServer = true }: { project: ProjectGroupData; showServer?: boolean }) {
  const host = hostAsService(project);
  const services = [...(host ? [host] : []), ...(project.services ?? [])];
  const domainOf = (svc: string) => project.domains?.find((d) => d.serviceName === svc)?.hostname ?? null;
  const sum = summary(services, project.status);
  const href = `/projects/${project.id}`;
  return (
    <section>
      <div className="mb-2 flex items-center gap-2.5 border-b border-slate-200 pb-2 dark:border-slate-800">
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gradient-to-br text-[11px] font-semibold text-white ${tintFor(project.name)}`}>
          {project.name.charAt(0).toUpperCase()}
        </span>
        <Link href={href} className="truncate text-[15px] font-semibold text-slate-900 hover:text-indigo-600 dark:text-white dark:hover:text-indigo-400">
          {project.name}
        </Link>
        {showServer && project.server && (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-slate-400">
            <IconServer className="h-3 w-3" />
            {project.server.name}
          </span>
        )}
        <span className={`hidden shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline-flex ${sum.cls}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${sum.dot}`} />
          {sum.text}
        </span>
        <Link href={href} title="Adicionar serviço" className="ml-auto rounded p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200">
          <IconPlus className="h-4 w-4" />
        </Link>
      </div>
      {services.length === 0 ? (
        <Link href={href} className="block rounded-lg border border-dashed border-slate-300 px-4 py-3 text-xs text-slate-400 hover:text-indigo-600 dark:border-slate-700">
          Projeto vazio — adicionar um serviço
        </Link>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {services.map((s) => {
            const st = STATUS[s.status] ?? STATUS.STOPPED;
            const isHost = s === host;
            const domain = isHost ? (project.domains?.[0]?.hostname ?? null) : domainOf(s.name);
            return (
              <Link
                key={s.name || 'host-app'}
                href={isHost ? href : `${href}/services/${encodeURIComponent(s.name)}`}
                className="card card-hover flex min-w-0 items-center gap-2.5 px-3 py-2.5"
              >
                {isHost ? (
                  <AppIcon icon={s.image} name={s.displayName ?? ''} size="xs" />
                ) : s.image.startsWith('velix/') ? (
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    <IconGithub className="h-3.5 w-3.5" />
                  </span>
                ) : (
                  <AppIcon icon={iconFor(s.image)} name={s.name} size="xs" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    <span className="truncate">{s.displayName || s.name}</span>
                    {s.replicated && <IconShield className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />}
                  </span>
                  <span className="block truncate text-[11px] text-slate-400">{domain ?? (isHost ? 'instalação oficial' : serviceKind(s.image))}</span>
                </span>
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} title={st.label} />
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

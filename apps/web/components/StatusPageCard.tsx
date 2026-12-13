'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { SettingsEmpty, SettingsRow, SettingsSection, SettingsSkeleton, Switch } from './SettingsSection';
import { StatusBadge } from './StatusBadge';
import { UptimeBars, formatUptime, type UptimeDay } from './UptimeBars';
import { IconCheck, IconStatus, IconChevronDown, IconChevronUp, IconExternalLink, IconEyeOff, IconFolder, IconGrip, IconLock, IconPlus, IconTrash } from './icons';

interface DomainRow {
  id: string;
  hostname: string;
  project: { id: string; name: string } | null;
  showOnStatusPage: boolean;
  statusPageName: string | null;
  showHost: boolean;
  groupId: string | null;
  status: 'up' | 'down' | 'maintenance' | 'unknown';
  uptime30: number | null;
  days: UptimeDay[];
  certDaysLeft: number | null;
}

interface GroupRow {
  id: string;
  name: string;
  description: string | null;
  expanded: boolean;
}

interface StatusPageInfo {
  enabled: boolean;
  subscribers: number;
  title: string;
  description: string | null;
  groups: GroupRow[];
  domains: DomainRow[];
}

/** Estado do editor: pastas (com `key` estável, inclusive as novas) e a
 * lista ordenada de domínios, cada um apontando pra uma pasta ou solto. */
interface EditGroup {
  key: string;
  id?: string;
  name: string;
  description: string;
  expanded: boolean;
}
interface EditDomain {
  id: string;
  show: boolean;
  name: string;
  showHost: boolean;
  groupKey: string | null;
}

const STATUS_LABEL: Record<DomainRow['status'], { label: string; cls: string }> = {
  up: { label: 'no ar', cls: 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-400' },
  down: { label: 'fora do ar', cls: 'text-red-700 bg-red-500/10 dark:text-red-400' },
  maintenance: { label: 'manutenção', cls: 'text-amber-700 bg-amber-500/10 dark:text-amber-400' },
  unknown: { label: 'aguardando', cls: 'text-slate-500 bg-slate-500/10' },
};

function CertBadge({ days }: { days: number | null }) {
  if (days == null) return null;
  const cls = days < 0 ? 'text-red-600 dark:text-red-400' : days < 14 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400';
  return (
    <span className={`inline-flex items-center gap-1 ${cls}`} title="Validade do certificado HTTPS">
      <IconLock className="h-3 w-3" />
      {days < 0 ? 'vencido' : `${days} d`}
    </span>
  );
}

let tempSeq = 0;
const newKey = () => `novo-${Date.now()}-${tempSeq++}`;

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Página de status pública: título, publicação e o EDITOR DE LAYOUT — pastas
 * que juntam vários sites numa linha só (situação e histórico combinados),
 * ordem de tudo, nome de cada site e quem aparece. Arraste um site pra
 * dentro de uma pasta, ou use as setas e o seletor de pasta.
 */
export function StatusPageCard() {
  const [info, setInfo] = useState<StatusPageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [groups, setGroups] = useState<EditGroup[]>([]);
  const [domains, setDomains] = useState<EditDomain[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  function apply(i: StatusPageInfo) {
    setInfo(i);
    setEnabled(i.enabled);
    setTitle(i.title);
    setDescription(i.description ?? '');
    setGroups(i.groups.map((g) => ({ key: g.id, id: g.id, name: g.name, description: g.description ?? '', expanded: g.expanded })));
    setDomains(
      i.domains.map((d) => ({ id: d.id, show: d.showOnStatusPage, name: d.statusPageName ?? '', showHost: d.showHost, groupKey: d.showOnStatusPage ? d.groupId : null })),
    );
  }

  useEffect(() => {
    apiFetch<StatusPageInfo>('/status-page/settings')
      .then(apply)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }, []);

  const byId = useMemo(() => new Map((info?.domains ?? []).map((d) => [d.id, d])), [info]);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const i = await apiFetch<StatusPageInfo>('/status-page/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          enabled,
          title,
          description: description || null,
          layout: {
            groups: groups.map((g) => ({ key: g.key, id: g.id, name: g.name, description: g.description || null, expanded: g.expanded })),
            domains: domains.map((d) => ({ id: d.id, show: d.show, name: d.name || null, showHost: d.showHost, groupKey: d.show ? d.groupKey : null })),
          },
        }),
      });
      apply(i);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  // ── edição ────────────────────────────────────────────────────────────────
  const updateDomain = (id: string, patch: Partial<EditDomain>) => setDomains((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  const updateGroup = (key: string, patch: Partial<EditGroup>) => setGroups((gs) => gs.map((g) => (g.key === key ? { ...g, ...patch } : g)));

  /** Move um site pra uma pasta (ou solto), indo pro fim dela. */
  function placeIn(id: string, groupKey: string | null) {
    setDomains((ds) => {
      const d = ds.find((x) => x.id === id);
      if (!d) return ds;
      return [...ds.filter((x) => x.id !== id), { ...d, show: true, groupKey }];
    });
  }

  /** ↑/↓ dentro do mesmo bloco (pasta ou soltos). */
  function nudge(id: string, dir: -1 | 1) {
    setDomains((ds) => {
      const d = ds.find((x) => x.id === id);
      if (!d) return ds;
      const siblings = ds.filter((x) => x.show && x.groupKey === d.groupKey);
      const pos = siblings.findIndex((x) => x.id === id);
      const swapWith = siblings[pos + dir];
      if (!swapWith) return ds;
      return move(ds, ds.indexOf(d), ds.indexOf(swapWith));
    });
  }

  function addGroup(name = 'Novo grupo') {
    const key = newKey();
    setGroups((gs) => [...gs, { key, name, description: '', expanded: false }]);
    return key;
  }

  function removeGroup(key: string) {
    setGroups((gs) => gs.filter((g) => g.key !== key));
    setDomains((ds) => ds.map((d) => (d.groupKey === key ? { ...d, groupKey: null } : d)));
  }

  /** Uma pasta por projeto, com os sites (que já aparecem) de cada um. */
  function groupsFromProjects() {
    if (!info) return;
    const projects = new Map<string, string>();
    for (const d of info.domains) if (d.project && domains.find((x) => x.id === d.id)?.show) projects.set(d.project.id, d.project.name);
    const created = new Map<string, string>();
    const next = [...groups];
    for (const [pid, pname] of projects) {
      const existing = next.find((g) => g.name.trim().toLowerCase() === pname.trim().toLowerCase());
      const key = existing?.key ?? newKey();
      if (!existing) next.push({ key, name: pname, description: '', expanded: false });
      created.set(pid, key);
    }
    setGroups(next);
    setDomains((ds) => ds.map((d) => {
      const pid = byId.get(d.id)?.project?.id;
      return d.show && pid && created.has(pid) ? { ...d, groupKey: created.get(pid)! } : d;
    }));
  }

  // ── arrastar e soltar ────────────────────────────────────────────────────
  const dropProps = (target: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragId) return;
      e.preventDefault();
      setDropTarget(target ?? '__loose');
    },
    onDragLeave: () => setDropTarget((t) => (t === (target ?? '__loose') ? null : t)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (dragId) placeIn(dragId, target);
      setDragId(null);
      setDropTarget(null);
    },
  });

  const shown = domains.filter((d) => d.show);
  const hidden = domains.filter((d) => !d.show);
  const loose = shown.filter((d) => !d.groupKey || !groups.some((g) => g.key === d.groupKey));

  // Função de render (não componente): componente declarado aqui dentro seria
  // recriado a cada render e o campo de nome perderia o foco a cada letra.
  function siteRow(d: EditDomain) {
    const row = byId.get(d.id);
    if (!row) return null;
    const st = STATUS_LABEL[row.status];
    const siblings = shown.filter((x) => x.groupKey === d.groupKey);
    const pos = siblings.findIndex((x) => x.id === d.id);
    return (
      <div
        key={d.id}
        draggable
        onDragStart={(e) => {
          setDragId(d.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          setDragId(null);
          setDropTarget(null);
        }}
        className={`group/site rounded-lg border bg-white p-3 transition dark:bg-slate-900 ${
          dragId === d.id ? 'border-indigo-400 opacity-50' : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
          <span className="cursor-grab text-slate-300 active:cursor-grabbing dark:text-slate-600" title="Arraste para uma pasta">
            <IconGrip className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1 basis-40">
            <input
              className="w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-medium text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-200 focus:border-indigo-400 dark:text-slate-100 dark:hover:border-slate-700"
              value={d.name}
              maxLength={60}
              placeholder={row.hostname}
              onChange={(e) => updateDomain(d.id, { name: e.target.value })}
              aria-label={`Nome de ${row.hostname} na página`}
            />
            <p className="flex min-w-0 items-center gap-2 px-1.5 text-[11px] text-slate-400">
              <span className="truncate">
                {row.hostname}
                {row.project ? ` · ${row.project.name}` : ''}
              </span>
              <button
                type="button"
                onClick={() => updateDomain(d.id, { showHost: !d.showHost })}
                disabled={!d.name.trim()}
                title={d.name.trim() ? undefined : 'Dê um nome ao site para poder esconder o endereço'}
                className={`shrink-0 rounded-full px-2 py-0.5 font-medium transition disabled:opacity-50 ${
                  d.showHost || !d.name.trim()
                    ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
                    : 'bg-slate-500/10 text-slate-500 dark:text-slate-400'
                }`}
              >
                {d.showHost || !d.name.trim() ? 'endereço visível' : 'endereço oculto'}
              </button>
            </p>
          </div>
          <span className="hidden w-14 text-right text-xs font-semibold tabular-nums text-slate-600 dark:text-slate-300 sm:block">{formatUptime(row.uptime30)}</span>
          <span className={`hidden rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline ${st.cls}`}>{st.label}</span>
          <span className="hidden text-[11px] md:inline">
            <CertBadge days={row.certDaysLeft} />
          </span>
          <div className="ml-auto flex items-center">
            <button type="button" onClick={() => nudge(d.id, -1)} disabled={pos <= 0} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800" aria-label="Subir">
              <IconChevronUp className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => nudge(d.id, 1)} disabled={pos === siblings.length - 1} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800" aria-label="Descer">
              <IconChevronDown className="h-3.5 w-3.5" />
            </button>
            <select
              value={d.groupKey && groups.some((g) => g.key === d.groupKey) ? d.groupKey : ''}
              onChange={(e) => placeIn(d.id, e.target.value || null)}
              className="ml-1 max-w-[9rem] rounded-md border border-slate-200 bg-white py-1 pl-2 pr-6 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              aria-label="Pasta"
            >
              <option value="">Sem pasta</option>
              {groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name || 'Grupo sem nome'}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => updateDomain(d.id, { show: false, groupKey: null })} className="ml-1 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-800" title="Tirar da página">
              <IconEyeOff className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className="mt-2 sm:pl-6">
          <UptimeBars days={row.days} className="h-4" mobileDays={30} />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SettingsSection
        icon={IconStatus}
        tone="rose"
        title="Página de status pública"
        description="Uma página sem login para seus clientes verem se os serviços estão no ar, com o histórico de 90 dias. Só aparece o que você colocar abaixo — nada de IP, servidor ou mensagem de erro."
        badge={info && <StatusBadge tone={info.enabled ? 'success' : 'neutral'}>{info.enabled ? 'Publicada' : 'Desligada'}</StatusBadge>}
        actions={
          info?.enabled && (
            <Link href="/status" target="_blank" className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
              Abrir página
              <IconExternalLink className="h-3.5 w-3.5" />
            </Link>
          )
        }
      >
        {error && <Alert variant="error">{error}</Alert>}
        {!info && !error && <SettingsSkeleton rows={2} />}

        {info && (
          <>
            <div className="list-box">
              <SettingsRow
                title="Publicar a página de status"
                description={
                  <>
                    Em <span className="font-mono">{typeof window !== 'undefined' ? window.location.origin : ''}/status</span>
                    {info.subscribers > 0 ? ` · ${info.subscribers} ${info.subscribers === 1 ? 'pessoa recebe' : 'pessoas recebem'} avisos` : ''}
                  </>
                }
              >
                <Switch on={enabled} onChange={setEnabled} label="Publicar a página de status" />
              </SettingsRow>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="field-label">Título</span>
                <input className="input w-full" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="block">
                <span className="field-label">Descrição (opcional)</span>
                <input
                  className="input w-full"
                  value={description}
                  maxLength={300}
                  placeholder="Ex.: Acompanhe aqui a disponibilidade dos nossos sistemas."
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
            </div>
          </>
        )}
      </SettingsSection>

      <SettingsSection
        icon={IconFolder}
        tone="violet"
        title="O que aparece na página"
        description="Pastas juntam vários sites numa linha só — com a situação e o histórico combinados — e abrem para mostrar cada um. Arraste os sites pelas bolinhas, dê um nome a cada um e ordene com as setas."
        actions={
          <>
            <button type="button" onClick={groupsFromProjects} className="btn-secondary px-3 py-2 text-xs" disabled={!info}>
              Pastas pelos projetos
            </button>
            <button type="button" onClick={() => addGroup()} className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs" disabled={!info}>
              <IconPlus className="h-3.5 w-3.5" />
              Nova pasta
            </button>
          </>
        }
        footer={
          <>
            {saved && (
              <span className="mr-auto flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                <IconCheck className="h-3.5 w-3.5" /> Página de status salva
              </span>
            )}
            <button onClick={save} disabled={saving || !info} className="btn-primary px-4 py-2 text-sm">
              {saving ? 'Salvando…' : 'Salvar alterações'}
            </button>
          </>
        }
      >
        {!info ? (
          !error && <SettingsSkeleton rows={3} />
        ) : info.domains.length === 0 ? (
          <SettingsEmpty icon={IconStatus} title="Nenhum domínio ligado a um projeto" description="Assim que um site seu tiver domínio, ele aparece aqui para entrar na página." />
        ) : (
          <div className="space-y-3">
            {groups.map((g, gi) => {
              const members = shown.filter((d) => d.groupKey === g.key);
              const over = dropTarget === g.key;
              return (
                <div
                  key={g.key}
                  {...dropProps(g.key)}
                  className={`rounded-xl border p-3 transition ${
                    over ? 'border-indigo-400 bg-indigo-50/60 dark:bg-indigo-500/5' : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/30'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                      <IconFolder className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <input
                        className="w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-900 outline-none transition hover:border-slate-200 focus:border-indigo-400 dark:text-white dark:hover:border-slate-700"
                        value={g.name}
                        maxLength={60}
                        placeholder="Nome da pasta"
                        onChange={(e) => updateGroup(g.key, { name: e.target.value })}
                        aria-label="Nome da pasta"
                      />
                      <input
                        className="w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-xs text-slate-500 outline-none transition placeholder:text-slate-400 hover:border-slate-200 focus:border-indigo-400 dark:text-slate-400 dark:hover:border-slate-700"
                        value={g.description}
                        maxLength={160}
                        placeholder="Descrição (opcional) — ex.: Loja virtual e pagamentos"
                        onChange={(e) => updateGroup(g.key, { description: e.target.value })}
                        aria-label="Descrição da pasta"
                      />
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <label className="mr-1 hidden items-center gap-1.5 text-[11px] text-slate-500 sm:flex">
                        <input type="checkbox" checked={g.expanded} onChange={(e) => updateGroup(g.key, { expanded: e.target.checked })} className="accent-indigo-600" />
                        começa aberta
                      </label>
                      <button type="button" onClick={() => setGroups((gs) => move(gs, gi, gi - 1))} disabled={gi === 0} className="rounded p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800" aria-label="Subir pasta">
                        <IconChevronUp className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => setGroups((gs) => move(gs, gi, gi + 1))} disabled={gi === groups.length - 1} className="rounded p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800" aria-label="Descer pasta">
                        <IconChevronDown className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => removeGroup(g.key)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" title="Apagar pasta (os sites ficam soltos)">
                        <IconTrash className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-3 space-y-2 sm:pl-10">
                    {members.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-xs text-slate-400 dark:border-slate-700">
                        Arraste sites para cá, ou escolha esta pasta no seletor de cada site.
                      </p>
                    ) : (
                      members.map((d) => siteRow(d))
                    )}
                  </div>
                </div>
              );
            })}

            <div {...dropProps(null)} className={`rounded-xl p-1 transition ${dropTarget === '__loose' ? 'bg-indigo-50/60 ring-1 ring-indigo-400 dark:bg-indigo-500/5' : ''}`}>
              {groups.length > 0 && <p className="section-label mb-2 px-1">Sem pasta</p>}
              {loose.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-xs text-slate-400 dark:border-slate-700">
                  {groups.length > 0 ? 'Solte aqui para tirar um site da pasta.' : 'Adicione sites da lista abaixo.'}
                </p>
              ) : (
                <div className="space-y-2">
                  {loose.map((d) => siteRow(d))}
                </div>
              )}
            </div>

            {hidden.length > 0 && (
              <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
                <p className="section-label mb-2 px-1">Fora da página</p>
                <div className="flex flex-wrap gap-2">
                  {hidden.map((d) => {
                    const row = byId.get(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => placeIn(d.id, null)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1 text-xs text-slate-600 transition hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300"
                      >
                        <IconPlus className="h-3 w-3" />
                        {row?.hostname}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </SettingsSection>
    </div>
  );
}

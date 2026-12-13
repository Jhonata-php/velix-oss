'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { Alert } from '@/components/Alert';
import { Skeleton } from '@/components/Skeleton';
import { ConfirmModal, Modal } from '@/components/Modal';
import { IconGlobe, IconPlus, IconSettings, IconTrash } from '@/components/icons';
import { CfAccount, CfZone, CloudflareDrawer } from '@/components/CloudflareDrawer';

interface DomainRow {
  id: string;
  hostname: string;
  status: 'PENDING' | 'ACTIVE' | 'ERROR';
  lastError: string | null;
  serviceName: string | null;
  targetPort: number;
  proxied: boolean;
  maintenanceEnabled: boolean;
  lastProbeOk: boolean | null;
  lastProbeMs: number | null;
  certExpiresAt: string | null;
  application: { id: string; name: string } | null;
  server: { id: string; name: string; isLocal: boolean };
}
interface ProjectRow {
  id: string;
  name: string;
  server: { id: string; name: string };
  services?: { name: string; displayName?: string | null }[];
}

const STATUS = {
  ACTIVE: { label: 'Ativo', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400', dot: 'bg-emerald-500' },
  PENDING: { label: 'Verificando', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', dot: 'bg-amber-500 animate-pulse' },
  ERROR: { label: 'Com erro', cls: 'bg-red-500/10 text-red-600 dark:text-red-400', dot: 'bg-red-500' },
} as const;

function certDays(d: DomainRow) {
  if (!d.certExpiresAt) return null;
  return Math.ceil((new Date(d.certExpiresAt).getTime() - Date.now()) / 86_400_000);
}

function AddDomainModal({ projects, onClose, onDone }: { projects: ProjectRow[]; onClose: () => void; onDone: () => void }) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const project = projects.find((p) => p.id === projectId);
  const [serviceName, setServiceName] = useState('');
  const [hostname, setHostname] = useState('');
  const [port, setPort] = useState('80');
  const [dns, setDns] = useState(true);
  const [proxied, setProxied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const service = serviceName || project?.services?.[0]?.name || '';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/applications/${projectId}/domains`, {
        method: 'POST',
        body: JSON.stringify({ hostname: hostname.trim().toLowerCase(), serviceName: service, port: Number(port), createDnsRecord: dns, proxied: dns && proxied }),
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível adicionar o domínio.');
      setBusy(false);
    }
  }

  return (
    <Modal title="Adicionar domínio" onClose={onClose} closeDisabled={busy}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert variant="error">{error}</Alert>}
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500">Domínio</span>
          <input className="input font-mono" placeholder="app.seudominio.com" value={hostname} onChange={(e) => setHostname(e.target.value)} required autoFocus />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500">Projeto</span>
          <select className="input" value={projectId} onChange={(e) => { setProjectId(e.target.value); setServiceName(''); }}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.server.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-500">Serviço que responde</span>
            <select className="input" value={service} onChange={(e) => setServiceName(e.target.value)}>
              {(project?.services ?? []).map((s) => (
                <option key={s.name} value={s.name}>
                  {s.displayName || s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-500">Porta</span>
            <input className="input font-mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} required />
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" className="mt-1" checked={dns} onChange={(e) => setDns(e.target.checked)} />
          <span>
            Criar o registro DNS na Cloudflare
            <span className="block text-xs text-slate-400">Desmarque se o DNS já aponta para este servidor.</span>
          </span>
        </label>
        {dns && (
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="mt-1" checked={proxied} onChange={(e) => setProxied(e.target.checked)} />
            <span>
              Passar pelo proxy da Cloudflare
              <span className="block text-xs text-slate-400">Esconde o IP do servidor e usa a proteção da Cloudflare.</span>
            </span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary px-4 py-2 text-sm" disabled={busy}>
            Cancelar
          </button>
          <button className="btn-primary px-4 py-2 text-sm" disabled={busy || !hostname.trim() || !service}>
            {busy ? 'Adicionando…' : 'Adicionar'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function DomainsPage() {
  const [domains, setDomains] = useState<DomainRow[] | null>(null);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [serverFilter, setServerFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<DomainRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cfOpen, setCfOpen] = useState(false);
  const [cfAccount, setCfAccount] = useState<CfAccount | null>(null);
  const [cfZones, setCfZones] = useState<CfZone[] | null>(null);
  const [cfZonesError, setCfZonesError] = useState<string | null>(null);

  // Conta + zonas ficam aqui (e não só no painel) pro selo do botão e o
  // selo "Cloudflare" de cada domínio.
  const loadCf = useCallback(() => {
    apiFetch<CfAccount>('/cloudflare/account')
      .then((a) => {
        setCfAccount(a);
        if (!a.connected) return setCfZones(null);
        apiFetch<CfZone[]>('/cloudflare/zones')
          .then((z) => {
            setCfZones(z);
            setCfZonesError(null);
          })
          .catch((e) => setCfZonesError(e instanceof Error ? e.message : 'Falha ao carregar as zonas'));
      })
      .catch(() => setCfAccount({ connected: false }));
  }, []);

  const load = useCallback(() => {
    apiFetch<DomainRow[]>('/domains')
      .then((d) => {
        setDomains(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar os domínios'));
  }, []);
  useEffect(() => {
    load();
    apiFetch<ProjectRow[]>('/applications').then(setProjects).catch(() => {});
    loadCf();
  }, [load, loadCf]);
  useAutoRefresh(load, 20_000);

  const servers = useMemo(() => [...new Map((domains ?? []).map((d) => [d.server.id, d.server.name])).entries()], [domains]);
  const inCfZone = (host: string) => !!cfZones?.some((z) => host === z.name || host.endsWith(`.${z.name}`));
  const shown = (domains ?? []).filter((d) => d.hostname.includes(query.trim().toLowerCase()) && (!serverFilter || d.server.id === serverFilter));

  async function toggleMaintenance(d: DomainRow) {
    if (!d.application) return;
    setBusy(d.id);
    try {
      await apiFetch(`/applications/${d.application.id}/domains/${d.id}/maintenance`, { method: 'PATCH', body: JSON.stringify({ enabled: !d.maintenanceEnabled }) });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao mudar a manutenção');
    } finally {
      setBusy(null);
    }
  }

  async function verify(d: DomainRow) {
    setBusy(d.id);
    setNotice(null);
    try {
      const r = await apiFetch<{ status: string; lastError: string | null }>(`/domains/${d.id}/verify`);
      setNotice(`${d.hostname}: ${r.status === 'ACTIVE' ? 'respondendo em HTTPS' : r.lastError || 'sem resposta ainda'}`);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao verificar');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!removing) return;
    setBusy(removing.id);
    try {
      await apiFetch(`/domains/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao remover');
      setRemoving(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            <IconGlobe className="h-5 w-5" />
          </span>
          <div>
            <h1 className="page-title">Domínios</h1>
            <p className="text-xs text-slate-400">Todos os domínios dos seus projetos num só lugar</p>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <button
            onClick={() => setCfOpen(true)}
            title={cfAccount?.connected ? 'Cloudflare conectada — configurar' : 'Conectar a Cloudflare'}
            aria-label="Configurar a Cloudflare"
            className="btn-secondary relative flex h-[38px] w-[38px] shrink-0 items-center justify-center"
          >
            <IconSettings className="h-[18px] w-[18px]" />
            {cfAccount && <span className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-white dark:ring-slate-900 ${cfAccount.connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />}
          </button>
          <button onClick={() => setAdding(true)} disabled={projects.length === 0} className="btn-primary flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-3.5 py-2 text-sm sm:flex-none">
            <IconPlus className="h-4 w-4" aria-hidden />
            Adicionar<span className="hidden sm:inline"> domínio</span>
          </button>
        </div>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="info">{notice}</Alert>}

      <div className="flex flex-wrap gap-2">
        <input className="input min-w-0 flex-1 sm:max-w-xs" placeholder="Buscar domínio…" value={query} onChange={(e) => setQuery(e.target.value)} />
        {servers.length > 1 && (
          <select className="input w-auto" value={serverFilter} onChange={(e) => setServerFilter(e.target.value)}>
            <option value="">Todos os servidores</option>
            {servers.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
      </div>

      {!domains && !error && <Skeleton className="h-48" />}
      {domains && shown.length === 0 && <p className="card p-6 text-center text-sm text-slate-400">{domains.length === 0 ? 'Nenhum domínio ainda. Adicione o primeiro.' : 'Nada encontrado.'}</p>}

      <div className="grid gap-3 lg:grid-cols-2">
        {shown.map((d) => {
          const st = STATUS[d.status] ?? STATUS.PENDING;
          const days = certDays(d);
          return (
            <div key={d.id} className="card space-y-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <a href={`https://${d.hostname}`} target="_blank" rel="noreferrer" className="block truncate text-[15px] font-semibold text-slate-900 hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-400">
                    {d.hostname}
                  </a>
                  <p className="mt-0.5 truncate text-xs text-slate-400">
                    {d.application ? (
                      <Link href={`/projects/${d.application.id}`} className="hover:text-indigo-500">
                        {d.application.name}
                      </Link>
                    ) : (
                      'sem projeto'
                    )}
                    {d.serviceName ? ` · ${d.serviceName}:${d.targetPort}` : ` · porta ${d.targetPort}`} · {d.server.isLocal ? 'este servidor' : d.server.name}
                  </p>
                </div>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${st.cls}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                  {st.label}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {d.lastProbeOk !== null && (
                  <span className={`rounded-md px-1.5 py-0.5 ${d.lastProbeOk ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                    {d.lastProbeOk ? `no ar${d.lastProbeMs ? ` · ${d.lastProbeMs} ms` : ''}` : 'fora do ar'}
                  </span>
                )}
                {days !== null && <span className={`rounded-md px-1.5 py-0.5 ${days < 14 ? 'bg-amber-500/10 text-amber-600' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>HTTPS {days > 0 ? `vence em ${days} d` : 'vencido'}</span>}
                {(d.proxied || inCfZone(d.hostname)) && (
                  <span className="rounded-md bg-orange-500/10 px-1.5 py-0.5 text-orange-600 dark:text-orange-400" title={d.proxied ? 'Zona na Cloudflare, com proxy ligado' : 'Zona na conta Cloudflare conectada'}>
                    Cloudflare{d.proxied ? ' · proxy' : ''}
                  </span>
                )}
                {d.maintenanceEnabled && <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">em manutenção</span>}
              </div>
              {d.lastError && <p className="text-xs text-red-500">{d.lastError}</p>}

              <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <button disabled={busy === d.id} onClick={() => verify(d)} className="btn-secondary px-3 py-1.5 text-xs">
                  Verificar
                </button>
                {d.application && (
                  <button disabled={busy === d.id} onClick={() => toggleMaintenance(d)} className="btn-secondary px-3 py-1.5 text-xs">
                    {d.maintenanceEnabled ? 'Sair da manutenção' : 'Manutenção'}
                  </button>
                )}
                <button onClick={() => setRemoving(d)} className="ml-auto flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:text-red-500">
                  <IconTrash className="h-3.5 w-3.5" aria-hidden />
                  Remover
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {adding && (
        <AddDomainModal
          projects={projects}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            load();
          }}
        />
      )}
      {cfOpen && <CloudflareDrawer account={cfAccount} zones={cfZones} zonesError={cfZonesError} onChange={loadCf} onClose={() => setCfOpen(false)} />}
      {removing && (
        <ConfirmModal
          title="Remover domínio"
          message={`Remover ${removing.hostname}? O site deixa de abrir por esse endereço. O projeto e os dados continuam.`}
          confirmLabel="Remover"
          danger
          loading={busy === removing.id}
          onConfirm={remove}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

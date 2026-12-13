'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { ConfirmModal } from './Modal';
import { IconExternalLink, IconKey, IconPlus, IconRefresh, IconSearch, IconTrash, IconX } from './icons';

export interface CfAccount {
  connected: boolean;
  id?: string;
  email?: string;
  createdAt?: string;
}

export interface CfZone {
  id: string;
  name: string;
  status: string;
}

interface DnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
}

// Só esses tipos aceitam o proxy laranja da Cloudflare.
const PROXIABLE = ['A', 'AAAA', 'CNAME'];

const TYPE_CLS: Record<string, string> = {
  A: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  AAAA: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
  CNAME: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  TXT: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
  MX: 'bg-teal-500/10 text-teal-600 dark:text-teal-400',
};

function CloudMark({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M17.5 19H7a5 5 0 0 1-.6-9.96A6.5 6.5 0 0 1 18.9 9.1 4.5 4.5 0 0 1 17.5 19Z" />
    </svg>
  );
}

/** Selo de estado usado no botão da página de Domínios. */
export function CfStatusDot({ account }: { account: CfAccount | null }) {
  if (!account) return <span className="h-1.5 w-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${account.connected ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${account.connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      {account.connected ? 'Conectada' : 'Não conectada'}
    </span>
  );
}

function Switch({ on, disabled, onChange, label }: { on: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-40 ${on ? 'bg-orange-500' : 'bg-slate-300 dark:bg-slate-700'}`}
    >
      <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
    </button>
  );
}

interface Props {
  account: CfAccount | null;
  zones: CfZone[] | null;
  zonesError: string | null;
  /** Recarrega conta + zonas na página (o selo e os domínios dependem delas). */
  onChange: () => void;
  onClose: () => void;
}

/** Modal com toda a integração Cloudflare: conexão, zonas e DNS. */
export function CloudflareDrawer({ account, zones, zonesError, onChange, onClose }: Props) {
  const [zoneId, setZoneId] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    // Com um modal de confirmação aberto por cima, o Esc fecha só ele.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.modal-pop') && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // Primeira zona já vem selecionada — poupa um toque no caso comum de 1 domínio.
  useEffect(() => {
    if (zones?.length && !zones.some((z) => z.id === zoneId)) setZoneId(zones[0].id);
    if (!zones?.length) setZoneId(null);
  }, [zones, zoneId]);

  async function disconnect() {
    setDisconnecting(true);
    try {
      await apiFetch('/cloudflare/account', { method: 'DELETE' });
      setConfirmDisconnect(false);
      onChange();
    } finally {
      setDisconnecting(false);
    }
  }

  if (!mounted) return null;
  const zone = zones?.find((z) => z.id === zoneId);

  return createPortal(
    <div className="overlay-fade fixed inset-0 z-30 flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-md sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside
        role="dialog"
        aria-label="Cloudflare"
        className="modal-pop card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden !p-0 shadow-2xl"
      >
        <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800 sm:px-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-orange-400 to-amber-500 text-white shadow-lg shadow-orange-500/25">
            <CloudMark />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="section-title">Cloudflare</h2>
            <p className="truncate text-xs text-slate-400">Zonas e registros DNS da sua conta</p>
          </div>
          <button onClick={onClose} aria-label="Fechar" className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200">
            <IconX className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-5">
          {!account && <Skeleton className="h-24" />}
          {account && !account.connected && <ConnectForm onDone={onChange} />}

          {account?.connected && (
            <>
              <div className="flex items-center gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium text-emerald-700 dark:text-emerald-300">Conta conectada</p>
                  {account.email && <p className="truncate text-xs text-slate-500">{account.email}</p>}
                </div>
                <button onClick={() => setConfirmDisconnect(true)} className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-500/10 dark:text-red-400">
                  Desconectar
                </button>
              </div>

              <section>
                <div className="mb-2 flex items-center justify-between">
                  <span className="section-label">Zonas {zones ? `(${zones.length})` : ''}</span>
                  <button onClick={onChange} aria-label="Atualizar zonas" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200">
                    <IconRefresh className="h-3.5 w-3.5" />
                  </button>
                </div>
                {zonesError && <Alert variant="error">{zonesError}</Alert>}
                {!zones && !zonesError && <Skeleton className="h-11" />}
                {zones?.length === 0 && <p className="text-sm text-slate-400">Nenhuma zona nesta conta. Adicione o domínio na Cloudflare e atualize.</p>}
                {/* No celular rola de lado em vez de quebrar em várias linhas */}
                <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
                  {zones?.map((z) => {
                    const active = z.id === zoneId;
                    return (
                      <button
                        key={z.id}
                        onClick={() => setZoneId(z.id)}
                        className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-sm transition ${
                          active
                            ? 'border-orange-500/50 bg-orange-500/10 text-orange-700 ring-2 ring-orange-500/20 dark:text-orange-300'
                            : 'border-slate-200 text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:text-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${z.status === 'active' ? 'bg-emerald-500' : 'bg-amber-500'}`} title={z.status} />
                        <span className="font-medium">{z.name}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {zone && <ZoneRecords key={zone.id} zone={zone} />}
            </>
          )}
        </div>
      </aside>

      {confirmDisconnect && (
        <ConfirmModal
          title="Desconectar Cloudflare"
          message="O Velix deixa de criar registros DNS e de emitir HTTPS automático por DNS. Os registros que já existem na Cloudflare continuam lá."
          confirmLabel="Desconectar"
          danger
          loading={disconnecting}
          onConfirm={disconnect}
          onCancel={() => setConfirmDisconnect(false)}
        />
      )}
    </div>,
    document.body,
  );
}

/** Link da Cloudflare que abre a criação do token JÁ preenchida (nome e permissões Zone→DNS→Edit + Zone→Zone→Read). */
const CREATE_TOKEN_URL =
  'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=Velix';

const looksLikeToken = (t: string) => /^[A-Za-z0-9_-]{30,80}$/.test(t.trim());

function ConnectForm({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(value: string) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/cloudflare/account', { method: 'POST', body: JSON.stringify({ apiToken: value.trim() }) });
      setToken('');
      setWaiting(false);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao conectar');
    } finally {
      setBusy(false);
    }
  }

  async function pasteAndConnect(silent = false) {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!looksLikeToken(text)) {
        if (!silent) setError('O que está copiado não parece um token da Cloudflare. Copie o token na Cloudflare e tente de novo.');
        return;
      }
      setToken(text);
      await connect(text);
    } catch {
      if (!silent) setError('Não consegui ler a área de transferência. Cole o token no campo abaixo.');
    }
  }

  // Ao voltar da Cloudflare (aba volta a ter foco) já tenta conectar sozinho com o token copiado.
  useEffect(() => {
    if (!waiting) return;
    const onFocus = () => void pasteAndConnect(true);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center rounded-2xl border border-orange-500/20 bg-gradient-to-b from-orange-500/10 to-transparent px-5 py-7 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-400 to-amber-500 text-white shadow-lg shadow-orange-500/30">
          <CloudMark />
        </span>
        <h3 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">Conectar a Cloudflare</h3>
        <p className="mt-1 max-w-sm text-sm text-slate-500">O Velix cria o DNS dos domínios sozinho e emite o HTTPS automático.</p>
        {/* A Cloudflare não tem "entrar com a Cloudflare" (OAuth) para apps de terceiros: abre a criação do token já
            preenchida e, ao voltar, o Velix pega o token copiado e conecta sozinho. */}
        <a
          href={CREATE_TOKEN_URL}
          target="_blank"
          rel="noreferrer"
          onClick={() => setWaiting(true)}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-orange-500 px-6 py-3 text-[15px] font-semibold text-white shadow-lg shadow-orange-500/30 transition hover:bg-orange-600 active:scale-[0.98]"
        >
          Conectar com a Cloudflare
          <IconExternalLink className="h-4 w-4" />
        </a>
        <p className="mt-3 max-w-sm text-xs text-slate-400">Abre a Cloudflare com tudo já marcado. Clique em <b>Continue to summary</b>, depois em <b>Create Token</b> e em <b>Copy</b>, e volte para cá.</p>
      </div>

      {waiting && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-orange-500/20 bg-orange-500/5 px-4 py-3">
          <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-orange-500" />
            {busy ? 'Conectando…' : 'Aguardando você copiar o token…'}
          </p>
          <button type="button" onClick={() => void pasteAndConnect()} disabled={busy} className="btn-primary px-3.5 py-2 text-xs">
            Já copiei, conectar
          </button>
        </div>
      )}

      {error && <Alert variant="error">{error}</Alert>}

      <details className="group rounded-xl border border-slate-200 px-4 py-3 text-sm dark:border-slate-800">
        <summary className="cursor-pointer select-none text-xs font-medium text-slate-500 group-open:mb-3">Prefiro colar o token à mão</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void connect(token);
          }}
          className="space-y-3"
        >
          <div className="relative">
            <IconKey className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input type="password" autoComplete="off" placeholder="Cole o token aqui" value={token} onChange={(e) => setToken(e.target.value)} className="input pl-9 font-mono" />
          </div>
          <button type="submit" disabled={busy || !token.trim()} className="btn-secondary w-full px-4 py-2.5 text-sm sm:w-auto">
            Conectar conta
          </button>
        </form>
      </details>
    </div>
  );
}

function ZoneRecords({ zone }: { zone: CfZone }) {
  const [records, setRecords] = useState<DnsRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ type: 'A', name: '', content: '', proxied: false });
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<DnsRecord | null>(null);

  function load() {
    apiFetch<DnsRecord[]>(`/cloudflare/zones/${zone.id}/records`)
      .then((r) => {
        setRecords(r);
        setError(null);
      })
      .catch((e) => setError(e.message));
  }
  useEffect(load, [zone.id]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/cloudflare/zones/${zone.id}/records`, {
        method: 'POST',
        body: JSON.stringify({ ...form, name: form.name.trim(), content: form.content.trim(), proxied: PROXIABLE.includes(form.type) && form.proxied }),
      });
      setForm({ type: 'A', name: '', content: '', proxied: false });
      setAdding(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar registro');
    } finally {
      setSaving(false);
    }
  }

  async function toggleProxy(r: DnsRecord) {
    setBusyId(r.id);
    setError(null);
    try {
      await apiFetch(`/cloudflare/zones/${zone.id}/records/${r.id}`, { method: 'PATCH', body: JSON.stringify({ proxied: !r.proxied }) });
      setRecords((rs) => rs?.map((x) => (x.id === r.id ? { ...x, proxied: !r.proxied } : x)) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao alterar o proxy');
    } finally {
      setBusyId(null);
    }
  }

  async function remove() {
    if (!removing) return;
    setBusyId(removing.id);
    try {
      await apiFetch(`/cloudflare/zones/${zone.id}/records/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover');
      setRemoving(null);
    } finally {
      setBusyId(null);
    }
  }

  const types = [...new Set((records ?? []).map((r) => r.type))];
  const q = query.trim().toLowerCase();
  const shown = (records ?? []).filter((r) => (!typeFilter || r.type === typeFilter) && (!q || r.name.toLowerCase().includes(q) || r.content.toLowerCase().includes(q)));
  // Nome relativo à zona fica mais legível: "app.exemplo.com" → "app", raiz → "@".
  const short = (name: string) => (name === zone.name ? '@' : name.endsWith(`.${zone.name}`) ? name.slice(0, -zone.name.length - 1) : name);

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="section-label">Registros DNS {records ? `(${records.length})` : ''}</span>
        <button onClick={() => setAdding((v) => !v)} className="btn-primary flex items-center gap-1 px-3 py-1.5 text-xs">
          <IconPlus className="h-3.5 w-3.5" />
          Novo registro
        </button>
      </div>

      {error && <Alert variant="error">{error}</Alert>}

      {adding && (
        <form onSubmit={add} className="card space-y-3 p-4">
          <div className="grid grid-cols-[6rem_1fr] gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-500">Tipo</span>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="input">
                {['A', 'AAAA', 'CNAME', 'TXT', 'MX'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-xs font-medium text-slate-500">Nome</span>
              <input required placeholder="app ou @" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input min-w-0 font-mono" autoFocus />
              <span className="mt-1 block truncate text-[11px] text-slate-400">
                {form.name.trim() ? (form.name.trim() === '@' ? zone.name : `${form.name.trim()}.${zone.name}`) : `…${zone.name}`}
              </span>
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-500">Conteúdo</span>
            <input
              required
              placeholder={form.type === 'A' ? '203.0.113.10' : form.type === 'AAAA' ? '2001:db8::1' : form.type === 'CNAME' ? 'alvo.exemplo.com' : form.type === 'MX' ? 'mail.exemplo.com' : 'v=spf1 …'}
              value={form.content}
              onChange={(e) => setForm({ ...form, content: e.target.value })}
              className="input font-mono"
            />
          </label>
          {PROXIABLE.includes(form.type) && (
            <label className="flex items-center justify-between gap-3 text-sm text-slate-700 dark:text-slate-200">
              <span>
                Passar pelo proxy da Cloudflare
                <span className="block text-xs text-slate-400">Esconde o IP do servidor.</span>
              </span>
              <Switch label="Proxy" on={form.proxied} onChange={(v) => setForm({ ...form, proxied: v })} />
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="btn-secondary px-3 py-1.5 text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="btn-primary px-3 py-1.5 text-xs">
              {saving ? 'Salvando…' : 'Criar registro'}
            </button>
          </div>
        </form>
      )}

      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className="input pl-9" placeholder="Buscar nome ou conteúdo…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {types.length > 1 && (
          <select className="input w-auto" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filtrar por tipo">
            <option value="">Todos</option>
            {types.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        )}
      </div>

      {!records && !error && <Skeleton className="h-40" />}
      {records && shown.length === 0 && <p className="card p-5 text-center text-sm text-slate-400">{records.length === 0 ? 'Nenhum registro nesta zona.' : 'Nada encontrado.'}</p>}

      {shown.length > 0 && (
        <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
          <div className="hidden grid-cols-[4rem_minmax(0,1fr)_minmax(0,1.3fr)_4.5rem_2rem] gap-3 bg-slate-50 px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:bg-slate-900/60 sm:grid">
            <span>Tipo</span>
            <span>Nome</span>
            <span>Conteúdo</span>
            <span>Proxy</span>
            <span />
          </div>
          {shown.map((r) => {
            const canProxy = PROXIABLE.includes(r.type);
            return (
              <div key={r.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1.3fr)_4.5rem_2rem]">
                <span className={`w-fit rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold ${TYPE_CLS[r.type] ?? TYPE_CLS.TXT}`}>{r.type}</span>
                <span className="truncate font-medium text-slate-800 dark:text-slate-100" title={r.name}>
                  {short(r.name)}
                </span>
                {/* No celular o conteúdo desce pra segunda linha, ocupando a largura toda */}
                <span className="col-span-3 col-start-1 row-start-2 truncate font-mono text-xs text-slate-500 sm:col-span-1 sm:col-start-auto sm:row-start-auto" title={r.content}>
                  {r.content}
                </span>
                <span className="col-start-3 row-start-1 flex items-center gap-2 sm:col-start-auto sm:row-start-auto">
                  {canProxy ? (
                    <Switch label={`Proxy de ${r.name}`} on={r.proxied} disabled={busyId === r.id} onChange={() => toggleProxy(r)} />
                  ) : (
                    <span className="text-xs text-slate-300 dark:text-slate-600">—</span>
                  )}
                  <button onClick={() => setRemoving(r)} aria-label={`Remover ${r.name}`} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-500 sm:hidden">
                    <IconTrash className="h-4 w-4" />
                  </button>
                </span>
                <button onClick={() => setRemoving(r)} aria-label={`Remover ${r.name}`} className="hidden rounded-lg p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-500 sm:block">
                  <IconTrash className="h-4 w-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {removing && (
        <ConfirmModal
          title="Remover registro DNS"
          message={`Remover ${removing.type} ${removing.name}? Endereços que dependem dele param de funcionar.`}
          confirmLabel="Remover"
          danger
          loading={busyId === removing.id}
          onConfirm={remove}
          onCancel={() => setRemoving(null)}
        />
      )}
    </section>
  );
}

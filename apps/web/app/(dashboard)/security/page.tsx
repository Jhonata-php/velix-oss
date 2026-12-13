'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { Alert } from '@/components/Alert';
import { Skeleton } from '@/components/Skeleton';
import { Modal } from '@/components/Modal';
import { AccessGlobe } from '@/components/AccessGlobe';
import { IconActivity, IconGlobe, IconLink, IconPlus, IconShield, IconTerminal, IconUsers } from '@/components/icons';
import type { ServerSummary } from '@/lib/types';

interface FirewallState {
  bans: { ip: string; since: string; reason: string }[];
  jails: { name: string; banned: string[] }[];
  fail2ban: boolean;
  ports: { port: number; scope: 'public' | 'local' }[];
}
interface FirewallServer {
  id: string;
  name: string;
  isLocal: boolean;
  state: FirewallState | null;
  error: string | null;
}
type Geo = { lat: number; lon: number; country: string | null; countryCode: string | null; city: string | null } | null;
interface Visitor {
  ip: string;
  hits: number;
  errors: number;
  domains: string[];
  servers: string[];
  geo: Geo;
}
interface Conn {
  ip: string;
  count: number;
  services: string[];
  servers: string[];
  geo: Geo;
}
interface Access {
  total: number;
  totalConnections: number;
  connections: Conn[];
  uniqueIps: number;
  hasLog: boolean;
  geoReady: boolean;
  servers: { id: string; name: string; hits: number; connections: number; hasLog: boolean; error: string | null }[];
  visitors: Visitor[];
  countries: { code: string | null; name: string; hits: number }[];
  routers: { name: string; hits: number }[];
}

const ALL = 'all';
const PERIODS = [
  { m: 15, label: '15 min' },
  { m: 60, label: '1 h' },
  { m: 360, label: '6 h' },
  { m: 1440, label: '24 h' },
];
const flag = (code: string | null) => (code && code.length === 2 ? String.fromCodePoint(...[...code.toUpperCase()].map((c) => 127397 + c.charCodeAt(0))) : '🌐');
const fmt = (n: number) => n.toLocaleString('pt-BR');
const place = (g: Geo) => [g?.city, g?.country].filter(Boolean).join(', ') || 'local desconhecido';
const barColor = (v: number | null) => (v != null && v >= 90 ? 'bg-red-500' : v != null && v >= 75 ? 'bg-amber-500' : 'bg-indigo-500');

// vidro do palco (só no desktop largo os cantos viram painéis flutuantes)
const HUD = 'xl:rounded-2xl xl:border xl:border-white/10 xl:bg-slate-950/50 xl:shadow-2xl xl:shadow-black/50 xl:backdrop-blur-xl';
const TILE = 'rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md';

function BanModal({ scope, scopeName, onClose, onDone }: { scope: string; scopeName: string; onClose: () => void; onDone: () => void }) {
  const [ip, setIp] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/security/servers/${scope}/firewall/ban`, { method: 'POST', body: JSON.stringify({ ip: ip.trim(), reason }) });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível bloquear.');
      setBusy(false);
    }
  }
  return (
    <Modal title="Bloquear um IP" onClose={onClose} closeDisabled={busy}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert variant="error">{error}</Alert>}
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500">IP ou faixa</span>
          <input className="input font-mono" placeholder="203.0.113.5  ou  203.0.113.0/24" value={ip} onChange={(e) => setIp(e.target.value)} required autoFocus />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-500">Motivo (opcional)</span>
          <input className="input" value={reason} maxLength={80} onChange={(e) => setReason(e.target.value)} />
        </label>
        <p className="text-xs text-slate-400">
          Vale para {scope === ALL ? 'todos os servidores' : scopeName}, inclusive para os sites e apps nos containers, e volta sozinho depois de reiniciar.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary px-4 py-2 text-sm" disabled={busy}>
            Cancelar
          </button>
          <button className="btn-primary px-4 py-2 text-sm" disabled={busy || !ip.trim()}>
            {busy ? 'Bloqueando…' : 'Bloquear'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Section({ title, hint, icon, action, children }: { title: string; hint?: string; icon: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2.5 flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-slate-900 dark:text-slate-100">
            <span className="text-indigo-500 dark:text-indigo-400">{icon}</span>
            {title}
          </h2>
          {hint && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="p-4 text-sm text-slate-400">{children}</p>;
const ListSkeleton = () => (
  <div className="space-y-2 p-4">
    <Skeleton className="h-9" />
    <Skeleton className="h-9" />
  </div>
);

export default function SecurityPage() {
  const [selected, setSelected] = useState(ALL);
  const [minutes, setMinutes] = useState(60);
  const [overview, setOverview] = useState<Access | null>(null); // sempre todos os servidores (alimenta os cartões)
  const [scoped, setScoped] = useState<Access | null>(null); // o filtrado, quando há um servidor escolhido
  const [fw, setFw] = useState<FirewallServer[] | null>(null);
  const [perf, setPerf] = useState<ServerSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ban, setBan] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    apiFetch<Access>(`/security/servers/all/access?minutes=${minutes}`)
      .then(setOverview)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar os acessos'));
    apiFetch<{ servers: FirewallServer[] }>('/security/servers/all/firewall')
      .then((d) => setFw(d.servers))
      .catch(() => {});
    apiFetch<ServerSummary[]>('/servers').then(setPerf).catch(() => {});
    if (selected !== ALL) apiFetch<Access>(`/security/servers/${selected}/access?minutes=${minutes}`).then(setScoped).catch(() => {});
  }, [minutes, selected]);
  useEffect(() => {
    setScoped(null);
    load();
  }, [load]);
  useAutoRefresh(load, 30_000);

  const data = selected === ALL ? overview : scoped;
  const servers = fw ?? overview?.servers ?? [];
  const shownFw = (fw ?? []).filter((s) => selected === ALL || s.id === selected);
  const bans = shownFw.flatMap((s) => (s.state?.bans ?? []).map((b) => ({ ...b, server: s })));
  const auto = shownFw.flatMap((s) => (s.state?.jails ?? []).flatMap((j) => j.banned.map((ip) => ({ ip, jail: j.name, server: s }))));
  const selectedName = servers.find((s) => s.id === selected)?.name ?? '';
  const bannedOf = (s: FirewallServer) => (s.state?.bans.length ?? 0) + (s.state?.jails.reduce((n, j) => n + j.banned.length, 0) ?? 0);
  const totalBanned = (fw ?? []).reduce((n, s) => n + bannedOf(s), 0);

  async function unban(ip: string, serverId: string) {
    setBusy(ip);
    try {
      await apiFetch(`/security/servers/${serverId}/firewall/unban`, { method: 'POST', body: JSON.stringify({ ip }) });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao desbloquear');
    } finally {
      setBusy(null);
    }
  }
  async function banIp(ip: string, reason: string) {
    setError(null);
    setBusy(ip);
    try {
      await apiFetch(`/security/servers/${selected}/firewall/ban`, { method: 'POST', body: JSON.stringify({ ip, reason }) });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao bloquear');
    } finally {
      setBusy(null);
    }
  }

  const points = [
    ...(data?.visitors ?? []).filter((v) => v.geo).map((v) => ({ lat: v.geo!.lat, lon: v.geo!.lon, hits: v.hits })),
    ...(data?.connections ?? []).filter((c) => c.geo).map((c) => ({ lat: c.geo!.lat, lon: c.geo!.lon, hits: Math.max(c.count * 8, 20), direct: true })),
  ];
  const countries = data?.countries ?? [];
  const maxCountry = Math.max(1, ...countries.map((c) => c.hits));
  const maxRouter = Math.max(1, ...(data?.routers ?? []).map((r) => r.hits));
  const countryCount = data ? new Set([...data.countries.map((c) => c.code), ...data.connections.map((c) => c.geo?.countryCode)].filter(Boolean)).size : null;
  const live = (
    <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-300">
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
      </span>
      <span className="truncate">
        Ao vivo<span className="hidden sm:inline"> · {selected === ALL ? 'Todos os servidores' : selectedName}</span>
      </span>
    </span>
  );
  const stats: { k: string; v: string; tone?: string }[] = [
    { k: 'Conexões agora', v: data ? fmt(data.totalConnections) : '—', tone: 'text-amber-300' },
    { k: 'IPs únicos', v: data ? fmt(data.uniqueIps) : '—' },
    { k: 'Países', v: countryCount != null ? String(countryCount) : '—' },
    { k: 'Bloqueados', v: fw ? String(bans.length + auto.length) : '—', tone: bans.length + auto.length > 0 ? 'text-rose-300' : undefined },
  ];
  const serverCard = (on: boolean) =>
    `shrink-0 w-[172px] rounded-xl border px-3 py-2.5 text-left transition active:scale-[0.98] xl:w-full ${
      on ? 'border-indigo-400/70 bg-indigo-500/25 shadow-[0_8px_30px_-10px_rgba(99,102,241,0.9)]' : 'border-white/10 bg-white/[0.05] hover:border-white/20 hover:bg-white/[0.09]'
    }`;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      {error && <Alert variant="error">{error}</Alert>}

      {/* palco: o globo em tela cheia e as informações flutuando nos cantos (no celular viram faixas em volta) */}
      <section className="relative isolate overflow-hidden rounded-3xl bg-[#05060f] text-white ring-1 ring-white/10 xl:h-[clamp(620px,calc(100vh-150px),800px)]">
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_55%_50%_at_50%_50%,rgba(99,102,241,0.28),transparent_70%),radial-gradient(ellipse_40%_30%_at_15%_0%,rgba(56,189,248,0.10),transparent_70%),radial-gradient(ellipse_40%_30%_at_90%_100%,rgba(168,85,247,0.12),transparent_70%)]" />
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(rgba(255,255,255,0.035)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.035)_1px,transparent_1px)] bg-[size:44px_44px] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_75%)]" />

        <div className="flex flex-col gap-3 p-3 sm:p-4 xl:block xl:p-0">
          {/* canto superior direito: período */}
          <div className="relative z-10 order-first flex items-center justify-between gap-3 xl:absolute xl:right-5 xl:top-5 xl:flex-col xl:items-end">
            <div className="xl:hidden">{live}</div>
            <div role="radiogroup" aria-label="Período" className="flex shrink-0 rounded-full border border-white/10 bg-slate-950/60 p-1 backdrop-blur-xl">
              {PERIODS.map((p) => (
                <button
                  key={p.m}
                  role="radio"
                  aria-checked={minutes === p.m}
                  onClick={() => setMinutes(p.m)}
                  className={`rounded-full px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 ${minutes === p.m ? 'bg-white text-slate-900 shadow' : 'text-slate-300 hover:text-white'}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="hidden space-y-1.5 rounded-xl border border-white/10 bg-slate-950/50 px-3 py-2 text-[11px] text-slate-300 backdrop-blur-xl xl:block">
              <p className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.9)]" />
                Visitas aos sites
              </p>
              <p className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)]" />
                Conexões diretas ao servidor
              </p>
            </div>
          </div>

          {/* canto superior esquerdo: números ao vivo */}
          <div className={`relative z-10 xl:absolute xl:left-5 xl:top-5 xl:w-[300px] xl:p-5 ${HUD}`}>
            <div className="mb-4 hidden xl:block">{live}</div>
            <div className="-mx-3 flex gap-2 overflow-x-auto px-3 [scrollbar-width:none] sm:-mx-4 sm:px-4 xl:mx-0 xl:grid xl:px-0 xl:grid-cols-2 xl:gap-x-5 xl:gap-y-4 xl:overflow-visible">
              <div className={`min-w-[132px] shrink-0 px-3.5 py-2.5 xl:col-span-2 xl:min-w-0 xl:border-0 xl:bg-transparent xl:p-0 xl:backdrop-blur-none ${TILE}`}>
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Acessos</p>
                <p className="text-2xl font-semibold tabular-nums tracking-tight xl:text-5xl">{data ? fmt(data.total) : '—'}</p>
              </div>
              {stats.map((s) => (
                <div key={s.k} className={`min-w-[112px] shrink-0 px-3.5 py-2.5 xl:min-w-0 xl:border-0 xl:bg-transparent xl:p-0 xl:backdrop-blur-none ${TILE}`}>
                  <p className="whitespace-nowrap text-[11px] font-medium uppercase tracking-wider text-slate-400">{s.k}</p>
                  <p className={`text-2xl font-semibold tabular-nums ${s.tone ?? 'text-white'}`}>{s.v}</p>
                </div>
              ))}
            </div>
          </div>

          {/* sempre montado: desmontar o globo no meio do carregamento quebra a tela */}
          <div className={`relative flex justify-center transition-opacity duration-500 xl:absolute xl:inset-0 xl:items-center ${data ? 'opacity-100' : 'opacity-40'}`}>
            <AccessGlobe points={points} className="-my-4 w-full max-w-[420px] xl:my-0 xl:h-[90%] xl:w-auto xl:max-w-none" />
          </div>

          {/* avisos no meio do topo */}
          {data && (!data.hasLog || !data.geoReady) && (
            <p className="relative z-10 mx-auto max-w-[340px] rounded-xl border border-white/10 bg-slate-950/60 px-3 py-2 text-center text-xs text-amber-200 backdrop-blur-xl xl:absolute xl:left-1/2 xl:top-5 xl:-translate-x-1/2">
              {!data.hasLog ? 'Ainda não há registro de acessos — o Traefik precisa estar recebendo visitas dos seus domínios.' : 'A base de localização por IP ainda está baixando; em alguns minutos os pontos aparecem.'}
            </p>
          )}

          {/* canto inferior esquerdo: servidores — tocar filtra a tela inteira */}
          <div className={`relative z-10 xl:absolute xl:bottom-5 xl:left-5 xl:w-[300px] xl:p-3 ${HUD}`}>
            <p className="mb-2 px-1 text-[11px] font-medium uppercase tracking-wider text-slate-400">Servidores</p>
            <div className="-mx-3 flex gap-2 overflow-x-auto px-3 [scrollbar-width:none] sm:-mx-4 sm:px-4 xl:mx-0 xl:max-h-[min(300px,calc(100vh-560px))] xl:min-h-[120px] xl:flex-col xl:overflow-y-auto xl:px-0">
              <button onClick={() => setSelected(ALL)} aria-pressed={selected === ALL} className={serverCard(selected === ALL)}>
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-indigo-400" />
                  <span className="truncate text-sm font-semibold">Todos</span>
                  <span className="ml-auto text-sm tabular-nums text-slate-200">{fmt(overview?.total ?? 0)}</span>
                </span>
                <span className="mt-1 block text-[11px] text-slate-400">
                  {servers.length} {servers.length === 1 ? 'servidor' : 'servidores'} · {totalBanned} bloq.
                </span>
              </button>
              {servers.map((s) => {
                const on = selected === s.id;
                const hits = overview?.servers.find((x) => x.id === s.id)?.hits ?? 0;
                const f = fw?.find((x) => x.id === s.id);
                const m = perf.find((p) => p.id === s.id)?.metrics?.cpuPercent;
                const cpu = m != null ? Math.round(m) : null;
                return (
                  <button key={s.id} onClick={() => setSelected(on ? ALL : s.id)} aria-pressed={on} className={serverCard(on)}>
                    <span className="flex items-center gap-2">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${s.error ? 'bg-red-400' : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'}`} />
                      <span className="truncate text-sm font-semibold">{s.name}</span>
                      <span className="ml-auto text-sm tabular-nums text-slate-200">{fmt(hits)}</span>
                    </span>
                    <span className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-400">
                      <span className="whitespace-nowrap">{f ? bannedOf(f) : 0} bloq.</span>
                      {cpu != null && (
                        <span className="ml-auto flex items-center gap-1.5">
                          CPU
                          <span className="h-1 w-10 overflow-hidden rounded-full bg-white/10">
                            <span className={`block h-full rounded-full ${barColor(cpu)}`} style={{ width: `${cpu}%` }} />
                          </span>
                          <span className="tabular-nums text-slate-300">{cpu}%</span>
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* legenda no celular */}
          <div className="flex justify-center gap-4 pb-1 text-[11px] text-slate-400 xl:hidden">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-violet-400" />
              Visitas aos sites
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Conexões diretas
            </span>
          </div>

          {/* canto inferior direito: top países (no celular fica na seção abaixo) */}
          <div className={`z-10 hidden xl:absolute xl:bottom-5 xl:right-5 xl:block xl:w-[270px] xl:p-4 ${HUD}`}>
            <p className="mb-3 text-[11px] font-medium uppercase tracking-wider text-slate-400">De onde acessam</p>
            {countries.length === 0 && <p className="text-xs text-slate-500">{data ? 'Sem acessos no período.' : 'Carregando…'}</p>}
            <div className="space-y-2.5">
              {countries.slice(0, 5).map((c) => (
                <div key={c.name} className="text-xs">
                  <div className="flex items-center gap-2">
                    <span>{flag(c.code)}</span>
                    <span className="truncate text-slate-200">{c.name}</span>
                    <span className="ml-auto tabular-nums text-slate-400">{fmt(c.hits)}</span>
                  </div>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-400" style={{ width: `${(c.hits / maxCountry) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* desempenho de cada servidor */}
      <Section title="Desempenho" hint="CPU, memória e disco de cada servidor agora" icon={<IconActivity className="h-4 w-4" aria-hidden />}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {perf
            .filter((s) => selected === ALL || s.id === selected)
            .map((s) => {
              const m = s.metrics;
              const mem = m?.memTotalMb && m.memUsedMb != null ? Math.round((m.memUsedMb / m.memTotalMb) * 100) : null;
              const disk = m?.diskPercent ? parseInt(m.diskPercent) : null;
              const bars: [string, number | null, string?][] = [
                ['CPU', m?.cpuPercent != null ? Math.round(m.cpuPercent) : null],
                ['Memória', mem, m?.memTotalMb && m.memUsedMb != null ? `${(m.memUsedMb / 1024).toFixed(1)} de ${(m.memTotalMb / 1024).toFixed(1)} GB` : undefined],
                ['Disco', disk != null && Number.isFinite(disk) ? disk : null],
              ];
              return (
                <div key={s.id} className="card p-4">
                  <div className="flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${s.status === 'ONLINE' ? 'bg-emerald-500' : 'bg-red-500'}`} />
                    <span className="truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">{s.name}</span>
                    {m?.uptimeText && <span className="ml-auto shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">ligado há {m.uptimeText}</span>}
                  </div>
                  <div className="mt-4 space-y-3">
                    {bars.map(([label, v, extra]) => (
                      <div key={label}>
                        <div className="flex items-baseline justify-between text-xs">
                          <span className="text-slate-500 dark:text-slate-400">
                            {label}
                            {extra && <span className="ml-1.5 text-slate-400 dark:text-slate-500">{extra}</span>}
                          </span>
                          <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{v == null ? '—' : `${v}%`}</span>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div className={`h-full rounded-full transition-[width] duration-700 ${barColor(v)}`} style={{ width: `${v ?? 0}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                  {m?.loadAvg && (
                    <p className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      Carga (1 · 5 · 15 min)
                      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">{m.loadAvg.map((n) => n.toFixed(2)).join(' · ')}</span>
                    </p>
                  )}
                </div>
              );
            })}
          {perf.length === 0 && <Skeleton className="h-44" />}
        </div>
      </Section>

      {/* conexões diretas ao servidor (não passam pelo Traefik) */}
      <Section title="Conexões diretas ao servidor" hint="Fora do Traefik: SSH, bancos de dados, e-mail…" icon={<IconTerminal className="h-4 w-4" aria-hidden />}>
        <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
          {!data && <ListSkeleton />}
          {data?.connections.length === 0 && <Empty>Nenhuma conexão externa agora.</Empty>}
          {data?.connections.slice(0, 30).map((c) => (
            <div key={c.ip} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-lg ring-1 ring-amber-500/30">{flag(c.geo?.countryCode ?? null)}</span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-sm text-slate-800 dark:text-slate-100">{c.ip}</span>
                  {c.services.map((sv) => (
                    <span key={sv} className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      {sv}
                    </span>
                  ))}
                </p>
                <p className="truncate text-xs text-slate-400">
                  {place(c.geo)} · {c.count} {c.count === 1 ? 'conexão' : 'conexões'}
                  {selected === ALL && c.servers.length > 0 ? ` · ${c.servers.join(', ')}` : ''}
                </p>
              </div>
              <button disabled={busy === c.ip} onClick={() => banIp(c.ip, 'Bloqueado pelas conexões')} className="btn-secondary shrink-0 px-2.5 py-1.5 text-xs">
                Bloquear
              </button>
            </div>
          ))}
        </div>
      </Section>

      <div className="grid gap-8 lg:grid-cols-2">
        <Section title="De onde acessam" icon={<IconGlobe className="h-4 w-4" aria-hidden />}>
          <div className="card space-y-3 p-4">
            {!data && <Skeleton className="h-24" />}
            {data?.countries.length === 0 && <p className="text-sm text-slate-400">Sem acessos no período.</p>}
            {countries.map((c) => (
              <div key={c.name} className="flex items-center gap-2.5 text-sm">
                <span className="w-6 text-center">{flag(c.code)}</span>
                <span className="w-28 truncate text-slate-700 dark:text-slate-200">{c.name}</span>
                <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <span className="block h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-400" style={{ width: `${(c.hits / maxCountry) * 100}%` }} />
                </span>
                <span className="w-12 text-right text-xs tabular-nums text-slate-500">{fmt(c.hits)}</span>
              </div>
            ))}
          </div>
        </Section>
        <Section title="Domínios mais acessados" icon={<IconLink className="h-4 w-4" aria-hidden />}>
          <div className="card space-y-3 p-4">
            {!data && <Skeleton className="h-24" />}
            {data?.routers.length === 0 && <p className="text-sm text-slate-400">Sem acessos no período.</p>}
            {data?.routers.map((r) => (
              <div key={r.name} className="text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-slate-700 dark:text-slate-200">{r.name}</span>
                  <span className="text-xs tabular-nums text-slate-500">{fmt(r.hits)}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className="h-full rounded-full bg-sky-500" style={{ width: `${(r.hits / maxRouter) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      </div>

      {/* firewall */}
      <Section
        title="Firewall · IPs bloqueados"
        hint="Manuais e automáticos (fail2ban)"
        icon={<IconShield className="h-4 w-4" aria-hidden />}
        action={
          <button onClick={() => setBan(true)} disabled={!fw?.length} className="btn-primary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs">
            <IconPlus className="h-3.5 w-3.5" aria-hidden />
            Bloquear IP
          </button>
        }
      >
        <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
          {!fw && <ListSkeleton />}
          {fw && bans.length + auto.length === 0 && (
            <p className="flex items-center gap-2 p-4 text-sm text-slate-400">
              <IconShield className="h-4 w-4" aria-hidden />
              Nenhum IP bloqueado agora.
            </p>
          )}
          {[...bans.map((b) => ({ key: `${b.server.id}-${b.ip}`, ip: b.ip, server: b.server, tag: 'manual', note: b.reason || 'sem motivo' })), ...auto.map((b) => ({ key: `${b.server.id}-${b.jail}-${b.ip}`, ip: b.ip, server: b.server, tag: `automático · ${b.jail}`, note: '' }))].map((b) => (
            <div key={b.key} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-500/10 text-rose-500 ring-1 ring-rose-500/25">
                <IconShield className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-sm text-slate-800 dark:text-slate-100">{b.ip}</span>
                  <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${b.tag === 'manual' ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'}`}>{b.tag}</span>
                </p>
                <p className="truncate text-xs text-slate-400">{[b.note, b.server.name].filter(Boolean).join(' · ')}</p>
              </div>
              <button disabled={busy === b.ip} onClick={() => unban(b.ip, b.server.id)} className="btn-secondary shrink-0 px-3 py-1.5 text-xs">
                Desbloquear
              </button>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Visitantes" hint="Quem acessou seus sites no período" icon={<IconUsers className="h-4 w-4" aria-hidden />}>
        <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
          {!data && <ListSkeleton />}
          {data?.visitors.length === 0 && <Empty>Sem visitantes no período.</Empty>}
          {data?.visitors.slice(0, 40).map((v) => (
            <div key={v.ip} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-500/10 text-lg ring-1 ring-indigo-500/20">{flag(v.geo?.countryCode ?? null)}</span>
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm text-slate-800 dark:text-slate-100">{v.ip}</p>
                <p className="truncate text-xs text-slate-400">
                  {place(v.geo)} · {v.domains.join(', ')}
                  {selected === ALL && v.servers.length > 0 ? ` · ${v.servers.join(', ')}` : ''}
                </p>
              </div>
              <div className="shrink-0 text-right text-xs">
                <p className="tabular-nums text-slate-600 dark:text-slate-300">{fmt(v.hits)} acessos</p>
                {v.errors > 0 && <p className="tabular-nums text-red-500">{fmt(v.errors)} erros</p>}
              </div>
              <button disabled={busy === v.ip} onClick={() => banIp(v.ip, 'Bloqueado pelos Acessos')} className="btn-secondary shrink-0 px-2.5 py-1.5 text-xs">
                Bloquear
              </button>
            </div>
          ))}
        </div>
      </Section>

      {ban && (
        <BanModal
          scope={selected}
          scopeName={selectedName}
          onClose={() => setBan(false)}
          onDone={() => {
            setBan(false);
            load();
          }}
        />
      )}
    </div>
  );
}

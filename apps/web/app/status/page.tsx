'use client';

import { useEffect, useState } from 'react';
import { UptimeBars, formatUptime, type UptimeDay } from '@/components/UptimeBars';
import { IconAlertTriangle, IconBell, IconCheck, IconChevronDown, IconDownload, IconLayers, IconSettings, IconX } from '@/components/icons';
import { isIos, isStandalone, pushSupported, registerServiceWorker } from '@/lib/pwa';
import { disableStatusPush, enableStatusPush, statusPushEnabled } from '@/lib/statusPush';

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

/** Instalar como app + avisos de queda/volta, sem login. */
function StatusActions() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [supported, setSupported] = useState(false);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    registerServiceWorker();
    setStandalone(isStandalone());
    setSupported(pushSupported());
    setOn(statusPushEnabled() && typeof Notification !== 'undefined' && Notification.permission === 'granted');
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPrompt);
    };
    const onInstalled = () => setPrompt(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  async function toggleAlerts() {
    setNote(null);
    // iPhone só entrega push pra site instalado na Tela de Início.
    if (isIos() && !standalone) {
      setNote('No iPhone: toque em Compartilhar → "Adicionar à Tela de Início", abra o app Status por lá e ative os avisos.');
      return;
    }
    setBusy(true);
    try {
      if (on) {
        await disableStatusPush();
        setOn(false);
        setNote('Você não vai mais receber avisos.');
      } else {
        const r = await enableStatusPush();
        if (r === 'enabled') {
          setOn(true);
          setNote('Pronto! Avisaremos quando algum serviço cair e quando voltar.');
        } else if (r === 'denied') setNote('As notificações estão bloqueadas para este site — libere nas configurações do navegador.');
        else if (r === 'unsupported') setNote('Este navegador não aceita notificações.');
        else setNote('Não foi possível ativar agora. Tente de novo em instantes.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function install() {
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice.catch(() => undefined);
    setPrompt(null);
  }

  const showBell = supported || isIos();
  if (!showBell && !prompt) return null;

  return (
    <div className="relative flex shrink-0 items-center gap-2">
      {prompt && !standalone && (
        <button
          onClick={install}
          className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-700 backdrop-blur transition hover:bg-white dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-900 sm:flex"
        >
          <IconDownload className="h-3.5 w-3.5" />
          Instalar app
        </button>
      )}
      {showBell && (
        <button
          onClick={toggleAlerts}
          disabled={busy}
          className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition disabled:opacity-60 ${
            on
              ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400'
              : 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200'
          }`}
        >
          <IconBell className="h-3.5 w-3.5" />
          {on ? 'Avisos ativados' : 'Receber avisos'}
        </button>
      )}
      {note && (
        <div className="absolute right-0 top-full z-20 mt-2 w-72 rounded-lg border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-600 shadow-lg dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          {note}
          <button onClick={() => setNote(null)} className="mt-2 block font-medium text-slate-900 dark:text-white">
            Ok
          </button>
        </div>
      )}
      {prompt && !standalone && (
        <button onClick={install} aria-label="Instalar app" className="rounded-full border border-slate-200 bg-white/80 p-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-300 sm:hidden">
          <IconDownload className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

type ServiceStatus = 'up' | 'down' | 'maintenance' | 'unknown';

interface PublicService {
  name: string;
  host: string | null;
  status: ServiceStatus;
  uptime: number | null;
  days: UptimeDay[];
}

type PublicItem =
  | ({ kind: 'service' } & PublicService)
  | {
      kind: 'group';
      name: string;
      description: string | null;
      expanded: boolean;
      status: 'up' | 'down' | 'maintenance';
      up: number;
      uptime: number | null;
      days: UptimeDay[];
      services: PublicService[];
    };

interface PublicStatus {
  title: string;
  description: string | null;
  overall: 'up' | 'down' | 'maintenance';
  summary: { up: number; total: number; uptime: number | null };
  items: PublicItem[];
  updatedAt: string;
}

const OVERALL = {
  up: {
    text: 'Todos os sistemas operando normalmente',
    ring: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    glow: 'from-emerald-500/10',
    icon: IconCheck,
  },
  down: {
    text: 'Alguns sistemas estão fora do ar',
    ring: 'bg-red-500/15 text-red-600 dark:text-red-400',
    glow: 'from-red-500/10',
    icon: IconX,
  },
  maintenance: {
    text: 'Manutenção em andamento',
    ring: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    glow: 'from-amber-500/10',
    icon: IconSettings,
  },
} as const;

const SERVICE: Record<ServiceStatus, { text: string; cls: string; dot: string; icon: React.ComponentType<{ className?: string }> }> = {
  up: { text: 'Operacional', cls: 'text-emerald-600 dark:text-emerald-400', dot: 'bg-emerald-500 text-white', icon: IconCheck },
  down: { text: 'Fora do ar', cls: 'text-red-600 dark:text-red-400', dot: 'bg-red-500 text-white', icon: IconX },
  maintenance: { text: 'Em manutenção', cls: 'text-amber-600 dark:text-amber-400', dot: 'bg-amber-500 text-white', icon: IconSettings },
  unknown: { text: 'Verificando', cls: 'text-slate-400', dot: 'bg-slate-300 text-white dark:bg-slate-700', icon: IconAlertTriangle },
};

const GROUP = {
  up: { text: 'Operando', cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' },
  down: { text: 'Com falha', cls: 'bg-red-500/10 text-red-700 dark:text-red-400' },
  maintenance: { text: 'Em manutenção', cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
} as const;

function ago(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 10) return 'agora mesmo';
  if (s < 60) return `há ${s} s`;
  return `há ${Math.round(s / 60)} min`;
}

function DaysLegend({ status }: { status?: ServiceStatus }) {
  return (
    <div className="mt-2 flex justify-between text-[11px] text-slate-400">
      <span>
        <span className="sm:hidden">45</span>
        <span className="hidden sm:inline">90</span> dias atrás
      </span>
      {status && <span className={`sm:hidden ${SERVICE[status].cls}`}>{SERVICE[status].text}</span>}
      <span>hoje</span>
    </div>
  );
}

/** Uma linha de serviço (solto ou dentro de uma pasta). */
function ServiceLine({ service: s, compact = false }: { service: PublicService; compact?: boolean }) {
  const st = SERVICE[s.status];
  return (
    <>
      <div className={`flex items-center gap-3 ${compact ? 'mb-2' : 'mb-3'}`}>
        <span className={`flex shrink-0 items-center justify-center rounded-full ${st.dot} ${compact ? 'h-4 w-4' : 'h-5 w-5'}`}>
          <st.icon className={compact ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate font-medium text-slate-900 dark:text-slate-100 ${compact ? 'text-[13px]' : 'text-sm'}`}>{s.name}</span>
          {s.host && <span className="block truncate text-[11px] text-slate-400">{s.host}</span>}
        </span>
        <span className={`shrink-0 font-semibold tabular-nums text-slate-700 dark:text-slate-200 ${compact ? 'text-[13px]' : 'text-sm'}`}>{formatUptime(s.uptime)}</span>
        <span className={`hidden w-24 shrink-0 text-right text-xs font-medium sm:block ${st.cls}`}>{st.text}</span>
      </div>
      <UptimeBars days={s.days} className={compact ? 'h-6' : 'h-9'} mobileDays={45} />
      {!compact && <DaysLegend status={s.status} />}
    </>
  );
}

/** Pasta: uma linha com a situação e o histórico combinados; abre pra
 * mostrar cada serviço dela. */
function GroupRow({ group: g }: { group: Extract<PublicItem, { kind: 'group' }> }) {
  const [open, setOpen] = useState(g.expanded);
  const gs = GROUP[g.status];
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="block w-full px-5 py-5 text-left transition hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
      >
        <div className="mb-3 flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300">
            <IconLayers className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">{g.name}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${gs.cls}`}>
                {g.status === 'up' ? `${g.up}/${g.services.length} operando` : gs.text}
              </span>
            </span>
            {g.description && <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">{g.description}</span>}
          </span>
          <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatUptime(g.uptime)}</span>
          <IconChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </div>
        <UptimeBars days={g.days} className="h-9" mobileDays={45} />
        <DaysLegend />
      </button>
      {open && (
        <ul className="mx-5 mb-5 space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          {g.services.map((s) => (
            <li key={`${s.name}-${s.host ?? ''}`}>
              <ServiceLine service={s} compact />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Página de status pública (sem login) — o conteúdo vem só dos domínios
 * marcados em Configurações → Página de status. Atualiza a cada minuto. */
export default function StatusPage() {
  const [data, setData] = useState<PublicStatus | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'off' | 'error'>('loading');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch('/api/status-page', { cache: 'no-store' });
        if (!alive) return;
        if (res.status === 404) return setState('off');
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as PublicStatus;
        // Página aberta de uma versão anterior do painel e o servidor já
        // atualizado (formato novo): recarrega uma vez pra pegar a página
        // nova, em vez de quebrar com "não foi possível carregar essa tela".
        if (!Array.isArray(body?.items) || !body.summary) {
          let reloaded = false;
          try {
            reloaded = sessionStorage.getItem('velix_status_reloaded') === '1';
            sessionStorage.setItem('velix_status_reloaded', '1');
          } catch {
            /* sem storage: tenta recarregar mesmo assim */
          }
          if (!reloaded) window.location.reload();
          else setState('error');
          return;
        }
        try {
          sessionStorage.removeItem('velix_status_reloaded');
        } catch {
          /* ignora */
        }
        setData(body);
        setState('ok');
        document.title = body.title;
      } catch {
        if (alive) setState((s) => (s === 'ok' ? 'ok' : 'error'));
      }
    }
    load();
    const t = setInterval(load, 60_000);
    const tick = setInterval(() => setNow(Date.now()), 10_000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(tick);
    };
  }, []);

  const overall = data ? OVERALL[data.overall] : null;
  const avg = data?.summary.uptime ?? null;

  return (
    <div className="relative min-h-screen overflow-hidden bg-slate-50 dark:bg-slate-950">
      {overall && <div className={`pointer-events-none absolute inset-x-0 top-0 h-80 bg-gradient-to-b ${overall.glow} to-transparent`} />}

      <div className="relative mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:pt-12">
        <header className="mb-10 flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="" className="h-8 w-8 dark:hidden" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-white.png" alt="" className="hidden h-8 w-8 dark:block" />
            <span className="truncate text-[15px] font-semibold tracking-tight text-slate-900 dark:text-white">{data?.title ?? 'Status'}</span>
          </div>
          {state === 'ok' && <StatusActions />}
        </header>

        {state === 'loading' && (
          <div className="space-y-4">
            <div className="h-40 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-900" />
            <div className="h-64 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-900" />
          </div>
        )}
        {(state === 'off' || state === 'error') && (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
            <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
              {state === 'off' ? 'Página de status indisponível' : 'Não foi possível carregar o status'}
            </h1>
            <p className="mt-1 text-sm text-slate-500">{state === 'off' ? 'Esta página não está publicada.' : 'Tente novamente em alguns instantes.'}</p>
          </div>
        )}

        {state === 'ok' && data && overall && (
          <>
            <section className="mb-8 flex flex-col items-center text-center">
              <span className={`mb-5 flex h-16 w-16 items-center justify-center rounded-full ${overall.ring}`}>
                <overall.icon className="h-8 w-8" />
              </span>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white sm:text-3xl">{overall.text}</h1>
              {data.description && <p className="mt-2 max-w-lg text-sm text-slate-500 dark:text-slate-400">{data.description}</p>}
              <span className="mt-3 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                </span>
                Atualizado {ago(data.updatedAt, now)}
              </span>
              <div className="mt-6 grid w-full max-w-md grid-cols-2 divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white/70 backdrop-blur dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900/70">
                <div className="px-4 py-3">
                  <p className="text-xl font-semibold tabular-nums text-slate-900 dark:text-white">{formatUptime(avg)}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">no ar nos últimos 90 dias</p>
                </div>
                <div className="px-4 py-3">
                  <p className="text-xl font-semibold tabular-nums text-slate-900 dark:text-white">
                    {data.summary.up}/{data.summary.total}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">serviços operando agora</p>
                </div>
              </div>
            </section>

            {data.items.length === 0 ? (
              <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                Nenhum serviço listado ainda.
              </p>
            ) : (
              <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:border-slate-800 dark:bg-slate-900 dark:shadow-none">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Serviços</h2>
                  <span className="text-xs text-slate-400">
                    Últimos <span className="sm:hidden">45</span>
                    <span className="hidden sm:inline">90</span> dias
                  </span>
                </div>
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.items.map((item) =>
                    item.kind === 'group' ? (
                      <GroupRow key={`g-${item.name}`} group={item} />
                    ) : (
                      <li key={`s-${item.name}-${item.host ?? ''}`} className="px-5 py-5">
                        <ServiceLine service={item} />
                      </li>
                    ),
                  )}
                </ul>
              </section>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />Sem falhas</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />Instabilidade</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-red-500" />Fora do ar</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-slate-200 dark:bg-slate-800" />Sem dados</span>
            </div>

            <footer className="mt-12 text-center text-xs text-slate-400">
              Verificado a cada minuto · Feito com <span className="font-medium text-slate-500 dark:text-slate-300">Velix</span>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

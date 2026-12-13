'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PanelDomainCard } from '@/components/PanelDomainCard';
import { GitAccountsCard } from '@/components/GitAccountsCard';
import { BackupCard } from '@/components/BackupCard';
import { BackupDestinationsCard } from '@/components/BackupDestinationsCard';
import { BackupRoutinesCard } from '@/components/BackupRoutinesCard';
import { JanitorCard } from '@/components/JanitorCard';
import { TimezoneCard } from '@/components/TimezoneCard';
import { UsersCard } from '@/components/UsersCard';
import { AlertsCard } from '@/components/AlertsCard';
import { AppInstallCard } from '@/components/AppInstall';
import { LicenseCard } from '@/components/LicenseCard';
import { PlanCard } from '@/components/PlanCard';
import { StatusPageCard } from '@/components/StatusPageCard';
import { NotificationPrefsCard } from '@/components/NotificationPrefsCard';
import { ApiTokensCard } from '@/components/ApiTokensCard';
import { AutoHealCard } from '@/components/AutoHealCard';
import { Alert } from '@/components/Alert';
import { TONE, type Tone } from '@/components/SettingsSection';
import { IconShield, IconUsers, IconHardDrive, IconGithub, IconBell, IconKey, IconChevronRight, IconChevronLeft, IconStatus, IconSettings, IconX, IconZap, IconLifebuoy, IconWrench } from '@/components/icons';

type TabKey = 'general' | 'autoheal' | 'users' | 'backup' | 'git' | 'license' | 'alerts' | 'status' | 'ai';
type Icon = React.ComponentType<{ className?: string }>;

interface Section {
  key: TabKey;
  label: string;
  description: string;
  icon: Icon;
  tone: Tone;
}

// Os grupos viram os blocos da lista no celular e as divisões das abas no computador.
const GROUPS: { label: string; items: Section[] }[] = [
  {
    label: 'Sistema',
    items: [
      { key: 'general', label: 'Geral', description: 'Domínio do painel, fuso horário e limpeza de disco', icon: IconSettings, tone: 'slate' },
      { key: 'backup', label: 'Backup', description: 'Cópias do painel e dos bancos, rotinas e destinos', icon: IconHardDrive, tone: 'emerald' },
      { key: 'autoheal', label: 'Auto-correção', description: 'O que o Velix conserta sozinho, janela de manutenção e o que ele fez', icon: IconWrench, tone: 'emerald' },
    ],
  },
  {
    label: 'Pessoas',
    items: [{ key: 'users', label: 'Equipe', description: 'Quem acessa o painel e o que cada um pode fazer', icon: IconUsers, tone: 'sky' }],
  },
  {
    label: 'Conexões',
    items: [
      { key: 'git', label: 'Integrações', description: 'Contas do GitHub, GitLab, Bitbucket e Codeberg', icon: IconGithub, tone: 'violet' },
      { key: 'alerts', label: 'Alertas', description: 'Notificações no celular, Discord, Telegram e webhook', icon: IconBell, tone: 'amber' },
      { key: 'ai', label: 'Assistentes de IA', description: 'Claude, Codex e Cursor operando o Velix pelo MCP', icon: IconZap, tone: 'indigo' },
      { key: 'status', label: 'Página de status', description: 'Página pública com a situação dos seus sites', icon: IconStatus, tone: 'rose' },
      { key: 'license', label: 'Plano e licença', description: 'Seu plano, o uso e o vínculo com o Velix Cloud', icon: IconKey, tone: 'indigo' },
    ],
  },
];
const SECTIONS = GROUPS.flatMap((g) => g.items);

/**
 * Configurações: no computador, abas no topo e o conteúdo na largura da
 * página (com teto); no celular, lista no estilo dos Ajustes do iPhone que
 * abre cada seção (com Voltar). A seção aberta mora em `?tab=` — outras telas
 * linkam direto (ex.: /settings?tab=alerts).
 *
 * Segurança fica fora de propósito: é uma página cheia (senha, sessões, 2FA),
 * só tem atalho aqui.
 */
export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsShell />
    </Suspense>
  );
}

function SettingsShell() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromQuery = searchParams.get('tab');
  // `tab` nulo = lista de seções no celular; no computador cai em Geral.
  const tab = SECTIONS.find((s) => s.key === fromQuery)?.key ?? null;
  const current = SECTIONS.find((s) => s.key === (tab ?? 'general'))!;
  // Se a seção foi aberta pela lista, "Voltar" desfaz o push; se veio de link direto, troca a URL.
  const pushedFromList = useRef(false);

  // Volta do fluxo "Conectar com GitHub" (github-app-callback.controller.ts) e
  // do "Conectar com Velix Cloud" (license-callback.controller.ts).
  const githubResult = searchParams.get('github');
  const cloudResult = searchParams.get('cloud');
  const resultMessage = searchParams.get('message');
  const [dismissed, setDismissed] = useState(false);

  function open(key: TabKey, fromList = false) {
    pushedFromList.current = fromList;
    if (fromList) router.push(`/settings?tab=${key}`, { scroll: true });
    else router.replace(`/settings?tab=${key}`, { scroll: false });
  }

  function back() {
    if (pushedFromList.current) router.back();
    else router.replace('/settings', { scroll: true });
  }

  function dismissResult(key: TabKey) {
    setDismissed(true);
    router.replace(`/settings?tab=${key}`, { scroll: false });
  }

  return (
    <div className="mx-auto w-full max-w-[76rem]">
      <div className={`mb-5 flex items-end justify-between gap-4 lg:mb-4 ${tab ? 'hidden lg:flex' : ''}`}>
        <div className="min-w-0">
          <h1 className="page-title text-2xl">Configurações</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Sistema, equipe e integrações deste Velix</p>
        </div>
        {/* Segurança e Suporte são páginas próprias: ficam como atalho, não como aba. */}
        <div className="hidden shrink-0 items-center gap-2 lg:flex">
        <Link
          href="/support"
          className="focus-ring flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-white py-1.5 pl-1.5 pr-2.5 text-[13px] font-medium text-slate-700 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-slate-300 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:shadow-none dark:hover:border-slate-700 dark:hover:text-white"
        >
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${TONE.indigo.soft}`}>
            <IconLifebuoy className="h-3.5 w-3.5" />
          </span>
          Suporte
          <IconChevronRight className="h-3.5 w-3.5 text-slate-400" />
        </Link>
        <Link
          href="/settings/security"
          className="focus-ring flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-white py-1.5 pl-1.5 pr-2.5 text-[13px] font-medium text-slate-700 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-slate-300 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:shadow-none dark:hover:border-slate-700 dark:hover:text-white"
        >
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${TONE.emerald.soft}`}>
            <IconShield className="h-3.5 w-3.5" />
          </span>
          Segurança e sessões
          <IconChevronRight className="h-3.5 w-3.5 text-slate-400" />
        </Link>
        </div>
      </div>

      <TopNav active={current.key} onSelect={(k) => open(k)} />

      {/* Celular sem seção aberta: lista estilo Ajustes. */}
      {!tab && <MobileList onSelect={(k) => open(k, true)} />}

      <div className={`min-w-0 ${tab ? '' : 'hidden lg:block'}`}>
        <button
          type="button"
          onClick={back}
          className="focus-ring -ml-1.5 mb-3 inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-sm font-medium text-indigo-600 transition hover:bg-indigo-500/10 dark:text-indigo-400 lg:hidden"
        >
          <IconChevronLeft className="h-4 w-4" />
          Configurações
        </button>

        <div className="mb-5 flex items-center gap-3">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${TONE[current.tone].solid} shadow-sm`}>
            <current.icon className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">{current.label}</h2>
            <p className="text-[13px] text-slate-500 dark:text-slate-400">{current.description}</p>
          </div>
        </div>

        <div key={current.key} className="settings-enter space-y-5">
          {current.key === 'git' && githubResult && !dismissed && (
            <ResultBanner ok={githubResult === 'success'} onDismiss={() => dismissResult('git')}>
              {githubResult === 'success' ? 'Conta do GitHub conectada com sucesso.' : (resultMessage ?? 'Falha ao conectar com o GitHub.')}
            </ResultBanner>
          )}
          {current.key === 'license' && cloudResult && !dismissed && (
            <ResultBanner ok={cloudResult === 'success'} onDismiss={() => dismissResult('license')}>
              {cloudResult === 'success' ? 'Instalação conectada ao Velix Cloud com sucesso.' : (resultMessage ?? 'Falha ao conectar com o Velix Cloud.')}
            </ResultBanner>
          )}

          {current.key === 'general' && (
            <>
              <PanelDomainCard />
              <TimezoneCard />
              <JanitorCard />
            </>
          )}
          {current.key === 'autoheal' && <AutoHealCard />}
          {current.key === 'users' && <UsersCard />}
          {current.key === 'backup' && (
            <>
              <BackupCard />
              <BackupRoutinesCard />
              <BackupDestinationsCard />
            </>
          )}
          {current.key === 'git' && <GitAccountsCard />}
          {current.key === 'license' && (
            <>
              <PlanCard />
              <LicenseCard />
            </>
          )}
          {current.key === 'status' && <StatusPageCard />}
          {current.key === 'ai' && <ApiTokensCard />}
          {current.key === 'alerts' && (
            <>
              <AppInstallCard />
              <NotificationPrefsCard />
              <AlertsCard />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Menu do computador: abas numa faixa só, grupos separados por um traço,
 * presa no topo ao rolar. Se não couber (notebook com a barra lateral do
 * painel aberta), rola na horizontal com um esmaecido na borda que esconde.
 */
function TopNav({ active, onSelect }: { active: TabKey; onSelect: (k: TabKey) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade((f) => (f.left === left && f.right === right ? f : { left, right }));
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // Aba aberta por link direto (ex.: ?tab=license) pode nascer fora da vista.
  useEffect(() => {
    scroller.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const mask =
    fade.left && fade.right
      ? '[mask-image:linear-gradient(to_right,transparent,#000_2.5rem,#000_calc(100%-2.5rem),transparent)]'
      : fade.left
        ? '[mask-image:linear-gradient(to_right,transparent,#000_2.5rem)]'
        : fade.right
          ? '[mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)]'
          : '';

  return (
    <nav
      aria-label="Seções de configurações"
      className="sticky top-14 z-[5] -mx-1 mb-6 hidden border-b border-slate-200 bg-slate-50/90 px-1 py-2.5 backdrop-blur supports-[backdrop-filter]:bg-slate-50/75 dark:border-slate-800 dark:bg-slate-950/90 dark:supports-[backdrop-filter]:bg-slate-950/75 lg:block"
    >
      <div ref={scroller} onScroll={measure} className={`no-scrollbar flex items-center gap-1 overflow-x-auto ${mask}`}>
        {GROUPS.map((g, i) => (
          <div key={g.label} role="group" aria-label={g.label} className="flex shrink-0 items-center gap-1">
            {i > 0 && <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-800" />}
            {g.items.map((s) => {
              const on = s.key === active;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => onSelect(s.key)}
                  aria-current={on ? 'page' : undefined}
                  title={s.description}
                  className={`focus-ring flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg pl-1.5 pr-3 text-[13px] transition ${
                    on
                      ? 'bg-white font-medium text-slate-900 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-slate-200 dark:bg-slate-900 dark:text-white dark:shadow-none dark:ring-slate-800'
                      : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition ${on ? TONE[s.tone].solid : TONE[s.tone].soft}`}>
                    <s.icon className="h-3.5 w-3.5" />
                  </span>
                  {s.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}

function MobileRow({ icon: Icon, tone, label, description }: { icon: Icon; tone: Tone; label: string; description: string }) {
  return (
    <>
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] ${TONE[tone].solid}`}>
        <Icon className="h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium text-slate-900 dark:text-slate-100">{label}</span>
        <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{description}</span>
      </span>
      <IconChevronRight className="h-4 w-4 shrink-0 text-slate-300 dark:text-slate-600" />
    </>
  );
}

const MOBILE_ROW = 'flex w-full items-center gap-3 px-4 py-3 text-left transition active:bg-slate-100 dark:active:bg-slate-800/60';

function MobileList({ onSelect }: { onSelect: (k: TabKey) => void }) {
  return (
    <div className="space-y-6 lg:hidden">
      {GROUPS.map((g) => (
        <div key={g.label}>
          <p className="section-label mb-2 px-1">{g.label}</p>
          <div className="settings-card divide-y divide-slate-100 dark:divide-slate-800">
            {g.items.map((s) => (
              <button key={s.key} type="button" onClick={() => onSelect(s.key)} className={MOBILE_ROW}>
                <MobileRow icon={s.icon} tone={s.tone} label={s.label} description={s.description} />
              </button>
            ))}
            {g.label === 'Pessoas' && (
              <Link href="/settings/security" className={MOBILE_ROW}>
                <MobileRow icon={IconShield} tone="emerald" label="Segurança e sessões" description="Senha, verificação em duas etapas e sessões" />
              </Link>
            )}
          </div>
        </div>
      ))}
      <div>
        <p className="section-label mb-2 px-1">Ajuda</p>
        <div className="settings-card">
          <Link href="/support" className={MOBILE_ROW}>
            <MobileRow icon={IconLifebuoy} tone="indigo" label="Suporte" description="Abrir chamado e falar com a equipe do Velix" />
          </Link>
        </div>
      </div>
    </div>
  );
}

function ResultBanner({ ok, onDismiss, children }: { ok: boolean; onDismiss: () => void; children: React.ReactNode }) {
  return (
    <div className="relative">
      <Alert variant={ok ? 'success' : 'error'}>{children}</Alert>
      <button onClick={onDismiss} aria-label="Dispensar" className="icon-btn absolute right-1.5 top-1.5 p-1.5 text-current opacity-60 hover:opacity-100">
        <IconX className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

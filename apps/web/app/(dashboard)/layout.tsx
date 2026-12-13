'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { apiFetch, getToken, setUser as persistUser, type StoredUser } from '@/lib/api';
import { setPanelTimeZone } from '@/lib/time';
import { Sidebar } from '@/components/Sidebar';
import { ThemeToggle } from '@/components/ThemeToggle';
import { MobileHeader } from '@/components/navigation/MobileHeader';
import { MobileBottomNav } from '@/components/navigation/MobileBottomNav';
import { UpdatingScreen } from '@/components/UpdatingScreen';
import { UpdateBanner } from '@/components/UpdateBanner';
import { PanelAwayBanner } from '@/components/PanelAwayBanner';
import { PlanBanner } from '@/components/PlanBanner';
import { PlanLimitDialog } from '@/components/PlanLimitDialog';
import { DeployToast } from '@/components/DeployToast';
import { CommandPalette, openCommandPalette } from '@/components/CommandPalette';
import { PwaBoot } from '@/components/AppInstall';
import { IconPanelLeft, IconSearch } from '@/components/icons';
import { useSidebarCollapsed } from '@/lib/useSidebarCollapsed';
import { SelfUpdateProvider, useSelfUpdate } from '@/lib/useSelfUpdate';

const PAGE_TITLES: Record<string, string> = {
  dashboard: 'Visão geral',
  servers: 'Servidores',
  cluster: 'Cluster',
  settings: 'Configurações',
  databases: 'Banco de dados',
  library: 'Loja de Aplicativos',
  projects: 'Projetos',
  updates: 'Atualizações',
  activity: 'Histórico',
  perfil: 'Perfil',
  domains: 'Domínios',
  security: 'Segurança',
  support: 'Suporte',
};

function pageTitleFor(pathname: string | null) {
  const segment = pathname?.split('/').filter(Boolean)[0];
  return (segment && PAGE_TITLES[segment]) ?? 'Velix';
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [checked, setChecked] = useState(false);
  const [user, setUser] = useState<StoredUser | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function validateSession() {
      if (!getToken()) {
        router.replace(`/login?next=${encodeURIComponent(pathname || '/dashboard')}`);
        return;
      }
      try {
        // Valida de verdade contra o backend (não só "existe um token no
        // localStorage") — pega token adulterado, sessão revogada em outro
        // lugar, ou usuário removido. apiFetch já cuida do redirect com
        // `next` preservado se der 401.
        const [me, tz] = await Promise.all([
          apiFetch<StoredUser>('/auth/me'),
          apiFetch<{ timeZone: string }>('/settings/timezone').catch(() => null),
        ]);
        if (cancelled) return;
        if (tz?.timeZone) setPanelTimeZone(tz.timeZone);
        persistUser(me);
        setUser(me);
        setChecked(true);
      } catch {
        // apiFetch já redirecionou em caso de 401; outros erros (rede,
        // timeout) não devem prender o usuário numa tela em branco pra sempre.
        if (!cancelled) router.replace(`/login?next=${encodeURIComponent(pathname || '/dashboard')}`);
      }
    }

    validateSession();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  if (!checked) return null;

  return (
    <SelfUpdateProvider>
      <DashboardShell pathname={pathname}>
        {children}
      </DashboardShell>
    </SelfUpdateProvider>
  );
}

/** Separado do layout porque precisa estar dentro do provider pra enxergar o
 * estado da atualização — um componente não consegue consumir um contexto que
 * ele mesmo monta. */
function DashboardShell({
  pathname,
  children,
}: {
  pathname: string | null;
  children: React.ReactNode;
}) {
  const selfUpdate = useSelfUpdate();
  const sidebar = useSidebarCollapsed();

  return (
    <div className="flex">
      <Sidebar collapsed={sidebar.collapsed} />
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-10 hidden h-14 items-center justify-between border-b border-slate-200 bg-white px-5 dark:border-slate-800 dark:bg-slate-950 md:flex md:px-8">
          <div className="flex min-w-0 items-center gap-2">
            <button
              onClick={sidebar.toggle}
              title={sidebar.collapsed ? 'Mostrar menu (⌘B)' : 'Esconder menu (⌘B)'}
              aria-label={sidebar.collapsed ? 'Mostrar menu' : 'Esconder menu'}
              className="-ml-2 rounded-md p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <IconPanelLeft className="h-[18px] w-[18px]" />
            </button>
            <span className="h-4 w-px bg-slate-200 dark:bg-slate-800" />
            <h1 className="truncate text-[13px] font-medium text-slate-900 dark:text-slate-100">{pageTitleFor(pathname)}</h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={openCommandPalette}
              className="flex h-8 w-64 items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-400 transition hover:border-slate-300 hover:text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 dark:hover:text-slate-300"
            >
              <IconSearch className="h-3.5 w-3.5" />
              <span className="flex-1 text-left">Buscar...</span>
              <kbd className="rounded border border-slate-200 bg-white px-1.5 py-px font-sans text-[10px] dark:border-slate-700 dark:bg-slate-800">⌘K</kbd>
            </button>
            <ThemeToggle />
          </div>
        </header>
        <MobileHeader />
        <main className="mx-auto w-full max-w-[1920px] px-4 pb-28 pt-4 sm:px-6 md:px-8 md:pb-10 md:pt-7">
          <PanelAwayBanner />
          <UpdateBanner />
          <PlanBanner />
          {children}
        </main>
      </div>

      <MobileBottomNav />
      <DeployToast />
      <PlanLimitDialog />
      <CommandPalette />
      <PwaBoot />

      {/* Fora do <main>: a atualização derruba o painel inteiro, então a tela
          cobre qualquer página em que o usuário estiver. */}
      {selfUpdate.active && (
        <UpdatingScreen fromVersion={selfUpdate.status?.fromVersion ?? '—'} onDismiss={selfUpdate.dismiss} />
      )}
    </div>
  );
}

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { getUser, type StoredUser } from '@/lib/api';
import { useEffect, useState } from 'react';
import { IconBell, IconUser, IconSearch, IconLifebuoy } from '../icons';
import { useSupportUnread } from '@/lib/support';
import { openCommandPalette } from '../CommandPalette';
import { PROFILE_UPDATED_EVENT } from '../EditProfileModal';

const PAGE_TITLES: Record<string, string> = {
  dashboard: 'Visão geral',
  servers: 'Servidores',
  cluster: 'Cluster',
  projects: 'Projetos',
  settings: 'Configurações',
  databases: 'Bancos de dados',
  library: 'Loja de apps',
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

export function MobileHeader() {
  const pathname = usePathname();
  const supportUnread = useSupportUnread();
  const [user, setUser] = useState<StoredUser | null>(null);
  useEffect(() => {
    setUser(getUser());
    const onUpdate = (e: Event) => setUser((e as CustomEvent<StoredUser>).detail);
    window.addEventListener(PROFILE_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(PROFILE_UPDATED_EVENT, onUpdate);
  }, []);

  // o Perfil tem o próprio cabeçalho (como o do wcam): sem a barra de cima repetida
  if (pathname?.startsWith('/perfil')) return null;

  return (
    // A área da barra de status do iPhone (safe-area) fica POR CIMA da faixa
    // de 56px — antes as duas dividiam os mesmos 56px e o título vazava por
    // baixo da linha do cabeçalho.
    <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 pt-[env(safe-area-inset-top)] backdrop-blur-md dark:border-slate-800 dark:bg-slate-950/90 md:hidden">
      <div className="flex h-14 items-center justify-between px-4">
      <div className="flex min-w-0 items-center gap-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="" className="h-7 w-7 dark:hidden" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-white.png" alt="" className="hidden h-7 w-7 dark:block" />
        <span className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">{pageTitleFor(pathname)}</span>
      </div>

      <div className="flex items-center gap-1">
        <button
          onClick={openCommandPalette}
          aria-label="Buscar"
          className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <IconSearch className="h-[18px] w-[18px]" aria-hidden />
        </button>
        {/* Só aparece com resposta nova do suporte — o caminho de sempre é Perfil → Suporte. */}
        {supportUnread > 0 && (
          <Link
            href="/support"
            aria-label={`Suporte: ${supportUnread} resposta(s) nova(s)`}
            className="relative flex h-10 w-10 items-center justify-center rounded-lg text-indigo-600 transition hover:bg-slate-100 dark:text-indigo-400 dark:hover:bg-slate-800"
          >
            <IconLifebuoy className="h-[18px] w-[18px]" />
            <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 text-[9px] font-bold text-white ring-2 ring-white dark:ring-slate-950">
              {supportUnread > 9 ? '9+' : supportUnread}
            </span>
          </Link>
        )}
        <Link
          href="/activity"
          aria-label="Histórico e alertas"
          className="relative flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <IconBell className="h-[18px] w-[18px]" aria-hidden />
        </Link>
        <Link
          href="/perfil"
          aria-label="Perfil"
          className="flex h-9 w-9 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          {user ? (
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-indigo-700 text-xs font-semibold text-white">
              {user.name.charAt(0).toUpperCase()}
            </span>
          ) : (
            <IconUser className="h-[18px] w-[18px]" aria-hidden />
          )}
        </Link>
      </div>
      </div>
    </header>
  );
}

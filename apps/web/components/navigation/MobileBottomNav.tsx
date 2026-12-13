'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useRef } from 'react';
import { isNativeApp } from '@/lib/nativeApp';
import { useUpdateStatus } from '@/lib/useUpdateStatus';
import { useSupportUnread } from '@/lib/support';
import { IconDashboard, IconServer, IconLayoutGrid, IconDatabase, IconUser } from '../icons';

const ITEMS = [
  { href: '/dashboard', label: 'Início', icon: IconDashboard },
  { href: '/servers', label: 'Servidores', icon: IconServer },
  { href: '/projects', label: 'Projetos', icon: IconLayoutGrid },
  { href: '/databases', label: 'Bancos', icon: IconDatabase },
] as const;

export function MobileBottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const lastTap = useRef(0);
  const updateStatus = useUpdateStatus();
  const supportUnread = useSupportUnread();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-20 flex border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] dark:border-slate-800 dark:bg-slate-950 md:hidden"
      aria-label="Navegação principal"
    >
      {ITEMS.map((item) => {
        const active = pathname?.startsWith(item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={`relative flex flex-1 flex-col items-center gap-1 pb-2 pt-2.5 text-[11px] font-medium transition active:scale-95 ${
              active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {active && <span aria-hidden className="absolute inset-x-6 top-0 h-0.5 rounded-b-full bg-indigo-500" />}
            <span className="relative">
              <Icon className="h-5 w-5" aria-hidden />
            </span>
            {item.label}
          </Link>
        );
      })}
      <Link
        href="/perfil"
        onClick={(e) => {
          // no app, dois toques na aba Perfil abrem a troca de servidor
          const now = Date.now();
          if (now - lastTap.current < 400 && isNativeApp()) {
            e.preventDefault();
            if (pathname?.startsWith('/perfil')) window.dispatchEvent(new Event('velix-trocar-servidor'));
            else router.push('/perfil?trocarServidor=1');
          }
          lastTap.current = now;
        }}
        aria-current={pathname?.startsWith('/perfil') ? 'page' : undefined}
        className={`relative flex flex-1 flex-col items-center gap-1 pb-2 pt-2.5 text-[11px] font-medium transition active:scale-95 ${
          pathname?.startsWith('/perfil') ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400'
        }`}
      >
        {pathname?.startsWith('/perfil') && <span aria-hidden className="absolute inset-x-6 top-0 h-0.5 rounded-b-full bg-indigo-500" />}
        <span className="relative">
          <IconUser className="h-5 w-5" aria-hidden />
          {supportUnread > 0 ? (
            <span aria-hidden className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-indigo-500 ring-2 ring-white dark:ring-slate-950" />
          ) : (
            updateStatus?.updateAvailable && <span aria-hidden className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-amber-500" />
          )}
        </span>
        Perfil
      </Link>
    </nav>
  );
}

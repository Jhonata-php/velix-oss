'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { clearToken, getUser, type StoredUser } from '@/lib/api';
import { postToNative } from '@/lib/nativeApp';
import { DOCS_URL } from '@/lib/docs';
import { useUpdateStatus } from '@/lib/useUpdateStatus';
import { useSupportUnread } from '@/lib/support';
import { MobilePairingModal } from './MobilePairingModal';
import { ChangePasswordModal } from './ChangePasswordModal';
import { EditProfileModal, PROFILE_UPDATED_EVENT } from './EditProfileModal';
import {
  IconDashboard,
  IconServer,
  IconSettings,
  IconLogout,
  IconStore,
  IconLayoutGrid,
  IconDownload,
  IconDatabase,
  IconDevice,
  IconShield,
  IconGlobe,
  IconLock,
  IconClock,
  IconChevronUp,
  IconUser,
  IconLayers,
  IconFileText,
  IconLifebuoy,
} from './icons';

const NAV = [
  { href: '/dashboard', label: 'Visão geral', icon: IconDashboard },
  { href: '/servers', label: 'Servidores', icon: IconServer },
  { href: '/cluster', label: 'Cluster', icon: IconLayers },
  { href: '/projects', label: 'Projetos', icon: IconLayoutGrid },
  { href: '/databases', label: 'Bancos de dados', icon: IconDatabase },
  { href: '/library', label: 'Loja de apps', icon: IconStore },
  { href: '/domains', label: 'Domínios', icon: IconGlobe },
  { href: '/security', label: 'Segurança', icon: IconShield },
] as const;

const NAV_BOTTOM = [
  { href: '/activity', label: 'Histórico', icon: IconClock },
  { href: '/support', label: 'Suporte', icon: IconLifebuoy },
  { href: '/updates', label: 'Atualizações', icon: IconDownload },
  { href: '/settings', label: 'Configurações', icon: IconSettings },
] as const;

function roleLabel(role: string) {
  if (role === 'admin') return 'Administrador';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function useLoggedUser() {
  const [user, setUserState] = useState<StoredUser | null>(null);
  useEffect(() => {
    setUserState(getUser());
    const onUpdate = (e: Event) => setUserState((e as CustomEvent<StoredUser>).detail);
    window.addEventListener(PROFILE_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(PROFILE_UPDATED_EVENT, onUpdate);
  }, []);
  return user;
}

function NavItem({
  href,
  label,
  icon: Icon,
  active,
  badge,
  collapsed,
}: {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  badge?: React.ReactNode;
  collapsed?: boolean;
}) {
  return (
    <Link
      href={href}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      aria-current={active ? 'page' : undefined}
      className={`relative flex items-center gap-2.5 rounded-md py-[7px] text-[13px] font-medium transition-colors ${collapsed ? 'justify-center px-0' : 'px-2.5'} ${
        active
          ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
          : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
      }`}
    >
      <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-indigo-600 dark:text-indigo-400' : ''}`} />
      {!collapsed && <span className="truncate">{label}</span>}
      {!collapsed && badge}
      {collapsed && badge && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-indigo-500" />}
    </Link>
  );
}

/**
 * Barra lateral fixa no estilo de painéis como o EasyPanel: só a navegação,
 * com nome (não só ícone). Projetos ficam na tela de Projetos e na visão
 * geral, não aqui. Recolhido = só ícones (o botão fica no topo da página).
 */
export function Sidebar({ collapsed = false }: { collapsed?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [showPairing, setShowPairing] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const user = useLoggedUser();
  const updateStatus = useUpdateStatus();
  const updateAvailable = !!updateStatus?.updateAvailable;
  const supportUnread = useSupportUnread();

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const isActive = (href: string) => (href === '/dashboard' ? pathname === href : pathname?.startsWith(href));

  return (
    <aside className={`sticky top-0 z-20 hidden h-screen shrink-0 flex-col transition-[width] duration-200 ${collapsed ? 'w-[60px]' : 'w-60'} border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0f0f11] md:flex`}>
      <Link
        href="/dashboard"
        className={`flex h-14 shrink-0 items-center gap-2.5 border-b border-slate-200 dark:border-slate-800 ${collapsed ? 'justify-center px-0' : 'px-4'}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="" className="h-7 w-7 dark:hidden" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-white.png" alt="" className="hidden h-7 w-7 dark:block" />
        {!collapsed && <span className="text-[15px] font-semibold tracking-tight text-slate-900 dark:text-white">Velix</span>}
      </Link>

      <div className={`flex min-h-0 flex-1 flex-col overflow-y-auto py-3 ${collapsed ? 'px-2' : 'px-2.5'}`}>
        <nav className="space-y-0.5">
          {NAV.map((l) => (
            <NavItem key={l.href} {...l} collapsed={collapsed} active={!!isActive(l.href)} />
          ))}
        </nav>

        <nav className="mt-auto space-y-0.5 pt-6">
          {NAV_BOTTOM.map((l) => (
            <NavItem
              key={l.href}
              {...l}
              collapsed={collapsed}
              active={!!isActive(l.href)}
              badge={
                l.href === '/updates' && updateAvailable ? (
                  <span className="ml-auto rounded bg-indigo-600 px-1.5 py-px text-[10px] font-semibold text-white">nova</span>
                ) : l.href === '/support' && supportUnread > 0 ? (
                  <span className="ml-auto min-w-[18px] rounded-full bg-indigo-600 px-1.5 py-px text-center text-[10px] font-semibold tabular-nums text-white" aria-label={`${supportUnread} resposta(s) nova(s)`}>
                    {supportUnread > 99 ? '99+' : supportUnread}
                  </span>
                ) : undefined
              }
            />
          ))}
        </nav>
      </div>

      {user && (
        <div ref={menuRef} className={`relative shrink-0 border-t border-slate-200 ${collapsed ? 'p-2' : 'p-2.5'} dark:border-slate-800`}>
          {menuOpen && (
            <div className={`absolute bottom-full z-30 mb-1 overflow-hidden ${collapsed ? 'left-2 w-48' : 'left-2.5 right-2.5'} rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900`}>
              {[
                { icon: IconShield, label: 'Segurança', onClick: () => router.push('/settings/security') },
                { icon: IconUser, label: 'Editar perfil', onClick: () => setShowProfile(true) },
                { icon: IconLock, label: 'Trocar senha', onClick: () => setShowChangePassword(true) },
                { icon: IconDevice, label: 'App móvel', onClick: () => setShowPairing(true) },
                { icon: IconFileText, label: 'Documentação', onClick: () => window.open(DOCS_URL, '_blank', 'noopener') },
                {
                  icon: IconLogout,
                  label: 'Sair',
                  onClick: () => {
                    clearToken();
                    postToNative({ type: 'logout' });
                    router.push('/login');
                  },
                },
              ].map((item) => (
                <button
                  key={item.label}
                  onClick={() => {
                    setMenuOpen(false);
                    item.onClick();
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <item.icon className="h-4 w-4" />
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <button
            onClick={() => setMenuOpen((v) => !v)}
            title={collapsed ? user.name : undefined}
            className={`flex w-full items-center gap-2.5 rounded-md p-1.5 text-left ${collapsed ? 'justify-center' : ''} transition-colors hover:bg-slate-100 dark:hover:bg-slate-800/60`}
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-semibold text-white">
              {user.name.charAt(0).toUpperCase()}
            </span>
            {!collapsed && (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-slate-800 dark:text-slate-100">{user.name}</span>
                  <span className="block truncate text-[11px] text-slate-400">{roleLabel(user.role)}</span>
                </span>
                <IconChevronUp className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${menuOpen ? '' : 'rotate-180'}`} />
              </>
            )}
          </button>
        </div>
      )}
      {showPairing && <MobilePairingModal onClose={() => setShowPairing(false)} />}
      {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}
      {showProfile && <EditProfileModal onClose={() => setShowProfile(false)} />}
    </aside>
  );
}

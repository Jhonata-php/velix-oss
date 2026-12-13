'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { clearToken, getUser, type StoredUser } from '@/lib/api';
import { isNativeApp, postToNative } from '@/lib/nativeApp';
import { useUpdateStatus } from '@/lib/useUpdateStatus';
import { useSupportUnread } from '@/lib/support';
import { DOCS_URL } from '@/lib/docs';
import { AppInstallCard } from '@/components/AppInstall';
import { ChangePasswordModal } from '@/components/ChangePasswordModal';
import { Inicial, ServidoresModal } from '@/components/ContasModal';
import { EditProfileModal, PROFILE_UPDATED_EVENT } from '@/components/EditProfileModal';
import { MobilePairingModal } from '@/components/MobilePairingModal';
import {
  IconBell,
  IconChevronRight,
  IconClock,
  IconDevice,
  IconDownload,
  IconFileText,
  IconGlobe,
  IconLayers,
  IconLock,
  IconLogout,
  IconSettings,
  IconShield,
  IconStore,
  IconUser,
  IconLifebuoy,
} from '@/components/icons';

const roleLabel = (r: string) => (r === 'admin' ? 'Administrador' : r === 'operator' ? 'Operador' : r === 'viewer' ? 'Leitura' : r.charAt(0).toUpperCase() + r.slice(1));
const BRAND = 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400';

function Secao({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="section-label mb-2 px-1">{titulo}</h2>
      <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">{children}</div>
    </section>
  );
}

function Linha({ icone: Icone, titulo, dica, onClick, href, badge }: { icone: React.ComponentType<{ className?: string }>; titulo: string; dica?: string; onClick?: () => void; href?: string; badge?: boolean }) {
  const miolo = (
    <>
      <span className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${BRAND}`}>
        <Icone className="h-[18px] w-[18px]" />
        {badge && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-slate-900" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium text-slate-800 dark:text-slate-100">{titulo}</span>
        {dica && <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{dica}</span>}
      </span>
      <IconChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
    </>
  );
  const cls = 'flex w-full items-center gap-3 px-4 py-3.5 text-left transition active:bg-slate-50 dark:active:bg-white/5';
  if (href?.startsWith('http'))
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cls}>
        {miolo}
      </a>
    );
  if (href)
    return (
      <Link href={href} className={cls}>
        {miolo}
      </Link>
    );
  return (
    <button type="button" onClick={onClick} className={cls}>
      {miolo}
    </button>
  );
}

type Modal = 'perfil' | 'senha' | 'servidores' | 'parear' | null;

export default function PerfilPage() {
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const updateAvailable = !!useUpdateStatus()?.updateAvailable;
  const supportUnread = useSupportUnread();
  const [user, setUser] = useState<StoredUser | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [montado, setMontado] = useState(false);
  const [native, setNative] = useState(false);

  useEffect(() => {
    setUser(getUser());
    setNative(isNativeApp());
    setMontado(true);
    if (new URLSearchParams(window.location.search).get('trocarServidor') === '1' && isNativeApp()) {
      setModal('servidores');
      window.history.replaceState(null, '', '/perfil');
    }
    const onUpdate = (e: Event) => setUser((e as CustomEvent<StoredUser>).detail);
    const abrirServidores = () => setModal('servidores');
    window.addEventListener(PROFILE_UPDATED_EVENT, onUpdate);
    window.addEventListener('velix-trocar-servidor', abrirServidores);
    return () => {
      window.removeEventListener(PROFILE_UPDATED_EVENT, onUpdate);
      window.removeEventListener('velix-trocar-servidor', abrirServidores);
    };
  }, []);

  return (
    <div className="relative mx-auto max-w-lg space-y-6 pt-[env(safe-area-inset-top)] md:pt-0">
      <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-72 bg-gradient-to-b from-indigo-500/20 to-transparent md:hidden" />
      {/* cabeçalho: faixa colorida + avatar */}
      <div className="card overflow-hidden">
        <div className="relative h-20 bg-gradient-to-br from-indigo-400 to-violet-600">
          <div aria-hidden className="absolute inset-0 opacity-20" style={{ backgroundImage: 'radial-gradient(#fff 1px, transparent 1px)', backgroundSize: '16px 16px' }} />
        </div>
        <div className="relative z-10 -mt-10 flex flex-col items-center px-5 pb-5 text-center">
          <button type="button" onClick={() => setModal('perfil')} aria-label="Editar perfil" className="relative">
            <span className="block rounded-full bg-white p-1 shadow-lg dark:bg-slate-900">
              <Inicial nome={user?.name ?? ' '} className="h-20 w-20 text-3xl" />
            </span>
            <span className="absolute bottom-0.5 right-0.5 flex h-7 w-7 items-center justify-center rounded-full bg-indigo-500 text-white shadow ring-2 ring-white dark:ring-slate-900">
              <IconUser className="h-3.5 w-3.5" />
            </span>
          </button>
          <div className="mt-3 text-lg font-bold text-slate-900 dark:text-white">{user?.name}</div>
          <div className="text-sm text-slate-500 dark:text-slate-400">{user?.email}</div>
          {user && <span className="mt-2 rounded-full bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-400">{roleLabel(user.role)}</span>}
          {native && (
          <button
            type="button"
            onClick={() => setModal('servidores')}
            className="mt-3 flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 py-1.5 pl-3 pr-2 text-sm font-medium text-slate-700 transition active:scale-95 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200"
          >
            Trocar de servidor
            <IconChevronRight className="h-4 w-4 rotate-90 text-slate-400" />
          </button>
          )}
        </div>
      </div>

      <Secao titulo="Conta">
        <Linha icone={IconUser} titulo="Editar perfil" dica="Nome e e-mail de login" onClick={() => setModal('perfil')} />
        <Linha icone={IconLock} titulo="Trocar senha" dica="Os outros aparelhos saem da conta" onClick={() => setModal('senha')} />
        <Linha icone={IconShield} titulo="Segurança e sessões" dica="Duas etapas e aparelhos conectados" href="/settings/security" />
        <Linha icone={IconBell} titulo="Notificações" dica="Quais avisos você recebe" href="/settings?tab=alerts" />
      </Secao>

      <Secao titulo="Painel">
        <Linha icone={IconLayers} titulo="Cluster" dica="Servidores em alta disponibilidade" href="/cluster" />
        <Linha icone={IconStore} titulo="Loja de apps" dica="Instale aplicativos com um toque" href="/library" />
        <Linha icone={IconDownload} titulo="Atualizações" dica={updateAvailable ? 'Há uma versão nova disponível' : 'Versão do painel'} href="/updates" badge={updateAvailable} />
        <Linha icone={IconClock} titulo="Histórico" dica="Deploys, alertas e ações" href="/activity" />
        <Linha icone={IconGlobe} titulo="Domínios" dica="Adicionar, verificar e remover" href="/domains" />
        <Linha icone={IconShield} titulo="Firewall e acessos" dica="Bloquear IPs e ver o globo de visitas" href="/security" />
        <Linha icone={IconSettings} titulo="Ajustes" dica="Domínio, backups e integrações" href="/settings" />
      </Secao>

      <Secao titulo={native ? 'Ajuda' : 'Celular e ajuda'}>
        <Linha
          icone={IconLifebuoy}
          titulo="Suporte"
          dica={supportUnread > 0 ? (supportUnread === 1 ? 'O suporte respondeu' : `${supportUnread} respostas novas`) : 'Fale com a equipe do Velix'}
          href="/support"
          badge={supportUnread > 0}
        />
        {!native && (
          <Linha icone={IconDevice} titulo="Conectar o app do celular" dica="Leia um QR code no app" onClick={() => setModal('parear')} />
        )}
        <Linha icone={IconFileText} titulo="Documentação" dica="Guias e perguntas frequentes" href={DOCS_URL} />
      </Secao>

      {montado && !native && <AppInstallCard compact />}

      <section>
        <h2 className="section-label mb-2 px-1">Aparência</h2>
        <div className="card grid grid-cols-3 gap-1 p-1">
          {(
            [
              ['light', 'Claro'],
              ['dark', 'Escuro'],
              ['system', 'Automático'],
            ] as const
          ).map(([k, r]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTheme(k)}
              className={`rounded-lg py-2.5 text-sm font-medium transition ${montado && (theme ?? 'system') === k ? 'bg-indigo-500 text-white shadow' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5'}`}
            >
              {r}
            </button>
          ))}
        </div>
      </section>

      {native && (
        <button type="button" className="btn-secondary flex w-full items-center justify-center gap-2 px-4 py-3.5 text-sm" onClick={() => setModal('servidores')}>
          <IconDevice className="h-4 w-4" />
          Trocar de servidor
        </button>
      )}
      <button
        type="button"
        className="btn-danger !mt-3 flex w-full items-center justify-center gap-2 px-4 py-3.5 text-sm"
        onClick={() => {
          clearToken();
          postToNative({ type: 'logout' });
          router.replace('/login');
        }}
      >
        <IconLogout className="h-4 w-4" />
        Sair
      </button>
      <p className="pb-2 text-center text-xs text-slate-400">Velix</p>

      {modal === 'perfil' && <EditProfileModal onClose={() => setModal(null)} />}
      {modal === 'senha' && <ChangePasswordModal onClose={() => setModal(null)} />}
      {modal === 'parear' && <MobilePairingModal onClose={() => setModal(null)} />}
      {modal === 'servidores' && <ServidoresModal onClose={() => setModal(null)} />}
    </div>
  );
}

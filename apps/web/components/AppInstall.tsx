'use client';

import { useEffect, useState } from 'react';
import { isNativeApp, useNativeNotificationStatus } from '@/lib/nativeApp';
import { registerServiceWorker, pushSupported, isIos, isStandalone, currentSubscription, enablePush, disablePush, sendTestPush } from '@/lib/pwa';
import { IconBell, IconDownload, IconCheckCircle, IconDevice } from './icons';
import { SettingsSection } from './SettingsSection';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: InstallEvent | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Montado uma vez no layout: registra o service worker e guarda o convite
 * de instalação do Android/Chrome pra o botão "Instalar app" usar depois. */
export function PwaBoot() {
  useEffect(() => {
    registerServiceWorker();
    const onPrompt = (e: Event) => {
      e.preventDefault();
      deferred = e as InstallEvent;
      notify();
    };
    const onInstalled = () => {
      deferred = null;
      notify();
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);
  return null;
}

export function usePwa() {
  const [, force] = useState(0);
  const [standalone, setStandalone] = useState(false);
  const [push, setPush] = useState<'unknown' | 'on' | 'off' | 'denied' | 'unsupported'>('unknown');

  async function refreshPush() {
    if (!pushSupported()) return setPush('unsupported');
    if (Notification.permission === 'denied') return setPush('denied');
    setPush((await currentSubscription()) ? 'on' : 'off');
  }

  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    setStandalone(isStandalone());
    refreshPush();
    return () => {
      listeners.delete(l);
    };
  }, []);

  return {
    standalone,
    canInstall: !!deferred,
    ios: typeof navigator !== 'undefined' && isIos(),
    push,
    async install() {
      if (!deferred) return false;
      await deferred.prompt();
      const { outcome } = await deferred.userChoice;
      deferred = null;
      notify();
      return outcome === 'accepted';
    },
    async enablePush() {
      const r = await enablePush();
      await refreshPush();
      return r;
    },
    async disablePush() {
      await disablePush();
      await refreshPush();
    },
    test: sendTestPush,
  };
}

/** Cartão "App e notificações" (Configurações e menu do celular). */
export function AppInstallCard({ compact = false }: { compact?: boolean }) {
  const [native, setNative] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setNative(isNativeApp());
    setMounted(true);
  }, []);
  if (!mounted) return null; // evita piscar o convite de instalar dentro do app
  if (native) return compact ? null : <NativeNotificationsCard />;
  return <BrowserInstallCard compact={compact} />;
}

function BrowserInstallCard({ compact }: { compact: boolean }) {
  const pwa = usePwa();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function togglePush() {
    setBusy(true);
    setMsg(null);
    try {
      if (pwa.push === 'on') {
        await pwa.disablePush();
        setMsg('Notificações desligadas neste aparelho.');
      } else {
        const r = await pwa.enablePush();
        if (r === 'enabled') {
          await pwa.test().catch(() => undefined);
          setMsg('Pronto! Mandamos uma notificação de teste.');
        } else if (r === 'denied') setMsg('Permissão negada — libere as notificações do site nas configurações do navegador.');
        else setMsg(pwa.ios && !pwa.standalone ? 'No iPhone, instale o app na Tela de Início primeiro (veja abaixo).' : 'Este navegador não suporta notificações.');
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Não foi possível alterar as notificações.');
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <>
      <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
          <IconDownload className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Instalar o app</p>
          <p className="text-xs text-slate-500">
            {pwa.standalone ? 'Você já está usando o app instalado.' : pwa.ios ? 'No Safari: toque em Compartilhar → “Adicionar à Tela de Início”.' : 'Ícone na tela inicial, abre em tela cheia.'}
          </p>
        </div>
        {pwa.standalone ? (
          <IconCheckCircle className="h-5 w-5 shrink-0 text-emerald-500" />
        ) : pwa.canInstall ? (
          <button onClick={() => pwa.install()} className="btn-primary shrink-0 px-3 py-2 text-sm">
            Instalar
          </button>
        ) : null}
      </div>

      <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
          <IconBell className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Notificações neste aparelho</p>
          <p className="text-xs text-slate-500">
            {pwa.push === 'on'
              ? 'Ligadas — servidor ou site fora do ar, replicação e backups.'
              : pwa.push === 'denied'
                ? 'Bloqueadas no navegador.'
                : pwa.push === 'unsupported'
                  ? pwa.ios ? 'Instale o app na Tela de Início para ativar.' : 'Este navegador não suporta.'
                  : 'Servidor ou site fora do ar, replicação e backups.'}
          </p>
        </div>
        {pwa.push !== 'unsupported' && pwa.push !== 'unknown' && (
          <button
            onClick={togglePush}
            disabled={busy || pwa.push === 'denied'}
            className={`shrink-0 px-3 py-2 text-sm ${pwa.push === 'on' ? 'btn-secondary' : 'btn-primary'}`}
          >
            {busy ? '...' : pwa.push === 'on' ? 'Desligar' : 'Ativar'}
          </button>
        )}
      </div>
      {msg && <p className="text-xs text-slate-500">{msg}</p>}
    </>
  );

  if (compact) return <section className="space-y-3">{body}</section>;
  return (
    <SettingsSection icon={IconDevice} tone="indigo" title="App e notificações" description="Use o Velix como um app no celular e receba os alertas na hora.">
      {body}
    </SettingsSection>
  );
}

/** Dentro do app: as notificações são do próprio app (Firebase). Mostra se o
 * iPhone/Android deixou e oferece ativar — se já foi negado, abre os Ajustes. */
function NativeNotificationsCard() {
  const { status, request } = useNativeNotificationStatus();
  const view =
    status === 'authorized'
      ? { dot: 'bg-emerald-500', text: 'Permitidas neste aparelho.', button: null }
      : status === 'denied'
        ? { dot: 'bg-red-500', text: 'Bloqueadas nos Ajustes do aparelho — você não recebe nada.', button: 'Abrir Ajustes' }
        : status === 'notDetermined'
          ? { dot: 'bg-amber-500', text: 'Ainda não permitidas.', button: 'Ativar notificações' }
          : { dot: 'bg-slate-400', text: 'Verificando…', button: null };
  return (
    <SettingsSection
      icon={IconBell}
      tone="amber"
      title="Notificações deste aparelho"
      description="Escolha abaixo quais avisos quer receber e use “Enviar notificação de teste” para conferir."
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${view.dot}`} />
          {view.text}
        </p>
        {view.button && (
          <button type="button" onClick={request} className="btn-primary px-3 py-1.5 text-sm">
            {view.button}
          </button>
        )}
      </div>
    </SettingsSection>
  );
}

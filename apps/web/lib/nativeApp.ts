import { useEffect, useState } from 'react';

/**
 * Ponte com o app do Velix (iPhone/Android): o app é uma casca nativa que
 * carrega ESTE painel dentro dele e cuida do que só o nativo faz bem —
 * pareamento por QR, Face ID e notificações pelo Firebase. Fora do app, tudo
 * aqui vira no-op.
 *
 * iOS: WKScriptMessageHandler "velix" (window.webkit.messageHandlers.velix).
 * Android: JavascriptInterface "VelixNative" (window.VelixNative.postMessage).
 */
type NativeMessage =
  | { type: 'session'; token: string }
  | { type: 'logout' }
  | { type: 'switchInstance' }
  | { type: 'accounts' }
  | { type: 'switchAccount'; id: string }
  | { type: 'addAccount' }
  | { type: 'removeAccount'; id: string }
  | { type: 'notificationStatus' }
  | { type: 'requestNotifications' }
  /** Folha de compartilhar do sistema (apps a partir da 1.40.47; antes disso, nada acontece). */
  | { type: 'share'; text: string };

interface IosBridge {
  webkit?: { messageHandlers?: { velix?: { postMessage: (m: unknown) => void } } };
}
interface AndroidBridge {
  VelixNative?: { postMessage: (json: string) => void };
}

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as IosBridge & AndroidBridge;
  // o app marca o user-agent com "VelixApp" (iOS e Android): vale mesmo antes da ponte aparecer
  return !!(w.webkit?.messageHandlers?.velix || w.VelixNative || /VelixApp/i.test(navigator.userAgent));
}

export function postToNative(message: NativeMessage) {
  if (typeof window === 'undefined') return;
  const w = window as unknown as IosBridge & AndroidBridge;
  try {
    if (w.webkit?.messageHandlers?.velix) w.webkit.messageHandlers.velix.postMessage(message);
    else w.VelixNative?.postMessage(JSON.stringify(message));
  } catch {
    /* app antigo sem a ponte: ignora */
  }
}

export type NativeNotificationStatus = 'authorized' | 'denied' | 'notDetermined';

/** Estado da permissão de notificação do app (só dentro do app; fora, null).
 * O app responde pelo evento `velix-native` — inclusive quando a pessoa volta
 * dos Ajustes do iPhone. */
export function useNativeNotificationStatus(): {
  status: NativeNotificationStatus | null;
  request: () => void;
} {
  const [status, setStatus] = useState<NativeNotificationStatus | null>(null);
  useEffect(() => {
    if (!isNativeApp()) return;
    function onMessage(e: Event) {
      const detail = (e as CustomEvent<{ type?: string; status?: NativeNotificationStatus }>).detail;
      if (detail?.type === 'notificationStatus' && detail.status) setStatus(detail.status);
    }
    window.addEventListener('velix-native', onMessage);
    postToNative({ type: 'notificationStatus' });
    return () => window.removeEventListener('velix-native', onMessage);
  }, []);
  return { status, request: () => postToNative({ type: 'requestNotifications' }) };
}

export interface NativeAccount {
  id: string;
  email: string;
  name: string | null;
  host: string;
  active: boolean;
}

/** Contas logadas no app, em qualquer servidor Velix. Vazio fora do app ou
 * num app antigo que não responde — aí vale a lista local do navegador. */
export function useNativeAccounts(): {
  accounts: NativeAccount[];
  switchTo: (id: string) => void;
  add: () => void;
  remove: (id: string) => void;
} {
  const [accounts, setAccounts] = useState<NativeAccount[]>([]);
  useEffect(() => {
    if (!isNativeApp()) return;
    function onMessage(e: Event) {
      const detail = (e as CustomEvent<{ type?: string; accounts?: NativeAccount[] }>).detail;
      if (detail?.type === 'accounts' && detail.accounts) setAccounts(detail.accounts);
    }
    window.addEventListener('velix-native', onMessage);
    postToNative({ type: 'accounts' });
    return () => window.removeEventListener('velix-native', onMessage);
  }, []);
  return {
    accounts,
    switchTo: (id) => postToNative({ type: 'switchAccount', id }),
    add: () => postToNative({ type: 'addAccount' }),
    remove: (id) => {
      setAccounts((l) => l.filter((a) => a.id !== id));
      postToNative({ type: 'removeAccount', id });
    },
  };
}

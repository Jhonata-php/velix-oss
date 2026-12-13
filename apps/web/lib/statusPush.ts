/** Avisos da página de status pública (visitante sem login). Usa o mesmo
 * service worker do painel (/sw.js), só que inscrito em outra lista no
 * servidor — o visitante recebe só "caiu / voltou" dos serviços da página. */
import { pushSupported, registerServiceWorker } from './pwa';

const KEY = 'velix_status_push';

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function statusPushEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function remember(on: boolean) {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* sem armazenamento: só não lembra o estado do botão */
  }
}

export async function enableStatusPush(): Promise<'enabled' | 'denied' | 'unsupported' | 'error'> {
  if (!pushSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const reg = (await navigator.serviceWorker.getRegistration('/')) ?? (await registerServiceWorker());
  if (!reg) return 'unsupported';
  await navigator.serviceWorker.ready;
  try {
    const keyRes = await fetch('/api/status-page/push/public-key');
    if (!keyRes.ok) return 'error';
    const { publicKey } = (await keyRes.json()) as { publicKey: string };
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource });
    const res = await fetch('/api/status-page/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sub.toJSON()),
    });
    if (!res.ok) return 'error';
    remember(true);
    return 'enabled';
  } catch {
    return 'error';
  }
}

/** Sai da lista da página de status. Não cancela a inscrição do navegador:
 * ela pode ser a mesma que o painel usa pros alertas do administrador. */
export async function disableStatusPush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await fetch('/api/status-page/push/subscribe', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => undefined);
  }
  remember(false);
}

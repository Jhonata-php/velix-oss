import type { ServerMirrorStatus } from './types';
import { postToNative } from './nativeApp';

// Sempre relativo: server.js repassa /api/* pro backend (ver ponytail-bugfix
// lá), então o browser nunca faz requisição cross-origin.
const API_URL = '/api';
const REQUEST_TIMEOUT_MS = 20_000;

export function getToken() {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('velix_token');
}

export function setToken(token: string) {
  localStorage.setItem('velix_token', token);
  // Dentro do app do Velix: o app guarda a sessão nova pra registrar o
  // aparelho nas notificações (o token antigo pode ter expirado).
  postToNative({ type: 'session', token });
}

export function clearToken() {
  localStorage.removeItem('velix_token');
  localStorage.removeItem('velix_user');
}

export interface StoredUser {
  name: string;
  email: string;
  role: string;
}

export function setUser(user: StoredUser) {
  localStorage.setItem('velix_user', JSON.stringify(user));
}

export function getUser(): StoredUser | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem('velix_user');
  return raw ? JSON.parse(raw) : null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    /** Campo `reason` do corpo, quando a API precisa distinguir causas dentro
     * do mesmo código HTTP — o login usa pra separar "senha errada" de
     * "falta o código de duas etapas", que são ambos 401. */
    public readonly reason?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** `timeoutMs` só existe pra chamadas que sabidamente demoram mais que o
 * padrão (ex.: trocar o domínio do painel espera `docker compose up` +
 * confirmar HTTPS no ar) — sem isso o front acha que a requisição travou
 * enquanto o backend ainda está no meio de uma operação que vai terminar
 * (com sucesso ou desfazendo sozinha) bem depois do timeout padrão de 20s. */
export async function apiFetch<T>(path: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const token = getToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        // FormData (anexos) leva o próprio Content-Type com o boundary.
        ...(init.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('O servidor demorou para responder.');
    }
    throw new ApiError('Não foi possível conectar ao servidor.');
  } finally {
    clearTimeout(timeout);
  }

  // /auth/login com 401 é credencial errada, não sessão expirada — não faz
  // sentido limpar um token que ainda nem existe, nem redirecionar pra onde
  // o usuário já está.
  const isLoginRequest = path === '/auth/login';

  if (res.status === 401 && !isLoginRequest) {
    clearToken();
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
      // Preserva a página atual em `next` — o login redireciona de volta pra
      // cá em vez de sempre cair no /dashboard genérico.
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `/login?next=${next}`;
    }
    throw new ApiError('Sua sessão expirou. Entre novamente.', 401);
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: undefined as string | undefined, reason: undefined as string | undefined }));
    if (res.status === 401) {
      throw new ApiError(body.message ?? 'E-mail ou senha inválidos.', 401, body.reason);
    }
    if (res.status === 403) {
      throw new ApiError(body.message ?? 'Você não tem permissão para executar esta ação.', 403);
    }
    if (res.status === 429) {
      throw new ApiError('Muitas tentativas. Aguarde alguns minutos e tente novamente.', 429);
    }
    // Não cabe no plano: a tela mostra o cartão de upgrade (PlanLimitDialog)
    // em vez de um erro vermelho; o ApiError segue pra quem quiser tratar.
    if (res.status === 402 && body && (body as { code?: string }).code === 'PLAN_LIMIT') {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('velix:plan-limit', { detail: body }));
      throw new ApiError(body.message ?? 'Isso não cabe no seu plano.', 402, 'PLAN_LIMIT');
    }
    if (res.status >= 500) {
      throw new ApiError('Erro interno no servidor. Tente novamente em instantes.', res.status);
    }
    throw new ApiError(body.message ?? `Erro ${res.status}`, res.status);
  }

  if (res.status === 204) return undefined as T;
  // ponytail: NestJS manda corpo vazio (não a string "null") quando o handler
  // retorna null/undefined — res.json() quebra em corpo vazio independente do
  // status, então lê como texto primeiro em vez de confiar só no 204.
  const text = await res.text();
  return text ? JSON.parse(text) : (undefined as T);
}

// --- Replicação / standby (Task 13) ----------------------------------------
// Wrappers tipados porque o retorno de getServerMirror tem forma própria
// (ServerMirrorStatus) e o de setAppReplication é um descriptor pro canal /ops.
export function getServerMirror(serverId: string) {
  return apiFetch<ServerMirrorStatus | null>(`/servers/${serverId}/mirror`, {}, 30_000);
}

export function updateServerMirror(serverId: string, body: { snapshotIntervalSec: number }) {
  return apiFetch<{ ok: true }>(`/servers/${serverId}/mirror`, { method: 'PATCH', body: JSON.stringify(body) }, 60_000);
}

export function disableServerMirror(serverId: string) {
  return apiFetch<{ ok: true }>(`/servers/${serverId}/mirror`, { method: 'DELETE' });
}

/** Adiciona um volume Docker nomeado ao serviço e recria o container (síncrono,
 * pode levar ~30s). O volume passa a sobreviver a builds/redeploys. */
export function addServiceVolume(appId: string, serviceName: string, name: string, containerPath: string) {
  return apiFetch<{ ok: true }>(
    `/applications/${appId}/services/${encodeURIComponent(serviceName)}/volumes`,
    { method: 'POST', body: JSON.stringify({ name, containerPath }) },
    180_000,
  );
}

export function removeServiceVolume(appId: string, serviceName: string, volumeName: string) {
  return apiFetch<{ ok: true }>(
    `/applications/${appId}/services/${encodeURIComponent(serviceName)}/volumes/${encodeURIComponent(volumeName)}`,
    { method: 'DELETE' },
    180_000,
  );
}

/** Replicação é por SERVIÇO. Devolve o descriptor pro canal /ops. */
export function setServiceReplication(appId: string, serviceName: string, enabled: boolean) {
  return apiFetch<{
    op: 'service-replication-migrate';
    serverId: string;
    params: { projectServiceId: string; enabled: boolean };
  }>(`/applications/${appId}/services/${encodeURIComponent(serviceName)}/replication`, {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  });
}

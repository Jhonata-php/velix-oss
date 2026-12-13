'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { apiFetch, clearToken, getToken } from '@/lib/api';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { Spinner } from '@/components/ui/Spinner';
import { IconAlertTriangle, IconCheckCircle, IconLock } from '@/components/icons';

type Check =
  | { kind: 'fatal'; message: string }
  | { kind: 'redirect'; redirectTo: string; message: string }
  | { kind: 'ok'; client: { name: string }; redirectLabel: string; scope: 'read' | 'write'; user: { email: string; role: string } };

/**
 * Tela de consentimento do login pelo navegador dos assistentes de IA (OAuth
 * do MCP — o `authorization_endpoint` dos metadados). Usa a sessão normal do
 * painel: sem sessão, o apiFetch manda pro /login (2FA e aprovação pelo app
 * inclusos) e o login volta pra cá com a mesma query.
 */
export default function AuthorizePage() {
  return (
    <Suspense fallback={null}>
      <Authorize />
    </Suspense>
  );
}

function loginUrl() {
  return `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
}

function Authorize() {
  const params = useSearchParams();
  const query = params.toString();
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [sending, setSending] = useState<'allow' | 'deny' | null>(null);
  const [done, setDone] = useState<{ allowed: boolean; to: string } | null>(null);

  useEffect(() => {
    if (!getToken()) {
      window.location.replace(loginUrl());
      return;
    }
    apiFetch<Check>(`/oauth/authorize?${query}`)
      .then((c) => {
        setCheck(c);
        // Sempre começa em "só leitura", mesmo que o cliente peça mais: ações são escolha da pessoa.
        // pedido malformado: o erro volta pro aplicativo, que mostra pra pessoa
        if (c.kind === 'redirect') window.location.replace(c.redirectTo);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar o pedido'));
  }, [query]);

  async function answer(decision: 'read' | 'write' | 'deny') {
    setSending(decision === 'deny' ? 'deny' : 'allow');
    setError(null);
    try {
      const body = Object.fromEntries(params.entries());
      const { redirectTo } = await apiFetch<{ redirectTo: string }>('/oauth/authorize', { method: 'POST', body: JSON.stringify({ ...body, decision }) });
      setDone({ allowed: decision !== 'deny', to: redirectTo });
      window.location.href = redirectTo;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao responder');
      setSending(null);
    }
  }

  function switchAccount() {
    clearToken();
    window.location.href = loginUrl();
  }

  const ok = check?.kind === 'ok' ? check : null;
  const canWrite = ok ? ok.user.role !== 'viewer' : false;

  return (
    <AuthLayout>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/pwa/icon-192.png" alt="Velix" className="mb-6 h-12 w-12 rounded-2xl shadow-[0_8px_30px_-8px_rgba(109,93,252,0.6)] lg:hidden" />

      {!check && !error && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
          <Spinner className="h-4 w-4" /> Conferindo o pedido...
        </div>
      )}

      {check?.kind === 'fatal' && (
        <div className="space-y-3 text-center">
          <IconAlertTriangle className="mx-auto h-10 w-10 text-amber-400" aria-hidden />
          <h1 className="text-xl font-semibold text-white">Não deu para conectar</h1>
          <p className="text-sm leading-relaxed text-slate-400">{check.message}</p>
        </div>
      )}

      {check?.kind === 'redirect' && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
          <Spinner className="h-4 w-4" /> Voltando para o aplicativo...
        </div>
      )}

      {done && (
        <div className="space-y-3 text-center">
          <IconCheckCircle className={`mx-auto h-10 w-10 ${done.allowed ? 'text-emerald-400' : 'text-slate-500'}`} aria-hidden />
          <h1 className="text-xl font-semibold text-white">{done.allowed ? 'Conectado' : 'Acesso negado'}</h1>
          <p className="text-sm leading-relaxed text-slate-400">
            {done.allowed ? 'Pode voltar para o assistente — ele já tem acesso.' : 'O assistente não recebeu acesso.'} Se nada abrir sozinho, feche esta aba.
          </p>
        </div>
      )}

      {ok && !done && (
        <div className="space-y-5">
          <div>
            <h1 className="text-xl font-semibold leading-snug tracking-tight text-white">
              <span className="break-words">{ok.client.name}</span> quer acessar este Velix
            </h1>
            <p className="mt-1.5 break-words text-sm text-slate-400">
              Como <span className="text-slate-200">{ok.user.email}</span>, com o seu perfil.{' '}
              <button type="button" onClick={switchAccount} className="font-medium text-indigo-400 hover:underline">
                Trocar de conta
              </button>
            </p>
          </div>

          <fieldset className="space-y-2" disabled={!!sending}>
            <legend className="mb-2 text-sm font-medium text-slate-200">O que ele pode fazer</legend>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 p-3.5 has-[:checked]:border-indigo-400/60 has-[:checked]:bg-indigo-500/10">
              <input type="radio" name="scope" checked={scope === 'read'} onChange={() => setScope('read')} className="mt-0.5 h-4 w-4" />
              <span>
                <span className="block text-sm font-medium text-white">Só leitura</span>
                <span className="block text-xs leading-relaxed text-slate-400">Servidores, projetos, logs, alertas, cluster, deploys e versão.</span>
              </span>
            </label>
            <label
              className={`flex items-start gap-3 rounded-xl border border-white/10 p-3.5 has-[:checked]:border-amber-400/60 has-[:checked]:bg-amber-500/10 ${
                canWrite ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
              }`}
            >
              <input type="radio" name="scope" disabled={!canWrite} checked={scope === 'write'} onChange={() => setScope('write')} className="mt-0.5 h-4 w-4" />
              <span>
                <span className="block text-sm font-medium text-white">Leitura e ações</span>
                <span className="block text-xs leading-relaxed text-slate-400">
                  Também reinicia serviço, faz redeploy, roda backup e pede atualização. Nada de terminal ou SSH.
                  {!canWrite && ' Seu perfil é só de leitura.'}
                </span>
              </span>
            </label>
          </fieldset>

          {error && (
            <p role="alert" className="rounded-lg border border-red-900 bg-red-900/20 px-3 py-2 text-sm text-red-400">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <button type="button" disabled={!!sending} onClick={() => answer('deny')} className="btn-secondary flex-1 px-3 py-3 text-sm sm:py-2.5">
              {sending === 'deny' ? 'Cancelando...' : 'Cancelar'}
            </button>
            <button
              type="button"
              disabled={!!sending}
              onClick={() => answer(scope)}
              className="btn-primary flex flex-1 items-center justify-center gap-2 px-3 py-3 text-sm sm:py-2.5"
            >
              {sending === 'allow' && <Spinner className="h-4 w-4" />}
              Permitir
            </button>
          </div>

          <p className="flex items-start gap-1.5 text-xs leading-relaxed text-slate-500">
            <IconLock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Depois volta para <span className="text-slate-300">{ok.redirectLabel}</span>. Dá para revogar quando quiser em Configurações → Assistentes de
              IA; tudo que ele fizer aparece na Atividade.
            </span>
          </p>
        </div>
      )}

      {error && !ok && (
        <div className="space-y-3 text-center">
          <IconAlertTriangle className="mx-auto h-10 w-10 text-amber-400" aria-hidden />
          <p className="text-sm text-slate-400">{error}</p>
        </div>
      )}
    </AuthLayout>
  );
}

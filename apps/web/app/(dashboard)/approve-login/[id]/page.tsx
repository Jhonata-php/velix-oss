'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { Spinner } from '@/components/ui/Spinner';
import { IconAlertTriangle, IconCheck, IconClock, IconDevice, IconGlobe, IconServer, IconShield, IconX } from '@/components/icons';
import { fmtDateTime } from '@/lib/time';

interface Approval {
  id: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  ip: string;
  location: string | null;
  provider: string | null;
  device: string;
  createdAt: string;
  expiresAt: string;
}

/**
 * Aberta pelo toque na notificação "Alguém está entrando no Velix": mostra de
 * onde vem a tentativa e deixa aprovar ou negar.
 */
export default function ApproveLoginPage() {
  const { id } = useParams<{ id: string }>();
  const [a, setA] = useState<Approval | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    apiFetch<Approval>(`/auth/login-approvals/${id}`)
      .then(setA)
      .catch((err) => setError(err instanceof Error ? err.message : 'Pedido não encontrado.'));
  }, [id]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const left = a ? Math.max(0, Math.ceil((new Date(a.expiresAt).getTime() - now) / 1000)) : 0;
  const total = a ? (new Date(a.expiresAt).getTime() - new Date(a.createdAt).getTime()) / 1000 : 1;
  const status = a?.status === 'pending' && left === 0 ? 'expired' : a?.status;

  async function decide(approve: boolean) {
    setBusy(approve ? 'approve' : 'deny');
    setError(null);
    try {
      setA(await apiFetch<Approval>(`/auth/login-approvals/${id}`, { method: 'POST', body: JSON.stringify({ approve }) }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao responder.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center px-1 py-6">
      {!a && !error && (
        <div className="flex justify-center py-20">
          <Spinner className="h-6 w-6" />
        </div>
      )}

      {!a && error && (
        <div className="card animate-fade-up p-6 text-center">
          <IconAlertTriangle className="mx-auto h-8 w-8 text-amber-500" />
          <p className="mt-3 font-medium text-slate-800 dark:text-slate-100">{error}</p>
          <p className="mt-1 text-sm text-slate-500">Se você usa mais de um painel no app, troque para o painel que mandou a notificação.</p>
        </div>
      )}

      {a && (
        <div className="card animate-fade-up overflow-hidden">
          <div className="relative flex flex-col items-center px-6 pb-5 pt-8 text-center">
            <div aria-hidden className="pointer-events-none absolute -top-20 h-48 w-48 rounded-full bg-indigo-500/20 blur-3xl" />
            <span
              className={`relative flex h-16 w-16 items-center justify-center rounded-2xl ${
                status === 'approved'
                  ? 'bg-emerald-500/15 text-emerald-500'
                  : status === 'denied'
                    ? 'bg-red-500/15 text-red-500'
                    : status === 'expired'
                      ? 'bg-slate-500/15 text-slate-400'
                      : 'bg-indigo-500/15 text-indigo-500'
              }`}
            >
              {status === 'pending' && <span className="absolute inset-0 animate-ping rounded-2xl bg-indigo-500/20" />}
              {status === 'approved' ? <IconCheck className="h-8 w-8" /> : status === 'denied' ? <IconX className="h-8 w-8" /> : <IconShield className="h-8 w-8" />}
            </span>
            <h1 className="relative mt-4 text-xl font-semibold text-slate-900 dark:text-white">
              {status === 'approved' ? 'Acesso aprovado' : status === 'denied' ? 'Acesso negado' : status === 'expired' ? 'Pedido expirado' : 'Alguém está entrando'}
            </h1>
            <p className="relative mt-1 text-sm text-slate-500">
              {status === 'approved'
                ? 'O navegador já foi liberado.'
                : status === 'denied'
                  ? 'Ninguém entrou. Se não foi você, troque sua senha agora.'
                  : status === 'expired'
                    ? 'Passou o tempo para responder. Quem tentou entrar precisa pedir de novo.'
                    : 'Foi você? Confira os dados antes de aprovar.'}
            </p>
          </div>

          <dl className="divide-y divide-slate-100 border-y border-slate-100 text-sm dark:divide-slate-800 dark:border-slate-800">
            {[
              { icon: IconDevice, label: 'Dispositivo', value: a.device },
              { icon: IconGlobe, label: 'Local aproximado', value: a.location },
              { icon: IconServer, label: 'Provedor', value: a.provider },
              { icon: IconGlobe, label: 'IP', value: a.ip, mono: true },
              { icon: IconClock, label: 'Horário', value: fmtDateTime(a.createdAt, { dateStyle: 'short', timeStyle: 'medium' }) },
            ]
              .filter((row) => row.value)
              .map((row) => (
              <div key={row.label} className="flex items-center gap-3 px-5 py-3">
                <row.icon className="h-4 w-4 shrink-0 text-slate-400" />
                <dt className="text-slate-500">{row.label}</dt>
                <dd className={`ml-auto truncate text-right font-medium text-slate-800 dark:text-slate-100 ${row.mono ? 'font-mono text-[13px]' : ''}`}>{row.value}</dd>
              </div>
            ))}
          </dl>

          {status === 'pending' && (
            <div className="space-y-4 p-5">
              <div>
                <div className="h-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className="h-full rounded-full bg-indigo-500 transition-[width] duration-1000 ease-linear" style={{ width: `${(left / total) * 100}%` }} />
                </div>
                <p className="mt-1.5 text-center text-xs text-slate-400">Expira em {left}s</p>
              </div>
              {error && <p className="text-center text-sm text-red-500">{error}</p>}
              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={() => decide(false)}
                  disabled={!!busy}
                  className="flex items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 py-3 text-sm font-semibold text-red-600 transition active:scale-[0.98] hover:bg-red-500/15 disabled:opacity-60 dark:text-red-400"
                >
                  {busy === 'deny' ? <Spinner className="h-4 w-4" /> : <IconX className="h-4 w-4" />}
                  Negar
                </button>
                <button
                  onClick={() => decide(true)}
                  disabled={!!busy}
                  className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white shadow-lg shadow-emerald-600/25 transition active:scale-[0.98] hover:bg-emerald-500 disabled:opacity-60"
                >
                  {busy === 'approve' ? <Spinner className="h-4 w-4" /> : <IconCheck className="h-4 w-4" />}
                  Aprovar
                </button>
              </div>
            </div>
          )}

          {status === 'denied' && (
            <div className="p-5">
              <Link href="/settings/security" className="btn-primary block w-full py-2.5 text-center text-sm">
                Ir para Segurança
              </Link>
            </div>
          )}

          <p className="px-5 pb-4 text-center text-[11px] text-slate-400">
            Local estimado pelo IP ·{' '}
            <a href="https://db-ip.com" target="_blank" rel="noreferrer" className="hover:underline">
              IP Geolocation by DB-IP
            </a>
          </p>
        </div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { relativeTime } from '@/lib/relativeTime';
import { parseUserAgent } from '@/lib/parseUserAgent';
import { Alert } from '@/components/Alert';
import { ChangePasswordModal } from '@/components/ChangePasswordModal';
import Link from 'next/link';
import { IconChevronLeft, IconDevice, IconKey, IconLock, IconShield } from '@/components/icons';
import { SettingsSection, SettingsSkeleton, TONE } from '@/components/SettingsSection';
import { TwoFactorCard } from '@/components/TwoFactorCard';

interface SessionInfo {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export default function SecurityPage() {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  function loadSessions() {
    apiFetch<SessionInfo[]>('/auth/sessions')
      .then((rows) => {
        setSessions(rows);
        setSessionsError(null);
      })
      .catch((err) => setSessionsError(err instanceof Error ? err.message : 'Não foi possível carregar as sessões.'));
  }

  useEffect(loadSessions, []);

  async function handleRevoke(id: string) {
    setRevokingId(id);
    try {
      await apiFetch(`/auth/sessions/${id}`, { method: 'DELETE' });
      loadSessions();
    } finally {
      setRevokingId(null);
    }
  }

  async function handleRevokeOthers() {
    setRevokingOthers(true);
    try {
      await apiFetch('/auth/sessions/revoke-others', { method: 'POST' });
      loadSessions();
    } finally {
      setRevokingOthers(false);
    }
  }

  const current = sessions?.find((s) => s.current);
  const others = sessions?.filter((s) => !s.current) ?? [];

  return (
    <div className="mx-auto w-full max-w-3xl">
      <Link
        href="/settings"
        className="focus-ring -ml-1.5 mb-3 inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-sm font-medium text-indigo-600 transition hover:bg-indigo-500/10 dark:text-indigo-400"
      >
        <IconChevronLeft className="h-4 w-4" />
        Configurações
      </Link>

      <div className="mb-6 flex items-center gap-3">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-sm ${TONE.emerald.solid}`}>
          <IconShield className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">Segurança e sessões</h1>
          <p className="text-[13px] text-slate-500 dark:text-slate-400">Senha, verificação em duas etapas e onde sua conta está aberta</p>
        </div>
      </div>

      <div className="space-y-5">
        <TwoFactorCard />

        <SettingsSection
          icon={IconKey}
          tone="indigo"
          title="Senha"
          description="Ao trocar, as outras sessões abertas são encerradas na hora."
          actions={
            <button onClick={() => setChangingPassword(true)} className="btn-secondary px-3.5 py-2 text-xs">
              Alterar senha
            </button>
          }
        />
        {changingPassword && (
          <ChangePasswordModal
            onClose={() => {
              setChangingPassword(false);
              loadSessions();
            }}
          />
        )}

        <SettingsSection
          icon={IconDevice}
          tone="sky"
          title="Sessões ativas"
          description="Onde sua conta está aberta agora."
          badge={sessions && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">{sessions.length}</span>}
          actions={
            others.length > 0 && (
              <button onClick={handleRevokeOthers} disabled={revokingOthers} className="btn-secondary px-3 py-2 text-xs">
                {revokingOthers ? 'Encerrando...' : 'Encerrar as outras sessões'}
              </button>
            )
          }
          flush
        >
          {sessionsError && (
            <div className="px-4 py-4 sm:px-5">
              <Alert variant="error">{sessionsError}</Alert>
            </div>
          )}

          {!sessions && !sessionsError && (
            <div className="px-4 py-4 sm:px-5">
              <SettingsSkeleton rows={2} />
            </div>
          )}

          {current && (
            <div className="flex items-center gap-3 px-4 py-3.5 sm:px-5">
              <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-500">
                <IconDevice className="h-4 w-4" />
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-900" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-100">
                  {parseUserAgent(current.userAgent)}
                  <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">Este dispositivo</span>
                </p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono">{current.ip}</span> · login {relativeTime(current.createdAt)} · atividade {relativeTime(current.lastSeenAt)}
                </p>
              </div>
            </div>
          )}

          {others.map((s) => (
            <div key={s.id} className="flex items-center gap-3 px-4 py-3.5 transition hover:bg-slate-50 dark:hover:bg-white/[0.02] sm:px-5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-500/10 text-slate-400">
                <IconDevice className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{parseUserAgent(s.userAgent)}</p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono">{s.ip}</span> · login {relativeTime(s.createdAt)} · atividade {relativeTime(s.lastSeenAt)}
                </p>
              </div>
              <button onClick={() => handleRevoke(s.id)} disabled={revokingId === s.id} className="btn-danger shrink-0 px-2.5 py-1.5 text-xs">
                {revokingId === s.id ? 'Encerrando...' : 'Encerrar'}
              </button>
            </div>
          ))}

          {others.length === 0 && current && <p className="px-4 py-3.5 text-xs text-slate-500 dark:text-slate-400 sm:px-5">Nenhuma outra sessão ativa.</p>}
        </SettingsSection>

        <p className="flex items-center gap-1.5 px-1 text-xs text-slate-500 dark:text-slate-400">
          <IconLock className="h-3.5 w-3.5 shrink-0" />
          Alterar a senha ou encerrar sessões nunca é registrado com a senha em si — apenas o evento.
        </p>
      </div>
    </div>
  );
}

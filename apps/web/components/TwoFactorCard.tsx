'use client';

import { useEffect, useState, type ComponentType } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { Modal } from './Modal';
import { MobilePairingModal } from './MobilePairingModal';
import { OtpInput, type OtpState } from './auth/OtpInput';
import { PasswordInput } from './auth/PasswordInput';
import { Spinner } from './ui/Spinner';
import { IconShield, IconCopy, IconCheck, IconDevice, IconKey, IconLock } from './icons';

interface TotpStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
  loginApproval: boolean;
  appDevices: number;
}

type Dialog = 'app' | 'totp' | 'off-app' | 'off-totp' | null;

/**
 * Verificação em duas etapas, com dois métodos que valem juntos ou sozinhos:
 * aprovar pela notificação do app do Velix ou o código de um app autenticador.
 * Os códigos de recuperação (a saída quando o celular some) aparecem uma vez
 * só, ao ativar o primeiro método.
 */
export function TwoFactorCard() {
  const [status, setStatus] = useState<TotpStatus | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);

  function load() {
    apiFetch<TotpStatus>('/auth/2fa').then(setStatus).catch(() => {});
  }
  useEffect(load, []);

  const active = !!status && (status.enabled || status.loginApproval);

  return (
    <section className="settings-card">
      <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-5 sm:py-5">
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
            active ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-500/25' : 'bg-amber-500/10 text-amber-500'
          }`}
        >
          <IconShield className="h-5 w-5" />
        </span>
        <div className="min-w-[200px] flex-1">
          <h2 className="section-title">Verificação em duas etapas</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Além da senha, confirme quem está entrando. Recomendado: este painel tem acesso SSH aos seus servidores.
          </p>
        </div>
        {status && (
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              active ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
            }`}
          >
            {active ? 'Ativa' : 'Desativada'}
          </span>
        )}
      </div>

      <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2 sm:px-5 sm:pb-5">
        <Method
          icon={IconDevice}
          title="Notificação no app"
          badge="Recomendado"
          text="Chega um aviso no celular com cidade, provedor e IP de quem tenta entrar. Você aprova com um toque."
          on={status?.loginApproval}
          loading={!status}
          onEnable={() => setDialog('app')}
          onDisable={() => setDialog('off-app')}
        />
        <Method
          icon={IconKey}
          title="App autenticador"
          text="Código de 6 dígitos do Google Authenticator, 1Password ou Authy. Funciona até sem internet."
          on={status?.enabled}
          loading={!status}
          onEnable={() => setDialog('totp')}
          onDisable={() => setDialog('off-totp')}
        />
      </div>

      {active && (
        <div className="flex items-center gap-2 border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-slate-800">
          <IconLock className="h-3.5 w-3.5 shrink-0" />
          {status.recoveryCodesRemaining} código{status.recoveryCodesRemaining === 1 ? '' : 's'} de recuperação restante
          {status.recoveryCodesRemaining === 1 ? '' : 's'}: servem para entrar se você perder o celular.
        </div>
      )}

      {dialog === 'app' && status && <AppApprovalDialog status={status} onClose={() => setDialog(null)} onDone={setStatus} />}
      {dialog === 'totp' && <TotpSetupDialog onClose={() => setDialog(null)} onDone={load} />}
      {(dialog === 'off-app' || dialog === 'off-totp') && (
        <DisableDialog method={dialog === 'off-app' ? 'app' : 'totp'} onClose={() => setDialog(null)} onDone={load} />
      )}
    </section>
  );
}

function Method({
  icon: Icon,
  title,
  badge,
  text,
  on,
  loading,
  onEnable,
  onDisable,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  badge?: string;
  text: string;
  on?: boolean;
  loading: boolean;
  onEnable: () => void;
  onDisable: () => void;
}) {
  return (
    <div
      className={`group flex flex-col rounded-xl border p-4 transition duration-300 ${
        on
          ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
          : 'border-slate-200 hover:-translate-y-0.5 hover:border-indigo-400/50 hover:shadow-[0_12px_30px_-18px_rgba(99,102,241,0.6)] dark:border-slate-700/70'
      }`}
    >
      <div className="flex items-center gap-3">
        <span
          className={`flex h-9 w-9 items-center justify-center rounded-lg ${on ? 'bg-emerald-500/15 text-emerald-500' : 'bg-indigo-500/10 text-indigo-500'}`}
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <p className="flex-1 text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</p>
        {on ? (
          <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <IconCheck className="h-3.5 w-3.5" /> Ativo
          </span>
        ) : (
          badge && <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">{badge}</span>
        )}
      </div>
      <p className="mt-2.5 flex-1 text-xs leading-relaxed text-slate-500">{text}</p>
      <div className="mt-4">
        {loading ? (
          <div className="h-8" />
        ) : on ? (
          <button onClick={onDisable} className="btn-secondary px-3 py-1.5 text-xs">
            Desativar
          </button>
        ) : (
          <button onClick={onEnable} className="btn-primary px-3.5 py-1.5 text-xs">
            Ativar
          </button>
        )}
      </div>
    </div>
  );
}

function AppApprovalDialog({ status, onClose, onDone }: { status: TotpStatus; onClose: () => void; onDone: (s: TotpStatus) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pairing, setPairing] = useState(false);

  async function enable() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<TotpStatus & { recoveryCodes?: string[] }>('/auth/2fa/app-approval', {
        method: 'POST',
        body: JSON.stringify({ enabled: true }),
      });
      onDone(res);
      if (res.recoveryCodes?.length) setCodes(res.recoveryCodes);
      else onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao ativar');
    } finally {
      setBusy(false);
    }
  }

  if (pairing) return <MobilePairingModal onClose={onClose} />;

  return (
    <Modal
      title={codes ? 'Guarde os códigos de recuperação' : 'Aprovar login pelo app'}
      description={codes ? undefined : 'Sem digitar código: você confirma cada acesso no celular.'}
      icon={codes ? <IconLock className="h-5 w-5" /> : <IconDevice className="h-5 w-5" />}
      onClose={codes ? undefined : onClose}
    >
      {codes ? (
        <RecoveryCodes codes={codes} onClose={onClose} />
      ) : (
        <div className="space-y-4">
          {/* Prévia da notificação que vai chegar */}
          <div className="rounded-2xl bg-gradient-to-br from-indigo-500/15 via-violet-500/10 to-transparent p-4">
            <div className="animate-fade-up flex items-start gap-3 rounded-xl border border-white/10 bg-white/80 p-3 shadow-lg backdrop-blur dark:bg-slate-900/80">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/pwa/icon-192.png" alt="" className="h-9 w-9 rounded-lg" />
              <div className="min-w-0 flex-1">
                <p className="flex justify-between text-xs font-semibold text-slate-800 dark:text-slate-100">
                  Alguém está entrando no Velix <span className="font-normal text-slate-400">agora</span>
                </p>
                <p className="mt-0.5 text-xs text-slate-500">Chrome em Windows · São Paulo, Brasil. Toque para aprovar ou negar.</p>
              </div>
            </div>
          </div>
          <ol className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
            {['Você digita e-mail e senha.', 'Chega a notificação no celular.', 'Você confere de onde vem e toca em Aprovar.'].map((t, i) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/10 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
                  {i + 1}
                </span>
                {t}
              </li>
            ))}
          </ol>
          {error && <Alert variant="error">{error}</Alert>}
          {status.appDevices === 0 ? (
            <>
              <Alert variant="warning">Nenhum celular conectado ainda. Conecte o app do Velix e permita as notificações.</Alert>
              <button onClick={() => setPairing(true)} className="btn-primary w-full py-2.5 text-sm">
                Conectar o app do celular
              </button>
            </>
          ) : (
            <button onClick={enable} disabled={busy} className="btn-primary flex w-full items-center justify-center gap-2 py-2.5 text-sm">
              {busy && <Spinner className="h-4 w-4" />}
              Ativar em {status.appDevices} aparelho{status.appDevices === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}

function TotpSetupDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [state, setState] = useState<OtpState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    apiFetch<{ secret: string; otpauthUrl: string }>('/auth/2fa/begin', { method: 'POST' })
      .then(setSetup)
      .catch((err) => setError(err instanceof Error ? err.message : 'Falha ao iniciar'));
  }, []);

  // QR gerado no navegador: a URI carrega o segredo, e mandá-la para um serviço
  // externo de QR entregaria o segundo fator a terceiros.
  useEffect(() => {
    if (!setup) return;
    import('qrcode')
      .then((QR) => QR.toDataURL(setup.otpauthUrl, { margin: 1, width: 200 }))
      .then(setQr)
      .catch(() => setQr(null));
  }, [setup]);

  async function confirm(value: string) {
    setState('verifying');
    setError(null);
    try {
      const res = await apiFetch<{ recoveryCodes: string[] }>('/auth/2fa/confirm', { method: 'POST', body: JSON.stringify({ code: value }) });
      setState('success');
      onDone();
      setTimeout(() => setCodes(res.recoveryCodes), 600);
    } catch (err) {
      setState('error');
      setCode('');
      setError(err instanceof Error ? err.message : 'Código inválido');
    }
  }

  return (
    <Modal
      title={codes ? 'Guarde os códigos de recuperação' : 'Configurar app autenticador'}
      description={codes ? undefined : 'Um código novo a cada 30 segundos, mesmo sem internet.'}
      icon={codes ? <IconLock className="h-5 w-5" /> : <IconKey className="h-5 w-5" />}
      maxWidth="max-w-lg"
      onClose={codes ? undefined : onClose}
    >
      {codes ? (
        <RecoveryCodes codes={codes} onClose={onClose} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
            <div className="flex h-[176px] w-[176px] shrink-0 items-center justify-center rounded-2xl bg-white p-2 shadow-lg ring-1 ring-slate-200 dark:ring-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {qr ? <img src={qr} alt="QR code do app autenticador" className="h-full w-full" /> : <Spinner className="h-5 w-5 text-slate-400" />}
            </div>
            <div className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
              <p>
                <span className="font-semibold text-slate-800 dark:text-slate-100">1.</span> Abra o app autenticador e leia o QR.
              </p>
              <p>
                <span className="font-semibold text-slate-800 dark:text-slate-100">2.</span> Digite abaixo o código de 6 dígitos que aparecer.
              </p>
              {setup && (
                <details className="text-xs text-slate-400">
                  <summary className="cursor-pointer hover:text-slate-600 dark:hover:text-slate-200">Não consigo ler o QR</summary>
                  <code className="mt-1.5 block break-all rounded-lg bg-slate-100 px-2 py-1.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {setup.secret}
                  </code>
                </details>
              )}
            </div>
          </div>
          <OtpInput
            value={code}
            onChange={(v) => {
              setCode(v);
              if (state === 'error') setState('idle');
            }}
            onComplete={confirm}
            state={state}
            disabled={!setup}
          />
          {error && <Alert variant="error">{error}</Alert>}
        </div>
      )}
    </Modal>
  );
}

function DisableDialog({ method, onClose, onDone }: { method: 'app' | 'totp'; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(method === 'app' ? '/auth/2fa/app-approval' : '/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify(method === 'app' ? { enabled: false, password } : { password }),
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao desativar');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={method === 'app' ? 'Desativar notificação no app' : 'Desativar app autenticador'}
      description="Confirme com a sua senha."
      icon={<IconShield className="h-5 w-5" />}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
          Sem um segundo fator, só a senha protege este painel e o acesso SSH aos seus servidores.
        </p>
        <PasswordInput label="Senha" value={password} onChange={setPassword} autoComplete="current-password" />
        {error && <Alert variant="error">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary px-4 py-2 text-sm">
            Cancelar
          </button>
          <button type="submit" disabled={busy || !password} className="btn-danger flex items-center gap-2 px-4 py-2 text-sm">
            {busy && <Spinner className="h-4 w-4" />}
            Desativar
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RecoveryCodes({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(codes.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed text-slate-500">
        Cada código serve uma vez, para entrar se você perder o celular. Esta é a única vez que eles aparecem.
      </p>
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-amber-300/50 bg-amber-50 p-3 font-mono text-sm dark:border-amber-700/40 dark:bg-amber-900/10">
        {codes.map((c) => (
          <span key={c} className="rounded-md bg-white/70 px-2 py-1 text-center text-slate-800 dark:bg-slate-900/60 dark:text-slate-100">
            {c}
          </span>
        ))}
      </div>
      <button onClick={copy} className="btn-secondary flex w-full items-center justify-center gap-1.5 py-2 text-sm">
        {copied ? <IconCheck className="h-4 w-4 text-green-500" /> : <IconCopy className="h-4 w-4" />}
        {copied ? 'Copiados' : 'Copiar todos'}
      </button>
      <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        Guardei em lugar seguro
      </label>
      <button onClick={onClose} disabled={!saved} className="btn-primary w-full py-2.5 text-sm disabled:opacity-40">
        Concluir
      </button>
    </div>
  );
}

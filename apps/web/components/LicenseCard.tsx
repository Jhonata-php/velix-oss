'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { StatusBadge } from './StatusBadge';
import { SettingsRow, SettingsSection, SettingsSkeleton } from './SettingsSection';
import { IconCopy, IconCheck, IconKey, IconEye, IconEyeOff } from './icons';

interface LicenseStatus {
  instanceId: string | null;
  connected: boolean;
  adminUrl: string | null;
}

/**
 * "Conectar com Velix Cloud" — mesmo padrão do "Conectar com GitHub"
 * (GitAccountsCard/GitHubAppService): a instalação já se registra sozinha
 * no boot (plano Free, sem dono — ver LicenseCheckinService), esse botão só
 * existe pra VINCULAR essa instalação a uma conta de verdade, sem precisar
 * copiar/colar chave nenhuma. O ID fica escondido por padrão (só quem
 * precisa mesmo copiar/depurar clica em "Exibir") e a URL do cloud não
 * aparece — não é informação que o operador precisa agir em cima, só
 * polui a tela.
 */
export function LicenseCard() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);

  function load() {
    apiFetch<LicenseStatus>('/license/status')
      .then(setStatus)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, []);

  async function connect() {
    setConnecting(true);
    setError(null);
    try {
      const { targetUrl } = await apiFetch<{ targetUrl: string }>('/license/connect/start', { method: 'POST' });
      window.location.href = targetUrl;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao iniciar a conexão');
      setConnecting(false);
    }
  }

  async function copyId() {
    if (!status?.instanceId) return;
    await navigator.clipboard.writeText(status.instanceId);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <SettingsSection
      icon={IconKey}
      tone="indigo"
      title="Velix Cloud"
      description="Central de licenças e frota da Need Solutions."
      badge={status && <StatusBadge tone={status.connected ? 'success' : 'neutral'}>{status.connected ? 'Online' : 'Não conectado'}</StatusBadge>}
      footer={
        status && (
          <button onClick={connect} disabled={connecting || !status.instanceId} className="btn-primary px-4 py-2 text-sm">
            {connecting ? 'Abrindo...' : status.connected ? 'Vincular à minha conta' : 'Conectar com Velix Cloud'}
          </button>
        )
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {!status ? (
        !error && <SettingsSkeleton rows={1} />
      ) : (
        <>
          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {status.connected
              ? 'Sincronizado com o Velix Cloud. Se ainda não vinculou a uma conta, clique abaixo pra vincular — reconectar não cria uma instalação duplicada.'
              : 'Esta instalação ainda não fala com o Velix Cloud — conecte pra aparecer na sua conta, receber avisos e acompanhar atualizações de licença.'}
          </p>

          {status.instanceId && (
            <div className="list-box">
              <SettingsRow title="ID desta instalação" description="Só precisa dele para suporte ou depuração.">
                <button
                  onClick={() => setRevealed((v) => !v)}
                  className="btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-indigo-600 dark:text-indigo-400"
                >
                  {revealed ? <IconEyeOff className="h-3.5 w-3.5" aria-hidden /> : <IconEye className="h-3.5 w-3.5" aria-hidden />}
                  {revealed ? 'Ocultar' : 'Exibir'}
                </button>
              </SettingsRow>
              {revealed && (
                <div className="flex items-center gap-2 bg-slate-50 px-3.5 py-2.5 dark:bg-white/[0.02]">
                  <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[12px] text-slate-700 dark:text-slate-200">{status.instanceId}</code>
                  <button onClick={copyId} aria-label="Copiar ID da instalação" className="icon-btn p-1.5">
                    {copied ? <IconCheck className="h-4 w-4 text-green-500" aria-hidden /> : <IconCopy className="h-4 w-4" aria-hidden />}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </SettingsSection>
  );
}

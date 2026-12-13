'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { SettingsSection, SettingsSkeleton } from './SettingsSection';
import { StatusBadge } from './StatusBadge';
import { IconCheck, IconClock, IconExternalLink, IconGlobe } from './icons';

interface PendingDomain {
  hostname: string;
  dns: 'NOT_CONFIGURED' | 'CORRECT' | 'INCORRECT';
  httpsOk: boolean;
}

interface PanelDomainInfo {
  currentHostname: string | null;
  publicIp: string | null;
  cloudflareConnected: boolean;
  pending: PendingDomain | null;
}

const DNS_LABEL: Record<PendingDomain['dns'], string> = {
  NOT_CONFIGURED: 'sem registro DNS ainda',
  CORRECT: 'DNS ok',
  INCORRECT: 'DNS aponta pro lugar errado',
};

/** Troca do domínio do próprio painel Velix — fluxo em duas etapas pra nunca
 * arriscar deixar o painel inacessível: primeiro cria um domínio "candidato"
 * (rota no Traefik + DNS na Cloudflare) que roda em paralelo ao domínio atual
 * sem mexer em nada mais; só depois que ele responde em HTTPS de verdade é
 * que "promover" troca VELIX_DOMAIN/WEB_ORIGIN e reinicia api+web — e se isso
 * não confirmar funcionando, o backend desfaz sozinho. */
export function PanelDomainCard() {
  const [info, setInfo] = useState<PanelDomainInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hostname, setHostname] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<'cancel' | 'promote' | null>(null);
  const [confirmPromote, setConfirmPromote] = useState(false);

  function load() {
    apiFetch<PanelDomainInfo>('/settings/panel-domain')
      .then((d) => {
        setInfo(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar o domínio do painel'));
  }

  useEffect(load, []);
  // Enquanto há um candidato pendente, o DNS/certificado ainda podem estar
  // propagando/emitindo — reconfere sozinho em vez do usuário ter que ficar
  // clicando "verificar de novo" até resolver.
  useAutoRefresh(load, info?.pending ? 15_000 : 60_000);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setAdding(true);
    try {
      const updated = await apiFetch<PanelDomainInfo>('/settings/panel-domain/candidate', {
        method: 'POST',
        body: JSON.stringify({ hostname: hostname.trim() }),
      });
      setInfo(updated);
      setHostname('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao adicionar domínio candidato');
    } finally {
      setAdding(false);
    }
  }

  async function handleCancel() {
    setError(null);
    setBusy('cancel');
    try {
      setInfo(await apiFetch<PanelDomainInfo>('/settings/panel-domain/candidate', { method: 'DELETE' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao cancelar o domínio candidato');
    } finally {
      setBusy(null);
    }
  }

  async function handlePromote() {
    setError(null);
    setBusy('promote');
    setConfirmPromote(false);
    try {
      // Restart sequencial de api+web no servidor + esperar confirmar HTTPS
      // no domínio novo (com possível nova tentativa) demora bem mais que o
      // padrão de 20s — ver comentário em apiFetch.
      setInfo(await apiFetch<PanelDomainInfo>('/settings/panel-domain/promote', { method: 'POST' }, 120_000));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao promover o domínio — veja os detalhes acima');
      load();
    } finally {
      setBusy(null);
    }
  }

  if (!info) {
    return (
      <SettingsSection icon={IconGlobe} tone="sky" title="Domínio do painel" description="Endereço em que o Velix responde.">
        {error ? <Alert variant="error">{error}</Alert> : <SettingsSkeleton rows={1} />}
      </SettingsSection>
    );
  }

  const pending = info.pending;
  const canPromote = !!pending && pending.dns === 'CORRECT' && pending.httpsOk;

  return (
    <SettingsSection
      icon={IconGlobe}
      tone="sky"
      title="Domínio do painel"
      description={
        info.currentHostname
          ? 'Troque com segurança: o domínio novo roda em paralelo e só vira o principal depois de responder em HTTPS.'
          : 'Este Velix foi instalado sem domínio (acesso só por IP/porta) — trocar de domínio não está disponível aqui.'
      }
    >
      {info.currentHostname && (
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-3 dark:border-slate-700 dark:bg-white/[0.02]">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="section-label">Endereço atual</p>
            <p className="truncate font-mono text-sm font-medium text-slate-800 dark:text-slate-100">{info.currentHostname}</p>
          </div>
          <a href={`https://${info.currentHostname}`} target="_blank" rel="noreferrer" className="icon-btn" aria-label="Abrir em nova aba">
            <IconExternalLink className="h-4 w-4" />
          </a>
        </div>
      )}

      {error && <Alert variant="error">{error}</Alert>}

      {info.currentHostname && !info.cloudflareConnected && (
        <Alert variant="warning">Conecte uma conta Cloudflare (em Domínios) antes de trocar o domínio — o certificado SSL automático depende dela.</Alert>
      )}

      {info.currentHostname && !pending && (
        <form onSubmit={handleAdd}>
          <label className="field-label" htmlFor="panel-domain">Novo domínio</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="panel-domain"
              required
              placeholder="painel.suaempresa.com"
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              disabled={!info.cloudflareConnected}
              className="input"
            />
            <button type="submit" disabled={adding || !info.cloudflareConnected} className="whitespace-nowrap btn-primary px-4 py-2 text-sm">
              {adding ? 'Adicionando...' : 'Adicionar domínio'}
            </button>
          </div>
        </form>
      )}

      {pending && (
        <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate font-mono text-sm font-medium text-slate-800 dark:text-slate-100">{pending.hostname}</span>
            <StatusBadge tone={canPromote ? 'success' : 'warning'}>{canPromote ? 'Pronto pra promover' : 'Ainda verificando...'}</StatusBadge>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-2 text-xs">
            <Check ok={pending.dns === 'CORRECT'} label={DNS_LABEL[pending.dns]} />
            <Check ok={pending.httpsOk} label={pending.httpsOk ? 'HTTPS respondendo' : 'HTTPS ainda não respondeu'} />
          </div>

          {confirmPromote && (
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
              Isso reinicia o painel por alguns segundos e {info.currentHostname} para de funcionar. Confirma?
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {!confirmPromote ? (
              <>
                <button onClick={handleCancel} disabled={busy !== null} className="btn-secondary px-3 py-2 text-xs">
                  {busy === 'cancel' ? 'Cancelando...' : 'Cancelar'}
                </button>
                <button onClick={() => setConfirmPromote(true)} disabled={!canPromote || busy !== null} className="btn-primary px-3 py-2 text-xs">
                  Tornar este o domínio do painel
                </button>
              </>
            ) : (
              <>
                <button onClick={() => setConfirmPromote(false)} disabled={busy !== null} className="btn-secondary px-3 py-2 text-xs">
                  Voltar
                </button>
                <button onClick={handlePromote} disabled={busy !== null} className="btn-primary bg-red-600 px-3 py-2 text-xs hover:bg-red-700">
                  {busy === 'promote' ? 'Trocando...' : 'Sim, trocar agora'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </SettingsSection>
  );
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 ${ok ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'}`}>
      {ok ? <IconCheck className="h-3.5 w-3.5 shrink-0" /> : <IconClock className="h-3.5 w-3.5 shrink-0" />}
      <span className="min-w-0">{label}</span>
    </span>
  );
}

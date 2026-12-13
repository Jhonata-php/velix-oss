'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { ConfirmModal } from './Modal';
import { StatusDot } from './StatusBadge';
import { SettingsEmpty, SettingsSection, SettingsSkeleton } from './SettingsSection';
import { IconPlus, IconTrash, IconBell, IconCheck, IconChevronDown } from './icons';
import { fmtDateTime } from '@/lib/time';

type ChannelType = 'discord' | 'telegram' | 'webhook';

interface AlertChannel {
  id: string;
  label: string;
  type: ChannelType;
  enabled: boolean;
  createdAt: string;
}

interface AlertDelivery {
  id: string;
  channelId: string;
  title: string;
  ok: boolean;
  error: string | null;
  sentAt: string;
}

const TYPE_LABEL: Record<ChannelType, string> = { discord: 'Discord', telegram: 'Telegram', webhook: 'Webhook' };
const TYPE_TONE: Record<ChannelType, string> = {
  discord: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
  telegram: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  webhook: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
};

/**
 * Destinos de alerta — Discord, Telegram ou webhook genérico.
 *
 * O backend (checagem a cada 5 minutos: servidor fora do ar, disco acima de
 * 90%, aplicação em erro, backup sem sucesso há 2+ dias) já existia desde a
 * v1.8.0; esta tela é o que faltava para configurá-lo de fato.
 */
export function AlertsCard() {
  const [channels, setChannels] = useState<AlertChannel[] | null>(null);
  const [recent, setRecent] = useState<AlertDelivery[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ id: string; ok: boolean; error?: string } | null>(null);
  const [removing, setRemoving] = useState<AlertChannel | null>(null);

  const [type, setType] = useState<ChannelType>('discord');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');

  function load() {
    apiFetch<{ channels: AlertChannel[]; recent: AlertDelivery[] }>('/alerts/channels')
      .then((r) => {
        setChannels(r.channels);
        setRecent(r.recent);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }
  useEffect(load, []);

  function resetForm() {
    setLabel('');
    setUrl('');
    setBotToken('');
    setChatId('');
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const config = type === 'telegram' ? { botToken: botToken.trim(), chatId: chatId.trim() } : { url: url.trim() };
      await apiFetch('/alerts/channels', { method: 'POST', body: JSON.stringify({ label: label.trim(), type, config }) });
      setAdding(false);
      resetForm();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao adicionar destino');
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(channel: AlertChannel) {
    setTesting(channel.id);
    setTestResult(null);
    try {
      await apiFetch(`/alerts/channels/${channel.id}/test`, { method: 'POST' });
      setTestResult({ id: channel.id, ok: true });
    } catch (err) {
      setTestResult({ id: channel.id, ok: false, error: err instanceof Error ? err.message : 'Falha no envio' });
    } finally {
      setTesting(null);
      load();
    }
  }

  async function handleRemove() {
    if (!removing) return;
    try {
      await apiFetch(`/alerts/channels/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover');
      setRemoving(null);
    }
  }

  // 403 é o caso normal pra quem não é admin.
  if (error?.includes('permissão') || error?.includes('administradores')) return null;

  return (
    <SettingsSection
      icon={IconBell}
      tone="rose"
      title="Canais de alerta"
      description="Avisa quando um servidor cai, o disco passa de 90%, uma aplicação entra em erro, ou o backup fica 2 dias sem sucesso."
      actions={
        !adding && (
          <button onClick={() => setAdding(true)} className="btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
            <IconPlus className="h-3.5 w-3.5" aria-hidden />
            Adicionar canal
          </button>
        )
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {/* O push do app sai pelo Velix Cloud, que pode estar justo no servidor
          que caiu (cluster); Telegram/Discord/webhook saem direto do vigia de
          cada servidor e o e-mail de "sem sinal" sai do Velix Cloud. */}
      {channels && !channels.some((c) => c.enabled) && (
        <Alert variant="warning" title="Tenha um aviso que não dependa dos seus servidores">
          A notificação no celular passa pelo Velix Cloud — se ele estiver no servidor que caiu, o aviso só chega quando ele voltar. Adicione um canal
          Telegram (ou Discord): ele sai direto do vigia do servidor que continua de pé. Com a licença vinculada à sua conta (aba Licença), o Velix
          Cloud também manda e-mail quando este painel fica sem sinal.
        </Alert>
      )}

      {adding && (
        <form onSubmit={handleCreate} className="form-box">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Novo canal</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="field-label">Nome</span>
              <input required value={label} onChange={(e) => setLabel(e.target.value)} className="input" placeholder="Meu Discord" />
            </label>
            <label className="block">
              <span className="field-label">Tipo</span>
              <select value={type} onChange={(e) => setType(e.target.value as ChannelType)} className="input">
                <option value="discord">Discord</option>
                <option value="telegram">Telegram</option>
                <option value="webhook">Webhook genérico</option>
              </select>
            </label>
          </div>

          {type === 'telegram' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="field-label">Token do bot</span>
                <input required value={botToken} onChange={(e) => setBotToken(e.target.value)} className="input" placeholder="123456:ABC-..." />
              </label>
              <label className="block">
                <span className="field-label">Chat ID</span>
                <input required value={chatId} onChange={(e) => setChatId(e.target.value)} className="input" placeholder="-100123456789" />
              </label>
            </div>
          ) : (
            <label className="block">
              <span className="field-label">{type === 'discord' ? 'URL do webhook do Discord' : 'URL do webhook'}</span>
              <input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} className="input" placeholder="https://..." />
              <span className="field-hint">Só https — em http o conteúdo do alerta viajaria em texto puro.</span>
            </label>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                resetForm();
              }}
              className="btn-ghost px-3 py-2 text-xs"
            >
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="btn-primary px-3.5 py-2 text-xs">
              {saving ? 'Salvando...' : 'Salvar canal'}
            </button>
          </div>
        </form>
      )}

      {!channels && !error && <SettingsSkeleton rows={2} />}

      {channels && channels.length > 0 && (
        <div className="list-box">
          {channels.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-3 px-3.5 py-3 sm:flex-nowrap">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TYPE_TONE[c.type]}`}>
                <IconBell className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{c.label}</p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {TYPE_LABEL[c.type]}
                  {testResult?.id === c.id && (
                    <span className={testResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}>
                      {' · '}
                      {testResult.ok ? (
                        <>
                          <IconCheck className="inline h-3.5 w-3.5" /> teste enviado
                        </>
                      ) : (
                        (testResult.error ?? 'falhou')
                      )}
                    </span>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <button onClick={() => handleTest(c)} disabled={testing === c.id} className="btn-secondary px-2.5 py-1.5 text-xs">
                  {testing === c.id ? 'Enviando...' : 'Testar'}
                </button>
                <button onClick={() => setRemoving(c)} aria-label={`Remover ${c.label}`} className="icon-btn-danger">
                  <IconTrash className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {channels && channels.length === 0 && !adding && (
        <SettingsEmpty icon={IconBell} title="Nenhum canal configurado" description="Os alertas ainda não têm para onde ir. Adicione um Discord, Telegram ou webhook." />
      )}

      {recent.length > 0 && (
        <details className="group rounded-xl border border-slate-200 dark:border-slate-700">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 [&::-webkit-details-marker]:hidden">
            Últimos envios ({recent.length})
            <IconChevronDown className="h-4 w-4 text-slate-400 transition group-open:rotate-180" />
          </summary>
          <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
            {recent.map((d) => (
              <div key={d.id} className="flex items-center gap-2 px-3.5 py-2 text-xs text-slate-500 dark:text-slate-400" title={d.error ?? undefined}>
                <StatusDot tone={d.ok ? 'success' : 'danger'} className="h-2 w-2" />
                <span className="shrink-0 tabular-nums">{fmtDateTime(d.sentAt)}</span>
                <span className="truncate">{d.title}</span>
              </div>
            ))}
          </div>
        </details>
      )}

      {removing && (
        <ConfirmModal
          title="Remover canal"
          message={`Remover "${removing.label}"? Ele para de receber alertas na hora.`}
          confirmLabel="Remover"
          danger
          onConfirm={handleRemove}
          onCancel={() => setRemoving(null)}
        />
      )}
    </SettingsSection>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from './Alert';
import { IconTrash, IconRefresh } from './icons';
import { SettingsEmpty, SettingsRow, SettingsSection, Switch } from './SettingsSection';

interface ServerResult {
  serverId: string;
  serverName: string;
  imagesReclaimed: string;
  buildCacheReclaimed: string;
  orphanDirs: string[];
  orphanVolumes: string[];
  logsTruncated?: number;
  logRotation?: 'created' | 'exists';
  diskBefore?: { used: number; size: number } | null;
  diskAfter?: { used: number; size: number } | null;
  freed?: string;
  error?: string;
}

function pct(d?: { used: number; size: number } | null) {
  return d ? Math.round((d.used / d.size) * 100) : null;
}

function DiskBar({ before, after }: { before: number | null; after: number | null }) {
  if (after === null) return null;
  const tone = after >= 85 ? 'bg-red-500' : after >= 70 ? 'bg-amber-400' : 'bg-emerald-500';
  return (
    <span className="flex items-center gap-2">
      <span className="relative h-1.5 w-24 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
        {before !== null && before > after && (
          <span className="absolute inset-y-0 left-0 rounded-full bg-slate-400/40" style={{ width: `${before}%` }} />
        )}
        <span className={`absolute inset-y-0 left-0 rounded-full ${tone}`} style={{ width: `${after}%` }} />
      </span>
      <span className="tabular-nums">
        {before !== null && before !== after ? `${before}% → ` : ''}
        {after}%
      </span>
    </span>
  );
}

interface JanitorInfo {
  enabled: boolean;
  scheduledAt: string;
  lastRun: { at: string; trigger: string; perServer: ServerResult[] } | null;
}

/**
 * Limpeza automática de disco (faxineiro).
 *
 * Sem isso, imagem dangling de rebuild de deploy Git, cache de build e
 * pasta/volume órfão acumulavam até o disco encher — o único aviso era o
 * alerta a 90%, quando já era tarde.
 */
export function JanitorCard() {
  const [info, setInfo] = useState<JanitorInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [scheduledAt, setScheduledAt] = useState('04:00');
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);

  function load() {
    apiFetch<JanitorInfo>('/janitor')
      .then((i) => {
        setInfo(i);
        setEnabled(i.enabled);
        setScheduledAt(i.scheduledAt);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }
  useEffect(load, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/janitor/config', { method: 'PATCH', body: JSON.stringify({ enabled, scheduledAt }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar');
    } finally {
      setSaving(false);
    }
  }

  async function runNow() {
    setRunning(true);
    setError(null);
    try {
      // Vários servidores em sequência: leva minutos, não segundos.
      await apiFetch('/janitor/run', { method: 'POST' }, 900_000);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar');
    } finally {
      setRunning(false);
    }
  }

  const last = info?.lastRun;

  return (
    <SettingsSection
      icon={IconTrash}
      tone="amber"
      title="Limpeza automática de disco"
      description={
        <>
          Remove imagens sem uso, cache de build antigo, pastas e volumes órfãos, zera logs de container acima de 100 MB e limpa o journal e o
          cache de pacotes. Também roda sozinha se o disco de algum servidor passar de 85%. Nunca toca em dados de apps nem em apps paradas.
        </>
      }
      actions={
        <button onClick={runNow} disabled={running} className="btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
          <IconRefresh className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} aria-hidden />
          {running ? 'Limpando...' : 'Limpar agora'}
        </button>
      }
      footer={
        <button onClick={save} disabled={saving || !info} className="btn-primary px-4 py-2 text-sm">
          {saving ? 'Salvando...' : 'Salvar'}
        </button>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      <div className="list-box">
        <SettingsRow title="Faxina agendada" description={info?.enabled ? `Ativa — todo dia às ${info.scheduledAt}` : 'Desligada — só roda quando o disco enche ou ao clicar em Limpar agora'}>
          <Switch on={enabled} onChange={setEnabled} label="Faxina agendada" />
        </SettingsRow>
        <SettingsRow title="Horário diário" description="No fuso horário do painel">
          <input
            type="time"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            disabled={!enabled}
            aria-label="Horário diário da limpeza"
            className="input h-9 w-28 disabled:opacity-50"
          />
        </SettingsRow>
      </div>

      {last ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-white/[0.02]">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100">Última limpeza · {relativeTime(last.at)}</p>
            <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {last.trigger === 'manual' ? 'manual' : last.trigger === 'scheduled' ? 'agendada' : 'disco cheio'}
            </span>
          </div>
          {last.perServer.length === 0 ? (
            <p className="px-3 py-3 text-xs text-slate-400">Nenhum servidor com Docker.</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {last.perServer.map((s) => (
                <li key={s.serverId} className="px-3.5 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-700 dark:text-slate-200">{s.serverName}</span>
                    {s.error ? (
                      <span className="text-red-500">falhou</span>
                    ) : (
                      <span className="flex items-center gap-3 text-slate-500">
                        <DiskBar before={pct(s.diskBefore)} after={pct(s.diskAfter)} />
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">{s.freed ? `−${s.freed}` : ''}</span>
                      </span>
                    )}
                  </div>
                  {s.error ? (
                    <p className="mt-1 break-words text-red-500/90">{s.error}</p>
                  ) : (
                    <p className="mt-1 text-slate-400">
                      {[
                        `imagens ${s.imagesReclaimed || '0B'}`,
                        `cache ${s.buildCacheReclaimed || '0B'}`,
                        s.logsTruncated ? `${s.logsTruncated} log${s.logsTruncated === 1 ? '' : 's'} grande${s.logsTruncated === 1 ? '' : 's'} zerado${s.logsTruncated === 1 ? '' : 's'}` : null,
                        s.orphanDirs.length ? `pastas órfãs: ${s.orphanDirs.join(', ')}` : null,
                        s.orphanVolumes.length ? `volumes órfãos: ${s.orphanVolumes.join(', ')}` : null,
                        s.logRotation === 'created' ? 'rotação de logs do Docker ativada (vale após reiniciar o Docker)' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <SettingsEmpty icon={IconTrash} title="Nenhuma limpeza rodou ainda" description="A primeira faxina acontece no próximo horário agendado, ou agora mesmo em Limpar agora." />
      )}
    </SettingsSection>
  );
}

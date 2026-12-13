'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { relativeTime } from '@/lib/relativeTime';
import { Alert } from './Alert';
import { StatusBadge, StatusDot } from './StatusBadge';
import { SettingsRow, SettingsSection, SettingsSkeleton } from './SettingsSection';
import { IconAlertTriangle, IconCheckCircle, IconChevronDown, IconHardDrive, IconRefresh } from './icons';
import { fmtDateTime } from '@/lib/time';

interface BackupRun {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'RUNNING' | 'SUCCESS' | 'ERROR';
  trigger: string;
  fileName: string | null;
  sizeBytes: number | null;
  error: string | null;
  uploadedRemote?: boolean;
  remoteError?: string | null;
}

interface BackupInfo {
  available: boolean;
  directory: string;
  scheduledAt: string;
  retentionDays: number;
  destinationId?: string | null;
  runs: BackupRun[];
}

function formatSize(bytes: number | null) {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Backup do banco e do .env.
 *
 * O histórico é a parte que importa: um backup agendado que parou de rodar não
 * avisa ninguém — só a ausência de execuções recentes conta essa história. Por
 * isso a última execução aparece em destaque, e não escondida numa lista.
 */
export function BackupCard() {
  const [info, setInfo] = useState<BackupInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('03:15');
  const [retentionDays, setRetentionDays] = useState(14);
  const [saving, setSaving] = useState(false);
  const [destinationId, setDestinationId] = useState('');
  const [destinations, setDestinations] = useState<{ id: string; label: string; protocol: string }[]>([]);

  function load() {
    apiFetch<BackupInfo>('/backups')
      .then((i) => {
        setInfo(i);
        setScheduledAt(i.scheduledAt);
        setRetentionDays(i.retentionDays);
        setDestinationId(i.destinationId ?? '');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }
  useEffect(load, []);
  useEffect(() => {
    apiFetch<{ id: string; label: string; protocol: string }[]>('/backup-destinations')
      .then(setDestinations)
      .catch(() => {});
  }, []);

  async function runNow() {
    setRunning(true);
    setError(null);
    try {
      await apiFetch('/backups/run', { method: 'POST' });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar');
    } finally {
      setRunning(false);
    }
  }

  async function saveSchedule() {
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
      setError('Retenção precisa ser um número inteiro entre 1 e 365 dias.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/backups/config', { method: 'PATCH', body: JSON.stringify({ scheduledAt, retentionDays, destinationId: destinationId || null }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar agendamento');
    } finally {
      setSaving(false);
    }
  }

  const last = info?.runs[0];
  const lastSuccess = info?.runs.find((r) => r.status === 'SUCCESS');
  // Mais de dois dias sem sucesso com agendamento diário significa que algo
  // parou — vale gritar, não esperar o usuário reparar sozinho.
  const stale = lastSuccess ? Date.now() - new Date(lastSuccess.startedAt).getTime() > 2 * 86400_000 : true;

  const tone = (r: BackupRun) => (r.status === 'SUCCESS' ? 'success' : r.status === 'ERROR' ? 'danger' : 'info') as 'success' | 'danger' | 'info';

  return (
    <SettingsSection
      icon={IconHardDrive}
      tone="emerald"
      title="Backup do painel"
      description={
        <>
          Banco de dados e <code className="rounded bg-slate-100 px-1 text-[12px] dark:bg-slate-800">.env</code> do Velix todo dia às {info?.scheduledAt ?? '03:15'}, mantidos por{' '}
          {info?.retentionDays ?? 14} dias.
        </>
      }
      actions={
        info?.available && (
          <button onClick={runNow} disabled={running} className="btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
            <IconRefresh className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} aria-hidden />
            {running ? 'Executando...' : 'Fazer agora'}
          </button>
        )
      }
      footer={
        info?.available && (
          <button onClick={saveSchedule} disabled={saving} className="btn-primary px-4 py-2 text-sm">
            {saving ? 'Salvando...' : 'Salvar agendamento'}
          </button>
        )
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {!info && !error && <SettingsSkeleton rows={2} />}

      {info && !info.available && (
        <Alert variant="warning">Indisponível nesta instalação — o diretório do Velix não está montado na API. Rode o instalador novamente.</Alert>
      )}

      {info?.available && (
        <>
          {last && (
            <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-700 dark:bg-white/[0.02]">
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  last.status === 'SUCCESS' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : last.status === 'ERROR' ? 'bg-red-500/10 text-red-500' : 'bg-sky-500/10 text-sky-500'
                }`}
              >
                {last.status === 'SUCCESS' ? <IconCheckCircle className="h-[18px] w-[18px]" /> : last.status === 'ERROR' ? <IconAlertTriangle className="h-[18px] w-[18px]" /> : <IconRefresh className="h-[18px] w-[18px] animate-spin" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100">Último backup · {relativeTime(last.startedAt)}</p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {last.error ??
                    [
                      formatSize(last.sizeBytes),
                      last.trigger === 'manual' ? 'manual' : 'agendado',
                      last.uploadedRemote ? 'copiado para o destino externo' : last.remoteError ? `envio externo falhou: ${last.remoteError}` : 'só local',
                    ].join(' · ')}
                </p>
              </div>
              <StatusBadge tone={tone(last)}>{last.status === 'SUCCESS' ? 'concluído' : last.status === 'ERROR' ? 'falhou' : 'rodando'}</StatusBadge>
            </div>
          )}

          {stale && (
            <Alert variant="warning" title="Nenhum backup recente">
              {lastSuccess
                ? `O último com sucesso foi ${relativeTime(lastSuccess.startedAt)}. Verifique se o agendamento está rodando.`
                : 'Nenhum backup foi concluído ainda. Use "Fazer agora" para testar.'}
            </Alert>
          )}

          <div className="list-box">
            <SettingsRow title="Horário diário" description="No fuso horário do painel">
              <input type="time" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} aria-label="Horário diário do backup" className="input h-9 w-28" />
            </SettingsRow>
            <SettingsRow title="Retenção" description="Backups mais antigos que isso são apagados">
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  aria-label="Retenção em dias"
                  className="input h-9 w-20 text-right"
                />
                <span className="text-xs text-slate-500">dias</span>
              </div>
            </SettingsRow>
            <SettingsRow
              stack
              title="Cópia fora do servidor"
              description={
                destinationId ? (
                  <span className="text-amber-600 dark:text-amber-400">O .env vai junto (sem ele o banco não abre) — use um destino só seu, com acesso restrito.</span>
                ) : destinations.length === 0 ? (
                  'Cadastre um destino FTP, SFTP ou S3 em “Destinos de backup” abaixo.'
                ) : (
                  'Protege contra a perda do disco do servidor.'
                )
              }
            >
              <select value={destinationId} onChange={(e) => setDestinationId(e.target.value)} aria-label="Cópia fora do servidor" className="input h-9 sm:w-64">
                <option value="">Só neste servidor (não recomendado)</option>
                {destinations.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label} ({d.protocol.toUpperCase()})
                  </option>
                ))}
              </select>
            </SettingsRow>
          </div>

          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Os arquivos ficam em <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">{info.directory}</code>, no host
            {info.destinationId
              ? ' e uma cópia vai para o destino externo a cada backup.'
              : <>. Isso protege contra engano e falha de container, mas <strong>não contra perda do disco</strong> — escolha uma cópia fora do servidor acima.</>}
          </p>

          {info.runs.length > 1 && (
            <details className="group rounded-xl border border-slate-200 dark:border-slate-700">
              <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 [&::-webkit-details-marker]:hidden">
                Histórico ({info.runs.length})
                <IconChevronDown className="h-4 w-4 text-slate-400 transition group-open:rotate-180" />
              </summary>
              <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                {info.runs.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs">
                    <span className="flex min-w-0 items-center gap-2 text-slate-500 dark:text-slate-400">
                      <StatusDot tone={tone(r)} className="h-2 w-2" />
                      <span className="truncate">{fmtDateTime(r.startedAt)}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">{formatSize(r.sizeBytes)}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </SettingsSection>
  );
}

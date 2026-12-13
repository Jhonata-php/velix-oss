'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import type { BackupDestinationSummary } from '@/lib/types';
import { Alert } from './Alert';
import { ConfirmModal } from './Modal';
import { IconHardDrive, IconPlus, IconTrash } from './icons';
import { SettingsEmpty, SettingsSection, SettingsSkeleton } from './SettingsSection';

/**
 * Destinos FTP/SFTP/S3 salvos pra onde um backup de banco pode ser enviado —
 * mesmo padrão visual/de uso de GitAccountsCard: listar, adicionar, remover.
 * Sem edição — pra trocar, remove e cadastra de novo (senha/secret key nunca
 * volta em claro, então não daria pra pré-preencher um formulário de edição mesmo).
 */
export function BackupDestinationsCard() {
  const [destinations, setDestinations] = useState<BackupDestinationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<BackupDestinationSummary | null>(null);

  const [label, setLabel] = useState('');
  const [protocol, setProtocol] = useState<'sftp' | 'ftps' | 'ftp' | 's3'>('sftp');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remotePath, setRemotePath] = useState('/');
  const [bucket, setBucket] = useState('');
  const [region, setRegion] = useState('us-east-1');

  function load() {
    apiFetch<BackupDestinationSummary[]>('/backup-destinations')
      .then(setDestinations)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }

  useEffect(load, []);

  function resetForm() {
    setLabel('');
    setHost('');
    setUsername('');
    setPassword('');
    setRemotePath('/');
    setPort(protocol === 'sftp' ? 22 : 21);
    setBucket('');
    setRegion('us-east-1');
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body =
        protocol === 's3'
          ? { label: label.trim(), protocol, host: host.trim() || undefined, username: username.trim(), password, remotePath: remotePath.trim() || '/', bucket: bucket.trim(), region: region.trim() || 'us-east-1' }
          : { label: label.trim(), protocol, host: host.trim(), port, username: username.trim(), password, remotePath: remotePath.trim() || '/' };
      await apiFetch('/backup-destinations', { method: 'POST', body: JSON.stringify(body) });
      setAdding(false);
      resetForm();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar o destino');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    if (!removing) return;
    setSaving(true);
    try {
      await apiFetch(`/backup-destinations/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection
      icon={IconHardDrive}
      tone="emerald"
      title="Destinos de backup"
      description="Servidores SFTP/FTPS/FTP ou bucket S3 pra onde um backup pode ser enviado."
      actions={
        !adding && (
          <button onClick={() => setAdding(true)} className="btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 text-xs">
            <IconPlus className="h-3.5 w-3.5" aria-hidden />
            Adicionar destino
          </button>
        )
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {destinations === null && !error && <SettingsSkeleton rows={1} />}
      {destinations?.length === 0 && !adding && (
        <SettingsEmpty icon={IconHardDrive} title="Nenhum destino configurado" description="Guarde uma cópia dos backups fora deste servidor — em outro servidor por SFTP ou num bucket S3, R2, B2 ou MinIO." />
      )}

      {destinations && destinations.length > 0 && (
        <div className="list-box">
          {destinations.map((d) => (
            <div key={d.id} className="flex items-center gap-3 px-3.5 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {d.protocol}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{d.label}</p>
                <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {d.protocol === 's3'
                    ? `${d.bucket}${d.region ? ` (${d.region})` : ''}${d.remotePath && d.remotePath !== '/' ? ` · ${d.remotePath}` : ''}`
                    : `${d.username}@${d.host}:${d.port}${d.remotePath}`}
                </p>
              </div>
              <button onClick={() => setRemoving(d)} className="icon-btn-danger" aria-label="Remover destino">
                <IconTrash className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}

      {adding && (
        <form onSubmit={handleSave} className="form-box">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Novo destino</p>
          <label className="block">
            <span className="field-label">Rótulo</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="ex.: Servidor de backup" className="input" required />
          </label>

          <label className="block">
            <span className="field-label">Protocolo</span>
            <select
              value={protocol}
              onChange={(e) => {
                const next = e.target.value as 'sftp' | 'ftps' | 'ftp' | 's3';
                setProtocol(next);
                setPort(next === 'sftp' ? 22 : 21);
              }}
              className="input"
            >
              <option value="sftp">SFTP (recomendado)</option>
              <option value="ftps">FTPS (FTP com criptografia)</option>
              <option value="ftp">FTP sem criptografia</option>
              <option value="s3">S3 (ou compatível)</option>
            </select>
          </label>

          {protocol === 's3' ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="field-label">Bucket</span>
                  <input value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="meu-bucket" className="input" required />
                </label>
                <label className="block">
                  <span className="field-label">Região</span>
                  <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" className="input" />
                </label>
              </div>

              <label className="block">
                <span className="field-label">Endpoint customizado</span>
                <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="opcional — MinIO, R2, B2... (em branco usa a AWS)" className="input" />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="field-label">Access key ID</span>
                  <input value={username} onChange={(e) => setUsername(e.target.value)} className="input" required />
                </label>
                <label className="block">
                  <span className="field-label">Secret access key</span>
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="input" required />
                </label>
              </div>

              <label className="block">
                <span className="field-label">Prefixo (opcional)</span>
                <input value={remotePath} onChange={(e) => setRemotePath(e.target.value)} placeholder="/" className="input" />
              </label>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="field-label">Host</span>
                  <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="backup.seudominio.com" className="input" required />
                </label>
                <label className="block">
                  <span className="field-label">Porta</span>
                  <input type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} className="input" required />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="field-label">Usuário</span>
                  <input value={username} onChange={(e) => setUsername(e.target.value)} className="input" required />
                </label>
                <label className="block">
                  <span className="field-label">Senha</span>
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="input" required />
                </label>
              </div>

              <label className="block">
                <span className="field-label">Diretório remoto</span>
                <input value={remotePath} onChange={(e) => setRemotePath(e.target.value)} placeholder="/" className="input" />
              </label>
            </>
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
              {saving ? 'Salvando...' : 'Salvar destino'}
            </button>
          </div>
        </form>
      )}

      {removing && (
        <ConfirmModal
          title="Remover destino"
          message={`Remover "${removing.label}"? Bancos configurados pra usar esse destino passam a fazer backup só localmente.`}
          confirmLabel="Remover"
          danger
          loading={saving}
          onConfirm={handleRemove}
          onCancel={() => setRemoving(null)}
        />
      )}
    </SettingsSection>
  );
}

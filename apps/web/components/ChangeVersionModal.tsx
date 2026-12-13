'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { Modal } from './Modal';

const tagOf = (image: string) => (image.lastIndexOf(':') > image.lastIndexOf('/') ? image.slice(image.lastIndexOf(':') + 1) : 'latest');

/** Atualiza (ou volta) a versão de um app do catálogo já instalado. */
export function ChangeVersionModal({
  projectId,
  deploymentId,
  slug,
  title,
  currentImage,
  onClose,
  onDone,
}: {
  projectId: string;
  deploymentId: string;
  slug: string;
  title: string;
  /** Imagem do serviço principal como está agora. */
  currentImage: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const current = tagOf(currentImage);
  const [options, setOptions] = useState<string[] | null>(null);
  const [choice, setChoice] = useState('');
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    apiFetch<{ options: string[] }>(`/catalog/applications/${slug}/versions`)
      .then((r) => setOptions(r.options))
      .catch(() => setOptions([]));
  }, [slug]);

  // Família de containers (Zabbix...) usa só o número da versão; o servidor aplica nas imagens certas.
  const currentNumber = current.match(/\d+(\.\d+)+/)?.[0] ?? current;
  const list = (options ?? []).filter((v) => v !== current && v !== currentNumber);
  const chosen = choice || list[0] || '';

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/applications/${projectId}/deployments/${deploymentId}/version`, { method: 'POST', body: JSON.stringify({ imageTag: chosen.trim() }) });
      setStarted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar.');
    } finally {
      setBusy(false);
    }
  }

  if (started)
    return (
      <Modal title="Atualizando…" onClose={onDone}>
        <p className="text-sm text-slate-500">
          {title} está sendo atualizado para <span className="font-mono font-medium text-slate-800 dark:text-slate-100">{chosen}</span>. O Velix baixa a versão nova e reinicia os containers; pode levar alguns minutos. Acompanhe o status do projeto.
        </p>
        <div className="mt-4 flex justify-end">
          <button onClick={onDone} className="btn-primary px-4 py-2 text-sm">
            Entendi
          </button>
        </div>
      </Modal>
    );

  return (
    <Modal title={`Versão do ${title}`} onClose={onClose} closeDisabled={busy}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">
          Versão atual: <span className="font-mono font-medium text-slate-800 dark:text-slate-100">{currentNumber}</span>
        </p>
        {error && <Alert variant="error">{error}</Alert>}
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-slate-500">Atualizar para</span>
          {!options ? (
            <p className="text-xs text-slate-400">Buscando versões…</p>
          ) : manual || list.length === 0 ? (
            <input className="input font-mono" placeholder="ex.: 7.4.15" value={choice} onChange={(e) => setChoice(e.target.value)} autoFocus />
          ) : (
            <select className="input font-mono" value={chosen} onChange={(e) => (e.target.value === '__outra' ? (setManual(true), setChoice('')) : setChoice(e.target.value))}>
              {list.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
              <option value="__outra">Outra versão (digitar)</option>
            </select>
          )}
        </label>
        <Alert variant="warning">Faça um backup antes de subir de versão grande. Voltar para uma versão mais antiga nem sempre é possível, pois o app pode ter migrado os dados.</Alert>
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="btn-secondary px-4 py-2 text-sm" disabled={busy}>
            Cancelar
          </button>
          <button onClick={submit} className="btn-primary px-4 py-2 text-sm" disabled={busy || !chosen.trim()}>
            {busy ? 'Atualizando…' : 'Atualizar'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

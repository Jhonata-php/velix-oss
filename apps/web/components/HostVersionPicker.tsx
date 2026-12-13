'use client';

import type { HostAppVersion } from '@/lib/types';

export const CUSTOM_VERSION = '__custom__';

export interface HostVersionChoice {
  version: string;
  installerUrl: string;
  installerSha256: string;
}

/** Mesma regra da API (host-apps.util, networkGeneration): a 6 é a do Network 11. */
export function networkOf(version: string) {
  const major = Number(version.replace(/^v/, '').split('.')[0]);
  return major >= 6 ? 'Network 11 (PostgreSQL)' : 'Network 9/10 (MongoDB)';
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Valor pronto pra mandar: versão do feed, ou o link oficial colado (com sha256). */
export function choiceParams(c: HostVersionChoice) {
  return c.version === CUSTOM_VERSION ? { installerUrl: c.installerUrl.trim(), installerSha256: c.installerSha256.trim() } : { version: c.version };
}

export function choiceValid(c: HostVersionChoice) {
  if (c.version !== CUSTOM_VERSION) return !!c.version;
  return /^https:\/\/(fw-download\.ubnt\.com|dl\.ui\.com)\//.test(c.installerUrl.trim()) && /^[a-fA-F0-9]{64}$/.test(c.installerSha256.trim());
}

/**
 * Versões estáveis do feed oficial da Ubiquiti + "Outra versão": o link do
 * instalador colado das notas de versão (UniFi OS Server 6 / Network 11 em
 * Early Access ainda não sai no feed estável), sempre com o SHA256.
 */
export function HostVersionPicker({
  versions,
  installed,
  value,
  onChange,
  platform,
}: {
  versions: HostAppVersion[];
  installed?: string | null;
  value: HostVersionChoice;
  onChange: (v: HostVersionChoice) => void;
  platform: string;
}) {
  const latest = versions[0]?.version;
  const custom = value.version === CUSTOM_VERSION;
  const hasSix = versions.some((v) => Number(v.version.split('.')[0]) >= 6);
  return (
    <div className="space-y-2">
      <select value={value.version} onChange={(e) => onChange({ ...value, version: e.target.value })} className="input">
        {versions.map((v) => (
          <option key={v.version} value={v.version}>
            UniFi OS Server {v.version} · {networkOf(v.version)}
            {v.createdAt ? ` — ${formatDate(v.createdAt)}` : ''}
            {v.version === latest ? ' (mais nova)' : ''}
            {v.version === installed ? ' — instalada' : ''}
          </option>
        ))}
        <option value={CUSTOM_VERSION}>Outra versão (link oficial do instalador)…</option>
      </select>
      {custom ? (
        <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700 dark:text-slate-200">Link do instalador ({platform})</span>
            <input
              value={value.installerUrl}
              onChange={(e) => onChange({ ...value, installerUrl: e.target.value })}
              className="input font-mono text-xs"
              placeholder={`https://fw-download.ubnt.com/data/unifi-os-server/…-${platform}-6.x.y-…`}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700 dark:text-slate-200">SHA256</span>
            <input
              value={value.installerSha256}
              onChange={(e) => onChange({ ...value, installerSha256: e.target.value })}
              className="input font-mono text-xs"
              placeholder="64 caracteres, das notas de versão"
            />
          </label>
          <p className="text-xs text-slate-400">
            Copie das notas de versão do UniFi OS Server em community.ui.com (Releases). Só links da Ubiquiti são aceitos, e o arquivo é conferido pelo SHA256 antes de rodar. Nessa
            versão o atualizador automático da Ubiquiti fica desligado.
          </p>
        </div>
      ) : (
        <p className="text-xs text-slate-400">
          Versões estáveis do feed oficial da Ubiquiti, conferidas por SHA256 antes de instalar.{' '}
          {value.version === latest ? 'Na mais nova, o atualizador automático da Ubiquiti fica ligado.' : 'Numa versão anterior, o Velix desliga o atualizador automático pra ela não pular sozinha.'}
          {!hasSix && ' O UniFi Network 11 precisa do UniFi OS Server 6, que ainda não está no feed estável — use "Outra versão" com o link oficial.'}
        </p>
      )}
    </div>
  );
}

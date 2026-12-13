'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { CatalogApplicationDetail, HostPrecheck, ServerSummary } from '@/lib/types';
import { Modal } from './Modal';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { AppIcon } from './AppIcon';
import { InstallLogModal } from './InstallLogModal';
import { HostVersionPicker, choiceParams, choiceValid, type HostVersionChoice } from './HostVersionPicker';
import { IconAlertTriangle, IconCheckCircle, IconX } from './icons';

interface Props {
  slug: string;
  /** Chegando de dentro de um projeto: instala NESSE projeto. */
  applicationId?: string;
  projectServerId?: string;
  onClose: () => void;
}

const LEVEL_ICON = {
  ok: <IconCheckCircle className="h-4 w-4 text-emerald-500" aria-hidden />,
  warn: <IconAlertTriangle className="h-4 w-4 text-amber-500" aria-hidden />,
  block: <IconX className="h-4 w-4 text-red-500" aria-hidden />,
};

/**
 * Instalação de um app "instalação oficial no servidor" (UniFi OS Server):
 * escolhe o servidor, roda a pré-checagem (SO, recursos, portas, Podman,
 * servidor compartilhado), escolhe a versão do feed oficial da Ubiquiti e os
 * domínios (interface + adoção) e acompanha o instalador ao vivo pelo /ops.
 */
export function HostInstallWizard({ slug, applicationId, projectServerId, onClose }: Props) {
  const router = useRouter();
  const [app, setApp] = useState<CatalogApplicationDetail | null>(null);
  const [servers, setServers] = useState<ServerSummary[] | null>(null);
  const [serverId, setServerId] = useState(projectServerId ?? '');
  const [projectName, setProjectName] = useState('UniFi');
  const [check, setCheck] = useState<HostPrecheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<HostVersionChoice>({ version: '', installerUrl: '', installerSha256: '' });
  const [uiHostname, setUiHostname] = useState('');
  const [informHostname, setInformHostname] = useState('');
  const [informTouched, setInformTouched] = useState(false);
  const [ackWarnings, setAckWarnings] = useState(false);
  const [running, setRunning] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    apiFetch<CatalogApplicationDetail>(`/catalog/applications/${slug}`).then(setApp).catch((e) => setError(e.message));
    apiFetch<ServerSummary[]>('/servers')
      .then((list) => {
        setServers(list);
        if (!projectServerId) setServerId((cur) => cur || list.find((s) => s.status === 'ONLINE' && !s.isLocal)?.id || list[0]?.id || '');
      })
      .catch((e) => setError(e.message));
  }, [slug, projectServerId]);

  async function runCheck() {
    if (!serverId) return;
    setChecking(true);
    setError(null);
    setCheck(null);
    setAckWarnings(false);
    try {
      const r = await apiFetch<HostPrecheck>(`/host-apps/catalog/${slug}/precheck/${serverId}`, {}, 90_000);
      setCheck(r);
      setChoice((c) => ({ ...c, version: r.versions[0]?.version ?? '__custom__' }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha na pré-checagem');
    } finally {
      setChecking(false);
    }
  }

  // Domínio de adoção sugerido a partir do da interface, até a pessoa mexer nele.
  useEffect(() => {
    if (!informTouched) setInformHostname(uiHostname.trim() ? `inform.${uiHostname.trim().toLowerCase()}` : '');
  }, [uiHostname, informTouched]);

  const warnings = check?.items.filter((i) => i.level === 'warn') ?? [];
  const canInstall = !!check?.ok && choiceValid(choice) && (warnings.length === 0 || ackWarnings) && (!uiHostname.trim() || !!check?.traefikInstalled);
  const label = choice.version === '__custom__' ? 'versão do link' : choice.version;

  if (running) {
    return (
      <InstallLogModal
        serverId={serverId}
        op="host-install"
        params={running}
        title={`Instalando ${app?.name ?? slug} ${label}`}
        onClose={onClose}
        onDone={(ok, result) => {
          const id = (result as { applicationId?: string } | null)?.applicationId;
          if (ok && id) router.push(`/projects/${id}`);
        }}
      />
    );
  }

  return (
    <Modal
      title={`Instalar ${app?.name ?? ''}`}
      onClose={onClose}
      maxWidth="max-w-2xl"
      icon={app ? <AppIcon icon={app.icon} name={app.name} size="sm" /> : undefined}
      description="Instalação oficial do fabricante direto no servidor — fora do Docker do Velix."
    >
      <div className="space-y-5">
        {error && <Alert variant="error">{error}</Alert>}

        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">1. Servidor</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Servidor</span>
              {servers === null ? (
                <Skeleton className="h-9" />
              ) : (
                <select
                  value={serverId}
                  disabled={!!projectServerId}
                  onChange={(e) => {
                    setServerId(e.target.value);
                    setCheck(null);
                  }}
                  className="input"
                >
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.isLocal ? ' (servidor do painel)' : ''}
                      {s.status !== 'ONLINE' ? ` — ${s.status.toLowerCase()}` : ''}
                    </option>
                  ))}
                </select>
              )}
            </label>
            {!applicationId && (
              <label className="block text-sm">
                <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Nome do projeto</span>
                <input value={projectName} onChange={(e) => setProjectName(e.target.value)} className="input" placeholder="ex.: UniFi da empresa" />
              </label>
            )}
          </div>
          {app?.host && (
            <p className="text-xs text-slate-400">
              Mínimo {app.host.minResources.cpus} vCPU, {app.host.minResources.memoryMb / 1024} GB de RAM e {app.host.minResources.diskGb} GB livres — recomendado{' '}
              {app.host.recommendedResources.cpus} vCPU, {app.host.recommendedResources.memoryMb / 1024} GB e {app.host.recommendedResources.diskGb} GB. A Ubiquiti
              recomenda um servidor dedicado.
            </p>
          )}
          <button onClick={runCheck} disabled={!serverId || checking} className="btn-secondary px-3.5 py-2 text-sm">
            {checking ? 'Checando o servidor…' : check ? 'Checar de novo' : 'Checar o servidor'}
          </button>
        </section>

        {checking && <Skeleton className="h-40" />}

        {check && (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">2. Pré-checagem</h3>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                {check.items.map((i, n) => (
                  <li key={n} className="flex items-start gap-2.5 px-3 py-2 text-sm">
                    <span className="mt-0.5 shrink-0">{LEVEL_ICON[i.level]}</span>
                    <span className="min-w-0">
                      <span className="font-medium text-slate-800 dark:text-slate-100">{i.title}</span>
                      <span className="block text-xs text-slate-500">{i.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {!check.ok && <Alert variant="error">Há bloqueios acima — resolva no servidor e cheque de novo. Nada foi instalado.</Alert>}
              {check.ok && warnings.length > 0 && (
                <label className="flex items-start gap-2 rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  <input type="checkbox" checked={ackWarnings} onChange={(e) => setAckWarnings(e.target.checked)} className="mt-0.5" />
                  <span>Li os avisos e quero instalar mesmo assim neste servidor.</span>
                </label>
              )}
            </section>

            {check.ok && (
              <>
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">3. Versão</h3>
                  {check.versions.length === 0 && (
                    <Alert variant="warning">Não consegui ler o feed estável da Ubiquiti agora — dá pra usar o link oficial do instalador abaixo.</Alert>
                  )}
                  <HostVersionPicker versions={check.versions} value={choice} onChange={setChoice} platform={check.platform ?? 'linux-x64'} />
                </section>

                <section className="space-y-3">
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">4. Domínios (opcional, dá pra fazer depois)</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">
                      <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Interface (HTTPS)</span>
                      <input value={uiHostname} onChange={(e) => setUiHostname(e.target.value)} className="input" placeholder="unifi.suaempresa.com" />
                      <span className="mt-1 block text-xs text-slate-400">Publicada pelo Traefik com Let&apos;s Encrypt.</span>
                    </label>
                    <label className="block text-sm">
                      <span className="mb-1.5 block font-medium text-slate-700 dark:text-slate-200">Adoção dos aparelhos (inform)</span>
                      <input
                        value={informHostname}
                        onChange={(e) => {
                          setInformTouched(true);
                          setInformHostname(e.target.value);
                        }}
                        className="input"
                        placeholder="inform.suaempresa.com"
                      />
                      <span className="mt-1 block text-xs text-slate-400">Registro sem proxy (nuvem cinza): a Cloudflare não repassa a 8080 nem UDP.</span>
                    </label>
                  </div>
                  {uiHostname.trim() && !check.traefikInstalled && (
                    <Alert variant="warning">Este servidor ainda não tem o Traefik do Velix — prepare o servidor antes, ou deixe o domínio pra depois.</Alert>
                  )}
                  {(uiHostname.trim() || informHostname.trim()) && !check.cloudflare && (
                    <Alert variant="info">Cloudflare não conectada: crie os registros DNS à mão (A → {check.publicIp ?? 'IP do servidor'}; o de adoção sem proxy).</Alert>
                  )}
                </section>
              </>
            )}
          </>
        )}

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-4 dark:border-slate-700">
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            Cancelar
          </button>
          <button
            disabled={!canInstall}
            onClick={() =>
              setRunning({
                slug,
                ...choiceParams(choice),
                ...(applicationId ? { applicationId } : { projectName: projectName.trim() || undefined }),
                ...(uiHostname.trim() ? { uiHostname: uiHostname.trim() } : {}),
                ...(informHostname.trim() ? { informHostname: informHostname.trim() } : {}),
              })
            }
            className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
          >
            Instalar {label}
          </button>
        </div>
      </div>
    </Modal>
  );
}

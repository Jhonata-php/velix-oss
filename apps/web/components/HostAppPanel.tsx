'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch, getToken } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import type { HostAppDetail, HostAppStatus, HostAppVersion, UnifiDevice } from '@/lib/types';
import { Alert } from './Alert';
import { Skeleton } from './Skeleton';
import { Modal } from './Modal';
import { StatusBadge, type StatusTone } from './StatusBadge';
import { InstallLogModal, type Op } from './InstallLogModal';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { AppIcon } from './AppIcon';
import { TabBar } from './TabBar';
import { HostAppResources } from './HostAppResources';
import { HostAppLogs } from './HostAppLogs';
import { HostVersionPicker, choiceParams, choiceValid, type HostVersionChoice } from './HostVersionPicker';
import { IconCopy, IconCheck, IconExternalLink, IconRefresh, IconPower, IconPlay, IconTrash, IconGlobe, IconKey, IconHardDrive, IconShield, IconDownload, IconServer } from './icons';

const STATUS: Record<HostAppStatus, { tone: StatusTone; label: string }> = {
  INSTALLING: { tone: 'info', label: 'instalando' },
  RUNNING: { tone: 'success', label: 'rodando' },
  STOPPED: { tone: 'neutral', label: 'parado' },
  ERROR: { tone: 'danger', label: 'com erro' },
  UNINSTALLING: { tone: 'warning', label: 'desinstalando' },
};

const DEVICE_KIND: Record<UnifiDevice['kind'], string> = { ap: 'AP', switch: 'Switch', gateway: 'Gateway', other: 'Aparelho' };
const DEVICE_DOT: Record<UnifiDevice['state'], string> = { online: 'bg-green-500', offline: 'bg-red-500', pending: 'bg-amber-400 animate-pulse' };
/** Estado cru da Integration API → pt-BR (os transitórios passam sozinhos). */
const RAW_STATE: Record<string, string> = {
  ONLINE: 'online',
  OFFLINE: 'offline',
  DISCONNECTED: 'offline',
  UPDATING: 'atualizando',
  ADOPTING: 'adotando',
  PENDING_ADOPTION: 'aguardando adoção',
  PROVISIONING: 'configurando',
  GETTING_READY: 'preparando',
  CONNECTION_INTERRUPTED: 'instável',
  ISOLATED: 'isolado',
};
const FIREWALL_LABEL: Record<string, string> = {
  ufw: 'portas liberadas no ufw',
  iptables: 'portas liberadas no iptables (e salvas pro boot)',
  open: 'nenhum bloqueio no servidor',
  none: 'sem firewall no servidor',
};
type HostTab = 'overview' | 'resources' | 'logs' | 'access' | 'backup';
const HOST_TABS: { key: HostTab; label: string }[] = [
  { key: 'overview', label: 'Visão geral' },
  { key: 'resources', label: 'Recursos' },
  { key: 'logs', label: 'Logs' },
  { key: 'access', label: 'Adoção e acesso' },
  { key: 'backup', label: 'Backup e cluster' },
];
const UNIFI_ICON = 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/ubiquiti-unifi.svg';

function CopyBox({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-900">
      <code className="min-w-0 flex-1 break-all font-mono text-xs text-slate-700 dark:text-slate-200">{text}</code>
      <button
        onClick={() => {
          navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="shrink-0 rounded-md p-1.5 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
        aria-label="Copiar"
        title="Copiar"
      >
        {copied ? <IconCheck className="h-4 w-4 text-emerald-500" /> : <IconCopy className="h-4 w-4" />}
      </button>
    </div>
  );
}

function Section({ icon, title, action, children }: { icon: React.ReactNode; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <span className="text-indigo-500">{icon}</span>
          {title}
        </h3>
        {action}
      </div>
      <div className="space-y-3 text-sm">{children}</div>
    </section>
  );
}

function Tile({ label, value, tone }: { label: string; value: string | number; tone?: 'danger' | 'warning' }) {
  const color = tone === 'danger' ? 'text-red-600 dark:text-red-400' : tone === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-50';
  return (
    <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <p className="text-[11px] uppercase tracking-wide text-slate-400">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${color}`}>{value}</p>
    </div>
  );
}

function DomainForm({ placeholder, initial, onSave, label }: { placeholder: string; initial: string; label: string; onSave: (v: string) => Promise<void> }) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(initial), [initial]);
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
          await onSave(value.trim());
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Falha ao salvar');
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="flex flex-col gap-2 sm:flex-row">
        <input value={value} onChange={(e) => setValue(e.target.value)} className="input flex-1" placeholder={placeholder} aria-label={label} />
        <button disabled={saving || !value.trim() || value.trim() === initial} className="btn-secondary shrink-0 px-3.5 py-2 text-sm disabled:opacity-50">
          {saving ? 'Salvando…' : initial ? 'Trocar' : 'Configurar'}
        </button>
      </div>
      {error && <Alert variant="error">{error}</Alert>}
    </form>
  );
}

/**
 * Tela do UniFi OS Server dentro do projeto: estado e versão, abrir/reiniciar/
 * parar/trocar versão/desinstalar, adoção por domínio (inform), integração com
 * a API do UniFi (aparelhos, clientes, firmware), backup pros destinos do
 * Velix e o standby do cluster.
 */
export function HostAppPanel({ projectId, projectName, onChanged }: { projectId: string; projectName: string; onChanged: () => void }) {
  const router = useRouter();
  const [d, setD] = useState<HostAppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [op, setOp] = useState<{ op: Op; params: Record<string, unknown>; title: string; serverId: string } | null>(null);
  const [versionModal, setVersionModal] = useState<HostAppVersion[] | null | 'loading'>(null);
  const [pick, setPick] = useState<HostVersionChoice>({ version: '', installerUrl: '', installerSha256: '' });
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [destinations, setDestinations] = useState<{ id: string; label: string; protocol: string }[] | null>(null);
  const [showAllDevices, setShowAllDevices] = useState(false);
  const [firewallMsg, setFirewallMsg] = useState<string | null>(null);
  const [tab, setTab] = useState<HostTab>('overview');

  function load() {
    apiFetch<HostAppDetail>(`/host-apps/${projectId}`)
      .then((r) => {
        setD(r);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar'));
  }
  useEffect(load, [projectId]);
  useAutoRefresh(load, 30_000);
  useEffect(() => {
    apiFetch<{ id: string; label: string; protocol: string }[]>('/backup-destinations').then(setDestinations).catch(() => setDestinations([]));
  }, []);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha');
    } finally {
      setBusy(null);
    }
  }

  async function openVersions() {
    if (!d) return;
    setVersionModal('loading');
    try {
      const list = await apiFetch<HostAppVersion[]>(`/host-apps/catalog/${d.kind}/versions?platform=${d.platform ?? 'linux-x64'}`);
      setVersionModal(list);
      setPick({ version: list.find((v) => v.version !== d.version)?.version ?? list[0]?.version ?? '__custom__', installerUrl: '', installerSha256: '' });
    } catch (e) {
      setVersionModal(null);
      setError(e instanceof Error ? e.message : 'Falha ao ler as versões');
    }
  }

  async function downloadBackup() {
    setBusy('download');
    try {
      const res = await fetch(`/api/host-apps/${projectId}/backup/latest`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? 'Falha ao baixar');
      const name = res.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'unifi-backup.unf';
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao baixar');
    } finally {
      setBusy(null);
    }
  }

  if (!d) {
    return error ? <Alert variant="error">{error}</Alert> : <Skeleton className="h-64" />;
  }

  const st = STATUS[d.status] ?? STATUS.ERROR;
  const snap = d.integration.snapshot;
  const devices = (snap?.sites ?? []).flatMap((s) => s.devices.map((dev) => ({ ...dev, site: s.name })));
  const sortedDevices = [...devices].sort((a, b) => (a.state === 'offline' ? -1 : 0) - (b.state === 'offline' ? -1 : 0) || a.name.localeCompare(b.name));
  const shownDevices = showAllDevices ? sortedDevices : sortedDevices.slice(0, 8);
  const running = d.status === 'RUNNING';

  const menu: ActionMenuItem[] = [
    { label: 'Trocar versão', icon: <IconRefresh className="h-4 w-4" />, onClick: openVersions },
    { label: 'Desinstalar', icon: <IconTrash className="h-4 w-4" />, onClick: () => setUninstallOpen(true), danger: true },
  ];

  return (
    <div className="space-y-4">
      {error && <Alert variant="error">{error}</Alert>}

      <section className="card flex flex-wrap items-center gap-3 p-4">
        <AppIcon icon={UNIFI_ICON} name={d.name} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">{d.name}</h2>
            <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
            <span>instalação oficial{d.version ? ` · v${d.version}` : ''}</span>
            {snap?.networkVersion ? <span>· Network {snap.networkVersion}</span> : d.network ? <span>· {d.network}</span> : null}
            <span className="inline-flex items-center gap-1">
              · <IconServer className="h-3 w-3" aria-hidden /> {d.server.name}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {d.ui.url && (
            <a href={d.ui.url} target="_blank" rel="noopener noreferrer" className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
              Abrir
            </a>
          )}
          <button
            disabled={!!busy}
            onClick={() => act('restart', () => apiFetch(`/host-apps/${projectId}/control`, { method: 'POST', body: JSON.stringify({ action: 'restart' }) }, 300_000))}
            className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
          >
            <IconRefresh className="h-3.5 w-3.5" aria-hidden />
            {busy === 'restart' ? 'Reiniciando…' : 'Reiniciar'}
          </button>
          <button
            disabled={!!busy}
            onClick={() => act('power', () => apiFetch(`/host-apps/${projectId}/control`, { method: 'POST', body: JSON.stringify({ action: running ? 'stop' : 'start' }) }, 300_000))}
            className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
          >
            {running ? <IconPower className="h-3.5 w-3.5" aria-hidden /> : <IconPlay className="h-3.5 w-3.5" aria-hidden />}
            {busy === 'power' ? '…' : running ? 'Parar' : 'Ligar'}
          </button>
          <ActionMenu items={menu} />
        </div>
        {d.lastError && (
          <div className="w-full">
            <Alert variant="error">{d.lastError}</Alert>
          </div>
        )}
      </section>

      {d.cluster.restorePending && (
        <Alert variant="warning" title={`O UniFi agora roda em ${d.server.name}`}>
          <p>
            Ele subiu com a instalação do standby. Restaure o último backup no UniFi (Configurações › Sistema › Backups › Restaurar){d.cluster.standby?.backupFile ? ` — ${d.cluster.standby.backupFile}` : ''}. Os aparelhos voltam sozinhos pelo domínio de adoção.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button onClick={downloadBackup} disabled={busy === 'download'} className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <IconDownload className="h-3.5 w-3.5" aria-hidden />
              {busy === 'download' ? 'Baixando…' : 'Baixar o backup'}
            </button>
            <button onClick={() => act('restored', () => apiFetch(`/host-apps/${projectId}/restore-done`, { method: 'POST' }))} className="btn-secondary px-3 py-1.5 text-xs">
              Já restaurei
            </button>
          </div>
        </Alert>
      )}

      <TabBar items={HOST_TABS} active={tab} onSelect={(k) => setTab(k as HostTab)} />

      {tab === 'overview' && (
        <>
      <Section
        icon={<IconShield className="h-4 w-4" />}
        title="Rede"
        action={
          d.integration.configured ? (
            <button onClick={() => act('refresh', () => apiFetch(`/host-apps/${projectId}/refresh`, { method: 'POST' }, 60_000))} className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs">
              <IconRefresh className="h-3.5 w-3.5" aria-hidden />
              {busy === 'refresh' ? 'Lendo…' : 'Atualizar'}
            </button>
          ) : undefined
        }
      >
        {d.integration.configured && snap ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Tile label="Aparelhos online" value={`${snap.totals.online}/${snap.totals.devices}`} />
              <Tile label="Offline" value={snap.totals.offline} tone={snap.totals.offline ? 'danger' : undefined} />
              <Tile label="Clientes" value={snap.totals.clients} />
              <Tile label="Firmware desatualizado" value={snap.totals.firmwareOutdated} tone={snap.totals.firmwareOutdated ? 'warning' : undefined} />
            </div>
            {devices.length > 0 ? (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                {shownDevices.map((dev) => (
                  <li key={dev.id || dev.mac} className="flex items-center gap-3 px-3 py-2">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${DEVICE_DOT[dev.state]}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-slate-800 dark:text-slate-100">{dev.name}</span>
                      <span className="block truncate text-[11px] text-slate-400">
                        {DEVICE_KIND[dev.kind]} · {dev.model}
                        {dev.ip ? ` · ${dev.ip}` : ''}
                        {snap.sites.length > 1 ? ` · ${dev.site}` : ''}
                      </span>
                    </span>
                    {dev.firmwareUpdatable && <StatusBadge tone="warning">atualizar firmware</StatusBadge>}
                    <span className="hidden shrink-0 font-mono text-[11px] text-slate-400 sm:inline">{dev.firmware ?? ''}</span>
                    <span className="w-20 shrink-0 text-right text-[11px] text-slate-400">{RAW_STATE[dev.rawState] ?? (dev.state === 'pending' ? dev.rawState.toLowerCase().replace(/_/g, ' ') : dev.state)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-400">Nenhum aparelho adotado ainda — veja "Adoção" abaixo.</p>
            )}
            {sortedDevices.length > 8 && (
              <button onClick={() => setShowAllDevices((v) => !v)} className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                {showAllDevices ? 'Mostrar menos' : `Ver todos os ${sortedDevices.length}`}
              </button>
            )}
            <p className="text-[11px] text-slate-400">
              Lido {d.integration.snapshotAt ? relativeTime(d.integration.snapshotAt) : '—'} · de 2 em 2 min. Aparelho que cai avisa no celular, Telegram e Discord (e quando volta).
              {d.integration.error ? ` Última tentativa falhou: ${d.integration.error}` : ''}
            </p>
            <button onClick={() => act('key-remove', () => apiFetch(`/host-apps/${projectId}/api-key`, { method: 'DELETE' }))} className="text-xs text-slate-400 hover:text-red-500">
              Remover a chave de API
            </button>
          </>
        ) : (
          <>
            <p className="text-slate-500">
              Ligue o Velix à API do UniFi pra ver aparelhos online/offline, clientes conectados e firmware desatualizado aqui, receber alerta quando um AP, switch ou gateway cair e consultar pelo MCP.
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-xs text-slate-500">
              <li>Abra o UniFi{d.ui.url ? '' : ' (configure o domínio da interface abaixo)'} e entre com a conta de dono.</li>
              <li>Vá em Configurações › Integrações (Control Plane › Integrations) e crie uma chave de API.</li>
              <li>Cole a chave aqui — ela fica cifrada no Velix e só serve pra leitura.</li>
            </ol>
            <form
              className="flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                act('key', () => apiFetch(`/host-apps/${projectId}/api-key`, { method: 'PUT', body: JSON.stringify({ apiKey }) }, 60_000)).then(() => setApiKey(''));
              }}
            >
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className="input flex-1" placeholder="Chave de API do UniFi" aria-label="Chave de API do UniFi" autoComplete="off" />
              <button disabled={apiKey.trim().length < 16 || busy === 'key'} className="btn-primary shrink-0 px-3.5 py-2 text-sm disabled:opacity-50">
                {busy === 'key' ? 'Testando…' : 'Conectar'}
              </button>
            </form>
          </>
        )}
      </Section>

        </>
      )}

      {tab === 'resources' && <HostAppResources projectId={projectId} />}

      {tab === 'logs' && <HostAppLogs projectId={projectId} />}

      {tab === 'access' && (
        <div className="grid gap-4 lg:grid-cols-2">
        <Section icon={<IconKey className="h-4 w-4" />} title="Adoção dos aparelhos">
          <p className="text-slate-500">
            Aparelhos de fora da rede do servidor acham a controladora por um domínio só de DNS. Ele aponta direto pro IP do servidor, <strong>sem proxy</strong> (nuvem cinza): a Cloudflare não repassa a porta 8080 (inform) nem o UDP 3478 (STUN).
          </p>
          <DomainForm
            label="Domínio de adoção"
            placeholder={d.ui.hostname ? `inform.${d.ui.hostname}` : 'inform.suaempresa.com'}
            initial={d.inform.hostname ?? ''}
            onSave={async (v) => {
              await apiFetch(`/host-apps/${projectId}/inform-domain`, { method: 'PUT', body: JSON.stringify({ hostname: v }) });
              load();
            }}
          />
          {d.inform.command && (
            <>
              <p className="text-xs text-slate-500">Rode no aparelho por SSH (usuário/senha padrão ubnt/ubnt quando ele está zerado):</p>
              <CopyBox text={d.inform.command} />
              <p className="text-xs text-slate-500">
                No UniFi, ligue <strong>Inform Host Override</strong> com esse mesmo domínio (Configurações › Sistema › Avançado), senão o aparelho troca pro IP interno logo depois de adotado.
              </p>
            </>
          )}
          {d.inform.hostname && !d.inform.dnsManaged && (
            <Alert variant="info">Cloudflare não conectada: crie o registro A {d.inform.hostname} → {d.server.publicIp ?? 'IP do servidor'} sem proxy.</Alert>
          )}
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer select-none text-slate-600 dark:text-slate-300">Portas abertas no servidor</summary>
            <ul className="mt-2 space-y-1">
              {d.ports.map((p) => (
                <li key={`${p.port}/${p.protocol}`} className="flex gap-2">
                  <code className="w-20 shrink-0 font-mono">{p.port}/{p.protocol}</code>
                  <span>
                    {p.label}
                    {p.public ? '' : ' — fechada pra internet'}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2">
              O Velix libera essas portas no firewall do servidor (ufw, ou o iptables que rejeita o resto, como nas máquinas da Oracle Cloud). Na nuvem há outro firewall, fora
              do servidor — Security List na Oracle, Security Group na AWS: lá também precisam estar abertas 8080/tcp e 3478/udp.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                disabled={busy === 'firewall'}
                onClick={() =>
                  act('firewall', async () => {
                    const r = await apiFetch<{ results: { server: string; firewall: string }[] }>(`/host-apps/${projectId}/firewall`, { method: 'POST' }, 150_000);
                    setFirewallMsg(r.results.map((x) => `${x.server}: ${FIREWALL_LABEL[x.firewall] ?? x.firewall}`).join(' · '));
                  })
                }
                className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {busy === 'firewall' ? 'Aplicando…' : 'Reaplicar firewall e rota'}
              </button>
              {firewallMsg && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">{firewallMsg}</span>}
            </div>
          </details>
        </Section>

        <Section icon={<IconGlobe className="h-4 w-4" />} title="Interface">
          <p className="text-slate-500">HTTPS com Let&apos;s Encrypt pelo Traefik do Velix; do Traefik até o UniFi (porta 11443, certificado próprio) é um salto interno no servidor.</p>
          <DomainForm
            label="Domínio da interface"
            placeholder="unifi.suaempresa.com"
            initial={d.ui.hostname ?? ''}
            onSave={async (v) => {
              await apiFetch(`/host-apps/${projectId}/ui-domain`, { method: 'PUT', body: JSON.stringify({ hostname: v }) }, 60_000);
              load();
            }}
          />
          {d.ui.hostname && (
            <p className="text-xs text-slate-500">
              {d.ui.status === 'ACTIVE' ? '✓ no ar' : d.ui.status === 'ERROR' ? `Erro: ${d.ui.lastError ?? ''}` : 'Aguardando DNS e certificado…'}
            </p>
          )}
        </Section>

        </div>
      )}

      {tab === 'backup' && (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
        <Section icon={<IconHardDrive className="h-4 w-4" />} title="Backup">
          <p className="text-slate-500">
            O UniFi gera o backup automático dele (ligue em Configurações › Sistema › Backups); o Velix copia o mais novo de hora em hora pros destinos escolhidos.
          </p>
          {destinations === null ? (
            <Skeleton className="h-10" />
          ) : destinations.length === 0 ? (
            <p className="text-xs text-slate-400">Nenhum destino cadastrado — crie um (S3, SFTP ou FTP) em Configurações › Backups.</p>
          ) : (
            <div className="space-y-1.5">
              {destinations.map((dest) => {
                const on = d.backup.destinationIds.includes(dest.id);
                return (
                  <label key={dest.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        const ids = on ? d.backup.destinationIds.filter((x) => x !== dest.id) : [...d.backup.destinationIds, dest.id];
                        act('backup', () => apiFetch(`/host-apps/${projectId}/backup`, { method: 'PUT', body: JSON.stringify({ enabled: ids.length > 0, destinationIds: ids }) }));
                      }}
                    />
                    <span className="text-slate-700 dark:text-slate-200">{dest.label}</span>
                    <span className="text-[11px] uppercase text-slate-400">{dest.protocol}</span>
                  </label>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={!d.backup.enabled && !d.cluster.standby}
              onClick={() => setOp({ op: 'host-backup', params: { applicationId: projectId }, title: 'Copiando o backup do UniFi', serverId: d.server.id })}
              className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
            >
              Copiar agora
            </button>
            <span className="text-[11px] text-slate-400">
              {d.backup.lastAt ? `Último: ${relativeTime(d.backup.lastAt)}` : 'Nenhuma cópia ainda'}
              {d.backup.lastError ? ` · ${d.backup.lastError}` : ''}
            </span>
          </div>
        </Section>

        <Section icon={<IconServer className="h-4 w-4" />} title="Cluster">
          {d.cluster.standby ? (
            <>
              <p className="text-slate-500">
                Standby em <strong>{d.cluster.standby.name}</strong> (v{d.cluster.standby.version ?? '?'}), instalado e parado. Se {d.server.name} cair, o vigia do cluster liga o UniFi lá e troca o DNS da interface e do inform. Depois é só restaurar o backup.
              </p>
              <p className="text-[11px] text-slate-400">
                Backup no standby: {d.cluster.standby.backupAt ? `${relativeTime(d.cluster.standby.backupAt)} (${d.cluster.standby.backupFile})` : 'ainda não copiado — ligue o backup automático no UniFi'}
              </p>
            </>
          ) : d.cluster.peer ? (
            <>
              <p className="text-slate-500">
                Este servidor está em cluster com <strong>{d.cluster.peer.name}</strong>. O UniFi não usa a replicação btrfs: prepare um standby — o mesmo UniFi OS Server instalado e parado em {d.cluster.peer.name}, recebendo o backup mais novo.
              </p>
              <button
                onClick={() => setOp({ op: 'host-standby', params: { applicationId: projectId }, title: `Preparando o standby em ${d.cluster.peer!.name}`, serverId: d.server.id })}
                className="btn-secondary px-3 py-1.5 text-xs"
              >
                Preparar standby em {d.cluster.peer.name}
              </button>
            </>
          ) : (
            <p className="text-slate-500">Servidor fora de cluster. Com um cluster ativo, dá pra deixar um standby do UniFi no outro nó, que assume se este cair.</p>
          )}
        </Section>
          </div>
          {d.notes.length > 0 && (
        <ul className="space-y-1 text-xs text-slate-400">
              {d.notes.map((n, i) => (
            <li key={i}>• {n}</li>
          ))}
        </ul>
      )}
        </>
      )}

      {versionModal && (
        <Modal title="Trocar versão do UniFi OS Server" onClose={() => setVersionModal(null)} maxWidth="max-w-md">
          {versionModal === 'loading' ? (
            <Skeleton className="h-24" />
          ) : (
            <div className="space-y-3">
              <HostVersionPicker versions={versionModal} installed={d.version} value={pick} onChange={setPick} platform={d.platform ?? 'linux-x64'} />
              <p className="text-xs text-slate-500">
                O Velix copia o backup antes e roda o instalador oficial da versão escolhida (os dados ficam). {d.cluster.standby ? 'O standby do cluster é atualizado junto.' : ''} Voltar pra uma versão mais antiga pode exigir restaurar um backup.
              </p>
              <div className="flex justify-end gap-2">
                <button onClick={() => setVersionModal(null)} className="rounded-lg px-4 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
                  Cancelar
                </button>
                <button
                  disabled={!choiceValid(pick) || pick.version === d.version}
                  onClick={() => {
                    setVersionModal(null);
                    const label = pick.version === '__custom__' ? 'versão do link' : pick.version;
                    setOp({ op: 'host-version', params: { applicationId: projectId, ...choiceParams(pick) }, title: `UniFi OS Server → ${label}`, serverId: d.server.id });
                  }}
                  className="btn-primary px-4 py-2 text-sm disabled:opacity-50"
                >
                  Instalar
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {uninstallOpen && (
        <Modal title="Desinstalar o UniFi OS Server" onClose={() => setUninstallOpen(false)} maxWidth="max-w-md">
          <div className="space-y-3">
            <Alert variant="error" title="Apaga todos os dados do UniFi">
              Roda o desinstalador oficial (uosserver-purge){d.cluster.standby ? ` aqui e no standby (${d.cluster.standby.name})` : ''}, tira as portas do firewall, o domínio e o registro de adoção. Os aparelhos ficam sem controladora. Baixe um backup antes.
            </Alert>
            <button onClick={downloadBackup} disabled={busy === 'download'} className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <IconDownload className="h-3.5 w-3.5" aria-hidden />
              {busy === 'download' ? 'Baixando…' : 'Baixar o último backup'}
            </button>
            <label className="block text-sm">
              <span className="mb-1.5 block text-slate-600 dark:text-slate-300">
                Digite <strong>{projectName}</strong> para confirmar
              </span>
              <input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} className="input" autoComplete="off" />
            </label>
            <div className="flex justify-end gap-2">
              <button onClick={() => setUninstallOpen(false)} className="rounded-lg px-4 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
                Cancelar
              </button>
              <button
                disabled={confirmName.trim() !== projectName}
                onClick={() => {
                  setUninstallOpen(false);
                  setOp({ op: 'host-uninstall', params: { applicationId: projectId, confirm: confirmName.trim() }, title: 'Desinstalando o UniFi OS Server', serverId: d.server.id });
                }}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                Desinstalar de vez
              </button>
            </div>
          </div>
        </Modal>
      )}

      {op && (
        <InstallLogModal
          serverId={op.serverId}
          op={op.op}
          params={op.params}
          title={op.title}
          onClose={() => {
            setOp(null);
            load();
            onChanged();
          }}
          onDone={(ok) => {
            if (ok && op.op === 'host-uninstall') router.refresh();
          }}
        />
      )}
    </div>
  );
}

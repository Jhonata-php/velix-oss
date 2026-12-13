'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch, getServerMirror, disableServerMirror, updateServerMirror, getUser } from '@/lib/api';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { relativeTime } from '@/lib/relativeTime';
import type { ServerMirrorStatus } from '@/lib/types';
import { Alert } from './Alert';
import { Modal, ConfirmModal } from './Modal';
import { Checkbox } from './Checkbox';
import { InstallLogModal, type Op } from './InstallLogModal';
import { StatusBadge, type StatusTone } from './StatusBadge';
import { IconServer, IconRefresh, IconZap, IconChevronDown, IconAlertTriangle, IconCheckCircle } from './icons';

type MirrorStatus = ServerMirrorStatus['status'];

const STATUS: Record<MirrorStatus, { tone: StatusTone; label: string; dot: string; flowing: boolean; hint: string }> = {
  PREPARING: { tone: 'info', label: 'Preparando', dot: 'bg-sky-400', flowing: true, hint: 'Configurando o armazenamento e as chaves nos dois servidores.' },
  SYNCING: { tone: 'info', label: 'Sincronizando', dot: 'bg-sky-400', flowing: true, hint: 'Aguardando o primeiro ciclo de replicação terminar.' },
  HEALTHY: { tone: 'success', label: 'Protegido', dot: 'bg-emerald-400', flowing: true, hint: 'O standby está recebendo as alterações normalmente.' },
  DEGRADED: { tone: 'warning', label: 'Com falhas', dot: 'bg-amber-400', flowing: false, hint: 'O último ciclo não conseguiu enviar tudo para o standby.' },
  ERROR: { tone: 'danger', label: 'Erro', dot: 'bg-red-400', flowing: false, hint: 'A configuração da replicação não terminou.' },
  PROMOTED: { tone: 'neutral', label: 'Standby promovido', dot: 'bg-slate-400', flowing: false, hint: 'O standby assumiu as aplicações.' },
};

const INTERVALS = [
  { sec: 30, label: '30 s' },
  { sec: 60, label: '1 min' },
  { sec: 300, label: '5 min' },
  { sec: 900, label: '15 min' },
  { sec: 3600, label: '1 h' },
];

interface ServerOption {
  id: string;
  name: string;
  status: string;
  platformState?: string;
}

function formatBytes(n: number): string {
  if (n < 1024 ** 2) return `${Math.max(0, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

function intervalLabel(sec: number): string {
  return INTERVALS.find((i) => i.sec === sec)?.label ?? (sec < 60 ? `${sec} s` : `${Math.round(sec / 60)} min`);
}

/** Por que um servidor não pode ser standby — null quando pode. */
function unavailableReason(s: ServerOption): string | null {
  if (s.status !== 'ONLINE') return 'offline';
  return null;
}

/** Um nó do diagrama (servidor de origem ou destino). */
function ServerNode({ name, role, dashed = false, children }: { name?: string; role: string; dashed?: boolean; children?: React.ReactNode }) {
  return (
    <div
      className={`flex min-w-0 flex-1 items-center gap-3 rounded-xl border px-3.5 py-3 sm:max-w-[260px] ${
        dashed
          ? 'border-dashed border-slate-300 dark:border-slate-600'
          : 'border-slate-200 bg-slate-50 dark:border-slate-700/70 dark:bg-slate-800/40'
      }`}
    >
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-500 sm:flex">
        <IconServer className="h-[18px] w-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <span className="section-label">{role}</span>
        {children ?? <span className="mt-0.5 block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{name}</span>}
      </div>
    </div>
  );
}

/** Linha entre os nós, com pontos viajando da origem pro destino enquanto a
 * replicação está ativa — mostra a direção do fluxo, não só "ligado". */
function FlowLine({ dotClassName, flowing, caption }: { dotClassName: string; flowing: boolean; caption?: string }) {
  return (
    <div className="relative flex w-8 shrink-0 flex-col items-center justify-center self-center sm:w-auto sm:min-w-[56px] sm:flex-1">
      {caption && <span className="mb-2 hidden whitespace-nowrap text-[11px] text-slate-400 sm:block">{caption}</span>}
      <div
        className={`relative h-1 w-full overflow-hidden rounded-full ${
          flowing ? 'bg-gradient-to-r from-emerald-500/15 via-emerald-500/30 to-emerald-500/15' : 'bg-slate-200 dark:bg-slate-700'
        }`}
      >
        {flowing &&
          [0, 0.6, 1.2].map((delay) => (
            <span
              key={delay}
              className={`velix-mirror-dot absolute top-1/2 h-1.5 w-6 -translate-y-1/2 rounded-full shadow-[0_0_10px_currentColor] ${dotClassName}`}
              style={{ animationDelay: `${delay}s` }}
            />
          ))}
      </div>
      {caption && <span className="mt-2 hidden h-[16px] sm:block" />}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
      <div className="section-label mb-1">{label}</div>
      <div className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{children}</div>
    </div>
  );
}

// O daemon grava `ts` no formato 20261011T120000Z — converte pra ISO pra idade relativa.
function subAge(ts?: string): string {
  if (!ts) return '—';
  const m = ts.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  const iso = m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : ts;
  return Number.isFinite(new Date(iso).getTime()) ? relativeTime(iso) : ts;
}

/**
 * Replicação do servidor para um standby (snapshots btrfs enviados por SSH) +
 * failover manual. Toda operação demorada (ativar, sincronizar, promover) roda
 * pelo canal /ops com log ao vivo — antes "Ativar" era um POST que ficava
 * minutos girando sem dizer nada e estourava o tempo do navegador.
 */
export function ServerMirrorCard({ serverId, serverName }: { serverId: string; serverName: string }) {
  // undefined = ainda carregando; null = sem espelho configurado
  const [mirror, setMirror] = useState<ServerMirrorStatus | null | undefined>(undefined);
  const [servers, setServers] = useState<ServerOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [targetServerId, setTargetServerId] = useState('');
  const [imageSizeGb, setImageSizeGb] = useState(20);
  const [disabling, setDisabling] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteDns, setPromoteDns] = useState(true);
  const [promoteTyped, setPromoteTyped] = useState('');
  const [savingInterval, setSavingInterval] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  // Painel do Velix na lista do que está protegido: pronto no outro nó?
  const [panelCopy, setPanelCopy] = useState<{ ready: boolean } | null>(null);
  useEffect(() => {
    apiFetch<{ ready: boolean }>('/cluster/panel-standby')
      .then(setPanelCopy)
      .catch(() => undefined);
  }, []);
  const [op, setOp] = useState<{ op: Op; title: string; params?: Record<string, unknown> } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => setIsAdmin(getUser()?.role === 'admin'), []);

  function load() {
    getServerMirror(serverId)
      .then((m) => {
        // Sem espelho a API devolve corpo vazio, que o `apiFetch` lê como
        // `undefined` — o mesmo valor do "carregando". Sem o `?? null` o card
        // ficava em "Carregando..." pra sempre.
        setMirror(m ?? null);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao carregar o status da replicação'));
  }

  useEffect(load, [serverId]);
  useEffect(() => {
    apiFetch<ServerOption[]>('/servers')
      .then((all) => setServers(all.filter((s) => s.id !== serverId)))
      .catch(() => {});
  }, [serverId]);

  // Enquanto não está saudável o status muda sozinho — recarrega mais rápido.
  useAutoRefresh(load, mirror && mirror.status !== 'HEALTHY' && mirror.status !== 'PROMOTED' ? 10_000 : 30_000);

  const available = servers.filter((s) => !unavailableReason(s));

  function startEnable(target: string, size: number) {
    setError(null);
    setOp({
      op: 'server-mirror-enable',
      title: `Ativando replicação para ${servers.find((s) => s.id === target)?.name ?? mirror?.targetServerName ?? 'o standby'}`,
      params: { targetServerId: target, imageSizeGb: size },
    });
  }

  async function handleDisable() {
    setError(null);
    setDisabling(true);
    try {
      await disableServerMirror(serverId);
      setConfirmDisable(false);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao desativar a replicação');
    } finally {
      setDisabling(false);
    }
  }

  async function changeInterval(sec: number) {
    setSavingInterval(true);
    setError(null);
    try {
      await updateServerMirror(serverId, { snapshotIntervalSec: sec });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao alterar o intervalo');
    } finally {
      setSavingInterval(false);
    }
  }

  const st = mirror ? STATUS[mirror.status] ?? STATUS.SYNCING : null;
  const replicatedApps = mirror?.apps.filter((a) => a.services.some((s) => s.replicated)) ?? [];
  const otherApps = mirror?.apps.filter((a) => !a.services.some((s) => s.replicated)) ?? [];
  const usagePct = mirror?.usage ? Math.min(100, Math.round((mirror.usage.usedBytes / mirror.usage.totalBytes) * 100)) : null;
  const nothingReplicated = mirror && mirror.status !== 'PROMOTED' && replicatedApps.length === 0;

  return (
    <section className="card mt-6 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
        <div className="min-w-0">
          <h2 className="section-title">Replicação e standby</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Mantém um segundo servidor com cópia dos dados deste, pronto para assumir se ele cair.
          </p>
        </div>
        {st && mirror && <StatusBadge tone={st.tone}>{st.label}</StatusBadge>}
      </div>

      <div className="space-y-4 p-4">
        {error && <Alert variant="error">{error}</Alert>}

        {mirror === undefined ? (
          <div className="h-24 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800/60" />
        ) : mirror === null ? (
          /* ---------- sem replicação ---------- */
          <>
            <div className="flex items-stretch gap-2 sm:gap-4">
              <ServerNode role="Primário" name={serverName} />
              <FlowLine dotClassName="bg-slate-300 dark:bg-slate-600" flowing={false} />
              <ServerNode role="Standby" dashed>
                <select
                  value={targetServerId}
                  onChange={(e) => setTargetServerId(e.target.value)}
                  className="input mt-0.5 py-1.5 text-center text-sm"
                  aria-label="Servidor de standby"
                >
                  <option value="">Escolher servidor...</option>
                  {servers.map((s) => {
                    const reason = unavailableReason(s);
                    return (
                      <option key={s.id} value={s.id} disabled={!!reason}>
                        {s.name}
                        {reason ? ` (${reason})` : s.platformState && s.platformState !== 'READY' ? ' (Traefik será verificado)' : ''}
                      </option>
                    );
                  })}
                </select>
              </ServerNode>
            </div>

            <ol className="grid gap-2 text-xs text-slate-500 sm:grid-cols-3">
              <li className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/40">
                <span className="font-semibold text-slate-700 dark:text-slate-200">1. Ative aqui</span> — prepara o armazenamento nos dois servidores e testa a conexão entre eles.
              </li>
              <li className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/40">
                <span className="font-semibold text-slate-700 dark:text-slate-200">2. Escolha os serviços</span> — em cada serviço, ligue “Replicar este serviço”.
              </li>
              <li className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/40">
                <span className="font-semibold text-slate-700 dark:text-slate-200">3. Se este servidor cair</span> — clique em “Promover standby” e as apps sobem no outro.
              </li>
            </ol>

            <div className="flex flex-wrap items-end justify-between gap-3">
              <p className="max-w-sm text-xs text-slate-500 dark:text-slate-400">
                O espaço da cópia <span className="font-medium text-slate-700 dark:text-slate-200">cresce sozinho</span> conforme os dados aumentam — começa pequeno, só ocupa o que for usado e o Velix nunca deixa o disco do servidor encher.
              </p>
              <button
                onClick={() => targetServerId && startEnable(targetServerId, imageSizeGb)}
                disabled={!targetServerId}
                className="btn-primary px-4 py-2 text-sm"
              >
                Ativar replicação
              </button>
            </div>
            {servers.length > 0 && available.length === 0 && (
              <Alert variant="warning">
                Nenhum outro servidor pode ser standby agora: ele precisa estar online e com a plataforma preparada (Traefik instalado).
              </Alert>
            )}
            {servers.length === 0 && (
              <p className="text-xs text-slate-500">Cadastre um segundo servidor para usá-lo como standby.</p>
            )}
          </>
        ) : (
          /* ---------- replicação configurada ---------- */
          <>
            <div className="flex items-stretch gap-2 sm:gap-4">
              <ServerNode role={mirror.status === 'PROMOTED' ? 'Antigo primário' : 'Primário'} name={serverName} />
              <FlowLine dotClassName={st!.dot} flowing={st!.flowing && !nothingReplicated} caption={st!.flowing && !nothingReplicated ? `copiando a cada ${intervalLabel(mirror.snapshotIntervalSec)}` : st!.label} />
              <ServerNode role={mirror.status === 'PROMOTED' ? 'Ativo agora' : 'Standby'} name={mirror.targetServerName} />
            </div>

            {!!mirror.slowDatabases?.length && mirror.status !== 'PROMOTED' && (
              <Alert variant="warning" title="Bancos de dados precisam de ajuste">
                <p>
                  {mirror.slowDatabases.join(', ')}{' '}
                  {mirror.slowDatabases.length === 1 ? 'grava' : 'gravam'} num modo antigo: com compressão a cada escrita (pesa na CPU e no disco) ou
                  sem cópia na escrita, que pode travar o servidor junto com a replicação.
                </p>
                {isAdmin && (
                  <button
                    onClick={() => setOp({ op: 'server-optimize-databases', title: 'Ajustando os bancos de dados' })}
                    className="btn-primary mt-2.5 px-3 py-1.5 text-xs"
                  >
                    Ajustar agora (cada banco fica parado ~1 min por GB)
                  </button>
                )}
              </Alert>
            )}

            {mirror.sourceReachable === false && mirror.status !== 'PROMOTED' && (
              <Alert variant="warning" title="Não foi possível falar com este servidor agora">
                O status abaixo é o último registrado. Se o servidor estiver fora do ar, você pode promover o standby.
              </Alert>
            )}

            {mirror.status === 'PROMOTED' ? (
              <Alert variant="info" title={`Standby promovido ${mirror.promotedAt ? relativeTime(mirror.promotedAt) : ''}`}>
                As aplicações replicadas agora rodam em <strong>{mirror.targetServerName}</strong>. Para voltar a ter proteção,
                encerre este espelho e configure a replicação a partir do novo servidor.
                {mirror.lastSyncError && <span className="mt-1 block text-xs opacity-80">Avisos da promoção: {mirror.lastSyncError}</span>}
              </Alert>
            ) : (
              <>
                {mirror.lastSyncError && (
                  <Alert variant={mirror.status === 'ERROR' ? 'error' : 'warning'} title={st!.hint}>
                    <span className="break-words">{mirror.lastSyncError}</span>
                  </Alert>
                )}
                {nothingReplicated && (
                  <Alert variant="info" title="Nenhum serviço está sendo replicado ainda">
                    Abra um serviço deste servidor e ligue <strong>“Replicar este serviço”</strong> — só os serviços marcados são copiados
                    e sobem no standby.
                  </Alert>
                )}

                <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                  <Stat label="Última sincronização">{mirror.lastSyncAt ? relativeTime(mirror.lastSyncAt) : 'ainda não'}</Stat>
                  <Stat label="Frequência">
                    <select
                      value={mirror.snapshotIntervalSec}
                      disabled={savingInterval || mirror.status === 'PREPARING'}
                      onChange={(e) => changeInterval(Number(e.target.value))}
                      className="-mx-1 w-full cursor-pointer rounded bg-transparent px-1 text-sm font-medium outline-none hover:bg-slate-100 disabled:cursor-wait dark:hover:bg-slate-800"
                      aria-label="Frequência da replicação"
                    >
                      {!INTERVALS.some((i) => i.sec === mirror.snapshotIntervalSec) && (
                        <option value={mirror.snapshotIntervalSec}>a cada {intervalLabel(mirror.snapshotIntervalSec)}</option>
                      )}
                      {INTERVALS.map((i) => (
                        <option key={i.sec} value={i.sec}>
                          a cada {i.label}
                        </option>
                      ))}
                    </select>
                  </Stat>
                  <Stat label="Espaço usado">
                    {mirror.usage ? (
                      <span className="block">
                        <span className="text-sm">
                          {formatBytes(mirror.usage.usedBytes)} <span className="text-slate-400">de {formatBytes(mirror.usage.totalBytes)}</span>
                        </span>
                        <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                          <span
                            className={`block h-full rounded-full ${usagePct! >= 85 ? 'bg-red-500' : usagePct! >= 70 ? 'bg-amber-400' : 'bg-indigo-500'}`}
                            style={{ width: `${usagePct}%` }}
                          />
                        </span>
                      </span>
                    ) : (
                      `${mirror.imageSizeGb} GB agora (cresce sozinho)`
                    )}
                  </Stat>
                  <Stat label="Standby preparado">
                    {mirror.lastStageError ? (
                      <span className="text-amber-600 dark:text-amber-400" title={mirror.lastStageError}>
                        com pendências
                      </span>
                    ) : mirror.lastStageAt ? (
                      relativeTime(mirror.lastStageAt)
                    ) : (
                      'ainda não'
                    )}
                  </Stat>
                </div>
                {mirror.lastStageError && (
                  <p className="-mt-2 break-words text-xs text-amber-600 dark:text-amber-400">Preparo do standby: {mirror.lastStageError}</p>
                )}
              </>
            )}

            {(replicatedApps.length > 0 || mirror.includesPanelDatabase) && (
              <div>
                <div className="section-label mb-2">{mirror.status === 'PROMOTED' ? 'Assumido pelo standby' : 'O que está protegido'}</div>
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                  {mirror.includesPanelDatabase && mirror.status !== 'PROMOTED' && (
                    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span className="text-sm font-medium">Painel do Velix</span>
                      <span
                        title={panelCopy?.ready ? `Sobe em ${mirror.targetServerName} no mesmo endereço se este servidor cair` : 'Copiando o painel para o outro servidor — acontece sozinho'}
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] ${
                          panelCopy?.ready ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {panelCopy?.ready && <IconCheckCircle className="h-3 w-3" />}
                        {panelCopy?.ready ? 'painel' : 'preparando a cópia'}
                      </span>
                    </li>
                  )}
                  {replicatedApps.map((a) => (
                    <li key={a.applicationId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <Link href={`/projects/${a.applicationId}`} className="truncate text-sm font-medium hover:text-indigo-600 dark:hover:text-indigo-400">
                        {a.name}
                      </Link>
                      <span className="flex flex-wrap gap-1">
                        {a.services.map((s) => (
                          <Link
                            key={s.name}
                            href={`/projects/${a.applicationId}/services/${encodeURIComponent(s.name)}`}
                            title={s.replicated ? 'Replicado' : 'Não replicado — não sobe no standby'}
                            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] ${
                              s.replicated
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                : 'bg-slate-100 text-slate-400 line-through decoration-slate-300 dark:bg-slate-800 dark:decoration-slate-600'
                            }`}
                          >
                            {s.replicated && <IconCheckCircle className="h-3 w-3" />}
                            {s.name}
                          </Link>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {mirror.status !== 'PROMOTED' && otherApps.length > 0 && (
              <p className="text-xs text-slate-500">
                Sem proteção: {otherApps.map((a, i) => (
                  <span key={a.applicationId}>
                    {i > 0 && ', '}
                    <Link href={`/projects/${a.applicationId}`} className="underline decoration-slate-300 underline-offset-2 hover:text-indigo-600 dark:decoration-slate-600">
                      {a.name}
                    </Link>
                  </span>
                ))}
              </p>
            )}

            {mirror.subs.length > 0 && mirror.status !== 'PROMOTED' && (
              <div>
                <button
                  onClick={() => setShowDetails((v) => !v)}
                  className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  <IconChevronDown className={`h-3.5 w-3.5 transition-transform ${showDetails ? 'rotate-180' : ''}`} />
                  Detalhes do último ciclo
                </button>
                {showDetails && (
                  <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-700">
                    {mirror.subs.map((s) => (
                      <li key={s.sub} className="px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs text-slate-700 dark:text-slate-200">{s.sub}</span>
                          <span className={`text-xs ${s.error ? 'text-red-500' : 'text-slate-400'}`}>
                            {s.error ? `falhou ${subAge(s.ts)}` : `enviado ${subAge(s.lastOk || s.ts)}`}
                          </span>
                        </div>
                        {s.error && <p className="mt-1 break-words font-mono text-[11px] text-red-500/90">{s.error}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              {mirror.status === 'ERROR' ? (
                <button onClick={() => startEnable(mirror.targetServerId, mirror.imageSizeGb)} className="btn-primary flex items-center gap-1.5 px-3 py-2 text-sm">
                  <IconRefresh className="h-4 w-4" /> Tentar novamente
                </button>
              ) : mirror.status !== 'PROMOTED' ? (
                <button
                  onClick={() => setOp({ op: 'server-mirror-sync', title: `Sincronizando com ${mirror.targetServerName}` })}
                  disabled={mirror.status === 'PREPARING'}
                  className="btn-secondary flex items-center gap-1.5 px-3 py-2 text-sm"
                >
                  <IconRefresh className="h-4 w-4" /> Sincronizar agora
                </button>
              ) : null}
              {mirror.status !== 'PROMOTED' && mirror.status !== 'ERROR' && mirror.status !== 'PREPARING' && isAdmin && replicatedApps.length > 0 && (
                <button onClick={() => { setPromoteTyped(''); setPromoteOpen(true); }} className="btn-danger flex items-center gap-1.5 px-3 py-2 text-sm">
                  <IconZap className="h-4 w-4" /> Promover standby
                </button>
              )}
              <button onClick={() => setConfirmDisable(true)} className="btn-ghost ml-auto px-3 py-2 text-sm">
                {mirror.status === 'PROMOTED' ? 'Encerrar espelho' : 'Desativar'}
              </button>
            </div>
          </>
        )}
      </div>

      {confirmDisable && mirror && (
        <ConfirmModal
          title={mirror.status === 'PROMOTED' ? 'Encerrar espelho' : 'Desativar replicação'}
          message={
            mirror.status === 'PROMOTED'
              ? 'Remove o registro deste espelho. As aplicações continuam rodando no servidor que assumiu.'
              : 'Para os envios automáticos e remove a configuração. Nada é apagado nos dois servidores e dá para reativar depois reaproveitando a cópia.'
          }
          confirmLabel={mirror.status === 'PROMOTED' ? 'Encerrar' : 'Desativar'}
          danger
          loading={disabling}
          onConfirm={handleDisable}
          onCancel={() => setConfirmDisable(false)}
        />
      )}

      {promoteOpen && mirror && (
        <Modal title="Promover standby" onClose={() => setPromoteOpen(false)} maxWidth="max-w-lg">
          <div className="space-y-3 text-sm">
            <p className="text-slate-600 dark:text-slate-300">
              <strong>{mirror.targetServerName}</strong> vai assumir {replicatedApps.length === 1 ? 'a aplicação' : `as ${replicatedApps.length} aplicações`}{' '}
              replicadas deste servidor:
            </p>
            <ul className="list-disc space-y-0.5 pl-5 text-slate-600 dark:text-slate-300">
              <li>Se <strong>{serverName}</strong> ainda responde, as apps são paradas aqui e as últimas alterações são enviadas antes — nada se perde.</li>
              <li>Se ele está fora do ar, o standby sobe com a última cópia recebida{mirror.lastSyncAt ? ` (${relativeTime(mirror.lastSyncAt)})` : ''}.</li>
              <li>Os containers sobem no standby e os domínios passam a ser atendidos por ele.</li>
            </ul>
            <Checkbox
              checked={promoteDns}
              onChange={setPromoteDns}
              label="Apontar o DNS dos domínios (Cloudflare) para o standby"
              hint="desmarque se você mesmo vai trocar o DNS"
            />
            <div className="flex gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Não é automático voltar: depois da promoção, as apps passam a pertencer a {mirror.targetServerName}. Se {serverName} voltar sozinho,
                confirme que as apps lá estão paradas.
              </span>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-500">
                Para confirmar, digite <strong className="font-mono">{mirror.targetServerName}</strong>
              </span>
              <input value={promoteTyped} onChange={(e) => setPromoteTyped(e.target.value)} className="input" autoComplete="off" />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setPromoteOpen(false)} className="btn-ghost px-4 py-2 text-sm">
                Cancelar
              </button>
              <button
                disabled={promoteTyped.trim() !== mirror.targetServerName}
                onClick={() => {
                  setPromoteOpen(false);
                  setOp({ op: 'server-mirror-promote', title: `Promovendo ${mirror.targetServerName}`, params: { updateDns: promoteDns } });
                }}
                className="btn-danger px-4 py-2 text-sm"
              >
                Promover agora
              </button>
            </div>
          </div>
        </Modal>
      )}

      {op && (
        <InstallLogModal
          serverId={serverId}
          op={op.op}
          params={op.params}
          title={op.title}
          onClose={() => {
            setOp(null);
            load();
          }}
          onDone={() => load()}
        />
      )}
    </section>
  );
}

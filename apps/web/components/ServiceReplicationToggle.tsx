'use client';

import { useEffect, useState } from 'react';
import {
  apiFetch,
  getServerMirror,
  setServiceReplication,
} from '@/lib/api';
import type { ServerMirrorStatus } from '@/lib/types';
import { Checkbox } from './Checkbox';
import { ConfirmModal } from './Modal';
import { Alert } from './Alert';
import { InstallLogModal } from './InstallLogModal';

/**
 * Liga/desliga a replicação de UM serviço. O trabalho real (remover o
 * container, migrar os volumes DELE pro subvolume btrfs e voltar) roda no
 * canal /ops — o endpoint só devolve o descriptor. Se o servidor ainda não
 * tem um standby definido, o seletor aparece aqui mesmo.
 */
export function ServiceReplicationToggle({
  appId,
  serverId,
  serviceName,
  enabled,
  onChanged,
}: {
  appId: string;
  serverId: string;
  serviceName: string;
  enabled: boolean;
  onChanged: () => void;
}) {
  const [mirror, setMirror] = useState<ServerMirrorStatus | null | undefined>(undefined);
  const [servers, setServers] = useState<{ id: string; name: string; status: string; platformState?: string }[]>([]);
  const [pendingTarget, setPendingTarget] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<{ serverId: string; params: Record<string, unknown>; enabled: boolean } | null>(null);
  // seleção do standby quando o servidor ainda não tem um
  const [targetServerId, setTargetServerId] = useState('');
  const [imageSizeGb, setImageSizeGb] = useState(20);
  // ativação do standby (log ao vivo); ao terminar bem, liga a replicação do serviço
  const [enablingMirror, setEnablingMirror] = useState<{ targetServerId: string; imageSizeGb: number } | null>(null);

  useEffect(() => {
    getServerMirror(serverId)
      // Corpo vazio (sem espelho configurado) vira `undefined` no `apiFetch`,
      // não `null` — mesmo bug do ServerMirrorCard: sem o `?? null`, este
      // componente ficava com o checkbox desabilitado pra sempre em qualquer
      // servidor sem replicação já configurada (`mirror` nunca saía de
      // `undefined`, o mesmo valor do estado inicial "ainda carregando").
      .then((m) => setMirror(m ?? null))
      .catch(() => setMirror(null));
    apiFetch<{ id: string; name: string; status: string; platformState?: string }[]>('/servers')
      .then((all) => setServers(all.filter((s) => s.id !== serverId)))
      .catch(() => {});
  }, [serverId]);

  // Mesmas regras do backend: standby precisa estar online e com o Traefik pronto.
  const candidates = servers.filter((s) => s.status === 'ONLINE');

  async function runToggle(next: boolean) {
    setSubmitting(true);
    setError(null);
    try {
      const desc = await setServiceReplication(appId, serviceName, next);
      setLog({ serverId: desc.serverId, params: desc.params, enabled: next });
      setPendingTarget(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao alterar a replicação');
    } finally {
      setSubmitting(false);
    }
  }

  function defineStandbyThenReplicate() {
    if (!targetServerId) return;
    setError(null);
    setEnablingMirror({ targetServerId, imageSizeGb });
  }

  return (
    <section className="card mb-5 p-4">
      <h2 className="section-title mb-1">Replicação</h2>
      <p className="mb-3 text-sm text-slate-500">
        Com a replicação ligada, os volumes deste serviço vivem num subvolume btrfs e são
        enviados continuamente ao servidor de standby. O serviço fica criado e parado no standby,
        pronto pra assumir.
      </p>

      <Checkbox
        checked={enabled}
        onChange={(next) => setPendingTarget(next)}
        disabled={submitting || mirror === undefined}
        label="Replicar este serviço"
        hint={enabled ? 'ativa' : 'inativa'}
      />

      {error && (
        <div className="mt-2">
          <Alert variant="error">{error}</Alert>
        </div>
      )}

      {mirror && enabled === false && (
        <p className="mt-2 text-xs text-slate-400">
          standby deste servidor: <span className="font-medium">{mirror.targetServerName}</span>
        </p>
      )}

      {/* Ligar, mas o servidor ainda não tem standby → escolhe aqui */}
      {pendingTarget === true && mirror === null && (
        <div className="mt-3 space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <p className="text-sm">Este servidor ainda não tem um servidor de standby. Escolha:</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="mb-1 block font-medium">Servidor de standby</span>
              <select value={targetServerId} onChange={(e) => setTargetServerId(e.target.value)} className="input">
                <option value="">Selecione...</option>
                {candidates.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              onClick={defineStandbyThenReplicate}
              disabled={!targetServerId || !!enablingMirror}
              className="btn-primary px-4 py-2 text-sm"
            >
              Definir standby e replicar
            </button>
            <button onClick={() => setPendingTarget(null)} className="btn-secondary px-3 py-2 text-sm">
              Cancelar
            </button>
          </div>
          {candidates.length === 0 && (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              Nenhum outro servidor pode ser standby: ele precisa estar online e com a plataforma preparada (Traefik instalado).
            </p>
          )}
        </div>
      )}

      {/* Ligar, com standby já definido → confirma direto */}
      {pendingTarget === true && mirror !== null && mirror !== undefined && (
        <ConfirmModal
          title="Replicar este serviço"
          message={`O container "${serviceName}" é removido, os dados dos volumes dele migram pro subvolume replicado (standby: ${mirror.targetServerName}) e o serviço volta a subir. Acompanhe o log ao vivo.`}
          confirmLabel="Ligar e migrar"
          loading={submitting}
          onConfirm={() => runToggle(true)}
          onCancel={() => setPendingTarget(null)}
        />
      )}

      {pendingTarget === false && (
        <ConfirmModal
          title="Desligar replicação do serviço"
          message="Os dados ficam no subvolume; um deploy que recalcule o compose deste serviço recria volumes Docker vazios. Um log curto acompanha a operação."
          confirmLabel="Desligar"
          danger
          loading={submitting}
          onConfirm={() => runToggle(false)}
          onCancel={() => setPendingTarget(null)}
        />
      )}

      {enablingMirror && (
        <InstallLogModal
          serverId={serverId}
          op="server-mirror-enable"
          params={enablingMirror}
          title="Preparando o servidor de standby"
          onClose={() => setEnablingMirror(null)}
          onDone={async (ok) => {
            if (!ok) return;
            const m = await getServerMirror(serverId).catch(() => null);
            setMirror(m ?? null);
            setEnablingMirror(null);
            if (m) await runToggle(true);
          }}
        />
      )}

      {log && (
        <InstallLogModal
          serverId={log.serverId}
          op="service-replication-migrate"
          params={log.params}
          title={log.enabled ? `Replicando o serviço "${serviceName}"` : `Revertendo a replicação de "${serviceName}"`}
          onClose={() => {
            setLog(null);
            onChanged();
          }}
          onDone={() => onChanged()}
        />
      )}
    </section>
  );
}

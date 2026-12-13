'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { IconPlug } from './icons';

/** Publica/troca/remove a porta do serviço direto no servidor (fora do
 * Traefik) — pra conectar um cliente de banco externo tipo DBeaver ou
 * TablePlus, ou expor qualquer outro serviço TCP/UDP. Libera sozinho no
 * firewall (ufw) do servidor, com a opção de restringir a origem por
 * IP/CIDR em vez de deixar aberto pra qualquer um. Extraído de
 * `projects/[id]/services/[name]/page.tsx` pra ser reaproveitado também na
 * tela dedicada de banco de dados. */
type PublishProtocol = 'tcp' | 'udp' | 'both';

const PROTOCOL_LABEL: Record<PublishProtocol, string> = { tcp: 'TCP', udp: 'UDP', both: 'TCP+UDP' };

type PublishablePorts = {
  ports: { port: number; protocol: 'tcp' | 'udp'; recommended: boolean }[];
  current: number | null;
};

export function PublishPortControl({
  applicationId,
  serviceName,
  publishedPort,
  publishedPortAllowedCidr,
  publishedPortProtocol,
  onChange,
}: {
  applicationId: string;
  serviceName: string;
  publishedPort: number | null;
  publishedPortAllowedCidr?: string | null;
  publishedPortProtocol?: PublishProtocol | null;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [port, setPort] = useState(String(publishedPort ?? ''));
  const [restrict, setRestrict] = useState(!!publishedPortAllowedCidr);
  const [cidr, setCidr] = useState(publishedPortAllowedCidr ?? '');
  // '' = automático: o backend usa o protocolo da porta do app (ex.: WireGuard
  // é UDP) — só vai explícito quando o usuário escolhe.
  const [protocol, setProtocol] = useState<PublishProtocol | ''>(publishedPortProtocol ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<PublishablePorts | null>(null);
  // '' = automática (a recomendada do serviço).
  const [target, setTarget] = useState('');

  const portsPath = `/applications/${applicationId}/services/${encodeURIComponent(serviceName)}`;

  useEffect(() => {
    apiFetch<PublishablePorts>(`${portsPath}/publishable-ports`)
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [portsPath, publishedPort]);

  function startEditing() {
    setTarget(info?.current ? String(info.current) : '');
    setEditing(true);
  }

  const containerPort = target.trim() ? Number(target) : null;
  const containerPortValid = containerPort === null || (Number.isInteger(containerPort) && containerPort >= 1 && containerPort <= 65535);
  const recommendedPort = (info?.ports.find((p) => p.recommended) ?? info?.ports[0])?.port;
  const datalistId = `container-ports-${serviceName}`;

  async function publish(newPort: number | null, allowedCidr: string | null, proto: PublishProtocol | null = null) {
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/applications/${applicationId}/services/${encodeURIComponent(serviceName)}/publish-port`, {
        method: 'POST',
        body: JSON.stringify({ port: newPort, allowedCidr, protocol: proto, containerPort: newPort ? containerPort : null }),
      });
      setEditing(false);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao publicar a porta');
    } finally {
      setSaving(false);
    }
  }

  const cidrValid = !restrict || /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(cidr.trim());

  return (
    <div className="border-t border-slate-100 pt-3 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <IconPlug className="h-4 w-4 text-slate-400" aria-hidden />
          {publishedPort ? (
            <span className="text-slate-700 dark:text-slate-200">
              Porta publicada:{' '}
              <span className="font-mono font-medium">
                {publishedPort}/{PROTOCOL_LABEL[publishedPortProtocol ?? 'tcp']}
              </span>
              {info?.current && (
                <span className="text-slate-400">
                  {' '}
                  → interna <span className="font-mono">{info.current}</span>
                </span>
              )}
              {publishedPortAllowedCidr ? (
                <span className="text-slate-400">
                  {' '}
                  · liberada só pra <span className="font-mono">{publishedPortAllowedCidr}</span>
                </span>
              ) : (
                <span className="text-slate-400"> · aberta pra qualquer origem</span>
              )}
            </span>
          ) : (
            <span className="text-slate-400">Sem porta publicada — só acessível dentro do servidor.</span>
          )}
        </div>
        {!editing && (
          <div className="flex gap-2">
            {publishedPort && (
              <button onClick={() => publish(null, null)} disabled={saving} className="text-xs text-red-500 hover:underline disabled:opacity-50">
                Remover
              </button>
            )}
            <button onClick={startEditing} className="text-xs text-indigo-600 hover:underline dark:text-indigo-400">
              {publishedPort ? 'Trocar porta' : 'Publicar porta'}
            </button>
          </div>
        )}
      </div>

      {editing && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              Porta externa
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="ex.: 3306"
                className="input h-8 w-28 py-0 text-xs"
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              → Porta interna
              <input
                type="number"
                min={1}
                max={65535}
                list={datalistId}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={recommendedPort ? `automática (${recommendedPort})` : 'porta no container'}
                className="input h-8 w-40 py-0 text-xs"
              />
              <datalist id={datalistId}>
                {info?.ports.map((p) => (
                  <option key={`${p.port}/${p.protocol}`} value={p.port}>
                    {p.protocol.toUpperCase()}
                    {p.recommended ? ' · recomendada' : ''}
                  </option>
                ))}
              </datalist>
            </label>
            <select
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as PublishProtocol | '')}
              className="input h-8 w-auto py-0 text-xs"
              aria-label="Protocolo"
            >
              <option value="">Automático</option>
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
              <option value="both">TCP+UDP</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <input type="checkbox" checked={restrict} onChange={(e) => setRestrict(e.target.checked)} />
              Restringir por IP/bloco
            </label>
          </div>
          {restrict && (
            <input
              value={cidr}
              onChange={(e) => setCidr(e.target.value)}
              placeholder="ex.: 203.0.113.4/32 (um IP) ou 10.0.0.0/24 (um bloco)"
              className="input h-8 w-full max-w-xs py-0 text-xs"
            />
          )}
          <div className="flex items-center gap-2">
            <button
              onClick={() => publish(Number(port), restrict ? cidr.trim() : null, protocol || null)}
              disabled={saving || !port.trim() || !Number.isInteger(Number(port)) || !cidrValid || !containerPortValid}
              className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {saving ? 'Publicando...' : 'Confirmar'}
            </button>
            <button onClick={() => setEditing(false)} className="text-xs text-slate-500 hover:underline">
              Cancelar
            </button>
          </div>
        </div>
      )}
      {error && (
        <div className="mt-2">
          <Alert variant="error">{error}</Alert>
        </div>
      )}
      <p className="mt-1.5 text-[11px] text-slate-400">
        Publica a porta direto no servidor (fora do Traefik) — pra conectar um cliente de banco de fora, tipo DBeaver ou
        TablePlus, ou expor qualquer outro serviço TCP ou UDP (ex.: VPN, DNS, jogo). O firewall (ufw) do servidor é liberado automaticamente; sem
        restrição, fica aberta pra qualquer origem.
      </p>
    </div>
  );
}

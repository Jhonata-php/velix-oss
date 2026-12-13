'use client';

import { useEffect, useState } from 'react';
import { apiFetch, getUser } from '@/lib/api';
import { Spinner } from './ui/Spinner';
import { IconAlertTriangle } from './icons';
import { fmtDateTime } from '@/lib/time';

interface PanelLocation {
  away: boolean;
  here?: string | null;
  home?: string | null;
  since?: string | null;
  homeBackAt?: string | null;
  returnAt?: string | null;
  kept?: boolean;
  /** origem excluída do cadastro ou sem o painel instalado: não há pra onde devolver */
  homeGone?: boolean;
}

const fmt = (d: string) => fmtDateTime(d, { dateStyle: 'short', timeStyle: 'short' });

/** Painel rodando no outro servidor do cluster porque o de origem caiu. */
export function PanelAwayBanner() {
  const [loc, setLoc] = useState<PanelLocation | null>(null);
  const [busy, setBusy] = useState<'return' | 'keep' | 'adopt' | null>(null);
  const [returning, setReturning] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = getUser()?.role === 'admin';

  function load() {
    apiFetch<PanelLocation>('/cluster/panel-location')
      .then(setLoc)
      .catch(() => undefined);
  }
  useEffect(load, []);

  async function act(kind: 'return' | 'keep') {
    setBusy(kind);
    try {
      await apiFetch(kind === 'return' ? '/cluster/panel-return' : '/cluster/panel-keep', { method: 'POST' });
      if (kind === 'return') setReturning(true);
      else load();
    } finally {
      setBusy(null);
    }
  }

  async function adopt() {
    const here = loc?.here ?? 'este servidor';
    if (!confirm(`Tornar ${here} o servidor do painel? O painel reinicia (cerca de 1 minuto) e passa a guardar a cópia reserva no outro servidor do cluster.`)) return;
    setBusy('adopt');
    setError(null);
    try {
      const r = await apiFetch<{ ok: boolean; error?: string }>('/cluster/panel-adopt', { method: 'POST' });
      if (r.ok) setAdopting(true);
      else setError(r.error ?? 'Não deu pra tornar este o servidor do painel.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não deu pra tornar este o servidor do painel.');
    } finally {
      setBusy(null);
    }
  }

  if (!loc?.away) return null;
  const home = loc.home ?? 'o servidor de origem';

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-xl border border-amber-300/60 bg-amber-50 p-4 sm:flex-row sm:items-center dark:border-amber-700/50 dark:bg-amber-900/15">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
        <IconAlertTriangle className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
          O painel está rodando em {loc.here ?? 'outro servidor'}
          {loc.since ? ` desde ${fmt(loc.since)}` : ''}
        </p>
        <p className="text-xs text-amber-800/80 dark:text-amber-300/70">
          {adopting
            ? `${loc.here ?? 'Este servidor'} agora é o servidor do painel — ele reinicia em cerca de 1 minuto e abre de novo neste mesmo endereço.`
            : loc.homeGone
              ? `${loc.home ? `${loc.home} não tem o painel instalado (servidor novo no lugar da origem)` : 'O servidor de origem não está mais cadastrado'}, então o painel não tem para onde voltar — e, enquanto estiver aqui como reserva, não guarda cópia em outro servidor. Torne ${loc.here ?? 'este servidor'} o servidor do painel.`
              : returning
                ? `Voltando para ${home} — o painel fica fora por cerca de 1 minuto e abre de novo neste mesmo endereço.`
                : !loc.homeBackAt
                  ? `${home} ficou fora do ar e o cluster assumiu. Tudo funciona normalmente; o que você fizer aqui volta junto.`
                  : loc.kept
                    ? `${home} já voltou. Você escolheu manter o painel aqui — volte quando quiser.`
                    : loc.returnAt
                      ? `${home} já voltou. O painel volta para lá sozinho por volta de ${fmt(loc.returnAt)} (os projetos voltam antes).`
                      : `${home} já voltou. A volta automática está desligada — volte quando quiser.`}
        </p>
      </div>
      {error && <p className="text-xs text-red-600 dark:text-red-400 sm:max-w-xs">{error}</p>}
      {isAdmin && loc.homeGone && !adopting && (
        <button onClick={adopt} disabled={!!busy} className="btn-primary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs">
          {busy === 'adopt' && <Spinner className="h-3.5 w-3.5" />}
          Tornar {loc.here ?? 'este'} o servidor do painel
        </button>
      )}
      {isAdmin && !loc.homeGone && loc.homeBackAt && !returning && (
        <div className="flex shrink-0 gap-2">
          {!loc.kept && (
            <button onClick={() => act('keep')} disabled={!!busy} className="btn-secondary px-3 py-1.5 text-xs">
              Manter em {loc.here ?? 'este servidor'}
            </button>
          )}
          <button onClick={() => act('return')} disabled={!!busy} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs">
            {busy === 'return' && <Spinner className="h-3.5 w-3.5" />}
            Voltar agora para {home}
          </button>
        </div>
      )}
    </div>
  );
}

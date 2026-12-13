'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Alert } from './Alert';
import { Checkbox } from './Checkbox';
import { IconRefresh, IconTrash } from './icons';

interface DfRow {
  type: 'images' | 'containers' | 'volumes' | 'buildCache';
  total: number;
  active: number;
  size: string;
  reclaimable: string;
}

interface Usage {
  disk: { used: number; size: number } | null;
  rows: DfRow[];
  looseVolumes: string[];
  protectedVolumes: number;
  looseContainers: string[];
}

const LABEL: Record<DfRow['type'], string> = {
  images: 'Imagens',
  containers: 'Containers',
  volumes: 'Volumes',
  buildCache: 'Cache de build',
};

/**
 * Quanto o Docker ocupa neste servidor e limpeza escolhida — imagens sem uso,
 * cache de build, volumes e containers soltos. Nada que pertença a um projeto
 * do Velix sai (containers parados de propósito, volumes com dados).
 */
export function DockerCleanupCard({ serverId }: { serverId: string }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [result, setResult] = useState<{ done: string[]; freed: string } | null>(null);
  const [pick, setPick] = useState({ images: true, buildCache: true, volumes: false, containers: false });

  function load() {
    setLoading(true);
    setError(null);
    apiFetch<Usage>(`/janitor/servers/${serverId}/usage`, {}, 90_000)
      .then(setUsage)
      .catch((e) => setError(e instanceof Error ? e.message : 'Falha ao consultar o Docker'))
      .finally(() => setLoading(false));
  }
  useEffect(load, [serverId]);

  async function clean() {
    setCleaning(true);
    setError(null);
    setResult(null);
    try {
      const r = await apiFetch<{ done: string[]; freed: string; usage: Usage }>(
        `/janitor/servers/${serverId}/clean`,
        { method: 'POST', body: JSON.stringify(pick) },
        600_000,
      );
      setResult(r);
      setUsage(r.usage);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha na limpeza');
    } finally {
      setCleaning(false);
    }
  }

  const row = (t: DfRow['type']) => usage?.rows.find((r) => r.type === t);
  const nothing = !pick.images && !pick.buildCache && !pick.volumes && !pick.containers;

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Limpeza do Docker</h3>
          <p className="mt-0.5 max-w-xl text-xs text-slate-500 dark:text-slate-400">
            Libere espaço tirando o que nada usa. Containers e volumes dos seus projetos ficam sempre — mesmo parados.
          </p>
        </div>
        <button type="button" onClick={load} disabled={loading} className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs">
          <IconRefresh className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      {error && (
        <div className="mt-3">
          <Alert variant="error">{error}</Alert>
        </div>
      )}
      {result && (
        <div className="mt-3">
          <Alert variant="success">
            Liberado {result.freed}. {result.done.join(' · ')}
          </Alert>
        </div>
      )}

      {!usage ? (
        <p className="mt-4 text-sm text-slate-400">{loading ? 'Consultando o Docker…' : '—'}</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
            {(['images', 'containers', 'volumes', 'buildCache'] as const).map((t) => {
              const r = row(t);
              return (
                <div key={t} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{LABEL[t]}</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900 dark:text-white">{r?.size ?? '0B'}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {r ? `${r.total} no total · ${r.active} em uso` : '—'}
                  </p>
                  <p className="mt-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">libera até {r?.reclaimable ?? '0B'}</p>
                </div>
              );
            })}
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Checkbox
              checked={pick.images}
              onChange={(v) => setPick((p) => ({ ...p, images: v }))}
              label="Imagens sem uso"
              hint="Versões antigas de apps atualizados e de apps removidos."
            />
            <Checkbox
              checked={pick.buildCache}
              onChange={(v) => setPick((p) => ({ ...p, buildCache: v }))}
              label="Cache de build"
              hint="Sobras dos deploys pelo GitHub; o próximo build só fica um pouco mais lento."
            />
            <Checkbox
              checked={pick.volumes}
              onChange={(v) => setPick((p) => ({ ...p, volumes: v }))}
              label={`Volumes soltos (${usage.looseVolumes.length})`}
              hint={
                usage.looseVolumes.length
                  ? `De projetos apagados ou instalados por fora: ${usage.looseVolumes.slice(0, 3).join(', ')}${usage.looseVolumes.length > 3 ? '…' : ''}. Os dados deles são apagados.`
                  : 'Nenhum volume solto.' + (usage.protectedVolumes ? ` ${usage.protectedVolumes} de projetos do Velix ficam protegidos.` : '')
              }
            />
            <Checkbox
              checked={pick.containers}
              onChange={(v) => setPick((p) => ({ ...p, containers: v }))}
              label={`Containers parados soltos (${usage.looseContainers.length})`}
              hint={
                usage.looseContainers.length
                  ? `Que não são de nenhum projeto do Velix: ${usage.looseContainers.slice(0, 3).join(', ')}${usage.looseContainers.length > 3 ? '…' : ''}.`
                  : 'Nenhum container parado fora dos seus projetos.'
              }
            />
          </div>

          <div className="mt-4 flex justify-end">
            <button type="button" onClick={clean} disabled={cleaning || nothing} className="btn-primary flex items-center gap-2 px-4 py-2 text-sm">
              <IconTrash className="h-4 w-4" />
              {cleaning ? 'Limpando…' : 'Limpar agora'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

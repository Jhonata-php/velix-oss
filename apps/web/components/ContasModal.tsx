'use client';

import { useEffect, useState } from 'react';
import { postToNative, useNativeAccounts } from '@/lib/nativeApp';
import { Modal } from './Modal';
import { IconPlus } from './icons';

export function Inicial({ nome, className = 'h-10 w-10 text-base' }: { nome: string; className?: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 font-semibold text-white ${className}`}>
      {(nome.trim() || '?').charAt(0).toUpperCase()}
    </span>
  );
}

/** Servidores Velix em que o app está logado (só dentro do app): trocar, adicionar outro ou remover. */
export function ServidoresModal({ onClose }: { onClose: () => void }) {
  const native = useNativeAccounts();
  // App antigo (sem a lista de servidores) nunca responde: depois de 1,5 s assume isso e
  // usa a tela de painéis que o app antigo já tem.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), 1500);
    return () => clearTimeout(t);
  }, []);
  const oldApp = waited && native.accounts.length === 0;
  return (
    <Modal title="Trocar de servidor" onClose={onClose}>
      <ul className="space-y-1">
        {native.accounts.map((a) => (
          <li key={a.id} className="flex items-center gap-1">
            <button
              type="button"
              disabled={a.active}
              onClick={() => {
                onClose();
                native.switchTo(a.id);
              }}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-left transition enabled:hover:bg-slate-50 enabled:active:bg-slate-100 dark:enabled:hover:bg-white/5"
            >
              <Inicial nome={a.host} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{a.host}</span>
                <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{a.email}</span>
              </span>
              {a.active && <span className="shrink-0 rounded-full bg-indigo-500/10 px-2 py-0.5 text-xs font-medium text-indigo-600 dark:text-indigo-400">Atual</span>}
            </button>
            {!a.active && (
              <button type="button" title="Remover deste aparelho" className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:text-red-500" onClick={() => native.remove(a.id)}>
                Remover
              </button>
            )}
          </li>
        ))}
      </ul>
      {oldApp && <p className="mt-2 px-1 text-xs text-slate-400">Esta versão do app não mostra a lista aqui. Use o botão abaixo (e atualize o app para a lista completa).</p>}
      <button
        type="button"
        className="btn-secondary mt-4 flex w-full items-center justify-center gap-2 px-4 py-2.5 text-sm"
        onClick={() => {
          onClose();
          if (oldApp) postToNative({ type: 'switchInstance' });
          else native.add();
        }}
      >
        <IconPlus className="h-4 w-4" />
        {oldApp ? 'Abrir lista de servidores do app' : 'Adicionar servidor'}
      </button>
    </Modal>
  );
}

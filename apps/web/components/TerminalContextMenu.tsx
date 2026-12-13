'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

export type TerminalMenuPosition = { x: number; y: number } | null;

/** Menu de clique direito pro terminal (xterm não expõe copiar/colar nativo
 * do jeito que usuário de Windows espera) — substitui o menu do navegador
 * por "Copiar" (seleção atual) e "Colar" (clipboard -> input do terminal). */
export function TerminalContextMenu({
  position,
  onClose,
  canCopy,
  onCopy,
  onPaste,
}: {
  position: TerminalMenuPosition;
  onClose: () => void;
  canCopy: boolean;
  onCopy: () => void;
  onPaste: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!position) return;
    function onClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [position, onClose]);

  if (!position || typeof document === 'undefined') return null;

  const left = Math.min(position.x, window.innerWidth - 170);
  const top = Math.min(position.y, window.innerHeight - 90);

  return createPortal(
    <div
      ref={menuRef}
      style={{ left, top }}
      className="fixed z-50 w-40 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-800"
    >
      <button
        disabled={!canCopy}
        onClick={() => {
          onCopy();
          onClose();
        }}
        className="flex w-full items-center px-3 py-2 text-left text-sm text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
      >
        Copiar
      </button>
      <button
        onClick={() => {
          onPaste();
          onClose();
        }}
        className="flex w-full items-center px-3 py-2 text-left text-sm text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700"
      >
        Colar
      </button>
    </div>,
    document.body,
  );
}

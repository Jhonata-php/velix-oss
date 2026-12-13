'use client';

import { IconAlertTriangle } from '@/components/icons';

// Fallback global do Next.js pra erro de runtime não tratado em nenhuma
// página (crash de render, exceção não pega) — sem este arquivo, o Next
// mostra a tela de erro genérica dele.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="animate-blob-1 absolute -left-24 -top-24 h-[24rem] w-[24rem] rounded-full bg-indigo-500/20 blur-3xl dark:bg-indigo-500/15" />
        <div className="animate-blob-2 absolute -right-24 bottom-0 h-[22rem] w-[22rem] rounded-full bg-fuchsia-500/15 blur-3xl dark:bg-fuchsia-500/10" />
      </div>
      <div className="card relative z-10 flex w-full max-w-md flex-col items-center gap-4 px-8 py-12 text-center">
        <span className="icon-chip h-12 w-12 bg-red-500/10 text-red-500 dark:text-red-400">
          <IconAlertTriangle className="h-6 w-6" aria-hidden />
        </span>
        <h1 className="page-title">Não foi possível carregar essa tela</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {error.message || 'Erro inesperado. Tente de novo em instantes.'}
        </p>
        {/* Recarrega de verdade em vez de só `reset()`: o erro mais comum aqui é
            a página aberta ser de uma versão anterior do painel e o servidor já
            ter atualizado — `reset()` redesenharia com o mesmo código velho. */}
        <button
          onClick={() => {
            reset();
            window.location.reload();
          }}
          className="btn-primary mt-2 px-4 py-2 text-sm"
        >
          Tentar de novo
        </button>
      </div>
    </div>
  );
}

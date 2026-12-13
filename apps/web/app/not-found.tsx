import Link from 'next/link';

// Fallback global do Next.js pra qualquer rota que não bate com nada no app —
// sem este arquivo, uma URL errada (link velho, digitação errada) cai na
// página de erro sem estilo do próprio Next em vez de casar com o painel.
export default function NotFound() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="animate-blob-1 absolute -left-24 -top-24 h-[24rem] w-[24rem] rounded-full bg-indigo-500/20 blur-3xl dark:bg-indigo-500/15" />
        <div className="animate-blob-2 absolute -right-24 bottom-0 h-[22rem] w-[22rem] rounded-full bg-fuchsia-500/15 blur-3xl dark:bg-fuchsia-500/10" />
      </div>
      <div className="card relative z-10 flex w-full max-w-md flex-col items-center gap-4 px-8 py-12 text-center">
        <span className="text-6xl font-bold tracking-tight text-indigo-500 dark:text-indigo-400">404</span>
        <h1 className="page-title">Página não encontrada</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          O endereço que você tentou abrir não existe ou foi movido.
        </p>
        <Link href="/dashboard" className="btn-primary mt-2 px-4 py-2 text-sm">
          Voltar pro painel
        </Link>
      </div>
    </div>
  );
}

import { ReactNode } from 'react';
import { IconGithub, IconLayers, IconDatabase, IconBell } from '../icons';

// O que o painel faz — nada de número inventado que pareça dado real.
const FEATURES = [
  { icon: IconGithub, title: 'Deploy pelo Git', text: 'Cada push vira versão no ar' },
  { icon: IconLayers, title: 'Cluster', text: 'Failover entre servidores' },
  { icon: IconDatabase, title: 'Bancos e backup', text: 'Cópias fora do servidor' },
  { icon: IconBell, title: 'Alertas', text: 'No celular, na hora' },
];

// Layout de /login, /forgot-password e /reset-password. Sempre escuro (marca),
// num fundo contínuo: a marca à esquerda (só em telas >= lg) e o formulário
// num cartão de vidro à direita — sem a tela "partida" ao meio de antes.
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="dark relative min-h-screen overflow-hidden bg-[#07060d] pt-[env(safe-area-inset-top)] text-slate-200">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div
          className="absolute inset-0 opacity-[0.06] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_40%,#000_40%,transparent_100%)]"
          style={{ backgroundImage: 'linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)', backgroundSize: '56px 56px' }}
        />
        <div className="auth-aurora absolute -left-40 -top-48 h-[40rem] w-[40rem] rounded-full bg-indigo-600/30 blur-[120px]" />
        <div className="auth-aurora absolute -right-32 top-1/3 h-[34rem] w-[34rem] rounded-full bg-fuchsia-600/15 blur-[120px] [animation-delay:-6s]" />
        <div className="auth-aurora absolute -bottom-56 left-1/3 h-[30rem] w-[30rem] rounded-full bg-cyan-500/10 blur-[120px] [animation-delay:-12s]" />
      </div>

      <div className="relative z-10 mx-auto grid min-h-screen max-w-6xl items-center gap-16 px-4 py-10 sm:px-6 lg:grid-cols-[1.1fr_0.9fr] lg:px-8">
        <div className="hidden lg:block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-wordmark-white.png" alt="Velix" className="animate-logo-pop h-9" />
          <p className="animate-fade-up mt-14 flex w-fit items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-400/5 px-3 py-1 text-xs font-medium text-emerald-300 [animation-delay:60ms]">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            Seu painel Velix
          </p>
          <h1 className="animate-fade-up mt-5 text-5xl font-bold leading-[1.05] tracking-tight text-white [animation-delay:120ms]">
            Infraestrutura
            <br />
            <span className="bg-gradient-to-r from-indigo-300 via-violet-300 to-fuchsia-300 bg-clip-text text-transparent">sob controle.</span>
          </h1>
          <p className="animate-fade-up mt-5 max-w-md text-base leading-relaxed text-slate-400 [animation-delay:180ms]">
            Servidores, aplicações, bancos de dados e disponibilidade num lugar só.
          </p>
          <div className="mt-10 grid max-w-lg grid-cols-2 gap-3">
            {FEATURES.map((f, i) => (
              <div
                key={f.title}
                className="animate-fade-up rounded-xl border border-white/[0.07] bg-white/[0.03] p-3.5 backdrop-blur-sm transition duration-300 hover:-translate-y-0.5 hover:border-indigo-400/30"
                style={{ animationDelay: `${240 + i * 60}ms` }}
              >
                <f.icon className="h-4 w-4 text-indigo-300" aria-hidden />
                <p className="mt-2 text-sm font-semibold text-white">{f.title}</p>
                <p className="text-xs text-slate-500">{f.text}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-center lg:justify-end">
          <div className="animate-fade-up w-full max-w-[400px]">
            <div className="auth-card p-7 sm:p-8">{children}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

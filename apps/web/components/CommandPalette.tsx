'use client';

import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { DOCS_URL } from '@/lib/docs';
import {
  IconSearch,
  IconGlobe,
  IconFileText,
  IconServer,
  IconLayoutGrid,
  IconDashboard,
  IconStore,
  IconDatabase,
  IconDownload,
  IconSettings,
  IconClock,
  IconPlus,
  IconShield,
  IconActivity,
} from './icons';

interface Entry {
  id: string;
  group: 'Ir para' | 'Servidores' | 'Projetos' | 'Ações';
  label: string;
  hint?: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  keywords?: string;
}

const PAGES: Entry[] = [
  { id: 'p-dash', group: 'Ir para', label: 'Dashboard', href: '/dashboard', icon: IconDashboard, keywords: 'inicio visao geral saude' },
  { id: 'p-servers', group: 'Ir para', label: 'Servidores', href: '/servers', icon: IconServer },
  { id: 'p-projects', group: 'Ir para', label: 'Projetos', href: '/projects', icon: IconLayoutGrid, keywords: 'apps aplicacoes' },
  { id: 'p-library', group: 'Ir para', label: 'Loja de aplicativos', href: '/library', icon: IconStore, keywords: 'catalogo instalar' },
  { id: 'p-domains', group: 'Ir para', label: 'Domínios', href: '/domains', icon: IconGlobe, keywords: 'cloudflare dns zona https' },
  { id: 'p-db', group: 'Ir para', label: 'Bancos de dados', href: '/databases', icon: IconDatabase, keywords: 'mysql postgres backup' },
  { id: 'p-activity', group: 'Ir para', label: 'Histórico', href: '/activity', icon: IconClock, keywords: 'atividade auditoria log quem' },
  { id: 'p-updates', group: 'Ir para', label: 'Atualizações', href: '/updates', icon: IconDownload, keywords: 'versao release' },
  { id: 'p-settings', group: 'Ir para', label: 'Configurações', href: '/settings', icon: IconSettings, keywords: 'usuarios backup limpeza disco' },
  { id: 'p-status', group: 'Ir para', label: 'Página de status', href: '/settings?tab=status', icon: IconActivity, keywords: 'uptime disponibilidade certificado ssl https publica clientes' },
  { id: 'p-docs', group: 'Ir para', label: 'Documentação', href: DOCS_URL, icon: IconFileText, keywords: 'ajuda guia tutorial manual como' },
  { id: 'p-security', group: 'Ir para', label: 'Segurança', href: '/settings/security', icon: IconShield, keywords: '2fa sessoes senha' },
];

const ACTIONS: Entry[] = [
  { id: 'a-project', group: 'Ações', label: 'Criar projeto', href: '/projects?novo=1', icon: IconPlus, keywords: 'novo app' },
  { id: 'a-app', group: 'Ações', label: 'Instalar aplicativo da loja', href: '/library', icon: IconStore, keywords: 'wordpress n8n' },
  { id: 'a-server', group: 'Ações', label: 'Adicionar servidor', href: '/servers?novo=1', icon: IconPlus, keywords: 'cadastrar vps' },
];

/** Normaliza pra busca sem acento/caixa ("replicacao" acha "Replicação"). */
function norm(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function score(e: Entry, q: string): number {
  if (!q) return 1;
  const label = norm(e.label);
  const hay = `${label} ${norm(e.hint ?? '')} ${norm(e.keywords ?? '')}`;
  if (label.startsWith(q)) return 3;
  if (label.includes(q)) return 2;
  return q.split(/\s+/).every((t) => hay.includes(t)) ? 1 : 0;
}

/**
 * Paleta de comandos (⌘K / Ctrl+K): acha servidor, projeto, página ou ação
 * digitando — sem precisar navegar menu por menu.
 */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [dynamic, setDynamic] = useState<Entry[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    }
    function onOpen() {
      setOpen(true);
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('velix:command-palette', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('velix:command-palette', onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    setTimeout(() => inputRef.current?.focus(), 0);
    Promise.all([
      apiFetch<{ id: string; name: string; status: string; publicIp: string | null }[]>('/servers').catch(() => []),
      apiFetch<{ id: string; name: string; slug: string; status: string; server?: { name: string } }[]>('/applications').catch(() => []),
    ]).then(([servers, apps]) => {
      setDynamic([
        ...servers.map((s) => ({
          id: `s-${s.id}`,
          group: 'Servidores' as const,
          label: s.name,
          hint: [s.publicIp, s.status === 'ONLINE' ? null : s.status.toLowerCase()].filter(Boolean).join(' · '),
          href: `/servers/${s.id}`,
          icon: IconServer,
        })),
        ...apps.map((a) => ({
          id: `a-${a.id}`,
          group: 'Projetos' as const,
          label: a.name,
          hint: a.server?.name,
          href: `/projects/${a.id}`,
          icon: IconLayoutGrid,
          keywords: a.slug,
        })),
      ]);
    });
  }, [open]);

  const results = useMemo(() => {
    const q = norm(query.trim());
    const all = [...dynamic, ...PAGES, ...ACTIONS];
    return all
      .map((e) => ({ e, s: score(e, q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, q ? 30 : 40)
      .map((x) => x.e);
  }, [query, dynamic]);

  // agrupa mantendo a ordem de relevância
  const grouped = useMemo(() => {
    const order: Entry['group'][] = query ? [] : ['Ir para', 'Servidores', 'Projetos', 'Ações'];
    for (const r of results) if (!order.includes(r.group)) order.push(r.group);
    return order.map((g) => ({ group: g, items: results.filter((r) => r.group === g) })).filter((g) => g.items.length > 0);
  }, [results, query]);
  const flat = grouped.flatMap((g) => g.items);

  const go = useCallback(
    (e: Entry | undefined) => {
      if (!e) return;
      setOpen(false);
      if (e.href.startsWith('http')) window.open(e.href, '_blank', 'noopener');
      else router.push(e.href);
    },
    [router],
  );

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open || typeof document === 'undefined') return null;

  let idx = -1;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/50 p-4 pt-[12vh] backdrop-blur-sm" onMouseDown={() => setOpen(false)}>
      <div
        className="modal-pop w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Buscar"
      >
        <div className="flex items-center gap-3 border-b border-slate-100 px-4 dark:border-slate-800">
          <IconSearch className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, flat.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                go(flat[active]);
              }
            }}
            placeholder="Buscar servidor, projeto, página ou ação..."
            className="h-12 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          <kbd className="hidden rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-400 dark:border-slate-700 sm:inline">esc</kbd>
        </div>
        <div ref={listRef} className="max-h-[55vh] overflow-y-auto p-2">
          {flat.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-slate-400">Nada encontrado para “{query}”.</p>
          ) : (
            grouped.map((g) => (
              <div key={g.group} className="mb-1">
                <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g.group}</p>
                {g.items.map((e) => {
                  idx += 1;
                  const i = idx;
                  const Icon = e.icon;
                  return (
                    <button
                      key={e.id}
                      data-idx={i}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(e)}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                        i === active ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300' : 'text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${i === active ? '' : 'text-slate-400'}`} />
                      <span className="min-w-0 flex-1 truncate">{e.label}</span>
                      {e.hint && <span className="shrink-0 truncate text-xs text-slate-400">{e.hint}</span>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-slate-100 px-4 py-2 text-[11px] text-slate-400 dark:border-slate-800">
          <span>
            <kbd className="font-sans">↑↓</kbd> navegar
          </span>
          <span>
            <kbd className="font-sans">↵</kbd> abrir
          </span>
          <span className="ml-auto">
            <kbd className="font-sans">⌘K</kbd> abre de qualquer tela
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Abre a paleta a partir de um botão (ex.: campo de busca do topo). */
export function openCommandPalette() {
  window.dispatchEvent(new Event('velix:command-palette'));
}

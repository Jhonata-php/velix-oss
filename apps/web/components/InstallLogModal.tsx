'use client';

import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { getToken } from '@/lib/api';
import { getTerminalTheme } from '@/lib/terminalTheme';
import { TerminalWindow } from './TerminalChrome';
import { IconChevronDown } from './icons';
import '@xterm/xterm/css/xterm.css';

export type Op =
  | 'docker-install'
  | 'docker-uninstall'
  | 'traefik-install'
  | 'traefik-uninstall'
  | 'server-prepare'
  | 'service-deploy'
  | 'service-deploy-git'
  | 'service-redeploy-git'
  | 'service-rollback-git'
  | 'container-logs'
  | 'service-add'
  | 'service-move'
  | 'service-db-import'
  | 'database-backup-run'
  | 'volume-backup-run'
  | 'updates-install'
  | 'mysql-install'
  | 'service-replication-migrate'
  | 'server-mirror-enable'
  | 'server-mirror-sync'
  | 'server-protect-all'
  | 'server-optimize-databases'
  | 'panel-standby-prepare'
  | 'server-mirror-promote'
  | 'cluster-move-app'
  | 'replication-restore'
  | 'cluster-enable'
  | 'host-install'
  | 'host-version'
  | 'host-uninstall'
  | 'host-standby'
  | 'host-backup';

export type OpsLogStatus = 'connecting' | 'running' | 'done-ok' | 'done-error';

interface PanelProps {
  serverId: string;
  op: Op;
  params?: Record<string, unknown>;
  onDone: (ok: boolean, result: unknown) => void;
  onStatusChange?: (status: OpsLogStatus) => void;
  /** Cada linha completa de saída, já sem quebras — permite que uma tela de
   * progresso acompanhe o que está acontecendo de verdade em vez de exibir
   * frases genéricas em rodízio. */
  onLine?: (line: string) => void;
}

/** Terminal + WebSocket do canal /ops, sem moldura de modal — reutilizável tanto
 * pelo `InstallLogModal` (overlay de tela cheia) quanto embutido dentro de outro
 * layout (ex.: a etapa "Implantação" do assistente de instalação). */
export function OpsLogPanel({ serverId, op, params, onDone, onStatusChange, onLine }: PanelProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<import('@xterm/xterm').Terminal | null>(null);
  // Em ref, não em estado: o efeito que abre o WebSocket não pode depender de
  // uma função nova a cada render, senão reconecta e reinicia a operação.
  const onLineRef = useRef(onLine);
  onLineRef.current = onLine;
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  function setStatus(s: OpsLogStatus) {
    onStatusChange?.(s);
  }

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = getTerminalTheme(isDark);
  }, [isDark]);

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let term: import('@xterm/xterm').Terminal | null = null;
    let resizeObserver: ResizeObserver | null = null;

    async function start() {
      const { Terminal } = await import('@xterm/xterm');
      const { FitAddon } = await import('@xterm/addon-fit');
      if (disposed || !containerRef.current) return;

      term = new Terminal({
        disableStdin: true,
        cursorBlink: false,
        fontSize: 12,
        lineHeight: 1.4,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        theme: getTerminalTheme(isDark),
      });
      termRef.current = term;
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(containerRef.current);
      fitAddon.fit();
      resizeObserver = new ResizeObserver(() => fitAddon.fit());
      resizeObserver.observe(containerRef.current);

      let buffer = '';
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${protocol}://${location.host}/ops?serverId=${serverId}&token=${getToken()}`);

      ws.onopen = () => {
        setStatus('running');
        ws?.send(JSON.stringify({ type: 'start', op, params }));
      };
      ws.onerror = () => {
        term?.write('\r\n\x1b[31mFalha na conexão do canal de log.\x1b[0m\r\n');
        setStatus('done-error');
      };
      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'log') {
          term?.write(msg.data.replace(/\n/g, '\r\n'));
          if (onLineRef.current) {
            // Um chunk pode trazer várias linhas ou meia linha; só as completas
            // interessam pra quem está mostrando "o que está acontecendo agora".
            buffer += msg.data;
            const parts = buffer.split('\n');
            buffer = parts.pop() ?? '';
            for (const line of parts) {
              const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
              if (clean) onLineRef.current(clean);
            }
          }
        } else if (msg.type === 'done') {
          const ok = !!msg.ok;
          term?.write(`\r\n\x1b[${ok ? '32' : '31'}m${ok ? '✓ Concluído com sucesso.' : '✗ Falhou.'}\x1b[0m\r\n`);
          // Sem isto, uma falha que não passou por nenhuma linha de log antes
          // (ex.: validação que já rejeita de cara) deixava o terminal vazio,
          // só com "✗ Falhou." e nenhuma pista do motivo.
          if (!ok && msg.error) term?.write(`\x1b[31m${String(msg.error).replace(/\n/g, '\r\n')}\x1b[0m\r\n`);
          setStatus(ok ? 'done-ok' : 'done-error');
          onDone(ok, ok ? msg.result : msg.error);
        }
      };
    }

    start();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      ws?.close();
      term?.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, op]);

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />;
}

interface Props {
  serverId: string;
  op: Op;
  params?: Record<string, unknown>;
  title: string;
  onClose: () => void;
  onDone: (ok: boolean, result: unknown) => void;
}

const STATUS_BADGE: Record<OpsLogStatus, string> = {
  connecting: 'bg-slate-500/15 text-slate-600 dark:text-slate-300',
  running: 'bg-amber-500/15 text-amber-400',
  'done-ok': 'bg-green-500/15 text-green-400',
  'done-error': 'bg-red-500/15 text-red-400',
};

function StatusBadge({ status }: { status: OpsLogStatus }) {
  return (
    <span className={`badge ${STATUS_BADGE[status]}`}>
      {(status === 'running' || status === 'connecting') && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
      {status === 'connecting' && 'Conectando'}
      {status === 'running' && 'Executando'}
      {status === 'done-ok' && 'Concluído'}
      {status === 'done-error' && 'Falhou'}
    </span>
  );
}

/**
 * Minimizar em vez de só permitir fechar quando termina: operações longas
 * (build de imagem, principalmente) bloqueavam a tela inteira até acabar —
 * sem jeito de continuar navegando o painel enquanto isso roda em segundo
 * plano. O painel (`OpsLogPanel`, com o WebSocket do canal /ops dentro)
 * nunca desmonta ao minimizar — só o wrapper visual sai da tela (posição
 * fixa fora da viewport) — porque desmontar fecharia o WebSocket e, pior,
 * reabrir mandaria outro `{type:'start'}` pro mesmo op (uma implantação
 * rodando em paralelo com ela mesma).
 */
export function InstallLogModal({ serverId, op, params, title, onClose, onDone }: Props) {
  const [status, setStatus] = useState<OpsLogStatus>('connecting');
  const [minimized, setMinimized] = useState(false);
  const canClose = status === 'done-ok' || status === 'done-error';

  return (
    <>
      {minimized && (
        <button
          onClick={() => setMinimized(false)}
          className="modal-pop fixed bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] right-4 z-30 md:bottom-4 flex max-w-xs items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2.5 text-sm shadow-xl transition hover:shadow-2xl dark:border-neutral-800 dark:bg-[#171717]"
        >
          <StatusBadge status={status} />
          <span className="truncate font-medium text-slate-700 dark:text-neutral-200">{title}</span>
        </button>
      )}

      <div
        className={
          minimized
            ? 'fixed left-[-9999px] top-0 h-[50vh] w-[640px]'
            : 'overlay-fade fixed inset-0 z-30 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-md'
        }
      >
        <div className={minimized ? '' : 'modal-pop w-full max-w-2xl'}>
          <TerminalWindow
            title={title}
            className={minimized ? '' : 'max-h-[85vh] shadow-2xl'}
            actions={
              <>
                <StatusBadge status={status} />
                <button
                  onClick={() => setMinimized(true)}
                  title="Minimizar — continua rodando em segundo plano"
                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5"
                >
                  <IconChevronDown className="h-4 w-4" aria-hidden />
                </button>
                <button
                  onClick={onClose}
                  disabled={!canClose}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-300 dark:hover:bg-white/5"
                >
                  Fechar
                </button>
              </>
            }
            bodyClassName="flex h-[50vh] min-h-[260px] p-3"
          >
            <OpsLogPanel serverId={serverId} op={op} params={params} onDone={onDone} onStatusChange={setStatus} />
          </TerminalWindow>
        </div>
      </div>
    </>
  );
}

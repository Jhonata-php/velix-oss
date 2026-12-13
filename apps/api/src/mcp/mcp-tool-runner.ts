import type { AuditService } from '../audit/audit.service';
import { roleAtLeast, type Role } from '../auth/roles.guard';
import type { McpAuth } from './api-token.service';

/** Resposta de ferramenta no formato do MCP (CallToolResult). */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export interface ToolPolicy {
  /** write = muda algo; exige token com escopo write. */
  kind: 'read' | 'write';
  /** Papel mínimo do dono do token — o mesmo que a tela exige pra essa ação. */
  minRole?: Role;
  /** Rótulo da ação na linha do tempo quando a ferramenta não devolve um mais específico. */
  title?: string;
}

/** Erro com mensagem pra IA ler (não é falha interna). */
export class ToolError extends Error {}

const MAX_TEXT = 60_000;

export function textResult(data: unknown, isError = false): ToolResult {
  let text = typeof data === 'string' ? data : JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? Number(v) : v), 2);
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n… (cortado em ${MAX_TEXT} caracteres)`;
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/** Motivo da recusa, ou null se pode. */
export function denyReason(auth: Pick<McpAuth, 'scope' | 'role'>, policy: ToolPolicy): string | null {
  if (policy.kind === 'write' && auth.scope !== 'write') {
    return 'Este token é só de leitura. Crie um token com "leitura e ações" em Configurações → Assistentes de IA.';
  }
  const min = policy.minRole ?? (policy.kind === 'write' ? 'operator' : 'viewer');
  if (!roleAtLeast(auth.role, min)) {
    return min === 'admin' ? 'Só administradores podem executar esta ação.' : 'O perfil do dono do token não permite esta ação.';
  }
  return null;
}

/** Argumentos vão pra auditoria: só valores curtos, nada de texto longo. */
function auditArgs(args: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    out[k] = typeof v === 'string' ? v.slice(0, 120) : typeof v === 'number' || typeof v === 'boolean' ? v : '…';
  }
  return out;
}

/**
 * Toda chamada de ferramenta passa por aqui: confere escopo e papel, executa
 * e grava na auditoria com o nome do token — inclusive as recusadas e as que
 * falharam. Ações viram ACTION (aparecem na linha do tempo do painel como
 * "Via IA (nome do token): ..."); consultas viram MCP_READ.
 */
export class McpToolRunner {
  constructor(
    private readonly auth: McpAuth,
    private readonly audit: Pick<AuditService, 'record'>,
    private readonly client: { ip?: string | null; userAgent?: string | null } = {},
  ) {}

  get identity() {
    return this.auth;
  }

  /** Quem pediu, pra gravar em campos "requestedBy"/"triggeredBy". */
  get actorLabel() {
    return `${this.auth.email} via IA (${this.auth.tokenName})`;
  }

  async run(
    tool: string,
    policy: ToolPolicy,
    args: Record<string, unknown>,
    fn: () => Promise<{ data: unknown; label?: string; serverId?: string | null }>,
  ): Promise<ToolResult> {
    const started = Date.now();
    const denied = denyReason(this.auth, policy);
    if (denied) {
      await this.record(tool, policy, args, { ok: false, error: denied, denied: true, durationMs: 0 });
      return textResult(denied, true);
    }
    try {
      const out = await fn();
      await this.record(tool, policy, args, { ok: true, durationMs: Date.now() - started, label: out.label, serverId: out.serverId });
      return textResult(out.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.record(tool, policy, args, { ok: false, error: msg, durationMs: Date.now() - started });
      return textResult(msg, true);
    }
  }

  /** Pra ações que terminam depois da resposta (deploy, backup de banco). */
  recordLater(tool: string, label: string, ok: boolean, error?: string, serverId?: string | null) {
    return this.record(tool, { kind: 'write' }, {}, { ok, error, label, serverId, durationMs: undefined });
  }

  private async record(
    tool: string,
    policy: ToolPolicy,
    args: Record<string, unknown>,
    r: { ok: boolean; error?: string; denied?: boolean; durationMs?: number; label?: string; serverId?: string | null },
  ) {
    const base = {
      via: 'mcp',
      tool,
      tokenId: this.auth.tokenId,
      tokenName: this.auth.tokenName,
      args: auditArgs(args),
      ok: r.ok,
      ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
      ...(r.error ? { error: r.error.slice(0, 300) } : {}),
      ...(r.denied ? { denied: true } : {}),
      ...(r.serverId ? { serverId: r.serverId } : {}),
    };
    await this.audit.record({
      event: policy.kind === 'write' ? 'ACTION' : 'MCP_READ',
      userId: this.auth.userId,
      email: this.auth.email,
      ip: this.client.ip ?? null,
      userAgent: this.client.userAgent ?? null,
      metadata:
        policy.kind === 'write'
          ? { label: `Via IA (${this.auth.tokenName}): ${r.denied ? 'recusado — ' : ''}${r.label ?? policy.title ?? tool}`, ...base }
          : base,
    });
  }
}

/**
 * Tira segredos do diagnóstico que vai junto do chamado de suporte. O
 * diagnóstico nunca lê .env nem tabelas de credencial — isto é a segunda
 * linha: log e mensagem de erro às vezes carregam um token, uma URL com
 * senha ou uma chave, e nada disso pode sair do servidor do cliente.
 */

const MASK = '[removido]';

const PATTERNS: [RegExp, string | ((...m: string[]) => string)][] = [
  // Bloco PEM inteiro (chave privada SSH/TLS).
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, MASK],
  // Credencial embutida em URL: postgres://user:senha@host, https://x:y@...
  [/\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]+):([^\s@/]+)@/gi, (_m, scheme: string, user: string) => `${scheme}${user}:${MASK}@`],
  // Authorization: Bearer xxx / Basic xxx
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, (_m, kind: string) => `${kind} ${MASK}`],
  // JWT (três partes base64url começando por eyJ).
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MASK],
  // Prefixos conhecidos: licença e token de API do Velix (vlx_), GitHub, Slack, Stripe, Asaas ($aact_), AWS, Google.
  [/(?:\b(?:vlx_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abpr]-|sk_live_|sk_test_|rk_live_)|\$aact_)[A-Za-z0-9_$-]{8,}/g, MASK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MASK],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, MASK],
  // chave=valor / "chave": "valor" com nome de segredo.
  [
    /(["']?\b[\w.-]*(?:password|passwd|senha|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential|license[_-]?key|authorization)[\w.-]*["']?\s*[:=]\s*)(["']?)(?!\[removido\]|Bearer\b|Basic\b)([^"'\s,;}&]+)(\2)/gi,
    (_m, key: string, q: string, _v: string, q2: string) => `${key}${q}${MASK}${q2}`,
  ],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep as never);
  return out;
}

/** Aplica redactSecrets em toda string de um objeto (cópia profunda). */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Campo com nome de segredo some inteiro, seja qual for o valor.
      out[k] = /password|secret|token|apikey|api_key|privatekey|private_key|licensekey|license_key|credential/i.test(k) ? MASK : redactDeep(v);
    }
    return out as T;
  }
  return value;
}

/** Últimas `max` linhas, sem códigos de cor ANSI, já sem segredos. */
export function tailLogLines(raw: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '');
  const lines = clean.split('\n').filter((l) => l.trim() !== '');
  return redactSecrets(lines.slice(-max).join('\n'));
}

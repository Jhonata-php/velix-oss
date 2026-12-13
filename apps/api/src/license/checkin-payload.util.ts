/**
 * Partes do check-in que alimentam o aviso de "instalação sem sinal" do
 * Velix Cloud (velix-admin, internal/api/silence.go): quando o check-in para
 * de chegar, o Cloud avisa o dono por e-mail e nos aparelhos listados aqui —
 * sem depender deste servidor, que é justamente o que caiu.
 */

/** De quanto em quanto tempo o check-in sai — o Cloud usa pra saber quando o silêncio já é queda. */
export const CHECKIN_EVERY_SEC = 60;

const MAX_TOKENS = 500;

/** Tokens FCM pro Cloud guardar: sem repetidos, só caracteres de token e no máximo 500 (o limite dele). */
export function checkinPushTokens(tokens: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const t = raw.trim();
    if (!t || t.length > 4096 || seen.has(t) || !/^[A-Za-z0-9:_-]+$/.test(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length === MAX_TOKENS) break;
  }
  return out;
}

/**
 * Nome do servidor onde o painel roda agora. No painel reserva o banco é a
 * cópia do principal (lá o `isLocal` ainda é o servidor que caiu), então vale
 * o servidor de VELIX_LOCAL_SERVER_ID, que o preparo do reserva troca pelo do
 * nó par; sem ele, o local; por último o nome do .env.
 */
export function checkinNodeName(opts: { standby: boolean; byIdName: string | null; localName: string | null; envName: string | undefined }): string {
  const name = opts.byIdName ?? (opts.standby ? null : opts.localName) ?? opts.envName?.trim() ?? '';
  return name.slice(0, 80);
}

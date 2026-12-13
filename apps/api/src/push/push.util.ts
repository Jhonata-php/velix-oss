export interface FcmResponse {
  success: boolean;
  error?: { code?: string };
}

/**
 * Só remove o token quando o FCM confirma que ele não existe mais ou nunca
 * vai funcionar de novo (desinstalou o app, trocou de aparelho, token
 * corrompido) — erros transitórios (rede, limite de taxa) não devem apagar
 * um token que ainda pode funcionar depois.
 */
const PERMANENT_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
  // NÃO entra aqui 'messaging/mismatched-credential': é a credencial DO
  // SERVIDOR que é de outro projeto do Firebase, não o aparelho que sumiu.
  // Estava na lista e cada envio com a credencial errada apagava todos os
  // celulares registrados.
]);

export function collectInvalidTokens(tokens: string[], responses: FcmResponse[]): string[] {
  const invalid: string[] = [];
  responses.forEach((res, i) => {
    if (!res.success && res.error?.code && PERMANENT_ERROR_CODES.has(res.error.code)) {
      invalid.push(tokens[i]);
    }
  });
  return invalid;
}

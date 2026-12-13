/** Rótulos das ações feitas pela tela (HTTP) — ver HttpAuditInterceptor. */

/** Rotas que já viram outro evento (login, operações /ops, MCP e tokens de
 * API) ou que são só ruído (renovar token, marcar notificação) — não entram
 * no histórico. */
const SKIP = [/^\/api\/auth\//, /^\/api\/push\//, /\/terminal/, /\/ops/, /^\/api\/mcp(\/|$)/, /^\/api\/api-tokens(\/|$)/, /^\/api\/oauth\//];

const RULES: [string, RegExp, string][] = [
  ['DELETE', /^\/api\/applications\/[^/]+$/, 'Removeu um projeto'],
  ['POST', /^\/api\/applications$/, 'Criou um projeto'],
  ['PATCH', /^\/api\/applications\/[^/]+$/, 'Renomeou um projeto'],
  ['POST', /^\/api\/applications\/[^/]+\/domains/, 'Adicionou um domínio'],
  ['PATCH', /^\/api\/applications\/[^/]+\/domains/, 'Alterou um domínio'],
  ['PUT', /^\/api\/applications\/[^/]+\/domains/, 'Alterou um domínio'],
  ['DELETE', /\/domains\//, 'Removeu um domínio'],
  ['PUT', /\/env$/, 'Alterou variáveis de ambiente'],
  ['PATCH', /\/env$/, 'Alterou variáveis de ambiente'],
  ['PATCH', /\/advanced$/, 'Alterou a configuração avançada de um serviço'],
  ['POST', /\/volumes$/, 'Adicionou um volume'],
  ['DELETE', /\/volumes\//, 'Removeu um volume'],
  ['POST', /\/published-port|\/port$/, 'Publicou uma porta'],
  ['POST', /\/services\/[^/]+\/(start|stop|restart)$/, 'Ligou/desligou um serviço'],
  ['POST', /\/tasks$/, 'Criou uma tarefa agendada'],
  ['PATCH', /^\/api\/scheduled-tasks\//, 'Alterou uma tarefa agendada'],
  ['DELETE', /^\/api\/scheduled-tasks\//, 'Removeu uma tarefa agendada'],
  ['POST', /^\/api\/scheduled-tasks\/[^/]+\/run$/, 'Rodou uma tarefa agendada'],
  ['POST', /^\/api\/servers$/, 'Cadastrou um servidor'],
  ['DELETE', /^\/api\/servers\/[^/]+$/, 'Removeu um servidor'],
  ['PATCH', /^\/api\/servers\/[^/]+$/, 'Alterou um servidor'],
  ['POST', /^\/api\/servers\/[^/]+\/reboot$/, 'Reiniciou um servidor'],
  ['DELETE', /^\/api\/servers\/[^/]+\/mirror$/, 'Desativou a replicação de um servidor'],
  ['PATCH', /^\/api\/servers\/[^/]+\/mirror$/, 'Alterou a frequência da replicação'],
  ['POST', /^\/api\/backups\/run$/, 'Rodou o backup do painel'],
  ['PATCH', /^\/api\/backups\/config$/, 'Alterou o backup do painel'],
  ['POST', /^\/api\/janitor\/run$/, 'Rodou a limpeza de disco'],
  ['PATCH', /^\/api\/janitor\/config$/, 'Alterou a limpeza de disco'],
  ['POST', /^\/api\/cloudflare/, 'Alterou a integração com a Cloudflare'],
  ['DELETE', /^\/api\/cloudflare/, 'Desconectou a Cloudflare'],
  ['POST', /^\/api\/updates\/apply$/, 'Atualizou o Velix'],
  ['POST', /^\/api\/alerts\/channels$/, 'Adicionou um destino de alerta'],
  ['DELETE', /^\/api\/alerts\/channels\//, 'Removeu um destino de alerta'],
  ['POST', /^\/api\/backup-destinations$/, 'Adicionou um destino de backup'],
  ['PUT', /^\/api\/auto-heal\/settings$/, 'Alterou a auto-correção'],
  ['POST', /^\/api\/auto-heal\/problems\/[^/]+\/fix$/, 'Pediu um conserto da auto-correção'],
  ['DELETE', /^\/api\/backup-destinations\//, 'Removeu um destino de backup'],
];

/** null = não registrar. */
export function httpActionLabel(method: string, path: string): string | null {
  const m = method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return null;
  const p = path.split('?')[0];
  if (SKIP.some((r) => r.test(p))) return null;
  for (const [rm, re, label] of RULES) if (rm === m && re.test(p)) return label;
  // Ação sem rótulo próprio: registra mesmo assim, de forma genérica.
  const verb = m === 'DELETE' ? 'Removeu' : m === 'POST' ? 'Executou' : 'Alterou';
  return `${verb} ${p.replace(/^\/api\//, '').replace(/\/[0-9a-f-]{20,}/g, '/…')}`;
}

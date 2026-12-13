# MCP — assistentes de IA no Velix

O painel expõe um servidor MCP em `https://<domínio do painel>/api/mcp`
(transporte Streamable HTTP, sem sessão, respostas em JSON). Claude (Code,
Desktop, claude.ai e o app do celular), Codex e Cursor conectam **só com a
URL**: o login é pelo navegador (OAuth 2.1, como pede a especificação de
autorização do MCP). Token manual continua valendo pra quem não faz OAuth.

## Login pelo navegador (OAuth)

1. O cliente chama `/api/mcp` sem token e recebe `401` com
   `WWW-Authenticate: Bearer resource_metadata="<painel>/.well-known/oauth-protected-resource/api/mcp"`.
2. Lê os metadados (`/.well-known/oauth-protected-resource[/api/mcp]` e
   `/.well-known/oauth-authorization-server`) — servidos na raiz do domínio
   pelo `apps/web/server.js`, que repassa pra `/api/oauth/metadata/*`.
3. Registra-se sozinho em `POST /api/oauth/register` (RFC 7591; cliente
   público com `none` ou confidencial com segredo). `redirect_uri` precisa ser
   https, http em loopback ou esquema de app (`cursor://…`).
4. Abre o navegador em `/oauth/authorize` — página do painel que usa o login
   normal (2FA e aprovação pelo app inclusos). A pessoa vê o nome do cliente,
   pra onde volta e escolhe **só leitura** (padrão) ou **leitura e ações**.
5. Troca o código em `POST /api/oauth/token`: PKCE S256 obrigatório, código de
   uso único que vale 2 min, preso ao `redirect_uri` e ao cliente.
6. Recebe access token (`vlx_…`, 1 h) + refresh (`vlxr_…`, 90 dias, renovado a
   cada uso). Cada refresh troca os dois (rotação); reusar um refresh antigo
   derruba a conexão inteira.

A conexão vira uma linha `ApiToken` (com `oauthClientId`), então guard,
escopo, auditoria, "último uso" e revogar são os mesmos dos tokens manuais.
Logar de novo com o mesmo cliente substitui a conexão anterior. Revogação pelo
cliente em `POST /api/oauth/revoke` (RFC 7009).

## Tokens manuais

Configurações → **Assistentes de IA** → Token manual. O token (`vlx_…`) aparece
uma vez; o banco guarda só o sha256 (`ApiToken`).

- **Só leitura** (`read`): as ferramentas de consulta.
- **Leitura e ações** (`write`): também as de ação. Quem tem perfil
  *viewer* não cria token assim.
- O token age com o papel **atual** do dono: rebaixar o usuário rebaixa o
  token; remover o usuário apaga os tokens dele.
- Só vale no `/api/mcp` (`ApiTokenGuard`). O JWT da sessão não entra no MCP e o
  token de API não entra nas outras rotas.
- Revogar na mesma tela corta o acesso na hora.

## Conectar

- **Claude (claude.ai, Desktop e celular)**: Configurações → Conectores →
  Adicionar conector personalizado → cola a URL → Conectar. Conectado no
  claude.ai, aparece também no app do celular. O login abre no navegador do
  sistema (os apps do Velix não reivindicam links do domínio), então funciona
  com a sessão do navegador — ou com a aprovação de login pelo app do Velix.
- **Claude Code**: `claude mcp add --transport http velix https://painel.exemplo.com/api/mcp`
  e depois `/mcp` → velix → Autenticar (ou `claude mcp login velix`).
- **Codex**: `codex mcp add velix --url https://painel.exemplo.com/api/mcp` e
  `codex mcp login velix`.
- **Cursor**: botão "Conectar com o Cursor" (deeplink
  `cursor://anysphere.cursor-deeplink/mcp/install?name=velix&config=<base64 de {"url": …}>`)
  ou `{"mcpServers": {"velix": {"url": …}}}` no `mcp.json`.

Com token manual: `--header "Authorization: Bearer vlx_..."` no Claude Code,
`--bearer-token-env-var` no Codex, `headers` no JSON dos outros.

A tela (Configurações → Assistentes de IA) funciona no celular e dentro dos
apps do Velix: copiar o endereço (com plano B pra quando não há
`navigator.clipboard`) e compartilhar (Web Share API; nos apps, a folha de
compartilhar nativa pela ponte `share`).

## Ferramentas

| Ferramenta | Tipo | Papel mínimo | O que faz |
| --- | --- | --- | --- |
| `list_servers` | leitura | viewer | estado, sistema, Docker e métricas da última coleta |
| `list_projects` | leitura | viewer | projetos, domínios (última checagem) e serviços com status |
| `list_containers` | leitura | viewer | `docker ps -a` ao vivo de um servidor |
| `container_logs` | leitura | viewer | últimas N linhas (máx. 2000) de um serviço ou container |
| `recent_alerts` | leitura | viewer | alertas abertos, avisos enviados recentes e o que o Velix consertou sozinho |
| `auto_heal_log` | leitura | viewer | linha do tempo da auto-correção e problemas que ela ainda acompanha |
| `cluster_status` | leitura | viewer | nós, réplicas, failover, eventos e onde o painel roda |
| `deploy_history` | leitura | viewer | últimos deploys; com `run_id`, o final do log |
| `service_stats` | leitura | viewer | CPU, memória e rede ao vivo de um serviço ou de todos do projeto |
| `velix_version` | leitura | viewer | versão instalada, a mais nova e atualização em andamento |
| `restart_service` | ação | operator | `docker compose restart` de um serviço |
| `stop_project` | ação | operator | para todos os containers do projeto (dados ficam) |
| `remove_project` | ação | operator | apaga o projeto, volumes e domínios; exige `confirm` = slug |
| `redeploy_project` | ação | operator | redeploy Git em segundo plano (acompanhar em `deploy_history`) |
| `run_backup` | ação | operator / admin | banco de um projeto (operator) ou do painel (admin) |
| `request_velix_update` | ação | admin | pede a atualização do painel |

As ações só aparecem pra tokens/conexões `write` e são conferidas de novo em cada
chamada (`McpToolRunner`). Não há terminal, SSH nem comando livre.

## Auditoria

Toda chamada vai pro `AuditLog` com ferramenta, argumentos, resultado,
duração e o nome/id do token:

- ações → `ACTION`, rótulo "Via IA (nome do token): …" — aparecem na linha
  do tempo (Histórico), inclusive as recusadas e o fim dos deploys/backups em
  segundo plano;
- consultas → `MCP_READ` — ficam só no registro (seriam uma linha por pergunta);
- criar/revogar token → `API_TOKEN_CREATED` / `API_TOKEN_REVOKED`;
- autorizar uma conexão pelo navegador → `OAUTH_AUTHORIZED` (com o IP de quem aprovou).

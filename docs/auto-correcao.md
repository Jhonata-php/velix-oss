# Auto-correção

O painel já detecta vários problemas (checklist "Pronto para failover?", conferência da cópia, rotas, deploy por Git). Para os que têm um conserto seguro e conhecido, a auto-correção (`apps/api/src/auto-heal`) conserta sozinha, confere de novo, registra na linha do tempo e avisa ("Velix consertou: …" — categoria de notificação *Consertos automáticos do Velix*).

| Regra | Detecta | Conserta | Quando |
| --- | --- | --- | --- |
| `containers` | Traefik, `velix-pages`, banco ou web do painel parados/sumidos num nó | `docker compose -p <projeto> up -d <serviço>` no projeto certo (rótulos do container; painel com `--no-build`). Nunca `--remove-orphans`. | sempre |
| `routes` | rota de domínio faltando/diferente ou sobrando (`pendingRoutes`) | `reconcileRoutes` — esta regra substitui o cron antigo de 5 min | sempre |
| `panel-standby` | reserva com erro, em outra versão, com imagens faltando/diferentes das do painel ou sem `velix-updater.path` | `prepare({ full: true })` (reinstala o atualizador). Depois de cada atualização o próprio `PanelStandbyService` tenta uma vez sozinho (3 min depois de subir, e a cada 5 min); a regra só entra se essa tentativa falhar. | sempre |
| `git-deploy` | commit novo na branch (git ls-remote no servidor) sem nenhum deploy dele, com deploy automático ligado | dispara o deploy (`trigger: auto-heal`). Não passa por cima de rollback nem repete commit que já falhou. | sempre (confere a cada 10 min) |
| `databases` | banco replicado sem CoW / com compressão | `optimizeDatabases` | só na janela de manutenção |
| `replication-check` | última conferência da cópia falhou | confere de novo com outro ponto; o alerta normal fica segurado enquanto tenta | sempre |

Regras gerais (`decide` em `auto-heal.util.ts`):

- Problema visto agora espera ~3 min (pode ser um reinício normal).
- No máximo N tentativas (padrão 3) com intervalo crescente (5, 10, 20 min…); depois para e abre o alerta (`autoheal:<chave>`, ou o alerta normal com o motivo).
- Não mexe em servidor com operação de replicação em andamento (`ReplicationService.isBusy`/`runExclusive`), durante troca do cluster, nos 10 min depois de o painel subir, com atualização do Velix rodando no nó, nem no painel reserva.
- Cada regra: **Consertar**, **Só avisar** (abre alerta, não mexe) ou **Desligado**. "Consertar agora" na tela é a confirmação para fora da janela.

Telas: Configurações → Auto-correção (regras, janela, o que está sendo acompanhado e a linha do tempo) e o filtro "Auto-correção" no Histórico. MCP: `auto_heal_log`, e `recent_alerts` traz `autoHealed`.

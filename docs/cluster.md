# Cluster Velix (alta disponibilidade entre servidores)

Dois servidores que se vigiam, dividem os projetos e assumem um o lugar do
outro se algum cair — com o DNS da Cloudflare trocado sozinho e aviso no
celular. Inspiração: cluster do Proxmox; foco em projetos Docker.

## Conceitos

- **Nó**: um servidor do Velix que faz parte do cluster.
- **Dono**: o nó que roda o projeto (`Application.serverId`). Marca no disco:
  `/var/lib/velix/repl/.own-<projeto>` — só o dono manda a cópia, e o
  recebimento recusa sobrescrever o que o próprio nó serve.
- **Cópia**: o outro nó recebe os dados pela replicação btrfs (snapshot
  incremental a cada intervalo) e deixa os containers preparados (parados).
- **Replicação nos dois sentidos**: NS1 → NS2 (projetos do NS1) e NS2 → NS1
  (projetos do NS2) ao mesmo tempo.

## O que existe

### Base
- Proteger um serviço move os volumes dele pro armazenamento btrfs com
  **pré-cópia com o serviço no ar**; a parada é só pra cópia final da diferença
  (segundos, mesmo em bancos grandes).
- O armazenamento **cresce sozinho** quando o disco do servidor tem folga
  (a imagem é esparsa); sem folga, recusa com a conta em GB, sem mexer em nada.
  Do lado da cópia, a conta usa o tamanho real já comprimido.
- Serviço marcado como protegido com dados fora da cópia (bug antigo) aparece
  na tela Cluster como "dados fora da cópia" com **Corrigir**; "Proteger os
  que faltam" também corrige.
- Ciclo: um por vez (trava), incremental; se o outro lado perdeu a base, cai
  pra cópia completa na hora; depois de uma mudança de servidor a volta é
  incremental (usa o último snapshot recebido como base). Bytes e tempo de
  cada envio no `status.json`.

### Mudar projeto de servidor (`cluster-move-app`)
Planejada (os dois de pé): prepara o destino → para o projeto aqui → manda só
a diferença final → troca o dono → sobe lá → rotas do Traefik → DNS. Se algo
falhar antes de subir no destino, volta a rodar onde estava. Depois disso a
cópia corre ao contrário (o antigo vira o standby).

Failover (dono fora do ar): sobe a partir da última cópia (perde no máximo um
intervalo) e deixa a **cerca** pendente.

### Vigia (`velix-node`, systemd, a cada 15 s, em cada nó)
Não depende do painel. O outro nó só é considerado fora quando, pelo tempo
configurado seguido: o SSH dele não responde, a porta 443 dele também não, e
ESTE nó tem internet. Então:
- modo **automático**: assume os projetos do outro (dono, `up -d`, rotas, DNS
  na Cloudflare) e avisa no celular (fila reenviada até sair);
- modo **confirmar**: só avisa; assume pelo painel (botão no nó fora do ar) ou
  com `velix-node assumir` no servidor que ficou de pé.

**Cerca**: o nó que volta pergunta ao outro o que ele assumiu e para esses
projetos antes de qualquer coisa. O que ele escreveu depois da última cópia
fica num snapshot (`/var/lib/velix/repl/@fenced/<projeto>-<data>`, 7 dias)
antes de a cópia do novo dono substituir — alarme falso não perde dado.

O painel, a cada minuto, registra no banco o que um vigia assumiu sozinho e
conclui a cerca quando o antigo responde. Tudo aparece no Histórico da tela
Cluster.

Linha do tempo: cada vigia grava as etapas em `timeline.jsonl` (UTC, uma linha
JSON por etapa — desligou/reiniciou, notou a queda, pausa de reinício, começou a
assumir, serviços de pé, DNS trocado, voltou, cerca, devolução do painel). O
painel recolhe as dos dois nós a cada minuto e, em "Linha do tempo" no
Histórico, mostra as etapas no fuso do painel, quanto tempo cada projeto ficou
fora (do desligamento — ou de quando o outro notou, numa queda de energia — até
o DNS apontar pro nó novo) e o motivo de cada espera.

Arquivos no nó: `/usr/local/bin/velix-node` (vigia), `/usr/local/bin/velix-node-rpc`
(único comando que a chave do outro nó executa: `status`), `/etc/velix/node.env`,
`/var/lib/velix/node/` (manifestos, rotas, `taken/`, `agent.log`, `timeline.jsonl`).

### Pronto para failover? (`GET /api/cluster/readiness`)

Checklist por par na tela Cluster, conferido pela API a cada 3 min (uma ida
SSH por nó; a tela lê o cache, "Conferir agora" passa `?refresh=1`): replicação
em dia, bancos replicados no modo certo (`nocow.util`), espaço dentro da imagem
e no disco dos dois nós, painel reserva pronto e na versão do painel, vigia
atualizado (`.sync-hash` igual ao da última sincronização, timer ativo, unidade
de boot habilitada), os dois vigias vendo o outro (`peer-state` "up") e o
`velix-updater.path` ativo no servidor do painel e no reserva. Montagem dos
itens em `replication/readiness.util.ts`.

### Máquina do tempo, cópia conferida e saúde da replicação

- **Retenção escalonada** (`pruneFunctions` no script de ciclo): no servidor
  dono, `@snapshots/<projeto>` guarda um por minuto na última hora, um por hora
  nas últimas 24 h e um por dia por 7 dias (ajustável por espelho:
  `keepMinutes/keepHours/keepDays`). Sempre ficam os 3 mais novos e o
  `.last-sent`. Com o armazenamento replicado ≥ 90% ficam só os últimos 15 min
  (`"pressure":"1"` no status.json) até o crescimento automático dar folga.
- **`velix-repl-tm.sh`** (`time-machine.util.ts`), gravado sob demanda:
  `list`, `clone` (ponto → `@sandbox/<id>` gravável), `drop` e `restore`.
  A restauração só roda onde há `.own-<projeto>`, pega a trava do ciclo, para
  o projeto, guarda o estado atual em `@undo/<projeto>/<ts>` (7 dias), troca
  `@live/<projeto>` pelo ponto e sobe; se algo ficar `exited`, volta sozinha
  pro estado de antes. Roda destacada (setsid) e o painel acompanha pelo log
  (op `/ops` `replication-restore`, só admin).
- **Cópia isolada**: `docker run` montado do `docker inspect` do container real,
  com os binds de `@live/<projeto>` trocados pelo clone, sem rede, `--cpus 1`,
  volumes nomeados de fora; some no prazo (label `velix.tm.expires`, limpo
  pelo ciclo e pelo cron da API). Consulta pela tela via `docker exec` (SQL em
  base64 pelo stdin).
- **Cópia conferida**: de hora em hora a API confere os bancos cuja última
  verificação passou de `verifyEveryHours` (padrão 24 h): clona a última cópia
  recebida (`@recv`) no outro nó, sobe isolada e consulta. Resultado em
  `ReplicationCheck`; falha vira alerta `repl-verify:`.
- **Saúde**: `refreshMirrorHealth` grava uma `ReplicationSample` por projeto a
  cada ciclo novo (atraso, bytes, duração; 48 h). `GET /api/cluster/replication/health`
  monta o gráfico de 6 h; atraso acima de `lagAlertSec` (padrão 5 min) vira
  alerta `repl-lag:` (Telegram/Discord/webhook/celular, com "resolvido").

### Apps instalados no servidor (UniFi OS Server)

O UniFi OS Server roda com o instalador oficial da Ubiquiti (Podman), fora do
Docker — não passa pela replicação btrfs. No cluster ele usa **standby
morno**: "Preparar standby" (tela do projeto) instala a mesma versão no outro
nó e deixa parado e sem ligar no boot; de hora em hora o painel copia o backup
automático mais novo do UniFi (`.unf`) pra `/var/lib/velix-host/unifi-os-server/standby/latest.unf`
lá. O vigia recebe `apps/<projeto>.env` com `HOST_START` (sem compose) e
`host/<projeto>.env` nos dois nós (`HOST_STOP`/`HOST_CHECK`, usados na cerca).
Na queda: liga o UniFi do standby, copia a rota do Traefik e troca o DNS da
interface **e** do registro de adoção (inform, sem proxy) — os aparelhos
voltam sozinhos pelo domínio. Depois é preciso restaurar o backup no UniFi
(a tela do projeto avisa e oferece o arquivo). Mudança planejada, volta
automática e "promover standby" usam o mesmo caminho (`HostAppsService.switchNode`).

## Limites conhecidos

- Painel em alta disponibilidade ainda não: se o servidor do painel cair, os
  projetos sobem no outro, mas o painel fica fora até ele voltar.
- Projeto ativo-ativo (o mesmo nos dois ao mesmo tempo) — fora do escopo.
- Mais de 2 nós com quórum por maioria — o vigia é desenhado para pares.

## Teste de ponta a ponta

`VELIX_REPL_NS=t` troca todos os caminhos/units por uma variante isolada
(`repl-paths.ts`), pra rodar o código de verdade em servidores de produção sem
tocar na replicação real.

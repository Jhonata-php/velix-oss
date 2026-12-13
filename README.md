<div align="center">

# Velix

**Servidores, deploys, domínios, bancos e replicação — num painel só.**

[![CI](https://github.com/Jhonata-php/velix-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/Jhonata-php/velix-oss/actions/workflows/ci.yml) ![versão](https://img.shields.io/badge/vers%C3%A3o-1.40.72-6366f1) [Novidades](CHANGELOG.md)

Gerencie servidores Linux por SSH, implante apps do catálogo ou do seu repositório,
coloque domínio com HTTPS em um clique e mantenha um standby pronto para assumir se o servidor cair.

![Dashboard do Velix](docs/screenshots/dashboard.png)

</div>

---

## O que o Velix faz

| | |
|---|---|
| **Painel de saúde** | Uma olhada diz se está tudo bem — e, se não estiver, o que é e onde resolver: servidores fora do ar, disco cheio, sites sem resposta, replicação com falha, backups que falharam. |
| **Deploy do jeito que você trabalha** | Loja com apps prontos (WordPress, n8n, bancos…) ou direto do GitHub com Dockerfile/Nixpacks. Autodeploy a cada push, histórico com log completo e **rollback com um clique**. |
| **Domínios com HTTPS** | Traefik + Let's Encrypt automáticos, DNS na Cloudflare criado sozinho, modo de manutenção por domínio e **monitor de site** a cada minuto. |
| **Replicação e failover** | Cópia contínua dos dados (snapshots btrfs incrementais) para um segundo servidor, com os containers prontos lá. Se o primário cair, **Promover standby** sobe as apps no outro e troca o DNS. |
| **Bancos de dados** | MySQL, MariaDB e PostgreSQL com console SQL, importação de dump e backup agendado para FTP/SFTP/S3. |
| **Tarefas agendadas** | Cron por serviço rodando dentro do container — limpeza, relatórios, filas. |
| **Operação sem susto** | Terminal web, logs ao vivo, limites de CPU/memória por serviço, limpeza automática de disco, atualizações do sistema e do próprio Velix. |
| **Quem fez o quê** | Histórico de tudo: deploys, operações nos servidores, backups, acessos e cada mudança feita pela tela. |
| **Alertas** | Discord, Telegram, webhook e push no app do Velix — avisa quando abre e quando resolve. |
| **Busca ⌘K** | Ache qualquer servidor, projeto, página ou ação digitando. |
| **App mobile** | Android e iOS com métricas, alertas e terminal. |

## Telas

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/servidor-replicacao.png" alt="Replicação e standby"><br><sub><b>Replicação e standby</b> — o que está protegido, última sincronização, promover standby</sub></td>
    <td width="50%"><img src="docs/screenshots/tarefas.png" alt="Tarefas agendadas"><br><sub><b>Tarefas agendadas</b> — cron por serviço, com saída da última execução</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/projetos.png" alt="Projetos"><br><sub><b>Projetos</b> — agrupados por servidor, com status e replicação</sub></td>
    <td width="50%"><img src="docs/screenshots/projeto.png" alt="Projeto"><br><sub><b>Projeto</b> — serviços, domínios e portas</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/historico.png" alt="Histórico"><br><sub><b>Histórico</b> — operações, deploys, backups e acessos</sub></td>
    <td width="50%"><img src="docs/screenshots/busca.png" alt="Busca ⌘K"><br><sub><b>Busca ⌘K</b> — de qualquer tela</sub></td>
  </tr>
</table>

## Instalação

Num servidor Ubuntu/Debian (22.04+) com acesso root:

```bash
git clone https://github.com/Jhonata-php/velix-oss.git
cd velix-oss
chmod +x install.sh
sudo ./install.sh
```

O instalador pergunta o domínio do painel e o e-mail do administrador, instala Docker, Postgres e Traefik,
e deixa o painel no ar com HTTPS. Rodar de novo atualiza a instalação sem perder dados — inclusive o banco
replicado do painel, quando a replicação está ativa.

O passo a passo completo, do instalador ao primeiro login, com os problemas
mais comuns de DNS, portas 80/443 e firewall, está em
[docs/install.md](docs/install.md).

> O repositório é privado: clone com sua conta e um token do GitHub.

### Requisitos dos servidores gerenciados

- Linux com SSH (Ubuntu, Debian, Rocky/Alma, Oracle Linux) e usuário com `sudo` sem senha
- Para replicação: os dois servidores alcançáveis entre si por SSH e espaço livre para a cópia
  (o tamanho escolhido + 5 GB de folga — o Velix confere antes de criar)

## Arquitetura

```
apps/
  api/      NestJS + Prisma (PostgreSQL) — SSH, deploy, Traefik, replicação, alertas, cron
  web/      Next.js (App Router) + Tailwind — o painel
  android/  Kotlin + Jetpack Compose
  ios/      SwiftUI
install.sh  instalador/atualizador do painel
docs/       especificações, planos e capturas de tela
```

Tudo que o Velix faz num servidor acontece por SSH, do mesmo jeito em qualquer máquina — inclusive na
que roda o próprio painel. Operações demoradas (instalar, implantar, replicar) rodam com **log ao vivo**
por WebSocket.

## Desenvolvimento

```bash
npm install            # na raiz (concurrently)
npm --prefix apps/api install && npm --prefix apps/web install
cp apps/api/.env.example apps/api/.env   # ajuste DATABASE_URL
npm --prefix apps/api run prisma:migrate
npm run dev            # API em :3001, painel em :3000
```

Testes (self-checks com `node:assert`, sem framework):

```bash
cd apps/api
npm run typecheck
npm test
```

Em desenvolvimento (`NODE_ENV` diferente de `production`) a API não se registra sozinha no Velix Cloud.

---

<div align="center"><sub>Feito pela Need Solutions.</sub></div>

## Licença

Velix é software livre sob a [GNU AGPL-3.0](LICENSE). Recursos como backup externo, canais de alerta extras, MCP e cluster dependem de licença do Velix Cloud (open core); sem ela, a instalação funciona no plano Grátis. Veja [CONTRIBUTING.md](CONTRIBUTING.md) para contribuir e [SECURITY.md](SECURITY.md) para reportar falhas.

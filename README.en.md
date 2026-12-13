[Português](README.md) | [English](README.en.md)

<div align="center">

# Velix

**Servers, deployments, domains, databases, and replication in one dashboard.**

[![CI](https://github.com/Jhonata-php/velix-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/Jhonata-php/velix-oss/actions/workflows/ci.yml) ![Version](https://img.shields.io/badge/vers%C3%A3o-1.40.72-6366f1) [What's new](CHANGELOG.md)

Manage Linux servers over SSH, deploy apps from the catalog or your own repository,
set up a domain with HTTPS in one click, and keep a standby server ready if the primary goes down.

![Velix dashboard](docs/screenshots/dashboard.png)

</div>

---

## What Velix does

| | |
|---|---|
| **Health dashboard** | See what needs attention and where to fix it, from unavailable servers and full disks to unresponsive sites, replication problems, and failed backups. |
| **Deploy the way you work** | Install ready-to-run apps such as WordPress, n8n, or databases, or deploy directly from GitHub with Dockerfile or Nixpacks. Deploy automatically on push, view complete logs, and roll back in one click. |
| **Domains with HTTPS** | Automatic Traefik and Let's Encrypt setup, automatic Cloudflare DNS records, per-domain maintenance mode, and site monitoring every minute. |
| **Replication and failover** | Copy data continuously using incremental btrfs snapshots. Containers are ready on the second server. If the primary goes down, promoting the standby starts the apps there and switches DNS. |
| **Databases** | MySQL, MariaDB, and PostgreSQL with a SQL console, dump import, and scheduled backups to FTP, SFTP, or S3. |
| **Scheduled jobs** | Run per-service cron jobs inside the container for cleanup, reports, or queue work. |
| **Server operations** | Web terminal, live logs, per-service CPU and memory limits, automatic disk cleanup, system updates, and Velix updates. |
| **Audit history** | See who performed deployments, server operations, backups, sign-ins, and changes made in the dashboard. |
| **Alerts** | Discord, Telegram, webhooks, and Velix mobile push alerts when an incident opens or is resolved. |
| **⌘K search** | Type to find a server, project, page, or action. |
| **Mobile app** | Android and iOS apps with metrics, alerts, and a terminal. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/servidor-replicacao.png" alt="Replication and standby"><br><sub><b>Replication and standby</b> shows protected data, the last sync, and standby promotion.</sub></td>
    <td width="50%"><img src="docs/screenshots/tarefas.png" alt="Scheduled jobs"><br><sub><b>Scheduled jobs</b> shows per-service cron jobs and their latest output.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/projetos.png" alt="Projects"><br><sub><b>Projects</b> groups projects by server with status and replication details.</sub></td>
    <td width="50%"><img src="docs/screenshots/projeto.png" alt="Project details"><br><sub><b>Project details</b> shows services, domains, and ports.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/historico.png" alt="History"><br><sub><b>History</b> includes operations, deployments, backups, and access.</sub></td>
    <td width="50%"><img src="docs/screenshots/busca.png" alt="Search with ⌘K"><br><sub><b>Search with ⌘K</b> from any screen.</sub></td>
  </tr>
</table>

## Installation

On an Ubuntu or Debian server (22.04+ for Ubuntu) with root access:

```bash
git clone https://github.com/Jhonata-php/velix-oss.git
cd velix-oss
chmod +x install.sh
sudo ./install.sh
```

The installer asks for the dashboard domain and administrator email, installs Docker, Postgres, and Traefik,
and brings the dashboard online with HTTPS. Running it again updates the installation without losing data,
including the replicated dashboard database when replication is enabled.

### Managed server requirements

- Linux with SSH (Ubuntu, Debian, Rocky/Alma, or Oracle Linux) and a user with passwordless `sudo`
- For replication, both servers need to be reachable from each other over SSH and have enough free space
  for the copy. Velix checks the selected size plus 5 GB of headroom before creating it.

## Architecture

```
apps/
  api/      NestJS + Prisma (PostgreSQL): SSH, deploys, Traefik, replication, alerts, cron
  web/      Next.js (App Router) + Tailwind: the dashboard
  android/  Kotlin + Jetpack Compose
  ios/      SwiftUI
install.sh  Dashboard installer and updater
docs/       Specifications, plans, and screenshots
```

Velix manages servers over SSH, including the server running the dashboard itself.
Long-running operations such as installation, deployment, and replication stream live logs over WebSocket.

## Development

```bash
npm install            # at the repository root (concurrently)
npm --prefix apps/api install && npm --prefix apps/web install
cp apps/api/.env.example apps/api/.env   # set DATABASE_URL
npm --prefix apps/api run prisma:migrate
npm run dev            # API on :3001, dashboard on :3000
```

Tests use `node:assert` without a test framework:

```bash
cd apps/api
npm run typecheck
npm test
```

In development (when `NODE_ENV` is anything other than `production`), the API does not register itself with Velix Cloud.

---

<div align="center"><sub>Made by Need Solutions.</sub></div>

## License

Velix is free software under the [GNU AGPL-3.0](LICENSE). Features such as external backups, extra alert channels, MCP, and clustering require a Velix Cloud license (open core). Without one, Velix runs on the Free plan. See [CONTRIBUTING.md](CONTRIBUTING.md) for contributions and [SECURITY.md](SECURITY.md) for vulnerability reports.

import type { VelixManifest } from '../catalog.util';

export const mattermostManifest: VelixManifest = {
  slug: 'mattermost',
  name: 'Mattermost',
  description: 'Chat da equipe com canais, mensagens diretas, chamadas e integrações (alternativa ao Slack).',
  category: 'business',
  version: '11.7.12',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/mattermost.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.mattermost.com',
  repositoryUrl: 'https://github.com/mattermost/mattermost',
  minResources: { memoryMb: 1024 },
  primaryService: 'app',
  primaryPort: 8065,
  secrets: [{ key: 'DB_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'mattermost',
        POSTGRES_USER: 'mattermost',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'mattermost/mattermost-team-edition:11.7.12',
      environment: {
        MM_SQLSETTINGS_DRIVERNAME: 'postgres',
        MM_SQLSETTINGS_DATASOURCE: 'postgres://mattermost:{{secret:DB_PASSWORD}}@{{service:db}}:5432/mattermost?sslmode=disable&connect_timeout=10',
        MM_SERVICESETTINGS_SITEURL: '{{var:SITE_URL}}',
        MM_LOCALIZATIONSETTINGS_DEFAULTSERVERLOCALE: 'pt-BR',
        MM_LOCALIZATIONSETTINGS_DEFAULTCLIENTLOCALE: 'pt-BR',
        TZ: 'America/Sao_Paulo',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost:8065',
          required: true,
        },
      ],
      volumes: [
        { name: 'config', containerPath: '/mattermost/config' },
        { name: 'data', containerPath: '/mattermost/data' },
        { name: 'logs', containerPath: '/mattermost/logs' },
        { name: 'plugins', containerPath: '/mattermost/plugins' },
        { name: 'client-plugins', containerPath: '/mattermost/client/plugins' },
      ],
      ports: [{ port: 8065, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

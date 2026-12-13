import type { VelixManifest } from '../catalog.util';

export const leantimeManifest: VelixManifest = {
  slug: 'leantime',
  name: 'Leantime',
  description: 'Gestão de projetos simples para equipes: metas, tarefas, kanban, cronograma e horas.',
  category: 'productivity',
  version: '3.11.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/leantime.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.leantime.io',
  repositoryUrl: 'https://github.com/Leantime/leantime',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 8080,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'DB_ROOT_PASSWORD' }, { key: 'SESSION_PASSWORD', length: 32 }],
  services: [
    {
      name: 'db',
      image: 'mysql:8.4',
      environment: {
        MYSQL_DATABASE: 'leantime',
        MYSQL_USER: 'leantime',
        MYSQL_PASSWORD: '{{secret:DB_PASSWORD}}',
        MYSQL_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'leantime/leantime:3.11.0',
      environment: {
        LEAN_DB_HOST: '{{service:db}}',
        LEAN_DB_USER: 'leantime',
        LEAN_DB_PASSWORD: '{{secret:DB_PASSWORD}}',
        LEAN_DB_DATABASE: 'leantime',
        LEAN_DB_PORT: '3306',
        LEAN_SESSION_PASSWORD: '{{secret:SESSION_PASSWORD}}',
        LEAN_APP_URL: '{{var:APP_URL}}',
        LEAN_DEFAULT_TIMEZONE: 'America/Sao_Paulo',
        LEAN_LANGUAGE: 'pt-BR',
      },
      variables: [
        {
          key: 'APP_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost:8080',
          required: true,
        },
      ],
      volumes: [
        { name: 'userfiles', containerPath: '/var/www/html/userfiles' },
        { name: 'public-userfiles', containerPath: '/var/www/html/public/userfiles' },
      ],
      ports: [{ port: 8080, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

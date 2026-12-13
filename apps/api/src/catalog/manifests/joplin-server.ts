import type { VelixManifest } from '../catalog.util';

export const joplinServerManifest: VelixManifest = {
  slug: 'joplin-server',
  name: 'Joplin Server',
  description: 'Sincronização própria para o Joplin (notas e tarefas), com compartilhamento. Login inicial admin@localhost / admin — troque depois.',
  category: 'productivity',
  version: '3.7.2',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/joplin.svg',
  author: 'Velix Official',
  documentationUrl: 'https://joplinapp.org/help/apps/joplin_server',
  repositoryUrl: 'https://github.com/laurent22/joplin',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 22300,
  secrets: [{ key: 'DB_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'joplin',
        POSTGRES_USER: 'joplin',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'joplin/server:3.7.2',
      environment: {
        APP_PORT: '22300',
        APP_BASE_URL: '{{var:APP_BASE_URL}}',
        DB_CLIENT: 'pg',
        POSTGRES_HOST: '{{service:db}}',
        POSTGRES_PORT: '5432',
        POSTGRES_DATABASE: 'joplin',
        POSTGRES_USER: 'joplin',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      variables: [
        {
          key: 'APP_BASE_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost:22300',
          required: true,
        },
      ],
      ports: [{ port: 22300, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

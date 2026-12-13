import type { VelixManifest } from '../catalog.util';

export const plankaManifest: VelixManifest = {
  slug: 'planka',
  name: 'Planka',
  description: 'Quadros kanban em tempo real, alternativa open source ao Trello.',
  category: 'productivity',
  version: '2.2.1',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/planka.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.planka.cloud',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 1337,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'SECRET_KEY' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'planka',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'ghcr.io/plankanban/planka:v2.2.1',
      environment: {
        BASE_URL: '{{var:SITE_URL}}',
        DATABASE_URL: 'postgresql://postgres:{{secret:DB_PASSWORD}}@{{service:db}}:5432/planka',
        SECRET_KEY: '{{secret:SECRET_KEY}}',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final — ajuste após associar o domínio.',
          type: 'text',
          default: 'http://localhost:1337',
          required: true,
        },
      ],
      volumes: [
        { name: 'favicons', containerPath: '/app/public/favicons' },
        { name: 'user-avatars', containerPath: '/app/public/user-avatars' },
        { name: 'background-images', containerPath: '/app/public/background-images' },
        { name: 'attachments', containerPath: '/app/private/attachments' },
      ],
      ports: [{ port: 1337, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

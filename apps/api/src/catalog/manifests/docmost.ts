import type { VelixManifest } from '../catalog.util';

export const docmostManifest: VelixManifest = {
  slug: 'docmost',
  name: 'Docmost',
  description: 'Documentação e base de conhecimento colaborativa em tempo real (alternativa ao Notion e Confluence).',
  category: 'productivity',
  version: '0.96.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/docmost.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docmost.com/docs',
  repositoryUrl: 'https://github.com/docmost/docmost',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'APP_SECRET', length: 32 }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'docmost',
        POSTGRES_USER: 'docmost',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'redis',
      image: 'redis:7-alpine',
      volumes: [{ name: 'redis-data', containerPath: '/data' }],
    },
    {
      name: 'app',
      image: 'docmost/docmost:0.96.0',
      environment: {
        APP_URL: '{{var:APP_URL}}',
        APP_SECRET: '{{secret:APP_SECRET}}',
        DATABASE_URL: 'postgresql://docmost:{{secret:DB_PASSWORD}}@{{service:db}}:5432/docmost?schema=public',
        REDIS_URL: 'redis://{{service:redis}}:6379',
      },
      variables: [
        {
          key: 'APP_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost:3000',
          required: true,
        },
      ],
      volumes: [{ name: 'storage', containerPath: '/app/data/storage' }],
      ports: [{ port: 3000, recommended: true }],
      dependsOn: ['db', 'redis'],
    },
  ],
};

import type { VelixManifest } from '../catalog.util';

export const linkwardenManifest: VelixManifest = {
  slug: 'linkwarden',
  name: 'Linkwarden',
  description: 'Gerenciador de favoritos colaborativo, com arquivamento de páginas, PDF e capturas de tela.',
  category: 'productivity',
  version: '2.16.3',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/linkwarden.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.linkwarden.app',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'NEXTAUTH_SECRET' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'ghcr.io/linkwarden/linkwarden:v2.16.3',
      environment: {
        DATABASE_URL: 'postgresql://postgres:{{secret:DB_PASSWORD}}@{{service:db}}:5432/postgres',
        NEXTAUTH_SECRET: '{{secret:NEXTAUTH_SECRET}}',
        NEXTAUTH_URL: '{{var:SITE_URL}}/api/v1/auth',
        BASE_URL: '{{var:SITE_URL}}',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final — ajuste após associar o domínio.',
          type: 'text',
          default: 'http://localhost:3000',
          required: true,
        },
      ],
      volumes: [{ name: 'data', containerPath: '/data/data' }],
      ports: [{ port: 3000, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

import type { VelixManifest } from '../catalog.util';

export const umamiManifest: VelixManifest = {
  slug: 'umami',
  name: 'Umami',
  description: 'Analytics de site respeitando privacidade, sem cookies e sem coletar dados pessoais.',
  category: 'monitoring',
  version: '3.2.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/umami.svg',
  author: 'Velix Official',
  documentationUrl: 'https://umami.is/docs',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'APP_SECRET' }],
  services: [
    {
      name: 'db',
      image: 'postgres:15-alpine',
      environment: {
        POSTGRES_DB: 'umami',
        POSTGRES_USER: 'umami',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'ghcr.io/umami-software/umami:3.2.0',
      environment: {
        DATABASE_URL: 'postgresql://umami:{{secret:DB_PASSWORD}}@{{service:db}}:5432/umami',
        APP_SECRET: '{{secret:APP_SECRET}}',
      },
      ports: [{ port: 3000, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

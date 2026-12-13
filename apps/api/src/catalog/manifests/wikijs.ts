import type { VelixManifest } from '../catalog.util';

export const wikijsManifest: VelixManifest = {
  slug: 'wikijs',
  name: 'Wiki.js',
  description: 'Wiki moderna para documentação da empresa, com editor visual, busca e permissões.',
  category: 'productivity',
  version: '2.5',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/wiki-js.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.requarks.io',
  repositoryUrl: 'https://github.com/requarks/wiki',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'DB_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'wiki',
        POSTGRES_USER: 'wiki',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'ghcr.io/requarks/wiki:2.5',
      environment: {
        DB_TYPE: 'postgres',
        DB_HOST: '{{service:db}}',
        DB_PORT: '5432',
        DB_USER: 'wiki',
        DB_PASS: '{{secret:DB_PASSWORD}}',
        DB_NAME: 'wiki',
      },
      ports: [{ port: 3000, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

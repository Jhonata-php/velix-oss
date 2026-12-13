import type { VelixManifest } from '../catalog.util';

export const matomoManifest: VelixManifest = {
  slug: 'matomo',
  name: 'Matomo',
  description: 'Analytics completo de sites (alternativa ao Google Analytics) com os dados no seu servidor.',
  category: 'monitoring',
  version: '5.14.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/matomo.svg',
  author: 'Velix Official',
  documentationUrl: 'https://matomo.org/docs/',
  repositoryUrl: 'https://github.com/matomo-org/matomo',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'DB_ROOT_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'mariadb:11.4',
      environment: {
        MARIADB_DATABASE: 'matomo',
        MARIADB_USER: 'matomo',
        MARIADB_PASSWORD: '{{secret:DB_PASSWORD}}',
        MARIADB_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'matomo:5.14.0',
      environment: {
        MATOMO_DATABASE_HOST: '{{service:db}}',
        MATOMO_DATABASE_ADAPTER: 'mysql',
        MATOMO_DATABASE_TABLES_PREFIX: 'matomo_',
        MATOMO_DATABASE_USERNAME: 'matomo',
        MATOMO_DATABASE_PASSWORD: '{{secret:DB_PASSWORD}}',
        MATOMO_DATABASE_DBNAME: 'matomo',
      },
      volumes: [{ name: 'data', containerPath: '/var/www/html' }],
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

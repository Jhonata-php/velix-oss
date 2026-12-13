import type { VelixManifest } from '../catalog.util';

export const glpiManifest: VelixManifest = {
  slug: 'glpi',
  name: 'GLPI',
  description: 'Central de serviços (help desk) e inventário de TI: chamados, SLA, ativos e base de conhecimento. Login inicial glpi / glpi — troque depois.',
  category: 'business',
  version: '11.0.11',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/glpi.svg',
  author: 'Velix Official',
  documentationUrl: 'https://glpi-project.org/documentation/',
  repositoryUrl: 'https://github.com/glpi-project/glpi',
  minResources: { memoryMb: 768 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'DB_ROOT_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'mariadb:11.4',
      environment: {
        MYSQL_DATABASE: 'glpi',
        MYSQL_USER: 'glpi',
        MYSQL_PASSWORD: '{{secret:DB_PASSWORD}}',
        MYSQL_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'glpi/glpi:11.0.11',
      environment: {
        GLPI_DB_HOST: '{{service:db}}',
        GLPI_DB_PORT: '3306',
        GLPI_DB_NAME: 'glpi',
        GLPI_DB_USER: 'glpi',
        GLPI_DB_PASSWORD: '{{secret:DB_PASSWORD}}',
        TZ: 'America/Sao_Paulo',
      },
      volumes: [{ name: 'data', containerPath: '/var/glpi' }],
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

import type { VelixManifest } from '../catalog.util';

/** Web + cron + worker com a mesma imagem (papel via DOCKER_MAUTIC_ROLE),
 * compartilhando config e mídia — volumes do Velix são por aplicação. */
const env = (role: string) => ({
  DOCKER_MAUTIC_ROLE: role,
  MAUTIC_DB_HOST: '{{service:db}}',
  MAUTIC_DB_PORT: '3306',
  MAUTIC_DB_DATABASE: 'mautic',
  MAUTIC_DB_USER: 'mautic',
  MAUTIC_DB_PASSWORD: '{{secret:DB_PASSWORD}}',
  PHP_INI_VALUE_DATE_TIMEZONE: 'America/Sao_Paulo',
});
const volumes = [
  { name: 'config', containerPath: '/var/www/html/config' },
  { name: 'logs', containerPath: '/var/www/html/var/logs' },
  { name: 'media-files', containerPath: '/var/www/html/docroot/media/files' },
  { name: 'media-images', containerPath: '/var/www/html/docroot/media/images' },
];

export const mauticManifest: VelixManifest = {
  slug: 'mautic',
  name: 'Mautic',
  description: 'Automação de marketing: e-mails, campanhas, landing pages, formulários e pontuação de leads.',
  category: 'business',
  version: '7.2.1',
  // app, cron e worker rodam a mesma imagem e têm que estar na mesma versão
  versioning: { default: '7.2.1', options: ['7.2.1', '7.2.0', '7.1.0'], tags: { app: '{v}-apache', cron: '{v}-apache', worker: '{v}-apache' } },
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/mautic.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.mautic.org',
  repositoryUrl: 'https://github.com/mautic/docker-mautic',
  minResources: { memoryMb: 1024 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'DB_ROOT_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'mysql:8.4',
      environment: {
        MYSQL_DATABASE: 'mautic',
        MYSQL_USER: 'mautic',
        MYSQL_PASSWORD: '{{secret:DB_PASSWORD}}',
        MYSQL_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'mautic/mautic:7.2.1-apache',
      environment: { ...env('mautic_web'), DOCKER_MAUTIC_RUN_MIGRATIONS: 'true' },
      volumes,
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db'],
    },
    {
      name: 'cron',
      image: 'mautic/mautic:7.2.1-apache',
      environment: env('mautic_cron'),
      volumes,
      dependsOn: ['app'],
    },
    {
      name: 'worker',
      image: 'mautic/mautic:7.2.1-apache',
      environment: env('mautic_worker'),
      volumes,
      dependsOn: ['app'],
    },
  ],
};

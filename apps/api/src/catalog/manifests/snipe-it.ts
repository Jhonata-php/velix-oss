import type { VelixManifest } from '../catalog.util';

export const snipeItManifest: VelixManifest = {
  slug: 'snipe-it',
  name: 'Snipe-IT',
  description: 'Controle de ativos de TI: equipamentos, licenças, acessórios, empréstimos e manutenção.',
  category: 'business',
  version: '8.8.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/snipe-it.svg',
  author: 'Velix Official',
  documentationUrl: 'https://snipe-it.readme.io/docs',
  repositoryUrl: 'https://github.com/grokability/snipe-it',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 80,
  // APP_KEY: 24 bytes em base64url = 32 caracteres, o tamanho que o Laravel exige.
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'DB_ROOT_PASSWORD' }, { key: 'APP_KEY', length: 24 }],
  services: [
    {
      name: 'db',
      image: 'mysql:8.4',
      environment: {
        MYSQL_DATABASE: 'snipeit',
        MYSQL_USER: 'snipeit',
        MYSQL_PASSWORD: '{{secret:DB_PASSWORD}}',
        MYSQL_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'snipe/snipe-it:v8.8.0',
      environment: {
        APP_KEY: '{{secret:APP_KEY}}',
        APP_URL: '{{var:APP_URL}}',
        APP_TIMEZONE: 'America/Sao_Paulo',
        APP_LOCALE: 'pt-BR',
        DB_CONNECTION: 'mysql',
        DB_HOST: '{{service:db}}',
        DB_PORT: '3306',
        DB_DATABASE: 'snipeit',
        DB_USERNAME: 'snipeit',
        DB_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      variables: [
        {
          key: 'APP_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost',
          required: true,
        },
      ],
      volumes: [{ name: 'data', containerPath: '/var/lib/snipeit' }],
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

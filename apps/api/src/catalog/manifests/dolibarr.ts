import type { VelixManifest } from '../catalog.util';

export const dolibarrManifest: VelixManifest = {
  slug: 'dolibarr',
  name: 'Dolibarr',
  description: 'ERP e CRM para pequenas empresas: clientes, orçamentos, pedidos, faturas, estoque e financeiro.',
  category: 'business',
  version: '21.0.4',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/dolibarr.svg',
  author: 'Velix Official',
  documentationUrl: 'https://wiki.dolibarr.org',
  repositoryUrl: 'https://github.com/Dolibarr/dolibarr',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'DB_ROOT_PASSWORD' }, { key: 'ADMIN_PASSWORD', length: 12 }],
  services: [
    {
      name: 'db',
      image: 'mariadb:11.4',
      environment: {
        MYSQL_DATABASE: 'dolibarr',
        MYSQL_USER: 'dolibarr',
        MYSQL_PASSWORD: '{{secret:DB_PASSWORD}}',
        MYSQL_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'dolibarr/dolibarr:21.0.4',
      environment: {
        DOLI_DB_HOST: '{{service:db}}',
        DOLI_DB_HOST_PORT: '3306',
        DOLI_DB_NAME: 'dolibarr',
        DOLI_DB_USER: 'dolibarr',
        DOLI_DB_PASSWORD: '{{secret:DB_PASSWORD}}',
        DOLI_URL_ROOT: '{{var:SITE_URL}}',
        DOLI_ADMIN_LOGIN: 'admin',
        DOLI_ADMIN_PASSWORD: '{{secret:ADMIN_PASSWORD}}',
        DOLI_INIT_DEMO: '0',
        DOLI_COMPANY_COUNTRYCODE: 'BR',
        PHP_INI_DATE_TIMEZONE: 'America/Sao_Paulo',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost',
          required: true,
        },
      ],
      volumes: [
        { name: 'documents', containerPath: '/var/www/documents' },
        { name: 'custom', containerPath: '/var/www/html/custom' },
      ],
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

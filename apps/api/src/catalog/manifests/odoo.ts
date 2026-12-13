import type { VelixManifest } from '../catalog.util';

export const odooManifest: VelixManifest = {
  slug: 'odoo',
  name: 'Odoo',
  description: 'ERP e CRM completos: vendas, estoque, financeiro, site, PDV e dezenas de módulos.',
  category: 'business',
  version: '19.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/odoo.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.odoo.com/documentation/19.0/',
  repositoryUrl: 'https://github.com/odoo/odoo',
  minResources: { memoryMb: 1024 },
  primaryService: 'app',
  primaryPort: 8069,
  secrets: [{ key: 'DB_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'postgres',
        POSTGRES_USER: 'odoo',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'odoo:19.0',
      environment: {
        HOST: '{{service:db}}',
        USER: 'odoo',
        PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'data', containerPath: '/var/lib/odoo' }],
      ports: [{ port: 8069, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

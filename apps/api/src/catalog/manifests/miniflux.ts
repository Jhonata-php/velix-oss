import type { VelixManifest } from '../catalog.util';

export const minifluxManifest: VelixManifest = {
  slug: 'miniflux',
  name: 'Miniflux',
  description: 'Leitor de RSS minimalista e rápido, com API compatível com apps de celular. Usuário inicial: admin.',
  category: 'productivity',
  version: '2.3.3',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/miniflux.svg',
  author: 'Velix Official',
  documentationUrl: 'https://miniflux.app/docs/',
  repositoryUrl: 'https://github.com/miniflux/v2',
  minResources: { memoryMb: 128 },
  primaryService: 'app',
  primaryPort: 8080,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'ADMIN_PASSWORD', length: 12 }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'miniflux',
        POSTGRES_USER: 'miniflux',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'miniflux/miniflux:2.3.3',
      environment: {
        DATABASE_URL: 'postgres://miniflux:{{secret:DB_PASSWORD}}@{{service:db}}/miniflux?sslmode=disable',
        RUN_MIGRATIONS: '1',
        CREATE_ADMIN: '1',
        ADMIN_USERNAME: 'admin',
        ADMIN_PASSWORD: '{{secret:ADMIN_PASSWORD}}',
        BASE_URL: '{{var:BASE_URL}}',
      },
      variables: [
        {
          key: 'BASE_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost:8080',
          required: true,
        },
      ],
      ports: [{ port: 8080, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

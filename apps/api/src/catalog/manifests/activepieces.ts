import type { VelixManifest } from '../catalog.util';

export const activepiecesManifest: VelixManifest = {
  slug: 'activepieces',
  name: 'Activepieces',
  description: 'Automação no estilo Zapier com editor visual, centenas de integrações e passos de IA.',
  category: 'automation',
  version: '0.92.2',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/activepieces.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.activepieces.com/docs',
  repositoryUrl: 'https://github.com/activepieces/activepieces',
  minResources: { memoryMb: 1024 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [
    { key: 'DB_PASSWORD' },
    // 24 bytes em base64url = 32 caracteres, o tamanho exato que o Activepieces exige.
    { key: 'ENCRYPTION_KEY', length: 24 },
    { key: 'JWT_SECRET', length: 32 },
  ],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'activepieces',
        POSTGRES_USER: 'activepieces',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'redis',
      image: 'redis:7-alpine',
      volumes: [{ name: 'redis-data', containerPath: '/data' }],
    },
    {
      name: 'app',
      image: 'activepieces/activepieces:0.92.2',
      environment: {
        AP_ENGINE_EXECUTABLE_PATH: 'dist/packages/engine/main.js',
        AP_ENCRYPTION_KEY: '{{secret:ENCRYPTION_KEY}}',
        AP_JWT_SECRET: '{{secret:JWT_SECRET}}',
        AP_FRONTEND_URL: '{{var:FRONTEND_URL}}',
        AP_POSTGRES_HOST: '{{service:db}}',
        AP_POSTGRES_PORT: '5432',
        AP_POSTGRES_DATABASE: 'activepieces',
        AP_POSTGRES_USERNAME: 'activepieces',
        AP_POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
        AP_REDIS_HOST: '{{service:redis}}',
        AP_REDIS_PORT: '6379',
        AP_EXECUTION_MODE: 'UNSANDBOXED',
        AP_TELEMETRY_ENABLED: 'false',
      },
      variables: [
        {
          key: 'FRONTEND_URL',
          label: 'URL do site',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'http://localhost:8080',
          required: true,
        },
      ],
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db', 'redis'],
    },
  ],
};

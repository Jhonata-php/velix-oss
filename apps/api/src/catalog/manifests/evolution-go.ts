import type { VelixManifest } from '../catalog.util';

/** Reescrita em Go da Evolution API — mais leve (bem menos memória que a
 * versão Node) e com a mesma ideia de instâncias + webhooks. */
export const evolutionGoManifest: VelixManifest = {
  slug: 'evolution-go',
  name: 'Evolution Go',
  description: 'Versão em Go da Evolution API: WhatsApp por API, mais leve e rápida. No primeiro acesso, abra /manager/login e faça o registro gratuito da licença.',
  category: 'business',
  version: '0.7.2',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/whatsapp.svg',
  author: 'Velix Official',
  documentationUrl: 'https://github.com/evolution-foundation/evolution-go',
  repositoryUrl: 'https://github.com/evolution-foundation/evolution-go',
  minResources: { memoryMb: 256 },
  primaryService: 'app',
  primaryPort: 8080,
  secrets: [{ key: 'API_KEY' }, { key: 'DB_PASSWORD' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'evogo',
        POSTGRES_USER: 'evogo',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'evoapicloud/evolution-go:0.7.2',
      environment: {
        SERVER_PORT: '8080',
        CLIENT_NAME: 'evolution',
        GLOBAL_API_KEY: '{{secret:API_KEY}}',
        // Auth e usuários no mesmo banco, como no stack oficial.
        POSTGRES_AUTH_DB: 'postgresql://evogo:{{secret:DB_PASSWORD}}@{{service:db}}:5432/evogo?sslmode=disable',
        POSTGRES_USERS_DB: 'postgresql://evogo:{{secret:DB_PASSWORD}}@{{service:db}}:5432/evogo?sslmode=disable',
        DATABASE_SAVE_MESSAGES: 'false',
        WADEBUG: 'INFO',
        LOGTYPE: 'console',
        LOG_DIRECTORY: '/app/logs',
        CONNECT_ON_STARTUP: 'true',
        WEBHOOK_FILES: 'true',
        OS_NAME: 'Velix',
        AMQP_GLOBAL_ENABLED: 'false',
        NATS_GLOBAL_ENABLED: 'false',
        MINIO_ENABLED: 'false',
        EVENT_IGNORE_STATUS: 'true',
        QRCODE_MAX_COUNT: '5',
      },
      volumes: [
        { name: 'data', containerPath: '/app/dbdata' },
        { name: 'logs', containerPath: '/app/logs' },
      ],
      ports: [{ port: 8080, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

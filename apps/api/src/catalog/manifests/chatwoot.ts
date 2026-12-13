import type { VelixManifest } from '../catalog.util';

/** App + worker (Sidekiq) compartilham o mesmo volume de anexos — volumes do
 * Velix são por aplicação (`<slug>_<nome>`), então o mesmo nome nos dois
 * serviços é o mesmo volume. */
const shared = (frontendUrl: string) => ({
  RAILS_ENV: 'production',
  NODE_ENV: 'production',
  INSTALLATION_ENV: 'docker',
  RAILS_LOG_TO_STDOUT: 'true',
  SECRET_KEY_BASE: '{{secret:SECRET_KEY_BASE}}',
  FRONTEND_URL: frontendUrl,
  DEFAULT_LOCALE: 'pt_BR',
  ENABLE_ACCOUNT_SIGNUP: 'false',
  POSTGRES_HOST: '{{service:db}}',
  POSTGRES_USERNAME: 'chatwoot',
  POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
  POSTGRES_DATABASE: 'chatwoot',
  REDIS_URL: 'redis://{{service:redis}}:6379',
  ACTIVE_STORAGE_SERVICE: 'local',
});

export const chatwootManifest: VelixManifest = {
  slug: 'chatwoot',
  name: 'Chatwoot',
  description: 'Atendimento ao cliente com caixa de entrada única para WhatsApp, Instagram, e-mail e chat do site.',
  category: 'business',
  version: '4.18.0',
  // app e worker rodam a mesma imagem e têm que estar na mesma versão
  versioning: { default: '4.18.0', options: ['4.18.0', '4.17.0', '4.16.0'], tags: { app: 'v{v}', worker: 'v{v}' } },
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/chatwoot.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.chatwoot.com/docs/self-hosted',
  repositoryUrl: 'https://github.com/chatwoot/chatwoot',
  minResources: { memoryMb: 2048 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'SECRET_KEY_BASE', length: 48 }],
  services: [
    {
      name: 'db',
      // Chatwoot 4 usa pgvector (busca da IA de atendimento).
      image: 'pgvector/pgvector:pg16-trixie',
      environment: {
        POSTGRES_DB: 'chatwoot',
        POSTGRES_USER: 'chatwoot',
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
      image: 'chatwoot/chatwoot:v4.18.0',
      // Prepara/migra o banco antes de subir — idempotente, roda a cada start.
      command: 'sh -c "bundle exec rails db:chatwoot_prepare && rm -f /app/tmp/pids/server.pid && bundle exec rails s -p 3000 -b 0.0.0.0"',
      environment: shared('{{var:FRONTEND_URL}}'),
      variables: [
        {
          key: 'FRONTEND_URL',
          label: 'URL do painel',
          description: 'Endereço público final (https://...) — ajuste depois de associar o domínio. A primeira conta criada vira administradora.',
          type: 'text',
          default: 'http://localhost:3000',
          required: true,
        },
      ],
      volumes: [{ name: 'storage', containerPath: '/app/storage' }],
      ports: [{ port: 3000, recommended: true }],
      dependsOn: ['db', 'redis'],
    },
    {
      name: 'worker',
      image: 'chatwoot/chatwoot:v4.18.0',
      command: 'bundle exec sidekiq -C config/sidekiq.yml',
      environment: shared('{{var:FRONTEND_URL}}'),
      volumes: [{ name: 'storage', containerPath: '/app/storage' }],
      dependsOn: ['db', 'redis', 'app'],
    },
  ],
};

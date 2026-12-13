import type { VelixManifest } from '../catalog.util';

export const hasuraManifest: VelixManifest = {
  slug: 'hasura',
  name: 'Hasura',
  description: 'API GraphQL e REST instantânea em cima do PostgreSQL, com permissões e eventos. Console protegido pela chave de admin.',
  category: 'development',
  version: '2.51.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/hasura.svg',
  author: 'Velix Official',
  documentationUrl: 'https://hasura.io/docs',
  repositoryUrl: 'https://github.com/hasura/graphql-engine',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 8080,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'ADMIN_SECRET' }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'hasura',
        POSTGRES_USER: 'hasura',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'hasura/graphql-engine:v2.51.0',
      environment: {
        HASURA_GRAPHQL_DATABASE_URL: 'postgres://hasura:{{secret:DB_PASSWORD}}@{{service:db}}:5432/hasura',
        HASURA_GRAPHQL_METADATA_DATABASE_URL: 'postgres://hasura:{{secret:DB_PASSWORD}}@{{service:db}}:5432/hasura',
        HASURA_GRAPHQL_ADMIN_SECRET: '{{secret:ADMIN_SECRET}}',
        HASURA_GRAPHQL_ENABLE_CONSOLE: 'true',
        HASURA_GRAPHQL_DEV_MODE: 'false',
        HASURA_GRAPHQL_ENABLED_LOG_TYPES: 'startup, http-log, webhook-log, websocket-log, query-log',
      },
      ports: [{ port: 8080, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

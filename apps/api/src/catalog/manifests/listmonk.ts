import type { VelixManifest } from '../catalog.util';

export const listmonkManifest: VelixManifest = {
  slug: 'listmonk',
  name: 'listmonk',
  description: 'Newsletters e e-mail marketing com listas, campanhas, modelos e estatísticas.',
  category: 'business',
  version: '6.2.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/listmonk.svg',
  author: 'Velix Official',
  documentationUrl: 'https://listmonk.app/docs/',
  repositoryUrl: 'https://github.com/knadh/listmonk',
  minResources: { memoryMb: 256 },
  primaryService: 'app',
  primaryPort: 9000,
  secrets: [{ key: 'DB_PASSWORD' }, { key: 'ADMIN_PASSWORD', length: 12 }],
  services: [
    {
      name: 'db',
      image: 'postgres:16-alpine',
      environment: {
        POSTGRES_DB: 'listmonk',
        POSTGRES_USER: 'listmonk',
        POSTGRES_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/postgresql/data' }],
    },
    {
      name: 'app',
      image: 'listmonk/listmonk:v6.2.0',
      // --install --idempotent só cria as tabelas na primeira vez; --upgrade
      // aplica migrações de versão nova.
      command: `sh -c "./listmonk --install --idempotent --yes --config '' && ./listmonk --upgrade --yes --config '' && ./listmonk --config ''"`,
      environment: {
        LISTMONK_app__address: '0.0.0.0:9000',
        LISTMONK_db__host: '{{service:db}}',
        LISTMONK_db__port: '5432',
        LISTMONK_db__user: 'listmonk',
        LISTMONK_db__password: '{{secret:DB_PASSWORD}}',
        LISTMONK_db__database: 'listmonk',
        LISTMONK_db__ssl_mode: 'disable',
        LISTMONK_ADMIN_USER: '{{var:ADMIN_USER}}',
        LISTMONK_ADMIN_PASSWORD: '{{secret:ADMIN_PASSWORD}}',
        TZ: 'America/Sao_Paulo',
      },
      variables: [{ key: 'ADMIN_USER', label: 'Usuário administrador', type: 'text', default: 'admin', required: true }],
      volumes: [{ name: 'uploads', containerPath: '/listmonk/uploads' }],
      ports: [{ port: 9000, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

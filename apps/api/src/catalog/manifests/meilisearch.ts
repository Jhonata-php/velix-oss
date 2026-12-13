import type { VelixManifest } from '../catalog.util';

export const meilisearchManifest: VelixManifest = {
  slug: 'meilisearch',
  name: 'Meilisearch',
  description: 'Motor de busca rápido e tolerante a erros de digitação para sites e apps, com API simples.',
  category: 'database',
  version: '1.55.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/meilisearch.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.meilisearch.com/docs',
  repositoryUrl: 'https://github.com/meilisearch/meilisearch',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 7700,
  secrets: [{ key: 'MASTER_KEY', length: 32 }],
  services: [
    {
      name: 'app',
      image: 'getmeili/meilisearch:v1.55.0',
      environment: {
        MEILI_ENV: 'production',
        MEILI_MASTER_KEY: '{{secret:MASTER_KEY}}',
        MEILI_NO_ANALYTICS: 'true',
      },
      volumes: [{ name: 'data', containerPath: '/meili_data' }],
      ports: [{ port: 7700, recommended: true }],
    },
  ],
};

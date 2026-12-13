import type { VelixManifest } from '../catalog.util';

export const kenerManifest: VelixManifest = {
  slug: 'kener',
  name: 'Kener',
  description: 'Página de status bonita e customizável, com monitores, incidentes e badges de uptime.',
  category: 'monitoring',
  version: '3.2.19',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/kener.svg',
  author: 'Velix Official',
  documentationUrl: 'https://rajnandan1-kener.mintlify.app',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'KENER_SECRET_KEY' }],
  services: [
    {
      name: 'redis',
      image: 'redis:7-alpine',
      volumes: [{ name: 'redis-data', containerPath: '/data' }],
    },
    {
      name: 'app',
      image: 'rajnandan1/kener:3.2.19',
      environment: {
        KENER_SECRET_KEY: '{{secret:KENER_SECRET_KEY}}',
        REDIS_URL: 'redis://{{service:redis}}:6379',
        ORIGIN: '{{var:SITE_URL}}',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final — ajuste após associar o domínio.',
          type: 'text',
          default: 'http://localhost:3000',
          required: true,
        },
      ],
      volumes: [{ name: 'data', containerPath: '/app/database' }],
      ports: [{ port: 3000, recommended: true }],
      dependsOn: ['redis'],
    },
  ],
};

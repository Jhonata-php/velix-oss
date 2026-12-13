import type { VelixManifest } from '../catalog.util';

export const wahaManifest: VelixManifest = {
  slug: 'waha',
  name: 'WAHA',
  description: 'WhatsApp HTTP API com painel web (/dashboard) e motor GOWS, leve e sem navegador embutido.',
  category: 'business',
  version: '2026.9.2',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/whatsapp.svg',
  author: 'Velix Official',
  documentationUrl: 'https://waha.devlike.pro/docs/overview/introduction/',
  repositoryUrl: 'https://github.com/devlikeapro/waha',
  minResources: { memoryMb: 256 },
  primaryService: 'app',
  primaryPort: 3000,
  secrets: [{ key: 'API_KEY' }, { key: 'DASHBOARD_PASSWORD', length: 12 }],
  services: [
    {
      name: 'app',
      image: 'devlikeapro/waha:gows-2026.9.2',
      environment: {
        WHATSAPP_DEFAULT_ENGINE: 'GOWS',
        WAHA_API_KEY: '{{secret:API_KEY}}',
        WAHA_DASHBOARD_ENABLED: 'true',
        WAHA_DASHBOARD_USERNAME: 'admin',
        WAHA_DASHBOARD_PASSWORD: '{{secret:DASHBOARD_PASSWORD}}',
        WHATSAPP_SWAGGER_USERNAME: 'admin',
        WHATSAPP_SWAGGER_PASSWORD: '{{secret:DASHBOARD_PASSWORD}}',
        TZ: 'America/Sao_Paulo',
      },
      volumes: [
        { name: 'sessions', containerPath: '/app/.sessions' },
        { name: 'media', containerPath: '/app/.media' },
      ],
      ports: [{ port: 3000, recommended: true }],
    },
  ],
};

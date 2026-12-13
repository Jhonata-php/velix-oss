import type { VelixManifest } from '../catalog.util';

export const onlyofficeManifest: VelixManifest = {
  slug: 'onlyoffice',
  name: 'ONLYOFFICE Docs',
  description: 'Editor online de documentos, planilhas e apresentações (compatível com Office). Integra com Nextcloud e outros — a chave JWT fica nos segredos do serviço.',
  category: 'productivity',
  version: '9.3.0',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/onlyoffice.svg',
  author: 'Velix Official',
  documentationUrl: 'https://helpcenter.onlyoffice.com/installation/docs-community-install-docker.aspx',
  repositoryUrl: 'https://github.com/ONLYOFFICE/DocumentServer',
  minResources: { memoryMb: 2048 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'JWT_SECRET', length: 32 }],
  services: [
    {
      name: 'app',
      image: 'onlyoffice/documentserver:9.3.0',
      environment: {
        JWT_ENABLED: 'true',
        JWT_SECRET: '{{secret:JWT_SECRET}}',
      },
      volumes: [
        { name: 'data', containerPath: '/var/www/onlyoffice/Data' },
        { name: 'logs', containerPath: '/var/log/onlyoffice' },
      ],
      ports: [{ port: 80, recommended: true }],
    },
  ],
};

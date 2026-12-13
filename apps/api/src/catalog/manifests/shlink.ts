import type { VelixManifest } from '../catalog.util';

export const shlinkManifest: VelixManifest = {
  slug: 'shlink',
  name: 'Shlink',
  description: 'Encurtador de links próprio com estatísticas de cliques, QR code e API. A chave da API fica nos segredos do serviço.',
  category: 'business',
  version: '5.1.7',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/shlink.svg',
  author: 'Velix Official',
  documentationUrl: 'https://shlink.io/documentation/',
  repositoryUrl: 'https://github.com/shlinkio/shlink',
  minResources: { memoryMb: 256 },
  primaryService: 'app',
  primaryPort: 8080,
  secrets: [{ key: 'INITIAL_API_KEY' }],
  services: [
    {
      name: 'app',
      image: 'shlinkio/shlink:5.1.7',
      environment: {
        DEFAULT_DOMAIN: '{{var:DEFAULT_DOMAIN}}',
        IS_HTTPS_ENABLED: 'true',
        INITIAL_API_KEY: '{{secret:INITIAL_API_KEY}}',
        TIMEZONE: 'America/Sao_Paulo',
      },
      variables: [
        {
          key: 'DEFAULT_DOMAIN',
          label: 'Domínio curto',
          description: 'Só o nome (ex.: sua.link) — o mesmo que você associar a este serviço.',
          type: 'text',
          default: 'localhost',
          required: true,
        },
      ],
      volumes: [{ name: 'data', containerPath: '/etc/shlink/data' }],
      ports: [{ port: 8080, recommended: true }],
    },
  ],
};

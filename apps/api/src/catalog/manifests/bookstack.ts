import type { VelixManifest } from '../catalog.util';

/** APP_KEY sem prefixo `base64:` — mesmo raciocínio do manifesto do Firefly
 * III (também Laravel): 24 bytes em base64url viram 32 caracteres exatos,
 * usados como chave crua, sem passar pelo decode que quebraria com os
 * caracteres `-`/`_` do base64url. */
export const bookstackManifest: VelixManifest = {
  slug: 'bookstack',
  name: 'BookStack',
  description: 'Wiki e base de conhecimento com editor WYSIWYG, capítulos e páginas organizadas em livros.',
  category: 'productivity',
  version: '26.05.5',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/bookstack.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.bookstackapp.com/docs/',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'DB_ROOT_PASSWORD' }, { key: 'DB_PASSWORD' }, { key: 'APP_KEY', length: 24 }],
  services: [
    {
      name: 'db',
      image: 'mariadb:11',
      environment: {
        MARIADB_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
        MARIADB_DATABASE: 'bookstack',
        MARIADB_USER: 'bookstack',
        MARIADB_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'lscr.io/linuxserver/bookstack:26.05.5',
      environment: {
        APP_KEY: '{{secret:APP_KEY}}',
        APP_URL: '{{var:SITE_URL}}',
        DB_HOST: '{{service:db}}',
        DB_PORT: '3306',
        DB_DATABASE: 'bookstack',
        DB_USER: 'bookstack',
        DB_PASS: '{{secret:DB_PASSWORD}}',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final — ajuste após associar o domínio.',
          type: 'text',
          default: 'http://localhost',
          required: true,
        },
      ],
      volumes: [{ name: 'config', containerPath: '/config' }],
      ports: [{ port: 80, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

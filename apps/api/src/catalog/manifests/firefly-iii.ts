import type { VelixManifest } from '../catalog.util';

/**
 * APP_KEY sem prefixo `base64:` de propósito: o gerador de segredos do Velix
 * usa base64url (RFC 4648), que troca `+`/`/` por `-`/`_` — se essa string
 * levasse o prefixo `base64:`, o decode padrão do Laravel ignoraria os
 * caracteres inválidos e devolveria uma chave de tamanho errado (falha
 * silenciosa: "Unsupported cipher or incorrect key length" em toda
 * requisição). Sem o prefixo, o Laravel usa a string crua como chave — exige
 * só o comprimento exato (32 bytes pra AES-256-CBC), que 24 bytes em
 * base64url sempre produz (24*4/3 = 32 caracteres, sem padding). É o mesmo
 * método que a própria documentação do Firefly III recomenda pra gerar a
 * chave na mão (string aleatória de exatamente 32 caracteres).
 */
export const fireflyIiiManifest: VelixManifest = {
  slug: 'firefly-iii',
  name: 'Firefly III',
  description: 'Gerenciador de finanças pessoais completo, com orçamentos, contas e relatórios.',
  category: 'productivity',
  version: '6.7.2',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/firefly-iii.svg',
  author: 'Velix Official',
  documentationUrl: 'https://docs.firefly-iii.org',
  minResources: { memoryMb: 512 },
  primaryService: 'app',
  primaryPort: 8080,
  secrets: [{ key: 'DB_ROOT_PASSWORD' }, { key: 'DB_PASSWORD' }, { key: 'APP_KEY', length: 24 }],
  services: [
    {
      name: 'db',
      image: 'mariadb:11',
      environment: {
        MARIADB_ROOT_PASSWORD: '{{secret:DB_ROOT_PASSWORD}}',
        MARIADB_DATABASE: 'firefly',
        MARIADB_USER: 'firefly',
        MARIADB_PASSWORD: '{{secret:DB_PASSWORD}}',
      },
      volumes: [{ name: 'db-data', containerPath: '/var/lib/mysql' }],
    },
    {
      name: 'app',
      image: 'fireflyiii/core:version-6.7.2',
      environment: {
        APP_KEY: '{{secret:APP_KEY}}',
        DB_CONNECTION: 'mysql',
        DB_HOST: '{{service:db}}',
        DB_PORT: '3306',
        DB_DATABASE: 'firefly',
        DB_USERNAME: 'firefly',
        DB_PASSWORD: '{{secret:DB_PASSWORD}}',
        APP_URL: '{{var:SITE_URL}}',
        TRUSTED_PROXIES: '**',
      },
      variables: [
        {
          key: 'SITE_URL',
          label: 'URL do site',
          description: 'Endereço público final — ajuste após associar o domínio.',
          type: 'text',
          default: 'http://localhost:8080',
          required: true,
        },
      ],
      volumes: [{ name: 'upload', containerPath: '/var/www/html/storage/upload' }],
      ports: [{ port: 8080, recommended: true }],
      dependsOn: ['db'],
    },
  ],
};

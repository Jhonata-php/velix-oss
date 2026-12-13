import type { VelixManifest } from '../catalog.util';

export const openprojectManifest: VelixManifest = {
  slug: 'openproject',
  name: 'OpenProject',
  description: 'Gestão de projetos com Gantt, quadros ágeis, tarefas, controle de horas e wiki.',
  category: 'productivity',
  version: '17.9.1',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/openproject.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.openproject.org/docs/installation-and-operations/installation/docker/',
  repositoryUrl: 'https://github.com/opf/openproject',
  minResources: { memoryMb: 2048 },
  primaryService: 'app',
  primaryPort: 80,
  secrets: [{ key: 'SECRET_KEY_BASE', length: 48 }],
  services: [
    {
      name: 'app',
      // Imagem "all-in-one": Postgres e memcached embutidos no mesmo container.
      image: 'openproject/openproject:17.9.1',
      environment: {
        OPENPROJECT_SECRET_KEY_BASE: '{{secret:SECRET_KEY_BASE}}',
        OPENPROJECT_HOST__NAME: '{{var:HOST_NAME}}',
        OPENPROJECT_HTTPS: '{{var:HTTPS}}',
        OPENPROJECT_DEFAULT__LANGUAGE: 'pt-BR',
      },
      variables: [
        {
          key: 'HOST_NAME',
          label: 'Domínio',
          description: 'Só o nome (ex.: projetos.suaempresa.com) — ajuste depois de associar o domínio.',
          type: 'text',
          default: 'localhost:8080',
          required: true,
        },
        { key: 'HTTPS', label: 'Acesso por HTTPS', type: 'boolean', options: ['true', 'false'], default: 'true', required: true },
      ],
      volumes: [
        { name: 'pgdata', containerPath: '/var/openproject/pgdata' },
        { name: 'assets', containerPath: '/var/openproject/assets' },
      ],
      ports: [{ port: 80, recommended: true }],
    },
  ],
};

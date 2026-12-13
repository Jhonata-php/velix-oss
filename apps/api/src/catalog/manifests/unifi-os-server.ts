import type { HostInstallManifest } from '../catalog.util';

/**
 * UniFi OS Server — instalador oficial da Ubiquiti (Podman), não imagem
 * Docker. A Network Application avulsa parou na 10.6; dali pra frente o
 * UniFi Network roda dentro do UniFi OS Server. Fatos conferidos em
 * out/2026 no feed oficial (fw-update.ui.com) e nas notas da Ubiquiti.
 */
export const unifiOsServerManifest: HostInstallManifest = {
  kind: 'host-install',
  slug: 'unifi-os-server',
  name: 'UniFi OS Server',
  description:
    'Controladora UniFi oficial da Ubiquiti (UniFi Network e demais apps do UniFi OS) instalada direto no servidor — adoção de APs, switches e gateways pela internet, com domínio próprio.',
  category: 'network',
  icon: 'https://cdn.jsdelivr.net/gh/selfhst/icons/svg/ubiquiti-unifi.svg',
  author: 'Ubiquiti',
  websiteUrl: 'https://ui.com/download/software/unifi-os-server',
  minResources: { cpus: 2, memoryMb: 4096, diskGb: 25 },
  recommendedResources: { cpus: 4, memoryMb: 8192, diskGb: 60 },
  // help.ui.com (Self-Hosting UniFi), out/2026: Ubuntu 24.04+, Debian 13+,
  // Podman 4.9.3+ (rede "pasta") e slirp4netns 1.2+.
  supportedOs: [
    { id: 'ubuntu', minVersion: '24.04' },
    { id: 'debian', minVersion: '13' },
  ],
  minPodman: '4.9.3',
  versionFeed: { product: 'unifi-os-server' },
  uiPort: 11443,
  ports: [
    { port: 8080, protocol: 'tcp', label: 'Adoção e comunicação dos aparelhos (inform)', public: true, required: true },
    { port: 3478, protocol: 'udp', label: 'STUN — conexão dos aparelhos', public: true, required: true },
    { port: 10003, protocol: 'udp', label: 'Descoberta de aparelhos', public: true },
    { port: 5514, protocol: 'udp', label: 'Syslog remoto dos aparelhos', public: true },
    { port: 8444, protocol: 'tcp', label: 'Portal de convidados (HTTPS)', public: true },
    { port: 8880, protocol: 'tcp', label: 'Portal de convidados (HTTP)', public: true },
    { port: 8881, protocol: 'tcp', label: 'Portal de convidados (redirecionamento)', public: true },
    { port: 8882, protocol: 'tcp', label: 'Portal de convidados (redirecionamento)', public: true },
    { port: 6789, protocol: 'tcp', label: 'Teste de velocidade do app móvel', public: true },
    { port: 5005, protocol: 'tcp', label: 'Serviço interno do UniFi OS', public: false },
    { port: 9543, protocol: 'tcp', label: 'UniFi Identity Hub', public: false },
    { port: 11443, protocol: 'tcp', label: 'Interface do UniFi OS (publicada pelo Traefik no seu domínio)', public: false, required: true },
  ],
  cluster: { start: 'uosserver start', stop: 'uosserver stop', check: 'systemctl is-active -q uosserver' },
  notes: [
    'Fica fora do Docker do Velix: roda em Podman, com o instalador oficial. No cluster ele não usa a replicação btrfs: o outro nó fica com o UniFi instalado e parado, recebendo o backup automático mais recente; se este servidor cair, o vigia liga o de lá e troca o DNS da interface e do inform — depois é só restaurar o backup no UniFi.',
    'A Ubiquiti recomenda um servidor ou VM dedicado. Num servidor que já roda outros projetos, confira se sobra memória e se as portas estão livres.',
    'O UniFi Network 11 (PostgreSQL no lugar do MongoDB) precisa do UniFi OS Server 6. Enquanto a 6 não aparece no feed estável da Ubiquiti, escolha "Outra versão" e cole o link oficial do instalador com o SHA256 das notas de versão (community.ui.com).',
  ],
};

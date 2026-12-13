import type { VelixManifest, VelixManifestConfigFile } from '../catalog.util';

// configuration.yaml mínimo gerado pelo Velix. O essencial é o bloco `http`:
// o Home Assistant fica atrás do Traefik e, sem `use_x_forwarded_for` +
// `trusted_proxies`, recusa toda requisição vinda do proxy com 400 Bad Request
// ("A request from a reverse proxy was received ... but your HTTP integration
// is not set-up for reverse proxies"). A faixa 172.16.0.0/12 cobre as redes
// Docker internas (o Traefik chega pela velix-proxy). `default_config` mantém a
// instalação com o conjunto padrão de integrações e o onboarding pela UI.
//
// Bind-montado read-only: é a config gerenciada pelo Velix pra funcionar atrás
// do proxy. Integrações adicionadas pela UI ficam no .storage (volume
// persistente), não aqui.
export const HOME_ASSISTANT_CONFIG_YAML = `# Gerado pelo Velix.
default_config:

# Necessário atrás do proxy reverso (Traefik) — sem isto o Home Assistant
# responde 400 Bad Request às requisições vindas do proxy.
http:
  use_x_forwarded_for: true
  trusted_proxies:
    - 172.16.0.0/12
    - 127.0.0.1
    - ::1
`;

export const homeAssistantConfigFile: VelixManifestConfigFile = {
  containerPath: '/config/configuration.yaml',
  content: HOME_ASSISTANT_CONFIG_YAML,
};

// ponytail: sem network_mode: host (não suportado pelo renderCompose ainda) —
// descoberta mDNS/integrações de rede local ficam limitadas, mas a interface
// web funciona normalmente atrás do Traefik (com o configuration.yaml acima).
export const homeAssistantManifest: VelixManifest = {
  slug: 'home-assistant',
  name: 'Home Assistant',
  description: 'Plataforma de automação residencial de código aberto.',
  category: 'automation',
  version: 'stable',
  icon: '/app-icons/homeassistant.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.home-assistant.io/docs/',
  minResources: { memoryMb: 1024 },
  primaryService: 'app',
  primaryPort: 8123,
  services: [
    {
      name: 'app',
      image: 'homeassistant/home-assistant:stable',
      volumes: [{ name: 'config', containerPath: '/config' }],
      configFiles: [homeAssistantConfigFile],
      ports: [{ port: 8123, recommended: true }],
    },
  ],
};

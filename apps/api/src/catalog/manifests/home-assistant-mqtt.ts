import type { VelixManifest } from '../catalog.util';
import { homeAssistantConfigFile } from './home-assistant';

// Config padrão do broker. `allow_anonymous true` por ora (rede local), com o
// caminho pra senha já deixado pronto nos comentários — basta trocar as duas
// linhas e criar o password_file depois. Dois listeners: 1883 em texto puro
// pros clientes locais (Home Assistant, apps na rede do servidor) e 8883 com
// TLS (certificado self-signed gerado pelo Velix no deploy) pros dispositivos
// IoT externos.
const MOSQUITTO_CONF = `# Gerado pelo Velix — broker MQTT do stack Home Assistant + Mosquitto.
# Ajuste conforme necessário e reinicie o serviço pra aplicar.

persistence true
persistence_location /mosquitto/data/

log_dest stdout
log_type error
log_type warning
log_type notice
log_type information

# Sem autenticação por padrão (rede local). Para exigir senha depois, troque
# as duas linhas abaixo e gere o arquivo com:
#   docker exec -it <container> mosquitto_passwd -c /mosquitto/config/passwd usuario
allow_anonymous true
# allow_anonymous false
# password_file /mosquitto/config/passwd

# Clientes locais (Home Assistant e apps na rede do servidor), sem TLS.
listener 1883

# Dispositivos IoT externos por TLS. Certificado self-signed gerado no deploy.
listener 8883
certfile /mosquitto/certs/cert.pem
keyfile /mosquitto/certs/key.pem
require_certificate false
tls_version tlsv1.2
`;

// ponytail: sem network_mode: host (não suportado pelo renderCompose ainda) —
// o Home Assistant fala com o broker pelo nome de serviço na rede velix-proxy
// (host `<slug>_mosquitto`, porta 1883). Pros dispositivos externos chegarem no
// 8883, publique a porta do serviço "Broker MQTT" na tela do projeto (o broker
// fica só na rede interna por padrão, como todo serviço do Velix).
export const homeAssistantMqttManifest: VelixManifest = {
  slug: 'home-assistant-mqtt',
  name: 'Home Assistant + Mosquitto',
  description:
    'Automação residencial (Home Assistant) com broker MQTT Mosquitto — TLS em 8883 e acesso local em 1883 — pronto pra controlar IoT local.',
  category: 'automation',
  version: 'stable',
  icon: '/app-icons/homeassistant.svg',
  author: 'Velix Official',
  documentationUrl: 'https://www.home-assistant.io/integrations/mqtt/',
  minResources: { memoryMb: 1024 },
  primaryService: 'homeassistant',
  primaryPort: 8123,
  services: [
    {
      name: 'homeassistant',
      label: 'Home Assistant',
      image: 'homeassistant/home-assistant:stable',
      volumes: [{ name: 'config', containerPath: '/config' }],
      // configuration.yaml com trusted_proxies — sem isto o HA responde 400
      // Bad Request atrás do Traefik. Ver home-assistant.ts.
      configFiles: [homeAssistantConfigFile],
      ports: [{ port: 8123, recommended: true }],
      dependsOn: ['mosquitto'],
    },
    {
      name: 'mosquitto',
      label: 'Broker MQTT',
      // Major fixo (2.x) — sem :latest, pra não cair no aviso de versão da
      // análise de segurança e não pular major sem querer num redeploy.
      image: 'eclipse-mosquitto:2',
      volumes: [
        { name: 'mosquitto-data', containerPath: '/mosquitto/data' },
        { name: 'mosquitto-log', containerPath: '/mosquitto/log' },
      ],
      configFiles: [{ containerPath: '/mosquitto/config/mosquitto.conf', content: MOSQUITTO_CONF }],
      tlsCert: {
        certPath: '/mosquitto/certs/cert.pem',
        keyPath: '/mosquitto/certs/key.pem',
        commonName: 'Velix Mosquitto',
      },
      ports: [
        { port: 1883, recommended: true },
        { port: 8883 },
      ],
    },
  ],
};

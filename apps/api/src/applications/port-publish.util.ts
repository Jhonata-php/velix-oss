/** Protocolo de uma porta publicada no host. 'both' = mesma porta em TCP e
 * UDP (ex.: DNS, servidor de jogo, BitTorrent). Compartilhado entre o compose
 * do catálogo, o do Git e a regra de firewall — os três precisam concordar,
 * senão a porta sobe num protocolo e o ufw libera o outro. */
export type PublishProtocol = 'tcp' | 'udp' | 'both';

export function isPublishProtocol(value: unknown): value is PublishProtocol {
  return value === 'tcp' || value === 'udp' || value === 'both';
}

/** Linhas de `ports:` do compose (já indentadas). TCP sai sem sufixo, igual
 * ao que sempre foi gerado — mantém o compose byte a byte idêntico pra quem
 * já tinha porta TCP publicada. */
export function portMappingLines(hostPort: number, containerPort: number, protocol: PublishProtocol): string {
  const protos = protocol === 'both' ? ['tcp', 'udp'] : [protocol];
  return protos.map((p) => `      - "${hostPort}:${containerPort}${p === 'udp' ? '/udp' : ''}"`).join('\n');
}

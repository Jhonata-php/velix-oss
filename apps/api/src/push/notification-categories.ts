/**
 * Tipos de notificação push que cada usuário pode ligar/desligar (Configurações
 * → Alertas, e o app). Vale pro app nativo, o painel instalado e o navegador —
 * tudo passa por PushService. Discord/Telegram/webhook continuam recebendo
 * tudo: são canais da equipe, não de uma pessoa.
 */
export const NOTIFICATION_CATEGORIES = [
  { key: 'server', label: 'Servidor fora do ar e de volta', group: 'Problemas' },
  { key: 'site', label: 'Site fora do ar e certificado HTTPS vencendo', group: 'Problemas' },
  { key: 'resources', label: 'Disco quase cheio', group: 'Problemas' },
  { key: 'app', label: 'Aplicação com erro', group: 'Problemas' },
  { key: 'replication', label: 'Replicação com falha', group: 'Problemas' },
  { key: 'network', label: 'Aparelhos UniFi (AP, switch, gateway) fora do ar e de volta', group: 'Problemas' },
  { key: 'backup_failed', label: 'Backup com falha', group: 'Problemas' },
  { key: 'backup_ok', label: 'Backup concluído', group: 'Rotina' },
  { key: 'deploy', label: 'Deploy concluído ou com falha', group: 'Rotina' },
  { key: 'update', label: 'Nova versão do Velix', group: 'Rotina' },
  { key: 'support', label: 'Resposta do suporte', group: 'Rotina' },
  { key: 'autoheal', label: 'Consertos automáticos do Velix', group: 'Rotina' },
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]['key'];

const KEYS = new Set<string>(NOTIFICATION_CATEGORIES.map((c) => c.key));

export function isNotificationCategory(v: unknown): v is NotificationCategory {
  return typeof v === 'string' && KEYS.has(v);
}

/** Categoria de um alerta pelo prefixo do fingerprint (ver AlertsService). */
export function categoryForFingerprint(fingerprint: string): NotificationCategory | null {
  const prefix = fingerprint.split(':')[0];
  switch (prefix) {
    case 'server-offline':
      return 'server';
    case 'site-down':
    case 'cert-expiring':
      return 'site';
    case 'disk-full':
      return 'resources';
    case 'unifi-device':
    case 'unifi-api':
    case 'unifi-switch':
      return 'network';
    case 'app-error':
      return 'app';
    case 'replication':
      return 'replication';
    case 'backup-stale':
    case 'db-backup':
    case 'volume-backup':
      return 'backup_failed';
    case 'autoheal-fixed':
      return 'autoheal';
    default:
      return null;
  }
}

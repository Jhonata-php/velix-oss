/**
 * Chaves do monitoramento automático (modo de manutenção) — lidas do ambiente
 * a cada uso, então valem desde o boot e respeitam um restart com valor novo.
 *
 *   MONITORING_ENABLED=false            desliga TUDO abaixo de uma vez
 *   MONITORING_WATCHERS_ENABLED=false   sem conexões SSH contínuas (amostras ao
 *                                       vivo, alertas de CPU/memória/temperatura
 *                                       e de container parado)
 *   MONITORING_METRICS_ENABLED=false    sem coleta de métricas de 2 em 2 min
 *                                       (gráficos do servidor param de andar)
 *   MONITORING_APP_STATUS_ENABLED=false sem conferência de status dos projetos
 *                                       pelo `docker ps` de 2 em 2 min
 *
 * Padrão: tudo ligado. Desligar NÃO muda status de app, não apaga métrica nem
 * histórico, e não mexe em deploy, backup, alertas de site, replicação ou API.
 */
const OFF = new Set(['false', '0', 'off', 'no', 'nao', 'não']);

function flag(name: string): boolean {
  const v = process.env[name];
  return v === undefined || v.trim() === '' || !OFF.has(v.trim().toLowerCase());
}

export interface MonitoringFlags {
  enabled: boolean;
  watchers: boolean;
  metrics: boolean;
  appStatus: boolean;
}

export function monitoringFlags(): MonitoringFlags {
  const enabled = flag('MONITORING_ENABLED');
  return {
    enabled,
    watchers: enabled && flag('MONITORING_WATCHERS_ENABLED'),
    metrics: enabled && flag('MONITORING_METRICS_ENABLED'),
    appStatus: enabled && flag('MONITORING_APP_STATUS_ENABLED'),
  };
}

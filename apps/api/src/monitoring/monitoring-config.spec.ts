/** Self-check: npx ts-node src/monitoring/monitoring-config.spec.ts */
import assert from 'node:assert';
import { monitoringFlags } from './monitoring-config';

const keys = ['MONITORING_ENABLED', 'MONITORING_WATCHERS_ENABLED', 'MONITORING_METRICS_ENABLED', 'MONITORING_APP_STATUS_ENABLED'];
const reset = () => keys.forEach((k) => delete process.env[k]);

reset();
assert.deepEqual(monitoringFlags(), { enabled: true, watchers: true, metrics: true, appStatus: true }, 'padrão: tudo ligado');

process.env.MONITORING_ENABLED = 'false';
assert.deepEqual(monitoringFlags(), { enabled: false, watchers: false, metrics: false, appStatus: false }, 'a chave geral desliga tudo');
process.env.MONITORING_METRICS_ENABLED = 'true';
assert.equal(monitoringFlags().metrics, false, 'a geral desligada vence a específica');

reset();
process.env.MONITORING_APP_STATUS_ENABLED = '0';
assert.deepEqual(monitoringFlags(), { enabled: true, watchers: true, metrics: true, appStatus: false }, 'desliga só uma parte');
process.env.MONITORING_APP_STATUS_ENABLED = ' OFF ';
assert.equal(monitoringFlags().appStatus, false);
process.env.MONITORING_APP_STATUS_ENABLED = '';
assert.equal(monitoringFlags().appStatus, true, 'vazio = padrão ligado');
reset();
console.log('monitoring-config self-check OK');

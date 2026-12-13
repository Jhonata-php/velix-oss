/** Self-check: npx ts-node src/uptime/uptime.util.spec.ts */
import assert from 'node:assert';
import {
  isUp,
  nextProbeState,
  isDown,
  DOWN_AFTER_FAILURES,
  uptimeDayKey,
  lastDayKeys,
  uptimePercent,
  certDaysLeft,
  isCertExpiring,
  isMonitoredDomain,
} from './uptime.util';

assert.equal(isUp(200), true);
assert.equal(isUp(301), true);
assert.equal(isUp(404), true, '404 = app respondeu');
assert.equal(isUp(502), false, 'gateway sem container');
assert.equal(isUp(null), false, 'timeout/DNS/TLS');

const t = new Date('2026-10-12T10:00:00Z');
let s = { probeFailures: 0, downSince: null as Date | null };
s = nextProbeState(s, false, t);
assert.equal(isDown(s), false, 'uma falha não derruba');
for (let i = 1; i < DOWN_AFTER_FAILURES; i++) s = nextProbeState(s, false, t);
assert.equal(isDown(s), true);
assert.equal(s.downSince?.getTime(), t.getTime());
const later = new Date('2026-10-12T10:05:00Z');
s = nextProbeState(s, false, later);
assert.equal(s.downSince?.getTime(), t.getTime(), 'downSince fica no início da queda');
s = nextProbeState(s, true, later);
assert.deepEqual(s, { probeFailures: 0, downSince: null }, 'voltou: zera');

// histórico diário
assert.equal(uptimeDayKey(new Date('2026-10-12T23:59:00Z')), '2026-10-12');
assert.deepEqual(lastDayKeys(new Date('2026-10-12T10:00:00Z'), 3), ['2026-10-10', '2026-10-11', '2026-10-12']);
assert.equal(uptimePercent([]), null, 'sem dados');
assert.equal(uptimePercent([{ okCount: 1440, total: 1440 }]), 100);
assert.equal(uptimePercent([{ okCount: 1439, total: 1440 }, { okCount: 1440, total: 1440 }]), 99.96, 'arredonda pra baixo');

// certificado
const now = new Date('2026-10-12T00:00:00Z');
assert.equal(certDaysLeft(new Date('2026-11-11T00:00:00Z'), now), 30);
assert.equal(isCertExpiring(new Date('2026-11-11T00:00:00Z'), now), false, '30 dias: normal');
assert.equal(isCertExpiring(new Date('2026-10-20T00:00:00Z'), now), true, '8 dias: renovação falhando');
assert.equal(isCertExpiring(null, now), false);

// domínio que ainda aponta pra algo
const app = (status: string, services: string[]) => ({ status, services: services.map((name) => ({ name })) });
assert.equal(isMonitoredDomain({ applicationId: 'a', serviceName: 'web', application: app('RUNNING', ['web', 'db']) }), true);
assert.equal(isMonitoredDomain({ applicationId: null, serviceName: 'web', application: null }), false, 'projeto apagado');
assert.equal(isMonitoredDomain({ applicationId: 'a', serviceName: 'web', application: app('RUNNING', ['db']) }), false, 'serviço removido');
assert.equal(isMonitoredDomain({ applicationId: 'a', serviceName: 'web', application: app('STOPPED', ['web']) }), false, 'projeto parado');
assert.equal(isMonitoredDomain({ applicationId: 'a', serviceName: null, application: app('ERROR', []) }), true, 'porta solta de projeto com erro continua');
console.log('uptime.util self-check OK');

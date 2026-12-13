/**
 * Self-check do parser de métricas (agora com CPU/temperatura) — sem
 * framework: npx ts-node src/servers/metrics.util.spec.ts
 */
import assert from 'node:assert';
import { parseMetrics, parseOsInfo } from './metrics.util';

const output = [
  'UPTIME: 10:00:00 up 5 days,  2:30,  1 user,  load average: 0.52, 0.58, 0.59',
  'MEM:7975 3210',
  'DISK:50G 20G 42%',
  'CPUTICKS:1000 600',
  'TEMP:45.0',
].join('\n');

const metrics = parseMetrics(output);
assert.deepEqual(metrics.loadAvg, [0.52, 0.58, 0.59]);
assert.equal(metrics.memTotalMb, 7975);
assert.equal(metrics.memUsedMb, 3210);
assert.equal(metrics.diskPercent, '42%');
// % de CPU sai do delta entre duas leituras (ServersService.collectMetrics) —
// o parser só devolve os ticks crus.
assert.equal(metrics.cpuPercent, null);
assert.equal(metrics.cpuTicksTotal, 1000);
assert.equal(metrics.cpuTicksIdle, 600);
assert.equal(metrics.temperatureCelsius, 45.0);

// servidor sem lm-sensors instalado: TEMP vem vazio, não deve quebrar nem
// virar 0 (0°C seria um dado errado, não "não disponível")
const withoutSensors = parseMetrics(['UPTIME: up', 'MEM:7975 3210', 'DISK:50G 20G 42%', 'CPUTICKS:500 100', 'TEMP:'].join('\n'));
assert.equal(withoutSensors.cpuTicksTotal, 500);
assert.equal(withoutSensors.temperatureCelsius, null);

const osInfo = parseOsInfo(['OSNAME:ubuntu', 'OSVERSION:24.04'].join('\n'));
assert.equal(osInfo.osName, 'ubuntu');
assert.equal(osInfo.osVersion, '24.04');

// servidor sem /etc/os-release (raro fora de distro Linux padrão): grep não
// acha nada, a linha vem vazia — null, não string vazia.
const noOsRelease = parseOsInfo(['OSNAME:', 'OSVERSION:'].join('\n'));
assert.equal(noOsRelease.osName, null);
assert.equal(noOsRelease.osVersion, null);

console.log('metrics.util self-check OK');

/**
 * Self-check: IP de rede interna não vai pra base de localização (mostra
 * "Rede local"). npx ts-node src/auth/geoip.spec.ts
 */
import assert from 'node:assert';
import { isPrivate } from './geoip.service';

for (const ip of ['10.0.0.5', '127.0.0.1', '192.168.1.20', '172.16.0.1', '172.31.255.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1']) {
  assert.ok(isPrivate(ip), `${ip} deveria ser rede local`);
}
for (const ip of ['8.8.8.8', '200.147.67.142', '172.32.0.1', '100.128.0.1', '2804:14c::1']) {
  assert.ok(!isPrivate(ip), `${ip} é público`);
}
console.log('geoip ok');

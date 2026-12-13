/** Self-check das funções puras do firewall — roda com: npx ts-node src/security/firewall.util.spec.ts */
import assert from 'node:assert';
import { routerLabel, parseConnections, serviceLabel, banCommand, banRefusal, parseAccessLine, parseBanTarget, parseFirewallOutput, unbanCommand } from './firewall.util';

assert.equal(parseBanTarget('203.0.113.5'), '203.0.113.5');
assert.equal(parseBanTarget('203.0.113.0/24'), '203.0.113.0/24');
assert.equal(parseBanTarget('203.0.113.5; rm -rf /'), null);
assert.equal(parseBanTarget('1.2.3.4/40'), null);
assert.equal(parseBanTarget('::1'), null);

assert.ok(banRefusal('192.168.0.10', []), 'rede local recusada');
assert.ok(banRefusal('203.0.113.5', ['203.0.113.5']), 'IP de quem pede recusado');
assert.ok(banRefusal('203.0.113.0/24', ['203.0.113.9']), 'faixa que contém o próprio IP recusada');
assert.ok(banRefusal('10.0.0.0/8', []), 'faixa gigante recusada');
assert.equal(banRefusal('198.51.100.7', ['203.0.113.5']), null);

assert.ok(banCommand('198.51.100.7', 'brute; force $(x)').includes("'198.51.100.7'"));
assert.ok(!banCommand('198.51.100.7', 'brute; force $(x)').includes('$(x)'), 'motivo é limpo de caracteres de shell');
assert.ok(unbanCommand('198.51.100.7').includes('fail2ban-client unban 198.51.100.7'));

const st = parseFirewallOutput(
  ['##BANS', '198.51.100.7\t2026-10-17T10:00:00.000Z\tabuso', '##F2B', 'J:sshd', '203.0.113.9 203.0.113.10', '##PORTS', '0.0.0.0:80', '127.0.0.1:5432', '[::]:443', '##APPLIED', '1'].join('\n'),
);
assert.equal(st.bans[0].ip, '198.51.100.7');
assert.deepEqual(st.jails[0].banned, ['203.0.113.9', '203.0.113.10']);
assert.deepEqual(st.ports, [{ port: 80, scope: 'public' }, { port: 443, scope: 'public' }, { port: 5432, scope: 'local' }]);
assert.ok(st.fail2ban && st.applied);

const ev = parseAccessLine('198.51.100.7 - - [17/Oct/2026:10:00:05 +0000] "GET /login?x=1 HTTP/1.1" 401 12 "-" "-" 7 "crm-router@docker" "http://10.0.0.2:80" 3ms');
assert.equal(ev?.ip, '198.51.100.7');
assert.equal(ev?.status, 401);
assert.equal(ev?.router, 'crm-router');
assert.equal(ev?.path, '/login');
assert.equal(parseAccessLine('lixo'), null);
const cn = parseConnections(['10.0.0.5:22 203.0.113.9:51000', '1.2.3.4:443 [::ffff:198.51.100.2]:4000', '127.0.0.1:5432 127.0.0.1:50000', '172.18.0.2:80 172.18.0.1:3000'].join('\n'));
assert.deepEqual(cn, [{ ip: '203.0.113.9', port: 22 }, { ip: '198.51.100.2', port: 443 }]);
assert.equal(serviceLabel(22), 'SSH');
assert.equal(serviceLabel(9999), 'porta 9999');
const hosts = new Map([['c89e4c5d53f243ee96234a601d3bf20b', 'crm.exemplo.com']]);
assert.equal(routerLabel('velix-c89e4c5d53f243ee96234a601d3bf20b', hosts), 'crm.exemplo.com');
assert.equal(routerLabel('velix-00000000000000000000000000000000', hosts), 'Domínio removido');
assert.equal(routerLabel('velix', hosts), 'Painel do Velix');
assert.ok(routerLabel('velix-unregistered', hosts).startsWith('Domínio não cadastrado'));
assert.equal(routerLabel('crm-router', hosts), 'crm');
console.log('firewall.util self-check OK');

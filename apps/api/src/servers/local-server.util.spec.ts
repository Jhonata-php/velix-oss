/** Self-check: npx ts-node src/servers/local-server.util.spec.ts */
import assert from 'node:assert';
import { planLocalServerSwap, ServerIdentityRow } from './local-server.util';

const ns1: ServerIdentityRow = { id: 'ns1', isLocal: true, hostname: 'host.docker.internal', publicIp: '163.176.72.46' };
const ns2: ServerIdentityRow = { id: 'ns2', isLocal: false, hostname: '157.151.9.80', publicIp: '157.151.9.80' };

assert.deepEqual(planLocalServerSwap([ns1, ns2], undefined), { mode: 'legacy' });
assert.deepEqual(planLocalServerSwap([ns1, ns2], '  '), { mode: 'legacy' });
assert.deepEqual(planLocalServerSwap([ns1, ns2], 'nao-existe'), { mode: 'missing', id: 'nao-existe' });

// painel subiu no NS2: NS2 vira local, NS1 volta pro IP público
assert.deepEqual(planLocalServerSwap([ns1, ns2], 'ns2'), { mode: 'swap', localId: 'ns2', demote: [{ id: 'ns1', hostname: '163.176.72.46' }] });

// painel de volta no NS1 (NS1 já local): nada a rebaixar
assert.deepEqual(planLocalServerSwap([ns1, ns2], 'ns1'), { mode: 'swap', localId: 'ns1', demote: [] });

// antigo local sem IP público: não dá pra rebaixar pra um endereço — mantém o hostname, só tira o isLocal
const semIp = { ...ns1, publicIp: null };
assert.deepEqual(planLocalServerSwap([semIp, ns2], 'ns2'), { mode: 'swap', localId: 'ns2', demote: [{ id: 'ns1', hostname: 'host.docker.internal' }] });
console.log('local-server.util self-check OK');

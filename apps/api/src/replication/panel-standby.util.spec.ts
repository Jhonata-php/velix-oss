/** Self-check: npx ts-node src/replication/panel-standby.util.spec.ts */
import assert from 'node:assert';
import { PANEL_CODE_EXCLUDES, standbyEnv, renderStandbyOverride, renderPanelRoute, parsePanelReady, renderStandbySelfUpdate, renderUpdaterUnits } from './panel-standby.util';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = [
  'POSTGRES_PASSWORD=segredo',
  'JWT_SECRET=jwt',
  'VELIX_DOMAIN=ns1.example.com',
  'VELIX_LOCAL_NAME=NS1',
  'VELIX_LOCAL_PUBLIC_IP=163.176.72.46',
  'VELIX_LOCAL_SERVER_ID=',
  '',
].join('\n');
const out = standbyEnv(env, { serverId: 'id-ns2', publicIp: '157.151.9.80', name: 'NS2' });
assert.match(out, /^VELIX_LOCAL_SERVER_ID=id-ns2$/m);
assert.match(out, /^VELIX_LOCAL_PUBLIC_IP=157\.151\.9\.80$/m);
assert.match(out, /^VELIX_LOCAL_NAME=NS2$/m);
assert.match(out, /^VELIX_PANEL_STANDBY=true$/m);
assert.match(out, /^POSTGRES_PASSWORD=segredo$/m, 'segredos iguais');
assert.match(out, /^VELIX_DOMAIN=ns1\.example\.com$/m, 'mesmo endereço do painel');
assert.equal(out.match(/VELIX_LOCAL_SERVER_ID=/g)!.length, 1);
// rodar de novo não duplica nada
const again = standbyEnv(out, { serverId: 'id-ns2', publicIp: '157.151.9.80', name: 'NS2' });
assert.equal(again, out);
// variável ausente é acrescentada
assert.match(standbyEnv('JWT_SECRET=x\n', { serverId: 'a', publicIp: null, name: 'N' }), /^VELIX_LOCAL_SERVER_ID=a$/m);

const ov = renderStandbyOverride();
assert.ok(!/^  traefik:/m.test(ov), 'reserva não tem Traefik próprio');
assert.ok(ov.includes('traefik.docker.network=velix-proxy'));
assert.ok(ov.includes('certresolver=velix-le'));
assert.ok(ov.includes('traefik.http.routers.velix.middlewares=velix-panel-error-fallback@file'), 'painel no reserva com a página de recuperação');
assert.ok(ov.includes('device: /var/lib/velix/repl/@live/velix-postgres/data'));
assert.ok(/velix-proxy:\n\s+name: velix-proxy\n\s+external: true/.test(ov));

for (const x of ['apps', 'data', 'backups', '.env', '.env.*', '.velix-local-key', '.git', 'traefik']) assert.ok(PANEL_CODE_EXCLUDES.includes(x), x);
// o filtro de nomes do pacote, aplicado de verdade
const { panelCodeTarCommand } = require('./panel-standby.util');
const { execSync } = require('node:child_process');
const cmd: string = panelCodeTarCommand('/r', '-');
const re = cmd.match(/grep -vxE '([^']+)'/)![1];
const names = ['.env', '.env.backup.20260810-112258', 'data', 'apps', 'install.sh', 'docker-compose.yml', '.velix-local-key', 'velix.log', '.panel-code.tgz', 'README.md', '.velix-update.log'];
const kept = execSync(`printf '%s\\n' ${names.map((n) => `'${n}'`).join(' ')} | grep -vxE '${re}'`).toString().trim().split('\n');
assert.deepEqual(kept, ['install.sh', 'docker-compose.yml', 'README.md'], 'só código vai no pacote');
assert.ok(cmd.includes("--exclude='node_modules'"));

assert.deepEqual(parsePanelReady('{"version":"1.40.14","configHash":"abc","preparedAt":"2026-10-14T23:00:00Z"}'), { version: '1.40.14', configHash: 'abc', preparedAt: '2026-10-14T23:00:00Z' });
assert.equal(parsePanelReady('lixo'), null);
assert.equal(parsePanelReady('{"version":1}'), null);
// atualizador do reserva, em bash de verdade: pacote falso, curl/docker falsos
{
  const t = mkdtempSync(join(tmpdir(), 'standby-upd-'));
  const inst = join(t, 'opt');
  for (const d of ['apps/api', 'apps/web', 'apps/wchat', 'traefik', 'bin', 'pkg/velix-x/apps/api', 'pkg/velix-x/apps/web', 'pkg/velix-x/traefik', 'pkg/velix-x/apps/wchat']) mkdirSync(join(t, d.startsWith('apps') || d === 'traefik' ? `opt/${d}` : d), { recursive: true });
  writeFileSync(join(inst, '.env'), 'VELIX_ADMIN_URL=https://cloud.test\nVELIX_PANEL_STANDBY=true\n');
  writeFileSync(join(inst, 'apps/api/VERSION'), '1.40.39\n');
  // rsync compara tamanho e data: a versão antiga é de antes
  utimesSync(join(inst, 'apps/api/VERSION'), new Date('2026-10-01'), new Date('2026-10-01'));
  writeFileSync(join(inst, 'apps/api/velho.ts'), 'órfão');
  writeFileSync(join(inst, 'apps/wchat/docker-compose.yml'), 'do projeto');
  writeFileSync(join(inst, 'traefik/docker-compose.yml'), 'traefik do nó');
  writeFileSync(join(inst, 'docker-compose.override.yml'), 'override do reserva');
  writeFileSync(join(t, 'pkg/velix-x/apps/api/VERSION'), '1.40.45\n');
  writeFileSync(join(t, 'pkg/velix-x/apps/web/page.tsx'), 'novo');
  writeFileSync(join(t, 'pkg/velix-x/apps/wchat/docker-compose.yml'), 'NÃO');
  writeFileSync(join(t, 'pkg/velix-x/traefik/docker-compose.yml'), 'NÃO');
  writeFileSync(join(t, 'pkg/velix-x/docker-compose.yml'), 'compose novo');
  writeFileSync(join(t, 'pkg/velix-x/docker-compose.override.yml'), 'NÃO');
  execFileSync('tar', ['-czf', join(t, 'pkg.tgz'), '-C', join(t, 'pkg'), 'velix-x']);
  writeFileSync(join(t, 'bin/curl'), `#!/bin/bash\necho "$*" >> ${t}/curl.calls\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && cp ${t}/pkg.tgz "$2"; shift; done\n`);
  writeFileSync(join(t, 'bin/docker'), `#!/bin/bash\necho "$*" >> ${t}/docker.calls\n`);
  chmodSync(join(t, 'bin/curl'), 0o755);
  chmodSync(join(t, 'bin/docker'), 0o755);
  writeFileSync(join(inst, '.velix-update-request'), '{"requestedBy":"eu@x","requestedAt":"2026-10-18T02:00:00Z"}\n');
  const script = renderStandbySelfUpdate(inst);
  writeFileSync(join(t, 'upd.sh'), script);
  execFileSync('bash', [join(t, 'upd.sh')], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } });
  const rd = (p: string) => readFileSync(join(inst, p), 'utf8');
  const status = JSON.parse(rd('.velix-update-status'));
  assert.equal(status.state, 'success', JSON.stringify(status));
  assert.equal(status.fromVersion, '1.40.39');
  assert.equal(status.requestedBy, 'eu@x');
  assert.ok(!existsSync(join(inst, '.velix-update-request')), 'pedido consumido');
  assert.ok(readFileSync(join(t, 'curl.calls'), 'utf8').includes('https://cloud.test/api/v1/download/latest'), 'baixa do Velix Cloud do .env');
  assert.equal(rd('apps/api/VERSION'), '1.40.45\n', 'código novo do painel');
  assert.equal(rd('apps/web/page.tsx'), 'novo');
  assert.ok(!existsSync(join(inst, 'apps/api/velho.ts')), 'arquivo que sumiu do repositório sai (senão quebra o build)');
  assert.equal(rd('docker-compose.yml'), 'compose novo');
  assert.equal(rd('traefik/docker-compose.yml'), 'traefik do nó', 'Traefik do nó intacto');
  assert.equal(rd('apps/wchat/docker-compose.yml'), 'do projeto', 'projetos do nó intactos');
  assert.equal(rd('docker-compose.override.yml'), 'override do reserva', 'override do reserva intacto');
  assert.equal(rd('.env'), 'VELIX_ADMIN_URL=https://cloud.test\nVELIX_PANEL_STANDBY=true\n', '.env intacto');
  const dk = readFileSync(join(t, 'docker.calls'), 'utf8');
  assert.ok(dk.includes('compose -p velix-system build api web') && dk.includes('compose -p velix-system up -d --no-deps api web'), dk);
  assert.ok(!/traefik|install\.sh/.test(dk), 'não mexe no Traefik nem roda o instalador');
  // sem pedido: não faz nada
  execFileSync('bash', [join(t, 'upd.sh')], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } });
  assert.equal(readFileSync(join(t, 'docker.calls'), 'utf8'), dk);
  const u = renderUpdaterUnits(inst);
  assert.ok(u.path.includes(`PathExists=${inst}/.velix-update-request`) && u.service.includes('ExecStart=/usr/local/sbin/velix-self-update'));
}
// rota do painel copiada pelo vigia na queda: "Recuperando os serviços" enquanto o painel sobe aqui
const pr = renderPanelRoute('painel.exemplo.com');
assert.ok(pr.includes('Host(`painel.exemplo.com`)') && /middlewares:\n\s+- velix-panel-error-fallback\n/.test(pr));
console.log('panel-standby.util self-check OK');

/** Self-check do velix-self-update (gerado pelo install.sh), rodando o bash de
 * verdade com docker/curl/instalador falsos: npx ts-node src/updates/self-update-script.spec.ts */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const installSh = readFileSync(join(__dirname, '../../../../install.sh'), 'utf8');
const fn = installSh.slice(installSh.indexOf('write_self_update_units() {'));
const body = fn.slice(fn.indexOf("<<'SCRIPT'\n") + "<<'SCRIPT'\n".length, fn.indexOf('\nSCRIPT\n'));

/**
 * up: quando o painel fica de pé — 'always' (já de cara), 'after-up' (só depois
 * de um `compose up` de reparo) ou 'never' (nem com reparo; só a versão
 * anterior, depois do rollback, sobe).
 */
function run(o: { up: 'always' | 'after-up' | 'never'; installFails?: boolean }) {
  const t = mkdtempSync(join(tmpdir(), 'selfupd-'));
  const inst = join(t, 'opt');
  for (const d of ['bin', 'opt/apps/api', 'opt/apps/web', 'pkg/velix/apps/api', 'pkg/velix/apps/web']) mkdirSync(join(t, d), { recursive: true });
  writeFileSync(join(inst, '.env'), 'VELIX_DOMAIN=ns1.exemplo.com\n');
  writeFileSync(join(inst, 'apps/api/VERSION'), '1.40.50\n');
  writeFileSync(join(inst, 'apps/web/page.tsx'), 'velho');
  writeFileSync(join(inst, 'install.sh'), '#!/bin/bash\necho instalador velho\n');
  writeFileSync(join(inst, 'docker-compose.yml'), 'services: {}\n');
  writeFileSync(join(t, 'pkg/velix/apps/api/VERSION'), '1.40.52\n');
  writeFileSync(join(t, 'pkg/velix/apps/web/page.tsx'), 'novo');
  writeFileSync(join(t, 'pkg/velix/install.sh'), `#!/bin/bash\necho "instalador novo" >> ${t}/calls\nexit ${o.installFails ? 1 : 0}\n`);
  writeFileSync(join(t, 'pkg/velix/docker-compose.yml'), 'services: {}\n');
  execFileSync('tar', ['-czf', join(t, 'pkg.tgz'), '-C', join(t, 'pkg'), 'velix']);
  writeFileSync(join(inst, '.velix-update-request'), '{"requestedBy":"eu@x","requestedAt":"2026-10-19T12:00:00Z"}\n');
  // estado: 'down' até o momento definido por `up`
  writeFileSync(join(t, 'state'), o.up === 'always' ? 'up' : 'down');
  writeFileSync(
    join(t, 'bin/docker'),
    `#!/bin/bash
echo "docker $*" >> ${t}/calls
case "$*" in
  "inspect -f"*velix-traefik) [ "$(cat ${t}/state)" = up ] && echo running || echo exited;;
  "inspect -f"*) [ "$(cat ${t}/state)" = up ] && echo "running healthy" || echo "running starting";;
  "image inspect"*) exit 0;;
  "tag "*velix-prev" "*latest) [ '${o.up}' = never ] && echo up > ${t}/state; exit 0;;
  "compose up -d --no-build") [ '${o.up}' = after-up ] && echo up > ${t}/state; exit 0;;
esac
exit 0
`,
  );
  writeFileSync(
    join(t, 'bin/curl'),
    `#!/bin/bash
echo "curl $*" >> ${t}/calls
case "$*" in
  *download/latest*) while [ $# -gt 0 ]; do [ "$1" = -o ] && cp ${t}/pkg.tgz "$2"; shift; done; exit 0;;
  *127.0.0.1*) [ "$(cat ${t}/state)" = up ] && { printf 200; exit 0; } || { printf 000; exit 7; };;
esac
exit 0
`,
  );
  for (const f of ['docker', 'curl']) chmodSync(join(t, 'bin', f), 0o755);
  writeFileSync(join(t, 'upd.sh'), `#!/usr/bin/env bash\nset -Eeuo pipefail\nINSTALL_DIR="${inst}"\n${body}\n`);
  let rc = 0;
  try {
    execFileSync('bash', [join(t, 'upd.sh')], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}`, PANEL_WAIT_TRIES: '2', PANEL_WAIT_SLEEP: '0' }, stdio: 'pipe' });
  } catch (e: any) {
    rc = e.status ?? 1;
  }
  return {
    rc,
    status: JSON.parse(readFileSync(join(inst, '.velix-update-status'), 'utf8')),
    calls: readFileSync(join(t, 'calls'), 'utf8'),
    web: readFileSync(join(inst, 'apps/web/page.tsx'), 'utf8'),
    prevSaved: existsSync(join(inst, '.velix-prev/code.tgz')),
  };
}

// tudo sobe: sucesso, e a versão anterior ficou guardada
let r = run({ up: 'always' });
assert.equal(r.status.state, 'success', JSON.stringify(r.status));
assert.equal(r.rc, 0);
assert.ok(r.prevSaved, 'guarda o código de antes');
assert.ok(r.calls.includes('docker tag velix-system-api:latest velix-system-api:velix-prev'), 'guarda a imagem de antes');
assert.equal(r.web, 'novo');

// o Traefik/painel sumiu depois do instalador (caso real da 1.40.50): sobe de novo e fica
r = run({ up: 'after-up' });
assert.equal(r.status.state, 'success', JSON.stringify(r.status));
assert.ok(r.calls.includes('docker compose up -d --no-build'), 'sobe de novo antes de desistir');
assert.ok(!r.calls.includes('velix-prev velix-system-api:latest'), 'não volta de versão se o reparo resolveu');

// a versão nova não sobe nem com reparo: volta pra anterior sozinha
r = run({ up: 'never' });
assert.equal(r.status.state, 'error');
assert.ok(r.status.message.includes('voltou para a 1.40.50'), r.status.message);
assert.ok(r.calls.includes('docker tag velix-system-api:velix-prev velix-system-api:latest'), 'imagem anterior de volta');
assert.equal(r.web, 'velho', 'código anterior de volta');
assert.notEqual(r.rc, 0);

// instalador falhou mas o painel continua no ar: erro, sem voltar de versão
r = run({ up: 'always', installFails: true });
assert.equal(r.status.state, 'error');
assert.ok(r.status.message.includes('continua no ar'), r.status.message);
assert.ok(!r.calls.includes('velix-prev velix-system-api:latest'));
// instalador: no fim, serviço do sistema que sumiu (Traefik) sobe de novo pelo compose
{
  const t = mkdtempSync(join(tmpdir(), 'install-verify-'));
  mkdirSync(join(t, 'bin'));
  const grab = (name: string) => {
    const i = installSh.indexOf(`${name}() {`);
    return installSh.slice(i, installSh.indexOf('\n}\n', i) + 3);
  };
  writeFileSync(join(t, 'state'), 'down');
  writeFileSync(
    join(t, 'bin/docker'),
    `#!/bin/bash
echo "docker $*" >> ${t}/calls
case "$*" in
  *"compose --env-file"*"up -d") echo up > ${t}/state; exit 0;;
  "inspect -f {{.State.Status}} velix-traefik") [ "$(cat ${t}/state)" = up ] && echo running || echo "";;
  "inspect -f {{.State.Status}}"*) echo running;;
  "inspect -f"*) echo healthy;;
esac
exit 0
`,
  );
  writeFileSync(join(t, 'bin/sleep'), '#!/bin/bash\nexit 0\n');
  chmodSync(join(t, 'bin/docker'), 0o755);
  chmodSync(join(t, 'bin/sleep'), 0o755);
  const script = `set -Eeuo pipefail
USE_DOMAIN=true; INSTALL_DIR=${t}; ENV_FILE=${t}/.env; LOG_FILE=${t}/log
section() { :; }; success() { echo "OK $*"; }; warning() { echo "AVISO $*"; }
${grab('container_state')}
${grab('container_healthy')}
${grab('system_services_up')}
${grab('wait_for_containers')}
wait_for_containers`;
  writeFileSync(join(t, 'run.sh'), script);
  const out = execFileSync('bash', [join(t, 'run.sh')], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}` } }).toString();
  assert.ok(out.includes('subindo de novo') && out.includes('OK Traefik em execução'), out);
  assert.ok(!/remove-orphans/.test(readFileSync(join(t, 'calls'), 'utf8')), 'reparo nunca apaga nada');
}
console.log('self-update-script self-check OK');

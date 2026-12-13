/** Self-check: npx ts-node src/replication/app-deps.util.spec.ts */
import assert from 'node:assert';
import { directDependencies, moveGroup } from './app-deps.util';

const apps = [
  { id: 'apps', texts: ["DATABASE_URL: 'postgresql://u:p@postgre_db:5432/strix'"], containers: ['apps_strix', 'apps_crm'] },
  { id: 'postgre', texts: ['image: postgres:16.4'], containers: ['postgre_db'] },
  { id: 'mysql', texts: ['image: mysql:8.4'], containers: ['mysql_db'] },
  { id: 'wconect', texts: ["DB_HOST: 'mysql_db'", 'postgre_db:5432/wcam'], containers: ['wconect_wcam'] },
  { id: 'vortex', texts: ['DB_HOST=vortex_db_old'], containers: ['vortex_vortex-admin'] },
  { id: 'sozinho', texts: ['nada'], containers: ['sozinho_app'] },
];
const deps = directDependencies(apps);
assert.deepEqual([...deps.get('apps')!], ['postgre'], 'strix usa o postgre_db');
assert.deepEqual([...deps.get('wconect')!].sort(), ['mysql', 'postgre']);
assert.equal(deps.get('vortex')!.size, 0, 'nome parecido (vortex_db_old) não conta');
assert.equal(deps.get('postgre')!.size, 0);

const g = moveGroup('apps', deps);
assert.deepEqual([...g].sort(), ['apps', 'mysql', 'postgre', 'wconect'], 'vai junto quem divide banco');
assert.ok(g.indexOf('postgre') < g.indexOf('apps'), 'banco sobe antes');
assert.ok(g.indexOf('mysql') < g.indexOf('wconect'));
assert.deepEqual(moveGroup('sozinho', deps), ['sozinho']);
assert.deepEqual(moveGroup('postgre', deps).sort(), ['apps', 'mysql', 'postgre', 'wconect'], 'mover o banco leva quem usa ele');
console.log('app-deps.util self-check OK');

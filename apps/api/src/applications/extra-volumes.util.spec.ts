import assert from 'node:assert';
import { parseExtraVolumes } from './extra-volumes.util';

assert.deepStrictEqual(parseExtraVolumes({ extraVolumesJson: null }), {});
assert.deepStrictEqual(parseExtraVolumes({ extraVolumesJson: '' }), {});
assert.deepStrictEqual(parseExtraVolumes({ extraVolumesJson: 'não-json' }), {});
assert.deepStrictEqual(parseExtraVolumes({ extraVolumesJson: '[1,2]' }), {});
assert.deepStrictEqual(
  parseExtraVolumes({ extraVolumesJson: JSON.stringify({ app: [{ name: 'u', containerPath: '/u' }] }) }),
  { app: [{ name: 'u', containerPath: '/u' }] },
);
// entradas malformadas são descartadas item a item, não propagadas
assert.deepStrictEqual(
  parseExtraVolumes({ extraVolumesJson: JSON.stringify({ app: [{ name: 'u' }, 'lixo', { name: 'v', containerPath: '/v' }] }) }),
  { app: [{ name: 'v', containerPath: '/v' }] },
);

console.log('extra-volumes.util self-check OK');

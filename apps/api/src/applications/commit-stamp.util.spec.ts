/**
 * Self-check do carimbo de commit na imagem:
 *   npx ts-node src/applications/commit-stamp.util.spec.ts
 */
import assert from 'node:assert';
import { commitBuildFlag, stampCommitCommand } from './commit-stamp.util';

const sha = '9be41d07c3a1f2e4b5d6a7c8e9f0a1b2c3d4e5f6';

assert.strictEqual(commitBuildFlag(sha, 'dockerfile'), ` --build-arg SOURCE_COMMIT=${sha}`);
assert.strictEqual(commitBuildFlag(sha, 'nixpacks'), ` --env SOURCE_COMMIT=${sha}`);
assert.strictEqual(commitBuildFlag(null, 'dockerfile'), '');
assert.strictEqual(commitBuildFlag('abc; rm -rf /', 'dockerfile'), '', 'SHA fora do formato não entra no comando');

const cmd = stampCommitCommand('velix/wchat-web:latest', sha)!;
assert.ok(cmd.includes(`velix/wchat-web:latest ${sha} ${sha}`));
assert.ok(cmd.endsWith('| sudo docker build -q -t velix/wchat-web:latest -'));
assert.strictEqual(stampCommitCommand('velix/wchat-web:latest', 'local'), null);
assert.strictEqual(stampCommitCommand('velix/x:latest; reboot', sha), null, 'imagem com caractere estranho não vira comando');

console.log('commit-stamp.util self-check OK');

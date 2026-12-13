/** Self-check: npx ts-node src/push/notification-categories.spec.ts */
import assert from 'node:assert';
import { categoryForFingerprint, isNotificationCategory } from './notification-categories';

assert.equal(categoryForFingerprint('server-offline:abc'), 'server');
assert.equal(categoryForFingerprint('site-down:1'), 'site');
assert.equal(categoryForFingerprint('cert-expiring:1'), 'site');
assert.equal(categoryForFingerprint('disk-full:1'), 'resources');
assert.equal(categoryForFingerprint('backup-stale'), 'backup_failed');
assert.equal(categoryForFingerprint('db-backup:9'), 'backup_failed');
assert.equal(categoryForFingerprint('replication:x'), 'replication');
assert.equal(categoryForFingerprint('outra-coisa:1'), null, 'desconhecido não é filtrado');
assert.equal(isNotificationCategory('deploy'), true);
assert.equal(isNotificationCategory('hack'), false);
console.log('notification-categories self-check OK');

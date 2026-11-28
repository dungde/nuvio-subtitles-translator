const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvio-cache-test-'));
process.env.CACHE_DIR = tempDir;

const {
  cachePath,
  readCache,
  writeCache,
  cleanupExpiredCache,
  CACHE_TTL_MS,
} = require('../lib/cache');

try {
  const expiredKey = 'expired.srt';
  writeCache(expiredKey, 'old translation');
  const expiredAt = new Date(Date.now() - CACHE_TTL_MS - 1000);
  fs.utimesSync(cachePath(expiredKey), expiredAt, expiredAt);
  assert.strictEqual(readCache(expiredKey), null, 'expired cache should be treated as a miss');
  assert.strictEqual(fs.existsSync(cachePath(expiredKey)), false, 'expired cache should be removed when read');

  const activeKey = 'active.srt';
  writeCache(activeKey, 'recent translation');
  const recentlyUsedAt = new Date(Date.now() - CACHE_TTL_MS + 1000);
  fs.utimesSync(cachePath(activeKey), recentlyUsedAt, recentlyUsedAt);
  assert.strictEqual(readCache(activeKey), 'recent translation');
  assert.ok(Date.now() - fs.statSync(cachePath(activeKey)).mtimeMs < 5000, 'reading cache should refresh its age');

  const cleanupExpiredKey = 'cleanup-expired.srt';
  writeCache(cleanupExpiredKey, 'stale translation');
  fs.utimesSync(cachePath(cleanupExpiredKey), expiredAt, expiredAt);
  const removed = cleanupExpiredCache();
  assert.strictEqual(removed, 1, 'scheduled cleanup should remove expired entries');
  assert.strictEqual(fs.existsSync(cachePath(cleanupExpiredKey)), false);
  assert.strictEqual(fs.existsSync(cachePath(activeKey)), true, 'recently accessed entries must remain');

  console.log('90-day sliding cache expiry and cleanup: OK');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

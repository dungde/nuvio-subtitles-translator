const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, '..', 'cache');
const CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function ensureCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

/**
 * Cache key deliberately excludes API keys: the translated text is the same
 * no matter which installed config paid for it, so different family members
 * sharing one VPS reuse each other's translations instead of re-paying for
 * the same episode.
 */
function cacheKeyFor({ videoId, type, targetLang, sourceLang, model, baseURL, systemPrompt, format }) {
  // Different compatible providers can expose the same model name but return
  // different translations. Keep their cache entries isolated by endpoint.
  const normalizedBaseURL = (baseURL || '').replace(/\/+$/, '').toLowerCase();
  const raw = JSON.stringify({ videoId, type, targetLang, sourceLang, model, baseURL: normalizedBaseURL, systemPrompt: systemPrompt || '' });
  const hash = crypto.createHash('sha1').update(raw).digest('hex');
  return `${hash}.${format || 'srt'}`;
}

function cachePath(key) {
  return path.join(CACHE_DIR, key);
}

function readCache(key) {
  const p = cachePath(key);
  try {
    const stat = fs.statSync(p);
    const now = new Date();
    if (now.getTime() - stat.mtimeMs > CACHE_TTL_MS) {
      fs.unlinkSync(p);
      return null;
    }

    const content = fs.readFileSync(p, 'utf-8');
    // Sliding expiration: every successful reuse keeps this entry for another
    // 90 days, measured from its most recent access.
    fs.utimesSync(p, now, now);
    return content;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function writeCache(key, content) {
  ensureCacheDir();
  fs.writeFileSync(cachePath(key), content, 'utf-8');
}

/**
 * Remove cache files that have not been accessed for 90 days.
 * Re-stat immediately before unlinking so a recently touched entry is kept.
 */
function cleanupExpiredCache(now = Date.now()) {
  ensureCacheDir();
  let removed = 0;
  const cutoff = now - CACHE_TTL_MS;

  for (const entry of fs.readdirSync(CACHE_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const p = path.join(CACHE_DIR, entry.name);
    try {
      if (fs.statSync(p).mtimeMs >= cutoff) continue;
      if (fs.statSync(p).mtimeMs < cutoff) {
        fs.unlinkSync(p);
        removed++;
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
  }
  return removed;
}

module.exports = {
  ensureCacheDir,
  cacheKeyFor,
  cachePath,
  readCache,
  writeCache,
  cleanupExpiredCache,
  CACHE_DIR,
  CACHE_TTL_MS,
};

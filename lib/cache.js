const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, '..', 'cache');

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
  const normalizedBaseURL = (baseURL || '').replace(/\\/+$/, '').toLowerCase();
  const raw = JSON.stringify({ videoId, type, targetLang, sourceLang, model, baseURL: normalizedBaseURL, systemPrompt: systemPrompt || '' });
  const hash = crypto.createHash('sha1').update(raw).digest('hex');
  return `${hash}.${format || 'srt'}`;
}

function cachePath(key) {
  return path.join(CACHE_DIR, key);
}

function readCache(key) {
  const p = cachePath(key);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null;
}

function writeCache(key, content) {
  ensureCacheDir();
  fs.writeFileSync(cachePath(key), content, 'utf-8');
}

module.exports = { ensureCacheDir, cacheKeyFor, cachePath, readCache, writeCache, CACHE_DIR };

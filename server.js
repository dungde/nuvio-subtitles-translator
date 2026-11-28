const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Tiny dependency-free .env loader (only applies vars not already set in
// the real environment, e.g. by systemd/pm2/docker).
(function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
})();

const { resolveConfig, languageName, LANGUAGES, PROVIDERS } = require('./lib/config');
const { fetchSourceSubtitle } = require('./lib/opensubtitles');
const { translateTextsDetailed } = require('./lib/translator');
const { parseSubtitle, extractCueTexts, stringifySRT } = require('./lib/srt');
const {
  ensureCacheDir,
  initializeCacheExpiry,
  cacheKeyFor,
  readCache,
  writeCache,
  cleanupExpiredCache,
} = require('./lib/cache');

const PORT = parseInt(process.env.PORT || '7700', 10);
ensureCacheDir();
initializeCacheExpiry();

// Clean expired entries at startup, then once per day. Cache files are removed
// only after 90 days without access; reading a cache entry refreshes its age.
function runCacheCleanup() {
  const removed = cleanupExpiredCache();
  if (removed > 0) console.log(`Cache cleanup: removed ${removed} expired entr${removed === 1 ? 'y' : 'ies'}`);
}
runCacheCleanup();
const cacheCleanupTimer = setInterval(runCacheCleanup, 24 * 60 * 60 * 1000);
cacheCleanupTimer.unref();

// Avoid translating the same episode twice if two requests race in.
const inFlight = new Map();

function getBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${req.headers.host}`;
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': contentType, 'Access-Control-Allow-Origin': '*' });
  res.end(text);
}

// --- SRT timecode normalization (VTT "." decimal -> SRT "," decimal) ------

function toSrtTime(t) {
  // VTT allows "MM:SS.mmm" (no hours) or "HH:MM:SS.mmm"; SRT wants "H...:MM:SS,mmm".
  let s = t.trim().replace('.', ',');
  const parts = s.split(':');
  if (parts.length === 2) s = `00:${s}`;
  return s;
}

function toSrtCues(parsed) {
  return parsed.cues.map((c) => ({
    start: toSrtTime(c.start),
    end: toSrtTime(c.end),
    settings: '',
    lines: c.lines,
  }));
}

// --- Manifest ---------------------------------------------------------

function buildManifest(config, baseUrl) {
  const ready = !!(config.llmApiKey && config.llmBaseURL && config.llmModel);
  const shortHash = crypto.createHash('sha1').update(JSON.stringify(config)).digest('hex').slice(0, 8);
  const tgtName = languageName(config.targetLang);

  return {
    id: `com.nuviosubtitletranslator.${shortHash}`,
    version: '1.0.0',
    name: `Subtitle Translator → ${tgtName}`,
    description:
      `Fetches subtitles from OpenSubtitles V3 (with OpenSubtitles.com API fallback) and translates them with an LLM (${config.llmModel || 'not set'}) ` +
      `into ${tgtName}. Configure at ${baseUrl}/configure`,
    logo: 'https://raw.githubusercontent.com/rockbenben/subtitle-translator/main/public/favicon.svg',
    resources: [{ name: 'subtitles', types: ['movie', 'series'], idPrefixes: ['tt'] }],
    types: ['movie', 'series'],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: !ready,
    },
    // Native Stremio/Nuvio config form, for clients that render it directly
    // instead of (or in addition to) the addon's own /configure page.
    config: [
      { key: 'osApiKey', type: 'password', title: 'OpenSubtitles.com API key (optional fallback)', required: false },
      { key: 'llmBaseURL', type: 'text', title: 'LLM base URL (OpenAI-compatible)', required: true },
      { key: 'llmApiKey', type: 'password', title: 'LLM API key', required: true },
      { key: 'llmModel', type: 'text', title: 'LLM model name', required: true },
      {
        key: 'targetLang',
        type: 'select',
        title: 'Translate into',
        options: LANGUAGES.map((l) => l.code),
        required: true,
      },
      { key: 'sourceLang', type: 'text', title: 'Source subtitle language (OpenSubtitles code)', required: false },
      { key: 'systemPrompt', type: 'text', title: 'Extra style / glossary instructions (optional)', required: false },
    ],
  };
}

// --- HTML configure page -----------------------------------------------

function configurePage(baseUrl, existingConfig = {}) {
  const langOptions = LANGUAGES.map((l) => `<option value="${l.code}">${l.name}</option>`).join('\n');
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Subtitle Translator for Nuvio</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; max-width: 640px; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; background:#fafafa; }
  h1 { font-size: 1.4rem; }
  label { display:block; margin-top:1rem; font-weight:600; font-size:0.9rem; }
  input, select, textarea { width:100%; padding:0.5rem; margin-top:0.25rem; box-sizing:border-box; font-size:1rem; border:1px solid #ccc; border-radius:6px; }
  textarea { min-height:4rem; }
  button { margin-top:1.5rem; padding:0.7rem 1.2rem; font-size:1rem; border:none; border-radius:8px; background:#2563eb; color:white; cursor:pointer; }
  .hint { font-size:0.8rem; color:#666; margin-top:0.2rem; }
  #result { margin-top:1.5rem; padding:1rem; background:#eef2ff; border-radius:8px; display:none; word-break:break-all; }
  #result code { font-size:0.85rem; }
  .copybtn { background:#16a34a; margin-left:0; margin-top:0.6rem; }
  fieldset { border:1px solid #ddd; border-radius:8px; margin-top:1.2rem; }
  legend { font-weight:700; padding:0 0.4rem; }
</style>
</head>
<body>
<h1>🎬 Subtitle Translator — Nuvio addon</h1>
<p>Lấy phụ đề từ OpenSubtitles rồi dịch bằng LLM bạn tự chọn. Điền thông tin bên dưới để lấy link addon cho Nuvio.</p>

<fieldset>
<legend>OpenSubtitles</legend>
<label>API key OpenSubtitles.com <span class="hint">(không bắt buộc — chỉ dùng dự phòng nếu V3 không có phụ đề; tạo tại opensubtitles.com → Settings → Consumers)</span></label>
<input id="osApiKey" type="text" placeholder="không bắt buộc — chỉ dùng dự phòng">
<label>Ngôn ngữ phụ đề gốc</label>
<select id="sourceLang">${langOptions.replace('value="en"', 'value="en" selected')}</select>
</fieldset>

<fieldset>
<legend>LLM dịch thuật</legend>
<label>Nhà cung cấp (Base URL, OpenAI-compatible)</label>
<select id="llmProvider"></select>
<input id="llmBaseURLCustom" type="text" style="display:none" placeholder="https://your-endpoint.example.com/v1">
<div class="hint">Không thấy nhà cung cấp của bạn? Chọn "Khác (nhập thủ công)" ở cuối danh sách và tự nhập URL.</div>
<label>API key</label>
<input id="llmApiKey" type="text" placeholder="sk-...">
<label>Model</label>
<select id="llmModelSelect"></select>
<input id="llmModelCustom" type="text" style="display:none" placeholder="Nhập tên model">
<label>Dịch sang ngôn ngữ</label>
<select id="targetLang">${langOptions.replace('value="vi"', 'value="vi" selected')}</select>
<label>Ghi chú phong cách / thuật ngữ cho LLM (tuỳ chọn)</label>
<textarea id="systemPrompt" placeholder="Vd: Giữ nguyên tên riêng: John, Tony Stark. Văn phong thân mật, xưng hô 'tôi - cậu'."></textarea>
</fieldset>

<button onclick="buildLink()">Tạo link addon</button>

<div id="result">
  <div><strong>Manifest URL</strong> (dán vào Nuvio → Addons → Add by URL):</div>
  <code id="manifestUrl"></code>
  <br>
  <button class="copybtn" onclick="copyUrl()">📋 Copy link</button>
</div>

<script>
const BASE_URL = ${JSON.stringify(baseUrl)};
const PROVIDERS = ${JSON.stringify(PROVIDERS)};
const EXISTING_CONFIG = ${JSON.stringify(existingConfig).replace(/</g, '\\u003c')};
const CUSTOM = '__custom__';

const providerSelect = document.getElementById('llmProvider');
const baseUrlCustom = document.getElementById('llmBaseURLCustom');
const modelSelect = document.getElementById('llmModelSelect');
const modelCustom = document.getElementById('llmModelCustom');

function populateProviders() {
  providerSelect.innerHTML = PROVIDERS.map((p, i) => {
    const value = p.models.length === 0 ? CUSTOM : p.baseURL;
    return '<option value="' + value.replace(/"/g, '&quot;') + '" data-index="' + i + '">' + p.name + '</option>';
  }).join('');
}

function populateModels(providerIndex, selectedModel) {
  const provider = PROVIDERS[providerIndex];
  const isCustomProvider = provider.models.length === 0;
  if (isCustomProvider) {
    modelSelect.style.display = 'none';
    modelCustom.style.display = '';
    modelCustom.value = selectedModel || '';
    return;
  }
  modelSelect.style.display = '';
  const options = provider.models
    .map((m) => '<option value="' + m + '">' + m + '</option>')
    .concat(['<option value="' + CUSTOM + '">Khác (nhập thủ công)</option>']);
  modelSelect.innerHTML = options.join('');
  if (selectedModel && provider.models.includes(selectedModel)) {
    modelSelect.value = selectedModel;
    modelCustom.style.display = 'none';
  } else {
    modelSelect.value = CUSTOM;
    modelCustom.style.display = '';
    modelCustom.value = selectedModel || '';
  }
}

function onProviderChange() {
  const opt = providerSelect.selectedOptions[0];
  const providerIndex = parseInt(opt.dataset.index, 10);
  const provider = PROVIDERS[providerIndex];
  const isCustomProvider = provider.models.length === 0;
  baseUrlCustom.style.display = isCustomProvider ? '' : 'none';
  if (isCustomProvider) baseUrlCustom.value = '';
  populateModels(providerIndex, null);
}

modelSelect && modelSelect.addEventListener('change', () => {
  modelCustom.style.display = modelSelect.value === CUSTOM ? '' : 'none';
  if (modelSelect.value !== CUSTOM) modelCustom.value = '';
});

populateProviders();
providerSelect.addEventListener('change', onProviderChange);

const savedProviderIndex = PROVIDERS.findIndex((p) => p.baseURL && p.baseURL === EXISTING_CONFIG.llmBaseURL);
const providerIndex = savedProviderIndex >= 0 ? savedProviderIndex : PROVIDERS.length - 1;
providerSelect.selectedIndex = providerIndex;
onProviderChange();
if (providerIndex === PROVIDERS.length - 1) {
  baseUrlCustom.value = EXISTING_CONFIG.llmBaseURL || '';
}
populateModels(providerIndex, EXISTING_CONFIG.llmModel || '');
document.getElementById('osApiKey').value = EXISTING_CONFIG.osApiKey || '';
document.getElementById('sourceLang').value = EXISTING_CONFIG.sourceLang || 'en';
document.getElementById('llmApiKey').value = EXISTING_CONFIG.llmApiKey || '';
document.getElementById('targetLang').value = EXISTING_CONFIG.targetLang || 'vi';
document.getElementById('systemPrompt').value = EXISTING_CONFIG.systemPrompt || '';

function resolvedBaseURL() {
  const opt = providerSelect.selectedOptions[0];
  const providerIndex = parseInt(opt.dataset.index, 10);
  const provider = PROVIDERS[providerIndex];
  return provider.models.length === 0 ? baseUrlCustom.value.trim() : provider.baseURL;
}

function resolvedModel() {
  if (modelSelect.style.display === 'none' || modelSelect.value === CUSTOM) {
    return modelCustom.value.trim();
  }
  return modelSelect.value;
}

function toBase64Url(str) {
  const b64 = btoa(unescape(encodeURIComponent(str)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildLink() {
  const config = {
    osApiKey: document.getElementById('osApiKey').value.trim(),
    sourceLang: document.getElementById('sourceLang').value,
    llmBaseURL: resolvedBaseURL(),
    llmApiKey: document.getElementById('llmApiKey').value.trim(),
    llmModel: resolvedModel(),
    targetLang: document.getElementById('targetLang').value,
    systemPrompt: document.getElementById('systemPrompt').value.trim(),
  };
  if (!config.llmApiKey || !config.llmBaseURL || !config.llmModel) {
    alert('Điền đầy đủ thông tin LLM trước đã nhé (Base URL, API key, Model). OpenSubtitles.com API key là tùy chọn.');
    return;
  }
  const segment = toBase64Url(JSON.stringify(config));
  const url = BASE_URL + '/' + segment + '/manifest.json';
  document.getElementById('manifestUrl').textContent = url;
  document.getElementById('result').style.display = 'block';
}

function copyUrl() {
  const url = document.getElementById('manifestUrl').textContent;
  navigator.clipboard.writeText(url).then(() => alert('Đã copy! Mở Nuvio → Addons → Add by URL và dán vào.'));
}
</script>
</body>
</html>`;
}

// --- Subtitles handler ---------------------------------------------------
//
// IMPORTANT: this responds immediately, with no network calls at all. Nuvio
// (like Stremio) fetches the subtitle *list* for every title as soon as it's
// opened, on a tight budget, and silently drops addons that are slow to
// answer — that's why the addon could translate fine but never show up in
// the picker. The actual translation work (search OpenSubtitles, call the
// LLM) is deferred to the moment the user picks this subtitle track and the
// player requests the .srt file itself — see ensureTranslated()/serveFile().

function fileUrlFor(baseUrl, segment, type, videoId) {
  const seg = segment || '_'; // '_' is a placeholder meaning "no config segment"
  return `${baseUrl}/files/${seg}/${type}/${encodeURIComponent(videoId)}.srt`;
}

function handleSubtitles(config, type, videoId, baseUrl, segment) {
  if (!config.llmApiKey || !config.llmBaseURL || !config.llmModel) {
    return { subtitles: [] };
  }
  const key = cacheKeyFor({
    videoId,
    type,
    targetLang: config.targetLang,
    sourceLang: config.sourceLang,
    model: config.llmModel,
    baseURL: config.llmBaseURL,
    systemPrompt: config.systemPrompt,
    format: 'srt',
  });
  return {
    subtitles: [
      {
        id: `subtrans-${key}`,
        url: fileUrlFor(baseUrl, segment, type, videoId),
        lang: config.targetLang,
      },
    ],
  };
}

// --- Translate-on-demand + static file serving ---------------------------

async function ensureTranslated(config, videoId, type) {
  const key = cacheKeyFor({
    videoId,
    type,
    targetLang: config.targetLang,
    sourceLang: config.sourceLang,
    model: config.llmModel,
    baseURL: config.llmBaseURL,
    systemPrompt: config.systemPrompt,
    format: 'srt',
  });

  const cached = readCache(key);
  if (cached !== null) return cached;

  if (inFlight.has(key)) return inFlight.get(key);

  const job = (async () => {
    const source = await fetchSourceSubtitle({
      apiKey: config.osApiKey,
      videoId,
      type,
      sourceLang: config.sourceLang || 'en',
    });
    if (!source) return null;

    const parsed = parseSubtitle(source.text, undefined);
    const texts = extractCueTexts(parsed);

    const translation = await translateTextsDetailed(texts, {
      apiKey: config.llmApiKey,
      baseURL: config.llmBaseURL,
      model: config.llmModel,
      targetLang: languageName(config.targetLang),
      sourceLang: languageName(config.sourceLang || 'en'),
      systemPrompt: config.systemPrompt,
      batchSize: config.batchSize,
      contextLines: config.contextLines,
      concurrency: config.concurrency,
    });

    const srtCues = toSrtCues(parsed).map((c, i) => ({ ...c, lines: String(translation.texts[i] ?? '').split('\n') }));
    const content = stringifySRT(srtCues);

    if (translation.failedBatches === 0) {
      writeCache(key, content);
      console.log(`Translation OK: ${videoId} | ${config.llmModel} | ${translation.successfulBatches}/${translation.totalBatches} batches | cached`);
    } else {
      const details = translation.errors.slice(0, 3).join(' | ');
      console.warn(`Translation incomplete: ${videoId} | ${config.llmModel} | ${translation.successfulBatches}/${translation.totalBatches} batches succeeded | NOT cached${details ? ` | ${details}` : ''}`);
    }
    return content;
  })();

  inFlight.set(key, job);
  try {
    return await job;
  } finally {
    inFlight.delete(key);
  }
}

async function serveFile(res, config, type, videoId) {
  let content;
  try {
    content = await ensureTranslated(config, videoId, type);
  } catch (err) {
    console.error('Translation failed:', err);
    return sendText(res, 500, `Translation failed: ${err && err.message || err}`, 'text/plain; charset=utf-8');
  }
  if (content === null) {
    return sendText(res, 404, 'No source subtitle found for this title.', 'text/plain; charset=utf-8');
  }
  res.writeHead(200, {
    'Content-Type': 'application/x-subrip; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache', // content is identical per key, but served fresh in case of a soft-fail retry
  });
  res.end(content);
}

// --- Router ---------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://placeholder');
    const parts = u.pathname.split('/').filter(Boolean);
    const baseUrl = getBaseUrl(req);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': '*',
      });
      return res.end();
    }

    if (parts.length === 0) {
      res.writeHead(302, { Location: '/configure' });
      return res.end();
    }

    // Configure page: support both /configure and /:config/configure so
    // Nuvio can reopen the settings for an already-installed configured URL.
    if (parts[0] === 'configure' && parts.length === 1) {
      return sendText(res, 200, configurePage(baseUrl, resolveConfig('')));
    }
    if (parts.length === 2 && parts[1] === 'configure') {
      return sendText(res, 200, configurePage(baseUrl, resolveConfig(parts[0])));
    }

    // files: /files/:segment/:type/:videoId.srt  (segment is "_" when unconfigured)
    if (parts[0] === 'files' && parts[1] && parts[2] && parts[3]) {
      const segment = parts[1] === '_' ? '' : parts[1];
      const config = resolveConfig(segment);
      const type = parts[2];
      const videoId = decodeURIComponent(parts[3].replace(/\.srt$/, ''));
      return serveFile(res, config, type, videoId);
    }

    // manifest.json, either unconfigured (env defaults) or /:config/manifest.json
    if (parts[0] === 'manifest.json' || (parts[1] === 'manifest.json' && parts.length === 2)) {
      const segment = parts[0] === 'manifest.json' ? '' : parts[0];
      const config = resolveConfig(segment);
      return sendJSON(res, 200, buildManifest(config, baseUrl));
    }

    // subtitles: /subtitles/:type/:id.json  OR  /:config/subtitles/:type/:id.json
    let segment = '';
    let rest = parts;
    if (parts[0] !== 'subtitles') {
      segment = parts[0];
      rest = parts.slice(1);
    }
    if (rest[0] === 'subtitles' && rest[1] && rest[2]) {
      const config = resolveConfig(segment);
      const type = rest[1];
      const idFile = decodeURIComponent(rest[2]);
      const videoId = idFile.replace(/\.json$/, '');
      const result = handleSubtitles(config, type, videoId, baseUrl, segment);
      return sendJSON(res, 200, result);
    }

    sendText(res, 404, 'Not found');
  } catch (err) {
    console.error(err);
    sendJSON(res, 500, { error: String(err && err.message || err) });
  }
});

server.listen(PORT, () => {
  console.log(`Subtitle Translator addon listening on port ${PORT}`);
  console.log(`Configure page: http://localhost:${PORT}/configure`);
});

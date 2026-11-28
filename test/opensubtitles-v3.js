const assert = require('assert');
const { fetchSourceSubtitle, normalizeLanguage } = require('../lib/opensubtitles');

const originalFetch = global.fetch;
const subtitle = '1\n00:00:01,000 --> 00:00:02,000\nHello world\n';

function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => value, text: async () => JSON.stringify(value) };
}
function textResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, arrayBuffer: async () => Buffer.from(value), text: async () => value };
}

(async () => {
  try {
    assert.strictEqual(normalizeLanguage('eng'), 'en');
    assert.strictEqual(normalizeLanguage('vie'), 'vi');

    // V3 match should be used first and must not require an API key.
    let calls = [];
    global.fetch = async (url) => {
      calls.push(String(url));
      if (String(url).includes('/subtitles/movie/tt1234567.json')) {
        return jsonResponse({ subtitles: [{ lang: 'eng', url: 'https://cdn.example/sub.srt', subtitleFileName: 'sub.srt' }] });
      }
      if (String(url) === 'https://cdn.example/sub.srt') return textResponse(subtitle);
      throw new Error('Unexpected URL: ' + url);
    };
    const fromV3 = await fetchSourceSubtitle({ videoId: 'tt1234567', type: 'movie', sourceLang: 'en' });
    assert.strictEqual(fromV3.provider, 'opensubtitles-v3');
    assert.strictEqual(fromV3.text, subtitle);
    assert.strictEqual(calls.length, 2, 'V3 match should avoid API fallback');

    // If V3 has no matching result, fall back to OpenSubtitles.com API.
    calls = [];
    global.fetch = async (url, options = {}) => {
      calls.push(String(url));
      const u = String(url);
      if (u.includes('/subtitles/movie/tt1234567.json')) return jsonResponse({ subtitles: [] });
      if (u.includes('/api/v1/subtitles?')) {
        return jsonResponse({ data: [{ attributes: { files: [{ file_id: 42, file_name: 'fallback.srt' }], release: 'test release', download_count: 100 } }] });
      }
      if (u.endsWith('/api/v1/download')) return jsonResponse({ link: 'https://cdn.example/fallback.srt', file_name: 'fallback.srt' });
      if (u === 'https://cdn.example/fallback.srt') return textResponse(subtitle);
      throw new Error('Unexpected URL: ' + u);
    };
    const fallback = await fetchSourceSubtitle({ apiKey: 'test-key', videoId: 'tt1234567', type: 'movie', sourceLang: 'en' });
    assert.strictEqual(fallback.provider, 'opensubtitles-api');
    assert.strictEqual(fallback.fileName, 'fallback.srt');
    assert.ok(calls.some((url) => url.includes('/api/v1/subtitles?')));
    console.log('OpenSubtitles V3 preference and OpenSubtitles.com fallback: OK');
  } finally {
    global.fetch = originalFetch;
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

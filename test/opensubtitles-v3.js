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
    assert.strictEqual(normalizeLanguage('pt-br'), 'pt');
    assert.strictEqual(normalizeLanguage('pob'), 'pt');
    assert.strictEqual(normalizeLanguage('zht'), 'zh');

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
    // A failed first V3 file should allow trying the next matching file.
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/subtitles/series/tt1234567%3A1%3A2.json')) {
        return jsonResponse({ subtitles: [
          { lang: 'eng', url: 'https://cdn.example/broken.srt' },
          { lang: 'eng', url: 'https://cdn.example/good.srt', subtitleFileName: 'good.srt' },
        ] });
      }
      if (u.endsWith('/broken.srt')) return textResponse('', 503);
      if (u.endsWith('/good.srt')) return textResponse(subtitle);
      throw new Error('Unexpected URL: ' + u);
    };
    const series = await fetchSourceSubtitle({ videoId: 'tt1234567:1:2', type: 'series', sourceLang: 'en' });
    assert.strictEqual(series.provider, 'opensubtitles-v3');
    assert.strictEqual(series.fileName, 'good.srt');

    // A V3 miss without an API key is a normal no-subtitle result.
    global.fetch = async () => jsonResponse({ subtitles: [] });
    const noMatch = await fetchSourceSubtitle({ videoId: 'tt1234567', type: 'movie', sourceLang: 'en' });
    assert.strictEqual(noMatch, null);

    console.log('OpenSubtitles V3 preference, language mapping, candidate retry, and API fallback: OK');
  } finally {
    global.fetch = originalFetch;
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

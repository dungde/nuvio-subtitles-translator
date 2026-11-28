// Verifies the fix: /subtitles/... responds instantly (no network calls),
// and the actual translation only happens when /files/... is fetched.

const assert = require('assert');
const http = require('http');

const PORT = 7733;
process.env.PORT = String(PORT);
process.env.PUBLIC_URL = `http://localhost:${PORT}`;

// Monkey-patch global fetch BEFORE requiring server.js, to simulate both the
// OpenSubtitles V3 search and the LLM endpoint without any real network.
const originalFetch = global.fetch;
let v3Calls = 0;
let llmCalls = 0;
global.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('opensubtitles-v3.strem.io')) {
    v3Calls++;
    return {
      ok: true,
      status: 200,
      json: async () => [
        {
          lang: 'eng',
          url: 'http://fake-subtitle-host.test/sub.srt',
        },
      ],
    };
  }
  if (u.includes('fake-subtitle-host.test')) {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nHello there.\n';
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(srt, 'utf-8') };
  }
  if (u.includes('example.test')) {
    llmCalls++;
    const body = JSON.parse(opts.body);
    const userMsg = body.messages.find((m) => m.role === 'user').content;
    const lines = userMsg.split('\n').filter((l) => /^\d+:/.test(l));
    const translated = lines.map((l) => {
      const m = /^(\d+):\s*(.*)$/.exec(l);
      return `${m[1]}: [VI] ${m[2]}`;
    });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: translated.join('\n') } }] }) };
  }
  throw new Error('Unexpected fetch to ' + u);
};

require('../server.js');

function get(path) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    http
      .get(`http://localhost:${PORT}${path}`, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data, ms: Date.now() - start }));
      })
      .on('error', reject);
  });
}

(async () => {
  const { encodeConfig } = require('../lib/config');
  const segment = encodeConfig({
    llmBaseURL: 'https://example.test/v1',
    llmApiKey: 'fake',
    llmModel: 'fake-model',
    targetLang: 'vi',
    sourceLang: 'en',
  });

  // 1) Subtitle list must respond fast and WITHOUT calling OpenSubtitles or the LLM.
  const listRes = await get(`/${segment}/subtitles/movie/tt0133093.json`);
  assert.strictEqual(listRes.status, 200);
  const listJson = JSON.parse(listRes.body);
  assert.strictEqual(listJson.subtitles.length, 1, 'should instantly offer a subtitle track');
  assert.ok(listJson.subtitles[0].url.endsWith('.srt'), 'url should point at the .srt file endpoint');
  assert.strictEqual(v3Calls, 0, 'listing subtitles must not call OpenSubtitles');
  assert.strictEqual(llmCalls, 0, 'listing subtitles must not call the LLM');
  assert.ok(listRes.ms < 200, `subtitle list should be near-instant, took ${listRes.ms}ms`);
  console.log(`Subtitle list responded in ${listRes.ms}ms with no network calls: OK`);

  // 2) Fetching the actual file triggers search + translation (on demand).
  const fileUrl = new URL(listJson.subtitles[0].url).pathname;
  const fileRes = await get(fileUrl);
  assert.strictEqual(fileRes.status, 200);
  assert.ok(fileRes.body.includes('[VI] Hello there.'), 'file should contain the translated line');
  assert.strictEqual(v3Calls, 1, 'fetching the file should trigger exactly one OpenSubtitles search');
  assert.strictEqual(llmCalls, 1, 'fetching the file should trigger exactly one LLM batch call');
  console.log('First file fetch triggers translation on demand: OK');

  // 3) A second fetch of the same file should be served from cache (no new calls).
  const fileRes2 = await get(fileUrl);
  assert.strictEqual(fileRes2.status, 200);
  assert.strictEqual(v3Calls, 1, 'second fetch should be served from cache, not re-search');
  assert.strictEqual(llmCalls, 1, 'second fetch should be served from cache, not re-translate');
  console.log('Second file fetch served from cache: OK');

  global.fetch = originalFetch;
  console.log('\nLazy-translate end-to-end test passed.');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

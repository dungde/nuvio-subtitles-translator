// End-to-end: simulate the exact scenario the user reported — many
// different episodes requested almost at the same time — and confirm
// (a) the global concurrency cap actually limits simultaneous LLM/search
// calls, (b) every episode that genuinely has a source subtitle still
// gets translated successfully (no spurious 404s from burst load), and
// (c) one episode with no source subtitle (a real, legitimate 404) does
// not affect any other concurrently-queued episode.

const assert = require('assert');
const http = require('http');

const PORT = 7744;
process.env.PORT = String(PORT);
process.env.PUBLIC_URL = `http://localhost:${PORT}`;
process.env.TRANSLATE_CONCURRENCY = '2';

let activeSearches = 0;
let maxActiveSearches = 0;
let totalSearches = 0;

const originalFetch = global.fetch;
global.fetch = async (url, opts) => {
  const u = String(url);

  if (u.includes('opensubtitles-v3.strem.io')) {
    activeSearches++;
    maxActiveSearches = Math.max(maxActiveSearches, activeSearches);
    totalSearches++;
    await new Promise((r) => setTimeout(r, 30)); // simulate network latency
    activeSearches--;

    // Episode "tt9999999:1:13" has no subtitle anywhere (legitimate 404 case).
    if (u.includes('tt9999999%3A1%3A13')) {
      return { ok: true, status: 200, json: async () => [] };
    }
    return {
      ok: true,
      status: 200,
      json: async () => [{ lang: 'eng', url: 'http://fake-subtitle-host.test/sub.srt' }],
    };
  }

  if (u.startsWith('http://fake-subtitle-host.test/')) {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nHello there.\n';
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(srt, 'utf-8') };
  }

  if (u.includes('example.test')) {
    const body = JSON.parse(opts.body);
    const userMsg = body.messages.find((m) => m.role === 'user').content;
    const lines = userMsg.split('\n').filter((l) => /^\d+:/.test(l));
    const translated = lines.map((l) => {
      const m = /^(\d+):\s*(.*)$/.exec(l);
      return `${m[1]}: [VI] ${m[2]}`;
    });
    await new Promise((r) => setTimeout(r, 10));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: translated.join('\n') } }] }) };
  }
  throw new Error('Unexpected fetch to ' + u);
};

require('../server.js');

function get(path) {
  return new Promise((resolve, reject) => {
    http
      .get(`http://localhost:${PORT}${path}`, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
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

  // 10 different episodes of the same show, requested "almost simultaneously",
  // plus one episode (ep 13) that genuinely has no subtitle anywhere.
  const episodeIds = Array.from({ length: 10 }, (_, i) => `tt1234567:1:${i + 1}`).concat(['tt9999999:1:13']);

  const listResponses = await Promise.all(
    episodeIds.map((id) => get(`/${segment}/subtitles/series/${encodeURIComponent(id)}.json`))
  );
  listResponses.forEach((r, i) => {
    assert.strictEqual(r.status, 200);
    const json = JSON.parse(r.body);
    assert.strictEqual(json.subtitles.length, 1, `episode ${episodeIds[i]} should be offered instantly`);
  });
  console.log(`All ${episodeIds.length} subtitle lists returned instantly: OK`);

  const fileUrls = listResponses.map((r) => new URL(JSON.parse(r.body).subtitles[0].url).pathname);

  // Fire all file fetches "at once" (this is the actual translation trigger).
  const fileResults = await Promise.all(fileUrls.map((u) => get(u)));

  fileResults.forEach((r, i) => {
    const id = episodeIds[i];
    if (id === 'tt9999999:1:13') {
      assert.strictEqual(r.status, 404, 'the one episode with no real subtitle should legitimately 404');
    } else {
      assert.strictEqual(r.status, 200, `episode ${id} should translate successfully, got ${r.status}: ${r.body}`);
      assert.ok(r.body.includes('[VI] Hello there.'), `episode ${id} should contain translated text`);
    }
  });
  console.log('9 real episodes all translated successfully; the 1 genuinely-missing episode got a clean 404 (not caused by burst load): OK');

  assert.ok(
    maxActiveSearches <= parseInt(process.env.TRANSLATE_CONCURRENCY, 10),
    `concurrent OpenSubtitles searches should never exceed TRANSLATE_CONCURRENCY=${process.env.TRANSLATE_CONCURRENCY}, saw ${maxActiveSearches}`
  );
  assert.strictEqual(totalSearches, episodeIds.length, 'every distinct episode should search exactly once');
  console.log(`FIFO limiter held the cap under full burst load (max concurrent searches: ${maxActiveSearches}): OK`);

  global.fetch = originalFetch;
  console.log('\nConcurrent-episodes end-to-end test passed.');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

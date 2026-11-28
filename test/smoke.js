// Quick offline smoke test for the pure logic (no network calls):
// SRT/VTT parsing round-trip, cue text extraction, and the numbered-response
// parser used by the translator.

const assert = require('assert');
const { parseSubtitle, stringifySubtitle, extractCueTexts, parseSRT, stringifySRT, parseVTT, stringifyVTT } = require('../lib/srt');

const sampleSRT = `1
00:00:01,000 --> 00:00:03,500
Hello there.
General Kenobi.

2
00:00:04,200 --> 00:00:06,000
You are a bold one.
`;

const parsed = parseSubtitle(sampleSRT, 'srt');
assert.strictEqual(parsed.cues.length, 2, 'should parse 2 SRT cues');
assert.strictEqual(parsed.cues[0].start, '00:00:01,000');
assert.strictEqual(parsed.cues[0].lines.join('\n'), 'Hello there.\nGeneral Kenobi.');

const texts = extractCueTexts(parsed);
assert.deepStrictEqual(texts, ['Hello there.\nGeneral Kenobi.', 'You are a bold one.']);

const roundTrip = stringifySubtitle(parsed);
assert.ok(roundTrip.includes('00:00:01,000 --> 00:00:03,500'), 'round-trip keeps timecodes');
console.log('SRT parse/round-trip: OK');

const sampleVTT = `WEBVTT

NOTE this is a comment

1
00:00:01.000 --> 00:00:03.500 align:start
<c.yellow>Hello there.</c>

2
00:00:04.200 --> 00:00:06.000
You are a bold one.
`;

const parsedVtt = parseSubtitle(sampleVTT, 'vtt');
assert.strictEqual(parsedVtt.cues.length, 2, 'should parse 2 VTT cues');
assert.strictEqual(parsedVtt.header.length, 1, 'should keep the NOTE block as header');
assert.strictEqual(parsedVtt.cues[0].settings, 'align:start');
const vttTexts = extractCueTexts(parsedVtt);
assert.strictEqual(vttTexts[0], 'Hello there.', 'inline <c> tags stripped');
const vttRoundTrip = stringifySubtitle(parsedVtt);
assert.ok(vttRoundTrip.startsWith('WEBVTT'));
assert.ok(vttRoundTrip.includes('NOTE this is a comment'));
console.log('VTT parse/round-trip: OK');

// --- translator's numbered-response parser (private, re-require module internals via a tiny re-impl check) ---
const { PROVIDERS } = require('../lib/config');
const gemini = PROVIDERS.find((provider) => provider.name.startsWith('Google Gemini'));
assert.ok(gemini, 'Gemini provider should be available');
assert.strictEqual(gemini.baseURL, 'https://generativelanguage.googleapis.com/v1beta/openai');
for (const model of ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']) {
  assert.ok(gemini.models.includes(model), `Gemini model suggestion should include ${model}`);
}
console.log('Gemini provider URL and current model suggestions: OK');

const { translateTexts } = require('../lib/translator');

(async () => {
  // Monkey-patch global fetch to simulate an OpenAI-compatible endpoint that
  // echoes back a fixed, correctly-numbered translation so we can verify the
  // batching/reassembly logic end-to-end without any network access.
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const userMsg = body.messages.find((m) => m.role === 'user').content;
    const lines = userMsg.split('\n').filter((l) => /^\d+:/.test(l));
    const translated = lines.map((l) => {
      const m = /^(\d+):\s*(.*)$/.exec(l);
      return `${m[1]}: [VI] ${m[2]}`;
    });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: translated.join('\n') } }] }),
    };
  };

  const result = await translateTexts(['Hello there.', '', 'General Kenobi.'], {
    apiKey: 'fake',
    baseURL: 'https://example.test/v1',
    model: 'fake-model',
    targetLang: 'Vietnamese',
    sourceLang: 'English',
  });

  assert.strictEqual(result[0], '[VI] Hello there.');
  assert.strictEqual(result[1], '', 'blank cue stays blank, never sent to the LLM');
  assert.strictEqual(result[2], '[VI] General Kenobi.');
  console.log('translateTexts batching/reassembly: OK');

  // Soft-fail path: endpoint returns garbage -> original text preserved.
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: 'not a numbered response at all' } }] }),
  });
  const result2 = await translateTexts(['Line A', 'Line B'], {
    apiKey: 'fake',
    baseURL: 'https://example.test/v1',
    model: 'fake-model',
    targetLang: 'Vietnamese',
  });
  assert.strictEqual(result2[0], 'Line A', 'soft-fail falls back to source text');
  assert.strictEqual(result2[1], 'Line B');
  console.log('translateTexts soft-fail fallback: OK');

  global.fetch = originalFetch;
  console.log('\nAll smoke tests passed.');
})();

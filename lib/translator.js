// Generic LLM subtitle translator.
//
// Works against any OpenAI-chat-completions-compatible endpoint: OpenAI,
// DeepSeek, Moonshot/Kimi, OpenRouter, Groq, SiliconFlow, Google's OpenAI-
// compatible Gemini endpoint, a local Ollama/LM Studio server, etc. The
// user supplies baseURL + apiKey + model on the addon's configure page, so
// no provider-specific code is needed here.
//
// Strategy (mirrors how subtitle-translator keeps timing safe): only cue
// *text* ever reaches the model. Lines go out numbered ("3: Hello there"),
// come back numbered the same way, and are mapped back to their cue index.
// A batch that fails to parse, or comes back with a different line count,
// soft-fails: those cues simply keep their original (untranslated) text
// rather than corrupting the file.

const DEFAULT_BATCH_SIZE = 30;
const DEFAULT_CONTEXT_LINES = 10;
const DEFAULT_CONCURRENCY = 3;
const MAX_RETRIES = 2;

function chunk(array, size) {
  const out = [];
  for (let i = 0; i < array.length; i += size) out.push(array.slice(i, i + size));
  return out;
}

function buildPrompt({ batch, contextPairs, targetLang, sourceLang, systemPrompt }) {
  const numbered = batch.map((t, i) => `${i + 1}: ${t.replace(/\n/g, ' / ')}`).join('\n');
  const contextBlock =
    contextPairs && contextPairs.length
      ? `Context from the preceding lines, already translated (for tone/terminology consistency only — do not re-translate or repeat these):\n${contextPairs
          .map((p) => `- ${p.src} => ${p.tgt}`)
          .join('\n')}\n\n`
      : '';

  const system = [
    `You translate subtitle dialogue from ${sourceLang === 'auto' ? 'the source language' : sourceLang} into ${targetLang}.`,
    'Translate naturally, keep each numbered line as its own output line, and NEVER merge, split, add, or remove lines — the output must have exactly as many numbered lines as the input.',
    'Keep the same "N: " numbering prefix on every output line. Do not add explanations, notes, or extra text outside the numbered lines.',
    'If a line is already in the target language, or is just a sound effect / name, return it unchanged on its own numbered line.',
    systemPrompt ? `Additional style/glossary instructions from the user:\n${systemPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const user = `${contextBlock}Translate these ${batch.length} lines:\n${numbered}`;
  return { system, user };
}

function parseNumberedResponse(content, expectedCount) {
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const result = new Array(expectedCount).fill(null);
  let matched = 0;
  for (const line of lines) {
    const m = /^(\d+)\s*[:.]\s?(.*)$/.exec(line);
    if (!m) continue;
    const idx = parseInt(m[1], 10) - 1;
    if (idx >= 0 && idx < expectedCount) {
      result[idx] = m[2].replace(/ \/ /g, '\n');
      matched++;
    }
  }
  // Require most lines to have parsed; otherwise treat the whole batch as a
  // soft failure so we don't ship a half-shuffled result.
  if (matched < expectedCount * 0.6) return null;
  return result;
}

async function callChatCompletion({ baseURL, apiKey, model, system, user, temperature }) {
  const url = `${baseURL.replace(/\/+$/, '')}/chat/completions`;
  let lastErr;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: temperature ?? 0.3,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`LLM endpoint returned HTTP ${res.status}`);
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      const json = await res.json();
      if (!res.ok) {
        const error = new Error(json?.error?.message || `LLM endpoint returned HTTP ${res.status}`);
        // Do not waste retries on permanent client errors (bad key/model/request).
        error.retryable = res.status === 429 || res.status >= 500;
        throw error;
      }
      const content = json?.choices?.[0]?.message?.content;
      if (!content) throw new Error('LLM response had no message content');
      return content;
    } catch (err) {
      lastErr = err;
      if (attempt === MAX_RETRIES || (err && err.retryable === false)) break;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function runner() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, runner);
  await Promise.all(runners);
  return results;
}

/**
 * Translates an array of cue texts (empty strings allowed for blank cues).
 * Returns an array of the same length; entries that could not be translated
 * fall back to the original source text (soft-fail — never null/undefined,
 * so the subtitle file always stays complete).
 */
async function translateTextsDetailed(texts, config) {
  const {
    apiKey, baseURL, model, targetLang, sourceLang = 'auto', systemPrompt = '',
    temperature, batchSize = DEFAULT_BATCH_SIZE, contextLines = DEFAULT_CONTEXT_LINES,
    concurrency = DEFAULT_CONCURRENCY,
  } = config;

  if (!apiKey) throw new Error('Missing LLM API key.');
  if (!baseURL) throw new Error('Missing LLM base URL.');
  if (!model) throw new Error('Missing LLM model name.');

  const nonEmptyIndexes = [];
  const toTranslate = [];
  texts.forEach((t, i) => {
    if (t && t.trim()) {
      nonEmptyIndexes.push(i);
      toTranslate.push(t);
    }
  });

  const batches = chunk(toTranslate, batchSize);
  const translatedFlat = new Array(toTranslate.length).fill(null);
  const batchResults = new Array(batches.length);

  await runPool(batches, concurrency, async (batch, batchNum) => {
    let contextPairs = [];
    if (contextLines > 0 && batchNum > 0) {
      const prevBatch = batches[batchNum - 1];
      const prevStart = batches.slice(0, batchNum - 1).reduce((n, b) => n + b.length, 0);
      const tailCount = Math.min(contextLines, prevBatch.length);
      for (let k = prevBatch.length - tailCount; k < prevBatch.length; k++) {
        const tgt = translatedFlat[prevStart + k];
        if (tgt) contextPairs.push({ src: prevBatch[k], tgt });
      }
    }

    const { system, user } = buildPrompt({ batch, contextPairs, targetLang, sourceLang, systemPrompt });
    let parsed = null;
    let error = null;
    try {
      const content = await callChatCompletion({ baseURL, apiKey, model, system, user, temperature });
      parsed = parseNumberedResponse(content, batch.length);
      if (!parsed || parsed.some((line) => line === null || line === undefined || line === '')) {
        error = 'LLM response could not be parsed completely';
        parsed = null;
      }
    } catch (err) {
      error = err && err.message ? err.message : String(err);
    }

    const flatStart = batches.slice(0, batchNum).reduce((n, b) => n + b.length, 0);
    for (let k = 0; k < batch.length; k++) {
      translatedFlat[flatStart + k] = parsed ? parsed[k] : batch[k];
    }
    batchResults[batchNum] = { success: !!parsed, error };
  });

  const result = texts.slice();
  nonEmptyIndexes.forEach((origIdx, k) => { result[origIdx] = translatedFlat[k]; });
  const failedBatches = batchResults.filter((item) => !item.success);
  return {
    texts: result,
    totalBatches: batches.length,
    successfulBatches: batches.length - failedBatches.length,
    failedBatches: failedBatches.length,
    errors: failedBatches.map((item) => item.error).filter(Boolean),
  };
}

async function translateTexts(texts, config) {
  const result = await translateTextsDetailed(texts, config);
  return result.texts;
}

module.exports = { translateTexts, translateTextsDetailed };

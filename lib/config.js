// Per-install configuration, carried in the URL as a base64url-encoded JSON
// blob (the same pattern Stremio addons use), so one VPS can serve several
// people with their own API keys, model choice, and target language.

const LANGUAGES = [
  { code: 'vi', name: 'Vietnamese' },
  { code: 'en', name: 'English' },
  { code: 'zh-cn', name: 'Chinese (Simplified)' },
  { code: 'zh-tw', name: 'Chinese (Traditional)' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'th', name: 'Thai' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt-br', name: 'Portuguese (Brazil)' },
  { code: 'ru', name: 'Russian' },
  { code: 'it', name: 'Italian' },
  { code: 'id', name: 'Indonesian' },
  { code: 'hi', name: 'Hindi' },
  { code: 'ar', name: 'Arabic' },
];

const DEFAULTS = {
  osApiKey: process.env.OS_API_KEY || '',
  sourceLang: process.env.SOURCE_LANG || 'en',
  targetLang: process.env.TARGET_LANG || 'vi',
  llmBaseURL: process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1',
  llmApiKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || 'deepseek-chat',
  systemPrompt: process.env.LLM_SYSTEM_PROMPT || '',
  batchSize: parseInt(process.env.BATCH_SIZE || '30', 10),
  contextLines: parseInt(process.env.CONTEXT_LINES || '10', 10),
  concurrency: parseInt(process.env.CONCURRENCY || '3', 10),
};

function encodeConfig(config) {
  const json = JSON.stringify(config);
  return Buffer.from(json, 'utf-8').toString('base64url');
}

function decodeConfig(segment) {
  if (!segment) return {};
  try {
    const json = Buffer.from(segment, 'base64url').toString('utf-8');
    return JSON.parse(json);
  } catch {
    return {};
  }
}

/** Merges (env defaults) <- (URL-provided config), URL config wins per-key. */
function resolveConfig(segment) {
  const fromUrl = decodeConfig(segment);
  return { ...DEFAULTS, ...fromUrl };
}

function languageName(code) {
  const hit = LANGUAGES.find((l) => l.code === code);
  return hit ? hit.name : code;
}

module.exports = { LANGUAGES, DEFAULTS, encodeConfig, decodeConfig, resolveConfig, languageName };

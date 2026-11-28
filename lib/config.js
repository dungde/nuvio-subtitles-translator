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

// Known OpenAI-compatible providers, so the configure page can offer a
// dropdown instead of asking people to hand-type a base URL + model name.
// Each provider's `models` list is a starting point, not exhaustive — the
// configure page always offers a "Khác / nhập thủ công" (custom) option
// alongside these, both at the provider level and the model level, so any
// endpoint or model not listed here still works.
const PROVIDERS = [
  {
    // deepseek-chat / deepseek-reasoner were retired 2026-07-24; current
    // production model ids per DeepSeek's own changelog (checked 2026-11).
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    // Current GPT family per OpenAI's models page (checked 2026-11).
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  },
  {
    // Current Gemini family per Google's models page (checked 2026-11).
    // flash-lite variants are the cheapest/fastest, recommended for bulk
    // subtitle translation.
    name: 'Google Gemini (OpenAI-compatible)',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
  },
  {
    name: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    models: [
      'deepseek/deepseek-chat',
      'openai/gpt-4o-mini',
      'google/gemini-2.5-flash',
      'meta-llama/llama-3.3-70b-instruct',
    ],
  },
  {
    name: 'Groq',
    baseURL: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
  },
  {
    name: 'Moonshot (Kimi)',
    baseURL: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
  },
  {
    name: 'Mistral',
    baseURL: 'https://api.mistral.ai/v1',
    models: ['mistral-large-latest', 'mistral-small-latest'],
  },
  {
    // Current flagship per xAI's models page (checked 2026-11).
    name: 'xAI (Grok)',
    baseURL: 'https://api.x.ai/v1',
    models: ['grok-4.7'],
  },
  {
    name: 'SiliconFlow',
    baseURL: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
  },
  {
    name: 'Ollama / LM Studio (tự host)',
    baseURL: 'http://localhost:11434/v1',
    models: ['qwen2.5', 'llama3.1', 'gemma2'],
  },
  {
    name: 'Khác (nhập thủ công)',
    baseURL: '',
    models: [],
  },
];

const DEFAULTS = {
  osApiKey: process.env.OS_API_KEY || '',
  sourceLang: process.env.SOURCE_LANG || 'en',
  targetLang: process.env.TARGET_LANG || 'vi',
  llmBaseURL: process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1',
  llmApiKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || 'deepseek-flash',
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

module.exports = { LANGUAGES, PROVIDERS, DEFAULTS, encodeConfig, decodeConfig, resolveConfig, languageName };

// Thin client for the OpenSubtitles REST API (api.opensubtitles.com, v1).
// Docs: https://opensubtitles.stoplight.io/docs/opensubtitles-api
//
// Needs the user's own free OpenSubtitles API key (Settings -> Consumers,
// after creating a free account at opensubtitles.com). Passed in per-request
// via the addon's own config, not as a server-wide secret.

const OS_BASE = 'https://api.opensubtitles.com/api/v1';
const USER_AGENT = 'nuvio-subtitle-translator v1.0.0';

/**
 * Splits a Stremio/Nuvio video id into its parts.
 * Movies look like "tt1234567".
 * Series episodes look like "tt1234567:1:2" (imdb : season : episode).
 */
function parseVideoId(id) {
  const parts = String(id).split(':');
  const imdbId = parts[0].replace(/^tt/i, '');
  const season = parts[1] ? parseInt(parts[1], 10) : undefined;
  const episode = parts[2] ? parseInt(parts[2], 10) : undefined;
  return { imdbId, season, episode };
}

async function osFetch(path, { apiKey, method = 'GET', body } = {}) {
  if (!apiKey) {
    throw new Error('Missing OpenSubtitles API key. Set one on the addon configure page.');
  }
  const res = await fetch(`${OS_BASE}${path}`, {
    method,
    headers: {
      'Api-Key': apiKey,
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`OpenSubtitles returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const msg = json?.message || json?.errors?.join(', ') || `HTTP ${res.status}`;
    throw new Error(`OpenSubtitles error: ${msg}`);
  }
  return json;
}

/**
 * Searches for a subtitle and returns the best match's metadata, or null.
 * `sourceLang` is an OpenSubtitles language code, e.g. "en".
 */
async function searchBest({ apiKey, videoId, type, sourceLang = 'en' }) {
  const { imdbId, season, episode } = parseVideoId(videoId);
  const params = new URLSearchParams({
    imdb_id: imdbId,
    languages: sourceLang,
    order_by: 'download_count',
    order_direction: 'desc',
  });
  if (type === 'series' && season && episode) {
    params.set('season_number', String(season));
    params.set('episode_number', String(episode));
  }
  const json = await osFetch(`/subtitles?${params.toString()}`, { apiKey });
  const candidates = Array.isArray(json.data) ? json.data : [];
  if (candidates.length === 0) return null;

  // Prefer non-hearing-impaired, non-machine-translated, most downloaded.
  const scored = candidates
    .filter((c) => c.attributes?.files?.length > 0)
    .sort((a, b) => {
      const pa = a.attributes || {};
      const pb = b.attributes || {};
      const penalty = (a) => (a.hearing_impaired ? 1 : 0) + (a.machine_translated ? 1 : 0) + (a.ai_translated ? 1 : 0);
      const diff = penalty(pa) - penalty(pb);
      if (diff !== 0) return diff;
      return (pb.download_count || 0) - (pa.download_count || 0);
    });

  const best = scored[0];
  if (!best) return null;
  const file = best.attributes.files[0];
  return {
    fileId: file.file_id,
    fileName: file.file_name,
    releaseName: best.attributes.release,
  };
}

/**
 * Resolves a file_id to a temporary download URL, then fetches the raw
 * subtitle text.
 */
async function downloadSubtitle({ apiKey, fileId }) {
  const json = await osFetch('/download', {
    apiKey,
    method: 'POST',
    body: { file_id: fileId },
  });
  if (!json.link) throw new Error('OpenSubtitles did not return a download link (daily quota may be exhausted).');
  const res = await fetch(json.link, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`Failed to download subtitle file (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { text: buf.toString('utf-8'), fileName: json.file_name || 'subtitle.srt' };
}


const V3_BASE = 'https://opensubtitles-v3.strem.io/subtitles';
const V3_LANGUAGE_CODES = {
  eng: 'en', vie: 'vi', zho: 'zh', chi: 'zh', jpn: 'ja', kor: 'ko',
  tha: 'th', fra: 'fr', fre: 'fr', deu: 'de', ger: 'de', spa: 'es',
  por: 'pt', pob: 'pt', rus: 'ru', ita: 'it', ind: 'id', hin: 'hi', ara: 'ar',
  zhs: 'zh', zht: 'zh', cmn: 'zh', yue: 'zh',
  nld: 'nl', dut: 'nl', swe: 'sv', nor: 'no', dan: 'da', fin: 'fi',
  pol: 'pl', ces: 'cs', cze: 'cs', tur: 'tr', ell: 'el', gre: 'el',
};

function normalizeLanguage(code) {
  const value = String(code || '').toLowerCase().replace(/_/g, '-');
  if (V3_LANGUAGE_CODES[value]) return V3_LANGUAGE_CODES[value];
  return value.split('-')[0];
}

async function fetchV3Subtitle({ videoId, type, sourceLang = 'en' }) {
  if (!['movie', 'series'].includes(type)) return null;
  const endpoint = `${V3_BASE}/${type}/${encodeURIComponent(videoId)}.json`;
  const response = await fetch(endpoint, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`OpenSubtitles V3 search failed (HTTP ${response.status})`);
  const payload = await response.json();
  const candidates = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.subtitles)
      ? payload.subtitles
      : Array.isArray(payload?.data)
        ? payload.data
        : [];
  const wanted = normalizeLanguage(sourceLang);
  const matches = candidates.filter((item) =>
    item && (item.url || item.SubtitleUrl || item.link) &&
    normalizeLanguage(item.lang || item.language || item.langCode) === wanted
  );
  if (!matches.length) return null;

  // Try matching entries in provider order. A broken first URL should not hide
  // another usable subtitle for the same language.
  let lastDownloadError;
  for (const best of matches) {
    try {
      const subtitleUrl = best.url || best.SubtitleUrl || best.link;
      const download = await fetch(subtitleUrl, { headers: { 'User-Agent': USER_AGENT } });
      if (!download.ok) throw new Error(`OpenSubtitles V3 download failed (HTTP ${download.status})`);
      const text = Buffer.from(await download.arrayBuffer()).toString('utf-8');
      if (!text.trim()) throw new Error('OpenSubtitles V3 returned an empty subtitle file');
      let fileName = best.subtitleFileName || best.fileName || 'subtitle.srt';
      try {
        const pathname = new URL(subtitleUrl).pathname;
        if (!best.subtitleFileName && !best.fileName) fileName = decodeURIComponent(pathname.split('/').pop() || fileName);
      } catch {}
      return {
        text,
        fileName,
        releaseName: best.movieReleaseName || best.releaseName || '',
        provider: 'opensubtitles-v3',
      };
    } catch (err) {
      lastDownloadError = err;
    }
  }
  throw lastDownloadError || new Error('OpenSubtitles V3 had matching subtitles but none could be downloaded');
}

/**
 * Convenience: search + download in one call. Returns null if nothing found.
 */
async function fetchSourceSubtitle({ apiKey, videoId, type, sourceLang = 'en' }) {
  let v3Error;
  try {
    const fromV3 = await fetchV3Subtitle({ videoId, type, sourceLang });
    if (fromV3) return fromV3;
  } catch (err) {
    v3Error = err;
  }

  // V3 is preferred. OpenSubtitles.com is used only if V3 has no match or fails.
  if (apiKey) {
    const best = await searchBest({ apiKey, videoId, type, sourceLang });
    if (!best) return null;
    const { text, fileName } = await downloadSubtitle({ apiKey, fileId: best.fileId });
    return { text, fileName, releaseName: best.releaseName, provider: 'opensubtitles-api' };
  }
  if (v3Error) throw new Error(`OpenSubtitles V3 unavailable and no OpenSubtitles.com API key is configured: ${v3Error.message}`);
  return null;
}

module.exports = { parseVideoId, searchBest, downloadSubtitle, fetchV3Subtitle, fetchSourceSubtitle, normalizeLanguage };

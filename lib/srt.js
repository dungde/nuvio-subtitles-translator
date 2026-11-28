// Minimal, dependency-free SRT / WebVTT parser and serializer.
//
// Design goal: split a subtitle file into "cues" (timing + text) so that
// only the *text* ever gets sent to a translation engine. Timecodes, cue
// numbers, and VTT NOTE/STYLE/REGION blocks are never touched.

/**
 * @typedef {Object} Cue
 * @property {string} start   raw start timecode, exactly as found in the file
 * @property {string} end     raw end timecode, exactly as found in the file
 * @property {string} [settings] VTT cue settings line remainder (e.g. "align:start position:10%")
 * @property {string[]} lines original text lines (may contain VTT <c> tags etc.)
 */

function detectFormat(filenameOrContent) {
  const lower = String(filenameOrContent).toLowerCase();
  if (lower.endsWith('.vtt') || lower.startsWith('webvtt') || lower.includes('\nwebvtt')) {
    return 'vtt';
  }
  if (lower.endsWith('.srt')) return 'srt';
  // Fallback: sniff the content itself.
  const head = String(filenameOrContent).slice(0, 20).trim().toUpperCase();
  return head.startsWith('WEBVTT') ? 'vtt' : 'srt';
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

// --- SRT -------------------------------------------------------------

const SRT_TIME_RE = /^(\s*\d+:\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d+:\d{2}:\d{2}[.,]\d{1,3}\s*)(.*)$/;

function parseSRT(content) {
  const text = normalizeNewlines(content).trim();
  if (!text) return [];
  const blocks = text.split(/\n\s*\n/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length === 0) continue;
    let i = 0;
    // Optional leading index line (pure number).
    if (/^\d+\s*$/.test(lines[0].trim())) i = 1;
    const timeLine = lines[i];
    if (!timeLine) continue;
    const m = SRT_TIME_RE.exec(timeLine);
    if (!m) continue; // skip malformed block rather than crash the whole file
    const [, start, end, settings] = m;
    const textLines = lines.slice(i + 1);
    cues.push({
      start: start.trim(),
      end: end.trim(),
      settings: settings ? settings.trim() : '',
      lines: textLines,
    });
  }
  return cues;
}

function stringifySRT(cues) {
  const out = [];
  cues.forEach((cue, idx) => {
    out.push(String(idx + 1));
    const settings = cue.settings ? ' ' + cue.settings : '';
    out.push(`${cue.start} --> ${cue.end}${settings}`);
    out.push(...cue.lines);
    out.push('');
  });
  return out.join('\n').trim() + '\n';
}

// --- WebVTT ------------------------------------------------------------

const VTT_TIME_RE = /^(\s*(?:\d+:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{1,3})\s*(.*)$/;

function parseVTT(content) {
  const text = normalizeNewlines(content).trim();
  const lines = text.split('\n');
  // First non-empty line must be WEBVTT (possibly with trailing metadata).
  let start = 0;
  if (lines[0] && lines[0].trim().toUpperCase().startsWith('WEBVTT')) start = 1;

  const header = []; // verbatim NOTE/STYLE/REGION blocks that precede the first cue
  const cues = [];
  let i = start;
  let sawFirstCue = false;

  while (i < lines.length) {
    // Skip blank lines
    while (i < lines.length && lines[i].trim() === '') i++;
    if (i >= lines.length) break;

    // A block that is NOTE / STYLE / REGION (or a cue with an identifier line)
    const blockStartLine = lines[i];
    const upper = blockStartLine.trim().toUpperCase();

    if (!sawFirstCue && (upper.startsWith('NOTE') || upper.startsWith('STYLE') || upper.startsWith('REGION'))) {
      // Consume until blank line, keep verbatim.
      const block = [];
      while (i < lines.length && lines[i].trim() !== '') {
        block.push(lines[i]);
        i++;
      }
      header.push(block.join('\n'));
      continue;
    }

    // Otherwise this is a cue block: optional identifier line, then timing line.
    let cueId = '';
    let timeLine = blockStartLine;
    if (!VTT_TIME_RE.test(blockStartLine)) {
      cueId = blockStartLine; // identifier
      i++;
      timeLine = lines[i] || '';
    }
    const m = VTT_TIME_RE.exec(timeLine);
    if (!m) {
      // Not a cue we understand (e.g. a NOTE appearing after cues started) —
      // consume the block verbatim as part of header-like passthrough attached
      // to the previous cue so we never lose or mistranslate it.
      const block = [];
      while (i < lines.length && lines[i].trim() !== '') {
        block.push(lines[i]);
        i++;
      }
      if (cues.length > 0) {
        cues[cues.length - 1].trailingRaw = (cues[cues.length - 1].trailingRaw || []).concat(block, ['']);
      } else {
        header.push(block.join('\n'));
      }
      continue;
    }
    i++;
    sawFirstCue = true;
    const [, cstart, cend, settings] = m;
    const textLines = [];
    while (i < lines.length && lines[i].trim() !== '') {
      textLines.push(lines[i]);
      i++;
    }
    cues.push({
      id: cueId,
      start: cstart.trim(),
      end: cend.trim(),
      settings: settings ? settings.trim() : '',
      lines: textLines,
    });
  }

  return { header, cues };
}

function stringifyVTT(header, cues) {
  const out = ['WEBVTT', ''];
  for (const block of header) {
    out.push(block, '');
  }
  for (const cue of cues) {
    if (cue.id) out.push(cue.id);
    const settings = cue.settings ? ' ' + cue.settings : '';
    out.push(`${cue.start} --> ${cue.end}${settings}`);
    out.push(...cue.lines);
    out.push('');
    if (cue.trailingRaw) out.push(...cue.trailingRaw);
  }
  return out.join('\n').trim() + '\n';
}

// --- Unified helpers used by the translation pipeline -------------------

/**
 * Parses a subtitle file into a flat, format-agnostic shape:
 *   { format, header, cues }
 * where cues is an array of { lines } compatible with both stringifiers.
 */
function parseSubtitle(content, format) {
  const fmt = format || detectFormat(content);
  if (fmt === 'vtt') {
    const { header, cues } = parseVTT(content);
    return { format: 'vtt', header, cues };
  }
  const cues = parseSRT(content);
  return { format: 'srt', header: [], cues };
}

function stringifySubtitle(parsed) {
  if (parsed.format === 'vtt') return stringifyVTT(parsed.header, parsed.cues);
  return stringifySRT(parsed.cues);
}

/**
 * Extracts the plain dialogue text for each cue (lines joined by \n), with
 * common VTT inline tags (<c>, <b>, <i>, voice tags, karaoke timestamps)
 * stripped so the LLM only ever sees prose. Returns an array of strings,
 * one per cue, same length/order as parsed.cues.
 */
function extractCueTexts(parsed) {
  return parsed.cues.map((cue) =>
    cue.lines
      .join('\n')
      .replace(/<\/?[a-zA-Z][^>]*>/g, '') // strip <c>, <b>, <i>, <v Name> tags
      .replace(/<\d{2}:\d{2}:\d{2}[.,]\d{3}>/g, '') // strip karaoke timestamps
      .trim()
  );
}

/**
 * Writes translated text back into the parsed structure, in place.
 * Lines are re-split on \n so multi-line cues stay multi-line.
 */
function applyTranslatedTexts(parsed, translatedTexts) {
  parsed.cues.forEach((cue, idx) => {
    const translated = translatedTexts[idx];
    if (translated === undefined || translated === null) return; // leave original on soft-fail
    cue.lines = String(translated).split('\n');
  });
  return parsed;
}

module.exports = {
  detectFormat,
  parseSRT,
  stringifySRT,
  parseVTT,
  stringifyVTT,
  parseSubtitle,
  stringifySubtitle,
  extractCueTexts,
  applyTranslatedTexts,
};

# Nuvio Subtitle Translator Addon

A Stremio/Nuvio-compatible **subtitle addon**: it fetches an existing subtitle
from OpenSubtitles and translates it on the fly with an LLM you choose (any
OpenAI-compatible endpoint — DeepSeek, OpenAI, Gemini, OpenRouter, Groq, a
local Ollama server, etc.), then serves the translated `.srt` back to Nuvio.

Nuvio speaks the standard Stremio addon protocol, so this runs exactly like
any other Stremio subtitle addon — no special Nuvio-only API involved.

- Zero npm dependencies (Node.js built-ins only: `http`, `fetch`, `fs`).
- Per-install config (API keys, target language, model) is encoded in the
  addon's own URL, set up through a small web form at `/configure`.
- Translated subtitles are cached to disk, keyed by video + language + model
  (not by API key), so re-watching or a second person on the same VPS never
  re-pays for the same episode.
- The subtitle track shows up in Nuvio's subtitle picker **instantly** —
  listing it never calls OpenSubtitles or the LLM. Translation only happens
  the moment you actually select that subtitle track and the player requests
  the `.srt` file, which is when the ~15–45 second wait (depends on length and
  the LLM's speed) happens; every play after that is instant from cache.
  (Earlier versions did the translation while building the subtitle list,
  which made Nuvio time out and silently drop the addon from the picker —
  this is why it's now deferred to file-fetch time.)

## 1. Get your API keys

- **OpenSubtitles.com API key (optional fallback)**: only needed if you want
  the addon to fall back to the OpenSubtitles.com REST API when V3 has no
  matching subtitle or is unavailable. Create one at <https://www.opensubtitles.com>
  → **Settings → API Consumers**.
- **An LLM provider** (pick one): e.g. DeepSeek (`https://api.deepseek.com/v1`,
  cheapest for whole-season batches), OpenAI (`https://api.openai.com/v1`),
  OpenRouter (`https://openrouter.ai/api/v1`), or Google's OpenAI-compatible
  Gemini endpoint (`https://generativelanguage.googleapis.com/v1beta/openai`).
  Any "OpenAI-compatible chat completions" endpoint + API key + model name
  works — that's all the addon needs.

## 2. Deploy to your Oracle Cloud VPS

Tested shape: Oracle Cloud "Always Free" Ampere A1 or E2 instance, Ubuntu
22.04/24.04.

### a) Get the code onto the VPS

```bash
ssh ubuntu@<your-vps-ip>

# Node.js 18+ (Ubuntu's default apt Node is often too old — use NodeSource):
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# Copy the addon folder here (scp from your machine, or git clone your own
# fork/repo if you pushed this there), then:
cd nuvio-subtitle-translator
node -v   # should print v18 or higher, no npm install needed
```

### b) Run it with pm2 (keeps it alive across reboots/crashes)

```bash
sudo npm install -g pm2   # pm2 itself is the one thing worth installing globally
PORT=7700 pm2 start server.js --name subtitle-translator
pm2 save
pm2 startup   # follow the one printed command to enable on-boot start
```

### c) Put it behind HTTPS with Caddy (one command, automatic cert)

Nuvio/Stremio addon URLs work over plain HTTP on a local network, but for a
link you can use from your phone away from home — and because some clients
refuse non-HTTPS addon URLs — put a real domain + HTTPS in front of it.

```bash
sudo apt-get install -y caddy   # https://caddyserver.com/docs/install
```

Point a domain (or a free subdomain, e.g. from Cloudflare/DuckDNS) at your
VPS's public IP, then edit `/etc/caddy/Caddyfile`:

```
subs.yourdomain.com {
    reverse_proxy localhost:7700
}
```

```bash
sudo systemctl reload caddy
```

Caddy gets and renews the TLS certificate automatically. Your addon is now
at `https://subs.yourdomain.com`.

Then set this once so the addon always generates URLs with your real domain
instead of guessing from headers:

```bash
cd nuvio-subtitle-translator
echo "PUBLIC_URL=https://subs.yourdomain.com" >> .env
pm2 restart subtitle-translator
```

### d) Open the firewall — **two places** on Oracle Cloud

Oracle Cloud blocks ports at both the cloud network level and inside the
instance; you need to open 443/80 (or 7700 if skipping Caddy) in both:

1. **OCI Console**: your instance → Subnet → Security List (or the
   instance's attached Network Security Group) → Add Ingress Rule → source
   `0.0.0.0/0`, destination ports `80,443` (TCP).
2. **On the VPS itself** (Ubuntu's `iptables`/`netfilter-persistent`, which
   Oracle's images pre-configure to drop everything by default):
   ```bash
   sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```

## 3. Configure and install into Nuvio

1. Open `https://subs.yourdomain.com/configure` in a browser.
2. Optionally paste an OpenSubtitles.com API key for fallback. Then pick your
   LLM provider's base URL, paste its API key, type the model name, and choose
   the target language.
3. Tap **Tạo link addon** → copy the manifest URL it shows you.
4. In Nuvio: **Settings → Addons/Store → Add by URL** (or "manual manifest
   URL installation" in the Nuvio Store) → paste the link.
5. Play anything with English subtitles available on OpenSubtitles — the
   translated subtitle track should appear in the subtitle picker.

If you want more than one person using the same VPS with their own keys or
target language, each person just runs through `/configure` again and
installs their own manifest URL — they share the on-disk cache whenever
their language/model match, but never see each other's keys.

## 4. Operating notes

- **Logs**: `pm2 logs subtitle-translator`.
- **Cache location**: `./cache/` next to `server.js` (override with
  `CACHE_DIR` in `.env`). Safe to delete anytime — it just gets rebuilt.
- **Supported formats**: SRT and WebVTT sources (most OpenSubtitles results
  are SRT). Output is always re-emitted as `.srt`. ASS/SSA source files are
  not parsed in this version — see "Possible extensions" below.
- **Series episodes**: Nuvio/Stremio pass the id as `tt<imdbId>:<season>:<episode>`;
  this is handled automatically.
- **No subtitle found**: the subtitle track still shows up in the picker
  (see "lazy translation" above); if OpenSubtitles genuinely has nothing for
  that title/episode, selecting it just returns a 404 for the `.srt` file
  instead of showing a translated track.
- **Rate limits & concurrency**: OpenSubtitles free accounts have a daily
  download quota; your LLM provider has its own token/requests-per-minute
  limits. Translating several different episodes at once (binge-watching,
  Nuvio preloading next-episode subtitles, several people on the same VPS)
  used to be able to trip these limits all at once. The addon now runs all
  translation jobs through a server-wide FIFO queue — only
  `TRANSLATE_CONCURRENCY` (default **2**) episodes are ever searching/
  translating at the same time; everything else waits its turn in the order
  it arrived rather than firing all at once. Raise it in `.env` if your LLM
  plan can take more in parallel, or drop it to `1` if you're on a very
  limited free quota. On top of that, if a translation call to the LLM
  still fails outright (e.g. a transient rate limit even within the queue),
  that batch's lines fall back to the original (untranslated) text rather
  than breaking the file (a "soft fail" per line/batch, mirroring how the
  original subtitle-translator project handles unreliable responses).

## 5. Possible extensions (not built here)

- ASS/SSA parsing (for anime fansub-style files).
- A "passthrough" mode that translates subtitles coming from another
  already-installed Nuvio subtitle addon instead of always hitting
  OpenSubtitles directly.
- Background pre-translation (kick off translation as soon as an episode is
  added to a watchlist, instead of on first play).

## Project layout

```
server.js                  HTTP server + Stremio/Nuvio addon routes
lib/config.js               per-install config encode/decode + language/provider lists
lib/opensubtitles.js         OpenSubtitles V3 first, REST v1 fallback
lib/translator.js            batched LLM translation with context + soft-fail
lib/srt.js                   SRT/VTT parsing, cue-text extraction, re-serialization
lib/cache.js                  disk cache for translated subtitles
lib/queue.js                  FIFO concurrency limiter (caps simultaneous episode translations)
test/smoke.js                offline tests for the parser + translator (no network)
test/opensubtitles-v3.js      offline tests for V3 preference + API fallback
test/queue.js                 unit tests for the FIFO limiter (order, cap, failure isolation)
test/lazy-translate.js        end-to-end: subtitle list is instant, translation happens on file fetch
test/concurrent-episodes.js   end-to-end: many episodes requested at once stay capped + FIFO, no spurious 404s
```

Run all offline tests after editing: `npm test` (or run any single `test/*.js` file directly with `node`).


## Subtitle source order

The addon queries the OpenSubtitles V3 Stremio mirror first using the IMDb ID
(and season/episode for series). It normalizes common ISO-639-2 language codes
before filtering results. If V3 has no matching subtitle or the mirror request
fails, the addon falls back to the OpenSubtitles.com API when an API key has
been configured.

The OpenSubtitles.com API key is optional when V3 provides a matching subtitle.
The translation LLM settings remain required. The V3 mirror is an
unofficial/third-party endpoint and may be unavailable or change independently.

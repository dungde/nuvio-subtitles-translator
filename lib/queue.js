// A tiny FIFO concurrency limiter.
//
// Without this, every time the player requests several .srt files close
// together (binge-watching, Nuvio preloading subtitles for upcoming
// episodes, several people on the same VPS picking subtitles at once),
// this addon would fire off one OpenSubtitles search + one full LLM
// translation PER episode, all at the same time, with no cap. Under that
// burst, OpenSubtitles's free V3 mirror and most LLM providers' rate limits
// get tripped, and the resulting network/HTTP errors can surface to the
// player as failures (including 404s further down the error-handling
// chain) even for episodes that do have a real subtitle available.
//
// createLimiter(n) returns a `run(fn)` function: only `n` jobs given to it
// run at the same time; anything beyond that queues in the exact order it
// arrived (first in, first out) and starts as soon as a slot frees up. A
// job that throws/rejects only fails its own caller — it never blocks or
// poisons the rest of the queue.

function createLimiter(concurrency) {
  const limit = Math.max(1, parseInt(concurrency, 10) || 1);
  let active = 0;
  const queue = [];

  function scheduleNext() {
    if (active >= limit) return;
    const item = queue.shift();
    if (!item) return;
    active++;
    item
      .fn()
      .then(item.resolve, item.reject)
      .finally(() => {
        active--;
        scheduleNext();
      });
  }

  function run(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      scheduleNext();
    });
  }

  run.pending = () => queue.length;
  run.active = () => active;

  return run;
}

module.exports = { createLimiter };

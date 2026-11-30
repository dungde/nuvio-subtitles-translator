// Unit tests for the FIFO concurrency limiter (lib/queue.js).

const assert = require('assert');
const { createLimiter } = require('../lib/queue');

function delay(ms, value) {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

(async () => {
  // 1) Respects the concurrency cap: never more than N jobs active at once.
  {
    const limit = createLimiter(2);
    let active = 0;
    let maxActive = 0;
    const jobs = Array.from({ length: 6 }, (_, i) =>
      limit(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await delay(20);
        active--;
        return i;
      })
    );
    const results = await Promise.all(jobs);
    assert.deepStrictEqual(results, [0, 1, 2, 3, 4, 5], 'results should map 1:1 to inputs');
    assert.ok(maxActive <= 2, `max concurrent active jobs should never exceed 2, was ${maxActive}`);
    console.log(`Concurrency cap respected (max active seen: ${maxActive}): OK`);
  }

  // 2) FIFO order: with concurrency 1, jobs must start in the exact order
  //    they were submitted, not in completion order of anything else.
  {
    const limit = createLimiter(1);
    const startOrder = [];
    const jobs = [];
    for (let i = 0; i < 5; i++) {
      jobs.push(
        limit(async () => {
          startOrder.push(i);
          await delay(5);
          return i;
        })
      );
    }
    await Promise.all(jobs);
    assert.deepStrictEqual(startOrder, [0, 1, 2, 3, 4], 'jobs must start strictly in submission order');
    console.log('FIFO start order preserved under concurrency=1: OK');
  }

  // 3) A failing job rejects only its own caller and does not stall the
  //    queue or poison sibling jobs (important: one episode with no
  //    subtitle found, or a network error, must not block others).
  {
    const limit = createLimiter(2);
    const p1 = limit(async () => {
      await delay(10);
      throw new Error('boom');
    });
    const p2 = limit(async () => {
      await delay(15);
      return 'ok-2';
    });
    const p3 = limit(async () => {
      await delay(5);
      return 'ok-3';
    });

    const settled = await Promise.allSettled([p1, p2, p3]);
    assert.strictEqual(settled[0].status, 'rejected');
    assert.strictEqual(settled[0].reason.message, 'boom');
    assert.strictEqual(settled[1].status, 'fulfilled');
    assert.strictEqual(settled[1].value, 'ok-2');
    assert.strictEqual(settled[2].status, 'fulfilled');
    assert.strictEqual(settled[2].value, 'ok-3');
    console.log('A failing job does not block or poison sibling jobs: OK');
  }

  // 4) Queueing beyond the cap: submit far more jobs than the concurrency
  //    limit and confirm they all eventually complete, still in order, with
  //    the cap holding throughout (simulates "nhiều tập phim gần như đồng
  //    thời" — translating many episodes back-to-back).
  {
    const limit = createLimiter(2);
    let active = 0;
    let maxActive = 0;
    const N = 12;
    const order = [];
    const jobs = Array.from({ length: N }, (_, i) =>
      limit(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(i);
        await delay(3);
        active--;
        return i * 10;
      })
    );
    const results = await Promise.all(jobs);
    assert.deepStrictEqual(
      results,
      Array.from({ length: N }, (_, i) => i * 10)
    );
    assert.deepStrictEqual(order, Array.from({ length: N }, (_, i) => i), 'start order must match submission order even with a long queue');
    assert.ok(maxActive <= 2, `cap must hold even with ${N} queued jobs, saw ${maxActive}`);
    console.log(`Large burst (${N} jobs) stays FIFO and capped at 2: OK`);
  }

  console.log('\nAll FIFO queue tests passed.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

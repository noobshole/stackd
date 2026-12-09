/**
 * The Base send lock's in-process queue. The Postgres lock itself is checked
 * live (two processes paying at once on Base Sepolia), not here.
 *
 * Run: npm test --workspace=@stackd/api
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_SEND_LOCK_KEY, baseSendLock, queued } from './send-lock.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Base send lock', () => {
  it('runs sends one at a time, in arrival order', async () => {
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const lock = queued((fn) => fn());
    await Promise.all(
      [30, 5, 15].map((ms, i) =>
        lock(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await sleep(ms);
          order.push(i);
          active -= 1;
        }),
      ),
    );
    assert.equal(peak, 1);
    assert.deepEqual(order, [0, 1, 2]);
  });

  it('enters the cross-instance lock once per send, never in parallel', async () => {
    let inside = 0;
    let overlap = false;
    const outer = async <T>(fn: () => Promise<T>): Promise<T> => {
      inside += 1;
      if (inside > 1) overlap = true;
      try {
        return await fn();
      } finally {
        inside -= 1;
      }
    };
    const lock = queued(outer);
    await Promise.all([1, 2, 3, 4].map(() => lock(() => sleep(5))));
    assert.equal(overlap, false);
  });

  it('keeps serving after a send fails, and passes the failure on', async () => {
    const lock = queued((fn) => fn());
    const failed = lock(async () => {
      throw new Error('nonce too low');
    });
    await assert.rejects(failed, /nonce too low/);
    assert.equal(await lock(async () => 'next'), 'next');
  });

  it('is off without a database: packages/base then queues in process', () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      assert.equal(baseSendLock(), undefined);
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });

  it('uses a key that fits a Postgres bigint', () => {
    const key = BigInt(BASE_SEND_LOCK_KEY);
    assert.ok(key > 0n && key < 2n ** 63n);
  });
});

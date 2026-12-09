/**
 * One Base payout signs at a time, across every API instance.
 *
 * A payout reads the treasury's pending nonce, signs and broadcasts. Two
 * instances doing that at the same moment take the same nonce, and the node
 * rejects one of the two transfers: under load, payouts fail at random and
 * users have to claim again. packages/base queues sends inside one process;
 * this extends the queue to every process with a Postgres advisory lock.
 *
 * The lock is transaction-scoped (pg_advisory_xact_lock), so commit, rollback
 * or a dropped connection always releases it: a crashed instance cannot leave
 * payouts blocked. It is held only while signing and broadcasting, not while
 * waiting for the transaction to confirm.
 *
 * Without DATABASE_URL (tests, local runs) there is one process, and the
 * in-process queue is all that is needed.
 */

import { getPool, hasDatabase } from './db.js';

/** Fixed key for the Base treasury's send lock: "STKDBSND" as a positive int8. */
export const BASE_SEND_LOCK_KEY = '6004506959734328900';

/** How long a payout waits for the lock before giving up with nothing sent. */
const LOCK_WAIT_MS = 30_000;

type Lock = <T>(fn: () => Promise<T>) => Promise<T>;

/** Runs `fn` one at a time within this process, then through `outer`. */
export function queued(outer: Lock): Lock {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(
      () => outer(fn),
      () => outer(fn),
    );
    tail = run.catch(() => undefined);
    return run;
  };
}

/** Hold the cross-instance lock for the duration of `fn`. */
export async function withPostgresSendLock<T>(fn: () => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let result: T;
  try {
    await client.query('begin');
    await client.query(`set local lock_timeout = '${LOCK_WAIT_MS}ms'`);
    await client.query('select pg_advisory_xact_lock($1::bigint)', [BASE_SEND_LOCK_KEY]);
    result = await fn();
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    client.release();
    throw error;
  }
  try {
    // Ending the transaction is what releases the lock.
    await client.query('commit');
    client.release();
  } catch (error) {
    // Destroy the connection rather than return it: closing it releases the lock.
    client.release(error instanceof Error ? error : new Error(String(error)));
  }
  return result;
}

let baseLock: Lock | null = null;

/**
 * The send lock for Base payouts: the Postgres lock behind an in-process
 * queue, or undefined in memory mode (packages/base then queues in process).
 */
export function baseSendLock(): Lock | undefined {
  if (!hasDatabase()) return undefined;
  if (!baseLock) baseLock = queued(withPostgresSendLock);
  return baseLock;
}

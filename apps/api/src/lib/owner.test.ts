/**
 * Owner status: the hold period, the rate split, and who counts as an Owner.
 *
 * Run: npm test --workspace=@stackd/api
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseStock } from '@stackd/base';
import type { Address } from 'viem';

import {
  MAINNET_MIN_HOLD_SECONDS,
  OWNER_MONTHLY_LIMIT_USD,
  cashbackWithOwner,
  monthStartUtc,
  ownerHoldSeconds,
  ownerStatusFor,
  ownerStocks,
  type OwnerDeps,
} from './owner.js';
import type { OwnerHistory } from './store/owner-store.js';

const WALLET = '0x00000000000000000000000000000000000000A1' as Address;
const AMAZON = baseStock('amazon')!;
const NOW = new Date('2026-12-11T12:00:00Z');

function deps(opts: {
  history?: OwnerHistory;
  held?: bigint | null;
  usedUsd?: number;
  holdSeconds?: number;
}): OwnerDeps & { balanceReads: number } {
  const d = {
    balanceReads: 0,
    store: {
      history: async () => opts.history ?? { paidRaw: 0n, firstPaidAt: null },
      ownerUsdSince: async () => opts.usedUsd ?? 0,
    },
    async balanceOf() {
      d.balanceReads += 1;
      return opts.held === undefined ? 0n : opts.held;
    },
    holdSeconds: opts.holdSeconds ?? 600,
    network: 'sepolia' as const,
    now: () => NOW,
  };
  return d;
}

const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

describe('ownerHoldSeconds', () => {
  it('uses the variable on Base Sepolia', () => {
    assert.equal(ownerHoldSeconds('sepolia', '600'), 600);
  });
  it('defaults to 30 days when unset or unreadable', () => {
    assert.equal(ownerHoldSeconds('sepolia', undefined), MAINNET_MIN_HOLD_SECONDS);
    assert.equal(ownerHoldSeconds('sepolia', ''), MAINNET_MIN_HOLD_SECONDS);
    assert.equal(ownerHoldSeconds('sepolia', 'soon'), MAINNET_MIN_HOLD_SECONDS);
    assert.equal(ownerHoldSeconds('sepolia', '-5'), MAINNET_MIN_HOLD_SECONDS);
  });
  it('never goes under 30 days on mainnet', () => {
    assert.equal(ownerHoldSeconds('mainnet', '600'), MAINNET_MIN_HOLD_SECONDS);
    assert.equal(ownerHoldSeconds('mainnet', String(40 * 86_400)), 40 * 86_400);
  });
});

describe('monthStartUtc', () => {
  it('is midnight UTC on the first', () => {
    assert.equal(monthStartUtc(new Date('2026-12-31T23:59:59Z')).toISOString(), '2026-12-01T00:00:00.000Z');
  });
});

describe('cashbackWithOwner', () => {
  it('pays the brand rate with no allowance', () => {
    assert.deepEqual(cashbackWithOwner(80, 2, 0), { cashbackUsd: 1.6, pctBack: 2, ownerUsd: 0 });
  });
  it('pays the Owner rate on the whole receipt when the allowance covers it', () => {
    const rate = cashbackWithOwner(80, 2, 250);
    assert.equal(rate.cashbackUsd, 2.4);
    assert.equal(rate.ownerUsd, 80);
    assert.ok(Math.abs(rate.pctBack - 3) < 1e-9);
  });
  it('splits a receipt that crosses the monthly limit', () => {
    const rate = cashbackWithOwner(300, 2, 250);
    assert.equal(rate.cashbackUsd, 8.5); // 250 at 3% + 50 at 2%
    assert.equal(rate.ownerUsd, 250);
    // The payout multiplies the stored rate back by the amount.
    assert.ok(Math.abs((300 * rate.pctBack) / 100 - 8.5) < 1e-9);
  });
});

describe('ownerStatusFor', () => {
  it('is not an Owner before any payout, and reads no balance', async () => {
    const d = deps({});
    const status = await ownerStatusFor(WALLET, AMAZON, d);
    assert.equal(status.owner, false);
    assert.equal(status.paid, false);
    assert.equal(status.ownerFrom, null);
    assert.equal(status.remainingUsd, 0);
    assert.equal(d.balanceReads, 0);
    assert.equal(status.ownerPct, status.brandPct + 1);
    assert.equal(status.token, 'tAMZN');
  });

  it('becomes an Owner once the hold period has passed with the payout kept', async () => {
    const status = await ownerStatusFor(
      WALLET,
      AMAZON,
      deps({ history: { paidRaw: 1_000n, firstPaidAt: minutesAgo(11) }, held: 1_000n, usedUsd: 40 }),
    );
    assert.equal(status.owner, true);
    assert.equal(status.kept, true);
    assert.equal(status.usedUsd, 40);
    assert.equal(status.remainingUsd, OWNER_MONTHLY_LIMIT_USD - 40);
  });

  it('waits until the hold period ends', async () => {
    const status = await ownerStatusFor(
      WALLET,
      AMAZON,
      deps({ history: { paidRaw: 1_000n, firstPaidAt: minutesAgo(4) }, held: 5_000n }),
    );
    assert.equal(status.owner, false);
    assert.equal(status.kept, true);
    assert.equal(status.ownerFrom, new Date(minutesAgo(4).getTime() + 600_000).toISOString());
  });

  it('is not an Owner after selling part of what Stackd paid', async () => {
    const status = await ownerStatusFor(
      WALLET,
      AMAZON,
      deps({ history: { paidRaw: 1_000n, firstPaidAt: minutesAgo(60) }, held: 999n }),
    );
    assert.equal(status.owner, false);
    assert.equal(status.kept, false);
    assert.equal(status.remainingUsd, 0);
  });

  it('gives no Owner rate when the balance cannot be read', async () => {
    const status = await ownerStatusFor(
      WALLET,
      AMAZON,
      deps({ history: { paidRaw: 1_000n, firstPaidAt: minutesAgo(60) }, held: null }),
    );
    assert.equal(status.owner, false);
    assert.equal(status.kept, null);
  });

  it('has nothing left once the month is used up', async () => {
    const status = await ownerStatusFor(
      WALLET,
      AMAZON,
      deps({ history: { paidRaw: 1_000n, firstPaidAt: minutesAgo(60) }, held: 1_000n, usedUsd: 260 }),
    );
    assert.equal(status.owner, true);
    assert.equal(status.remainingUsd, 0);
  });
});

describe('ownerStocks', () => {
  it('covers the Stackd brands with a Base stock paid on the network', () => {
    assert.deepEqual(
      ownerStocks('sepolia').map((s) => s.slug),
      ['mcdonalds', 'amazon', 'apple'],
    );
    // McDonald's has no Chainlink feed on Base, so mainnet doesn't pay it yet.
    assert.deepEqual(
      ownerStocks('mainnet').map((s) => s.slug),
      ['amazon', 'apple'],
    );
  });
});

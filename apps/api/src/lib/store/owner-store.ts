/**
 * What Owner status reads from the receipts table (see lib/owner.ts).
 *
 * Scoped like the Base receipt store: 'mainnet' for real payouts, 'devnet'
 * for Base Sepolia, so a test payout never makes anyone an Owner for real.
 */

import type { Cluster } from '@stackd/solana/server';
import { scopeFor } from '../chains.js';
import { getPool, hasDatabase } from './db.js';

export interface OwnerHistory {
  /** Raw token units Stackd has paid this wallet in this stock, over confirmed payouts. */
  paidRaw: bigint;
  /** When the first of those payouts confirmed. Null when there are none. */
  firstPaidAt: Date | null;
}

export interface OwnerStore {
  history(wallet: string, ticker: string): Promise<OwnerHistory>;
  /**
   * USD of this wallet's receipts for this stock since `since` that earned the
   * Owner rate, whole receipts. Only the receipt that crosses the monthly
   * limit is split, and after it nothing is left, so counting it whole is exact.
   */
  ownerUsdSince(wallet: string, ticker: string, brandPct: number, since: Date): Promise<number>;
}

export class PgOwnerStore implements OwnerStore {
  constructor(private readonly cluster: Cluster) {}

  async history(wallet: string, ticker: string): Promise<OwnerHistory> {
    const { rows } = await getPool().query<{ paid_raw: string; first_paid_at: Date | null }>(
      `select coalesce(sum(token_amount_raw), 0)::text as paid_raw,
              min(confirmed_at) as first_paid_at
         from stackd.receipts
        where cluster = $1 and chain = 'base' and wallet_address = $2 and brand_ticker = $3
          and status = 'confirmed' and token_amount_raw is not null`,
      [this.cluster, wallet, ticker],
    );
    return { paidRaw: BigInt(rows[0]?.paid_raw ?? '0'), firstPaidAt: rows[0]?.first_paid_at ?? null };
  }

  async ownerUsdSince(wallet: string, ticker: string, brandPct: number, since: Date): Promise<number> {
    // Unpaid receipts count too: one verified now can still be claimed at its rate.
    const { rows } = await getPool().query<{ used: string }>(
      `select coalesce(sum(amount_usd), 0)::text as used
         from stackd.receipts
        where cluster = $1 and chain = 'base' and wallet_address = $2 and brand_ticker = $3
          and created_at >= $4 and status <> 'failed' and pct_back > $5`,
      [this.cluster, wallet, ticker, since, brandPct],
    );
    return Number(rows[0]?.used ?? 0);
  }
}

/** Without a database there is no payout history, so nobody is an Owner. */
const NO_HISTORY: OwnerStore = {
  history: async () => ({ paidRaw: 0n, firstPaidAt: null }),
  ownerUsdSince: async () => 0,
};

let store: OwnerStore | null = null;

export function getOwnerStore(): OwnerStore {
  if (!hasDatabase()) return NO_HISTORY;
  store ??= new PgOwnerStore(scopeFor('base'));
  return store;
}

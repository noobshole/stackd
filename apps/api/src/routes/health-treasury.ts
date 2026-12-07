/**
 * GET /health/treasury — internal treasury monitor. Not public.
 *
 * Protected by a shared secret in the `x-health-secret` header, compared in
 * constant time. A missing or wrong secret gets the same 404 as a route that
 * does not exist, so the endpoint cannot be discovered by probing. Header only:
 * a query-string secret would land in every access log on the way in.
 *
 *   curl -H "x-health-secret: $HEALTH_SECRET" http://localhost:4000/health/treasury
 *
 * Each section is read independently and reports its own error, so one failing
 * RPC call does not blank the whole dashboard mid-demo.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { PublicKey, type Connection } from '@solana/web3.js';
import { ALL_MINTS, fetchXStockBalances, fetchXStockPrices } from '@stackd/solana';
import {
  getCluster,
  getConnection,
  getTreasuryKeypair,
} from '@stackd/solana/server';
import { positiveNumberEnv } from '../lib/receipt-checks.js';
import { getDemand } from '../lib/store/demand.js';
import { getGuards } from '../lib/store/guards.js';

/** Shorter secrets are treated as unset — the route stays disabled. */
const MIN_SECRET_LENGTH = 16;

/** A brand's stock worth less than this, in USD, is flagged as running low. */
const LOW_STOCK_USD = positiveNumberEnv('LOW_STOCK_USD', 2);

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function authorised(req: Request): boolean {
  const expected = process.env.HEALTH_SECRET?.trim();
  if (!expected || expected.length < MIN_SECRET_LENGTH) return false;

  const given = req.get('x-health-secret');
  if (typeof given !== 'string') return false;

  // Hash both sides so the comparison is constant-time regardless of length.
  return timingSafeEqual(digest(given), digest(expected));
}

/** Strip anything that looks like an RPC credential out of an error message. */
function redact(message: string): string {
  return message.replace(/api-key=[^&\s"']+/gi, 'api-key=***');
}

type Section<T> = T | { error: string };

async function section<T>(read: () => Promise<T>): Promise<Section<T>> {
  try {
    return await read();
  } catch (error) {
    return { error: redact(error instanceof Error ? error.message : String(error)) };
  }
}

export const healthTreasuryRouter = Router();

healthTreasuryRouter.get('/health/treasury', async (req: Request, res: Response) => {
  if (!authorised(req)) {
    res.status(404).json({ flagged: true, reason: 'Not found.' });
    return;
  }

  let cluster: ReturnType<typeof getCluster>;
  let connection: Connection;
  let treasury: PublicKey;
  try {
    cluster = getCluster();
    connection = getConnection();
    treasury = getTreasuryKeypair().publicKey;
  } catch (error) {
    res.status(503).json({
      ok: false,
      error: redact(error instanceof Error ? error.message : String(error)),
    });
    return;
  }

  const warnings: string[] = [];

  const [sol, xstocks] = await Promise.all([
    section(async () => (await connection.getBalance(treasury)) / 1e9),

    section(async () => {
      const [balances, prices] = await Promise.all([
        fetchXStockBalances(connection, treasury, cluster),
        // Priced by mainnet mint; a failed price read should not hide balances.
        fetchXStockPrices(ALL_MINTS).catch(() => ({}) as Awaited<ReturnType<typeof fetchXStockPrices>>),
      ]);
      return balances.map((b) => {
        const priceUsd = prices[b.brand.mint]?.usd ?? null;
        return {
          ticker: b.brand.ticker,
          account: b.tokenAccount,
          // Multiplier maths leaves float noise (10.0000000047); 6dp is plenty
          // for monitoring and matches what the portfolio shows.
          balance: Math.round(b.uiAmount * 1e6) / 1e6,
          multiplier: b.multiplier,
          priceUsd,
          valueUsd: priceUsd != null ? Math.round(b.uiAmount * priceUsd * 100) / 100 : null,
        };
      });
    }),
  ]);

  const guards = getGuards();
  const payoutBudget = await section(() => guards.budget.status());
  // Receipts verified for a paused brand: the demand a restock would meet.
  const pausedDemand = await section(() => getDemand().totals());

  // Payouts send only what the treasury holds, so an empty brand is a brand
  // whose receipts /verify-receipt is refusing.
  if (Array.isArray(xstocks)) {
    for (const x of xstocks) {
      if (x.balance <= 0) {
        warnings.push(`Treasury holds no ${x.ticker}: its receipts are refused until restocked.`);
      } else if (x.valueUsd != null && x.valueUsd < LOW_STOCK_USD) {
        warnings.push(`${x.ticker} stock is low: $${x.valueUsd.toFixed(2)} left.`);
      }
    }
  }
  if (typeof sol === 'number' && sol < 0.05) {
    warnings.push(`Treasury has ${sol} SOL: payouts will start failing on fees and ATA rent.`);
  }
  if (guards.backend === 'memory') {
    warnings.push('Storage is in memory: receipts, limits and the payout budget reset on restart.');
  }
  if ('remainingUsd' in payoutBudget && payoutBudget.remainingUsd <= 0) {
    warnings.push(`Today's payout cap of $${payoutBudget.capUsd} is used up: payouts are paused.`);
  }

  const sections = { sol, xstocks, payoutBudget, pausedDemand };
  const ok = Object.values(sections).every(
    (s) => s === null || typeof s !== 'object' || !('error' in s),
  );

  res.status(200).json({
    ok,
    cluster,
    checkedAt: new Date().toISOString(),
    treasury: { address: treasury.toBase58(), sol },
    xstocks,
    storage: guards.backend,
    payoutBudget,
    pausedDemand,
    warnings,
  });
});

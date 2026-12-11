/**
 * GET /owner-status?wallet=0x…
 *
 * A Base wallet's Owner status for each brand Stackd pays on Base (see
 * lib/owner.ts). Read-only: public balances and the wallet's own receipts.
 * Without a wallet it answers the terms alone (hold period, bonus, limit), so
 * the page can explain them before an address is entered.
 * Answers are cached briefly per wallet, so a page polling it costs one set of
 * reads per wallet, not one per request.
 */

import { Router, type Request, type Response } from 'express';
import { parseBaseAddress } from '@stackd/base';
import { baseEnabled } from '../lib/chains.js';
import {
  OWNER_BONUS_POINTS,
  OWNER_MONTHLY_LIMIT_USD,
  defaultOwnerDeps,
  ownerStatusFor,
  ownerStocks,
  type OwnerBrandStatus,
} from '../lib/owner.js';

export interface OwnerStatusResponse {
  network: 'mainnet' | 'sepolia';
  holdSeconds: number;
  bonusPoints: number;
  monthlyLimitUsd: number;
  brands: OwnerBrandStatus[];
}

const CACHE_MS = 15_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; body: OwnerStatusResponse }>();

export const ownerStatusRouter = Router();

ownerStatusRouter.get('/owner-status', async (req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  if (!baseEnabled()) {
    res.status(404).json({ error: 'Owner status is for Base payouts, which are switched off right now.' });
    return;
  }
  if (req.query.wallet == null || req.query.wallet === '') {
    const deps = defaultOwnerDeps();
    res.json({
      network: deps.network,
      holdSeconds: deps.holdSeconds,
      bonusPoints: OWNER_BONUS_POINTS,
      monthlyLimitUsd: OWNER_MONTHLY_LIMIT_USD,
      brands: [],
    } satisfies OwnerStatusResponse);
    return;
  }
  const wallet = parseBaseAddress(req.query.wallet);
  if (!wallet) {
    res.status(400).json({ error: 'A valid Base address is required.' });
    return;
  }

  const hit = cache.get(wallet);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    res.json(hit.body);
    return;
  }

  try {
    const deps = defaultOwnerDeps();
    const brands = await Promise.all(ownerStocks(deps.network).map((stock) => ownerStatusFor(wallet, stock, deps)));
    const body: OwnerStatusResponse = {
      network: deps.network,
      holdSeconds: deps.holdSeconds,
      bonusPoints: OWNER_BONUS_POINTS,
      monthlyLimitUsd: OWNER_MONTHLY_LIMIT_USD,
      brands,
    };
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(wallet, { at: Date.now(), body });
    res.json(body);
  } catch (error) {
    console.error('[stackd-api] owner-status failed:', error);
    res.status(502).json({ error: 'Owner status could not be read right now. Try again in a minute.' });
  }
});

/** After a payout, the wallet's next read must not be a stale cached one. */
export function forgetOwnerStatus(wallet: string): void {
  cache.delete(wallet);
}

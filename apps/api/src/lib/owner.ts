/**
 * Owner status, on Base.
 *
 * A wallet is an Owner of a brand when it still holds everything Stackd has
 * paid it in that brand's stock, and its first payout is at least the hold
 * period old. Owners earn OWNER_BONUS_POINTS more cashback on that brand's
 * receipts, on the first OWNER_MONTHLY_LIMIT_USD of them each calendar month
 * (UTC). It is a Stackd cashback level, and gives no rights in the company.
 *
 * The hold period is OWNER_HOLD_SECONDS. On mainnet it is never under 30
 * days, whatever the variable says; on Base Sepolia it can be minutes, so the
 * whole loop can be tried in one sitting.
 *
 * Holdings are compared in raw token units, as sent: a corporate action
 * changes how many shares a token is worth, not how many tokens the wallet
 * holds. The check reads the balance at the time; it does not trace the
 * wallet's history in between.
 */

import { BRANDS, BRAND_BY_SLUG } from '@stackd/solana';
import {
  b20Abi,
  baseStockOn,
  baseTokenLabel,
  tokenAddressFor,
  type BaseNetwork,
  type BaseStock,
} from '@stackd/base';
import { getBaseClients, requireBaseNetwork } from '@stackd/base/server';
import type { Address } from 'viem';
import { getOwnerStore, type OwnerStore } from './store/owner-store.js';

export const OWNER_BONUS_POINTS = 1;
export const OWNER_MONTHLY_LIMIT_USD = 250;
export const MAINNET_MIN_HOLD_SECONDS = 30 * 24 * 60 * 60;

/** The hold period for `network`, in seconds. Unset or unreadable means 30 days. */
export function ownerHoldSeconds(
  network: BaseNetwork,
  value: string | undefined = process.env.OWNER_HOLD_SECONDS,
): number {
  const parsed = Number(value?.trim());
  const configured =
    value?.trim() && Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : MAINNET_MIN_HOLD_SECONDS;
  return network === 'mainnet' ? Math.max(configured, MAINNET_MIN_HOLD_SECONDS) : configured;
}

/** Midnight UTC on the first of `now`'s month: where the monthly limit resets. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export interface Cashback {
  cashbackUsd: number;
  /** The rate the whole receipt pays at: the brand's, or a blend when only part earns the Owner rate. */
  pctBack: number;
  /** The part of the receipt that earns the Owner rate, USD. */
  ownerUsd: number;
}

/**
 * Cashback on `eligibleUsd` at `brandPct`, with up to `ownerAllowanceUsd` of
 * it at the Owner rate. An allowance of 0 is the plain brand rate.
 */
export function cashbackWithOwner(eligibleUsd: number, brandPct: number, ownerAllowanceUsd: number): Cashback {
  const ownerUsd = Math.max(0, Math.min(eligibleUsd, ownerAllowanceUsd));
  if (ownerUsd === 0) {
    return { cashbackUsd: round6((eligibleUsd * brandPct) / 100), pctBack: brandPct, ownerUsd: 0 };
  }
  const cashbackUsd = round6(
    (ownerUsd * (brandPct + OWNER_BONUS_POINTS) + (eligibleUsd - ownerUsd) * brandPct) / 100,
  );
  // Unrounded: the payout multiplies it back by eligibleUsd and must land on cashbackUsd.
  return { cashbackUsd, pctBack: (cashbackUsd / eligibleUsd) * 100, ownerUsd: round6(ownerUsd) };
}

export interface OwnerBrandStatus {
  brand: string;
  /** The stock's ticker, the key the API uses. */
  ticker: string;
  /** What the token is called on screen: tAMZN on Base Sepolia. */
  token: string;
  brandPct: number;
  ownerPct: number;
  owner: boolean;
  /** Stackd has paid this wallet in this stock at least once. */
  paid: boolean;
  /** Still holds everything Stackd paid. Null when the balance could not be read. */
  kept: boolean | null;
  /** When the hold period ends, or ended. Null before the first payout. */
  ownerFrom: string | null;
  monthlyLimitUsd: number;
  /** Of this month's limit, what has earned the Owner rate. */
  usedUsd: number;
  /** What can still earn the Owner rate this month. 0 unless an Owner. */
  remainingUsd: number;
}

export interface OwnerDeps {
  store: OwnerStore;
  /** The wallet's raw token balance, or null when it cannot be read. */
  balanceOf(stock: BaseStock, wallet: Address): Promise<bigint | null>;
  holdSeconds: number;
  network: BaseNetwork;
  now(): Date;
}

export function defaultOwnerDeps(): OwnerDeps {
  const network = requireBaseNetwork();
  return {
    store: getOwnerStore(),
    async balanceOf(stock, wallet) {
      try {
        return await getBaseClients().publicClient.readContract({
          address: tokenAddressFor(stock, network),
          abi: b20Abi,
          functionName: 'balanceOf',
          args: [wallet],
        });
      } catch (error) {
        console.warn(`[stackd-api] owner status: ${stock.ticker} balance unreadable:`, (error as Error).message);
        return null;
      }
    },
    holdSeconds: ownerHoldSeconds(network),
    network,
    now: () => new Date(),
  };
}

/** One brand's Owner status for `wallet`, a checksummed Base address. */
export async function ownerStatusFor(
  wallet: Address,
  stock: BaseStock,
  deps: OwnerDeps,
): Promise<OwnerBrandStatus> {
  const brand = BRAND_BY_SLUG[stock.slug];
  const brandPct = brand?.pctBack ?? 0;
  const now = deps.now();
  const history = await deps.store.history(wallet, stock.ticker);
  const paid = history.paidRaw > 0n && history.firstPaidAt != null;

  let kept: boolean | null = false;
  let ownerFrom: Date | null = null;
  if (paid) {
    ownerFrom = new Date(history.firstPaidAt!.getTime() + deps.holdSeconds * 1000);
    const held = await deps.balanceOf(stock, wallet);
    kept = held == null ? null : held >= history.paidRaw;
  }
  // An unreadable balance is not proof of holding: no Owner rate this time.
  const owner = paid && kept === true && ownerFrom != null && now >= ownerFrom;

  const usedUsd = round6(
    await deps.store.ownerUsdSince(wallet, stock.ticker, brandPct, monthStartUtc(now)),
  );
  return {
    brand: brand?.name ?? stock.company,
    ticker: stock.ticker,
    token: baseTokenLabel(stock.ticker, deps.network),
    brandPct,
    ownerPct: brandPct + OWNER_BONUS_POINTS,
    owner,
    paid,
    kept,
    ownerFrom: ownerFrom?.toISOString() ?? null,
    monthlyLimitUsd: OWNER_MONTHLY_LIMIT_USD,
    usedUsd,
    remainingUsd: owner ? round6(Math.max(0, OWNER_MONTHLY_LIMIT_USD - usedUsd)) : 0,
  };
}

/**
 * The stocks Owner status covers: Stackd brands with a Base stock paid on
 * `network`, in brand-list order.
 */
export function ownerStocks(network: BaseNetwork): BaseStock[] {
  return BRANDS.flatMap((b) => {
    const stock = baseStockOn(b.slug, network);
    return stock ? [stock] : [];
  });
}

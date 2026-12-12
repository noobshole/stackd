/**
 * A receipt that was verified but never paid.
 *
 * Verifying saves the receipt, so the same upload is refused as a duplicate
 * from then on. Without this, a refresh, a closed tab or a payout that failed
 * before anything was sent would leave the user with a receipt they can never
 * claim. Sending it again, for the same wallet on the same chain, hands back
 * the saved one instead.
 *
 * It opens no second payout: the receipt keeps its id, which is what a payout
 * is keyed on, and it pays the wallet and the rate it was saved with.
 */

import { baseStockOn, getBaseNetwork } from '@stackd/base';
import { BRAND_BY_SLUG, BRAND_BY_TICKER, type Brand } from '@stackd/solana';
import type { ReceiptRecord } from '@stackd/solana/server';
import type { PayoutChain } from './chains.js';
import { OWNER_BONUS_POINTS } from './owner.js';
import { MAX_DIGITAL_RECEIPT_USD } from './receipt-checks.js';

/** The saved receipt belongs to this wallet on this chain, so it is theirs to claim. */
export function isSavedFor(receipt: ReceiptRecord, chain: PayoutChain, walletAddress: string): boolean {
  return (receipt.chain ?? 'solana') === chain && receipt.walletAddress === walletAddress;
}

function brandOf(receipt: ReceiptRecord): Brand | undefined {
  if (receipt.chain !== 'base') return BRAND_BY_TICKER[receipt.brandTicker];
  const network = getBaseNetwork();
  const stock = network ? baseStockOn(receipt.brandTicker, network) : undefined;
  return stock ? BRAND_BY_SLUG[stock.slug] : undefined;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The estimate a saved receipt was accepted with, rebuilt from its row. Null
 * when its brand is no longer paid on its chain.
 */
export function savedEstimate(receipt: ReceiptRecord) {
  const brand = brandOf(receipt);
  if (!brand) return null;

  const eligibleUsd = receipt.amountUsd;
  const pctBack = receipt.pctBack ?? brand.pctBack;
  const cashbackUsd = Math.round(eligibleUsd * pctBack * 1e4) / 1e6;
  // The row keeps the part that earns; the printed total is stored beside its rate.
  const amountUsd =
    receipt.originalAmount != null && receipt.fxRate
      ? cents(receipt.originalAmount / receipt.fxRate)
      : eligibleUsd;
  const capped = amountUsd - eligibleUsd >= 0.01;
  // A rate above the brand's is a blend: part of the receipt earned the Owner rate.
  const ownerUsd = cents((eligibleUsd * (pctBack - brand.pctBack)) / OWNER_BONUS_POINTS);

  return {
    flagged: false as const,
    chain: receipt.chain ?? ('solana' as const),
    receiptId: receipt.id,
    brand: brand.name,
    ticker: receipt.brandTicker,
    amountUsd,
    pctBack: ownerUsd > 0 ? brand.pctBack : pctBack,
    cashbackUsd,
    confidence: receipt.claudeConfidence,
    ...(ownerUsd > 0 ? { ownerPct: brand.pctBack + OWNER_BONUS_POINTS, ownerUsd } : {}),
    ...(capped ? { eligibleUsd, digitalCapUsd: MAX_DIGITAL_RECEIPT_USD } : {}),
    ...(receipt.receiptDate ? { date: receipt.receiptDate } : {}),
    ...(receipt.originalCurrency ? { currency: receipt.originalCurrency } : {}),
    ...(receipt.originalAmount != null ? { originalAmount: receipt.originalAmount } : {}),
    ...(receipt.fxRate != null ? { fxRate: receipt.fxRate } : {}),
    fxRateDate: receipt.fxRateDate ?? null,
  };
}

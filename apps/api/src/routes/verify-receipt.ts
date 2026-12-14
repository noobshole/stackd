/**
 * POST /verify-receipt
 *
 * Verifies a receipt and returns what the user would earn. It does NOT move
 * tokens — the frontend shows this estimate, the user confirms, and the
 * transfer happens on POST /confirm-receipt.
 *
 * A receipt arrives one of two ways, and each is read by its own lane:
 *   photo — a JPG, PNG or PDF. Claude judges whether it is genuine.
 *   email — a saved receipt email (.eml). The brand's DKIM signature proves
 *           it genuine (lib/email-receipt.ts); Claude only reads it.
 *
 * The payout chain is the request's `chain` field: Solana by default, or Base
 * when BASE_NETWORK is set (lib/chains.ts). The wallet address is checked for
 * that chain, and who can be paid where is checked before anything else costs
 * money (lib/eligibility.ts).
 *
 * Order matters, cheapest refusal first:
 *   0. chain, wallet, eligibility          — free
 *   1. exact re-upload (file hash)        — free, before Claude
 *      one that was verified but never paid is handed back to the wallet it
 *      was saved for, here and at step 7 (lib/saved-receipt.ts)
 *      photos: file provenance (AI / editor tags) — free, before Claude
 *   2. wallet / IP / global limits        — before Claude, which costs money
 *   3. read the receipt
 *      photo: Claude — authenticity, amounts that reconcile, confidence,
 *             total; stricter for digital receipts
 *      email: the DKIM signature, then Claude reads the verified text
 *   4. date window                         — no shoebox of old receipts, none from the future
 *   5. currency -> USD, then the USD caps
 *   6. brand match (an email's brand is its signature's); on Base, a brand
 *      with a Base stock
 *   7. fingerprint: the same receipt re-photographed or re-sent, from any wallet
 *      rate: the brand's, or on Base the Owner rate on part of it (lib/owner.ts)
 *      stock: the treasury holds enough of the brand's xStock to pay it. If
 *      not, the user still sees what it is worth (paused), and the receipt
 *      counts once toward that brand's demand (lib/store/demand.ts)
 *   8. insert — the database's unique indexes are the final, race-safe check
 */

import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { PublicKey } from '@solana/web3.js';
import {
  baseStockOn,
  baseTokenLabel,
  getBaseNetwork,
  parseBaseAddress,
  type BaseNetwork,
  type BaseStock,
} from '@stackd/base';
import { BRANDS, BRAND_BY_TICKER, type Brand } from '@stackd/solana';
import { DuplicateReceiptError } from '@stackd/solana/server';
import { checkBaseStock } from '../lib/base-stock.js';
import { baseEnabled, parseChain, type PayoutChain } from '../lib/chains.js';
import {
  ClaudeUnavailableError,
  ClaudeUnreadableError,
  extractEmailReceipt,
  extractReceipt,
} from '../lib/claude.js';
import {
  checkEligibility,
  checkIssuerCountry,
  declaredYes,
  locationOf,
  type RequestLocation,
} from '../lib/eligibility.js';
import { emailIdentityKeys, isEmailUpload, verifyReceiptEmail } from '../lib/email-receipt.js';
import { FxUnavailableError, UnsupportedCurrencyError, toUsd } from '../lib/fx.js';
import { matchBrand } from '../lib/match-brand.js';
import { OWNER_BONUS_POINTS, cashbackWithOwner, defaultOwnerDeps, ownerStatusFor } from '../lib/owner.js';
import { checkPayoutStock } from '../lib/inventory.js';
import { checkProvenance } from '../lib/provenance.js';
import {
  MAX_DIGITAL_RECEIPT_USD,
  RECEIPT_MAX_AGE_DAYS,
  checkReceiptDate,
  eligibleAmountUsd,
  normaliseReceiptNumber,
  onlineOrderKey,
  positiveNumberEnv,
  receiptFingerprint,
  sha256Hex,
} from '../lib/receipt-checks.js';
import { isSavedFor, savedEstimate } from '../lib/saved-receipt.js';
import { getDemand } from '../lib/store/demand.js';
import { getGuards, limits, type LimitKind } from '../lib/store/guards.js';
import { receiptStoreFor } from '../lib/store/stores.js';

// Vercel caps a function request body at 4.5 MB, multipart overhead included.
const MAX_BYTES = 4 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);

/** Below this, we do not trust the extraction enough to pay out. */
const MIN_CONFIDENCE = 0.7;

/**
 * Largest receipt we will honour, in USD. A blunt cap on how much a single
 * bad extraction can cost the treasury. Policy knob, not a law of nature.
 */
const MAX_RECEIPT_USD = positiveNumberEnv('MAX_RECEIPT_USD', 1000);

const DUPLICATE_REASON = 'This receipt has already been claimed.';

/** Verified but not paid, for another wallet or on the other chain. It can only pay where it was saved. */
const SAVED_ELSEWHERE_REASON =
  'This receipt was already checked for a different wallet or network. To claim it, send it again with the ones you used first.';

/**
 * The brands Stackd pays on Base `network`: those with a Base stock paid there.
 * "McDonald's, Amazon and Apple" on the test network.
 */
function baseBrandNames(network: BaseNetwork): string {
  const names = BRANDS.filter((b) => baseStockOn(b.slug, network)).map((b) => b.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('');
}

class UnsupportedTypeError extends Error {}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ACCEPTED_TYPES.has(file.mimetype) && !isEmailUpload(file)) {
      cb(new UnsupportedTypeError(`Unsupported file type: ${file.mimetype}`));
      return;
    }
    cb(null, true);
  },
});

/** Shape returned for every outcome, so the client has one parsing path. */
interface VerifyResponse {
  flagged: boolean;
  reason?: string;
  /** The chain the receipt would be paid on. Absent on requests refused before it was read. */
  chain?: PayoutChain;
  brand: string | null;
  ticker: string | null;
  amountUsd: number | null;
  confidence: number | null;
  /** Present only on an accepted receipt. The key POST /confirm-receipt needs. */
  receiptId?: string;
  /** Cashback rate for the matched brand, percent. */
  pctBack?: number;
  /** eligible USD * pctBack / 100. The frontend converts to shares via Jupiter. */
  cashbackUsd?: number;
  /**
   * Base only, present when part of the receipt earned the Owner rate: that
   * rate, percent, and the USD it applied to. cashbackUsd already includes it.
   */
  ownerPct?: number;
  ownerUsd?: number;
  /**
   * Present only when an online order was capped: the part of amountUsd that
   * earns cashback, and the cap that applied.
   */
  eligibleUsd?: number;
  digitalCapUsd?: number;
  /** Present when the receipt is an email whose DKIM signature verified. */
  verifiedBy?: { method: 'dkim'; domain: string };
  /** What Claude actually read, so the UI can show its working. */
  merchantName?: string;
  date?: string;
  currency?: string;
  /** The total as printed, in `currency`. amountUsd is this converted. */
  originalAmount?: number;
  /** Units of `currency` per 1 USD (ECB reference). 1 for USD receipts. */
  fxRate?: number;
  /** Publication date of fxRate. Null for USD receipts. */
  fxRateDate?: string | null;
  submissionsRemaining?: number;
  /**
   * The receipt verified, but its brand's payouts are paused while the
   * treasury restocks. Flagged, with no receiptId, but the reward fields are
   * filled in so the user can see what it is worth.
   */
  paused?: boolean;
  /** With paused: the last day, YYYY-MM-DD, this receipt still fits the date window. */
  resendBy?: string;
  /**
   * The receipt verified, but the share's issuer doesn't offer it in the
   * sender's country. Like paused: flagged, no receiptId, reward fields filled.
   */
  regionBlocked?: boolean;
}

/**
 * What can still earn the Owner rate for this wallet and stock this month: 0
 * unless the wallet is an Owner. Never fails the request: when status can't be
 * read, the receipt simply pays the brand's rate.
 */
async function ownerAllowanceUsd(wallet: string, stock: BaseStock): Promise<number> {
  const address = parseBaseAddress(wallet);
  if (!address) return 0;
  try {
    return (await ownerStatusFor(address, stock, defaultOwnerDeps())).remainingUsd;
  } catch (error) {
    console.warn('[stackd-api] owner status unavailable, paying the brand rate:', (error as Error).message);
    return 0;
  }
}

/** The last day a receipt dated `date` (YYYY-MM-DD) is still inside the date window. */
function lastDayInWindow(date: string): string {
  const day = Date.parse(`${date}T00:00:00Z`) + RECEIPT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  return new Date(day).toISOString().slice(0, 10);
}

function rejection(reason: string, extra: Partial<VerifyResponse> = {}): VerifyResponse {
  return {
    flagged: true,
    reason,
    brand: null,
    ticker: null,
    amountUsd: null,
    confidence: null,
    ...extra,
  };
}

function isValidSolanaWallet(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}

/** The wallet to pay, valid for the chain: a base58 key, or a checksummed 0x address. */
function walletFor(chain: PayoutChain, value: unknown): string | null {
  if (chain === 'base') return parseBaseAddress(value);
  return isValidSolanaWallet(value) ? value : null;
}

function limitMessage(limit: LimitKind, retryAfterMs: number | null): string {
  const minutes = Math.max(1, Math.ceil((retryAfterMs ?? 0) / 60_000));
  const wait = minutes >= 90 ? `about ${Math.ceil(minutes / 60)}h` : `about ${minutes} min`;
  switch (limit) {
    case 'wallet':
      return `That's ${limits.walletPerDay} receipts in 24 hours for this wallet. Try again in ${wait}.`;
    case 'ip':
      return `Too many receipts from this network. Try again in ${wait}.`;
    case 'global':
      return `Stackd is getting a lot of receipts right now. Try again in ${wait}.`;
  }
}

/** A receipt as either lane read it, ready for the checks they share. */
interface Reading {
  documentType: 'paper_receipt_photo' | 'digital_receipt' | 'verified_email';
  merchantName: string;
  totalAmount: number;
  currency: string;
  /** The purchase date as read, YYYY-MM-DD. */
  date: string;
  time: string;
  receiptNumber: string;
  confidence: number;
  /** Emails only: the date the brand signed it, which the date window uses. */
  signedDate?: string;
  /** Emails only: the brand the signature belongs to. */
  brand?: Brand;
  /** Emails only: identity keys of the email itself. */
  identityKeys?: string[];
  verifiedBy?: VerifyResponse['verifiedBy'];
}

/**
 * Claude answered but gave no usable reading. Counted against the sender, like
 * any other refusal: the call was paid for and the upload can cause it.
 */
const UNREADABLE_REASON =
  "We couldn't read a receipt in that file. Try a clear photo of the whole receipt.";

/**
 * What a lane hands back: a reading, or the response to send. `release` marks
 * our failure rather than the receipt's, so the user's attempt is handed back.
 */
type LaneResult =
  | { ok: true; reading: Reading }
  | { ok: false; status: number; reason: string; release?: boolean; seen?: Partial<VerifyResponse> };

export const verifyReceiptRouter = Router();

verifyReceiptRouter.post(
  '/verify-receipt',
  (req, res, next) => {
    upload.single('receipt')(req, res, (err: unknown) => {
      if (err instanceof UnsupportedTypeError) {
        res
          .status(415)
          .json(rejection('Upload a JPG, PNG or PDF receipt, or the receipt email as an .eml file.'));
        return;
      }
      if (err instanceof multer.MulterError) {
        const reason =
          err.code === 'LIMIT_FILE_SIZE'
            ? 'That file is over 4 MB. Try a photo instead of a full-resolution scan.'
            : `Upload failed: ${err.message}`;
        res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json(rejection(reason));
        return;
      }
      if (err) {
        next(err);
        return;
      }
      next();
    });
  },

  async (req: Request, res: Response) => {
    try {
      await handleVerify(req, res);
    } catch (error) {
      // Express 4 does not catch async errors; without this a storage outage
      // would leave the request hanging instead of failing.
      console.error('[stackd-api] verify-receipt failed:', error);
      if (!res.headersSent) {
        res.status(500).json(rejection('Something went wrong verifying that receipt.'));
      }
    }
  },
);

async function handleVerify(req: Request, res: Response): Promise<void> {
  // Taken before the Claude call, which can take several seconds: the date
  // window is measured from when the user submitted, not when we finished.
  const submittedAt = new Date();

  // --- 0. Chain, wallet, and who can be paid there -------------------------
  const chain = parseChain(req.body?.chain);
  if (!chain) {
    res.status(400).json(rejection('Choose Solana or Base for the payout.'));
    return;
  }
  if (chain === 'base' && !baseEnabled()) {
    res.status(400).json(rejection("Payouts on Base aren't open yet. Choose Solana for now."));
    return;
  }

  const walletAddress = walletFor(chain, req.body?.walletAddress);
  if (!walletAddress) {
    res
      .status(400)
      .json(rejection(`A valid ${chain === 'base' ? 'Base' : 'Solana'} wallet address is required.`));
    return;
  }

  const location = locationOf(req.headers);
  const eligibility = checkEligibility({
    ...location,
    chain,
    declaredNotUsPerson: declaredYes(req.body?.notUsPerson),
  });
  if (!eligibility.ok) {
    res.status(403).json(rejection(eligibility.reason));
    return;
  }

  if (!req.file) {
    res.status(400).json(rejection('No receipt was uploaded.'));
    return;
  }

  const guards = getGuards();
  const store = receiptStoreFor(chain);
  const isEmail = isEmailUpload(req.file);

  // --- 1. Exact re-upload: refuse before spending a Claude call on it ------
  const imageSha256 = sha256Hex(req.file.buffer);
  if (await store.findDuplicate({ imageSha256 })) {
    await answerDuplicate(res, { imageSha256 }, chain, walletAddress, location, submittedAt, {
      submissionsRemaining: await guards.walletRemaining(walletAddress),
    });
    return;
  }

  // AI-generation labels and desktop-editor stamps in the file itself. Free,
  // so it runs before the quota and the Claude call. Images and PDFs only:
  // an email's own signature is a far stronger check.
  if (!isEmail) {
    const provenance = checkProvenance(req.file.buffer);
    if (!provenance.ok) {
      console.warn(
        `[stackd-api] provenance refusal (${provenance.kind}: ${provenance.marker}) from ${walletAddress}`,
      );
      res.status(200).json(rejection(provenance.reason));
      return;
    }
  }

  // --- 2. Limits, before spending anything on the API ---------------------
  // req.ip honours TRUST_PROXY (see index.ts), so behind a proxy this is the
  // client, not the proxy — and cannot be spoofed when TRUST_PROXY is unset.
  const ip = req.ip ?? 'unknown';
  const attempt = await guards.tryAttempt(walletAddress, ip);
  if (!attempt.allowed || !attempt.token) {
    res.status(429).json(
      rejection(limitMessage(attempt.limit ?? 'global', attempt.retryAfterMs), {
        submissionsRemaining: await guards.walletRemaining(walletAddress),
      }),
    );
    return;
  }
  const submissionsRemaining = await guards.walletRemaining(walletAddress);

  // --- 3. Read the receipt ------------------------------------------------
  const lane = isEmail
    ? await readEmail(req.file.buffer, walletAddress)
    : await readPhoto(req.file.buffer, req.file.mimetype, walletAddress);

  if (!lane.ok) {
    if (lane.release) await guards.releaseAttempt(attempt.token);
    res.status(lane.status).json(
      rejection(lane.reason, {
        ...lane.seen,
        submissionsRemaining: lane.release
          ? await guards.walletRemaining(walletAddress)
          : submissionsRemaining,
      }),
    );
    return;
  }
  const reading = lane.reading;

  const seen = {
    merchantName: reading.merchantName,
    date: reading.date,
    currency: reading.currency,
    confidence: reading.confidence,
    submissionsRemaining,
  };

  // --- 4. Date window -----------------------------------------------------
  // An email's signing date is part of what the brand signed, so it decides
  // the window rather than the date read from the text.
  const dated = checkReceiptDate(reading.signedDate ?? reading.date, submittedAt);
  if (!dated.ok) {
    res.status(200).json(rejection(dated.reason, seen));
    return;
  }

  /**
   * --- 5. Currency -> USD ---------------------------------------------------
   * `totalAmount` is in whatever currency the receipt used; every check after
   * this point, and the payout, works in dollars.
   *
   * This must run BEFORE the MAX_RECEIPT_USD cap. Skipping it is not caught
   * by the cap: ¥900 of coffee (roughly $6) read as $900 slips under $1,000
   * and pays $36 at a 4% brand instead of about $0.24.
   *
   * Conversion is only as good as the `currency` Claude reports. "$" alone is
   * also CAD, AUD, SGD, HKD, MXN, TWD and others, so the extraction prompts
   * tell Claude to decide from the store's country, not the symbol.
   */
  let conversion;
  try {
    conversion = await toUsd(reading.totalAmount, reading.currency);
  } catch (error) {
    if (error instanceof UnsupportedCurrencyError) {
      res.status(200).json(rejection(error.message, seen));
      return;
    }
    // Could not price it. Our failure, not theirs — hand the quota slot back,
    // and never fall back to treating the total as dollars.
    await guards.releaseAttempt(attempt.token);
    const reason =
      error instanceof FxUnavailableError
        ? `${error.message} Try again shortly.`
        : 'Something went wrong converting that receipt.';
    res.status(502).json(rejection(reason, seen));
    return;
  }

  const amountUsd = Math.round(conversion.amountUsd * 100) / 100;
  const fx = {
    currency: conversion.currency,
    originalAmount: conversion.originalAmount,
    fxRate: conversion.rate,
    fxRateDate: conversion.rateDate,
  };

  if (amountUsd < 0.01) {
    res.status(200).json(
      rejection('That receipt total is too small to earn cashback.', { ...seen, ...fx }),
    );
    return;
  }

  if (amountUsd > MAX_RECEIPT_USD) {
    res.status(200).json(
      rejection(`Receipts over $${MAX_RECEIPT_USD.toLocaleString('en-US')} aren't accepted.`, {
        ...seen,
        ...fx,
      }),
    );
    return;
  }

  // --- 6. Brand -----------------------------------------------------------
  // An email's brand is the one whose key signed it, never the text inside.
  const match = reading.brand
    ? { brand: reading.brand, matchedOn: 'DKIM signature' }
    : matchBrand(reading.merchantName);
  if (!match) {
    res.status(200).json(
      rejection(`"${reading.merchantName}" isn't one of the brands Stackd supports yet.`, {
        ...seen,
        ...fx,
      }),
    );
    return;
  }

  // On Base, only brands with a Base stock paid on this network can pay. The
  // receipt itself is fine, so the attempt is handed back for a Solana claim.
  let baseTarget: BaseStock | null = null;
  if (chain === 'base') {
    const network = getBaseNetwork() ?? 'mainnet';
    baseTarget = baseStockOn(match.brand.slug, network) ?? null;
    if (!baseTarget) {
      await guards.releaseAttempt(attempt.token);
      res.status(200).json(
        rejection(
          `${match.brand.name} receipts pay out on Solana. On Base, Stackd pays ${baseBrandNames(network)} receipts.`,
          {
            ...seen,
            ...fx,
            brand: match.brand.name,
            submissionsRemaining: await guards.walletRemaining(walletAddress),
          },
        ),
      );
      return;
    }
  }
  /** The token this receipt is paid in: the Base stock on Base, the xStock on Solana. */
  const payoutTicker = baseTarget?.ticker ?? match.brand.ticker;
  /** What the user is told it is called: the Base Sepolia test token goes by its own symbol. */
  const payoutLabel = baseTarget ? baseTokenLabel(baseTarget.ticker, getBaseNetwork()) : payoutTicker;

  // --- 7. Fingerprint: same receipt, different photo or file, any wallet --
  // Keyed on the printed total, not the converted USD: the rate refreshes
  // daily, so a USD key would let the same receipt through again tomorrow.
  const identity = receiptFingerprint({
    brandSlug: match.brand.slug,
    date: dated.date,
    totalAmount: reading.totalAmount,
    currency: conversion.currency,
    receiptNumber: reading.receiptNumber,
    time: reading.time,
  });
  // A photo has to say which transaction it is. A verified email already
  // does: its signature is unique to it.
  if (!identity.ok && !reading.identityKeys?.length) {
    res.status(200).json(rejection(identity.reason, { ...seen, ...fx }));
    return;
  }
  // Online orders, by email or screenshot, also count once per order number.
  const orderKey =
    reading.documentType === 'paper_receipt_photo'
      ? null
      : onlineOrderKey(match.brand.slug, reading.receiptNumber);
  const fingerprints = [
    ...new Set([
      ...(reading.identityKeys ?? []),
      ...(orderKey ? [orderKey] : []),
      ...(identity.ok ? identity.fingerprints : []),
    ]),
  ];
  if (await store.findDuplicate({ fingerprints })) {
    await answerDuplicate(res, { fingerprints }, chain, walletAddress, location, submittedAt, { ...seen, ...fx });
    return;
  }

  // Online orders earn on at most MAX_DIGITAL_RECEIPT_USD (see eligibleAmountUsd).
  const { eligibleUsd, capped } = eligibleAmountUsd(amountUsd, reading.documentType);
  // On Base, an Owner of the brand's stock earns more on part of it.
  const rate = cashbackWithOwner(
    eligibleUsd,
    match.brand.pctBack,
    baseTarget ? await ownerAllowanceUsd(walletAddress, baseTarget) : 0,
  );
  const cashbackUsd = rate.cashbackUsd;
  const ownerFields =
    rate.ownerUsd > 0 ? { ownerPct: match.brand.pctBack + OWNER_BONUS_POINTS, ownerUsd: rate.ownerUsd } : {};

  /** What a verified receipt is worth, for an answer that can't be claimed. */
  const worth = {
    ...seen,
    ...fx,
    chain,
    brand: match.brand.name,
    ticker: payoutTicker,
    amountUsd,
    pctBack: match.brand.pctBack,
    cashbackUsd,
    ...ownerFields,
    ...(capped ? { eligibleUsd, digitalCapUsd: MAX_DIGITAL_RECEIPT_USD } : {}),
    ...(reading.verifiedBy ? { verifiedBy: reading.verifiedBy } : {}),
  };

  // --- 7a. Country: does the issuer offer this share where the user is? ----
  // Solana only; Base's own rule ran in step 0. Nothing is stored. Unlike an
  // empty treasury this is not ours to fix, and sending it again won't help,
  // so the attempt still counts.
  if (!baseTarget) {
    const here = checkIssuerCountry({ ...location, issuer: match.brand.issuer, ticker: payoutTicker });
    if (!here.ok) {
      res.status(200).json(rejection(here.reason, { ...worth, regionBlocked: true }));
      return;
    }
  }

  // --- 7b. Stock: can the treasury actually pay this brand? ---------------
  // Payouts send xStocks the treasury holds; nothing buys them on demand. An
  // out-of-stock brand is our shortfall, not the user's, so their attempt is
  // handed back and nothing is stored — the same receipt can be sent again
  // once restocked. When stock cannot be read, proceed: the transfer is the
  // real check and fails with nothing sent (see lib/inventory.ts).
  const stock = baseTarget
    ? await checkBaseStock(baseTarget, cashbackUsd)
    : await checkPayoutStock(match.brand, cashbackUsd);
  if (stock.ok === false) {
    await guards.releaseAttempt(attempt.token);
    console.warn(
      `[stackd-api] ${payoutTicker} out of stock: treasury holds ` +
        `${stock.heldShares}, payout needs ~${stock.neededShares.toFixed(8)}`,
    );
    // Counted once per receipt, as totals (lib/store/demand.ts). Bookkeeping
    // only: a failure here must not change what the user is told.
    await getDemand()
      .record({ ticker: payoutTicker, cashbackUsd, keys: fingerprints })
      .catch((error) => console.error('[stackd-api] paused-demand record failed:', error));
    // The receipt verified, so the user sees what it is worth; there is just
    // no receiptId to claim with. flagged stays true for any older client, and
    // 200 because the request itself succeeded: the pause is in the body.
    res.status(200).json(
      rejection(
        `Payouts in ${payoutLabel} are paused while we restock. Your receipt wasn't ` +
          'used up — send it again once they reopen.',
        {
          ...worth,
          paused: true,
          resendBy: lastDayInWindow(dated.date),
          submissionsRemaining: await guards.walletRemaining(walletAddress),
        },
      ),
    );
    return;
  }
  if (stock.ok === null) {
    console.warn(`[stackd-api] stock check skipped for ${payoutTicker}: ${stock.reason}`);
  }

  // --- 8. Accepted: persist before responding -----------------------------
  // The id we hand back is the idempotency key the payout keys off, so it has
  // to exist first. The insert is also the final duplicate check: two uploads
  // of one receipt racing each other cannot both land.
  const receiptId = randomUUID();
  try {
    await store.create({
      id: receiptId,
      chain,
      walletAddress,
      brandName: match.brand.name,
      brandTicker: payoutTicker,
      // The payout is computed from this, so it is the eligible amount; the full
      // total stays on record as originalAmount at fxRate.
      amountUsd: eligibleUsd,
      originalAmount: fx.originalAmount,
      originalCurrency: fx.currency,
      fxRate: fx.fxRate,
      fxRateDate: fx.fxRateDate,
      xstockAmount: null,
      // The rate the payout uses, so it matches this estimate.
      pctBack: rate.pctBack,
      imageUrl: null, // ROADMAP: store the image for disputes
      claudeConfidence: reading.confidence,
      imageSha256,
      fingerprint: fingerprints[0],
      fingerprints,
      receiptDate: dated.date,
      receiptNumber: identity.ok
        ? identity.receiptNumber
        : normaliseReceiptNumber(reading.receiptNumber) || null,
      receiptTime: identity.ok ? identity.receiptTime : null,
    });
  } catch (error) {
    if (error instanceof DuplicateReceiptError) {
      res.status(409).json(rejection(DUPLICATE_REASON, { ...seen, ...fx }));
      return;
    }
    throw error;
  }

  const response: VerifyResponse = {
    flagged: false,
    chain,
    receiptId,
    brand: match.brand.name,
    ticker: payoutTicker,
    amountUsd,
    pctBack: match.brand.pctBack,
    cashbackUsd,
    ...ownerFields,
    ...(capped ? { eligibleUsd, digitalCapUsd: MAX_DIGITAL_RECEIPT_USD } : {}),
    ...(reading.verifiedBy ? { verifiedBy: reading.verifiedBy } : {}),
    ...seen,
    ...fx,
  };

  res.status(200).json(response);
}

/**
 * A receipt seen before. If it was never paid, and this is the wallet and chain
 * it was saved for, the answer is its saved estimate, ready to claim unless the
 * share's issuer doesn't offer it where the user is now. Anything else is
 * refused as a duplicate.
 */
async function answerDuplicate(
  res: Response,
  keys: { imageSha256?: string; fingerprints?: string[] },
  chain: PayoutChain,
  walletAddress: string,
  location: RequestLocation,
  submittedAt: Date,
  seen: Partial<VerifyResponse>,
): Promise<void> {
  const saved = await receiptStoreFor(chain).findUnpaid(keys);
  const estimate = saved ? savedEstimate(saved) : null;
  if (!saved || !estimate) {
    res.status(409).json(rejection(DUPLICATE_REASON, seen));
    return;
  }
  if (!isSavedFor(saved, chain, walletAddress)) {
    res.status(409).json(rejection(SAVED_ELSEWHERE_REASON, seen));
    return;
  }
  // The same date window as any upload, so an estimate can't be kept for later.
  const dated = checkReceiptDate(saved.receiptDate ?? '', submittedAt);
  if (!dated.ok) {
    res.status(200).json(rejection(dated.reason, seen));
    return;
  }
  const response: VerifyResponse = {
    ...estimate,
    ...(seen.merchantName ? { merchantName: seen.merchantName } : {}),
    ...(seen.submissionsRemaining != null ? { submissionsRemaining: seen.submissionsRemaining } : {}),
  };
  const brand = chain === 'solana' ? BRAND_BY_TICKER[saved.brandTicker] : undefined;
  if (brand) {
    const here = checkIssuerCountry({ ...location, issuer: brand.issuer, ticker: brand.ticker });
    if (!here.ok) {
      // Still saved: without an id here it can't be claimed from this country.
      const { receiptId: _saved, ...worth } = response;
      res.status(200).json(rejection(here.reason, { ...worth, flagged: true, reason: here.reason, regionBlocked: true }));
      return;
    }
  }
  res.status(200).json(response);
}

// ---------------------------------------------------------------------------
// Photo lane: Claude judges the image
// ---------------------------------------------------------------------------

async function readPhoto(file: Buffer, mimeType: string, walletAddress: string): Promise<LaneResult> {
  let extraction;
  try {
    extraction = await extractReceipt(file, mimeType);
  } catch (error) {
    if (error instanceof ClaudeUnreadableError) {
      console.warn(`[stackd-api] unreadable photo from ${walletAddress}: ${error.message}`);
      return { ok: false, status: 200, reason: UNREADABLE_REASON };
    }
    // Our failure, not theirs — hand the quota slot back.
    if (error instanceof ClaudeUnavailableError) {
      return { ok: false, status: 502, reason: error.message, release: true };
    }
    console.error('[stackd-api] receipt extraction threw:', error);
    return {
      ok: false,
      status: 500,
      reason: 'Something went wrong verifying that receipt.',
      release: true,
    };
  }

  const seen = {
    merchantName: extraction.merchant_name,
    date: extraction.date,
    currency: extraction.currency,
    confidence: extraction.confidence,
  };
  const refuse = (reason: string): LaneResult => ({ ok: false, status: 200, reason, seen });

  if (extraction.document_type === 'other') {
    return refuse("That doesn't look like a receipt.");
  }

  // The signals are logged, never returned: telling a forger which detail gave
  // them away is a free lesson for the next attempt.
  const signals = extraction.fraud_signals.join('; ') || 'none listed';

  if (!extraction.looks_authentic) {
    console.warn(`[stackd-api] not authentic (${extraction.document_type}) from ${walletAddress}: ${signals}`);
    return refuse('This does not look like a genuine receipt.');
  }

  /**
   * Amounts that contradict each other refuse the receipt on any document
   * type, whatever the overall verdict. Editing the total is the cheapest
   * forgery there is, and in testing Claude named exactly that mismatch
   * ("line items 61,500 vs total 161,500") yet still leaned genuine overall.
   * Worded for the honest case — a misread digit — not as an accusation.
   */
  if (!extraction.totals_reconcile) {
    console.warn(`[stackd-api] totals do not reconcile from ${walletAddress}: ${signals}`);
    return refuse(
      "The amounts on this receipt don't add up. Try a sharper photo of the whole receipt.",
    );
  }

  /**
   * Online receipts are where the fakes are: a generator site or an image model
   * makes one in minutes, and there is no paper to check it against. So on a
   * digital receipt any sign of fabrication Claude reports is a refusal, even
   * when its overall verdict leans genuine; paper photos keep that overall
   * verdict. And a real online order always has an order number — without one
   * there is nothing that stops the same order being claimed twice.
   */
  if (extraction.document_type === 'digital_receipt') {
    if (extraction.fraud_signals.length > 0) {
      console.warn(`[stackd-api] digital receipt with fraud signals from ${walletAddress}: ${signals}`);
      return refuse('This does not look like a genuine receipt.');
    }
    if (!normaliseReceiptNumber(extraction.receipt_number)) {
      return refuse('Online receipts must show the order number. Include it in the screenshot.');
    }
  }

  if (extraction.confidence < MIN_CONFIDENCE) {
    return refuse("The receipt couldn't be read clearly enough. Try a sharper, flatter photo.");
  }

  if (!Number.isFinite(extraction.total_amount) || extraction.total_amount <= 0) {
    return refuse('No valid total could be read from this receipt.');
  }

  return {
    ok: true,
    reading: {
      documentType: extraction.document_type,
      merchantName: extraction.merchant_name,
      totalAmount: extraction.total_amount,
      currency: extraction.currency,
      date: extraction.date,
      time: extraction.time,
      receiptNumber: extraction.receipt_number,
      confidence: extraction.confidence,
    },
  };
}

// ---------------------------------------------------------------------------
// Email lane: the brand's signature proves it, Claude reads it
// ---------------------------------------------------------------------------

/**
 * A failed signature is refused, never handed to Claude to judge instead: an
 * email claiming to be from amazon.com whose signature breaks was almost
 * certainly edited, and the edit is exactly what pixels cannot reveal. The
 * refusal points to the photo lane, which keeps its own stricter checks and
 * the online-order cap.
 */
async function readEmail(raw: Buffer, walletAddress: string): Promise<LaneResult> {
  const verdict = await verifyReceiptEmail(raw);
  if (!verdict.ok) {
    if (verdict.kind === 'dns') {
      return { ok: false, status: 502, reason: verdict.reason, release: true };
    }
    console.warn(`[stackd-api] email refused (${verdict.kind}) from ${walletAddress}`);
    return { ok: false, status: 200, reason: verdict.reason };
  }

  if (!verdict.text) {
    return { ok: false, status: 200, reason: "That email doesn't contain a readable receipt." };
  }

  let extraction;
  try {
    extraction = await extractEmailReceipt({
      senderDomain: verdict.senderDomain,
      subject: verdict.subject,
      text: verdict.text,
    });
  } catch (error) {
    if (error instanceof ClaudeUnreadableError) {
      console.warn(`[stackd-api] unreadable email from ${walletAddress}: ${error.message}`);
      return { ok: false, status: 200, reason: UNREADABLE_REASON };
    }
    if (error instanceof ClaudeUnavailableError) {
      return { ok: false, status: 502, reason: error.message, release: true };
    }
    console.error('[stackd-api] email extraction threw:', error);
    return {
      ok: false,
      status: 500,
      reason: 'Something went wrong verifying that receipt.',
      release: true,
    };
  }

  const seen = {
    merchantName: extraction.merchant_name || verdict.brand.name,
    date: extraction.date,
    currency: extraction.currency,
    confidence: extraction.confidence,
  };
  const refuse = (reason: string): LaneResult => ({ ok: false, status: 200, reason, seen });

  if (extraction.email_kind === 'refund_or_cancellation') {
    return refuse("Refunds and cancelled orders don't earn cashback.");
  }
  if (extraction.email_kind !== 'purchase_receipt') {
    return refuse(
      `That email from ${verdict.brand.name} isn't a receipt. Upload the order confirmation or payment receipt.`,
    );
  }
  if (extraction.confidence < MIN_CONFIDENCE) {
    return refuse("The total in this email couldn't be read clearly enough.");
  }
  if (!Number.isFinite(extraction.total_amount) || extraction.total_amount <= 0) {
    return refuse('No valid total could be read from this email.');
  }

  console.info(
    `[stackd-api] DKIM-verified ${verdict.brand.ticker} email (${verdict.signingDomain}) from ${walletAddress}`,
  );

  return {
    ok: true,
    reading: {
      documentType: 'verified_email',
      merchantName: seen.merchantName,
      totalAmount: extraction.total_amount,
      currency: extraction.currency,
      date: extraction.date,
      time: extraction.time,
      receiptNumber: extraction.receipt_number,
      confidence: extraction.confidence,
      signedDate: verdict.signedAt ? verdict.signedAt.toISOString().slice(0, 10) : undefined,
      brand: verdict.brand,
      identityKeys: emailIdentityKeys({
        brandSlug: verdict.brand.slug,
        signatureIds: verdict.signatureIds,
        messageId: verdict.messageId,
      }),
      verifiedBy: { method: 'dkim', domain: verdict.signingDomain },
    },
  };
}

/**
 * Receipt persistence — the idempotency backbone for payouts.
 *
 * The shape mirrors the Prisma `Receipt` model from the project brief.
 *
 * Two implementations: `InMemoryReceiptStore` here (tests, local dev) and the
 * Postgres store in apps/api/src/lib/store/pg-receipt-store.ts, which the API
 * installs via `useReceiptStore` whenever DATABASE_URL is set — and requires on
 * mainnet. In-memory state dies on restart, taking the duplicate history and
 * payout records with it, which is not acceptable once money is real.
 *
 * `claimLeg` in Postgres is a conditional UPDATE rather than a read-then-write:
 *
 *   UPDATE stackd.receipts SET xstock_in_flight = true
 *   WHERE id = $1 AND tx_signature IS NULL AND NOT xstock_in_flight
 *   RETURNING id;
 *
 * so two concurrent confirms cannot both pass the check and both transfer.
 */

export type ReceiptStatus = 'pending' | 'confirmed' | 'failed';

/** The chain a receipt is paid on. Solana unless the user chose Base. */
export type PayoutChain = 'solana' | 'base';

export interface ReceiptRecord {
  id: string;
  /** Optional only so older rows and tests still fit; absent means Solana. */
  chain?: PayoutChain;
  /** On Solana a base58 public key; on Base a checksummed 0x address. */
  walletAddress: string;
  brandName: string;
  brandTicker: string;
  /** Converted from originalAmount at fxRate. Everything downstream pays on this. */
  amountUsd: number;
  /**
   * The audit trail for amountUsd: the total as printed, its currency, and the
   * rate it was converted at. Optional only so older rows and tests still fit.
   */
  originalAmount?: number;
  originalCurrency?: string;
  /** Units of originalCurrency per 1 USD. 1 for USD receipts. */
  fxRate?: number;
  /** Publication date of fxRate (YYYY-MM-DD). Null for USD receipts. */
  fxRateDate?: string | null;
  /**
   * Fraud controls. A receipt is identified two ways, and a store must refuse
   * a second receipt matching either — from ANY wallet, at ANY time:
   *   imageSha256  — the exact uploaded bytes (catches a straight re-upload)
   *   fingerprints — what the receipt says: merchant, date, total, and one key
   *                  per identifying detail (transaction number, time), so a
   *                  re-photographed copy matches even when one detail is read
   *                  differently the second time
   * `fingerprint` is the primary key of the set, kept on the receipt row.
   */
  imageSha256?: string;
  fingerprint?: string;
  fingerprints?: string[];
  /** Purchase date as printed (YYYY-MM-DD). */
  receiptDate?: string | null;
  receiptNumber?: string | null;
  /** Time of purchase, normalised HH:MM. */
  receiptTime?: string | null;
  xstockAmount: number | null;
  /**
   * The cashback rate this receipt pays at, percent, fixed when it is
   * verified. Above the brand's rate when part of it earned the Owner rate
   * (Base). Null on receipts from before the rate was stored: they pay at the
   * brand's rate.
   */
  pctBack?: number | null;
  /**
   * Base only: the payout in raw token units, as sent. Owner status compares
   * holdings in these units, so a corporate action that changes how many
   * shares a token is worth does not change whether a wallet kept its payout.
   */
  tokenAmountRaw?: string | null;
  imageUrl: string | null;
  claudeConfidence: number | null;
  status: ReceiptStatus;
  /** Stock payout signature (a transaction hash on Base). Non-null means this leg is already paid. */
  txSignature: string | null;
  /**
   * Base only: the hash of a signed stock transfer, stored before it is
   * broadcast and kept while its outcome is unknown. Cleared when the claim is
   * released, so a value here alongside a null txSignature is a payout to
   * reconcile on chain.
   */
  pendingTxHash?: string | null;
  createdAt: Date;
  confirmedAt: Date | null;
}

/** Which payout leg a claim refers to. A receipt has one: the stock payout. */
export type PayoutLeg = 'xstock';

/** Which identity a duplicate matched on. */
export type DuplicateKind = 'image' | 'fingerprint';

/** All identity keys of a receipt; older records carry only the primary one. */
export function fingerprintKeys(receipt: Pick<ReceiptRecord, 'fingerprint' | 'fingerprints'>): string[] {
  if (receipt.fingerprints?.length) return receipt.fingerprints;
  return receipt.fingerprint ? [receipt.fingerprint] : [];
}

export interface ReceiptStore {
  get(receiptId: string): Promise<ReceiptRecord | null>;

  /**
   * Has a receipt with this image, or matching ANY of these fingerprints,
   * been seen before, by anyone?
   */
  findDuplicate(keys: { imageSha256?: string; fingerprints?: string[] }): Promise<DuplicateKind | null>;

  /**
   * The receipt these keys match, when nothing has been sent for it: not paid,
   * no payout under way, none of unknown outcome. Null otherwise, and when the
   * keys match more than one receipt. A snapshot: {@link claimLeg} still
   * decides who may pay it.
   */
  findUnpaid(keys: { imageSha256?: string; fingerprints?: string[] }): Promise<ReceiptRecord | null>;

  /**
   * Insert a receipt. Throws {@link DuplicateReceiptError} when its image or
   * any of its fingerprints already exists — the insert itself is the
   * race-safe check, so two simultaneous submissions of one receipt cannot
   * both get through.
   */
  create(
    receipt: Omit<
      ReceiptRecord,
      'status' | 'txSignature' | 'createdAt' | 'confirmedAt'
    >,
  ): Promise<ReceiptRecord>;

  /**
   * Take exclusive ownership of one payout leg.
   *
   * Returns false when another caller already owns it or it is already paid.
   * This is what stops a double-click or a retried request from sending twice.
   */
  claimLeg(receiptId: string, leg: PayoutLeg): Promise<boolean>;

  /** Release a claim after a failed attempt so the user can retry. Clears pendingTxHash. */
  releaseLeg(receiptId: string, leg: PayoutLeg): Promise<void>;

  /** Store the hash of a signed stock transfer before it is broadcast (Base). */
  recordSentTx(receiptId: string, txHash: string): Promise<void>;

  /** Record a landed signature and close out the claim. */
  recordPayout(receiptId: string, leg: PayoutLeg, signature: string): Promise<void>;

  /** Record the resolved share quantity once pricing is known. */
  recordXStockAmount(receiptId: string, xstockAmount: number): Promise<void>;

  /** Base: record the payout in raw token units, once it is known. */
  recordTokenAmountRaw?(receiptId: string, raw: bigint): Promise<void>;
}

export class ReceiptNotFoundError extends Error {
  constructor(receiptId: string) {
    super(`No receipt found with id ${receiptId}`);
  }
}

export class DuplicateReceiptError extends Error {
  constructor(readonly kind: DuplicateKind) {
    super(`A receipt with the same ${kind === 'image' ? 'image' : 'details'} was already claimed.`);
  }
}

/**
 * In-memory store. Fine for tests and a single local process; everything is
 * lost on restart, including the duplicate history — use the Postgres store
 * (apps/api) anywhere real money moves.
 */
export class InMemoryReceiptStore implements ReceiptStore {
  private readonly rows = new Map<string, ReceiptRecord>();
  /** Legs currently mid-transfer, so a concurrent call cannot also send. */
  private readonly inFlight = new Set<string>();

  private key(receiptId: string, leg: PayoutLeg): string {
    return `${receiptId}:${leg}`;
  }

  async get(receiptId: string): Promise<ReceiptRecord | null> {
    return this.rows.get(receiptId) ?? null;
  }

  async findDuplicate(keys: {
    imageSha256?: string;
    fingerprints?: string[];
  }): Promise<DuplicateKind | null> {
    const wanted = new Set(keys.fingerprints ?? []);
    for (const row of this.rows.values()) {
      if (keys.imageSha256 && row.imageSha256 === keys.imageSha256) return 'image';
      if (fingerprintKeys(row).some((key) => wanted.has(key))) return 'fingerprint';
    }
    return null;
  }

  async findUnpaid(keys: { imageSha256?: string; fingerprints?: string[] }): Promise<ReceiptRecord | null> {
    const wanted = new Set(keys.fingerprints ?? []);
    const matches = [...this.rows.values()].filter(
      (row) =>
        (keys.imageSha256 != null && row.imageSha256 === keys.imageSha256) ||
        fingerprintKeys(row).some((key) => wanted.has(key)),
    );
    const row = matches.length === 1 ? matches[0] : undefined;
    if (!row || row.txSignature || row.pendingTxHash || this.inFlight.has(this.key(row.id, 'xstock'))) return null;
    return row;
  }

  async create(
    receipt: Omit<
      ReceiptRecord,
      'status' | 'txSignature' | 'createdAt' | 'confirmedAt'
    >,
  ): Promise<ReceiptRecord> {
    // Single-threaded, so check-then-insert is atomic here. Postgres relies on
    // its unique indexes instead.
    const duplicate = await this.findDuplicate({
      imageSha256: receipt.imageSha256,
      fingerprints: fingerprintKeys(receipt),
    });
    if (duplicate) throw new DuplicateReceiptError(duplicate);

    const row: ReceiptRecord = {
      ...receipt,
      status: 'pending',
      txSignature: null,
      createdAt: new Date(),
      confirmedAt: null,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async claimLeg(receiptId: string, leg: PayoutLeg): Promise<boolean> {
    const row = this.rows.get(receiptId);
    if (!row) throw new ReceiptNotFoundError(receiptId);

    if (row.txSignature) return false;

    const key = this.key(receiptId, leg);
    if (this.inFlight.has(key)) return false;

    this.inFlight.add(key);
    return true;
  }

  async releaseLeg(receiptId: string, leg: PayoutLeg): Promise<void> {
    this.inFlight.delete(this.key(receiptId, leg));
    const row = this.rows.get(receiptId);
    if (row) row.pendingTxHash = null;
  }

  async recordSentTx(receiptId: string, txHash: string): Promise<void> {
    const row = this.rows.get(receiptId);
    if (!row) throw new ReceiptNotFoundError(receiptId);
    row.pendingTxHash = txHash;
  }

  async recordPayout(receiptId: string, leg: PayoutLeg, signature: string): Promise<void> {
    const row = this.rows.get(receiptId);
    if (!row) throw new ReceiptNotFoundError(receiptId);

    row.txSignature = signature;
    row.pendingTxHash = null;
    row.status = 'confirmed';
    row.confirmedAt = new Date();

    this.inFlight.delete(this.key(receiptId, leg));
  }

  async recordXStockAmount(receiptId: string, xstockAmount: number): Promise<void> {
    const row = this.rows.get(receiptId);
    if (!row) throw new ReceiptNotFoundError(receiptId);
    row.xstockAmount = xstockAmount;
  }

  async recordTokenAmountRaw(receiptId: string, raw: bigint): Promise<void> {
    const row = this.rows.get(receiptId);
    if (!row) throw new ReceiptNotFoundError(receiptId);
    row.tokenAmountRaw = raw.toString();
  }

  /** Test seam. */
  __reset(): void {
    this.rows.clear();
    this.inFlight.clear();
  }
}

let activeStore: ReceiptStore = new InMemoryReceiptStore();

/**
 * Swap the process-wide store. apps/api calls this at boot with the Postgres
 * store when DATABASE_URL is set; everything that holds `defaultReceiptStore`
 * follows automatically, because it delegates rather than being an instance.
 */
export function useReceiptStore(store: ReceiptStore): void {
  activeStore = store;
}

/** Process-wide default. Delegates to whatever {@link useReceiptStore} set. */
export const defaultReceiptStore: ReceiptStore = {
  get: (id) => activeStore.get(id),
  findDuplicate: (keys) => activeStore.findDuplicate(keys),
  findUnpaid: (keys) => activeStore.findUnpaid(keys),
  create: (receipt) => activeStore.create(receipt),
  claimLeg: (id, leg) => activeStore.claimLeg(id, leg),
  releaseLeg: (id, leg) => activeStore.releaseLeg(id, leg),
  recordSentTx: (id, hash) => activeStore.recordSentTx(id, hash),
  recordPayout: (id, leg, sig) => activeStore.recordPayout(id, leg, sig),
  recordXStockAmount: (id, amount) => activeStore.recordXStockAmount(id, amount),
  recordTokenAmountRaw: async (id, raw) => {
    await activeStore.recordTokenAmountRaw?.(id, raw);
  },
};

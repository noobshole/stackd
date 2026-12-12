/**
 * Postgres implementation of the ReceiptStore (table stackd.receipts).
 *
 * The two properties that matter, both enforced by the database rather than by
 * application code, so they hold across restarts and across instances:
 *   - duplicates: a unique index on image_sha256, and a primary key on every
 *     fingerprint in stackd.receipt_fingerprints (one row per identity key)
 *   - exactly-once payout legs: claimLeg is a single conditional UPDATE
 *
 * Duplicates are checked across chains: a receipt paid on Solana cannot be
 * paid again on Base. The `cluster` column is the scope that separates real
 * money from test runs ('mainnet' on either chain, 'devnet' for Solana devnet
 * and Base Sepolia), and `chain` records where the receipt is paid.
 */

import {
  DuplicateReceiptError,
  ReceiptNotFoundError,
  fingerprintKeys,
  getCluster,
  type Cluster,
  type DuplicateKind,
  type PayoutChain,
  type PayoutLeg,
  type ReceiptRecord,
  type ReceiptStore,
} from '@stackd/solana/server';
import { getPool, uniqueViolation } from './db.js';

type NewReceipt = Parameters<ReceiptStore['create']>[0];

interface Row {
  id: string;
  chain: PayoutChain;
  wallet_address: string;
  brand_name: string;
  brand_ticker: string;
  amount_usd: string;
  original_amount: string | null;
  original_currency: string | null;
  fx_rate: string | null;
  fx_rate_date: string | null; // 'YYYY-MM-DD' — see the DATE parser in db.ts
  xstock_amount: number | null;
  pct_back: string | null;
  token_amount_raw: string | null;
  image_url: string | null;
  claude_confidence: number | null;
  status: ReceiptRecord['status'];
  tx_signature: string | null;
  pending_tx_hash: string | null;
  xstock_in_flight: boolean;
  created_at: Date;
  confirmed_at: Date | null;
  image_sha256: string | null;
  fingerprint: string | null;
  receipt_date: string | null;
  receipt_number: string | null;
  receipt_time: string | null;
}

const num = (v: string | null) => (v == null ? undefined : Number(v));

function toRecord(r: Row): ReceiptRecord {
  return {
    id: r.id,
    chain: r.chain,
    walletAddress: r.wallet_address,
    brandName: r.brand_name,
    brandTicker: r.brand_ticker,
    amountUsd: Number(r.amount_usd), // numeric comes back as a string
    originalAmount: num(r.original_amount),
    originalCurrency: r.original_currency ?? undefined,
    fxRate: num(r.fx_rate),
    fxRateDate: r.fx_rate_date,
    xstockAmount: r.xstock_amount,
    pctBack: num(r.pct_back) ?? null,
    tokenAmountRaw: r.token_amount_raw,
    imageUrl: r.image_url,
    claudeConfidence: r.claude_confidence,
    status: r.status,
    txSignature: r.tx_signature,
    pendingTxHash: r.pending_tx_hash,
    createdAt: r.created_at,
    confirmedAt: r.confirmed_at,
    imageSha256: r.image_sha256 ?? undefined,
    fingerprint: r.fingerprint ?? undefined,
    receiptDate: r.receipt_date,
    receiptNumber: r.receipt_number,
    receiptTime: r.receipt_time,
  };
}

/**
 * Scoped to one cluster. Devnet and mainnet share the database, and the
 * duplicate check must not reach across: the receipt used in a devnet test run
 * has to stay claimable on mainnet. Within a cluster it does reach across
 * chains (see the top of this file).
 */
export class PgReceiptStore implements ReceiptStore {
  constructor(private readonly cluster: Cluster = getCluster()) {}

  async get(receiptId: string): Promise<ReceiptRecord | null> {
    const { rows } = await getPool().query<Row>('select * from stackd.receipts where id = $1', [
      receiptId,
    ]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async findDuplicate(keys: {
    imageSha256?: string;
    fingerprints?: string[];
  }): Promise<DuplicateKind | null> {
    const fingerprints = keys.fingerprints ?? [];
    if (!keys.imageSha256 && fingerprints.length === 0) return null;
    const { rows } = await getPool().query<{ image: boolean; fingerprint: boolean }>(
      `select
         exists (select 1 from stackd.receipts
                  where cluster = $1 and image_sha256 = $2) as image,
         exists (select 1 from stackd.receipt_fingerprints
                  where cluster = $1 and fingerprint = any($3::text[])) as fingerprint`,
      [this.cluster, keys.imageSha256 ?? null, fingerprints],
    );
    if (rows[0].image) return 'image';
    return rows[0].fingerprint ? 'fingerprint' : null;
  }

  async findUnpaid(keys: { imageSha256?: string; fingerprints?: string[] }): Promise<ReceiptRecord | null> {
    const fingerprints = keys.fingerprints ?? [];
    if (!keys.imageSha256 && fingerprints.length === 0) return null;
    const { rows } = await getPool().query<Row>(
      `select * from stackd.receipts
        where cluster = $1
          and (image_sha256 = $2
               or id in (select receipt_id from stackd.receipt_fingerprints
                          where cluster = $1 and fingerprint = any($3::text[])))
        limit 2`,
      [this.cluster, keys.imageSha256 ?? null, fingerprints],
    );
    const row = rows.length === 1 ? rows[0] : undefined;
    if (!row || row.tx_signature || row.pending_tx_hash || row.xstock_in_flight) return null;
    return toRecord(row);
  }

  /**
   * The receipt and all of its fingerprints land in one transaction: if any
   * key already exists, the primary key rejects it and nothing is kept.
   */
  async create(receipt: NewReceipt): Promise<ReceiptRecord> {
    const client = await getPool().connect();
    try {
      await client.query('begin');
      const { rows } = await client.query<Row>(
        `insert into stackd.receipts (
           id, wallet_address, brand_name, brand_ticker, amount_usd,
           original_amount, original_currency, fx_rate, fx_rate_date,
           xstock_amount, image_url, claude_confidence,
           image_sha256, fingerprint, receipt_date, receipt_number, cluster, receipt_time, chain,
           pct_back
         ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         returning *`,
        [
          receipt.id,
          receipt.walletAddress,
          receipt.brandName,
          receipt.brandTicker,
          receipt.amountUsd,
          receipt.originalAmount ?? null,
          receipt.originalCurrency ?? null,
          receipt.fxRate ?? null,
          receipt.fxRateDate ?? null,
          receipt.xstockAmount,
          receipt.imageUrl,
          receipt.claudeConfidence,
          receipt.imageSha256 ?? null,
          receipt.fingerprint ?? null,
          receipt.receiptDate ?? null,
          receipt.receiptNumber ?? null,
          this.cluster,
          receipt.receiptTime ?? null,
          receipt.chain ?? 'solana',
          receipt.pctBack ?? null,
        ],
      );
      const keys = fingerprintKeys(receipt);
      if (keys.length > 0) {
        await client.query(
          `insert into stackd.receipt_fingerprints (cluster, fingerprint, receipt_id)
           select $1, unnest($2::text[]), $3`,
          [this.cluster, keys, receipt.id],
        );
      }
      await client.query('commit');
      return toRecord(rows[0]);
    } catch (error) {
      await client.query('rollback').catch(() => {});
      const index = uniqueViolation(error);
      if (index != null) {
        throw new DuplicateReceiptError(index.includes('image') ? 'image' : 'fingerprint');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async claimLeg(receiptId: string, _leg: PayoutLeg): Promise<boolean> {
    const { rowCount } = await getPool().query(
      `update stackd.receipts set xstock_in_flight = true
        where id = $1 and tx_signature is null and not xstock_in_flight
        returning id`,
      [receiptId],
    );
    if (rowCount) return true;

    // Lost the race, already paid, or missing — only the last is an error.
    if (!(await this.get(receiptId))) throw new ReceiptNotFoundError(receiptId);
    return false;
  }

  async releaseLeg(receiptId: string, _leg: PayoutLeg): Promise<void> {
    await getPool().query(
      'update stackd.receipts set xstock_in_flight = false, pending_tx_hash = null where id = $1',
      [receiptId],
    );
  }

  /** Only while a claim is held, so a caller that lost its claim cannot overwrite the hash. */
  async recordSentTx(receiptId: string, txHash: string): Promise<void> {
    const { rowCount } = await getPool().query(
      `update stackd.receipts set pending_tx_hash = $2
        where id = $1 and xstock_in_flight and tx_signature is null`,
      [receiptId, txHash],
    );
    if (!rowCount) throw new ReceiptNotFoundError(receiptId);
  }

  async recordPayout(receiptId: string, _leg: PayoutLeg, signature: string): Promise<void> {
    const { rowCount } = await getPool().query(
      `update stackd.receipts
          set tx_signature = $2, xstock_in_flight = false, pending_tx_hash = null,
              status = 'confirmed', confirmed_at = now()
        where id = $1`,
      [receiptId, signature],
    );
    if (!rowCount) throw new ReceiptNotFoundError(receiptId);
  }

  async recordXStockAmount(receiptId: string, xstockAmount: number): Promise<void> {
    await getPool().query('update stackd.receipts set xstock_amount = $2 where id = $1', [
      receiptId,
      xstockAmount,
    ]);
  }

  async recordTokenAmountRaw(receiptId: string, raw: bigint): Promise<void> {
    await getPool().query('update stackd.receipts set token_amount_raw = $2 where id = $1', [
      receiptId,
      raw.toString(),
    ]);
  }
}

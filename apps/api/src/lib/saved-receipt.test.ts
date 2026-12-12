/**
 * A receipt that was verified but never paid: its wallet can pick it up again,
 * and nobody can be paid twice for it.
 *
 * Run: npm test --workspace=@stackd/api
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { InMemoryReceiptStore, type ReceiptRecord } from '@stackd/solana/server';
import { cashbackWithOwner } from './owner.js';
import { isSavedFor, savedEstimate } from './saved-receipt.js';

const WALLET = '0x52908400098527886E0F7030069857D2E4169EE7';
const OTHER = '0x8617E340B3D01FA5F11F306F4090FD50E238070D';
const IMAGE = 'a'.repeat(64);
const KEY = 'mcdonalds|2026-12-12|59001|IDR|t:11:56';

type NewReceipt = Parameters<InMemoryReceiptStore['create']>[0];

const mcd = (over: Partial<NewReceipt> = {}): NewReceipt => ({
  id: 'r1',
  chain: 'base',
  walletAddress: WALLET,
  brandName: "McDonald's",
  brandTicker: 'MCDc',
  amountUsd: 3.21,
  originalAmount: 59001,
  originalCurrency: 'IDR',
  fxRate: 18391,
  fxRateDate: '2026-12-11',
  pctBack: 4,
  xstockAmount: null,
  imageUrl: null,
  claudeConfidence: 0.85,
  imageSha256: IMAGE,
  fingerprint: KEY,
  fingerprints: [KEY],
  receiptDate: '2026-12-12',
  ...over,
});

describe('test_find_unpaid', () => {
  let store: InMemoryReceiptStore;
  beforeEach(async () => {
    store = new InMemoryReceiptStore();
    await store.create(mcd());
  });

  it('finds a verified receipt by its file and by its details', async () => {
    assert.equal((await store.findUnpaid({ imageSha256: IMAGE }))?.id, 'r1');
    assert.equal((await store.findUnpaid({ fingerprints: ['other', KEY] }))?.id, 'r1');
    assert.equal(await store.findUnpaid({ imageSha256: 'b'.repeat(64) }), null);
    assert.equal(await store.findUnpaid({}), null);
  });

  it('still counts as a duplicate, so no second receipt can be saved', async () => {
    assert.equal(await store.findDuplicate({ imageSha256: IMAGE }), 'image');
    await assert.rejects(store.create(mcd({ id: 'r2' })));
  });

  it('hides it while a payout is under way, and shows it again if that failed', async () => {
    assert.equal(await store.claimLeg('r1', 'xstock'), true);
    assert.equal(await store.findUnpaid({ imageSha256: IMAGE }), null);
    await store.releaseLeg('r1', 'xstock');
    assert.equal((await store.findUnpaid({ imageSha256: IMAGE }))?.id, 'r1');
  });

  it('hides it when a transfer was sent and its outcome is unknown', async () => {
    await store.claimLeg('r1', 'xstock');
    await store.recordSentTx('r1', '0xabc');
    assert.equal(await store.findUnpaid({ imageSha256: IMAGE }), null);
  });

  it('never finds a paid receipt', async () => {
    await store.claimLeg('r1', 'xstock');
    await store.recordPayout('r1', 'xstock', '0xabc');
    assert.equal(await store.findUnpaid({ imageSha256: IMAGE }), null);
    assert.equal(await store.findUnpaid({ fingerprints: [KEY] }), null);
  });

  it('finds nothing when the details match two receipts', async () => {
    await store.create(mcd({ id: 'r2', imageSha256: 'b'.repeat(64), fingerprint: 'k2', fingerprints: ['k2'] }));
    assert.equal(await store.findUnpaid({ fingerprints: [KEY, 'k2'] }), null);
  });
});

describe('test_saved_estimate', () => {
  const before = process.env.BASE_NETWORK;
  beforeEach(() => {
    process.env.BASE_NETWORK = 'sepolia';
  });
  afterEach(() => {
    if (before === undefined) delete process.env.BASE_NETWORK;
    else process.env.BASE_NETWORK = before;
  });

  const saved = (over: Partial<NewReceipt> = {}): ReceiptRecord => ({
    ...mcd(over),
    status: 'pending',
    txSignature: null,
    createdAt: new Date(),
    confirmedAt: null,
  });

  it('gives back what the receipt was accepted with', () => {
    const e = savedEstimate(saved());
    assert.equal(e?.flagged, false);
    assert.equal(e?.receiptId, 'r1');
    assert.equal(e?.brand, "McDonald's");
    assert.equal(e?.ticker, 'MCDc');
    assert.equal(e?.amountUsd, 3.21);
    assert.equal(e?.pctBack, 4);
    assert.equal(e?.cashbackUsd, 0.1284);
    assert.equal(e?.originalAmount, 59001);
    assert.equal(e?.currency, 'IDR');
    assert.equal(e?.ownerPct, undefined);
    assert.equal(e?.eligibleUsd, undefined);
  });

  it('keeps the Owner rate, on all or part of the receipt', () => {
    for (const allowance of [250, 30]) {
      const rate = cashbackWithOwner(100, 4, allowance);
      const e = savedEstimate(
        saved({ amountUsd: 100, originalAmount: 100, originalCurrency: 'USD', fxRate: 1, pctBack: rate.pctBack }),
      );
      assert.equal(e?.cashbackUsd, rate.cashbackUsd);
      assert.equal(e?.ownerUsd, rate.ownerUsd);
      assert.equal(e?.ownerPct, 5);
      assert.equal(e?.pctBack, 4);
    }
  });

  it('keeps the online-order cap', () => {
    const e = savedEstimate(
      saved({ brandTicker: 'AMZNc', brandName: 'Amazon', amountUsd: 100, originalAmount: 180, originalCurrency: 'USD', fxRate: 1, pctBack: 2 }),
    );
    assert.equal(e?.amountUsd, 180);
    assert.equal(e?.eligibleUsd, 100);
    assert.equal(e?.cashbackUsd, 2);
  });

  it('gives nothing back for a brand its chain no longer pays', () => {
    assert.equal(savedEstimate(saved({ brandTicker: 'GONEc' })), null);
    process.env.BASE_NETWORK = 'mainnet';
    assert.equal(savedEstimate(saved()), null, "McDonald's is paid on the test network only");
  });

  it('belongs to one wallet on one chain', () => {
    assert.equal(isSavedFor(saved(), 'base', WALLET), true);
    assert.equal(isSavedFor(saved(), 'base', OTHER), false);
    assert.equal(isSavedFor(saved(), 'solana', WALLET), false);
    assert.equal(isSavedFor(saved({ chain: undefined }), 'solana', WALLET), true);
  });
});

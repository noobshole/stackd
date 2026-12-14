/**
 * The issuer's country list on the real routes: a saved receipt is neither
 * offered nor paid where the issuer doesn't offer the share, and one already
 * paid still answers with its transaction.
 *
 * In-memory store, no chain and no Claude call: every case ends before either.
 *
 * Run: npm test --workspace=@stackd/api
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';

import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

process.env.SOLANA_CLUSTER = 'devnet';
process.env.DATABASE_URL = '';
// The payout code reads both before it finds a receipt already paid. Neither is
// used here: the address answers nothing and the key is made up on each run.
process.env.HELIUS_DEVNET_RPC_URL = 'http://127.0.0.1:9';
process.env.TREASURY_PRIVATE_KEY = bs58.encode(Keypair.generate().secretKey);
delete process.env.TREASURY_PUBLIC_KEY;

const { default: express } = await import('express');
const { defaultReceiptStore } = await import('@stackd/solana/server');
const { verifyReceiptRouter } = await import('./verify-receipt.js');
const { confirmReceiptRouter } = await import('./confirm-receipt.js');
const { sha256Hex } = await import('../lib/receipt-checks.js');

const WALLET = '11111111111111111111111111111112';
let server: Server;
let url = '';

before(async () => {
  const app = express();
  app.use(express.json(), verifyReceiptRouter, confirmReceiptRouter);
  await new Promise<void>((done) => {
    server = app.listen(0, done);
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => void server.close());

/** A McDonald's receipt verified earlier and never paid. */
async function saved(file: Buffer): Promise<string> {
  const id = randomUUID();
  await defaultReceiptStore.create({
    id,
    chain: 'solana',
    walletAddress: WALLET,
    brandName: "McDonald's",
    brandTicker: 'MCDx',
    amountUsd: 3,
    xstockAmount: null,
    imageUrl: null,
    claudeConfidence: 0.9,
    imageSha256: sha256Hex(file),
    fingerprint: id,
    fingerprints: [id],
    receiptDate: new Date().toISOString().slice(0, 10),
  });
  return id;
}

async function upload(file: Buffer, country: string) {
  const form = new FormData();
  form.set('chain', 'solana');
  form.set('walletAddress', WALLET);
  form.set('receipt', new Blob([new Uint8Array(file)], { type: 'image/jpeg' }), 'receipt.jpg');
  const res = await fetch(`${url}/verify-receipt`, {
    method: 'POST',
    headers: { 'x-vercel-ip-country': country },
    body: form,
  });
  return (await res.json()) as Record<string, unknown>;
}

async function claim(receiptId: string, country: string) {
  const res = await fetch(`${url}/confirm-receipt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vercel-ip-country': country },
    body: JSON.stringify({ receiptId }),
  });
  return { status: res.status, body: (await res.json()) as { error?: string; xstock?: { signature: string } } };
}

describe('test_issuer_country_on_the_routes', () => {
  it('offers a saved receipt again where the share is offered', async () => {
    const file = Buffer.from(randomUUID());
    const id = await saved(file);
    const answer = await upload(file, 'ID');
    assert.equal(answer.flagged, false);
    assert.equal(answer.receiptId, id);
  });

  it('shows what a saved receipt is worth, with nothing to claim, where it is not', async () => {
    const file = Buffer.from(randomUUID());
    await saved(file);
    const answer = await upload(file, 'GB');
    assert.equal(answer.flagged, true);
    assert.equal(answer.regionBlocked, true);
    assert.equal(answer.receiptId, undefined);
    assert.equal(answer.cashbackUsd, 0.12);
  });

  it('refuses the claim there, and leaves the receipt unpaid', async () => {
    const id = await saved(Buffer.from(randomUUID()));
    const { status, body } = await claim(id, 'US');
    assert.equal(status, 403);
    assert.match(body.error ?? '', /can't be paid out in your country/);
    assert.ok(!(await defaultReceiptStore.get(id))?.txSignature);
  });

  it('answers a receipt already paid with its transaction, from anywhere', async () => {
    const id = await saved(Buffer.from(randomUUID()));
    assert.equal(await defaultReceiptStore.claimLeg(id, 'xstock'), true);
    await defaultReceiptStore.recordPayout(id, 'xstock', 'test-signature');
    const { status, body } = await claim(id, 'US');
    assert.equal(status, 200);
    assert.equal(body.xstock?.signature, 'test-signature');
  });
});

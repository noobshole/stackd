/**
 * Devnet setup for the end-to-end run. Devnet only, idempotent, dry run unless
 * --execute is passed.
 *
 *   1. Treasury keypair. Generated and written straight into apps/api/.env if
 *      TREASURY_PRIVATE_KEY is empty — the secret is never printed.
 *   2. SOL for the treasury (fees + recipient ATA rent), from the devnet funder.
 *   3. One Token-2022 stand-in per xStock. Backed and Backpack only deploy on
 *      mainnet, so each stand-in mirrors the real mint's decimals and live
 *      Scaled UI multiplier (read from mainnet), and the treasury is stocked
 *      with inventory. NFLXx's 10x multiplier makes this a real on-chain test
 *      of the raw-amount maths, not just a transfer.
 *
 * Writes packages/solana/src/devnet-mints.ts.
 *
 *   npm run devnet:setup
 *   npm run devnet:setup -- --execute
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  type Connection,
} from '@solana/web3.js';
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createInitializeScaledUiAmountConfigInstruction,
  createMintToCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMint,
  getMintLen,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { BRANDS } from '../../packages/solana/src/brands.js';
import { DEVNET_MINTS } from '../../packages/solana/src/devnet-mints.js';
import { fetchScaledUiAmountStates, toRawAmount } from '../../packages/solana/src/scaled-amount.js';
import {
  banner,
  fail,
  getConnection,
  loadKeypair,
  requireConfirm,
  requireKeypair,
  writeEnvVars,
} from '../_shared.js';

/** Treasury targets. Topped up to these, never beyond. */
const TREASURY_SOL = 0.5;
const INVENTORY_SHARES = 10; // displayed shares per xStock

const MINTS_FILE = path.resolve(__dirname, '../../packages/solana/src/devnet-mints.ts');

const explorer = (a: string) => `https://explorer.solana.com/address/${a}?cluster=devnet`;

async function rawBalance(connection: Connection, account: PublicKey): Promise<bigint> {
  const info = await connection.getTokenAccountBalance(account).catch(() => null);
  return info ? BigInt(info.value.amount) : 0n;
}

async function send(connection: Connection, tx: Transaction, signers: Keypair[]) {
  return sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' });
}

async function main(): Promise<void> {
  const devnet = getConnection('devnet');
  const mainnet = getConnection('mainnet'); // read-only: real decimals and multipliers
  const payer = requireKeypair('DEVNET_FUNDER_PRIVATE_KEY', 'devnet funder for the setup');

  const hasTreasury = Boolean(process.env.TREASURY_PRIVATE_KEY?.trim());
  const existingTreasury = hasTreasury ? loadKeypair('TREASURY_PRIVATE_KEY') : null;

  // Real mint state, read once from mainnet.
  const realMints = BRANDS.map((b) => new PublicKey(b.mint));
  const multipliers = await fetchScaledUiAmountStates(mainnet, realMints);
  const real = await Promise.all(
    BRANDS.map(async (b) => {
      const info = await getMint(mainnet, new PublicKey(b.mint), 'confirmed', TOKEN_2022_PROGRAM_ID);
      if (info.decimals !== b.decimals) {
        throw new Error(`${b.ticker}: brands.ts says ${b.decimals} decimals, mainnet says ${info.decimals}.`);
      }
      return { brand: b, multiplier: multipliers.get(b.mint)?.multiplier ?? 1 };
    }),
  );

  banner('Devnet setup for the E2E run', 'devnet', {
    'payer': payer.publicKey.toBase58(),
    'treasury': existingTreasury?.publicKey.toBase58() ?? '(will be generated into .env)',
    'stand-ins': real.map((r) => `${r.brand.ticker}×${r.multiplier}`).join(' '),
    'targets': `${TREASURY_SOL} SOL, ${INVENTORY_SHARES} shares each`,
  });

  if (!requireConfirm('--execute')) return;

  // --- 1. Treasury ------------------------------------------------------------
  let treasury = existingTreasury;
  if (!treasury) {
    treasury = Keypair.generate();
    writeEnvVars({
      TREASURY_PRIVATE_KEY: bs58.encode(treasury.secretKey),
      TREASURY_PUBLIC_KEY: treasury.publicKey.toBase58(),
    });
    console.log(`  treasury       generated -> apps/api/.env (secret not printed)`);
  }
  console.log(`  treasury       ${treasury.publicKey.toBase58()}`);

  // --- 2. SOL -------------------------------------------------------------------
  const lamports = await devnet.getBalance(treasury.publicKey);
  const wantLamports = Math.round(TREASURY_SOL * 1e9);
  if (lamports < wantLamports * 0.8) {
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: treasury.publicKey,
        lamports: wantLamports - lamports,
      }),
    );
    await send(devnet, tx, [payer]);
  }
  console.log(`  SOL            ${(await devnet.getBalance(treasury.publicKey)) / 1e9}`);

  // --- 3. xStock stand-ins --------------------------------------------------
  const mints: Record<string, string> = {};
  for (const { brand, multiplier } of real) {
    let mintKey: PublicKey | null = null;
    const known = DEVNET_MINTS[brand.ticker];
    if (known && (await devnet.getAccountInfo(new PublicKey(known)))) {
      mintKey = new PublicKey(known);
    }

    if (!mintKey) {
      const mint = Keypair.generate();
      const space = getMintLen([ExtensionType.ScaledUiAmountConfig]);
      const rent = await devnet.getMinimumBalanceForRentExemption(space);
      const tx = new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: payer.publicKey,
          newAccountPubkey: mint.publicKey,
          space,
          lamports: rent,
          programId: TOKEN_2022_PROGRAM_ID,
        }),
        // The extension must be initialised before the mint itself.
        createInitializeScaledUiAmountConfigInstruction(
          mint.publicKey,
          payer.publicKey,
          multiplier,
          TOKEN_2022_PROGRAM_ID,
        ),
        createInitializeMint2Instruction(
          mint.publicKey,
          brand.decimals,
          payer.publicKey,
          null,
          TOKEN_2022_PROGRAM_ID,
        ),
      );
      await send(devnet, tx, [payer, mint]);
      mintKey = mint.publicKey;
    }
    mints[brand.ticker] = mintKey.toBase58();

    // Inventory, in displayed shares — so the raw amount goes through the
    // same toRawAmount the payout uses.
    const ata = getAssociatedTokenAddressSync(mintKey, treasury.publicKey, false, TOKEN_2022_PROGRAM_ID);
    const have = await rawBalance(devnet, ata);
    const want = toRawAmount(INVENTORY_SHARES, brand.decimals, multiplier);
    if (have < want) {
      const tx = new Transaction().add(
        createAssociatedTokenAccountIdempotentInstruction(
          payer.publicKey,
          ata,
          treasury.publicKey,
          mintKey,
          TOKEN_2022_PROGRAM_ID,
        ),
        createMintToCheckedInstruction(
          mintKey,
          ata,
          payer.publicKey,
          want - have,
          brand.decimals,
          [],
          TOKEN_2022_PROGRAM_ID,
        ),
      );
      await send(devnet, tx, [payer]);
    }
    console.log(`  ${brand.ticker.padEnd(14)} ${mintKey.toBase58()}  ×${multiplier}`);
  }

  const body = BRANDS.map((b) => `  ${b.ticker}: '${mints[b.ticker]}',`).join('\n');
  const source = fs.readFileSync(MINTS_FILE, 'utf8');
  fs.writeFileSync(
    MINTS_FILE,
    source.replace(
      /export const DEVNET_MINTS: Record<string, string> = \{[\s\S]*?\};/,
      `export const DEVNET_MINTS: Record<string, string> = {\n${body}\n};`,
    ),
  );
  console.log(`  wrote          packages/solana/src/devnet-mints.ts`);

  console.log(`\n  Treasury: ${explorer(treasury.publicKey.toBase58())}\n`);
}

main().catch(fail);

/**
 * Shared setup for the operations scripts: devnet setup, mainnet keys and
 * readiness, Base keys and readiness.
 *
 * Every script prints the network and the addresses it is about to touch
 * before doing anything, and anything that spends or writes a key waits for an
 * explicit flag.
 */

import fs from 'node:fs';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { Connection, Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

// The secrets live with the API in apps/api/.env, but `npm run` starts these
// scripts at the repo root. `dotenv/config` only reads ./.env, which does not
// exist there, so every variable silently came back unset.
export const API_ENV_PATH = path.resolve(__dirname, '../apps/api/.env');
loadEnv({ path: API_ENV_PATH });

/**
 * The Base Sepolia settings, kept apart from apps/api/.env so a test run never
 * reads or replaces the mainnet Base key. Gitignored (.env.*): it is the file
 * the Vercel test settings are pasted from.
 */
export const SEPOLIA_ENV_PATH = path.resolve(__dirname, '../apps/api/.env.vercel-sepolia');

/**
 * Set variables in an env file in place: apps/api/.env unless another file is
 * given. Existing keys are replaced, new ones appended. Values are never
 * logged — this is how a script stores a generated secret without it ever
 * reaching a terminal. Only apps/api/.env is mirrored into process.env, so
 * writing the Sepolia file cannot change what the rest of a script reads.
 */
export function writeEnvVars(
  values: Record<string, string>,
  file: string = API_ENV_PATH,
  header = '',
): void {
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : header;
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, 'm');
    // Function replacer: a `$` in the value must not be read as a pattern.
    text = pattern.test(text)
      ? text.replace(pattern, () => line)
      : `${text.replace(/\s*$/, '')}\n${line}\n`;
    if (file === API_ENV_PATH) process.env[key] = value;
  }
  fs.writeFileSync(file, text.replace(/^\n+/, ''));
}

export type Cluster = 'devnet' | 'mainnet';

export function getRpcUrl(cluster: Cluster): string {
  const url =
    cluster === 'devnet'
      ? process.env.HELIUS_DEVNET_RPC_URL
      : process.env.HELIUS_RPC_URL;

  if (!url) {
    throw new Error(
      `${cluster === 'devnet' ? 'HELIUS_DEVNET_RPC_URL' : 'HELIUS_RPC_URL'} is not set. ` +
        'Refusing to fall back to a public endpoint.',
    );
  }
  return url;
}

export function getConnection(cluster: Cluster): Connection {
  return new Connection(getRpcUrl(cluster), 'confirmed');
}

/**
 * Retired public keys. Their secrets can no longer be trusted, so they are
 * refused on mainnet: anyone holding one could drain the wallet.
 *
 * Add to this list rather than relying on remembering.
 */
export const BURNED_PUBKEYS: ReadonlySet<string> = new Set<string>([
  // Former payer. Never funded, zero transactions.
  '8AhsYWhQpQ43xkMsNey1k3utvyCLuRyHVeDFKr8WJvab',
  // Former team keypair. Never funded, zero transactions.
  'DnqLbDJLAhhvDLq7XmVc3jxirARcyEBsWh6aX4yF2sqQ',
  // Former treasury, retired in October 2026 as a precaution. Never funded,
  // zero transactions; replaced.
  'CiLPQGSjq5tLTyGm3FadPA6qUc3wHFZGTqoEDVQn7Q2F',
]);

/** Load a base58 secret key from an env var. */
export function loadKeypair(envVar: string): Keypair {
  const secret = process.env[envVar]?.trim();
  if (!secret) throw new Error(`${envVar} is not set.`);

  let decoded: Uint8Array;
  try {
    decoded = bs58.decode(secret);
  } catch {
    throw new Error(`${envVar} is not valid base58.`);
  }
  if (decoded.length !== 64) {
    throw new Error(`${envVar} decoded to ${decoded.length} bytes; expected 64.`);
  }
  return Keypair.fromSecretKey(decoded);
}

/**
 * Load a required keypair, failing with instructions rather than inventing one.
 *
 * This deliberately does NOT auto-generate: a script that generates a key on
 * the fly ends up printing its secret somewhere it shouldn't.
 */
export function requireKeypair(envVar: string, role: string): Keypair {
  if (!process.env[envVar]?.trim()) {
    throw new Error(`${envVar} is not set. It is the ${role}; add it to apps/api/.env.`);
  }
  return loadKeypair(envVar);
}

export function banner(title: string, cluster: Cluster, rows: Record<string, string>): void {
  console.log('');
  console.log(`  ${title}`);
  console.log(`  ${'='.repeat(title.length)}`);
  console.log(`  network        : ${cluster.toUpperCase()}`);
  for (const [k, v] of Object.entries(rows)) {
    console.log(`  ${k.padEnd(15)}: ${v}`);
  }
  console.log('');
}

/**
 * Require an explicit confirmation flag for anything that spends or is permanent.
 * Returns false on a dry run; the caller returns instead of exiting.
 *
 * Never process.exit() in these scripts: on Node 24 / Windows, exiting while an
 * RPC keep-alive socket is closing trips a libuv assertion and crashes with
 * 0xC0000409 — after a perfectly good dry run.
 */
export function requireConfirm(flag: string): boolean {
  if (process.argv.includes(flag)) return true;
  console.log(`  Dry run. Re-run with ${flag} to execute.\n`);
  return false;
}

/** Report a failure and set a non-zero exit code without force-exiting. */
export function fail(error: unknown): void {
  console.error(`\n  FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

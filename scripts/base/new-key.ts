/**
 * Generate a Base treasury key and the receipt-memo secret.
 *
 *   npm run base:keys                          # dry run: shows what it would change
 *   npm run base:keys -- --execute             # mainnet: writes apps/api/.env
 *   npm run base:keys -- --sepolia             # dry run for the test network
 *   npm run base:keys -- --sepolia --execute   # writes apps/api/.env.vercel-sepolia
 *
 * Never prints a secret. Values go straight into the env file; only the
 * treasury's public address is shown, so this is safe to run wherever terminal
 * output is logged or shared.
 *
 * A fresh EVM key, never derived from or shared with a Solana key. The Sepolia
 * key is a different key again, in its own file: the mainnet Base key stays
 * off Vercel until the day the mainnet treasury is funded.
 *
 * Refuses to replace either value once set:
 *   - a new treasury key over a funded one would strand whatever it holds;
 *   - a new memo secret would give the same receipt a different memo, so a
 *     repeat payout would no longer be visible onchain.
 */

import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parse as parseEnv } from 'dotenv';
import { addressOfBaseKey, newBaseKey } from '@stackd/base/server';
import { API_ENV_PATH, SEPOLIA_ENV_PATH, fail, requireConfirm, writeEnvVars } from '../_shared.js';

const mask = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const SEPOLIA_HEADER = `# Base Sepolia (test network) settings for the stackd-hltq Vercel project.
# Paste into Vercel -> stackd-hltq -> Settings -> Environment Variables, Production
# only. Mark BASE_TREASURY_PRIVATE_KEY and BASE_MEMO_SECRET as Sensitive.
# Test network only: this key must never hold real money.
# Keep this file until the quest ends: the key is also the test stocks' admin.
# Gitignored. Never commit it.
`;

/** Settings that are not secret and fixed for the test network. */
function sepoliaSettings(): Record<string, string> {
  const main = fs.existsSync(API_ENV_PATH) ? parseEnv(fs.readFileSync(API_ENV_PATH)) : {};
  const settings: Record<string, string> = {
    BASE_NETWORK: 'sepolia',
    BASE_DAILY_PAYOUT_CAP_USD: '25',
    // Owner status: how long a payout must be held. Ten minutes for the demo;
    // the API refuses anything under 30 days on mainnet.
    OWNER_HOLD_SECONDS: '600',
  };
  // Public: written into every payout transaction.
  if (main.BASE_BUILDER_CODE?.trim()) settings.BASE_BUILDER_CODE = main.BASE_BUILDER_CODE.trim();
  return settings;
}

function main(): void {
  const sepolia = process.argv.includes('--sepolia');
  const file = sepolia ? SEPOLIA_ENV_PATH : API_ENV_PATH;
  if (!sepolia && !fs.existsSync(API_ENV_PATH)) {
    throw new Error(`${API_ENV_PATH} does not exist. Copy .env.example to it first.`);
  }
  // The file, not process.env: the shell may export a stale value, and
  // process.env always holds apps/api/.env (the mainnet key).
  const fileEnv = fs.existsSync(file) ? parseEnv(fs.readFileSync(file)) : {};
  const existingKey = fileEnv.BASE_TREASURY_PRIVATE_KEY?.trim();
  const existingSecret = fileEnv.BASE_MEMO_SECRET?.trim();
  const extra = sepolia ? sepoliaSettings() : {};
  const missingExtra = Object.keys(extra).filter((k) => !fileEnv[k]?.trim());

  console.log(`\n  Base treasury key (${sepolia ? 'Base Sepolia, test network' : 'Base mainnet'})`);
  console.log('  ==================');
  console.log(`  env file       : ${file}${fs.existsSync(file) ? '' : ' (will be created)'}`);

  if (existingKey) {
    console.log(`  treasury       : already set (${mask(addressOfBaseKey(existingKey))}), left as is`);
  } else {
    console.log('  treasury       : BASE_TREASURY_PRIVATE_KEY + BASE_TREASURY_ADDRESS (written, never printed)');
  }
  console.log(
    `  memo secret    : ${existingSecret ? 'already set, left as is' : 'BASE_MEMO_SECRET, 32 random bytes (written, never printed)'}`,
  );
  if (sepolia) {
    console.log(`  settings       : ${missingExtra.length ? missingExtra.join(', ') : 'all set, left as is'}`);
  }
  console.log('');

  if (existingKey && existingSecret && missingExtra.length === 0) {
    console.log('  Nothing to do.\n');
    return;
  }
  if (!requireConfirm('--execute')) return;

  const values: Record<string, string> = {};
  let address: string | null = null;
  if (!existingKey) {
    const key = newBaseKey();
    values.BASE_TREASURY_PRIVATE_KEY = key.privateKey;
    values.BASE_TREASURY_ADDRESS = key.address;
    address = key.address;
  }
  if (!existingSecret) values.BASE_MEMO_SECRET = randomBytes(32).toString('hex');
  for (const k of missingExtra) values[k] = extra[k]!;
  writeEnvVars(values, file, sepolia ? SEPOLIA_HEADER : '');

  console.log(`  Written to ${sepolia ? 'apps/api/.env.vercel-sepolia' : 'apps/api/.env'}.`);
  if (address) {
    console.log(`  Treasury address: ${address}`);
    console.log(
      sepolia
        ? '  Send it test ETH from a Base Sepolia faucet, then run: npm run base:sepolia-stocks'
        : '  Back up apps/api/.env before funding it: the secret exists nowhere else.',
    );
  }
  if (!sepolia) console.log('  Payouts stay off until BASE_NETWORK is set (sepolia first).');
  console.log('');
}

try {
  main();
} catch (error) {
  fail(error);
}

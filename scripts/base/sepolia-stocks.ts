/**
 * Create the Base Sepolia test stocks that test payouts are made in.
 *
 *   npm run base:sepolia-stocks              # dry run: simulates, sends nothing
 *   npm run base:sepolia-stocks -- --execute # creates them (spends test ETH)
 *
 * Real B20 Asset tokens from Base's B20 factory, named as Stackd test tokens
 * (tAMZN, tAAPL, tMCD), with the Sepolia treasury as admin and minter and 1,000 of
 * each minted to it. See packages/base/src/test-stocks.ts.
 *
 * Reads the Sepolia key from apps/api/.env.vercel-sepolia (npm run base:keys --
 * --sepolia --execute), never from apps/api/.env. Base Sepolia only: the chain
 * id is checked before anything is sent. Never prints a secret.
 */

import fs from 'node:fs';
import { parse as parseEnv } from 'dotenv';
import {
  b20AdminAbi,
  b20Abi,
  createTestStock,
  MINT_ROLE,
  planTestStock,
  rawToShares,
  readTokenState,
  revertName,
  SEPOLIA_TEST_STOCKS,
  sepoliaAdminClients,
  type TestStockPlan,
} from '@stackd/base/server';
import { SEPOLIA_ENV_PATH, fail, requireConfirm } from '../_shared.js';

const BASE_SEPOLIA_CHAIN_ID = 84532;
const mask = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

async function main(): Promise<void> {
  if (!fs.existsSync(SEPOLIA_ENV_PATH)) {
    throw new Error('apps/api/.env.vercel-sepolia does not exist. Run: npm run base:keys -- --sepolia --execute');
  }
  const env = parseEnv(fs.readFileSync(SEPOLIA_ENV_PATH));
  if (env.BASE_NETWORK?.trim() !== 'sepolia') {
    throw new Error('apps/api/.env.vercel-sepolia must say BASE_NETWORK=sepolia. Refusing to continue.');
  }
  const key = env.BASE_TREASURY_PRIVATE_KEY?.trim();
  if (!key) throw new Error('BASE_TREASURY_PRIVATE_KEY is missing from apps/api/.env.vercel-sepolia.');

  const clients = sepoliaAdminClients(key);
  const treasury = clients.account.address;
  const expected = env.BASE_TREASURY_ADDRESS?.trim();
  if (expected && expected.toLowerCase() !== treasury.toLowerCase()) {
    throw new Error('BASE_TREASURY_PRIVATE_KEY does not match BASE_TREASURY_ADDRESS in the Sepolia file.');
  }
  const chainId = await clients.publicClient.getChainId();
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) {
    throw new Error(`Expected Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}), the RPC answered chain ${chainId}.`);
  }
  const balanceWei = await clients.publicClient.getBalance({ address: treasury });

  console.log('\n  Base Sepolia test stocks');
  console.log('  ========================');
  console.log(`  network        : Base Sepolia (chain ${chainId})`);
  console.log(`  treasury/admin : ${treasury}`);
  console.log(`  test ETH       : ${(Number(balanceWei) / 1e18).toFixed(6)}`);

  const plans: Array<{ stock: (typeof SEPOLIA_TEST_STOCKS)[number]; plan: TestStockPlan }> = [];
  for (const stock of SEPOLIA_TEST_STOCKS) {
    try {
      const plan = await planTestStock(clients, stock);
      plans.push({ stock, plan });
      console.log(
        `  ${stock.symbol.padEnd(14)} : ${plan.status === 'new' ? 'will be created at' : 'already exists at'} ${plan.token} ("${stock.name}", for ${stock.ticker})`,
      );
    } catch (error) {
      const name = revertName(error);
      throw new Error(`Simulating ${stock.symbol} failed${name ? ` with ${name}` : ''}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
  }
  console.log('');

  const toCreate = plans.filter((p) => p.plan.status === 'new');
  if (toCreate.length > 0) {
    if (!requireConfirm('--execute')) return;
    if (balanceWei === 0n) {
      throw new Error(`The treasury has no test ETH. Send some from a Base Sepolia faucet to ${treasury}, then re-run.`);
    }
    for (const { stock } of toCreate) {
      const { token, hash } = await createTestStock(clients, stock);
      console.log(`  created ${stock.symbol} at ${token}`);
      console.log(`    https://sepolia.basescan.org/tx/${hash}`);
    }
    console.log('');
  }

  // Read each token back exactly the way a payout reads it.
  console.log('  Payout readiness (the same reads a payout makes)');
  let ready = true;
  for (const { stock, plan } of plans) {
    const at = { address: plan.token, abi: [...b20Abi, ...b20AdminAbi] } as const;
    const [symbol, decimals, minter, state] = await Promise.all([
      clients.publicClient.readContract({ ...at, functionName: 'symbol' }),
      clients.publicClient.readContract({ ...at, functionName: 'decimals' }),
      clients.publicClient.readContract({ ...at, functionName: 'hasRole', args: [MINT_ROLE, treasury] }),
      readTokenState(clients.publicClient, plan.token, treasury, treasury),
    ]);
    const held = rawToShares(state.treasuryBalance, 10n ** 18n, decimals);
    const ok = !state.transfersPaused && state.treasuryAllowed && state.recipientAllowed && state.treasuryBalance > 0n;
    ready &&= ok;
    console.log(
      `  ${symbol.padEnd(14)} : ${ok ? 'ready' : 'NOT READY'} · decimals ${decimals} · treasury holds ${held} · ` +
        `multiplier ${Number(state.multiplierWad) / 1e18} · paused ${state.transfersPaused} · ` +
        `policies ok ${state.treasuryAllowed && state.recipientAllowed} · treasury can mint ${minter} · ` +
        `pending multiplier change ${state.multiplierChangeAt ? 'yes' : 'no'}`,
    );
  }

  console.log('\n  For packages/base/src/sepolia-tokens.ts:');
  for (const { stock, plan } of plans) console.log(`    ${stock.ticker}: '${plan.token}', // ${stock.symbol}`);
  console.log(`\n  ${ready ? 'All set.' : 'Something is not ready: see above.'} Treasury ${mask(treasury)}.\n`);
}

main().catch(fail);

/**
 * Mainnet readiness — read-only. Run it before anything irreversible:
 *
 *   npm run mainnet:check                              # keys, funding, stock, web
 *   npm run mainnet:check -- --api https://<api host>   # + the deployed API, end to end
 *
 * Reads apps/api/.env and mainnet state. Signs nothing, sends nothing, prints
 * addresses and balances but never a secret. Exits non-zero while any blocker
 * remains, so it can gate the launch.
 */

import fs from 'node:fs';
import { parse as parseEnv } from 'dotenv';
import { type Connection, type Keypair } from '@solana/web3.js';
import pg from 'pg';
import {
  API_ENV_PATH,
  BURNED_PUBKEYS,
  fail,
  getConnection,
  loadKeypair,
} from '../_shared.js';
import { BRANDS } from '../../packages/solana/src/brands.js';
import { fetchXStockBalances } from '../../packages/solana/src/balances.js';
import { fetchXStockPrices } from '../../packages/solana/src/prices.js';

const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
/**
 * Rent for a recipient's Token-2022 xStock account (179 bytes, 0.00156 SOL),
 * plus fees. Measured with getMinimumBalanceForRentExemption on mainnet,
 * 2026-09-24.
 */
const SOL_PER_NEW_WALLET = 0.0016;
/** A typical payout, for turning stock into "about N receipts". */
const TYPICAL_PAYOUT_USD = 0.25;

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const API_URL = arg('--api')?.replace(/\/+$/, '');
const WEB_URL = (arg('--web', 'https://stackd-web-eosin.vercel.app') as string).replace(/\/+$/, '');

// --- reporting ---------------------------------------------------------------

type Level = 'ok' | 'warn' | 'fail' | 'info';
const ICON: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗', info: '·' };
const tally = { ok: 0, warn: 0, fail: 0, info: 0 };

function heading(title: string): void {
  console.log(`\n  ${title}\n  ${'-'.repeat(title.length)}`);
}
function report(level: Level, text: string): void {
  tally[level]++;
  console.log(`  ${ICON[level]} ${text}`);
}
/** Run one check; an unexpected throw becomes a failure line, not a crash. */
async function check(label: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    report('fail', `${label}: ${redact(error instanceof Error ? error.message : String(error))}`);
  }
}
function redact(message: string): string {
  return message.replace(/api-key=[^&\s"']+/gi, 'api-key=***').replace(/:\/\/[^@\s]+@/g, '://***@');
}
/**
 * The API treats apps/api/.env as authoritative over inherited variables
 * (apps/api/src/env.ts) — tools like the Claude desktop app export
 * ANTHROPIC_BASE_URL into everything they launch. Check what the API will
 * actually see: the file first, the environment only for keys it lacks.
 */
const fileEnv = fs.existsSync(API_ENV_PATH) ? parseEnv(fs.readFileSync(API_ENV_PATH)) : {};
const env = (name: string) => (fileEnv[name] ?? process.env[name] ?? '').trim();

// --- checks --------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(`\n  Stackd mainnet readiness${API_URL ? ` (API: ${API_URL})` : ''}`);

  // Filled in by the checks below; a failed check leaves its entry unset.
  const ctx: { mainnet?: Connection; treasury?: Keypair } = {};

  heading('Configuration');
  await check('SOLANA_CLUSTER', async () => {
    const cluster = env('SOLANA_CLUSTER') || 'mainnet';
    if (cluster === 'mainnet') report('ok', 'apps/api/.env is on mainnet');
    else report('fail', `apps/api/.env is on ${cluster}: back it up, then switch to mainnet with fresh keys`);
  });
  await check('Helius mainnet', async () => {
    const conn = getConnection('mainnet');
    const genesis = await conn.getGenesisHash();
    if (genesis !== MAINNET_GENESIS) throw new Error(`HELIUS_RPC_URL is not mainnet (genesis ${genesis})`);
    ctx.mainnet = conn;
    report('ok', `Helius mainnet RPC answers (slot ${await conn.getSlot()})`);
  });
  await check('Database', async () => {
    if (!env('DATABASE_URL')) throw new Error('DATABASE_URL is not set: the API refuses to start on mainnet without it');
    const client = new pg.Client({ connectionString: env('DATABASE_URL'), ssl: { rejectUnauthorized: false } });
    await client.connect();
    try {
      const tables = ['receipts', 'receipt_fingerprints', 'submission_attempts', 'payout_budget'];
      const { rows } = await client.query<{ t: string; ok: boolean }>(
        `select t, to_regclass('stackd.' || t) is not null as ok from unnest($1::text[]) as t`,
        [tables],
      );
      const missing = rows.filter((r) => !r.ok).map((r) => r.t);
      if (missing.length) throw new Error(`missing tables: ${missing.join(', ')} (apply apps/api/db/migrations)`);
      report('ok', 'Postgres reachable, all 4 stackd tables present');
    } finally {
      await client.end();
    }
  });
  await check('Claude', async () => {
    const viaOpenRouter = /openrouter\.ai/i.test(env('ANTHROPIC_BASE_URL'));
    if (viaOpenRouter) {
      if (env('ANTHROPIC_API_KEY')) report('warn', 'ANTHROPIC_API_KEY is set alongside OpenRouter: leave it empty');
      const res = await fetch('https://openrouter.ai/api/v1/credits', {
        headers: { authorization: `Bearer ${env('ANTHROPIC_AUTH_TOKEN')}` },
      });
      if (res.status === 401 || res.status === 403) throw new Error('OpenRouter rejects ANTHROPIC_AUTH_TOKEN');
      if (!res.ok) throw new Error(`OpenRouter credits lookup failed (${res.status})`);
      const { data } = (await res.json()) as { data: { total_credits: number; total_usage: number } };
      const left = data.total_credits - data.total_usage;
      const receipts = Math.floor(left / 0.01);
      report(left < 2 ? 'warn' : 'ok', `Claude via OpenRouter: $${left.toFixed(2)} credit left (~${receipts} receipts)`);
    } else if (env('ANTHROPIC_API_KEY')) {
      report('ok', 'Claude via Anthropic direct (key set; not verified online)');
    } else {
      throw new Error('no Claude credentials: set ANTHROPIC_AUTH_TOKEN (OpenRouter) or ANTHROPIC_API_KEY');
    }
  });
  await check('HEALTH_SECRET', async () => {
    if (env('HEALTH_SECRET').length >= 16) report('ok', 'HEALTH_SECRET set (16+ chars)');
    else report('warn', 'HEALTH_SECRET missing or short: /health/treasury stays disabled');
  });
  report('info', `daily payout cap: $${env('DAILY_PAYOUT_CAP_USD') || '25'} of rewards plus new-account rent (0 pauses all payouts)`);

  heading('Keys');
  await check('Treasury key', async () => {
    const treasury = loadKeypair('TREASURY_PRIVATE_KEY');
    const pub = treasury.publicKey.toBase58();
    if (BURNED_PUBKEYS.has(pub)) throw new Error(`treasury ${pub} is a burned key`);
    const expected = env('TREASURY_PUBLIC_KEY');
    if (expected && expected !== pub) throw new Error('TREASURY_PRIVATE_KEY does not match TREASURY_PUBLIC_KEY');
    ctx.treasury = treasury;
    report('ok', `treasury ${pub}`);
  });
  await check('Devnet reuse', async () => {
    if (!env('HELIUS_DEVNET_RPC_URL')) return;
    const devnet = getConnection('devnet');
    if (!ctx.treasury) return;
    const used = await devnet.getSignaturesForAddress(ctx.treasury.publicKey, { limit: 1 });
    if (used.length) report('warn', 'treasury key has devnet history: a fresh mainnet key keeps test and real funds apart');
  });
  heading('Funding (mainnet)');
  await check('Balances', async () => {
    const conn = ctx.mainnet;
    if (!conn) throw new Error('no mainnet connection');
    if (!ctx.treasury) return;
    const owner = ctx.treasury.publicKey;
    const sol = (await conn.getBalance(owner)) / 1e9;
    const wallets = Math.max(0, Math.floor((sol - 0.01) / SOL_PER_NEW_WALLET));
    report(sol < 0.02 ? 'fail' : sol < 0.1 ? 'warn' : 'ok', `treasury ${sol.toFixed(4)} SOL (~${wallets} first-time wallets of account rent)`);

    const [balances, prices] = await Promise.all([
      fetchXStockBalances(conn, owner, 'mainnet'),
      fetchXStockPrices(BRANDS.map((b) => b.mint)),
    ]);
    let stocked = 0;
    for (const b of balances) {
      const price = prices[b.brand.mint]?.usd ?? null;
      const value = price != null ? b.uiAmount * price : null;
      const label = `${b.brand.ticker.padEnd(6)} ${b.uiAmount.toFixed(6)} shares`;
      if (b.uiAmount <= 0) {
        report('warn', `${label} — ${b.brand.name} receipts are refused until stocked`);
      } else {
        stocked++;
        const receipts = value != null ? Math.floor(value / TYPICAL_PAYOUT_USD) : null;
        report('ok', `${label} ($${value?.toFixed(2) ?? '?'}, ~${receipts ?? '?'} receipts)`);
      }
    }
    if (stocked === 0) report('fail', 'no xStock in the treasury: every receipt would be refused');
  });

  heading('Usage (mainnet)');
  await check('Repeat rate', async () => {
    if (!env('DATABASE_URL')) return; // already reported under Configuration
    const client = new pg.Client({ connectionString: env('DATABASE_URL'), ssl: { rejectUnauthorized: false } });
    await client.connect();
    try {
      // Aggregate only — counts and rates, never an address.
      const { rows } = await client.query<{
        wallets: number;
        receipts: number;
        returned: number;
        settled: number;
        settled_returned: number;
      }>(
        `with w as (
           select wallet_address, count(*) as paid,
                  min(coalesce(confirmed_at, created_at)) as first_paid
             from stackd.receipts
            where cluster = 'mainnet' and tx_signature is not null
            group by wallet_address
         )
         select count(*)::int as wallets,
                coalesce(sum(paid), 0)::int as receipts,
                (count(*) filter (where paid >= 2))::int as returned,
                (count(*) filter (where first_paid < now() - interval '7 days'))::int as settled,
                (count(*) filter (where first_paid < now() - interval '7 days' and paid >= 2))::int
                  as settled_returned
           from w`,
      );
      const u = rows[0];
      if (u.wallets === 0) {
        report('info', 'no mainnet payouts yet: the repeat rate appears after the first');
        return;
      }
      const pct = (n: number, d: number) => `${Math.round((n / d) * 100)}%`;
      report('info', `${u.receipts} paid receipt(s) from ${u.wallets} wallet(s)`);
      report('info', `repeat rate: ${pct(u.returned, u.wallets)} (${u.returned} of ${u.wallets} wallets claimed a second receipt)`);
      // A wallet paid an hour ago has had no chance to return; counting it as
      // "did not" drags the rate down. This cohort has had at least a week.
      if (u.settled > 0) {
        report('info', `wallets a week past their first payout: ${pct(u.settled_returned, u.settled)} returned (${u.settled_returned} of ${u.settled})`);
      } else {
        report('info', 'no wallet is a week past its first payout yet, so the rate above still undercounts');
      }
    } finally {
      await client.end();
    }
  });
  await check('Demand while paused', async () => {
    if (!env('DATABASE_URL')) return;
    const client = new pg.Client({ connectionString: env('DATABASE_URL'), ssl: { rejectUnauthorized: false } });
    await client.connect();
    try {
      // Receipts that verified for a brand with nothing to pay it with
      // (apps/api/src/lib/store/demand.ts). Totals only, by design.
      const { rows } = await client.query<{ ticker: string; receipts: number; cashback_usd: number; since: Date }>(
        `select ticker, count(*)::int as receipts, sum(cashback_usd)::float8 as cashback_usd, min(seen_at) as since
           from (select distinct demand_id, ticker, cashback_usd, seen_at
                   from stackd.paused_demand where cluster = 'mainnet') receipts
          group by ticker order by receipts desc`,
      );
      if (rows.length === 0) {
        report('info', 'no receipts verified for a paused brand yet');
        return;
      }
      for (const r of rows) {
        report('info', `${r.ticker}: ${r.receipts} receipt(s) waiting since ${r.since.toISOString().slice(0, 10)}, $${r.cashback_usd.toFixed(2)} to pay them all`);
      }
    } catch (error) {
      // 42P01: the table isn't there yet.
      if ((error as { code?: string }).code === '42P01') {
        report('warn', 'stackd.paused_demand is missing: apply apps/api/db/migrations/20261020090000_paused_demand.sql');
        return;
      }
      throw error;
    } finally {
      await client.end();
    }
  });

  heading('Web app');
  await check('Live site RPC', async () => {
    const res = await fetch(`${WEB_URL}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }),
    });
    const body = (await res.json().catch(() => ({}))) as { result?: number; error?: { message?: string } };
    if (!res.ok || typeof body.result !== 'number') {
      throw new Error(`${WEB_URL}/api/rpc → ${res.status} ${body.error?.message ?? ''}`.trim());
    }
    const ours = ctx.mainnet ? await ctx.mainnet.getSlot() : null;
    const onMainnet = ours == null || Math.abs(ours - body.result) < 5_000;
    report(onMainnet ? 'ok' : 'fail', `${WEB_URL} reads ${onMainnet ? 'mainnet' : 'a different cluster'} (slot ${body.result})`);
  });

  if (API_URL) {
    heading('Deployed API');
    await check('API /health', async () => {
      const res = await fetch(`${API_URL}/health`, { headers: { origin: WEB_URL } });
      if (!res.ok) throw new Error(`${API_URL}/health → ${res.status}`);
      const h = (await res.json()) as Record<string, unknown>;
      report(h.cluster === 'mainnet' ? 'ok' : 'fail', `cluster: ${h.cluster}`);
      report(h.storage === 'postgres' ? 'ok' : 'fail', `storage: ${h.storage}`);
      report(h.anthropicKeyConfigured ? 'ok' : 'fail', `Claude credentials: ${h.anthropicKeyConfigured ? `set (${h.claudeVia})` : 'missing'}`);
      const cors = res.headers.get('access-control-allow-origin');
      report(cors === WEB_URL ? 'ok' : 'fail', cors === WEB_URL ? `CORS allows ${WEB_URL}` : `CORS does not allow ${WEB_URL}: set WEB_ORIGIN on the API host`);
    });
    await check('API /health/treasury', async () => {
      if (env('HEALTH_SECRET').length < 16) {
        report('info', 'skipped: no local HEALTH_SECRET to call it with');
        return;
      }
      const res = await fetch(`${API_URL}/health/treasury`, { headers: { 'x-health-secret': env('HEALTH_SECRET') } });
      if (res.status === 404) throw new Error('404: HEALTH_SECRET on the API host differs from the local one (or is unset)');
      const t = (await res.json()) as { ok?: boolean; treasury?: { address?: string }; warnings?: string[] };
      if (ctx.treasury && t.treasury?.address !== ctx.treasury.publicKey.toBase58()) {
        report('fail', `The deployed API pays from ${t.treasury?.address ?? '?'}, not the local treasury`);
      } else {
        report('ok', 'The deployed API uses the same treasury as this .env');
      }
      for (const w of t.warnings ?? []) report('warn', `API reports: ${w}`);
      if (!t.warnings?.length) report('ok', 'API treasury report has no warnings');
    });
  }

  console.log(`\n  ${tally.fail} blocker(s), ${tally.warn} warning(s), ${tally.ok} passed\n`);
  if (tally.fail > 0) process.exitCode = 1;
}

main().catch(fail);

import './env.js';
import express from 'express';
import cors from 'cors';
import { BRANDS, getCluster } from '@stackd/solana';
import { useReceiptStore } from '@stackd/solana/server';
import { getBaseNetwork } from '@stackd/base';
import { getBaseTreasury } from '@stackd/base/server';
import { verifyReceiptRouter } from './routes/verify-receipt.js';
import { confirmReceiptRouter } from './routes/confirm-receipt.js';
import { healthTreasuryRouter } from './routes/health-treasury.js';
import { ownerStatusRouter } from './routes/owner-status.js';
import { MAINNET_MIN_HOLD_SECONDS, ownerHoldSeconds } from './lib/owner.js';
import { claudeConfigured, RECEIPT_MODEL, VIA_OPENROUTER } from './lib/claude.js';
import { getPool, hasDatabase } from './lib/store/db.js';
import { getGuards, limits, purgeOldAttempts } from './lib/store/guards.js';
import { PgReceiptStore } from './lib/store/pg-receipt-store.js';

// Both throw on a mistyped value, which is the point: fail at boot.
const cluster = getCluster();
/** Null when Base payouts are off (BASE_NETWORK unset). */
const baseNetwork = getBaseNetwork();

/**
 * Storage. In-memory state loses the duplicate history, the rate limits, the
 * payout budget and every payout record on restart — survivable on a test
 * network, not with real money. So mainnet, on either chain, refuses to start
 * without a database.
 */
if (hasDatabase()) {
  useReceiptStore(new PgReceiptStore());
} else if (cluster === 'mainnet' || baseNetwork === 'mainnet') {
  console.error(
    '[stackd-api] Refusing to start: payouts are on mainnet but DATABASE_URL is not set.\n' +
      '  In-memory storage forgets paid receipts on restart, which lets them be claimed again.',
  );
  process.exit(1);
}

const app = express();
const PORT = Number(process.env.PORT ?? 4000);

/**
 * Behind a hosting proxy (Vercel, Render, Fly…) every request arrives from the
 * proxy's IP, which would put all users in one per-IP bucket. TRUST_PROXY=1
 * trusts one hop of X-Forwarded-For, which Vercel sets to the client's
 * address. Leave it unset when nothing sits in
 * front of the server: trusting the header then would let clients spoof it.
 */
const trustProxy = process.env.TRUST_PROXY?.trim();
if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

/**
 * The web app is the only intended caller. WEB_ORIGIN pins it in production;
 * without it we fall back to localhost so `npm run dev` works out of the box.
 */
const allowedOrigins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000')
  .split(',')
  // Browsers send the Origin header with no trailing slash, and cors compares
  // exact strings, so "https://site.app/" would silently block every request.
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

app.use(cors({ origin: allowedOrigins }));

// Only the multipart route needs a body, and Multer parses that itself.
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    cluster,
    base: baseNetwork ?? 'off',
    model: RECEIPT_MODEL,
    claudeVia: VIA_OPENROUTER ? 'openrouter' : 'anthropic',
    // Surfaced so a misconfigured deploy is obvious without reading logs.
    anthropicKeyConfigured: claudeConfigured(),
    storage: getGuards().backend,
    brands: BRANDS.map((b) => b.ticker),
    rateLimitPerDay: limits.walletPerDay,
  });
});

/**
 * Readiness: a real round trip to Postgres. The scheduled uptime check calls
 * this, which also keeps a free-tier database from being paused for
 * inactivity. /health stays a liveness check, so a database outage can never
 * block a deploy. The result is cached for a minute, so hammering this route
 * costs two queries a minute at most: the check, and clearing out old attempts.
 */
let dbCheck = { at: 0, ok: false };
app.get('/health/ready', async (_req, res) => {
  if (!hasDatabase()) {
    const ok = cluster !== 'mainnet' && baseNetwork !== 'mainnet';
    res.status(ok ? 200 : 503).json({ ok, database: 'none' });
    return;
  }
  if (Date.now() - dbCheck.at > 60_000) {
    try {
      await getPool().query('select 1 from stackd.receipts limit 1');
      dbCheck = { at: Date.now(), ok: true };
      // Housekeeping: a failure here doesn't make the API unready.
      await purgeOldAttempts().catch((error) => console.error('[stackd-api] purge failed:', error));
    } catch {
      dbCheck = { at: Date.now(), ok: false };
    }
  }
  res
    .status(dbCheck.ok ? 200 : 503)
    .json({ ok: dbCheck.ok, database: dbCheck.ok ? 'ok' : 'unreachable' });
});

app.use(verifyReceiptRouter);
app.use(confirmReceiptRouter);
app.use(healthTreasuryRouter);
app.use(ownerStatusRouter);

app.use((_req, res) => {
  res.status(404).json({ flagged: true, reason: 'Not found.' });
});

/**
 * On Vercel the exported app runs as a single function: Vercel serves it, and
 * nothing here may listen on a port. Anywhere else (npm run dev, a plain host)
 * the same app listens on PORT.
 */
export default app;

if (process.env.VERCEL) {
  logConfig();
} else {
  app.listen(PORT, async () => {
    console.log(`[stackd-api] listening on http://localhost:${PORT}`);
    logConfig();
    await checkStorage();
  });
}

function logConfig(): void {
  console.log(`[stackd-api] cluster: ${cluster.toUpperCase()}`);
  console.log(
    `[stackd-api] model: ${RECEIPT_MODEL} via ${VIA_OPENROUTER ? 'OpenRouter' : 'Anthropic'}`,
  );
  console.log(`[stackd-api] cors origins: ${allowedOrigins.join(', ')}`);
  console.log(
    `[stackd-api] limits: ${limits.walletPerDay}/wallet/day, ${limits.ipPerHour}/IP/hour, ` +
      `${limits.globalPerHour}/hour total, payouts capped at $${limits.dailyPayoutCapUsd}/day`,
  );

  if (baseNetwork) {
    console.log(
      `[stackd-api] base payouts: ${baseNetwork.toUpperCase()}, capped at $${limits.baseDailyPayoutCapUsd}/day`,
    );
    // Checked here so a missing secret shows in the first log lines, not at
    // the first payout. Names only: never a value.
    try {
      getBaseTreasury();
    } catch (error) {
      console.warn(`[stackd-api] WARNING: Base treasury not usable: ${(error as Error).message}`);
    }
    if (baseNetwork === 'mainnet' && !process.env.BASE_RPC_URL?.trim()) {
      console.warn('[stackd-api] WARNING: BASE_RPC_URL is not set — Base mainnet payouts will refuse.');
    }
    const hold = ownerHoldSeconds(baseNetwork);
    console.log(`[stackd-api] owner status: after holding ${hold}s`);
    const asked = Number(process.env.OWNER_HOLD_SECONDS);
    if (baseNetwork === 'mainnet' && Number.isFinite(asked) && asked < MAINNET_MIN_HOLD_SECONDS) {
      console.warn('[stackd-api] WARNING: OWNER_HOLD_SECONDS is under 30 days; mainnet uses 30 days.');
    }
    if ((process.env.BASE_MEMO_SECRET?.trim().length ?? 0) < 32) {
      console.warn('[stackd-api] WARNING: BASE_MEMO_SECRET is missing or short — Base payouts will refuse.');
    }
  } else {
    console.log('[stackd-api] base payouts: off');
  }

  if (!claudeConfigured()) {
    console.warn(
      '[stackd-api] WARNING: no Claude credentials (ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN ' +
        'for OpenRouter) — /verify-receipt will 502.',
    );
  } else if (VIA_OPENROUTER && process.env.ANTHROPIC_API_KEY?.trim()) {
    // The SDK would send it as x-api-key alongside the Bearer token.
    console.warn(
      '[stackd-api] WARNING: ANTHROPIC_BASE_URL points at OpenRouter but ANTHROPIC_API_KEY is ' +
        'set. Put the sk-or- key in ANTHROPIC_AUTH_TOKEN and leave ANTHROPIC_API_KEY empty.',
    );
  }
}

/** A real round trip at boot, so a bad DATABASE_URL shows in the first log lines. */
async function checkStorage(): Promise<void> {
  if (hasDatabase()) {
    try {
      await getPool().query('select 1 from stackd.receipts limit 1');
      console.log('[stackd-api] storage: postgres (connected)');
    } catch (error) {
      // Loud, not fatal: /health still answers, and every DB-backed route
      // fails closed with a 500 rather than paying on missing state.
      console.error(
        '[stackd-api] storage: postgres UNREACHABLE —',
        error instanceof Error ? error.message : error,
      );
    }
  } else {
    console.warn('[stackd-api] storage: MEMORY — receipts, limits and payouts are lost on restart.');
  }
}

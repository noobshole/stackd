/**
 * Base Sepolia stand-ins for the stocks in stocks.ts, keyed by ticker.
 *
 * Coinbase deploys its stocks on Base mainnet only, so a test run pays out a
 * Stackd test token instead, priced at the real stock's mainnet price. They
 * are real B20 Asset tokens made through Base's B20 factory by
 * `npm run base:sepolia-stocks` (see test-stocks.ts), with the Sepolia
 * treasury as admin. Not issued by Coinbase, and worth nothing.
 *
 * Public addresses, safe to commit. A stock without an entry refuses a Sepolia
 * payout with a clear error rather than guessing.
 */

import type { Address } from 'viem';

export const SEPOLIA_TOKENS: Readonly<Record<string, Address>> = {
  AMZNc: '0xb200000000000000000000F5660a7c80a5F87942', // tAMZN, Stackd Test Amazon
  AAPLc: '0xb2000000000000000000000A13A63435850a9740', // tAAPL, Stackd Test Apple
  MCDc: '0xB200000000000000000000f01cA637889865bDe9', // tMCD, Stackd Test McDonald's
};

/**
 * What a Sepolia stand-in is called on screen, keyed like SEPOLIA_TOKENS.
 * Browser-safe, unlike test-stocks.ts, which creates them.
 */
export const SEPOLIA_TOKEN_SYMBOLS: Readonly<Record<string, string>> = {
  AMZNc: 'tAMZN',
  AAPLc: 'tAAPL',
  MCDc: 'tMCD',
};

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decodeAbiParameters, decodeFunctionData, keccak256, toHex } from 'viem';

import {
  b20AdminAbi,
  B20_VARIANT,
  createTestStockArgs,
  encodeAssetParams,
  MINT_ROLE,
  SEPOLIA_TEST_STOCKS,
  TEST_STOCK_DECIMALS,
  TEST_STOCK_INITIAL_MINT,
  TEST_STOCK_SUPPLY_CAP,
  testStockInitCalls,
  testStockSalt,
} from './test-stocks';
import { BASE_STOCKS, baseTokenLabel } from './stocks';
import { SEPOLIA_TOKEN_SYMBOLS, SEPOLIA_TOKENS } from './sepolia-tokens';

const TREASURY = '0x1111111111111111111111111111111111111111' as const;

describe('Sepolia test stocks', () => {
  it('are named as Stackd test tokens, never as the real stocks', () => {
    for (const s of SEPOLIA_TEST_STOCKS) {
      assert.match(s.name, /^Stackd Test /);
      assert.match(s.symbol, /^t[A-Z]+$/);
      assert.doesNotMatch(`${s.name} ${s.symbol}`, /coinbase/i);
      assert.ok(!BASE_STOCKS.some((b) => b.ticker === s.symbol), `${s.symbol} reuses a real ticker`);
    }
  });

  it('stand in only for stocks Stackd pays on Base', () => {
    const tickers = new Set(BASE_STOCKS.map((b) => b.ticker));
    for (const s of SEPOLIA_TEST_STOCKS) assert.ok(tickers.has(s.ticker), s.ticker);
  });

  it('encodes the create params as one tuple, starting with its offset word', () => {
    const params = encodeAssetParams({ name: 'Stackd Test Amazon', symbol: 'tAMZN', admin: TREASURY, decimals: 8 });
    assert.equal(params.slice(0, 66), `0x${'0'.repeat(62)}20`);
    const [decoded] = decodeAbiParameters(
      [
        {
          type: 'tuple',
          components: [
            { name: 'version', type: 'uint8' },
            { name: 'name', type: 'string' },
            { name: 'symbol', type: 'string' },
            { name: 'initialAdmin', type: 'address' },
            { name: 'decimals', type: 'uint8' },
          ],
        },
      ],
      params,
    );
    assert.deepEqual(decoded, {
      version: 1,
      name: 'Stackd Test Amazon',
      symbol: 'tAMZN',
      initialAdmin: TREASURY,
      decimals: 8,
    });
  });

  it('uses the role id from B20Constants.sol', () => {
    assert.equal(MINT_ROLE, keccak256(toHex('MINT_ROLE')));
  });

  it('sets the supply cap before minting, and mints within it', () => {
    const calls = testStockInitCalls(TREASURY).map((data) => decodeFunctionData({ abi: b20AdminAbi, data }));
    assert.deepEqual(
      calls.map((c) => c.functionName),
      ['updateSupplyCap', 'grantRole', 'mint'],
    );
    assert.deepEqual(calls[1]!.args, [MINT_ROLE, TREASURY]);
    assert.deepEqual(calls[2]!.args, [TREASURY, TEST_STOCK_INITIAL_MINT]);
    assert.ok(TEST_STOCK_INITIAL_MINT <= TEST_STOCK_SUPPLY_CAP);
  });

  it('creates an Asset token with the decimals of the real stocks', () => {
    const [variant, salt, , initCalls] = createTestStockArgs(SEPOLIA_TEST_STOCKS[0]!, TREASURY);
    assert.equal(variant, B20_VARIANT.ASSET);
    assert.equal(salt, testStockSalt(SEPOLIA_TEST_STOCKS[0]!.ticker));
    assert.equal(initCalls.length, 3);
    assert.equal(TEST_STOCK_DECIMALS, 8);
  });

  it('has a deployed address and an on-screen symbol for every test stock', () => {
    for (const s of SEPOLIA_TEST_STOCKS) {
      assert.match(SEPOLIA_TOKENS[s.ticker] ?? '', /^0x[bB]2[0-9a-fA-F]{38}$/, `${s.ticker} address`);
      assert.equal(SEPOLIA_TOKEN_SYMBOLS[s.ticker], s.symbol);
    }
    assert.deepEqual(Object.keys(SEPOLIA_TOKENS).sort(), Object.keys(SEPOLIA_TOKEN_SYMBOLS).sort());
  });

  it('labels a payout by the test token on Sepolia and by the ticker on mainnet', () => {
    assert.equal(baseTokenLabel('AMZNc', 'sepolia'), 'tAMZN');
    assert.equal(baseTokenLabel('AAPLc', 'sepolia'), 'tAAPL');
    assert.equal(baseTokenLabel('AMZNc', 'mainnet'), 'AMZNc');
    assert.equal(baseTokenLabel('AMZNc', null), 'AMZNc');
    // A stock without a test token keeps its ticker rather than going blank.
    assert.equal(baseTokenLabel('MSFTc', 'sepolia'), 'MSFTc');
  });

  it('gives each stock its own fixed salt, so a re-run finds the same token', () => {
    const salts = SEPOLIA_TEST_STOCKS.map((s) => testStockSalt(s.ticker));
    assert.equal(new Set(salts).size, salts.length);
    assert.equal(testStockSalt('AMZNc'), testStockSalt('AMZNc'));
  });
});

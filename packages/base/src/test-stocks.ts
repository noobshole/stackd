/**
 * Base Sepolia test stocks. Server and scripts only.
 *
 * Coinbase's stocks exist on Base mainnet only. Rather than a look-alike
 * contract, the test network uses real B20 Asset tokens made through Base's
 * B20 factory, so a test payout makes exactly the calls a mainnet payout makes
 * (transferWithMemo, pause and policy checks, the multiplier).
 *
 * They are named as Stackd test tokens ("Stackd Test Amazon", tAMZN), never as
 * Coinbase's: Coinbase did not issue them, and they track no share.
 */

import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

import { B20_FACTORY_ADDRESS } from './abi';
import { assertServer } from './treasury';

/** IB20Factory (base-std src/interfaces/IB20Factory.sol). */
export const b20FactoryAbi = parseAbi([
  'function createB20(uint8 variant, bytes32 salt, bytes params, bytes[] initCalls) payable returns (address token)',
  'event B20Created(address indexed token, uint8 indexed variant, string name, string symbol, uint8 decimals, bytes variantEventParams)',
  'error FeatureNotActivated(bytes32 feature)',
  'error TokenAlreadyExists(address token)',
  'error InvalidDecimals(uint8 decimals)',
]);

/** The admin side of IB20 that setting up a test stock needs. */
export const b20AdminAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function grantRole(bytes32 role, address account)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function supplyCap() view returns (uint256)',
  'function updateSupplyCap(uint256 newSupplyCap)',
  'error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)',
  'error SupplyCapExceeded(uint256 cap, uint256 attempted)',
  'error InvalidSupplyCap(uint256 currentSupply, uint256 proposedCap)',
]);

/** B20Variant enum order. */
export const B20_VARIANT = { ASSET: 0, STABLECOIN: 1 } as const;

/** B20Constants.sol: keccak256 of the role name. */
export const MINT_ROLE: Hex = keccak256(toHex('MINT_ROLE'));

export interface TestStock {
  /** The mainnet ticker it stands in for, the key in sepolia-tokens.ts. */
  ticker: string;
  name: string;
  symbol: string;
}

export const SEPOLIA_TEST_STOCKS: readonly TestStock[] = [
  { ticker: 'AMZNc', name: 'Stackd Test Amazon', symbol: 'tAMZN' },
  { ticker: 'AAPLc', name: 'Stackd Test Apple', symbol: 'tAAPL' },
  { ticker: 'MCDc', name: "Stackd Test McDonald's", symbol: 'tMCD' },
];

/** The same as Coinbase's stocks, so amounts round the way they will on mainnet. */
export const TEST_STOCK_DECIMALS = 8;
const UNIT = 10n ** BigInt(TEST_STOCK_DECIMALS);
export const TEST_STOCK_SUPPLY_CAP = 1_000_000n * UNIT;
/** A payout is a few hundredths of a token, so this lasts the whole test run. */
export const TEST_STOCK_INITIAL_MINT = 1_000n * UNIT;

/** B20AssetCreateParams as ONE ABI tuple, as the factory expects. */
export function encodeAssetParams(p: {
  name: string;
  symbol: string;
  admin: Address;
  decimals: number;
}): Hex {
  return encodeAbiParameters(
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
    [{ version: 1, name: p.name, symbol: p.symbol, initialAdmin: p.admin, decimals: p.decimals }],
  );
}

/** The same creator and salt give the same address, so a re-run finds what it made. */
export function testStockSalt(ticker: string): Hex {
  return keccak256(toHex(`stackd:sepolia-test-stock:${ticker}:v1`));
}

/**
 * Setup the factory runs inside the creating transaction: the supply cap first
 * (a mint above the cap reverts), then the treasury as minter for top-ups, then
 * the first supply to the treasury.
 */
export function testStockInitCalls(treasury: Address): Hex[] {
  return [
    encodeFunctionData({ abi: b20AdminAbi, functionName: 'updateSupplyCap', args: [TEST_STOCK_SUPPLY_CAP] }),
    encodeFunctionData({ abi: b20AdminAbi, functionName: 'grantRole', args: [MINT_ROLE, treasury] }),
    encodeFunctionData({ abi: b20AdminAbi, functionName: 'mint', args: [treasury, TEST_STOCK_INITIAL_MINT] }),
  ];
}

export function createTestStockArgs(stock: TestStock, treasury: Address) {
  return [
    B20_VARIANT.ASSET,
    testStockSalt(stock.ticker),
    encodeAssetParams({ name: stock.name, symbol: stock.symbol, admin: treasury, decimals: TEST_STOCK_DECIMALS }),
    testStockInitCalls(treasury),
  ] as const;
}

/**
 * Clients for Base Sepolia only, from an explicit key. Never reads
 * process.env, which holds the mainnet key when scripts run.
 */
export function sepoliaAdminClients(privateKey: string, rpcUrl = 'https://sepolia.base.org') {
  assertServer('sepoliaAdminClients');
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey.trim())) {
    throw new Error('The Sepolia key must be 0x followed by 64 hex characters.');
  }
  const account = privateKeyToAccount(privateKey.trim() as Hex);
  const transport = http(rpcUrl);
  return {
    account,
    publicClient: createPublicClient({ chain: baseSepolia, transport }),
    walletClient: createWalletClient({ account, chain: baseSepolia, transport }),
  };
}

type SepoliaClients = ReturnType<typeof sepoliaAdminClients>;

export type TestStockPlan =
  | { status: 'new'; token: Address }
  | { status: 'exists'; token: Address };

/** Name of the custom error a failed call reverted with, if it decoded. */
export function revertName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return reverted instanceof ContractFunctionRevertedError ? (reverted.data?.errorName ?? null) : null;
}

/** Simulate creation: where the token will be, or where it already is. Sends nothing. */
export async function planTestStock(clients: SepoliaClients, stock: TestStock): Promise<TestStockPlan> {
  try {
    const { result } = await clients.publicClient.simulateContract({
      account: clients.account,
      address: B20_FACTORY_ADDRESS,
      abi: [...b20FactoryAbi, ...b20AdminAbi],
      functionName: 'createB20',
      args: createTestStockArgs(stock, clients.account.address),
    });
    return { status: 'new', token: result };
  } catch (error) {
    if (error instanceof BaseError) {
      const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
      if (
        reverted instanceof ContractFunctionRevertedError &&
        reverted.data?.errorName === 'TokenAlreadyExists'
      ) {
        return { status: 'exists', token: reverted.data.args?.[0] as Address };
      }
    }
    throw error;
  }
}

/** Create the token. Test ETH only: these clients cannot reach mainnet. */
export async function createTestStock(clients: SepoliaClients, stock: TestStock): Promise<{ token: Address; hash: Hex }> {
  const { request, result } = await clients.publicClient.simulateContract({
    account: clients.account,
    address: B20_FACTORY_ADDRESS,
    abi: [...b20FactoryAbi, ...b20AdminAbi],
    functionName: 'createB20',
    args: createTestStockArgs(stock, clients.account.address),
  });
  const hash = await clients.walletClient.writeContract(request);
  const receipt = await clients.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`Creating ${stock.symbol} failed onchain (${hash}).`);
  return { token: result, hash };
}

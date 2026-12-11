import { BRANDS, type Brand } from '@stackd/solana';
import { baseStockOn, type BaseNetwork } from '@stackd/base/web';

/**
 * Brands that pay on Base `network`: the shared brand list, where a Base stock
 * is paid on that network. The API applies the same rule
 * (routes/verify-receipt.ts), so the two agree. A stock with no Chainlink feed
 * on Base, like McDonald's, is paid on the test network only.
 */
export function baseBrands(network: BaseNetwork): ReadonlyArray<{ brand: Brand; ticker: string }> {
  return BRANDS.flatMap((brand) => {
    const stock = baseStockOn(brand.slug, network);
    return stock ? [{ brand, ticker: stock.ticker }] : [];
  });
}

/** "McDonald's, Amazon and Apple", in brand-list order. */
export function baseBrandNames(network: BaseNetwork): string {
  const names = baseBrands(network).map((b) => b.brand.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('');
}

/** The brands paid on Base mainnet: what the terms promise outside testing. */
export const BASE_BRAND_NAMES = baseBrandNames('mainnet');

/** The brands paid on the Base Sepolia test network. */
export const BASE_TEST_BRAND_NAMES = baseBrandNames('sepolia');

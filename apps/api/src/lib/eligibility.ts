/**
 * Who can be paid, by where the request comes from.
 *
 *   both chains — no payouts to comprehensively sanctioned countries or regions.
 *   Base        — no payouts to US persons either: Coinbase's tokenized stocks
 *                 are not offered to them. Checked twice, by the country of the
 *                 request's IP and by the user's own declaration, since an IP
 *                 alone says nothing about who the person is.
 *   Solana      — no payouts where the share's issuer doesn't offer it
 *                 (ISSUER_EXCLUDED). The receipt is still checked and its
 *                 reward shown; only the payout is refused, at verification
 *                 and again at the claim.
 *
 * The country comes from Vercel's x-vercel-ip-country header, and the region
 * from x-vercel-ip-country-region (the part of the ISO 3166-2 code after the
 * dash). Off Vercel there is no header: local runs pass the country check, and
 * on Vercel a Base request without one is refused rather than guessed at.
 * The chain rules run before the rate limits and the Claude call, because they
 * cost nothing. The issuer's can't: they depend on the brand the receipt names.
 */

import type { Issuer } from '@stackd/solana';
import type { PayoutChain } from './chains.js';

/** The United States and its inhabited territories. */
export const US_COUNTRIES: ReadonlySet<string> = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM']);

/**
 * Comprehensively sanctioned countries. Kept conservative: Syria stays listed
 * although most US sanctions on it were lifted in 2025.
 */
export const SANCTIONED_COUNTRIES: ReadonlySet<string> = new Set(['CU', 'IR', 'KP', 'SY']);

/** Sanctioned regions inside an otherwise open country, by ISO 3166-2 code. */
export const SANCTIONED_REGIONS: ReadonlySet<string> = new Set([
  'UA-43', // Crimea
  'UA-40', // Sevastopol
  'UA-14', // Donetsk
  'UA-09', // Luhansk
]);

/** Australia and its external territories, which have codes of their own. */
const AUSTRALIA = ['AU', 'CC', 'CX', 'NF'];

/**
 * The EU, plus Iceland, Liechtenstein and Norway. The last line is the parts of
 * them with codes of their own, such as Réunion and Åland.
 */
const EEA_COUNTRIES = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE',
  'IS', 'IT', 'LI', 'LT', 'LU', 'LV', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
  'AX', 'GF', 'GP', 'MF', 'MQ', 'RE', 'SJ', 'YT',
];

/**
 * Where each issuer of Solana shares doesn't offer them, from its own pages,
 * read on 14 December 2026. Re-read them before adding a brand or an issuer.
 *
 *   Backed Finance (xStocks)
 *     https://xstocks.fi (US, UK, Canada, Australia)
 *     https://assets.backed.fi/legal-documentation/restricted-countries
 *   Backpack Securities
 *     https://support.backpack.exchange/backpack-securities/eligibility-and-access
 *     and the exchange's Supported Regions page, which it also follows. It "isn't
 *     offered on Backpack EU", read here as the whole EEA.
 */
export const ISSUER_EXCLUDED: Readonly<Record<Issuer, ReadonlySet<string>>> = {
  'Backed Finance': new Set([
    ...US_COUNTRIES,
    ...AUSTRALIA,
    'GB', 'CA',
    'AF', 'BY', 'CD', 'CF', 'ET', 'HT', 'IQ', 'LB', 'LY', 'ML', 'MM', 'MZ', 'NG', 'NI', 'PH',
    'RU', 'SD', 'SO', 'SS', 'VE', 'YE', 'ZW',
  ]),
  'Backpack Securities': new Set([...US_COUNTRIES, 'GB', 'AE', 'JP', 'CA', 'NZ', ...EEA_COUNTRIES]),
};

/**
 * Backed also excludes the occupied regions of Ukraine. Those under sanctions
 * are refused for every payout (SANCTIONED_REGIONS). Zaporizhzhia and Kherson
 * are partly occupied, and the location says no more than the region, so for
 * Backed's shares the whole of each is excluded.
 */
const ISSUER_EXCLUDED_REGIONS: Readonly<Partial<Record<Issuer, ReadonlySet<string>>>> = {
  'Backed Finance': new Set(['UA-23', 'UA-65']),
};

/** Where a request comes from. */
export interface RequestLocation {
  /** ISO 3166-1 alpha-2, or null when no header was sent. */
  country: string | null;
  /** The region part of ISO 3166-2 (e.g. "43"), or null. */
  region: string | null;
  /** True when serving on Vercel, where the country header is always set. */
  onVercel: boolean;
}

export interface EligibilityInput extends RequestLocation {
  chain: PayoutChain;
  /** The user confirmed they are not a US person. Required for Base only. */
  declaredNotUsPerson: boolean;
}

export type Eligibility = { ok: true } | { ok: false; reason: string };

export const SANCTIONED_REASON =
  "Stackd can't pay out in your region. Payouts aren't available in countries and regions under US sanctions.";
export const US_REASON =
  "Payouts on Base aren't available in the US: Coinbase's tokenized stocks aren't offered to US persons.";
export const DECLARATION_REASON =
  "To be paid on Base, confirm you're not a US person. Coinbase's tokenized stocks aren't offered to US persons.";
export const NO_COUNTRY_REASON =
  "We couldn't tell which country you're in, so we can't pay out on Base. Try again, or choose Solana.";
export const NO_COUNTRY_SOLANA_REASON =
  "We couldn't tell which country you're in, so we can't pay this receipt out. Try again later.";
export const issuerReason = (issuer: Issuer, ticker: string): string =>
  `${ticker} can't be paid out in your country. Its issuer, ${issuer}, doesn't offer it there.`;

/** Normalised country code from the header, or null. */
export function countryFrom(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const code = header.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Normalised region code from the header (the part after the dash), or null. */
export function regionFrom(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const code = header.trim().toUpperCase();
  return /^[A-Z0-9]{1,3}$/.test(code) ? code : null;
}

export function checkEligibility(input: EligibilityInput): Eligibility {
  const { chain, country, region } = input;

  if (country && SANCTIONED_COUNTRIES.has(country)) return { ok: false, reason: SANCTIONED_REASON };
  if (country && region && SANCTIONED_REGIONS.has(`${country}-${region}`)) {
    return { ok: false, reason: SANCTIONED_REASON };
  }

  if (chain !== 'base') return { ok: true };

  if (!country && input.onVercel) return { ok: false, reason: NO_COUNTRY_REASON };
  if (country && US_COUNTRIES.has(country)) return { ok: false, reason: US_REASON };
  if (!input.declaredNotUsPerson) return { ok: false, reason: DECLARATION_REASON };
  return { ok: true };
}

/**
 * Can a Solana share be paid to someone here? Sanctions first, as for every
 * payout, then its issuer's own list. An unknown country on Vercel is refused
 * rather than guessed at.
 */
export function checkIssuerCountry(
  input: RequestLocation & { issuer: Issuer; ticker: string },
): Eligibility {
  const { country, region, onVercel, issuer, ticker } = input;
  const sanctions = checkEligibility({ chain: 'solana', country, region, onVercel, declaredNotUsPerson: false });
  if (!sanctions.ok) return sanctions;
  if (!country) return onVercel ? { ok: false, reason: NO_COUNTRY_SOLANA_REASON } : { ok: true };
  const regionExcluded = Boolean(region && ISSUER_EXCLUDED_REGIONS[issuer]?.has(`${country}-${region}`));
  if (regionExcluded || ISSUER_EXCLUDED[issuer].has(country)) {
    return { ok: false, reason: issuerReason(issuer, ticker) };
  }
  return { ok: true };
}

/** The request's location, from the headers Vercel sets and a client cannot. */
export function locationOf(headers: Readonly<Record<string, unknown>>): RequestLocation {
  return {
    country: countryFrom(headers['x-vercel-ip-country']),
    region: regionFrom(headers['x-vercel-ip-country-region']),
    onVercel: Boolean(process.env.VERCEL),
  };
}

/** A multipart form field is a string: only an explicit yes counts. */
export function declaredYes(value: unknown): boolean {
  return value === true || (typeof value === 'string' && ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase()));
}

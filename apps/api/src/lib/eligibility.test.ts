/**
 * Who can be paid where: sanctions on both chains, US persons refused on Base,
 * and each Solana share only where its issuer offers it.
 *
 * Run: npm test --workspace=@stackd/api
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BRANDS, type Issuer } from '@stackd/solana';
import {
  DECLARATION_REASON,
  ISSUER_EXCLUDED,
  NO_COUNTRY_REASON,
  NO_COUNTRY_SOLANA_REASON,
  SANCTIONED_REASON,
  US_COUNTRIES,
  US_REASON,
  checkEligibility,
  checkIssuerCountry,
  countryFrom,
  declaredYes,
  issuerReason,
  locationOf,
  regionFrom,
  type EligibilityInput,
  type RequestLocation,
} from './eligibility.js';

const base = (over: Partial<EligibilityInput> = {}): EligibilityInput => ({
  chain: 'base',
  country: 'ID',
  region: null,
  declaredNotUsPerson: true,
  onVercel: true,
  ...over,
});

const refusal = (input: EligibilityInput) => {
  const result = checkEligibility(input);
  return result.ok ? null : result.reason;
};

describe('test_base_us_gate', () => {
  it('pays a declared non-US person outside the US', () => {
    assert.equal(refusal(base()), null);
  });

  it('refuses a US IP even with the declaration ticked', () => {
    assert.equal(refusal(base({ country: 'US' })), US_REASON);
  });

  it('treats the US territories as the US', () => {
    for (const country of ['PR', 'GU', 'VI', 'AS', 'MP', 'UM']) {
      assert.equal(refusal(base({ country })), US_REASON, country);
    }
  });

  it('requires the declaration, because an IP says nothing about who the person is', () => {
    assert.equal(refusal(base({ declaredNotUsPerson: false })), DECLARATION_REASON);
  });

  it('refuses on Vercel when the country is unknown, rather than guessing', () => {
    assert.equal(refusal(base({ country: null })), NO_COUNTRY_REASON);
  });

  it('lets a local run with no header through, declaration still required', () => {
    assert.equal(refusal(base({ country: null, onVercel: false })), null);
    assert.equal(
      refusal(base({ country: null, onVercel: false, declaredNotUsPerson: false })),
      DECLARATION_REASON,
    );
  });
});

describe('test_sanctions_gate', () => {
  it('refuses sanctioned countries on both chains', () => {
    for (const chain of ['solana', 'base'] as const) {
      for (const country of ['CU', 'IR', 'KP', 'SY']) {
        assert.equal(refusal(base({ chain, country })), SANCTIONED_REASON, `${chain} ${country}`);
      }
    }
  });

  it('refuses sanctioned regions of an otherwise open country', () => {
    assert.equal(refusal(base({ chain: 'solana', country: 'UA', region: '43' })), SANCTIONED_REASON);
    assert.equal(refusal(base({ country: 'UA', region: '14' })), SANCTIONED_REASON);
    assert.equal(refusal(base({ country: 'UA', region: '30' })), null, 'Kyiv is open');
  });

  it('checks a Solana receipt from anywhere else, the US included', () => {
    assert.equal(refusal({ ...base(), chain: 'solana', country: 'US', declaredNotUsPerson: false }), null);
    assert.equal(refusal({ ...base(), chain: 'solana', country: null }), null);
  });
});

describe('test_issuer_countries', () => {
  const BACKED = 'Backed Finance';
  const BACKPACK = 'Backpack Securities';
  const at = (issuer: Issuer, country: string | null, over: Partial<RequestLocation> = {}) => {
    const result = checkIssuerCountry({ issuer, ticker: 'TKR', country, region: null, onVercel: true, ...over });
    return result.ok ? null : result.reason;
  };

  it('has a list for every issuer Stackd pays in', () => {
    for (const brand of BRANDS) assert.ok(ISSUER_EXCLUDED[brand.issuer].size > 0, brand.ticker);
  });

  it('pays both issuers in Indonesia, Singapore and Malaysia', () => {
    for (const issuer of [BACKED, BACKPACK] as const) {
      for (const country of ['ID', 'SG', 'MY']) assert.equal(at(issuer, country), null, `${issuer} ${country}`);
    }
  });

  it('refuses the US, its territories, the UK and Canada for both issuers', () => {
    for (const issuer of [BACKED, BACKPACK] as const) {
      for (const country of [...US_COUNTRIES, 'GB', 'CA']) {
        assert.equal(at(issuer, country), issuerReason(issuer, 'TKR'), `${issuer} ${country}`);
      }
    }
  });

  it('keeps each issuer to its own list', () => {
    for (const country of ['AU', 'PH', 'NG']) {
      assert.notEqual(at(BACKED, country), null, country);
      assert.equal(at(BACKPACK, country), null, country);
    }
    for (const country of ['JP', 'AE', 'NZ', 'DE', 'FR', 'NO']) {
      assert.notEqual(at(BACKPACK, country), null, country);
      assert.equal(at(BACKED, country), null, country);
    }
  });

  it('covers the parts of excluded countries that have their own code', () => {
    for (const country of ['RE', 'GP', 'AX', 'SJ']) assert.notEqual(at(BACKPACK, country), null, country);
    for (const country of ['CX', 'CC', 'NF']) assert.notEqual(at(BACKED, country), null, country);
  });

  it('excludes the partly occupied regions of Ukraine for Backed only', () => {
    for (const region of ['23', '65']) {
      assert.equal(at(BACKED, 'UA', { region }), issuerReason(BACKED, 'TKR'), region);
      assert.equal(at(BACKPACK, 'UA', { region }), null, region);
    }
  });

  it('refuses sanctioned places at the claim too', () => {
    assert.equal(at(BACKED, 'IR'), SANCTIONED_REASON);
    assert.equal(at(BACKPACK, 'UA', { region: '43' }), SANCTIONED_REASON);
    assert.equal(at(BACKED, 'UA', { region: '30' }), null);
  });

  it('refuses an unknown country on Vercel, and lets a local run through', () => {
    assert.equal(at(BACKED, null), NO_COUNTRY_SOLANA_REASON);
    assert.equal(at(BACKED, null, { onVercel: false }), null);
  });

  it('lists only well-formed country codes', () => {
    for (const list of Object.values(ISSUER_EXCLUDED)) {
      for (const code of list) assert.match(code, /^[A-Z]{2}$/);
    }
  });
});

describe('test_eligibility_inputs', () => {
  it('reads the location from the headers Vercel sets', () => {
    const { country, region } = locationOf({ 'x-vercel-ip-country': 'id', 'x-vercel-ip-country-region': 'jk' });
    assert.deepEqual({ country, region }, { country: 'ID', region: 'JK' });
    assert.equal(locationOf({}).country, null);
  });

  it('normalises the headers and ignores junk', () => {
    assert.equal(countryFrom(' id '), 'ID');
    assert.equal(countryFrom('USA'), null);
    assert.equal(countryFrom(undefined), null);
    assert.equal(regionFrom('43'), '43');
    assert.equal(regionFrom(['43']), null);
  });

  it('counts only an explicit yes as the declaration', () => {
    for (const yes of ['true', 'TRUE', '1', 'yes', 'on', true]) assert.equal(declaredYes(yes), true);
    for (const no of ['false', '', '0', undefined, null, 'no']) assert.equal(declaredYes(no), false);
  });
});

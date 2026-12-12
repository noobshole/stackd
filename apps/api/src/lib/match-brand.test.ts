import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { matchBrand } from './match-brand.js';

const slug = (merchant: string) => matchBrand(merchant)?.brand.slug ?? null;

describe('matchBrand', () => {
  it("reads a possessive whose 's' the till dropped", () => {
    for (const name of ["McDonald' Larangan Indah", 'McDonald’ Larangan Indah', 'McDonald` Larangan Indah', "MCDONALD'"]) {
      assert.equal(slug(name), 'mcdonalds', name);
    }
  });

  it('still matches the usual spellings and store numbers', () => {
    assert.equal(slug("McDonald's Larangan Indah"), 'mcdonalds');
    assert.equal(slug("MCDONALD'S #1234"), 'mcdonalds');
    assert.equal(slug('MCDONALDS'), 'mcdonalds');
    assert.equal(slug('Nike Factory Store'), 'nike');
  });

  it('refuses names that only resemble a brand', () => {
    for (const name of ['McDonald Plumbing', 'McDonald & Sons Hardware', 'Nikon', "Wendy' Larangan", '']) {
      assert.equal(slug(name), null, name);
    }
  });
});

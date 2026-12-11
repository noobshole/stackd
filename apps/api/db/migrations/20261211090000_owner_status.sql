-- Owner status on Base: the rate each receipt pays at, and each Base payout
-- in raw token units.
--
-- pct_back is fixed when the receipt is verified, so the payout matches the
-- estimate the user accepted. It is above the brand's rate when part of the
-- receipt earned the Owner rate, which is also how this month's Owner
-- allowance is counted.
--
-- token_amount_raw is what a Base payout sent, as the token counts it. Owner
-- status compares a wallet's balance against it in the same units, so a
-- corporate action that changes how many shares a token is worth cannot
-- demote anyone.
--
-- Safe to apply while the previous API version is still serving: both
-- columns are nullable, and rows from before this migration pay at the
-- brand's rate and do not count towards Owner status.

alter table stackd.receipts add column pct_back numeric;
alter table stackd.receipts add column token_amount_raw numeric(78, 0);

-- Owner status reads a wallet's Base receipts for one brand.
create index receipts_base_owner_idx
  on stackd.receipts (cluster, wallet_address, brand_ticker)
  where chain = 'base';

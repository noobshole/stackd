<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/stackd-mark-light.svg">
  <img src="apps/web/public/brand/stackd-mark.svg" alt="Stackd" width="64">
</picture>

# Stackd

**Receipt cashback, paid in tokenized equity on Solana.**

[Live app](https://usestackd.vercel.app) · [Brand kit](https://usestackd.vercel.app/brand) · [Terms](https://usestackd.vercel.app/terms) · [Privacy](https://usestackd.vercel.app/privacy)

[![Stackd on X](https://img.shields.io/badge/X-17294F?logo=x&logoColor=white)](https://x.com/stackd_)

</div>

---

Stackd turns everyday purchases into ownership. Upload a receipt from a supported
brand, and a share of what you spent comes back as tokenized stock in that
company, sent directly to your Solana wallet.

Rewards are real equity exposure: Token-2022 assets issued by Backed Finance and
Backpack Securities, collateralised 1:1 by the underlying shares. Not points, and
not a token Stackd prints.

## How it works

1. **Upload a receipt.** A photo of a paper receipt, a screenshot of an online
   order, or the receipt email itself.
2. **Automatic verification.** A receipt email is proved genuine by the brand's
   own DKIM signature; a photo is read by a vision model for the merchant, total
   and date. Every receipt is screened for tampering, duplication and
   eligibility. There is no manual review queue.
3. **Receive shares.** Tokenized stock transfers from the Stackd treasury to your
   wallet. Stackd never takes custody of user funds.

## Supported brands

| Brand | Token | Issuer | Cashback |
| --- | --- | --- | --- |
| McDonald's | `MCDx` | Backed Finance | 4% |
| Nike | `NKE` | Backpack Securities | 3% |
| lululemon | `LULU` | Backpack Securities | 3% |
| Netflix | `NFLXx` | Backed Finance | 3% |
| Amazon | `AMZNx` | Backed Finance | 2% |
| Costco | `COST` | Backpack Securities | 2% |
| Walmart | `WMTx` | Backed Finance | 2% |
| Apple | `AAPLx` | Backed Finance | 1% |

A brand is listed only when its token has live DEX liquidity, so every reward on
the list can be paid.

## Stackd on Base

Stackd can also pay cashback on Base, in tokenized stocks issued by Coinbase
(B20 tokens). When Base payouts are enabled on the API, the submit page offers a
choice between Solana and Base.

| Brand | Token on Base | Cashback |
| --- | --- | --- |
| Amazon | `AMZNc` | 2% |
| Apple | `AAPLc` | 1% |

- **One transfer per receipt.** Each payout carries a memo derived from the
  receipt, so Stackd can match it to its receipt onchain without revealing the
  purchase.
- **Price guard.** The payout is priced from the Chainlink feed and from the
  underlying share price times the token's multiplier, and is refused when the
  two disagree.
- **Builder attribution.** Every payout carries an ERC-8021 Builder Code.
- **One payout per receipt across both chains,** with a separate daily payout
  cap for Base.
- Base payouts are not offered to US persons.

Stackd is an independent project. It is not affiliated with, endorsed by or
sponsored by Base or Coinbase.

### Changelog: Base Stocks Maxxing Season

Built for Base's Stocks Maxxing Season, from 25 November 2026.

| Date | Commit | Change |
| --- | --- | --- |
| 2026-11-25 | [`f528132`](https://github.com/noobshole/stackd/commit/f528132) | `packages/base`: B20 payouts with a receipt memo, price guard and Builder Code attribution |
| 2026-11-25 | [`9d3e9a3`](https://github.com/noobshole/stackd/commit/9d3e9a3) | API: Base payouts behind `BASE_NETWORK`, a Base daily cap, one payout per receipt across both chains |
| 2026-11-26 | [`4b53064`](https://github.com/noobshole/stackd/commit/4b53064) | Web: Solana / Base switch on the submit page, Base wallet connect, Basescan results |

## Features

- **AI verification.** Claude extracts structured receipt data through a
  schema-enforced tool call, validated again on the server before any payout.
- **Signed email receipts.** A receipt email is checked against the DKIM
  signature of the brand that sent it, the same cryptographic check mail servers
  use, so an edited or invented email is refused outright. A verified email
  earns on its full order total.
- **Layered fraud screening.** Image provenance, duplicate detection across all
  wallets, total reconciliation, date windows and rate limits.
- **Multi-currency.** Receipts in around 30 currencies, converted at European
  Central Bank reference rates.
- **Non-custodial.** Rewards go straight to the user's wallet. Phantom, Solflare
  and Backpack are supported.
- **Reliable payouts.** Idempotent transfers, confirmed on-chain, with a daily
  payout limit.
- **Stock-aware.** Payouts send only stock the treasury already holds. While a
  brand restocks, its receipts still verify and show what they would earn, and
  demand is counted per brand as anonymous totals.

## Architecture

```mermaid
flowchart LR
  User(["User"]) --> Web["Web app<br/>Next.js"]
  Web --> API["API<br/>Express"]
  API --> Claude["Claude<br/>receipt verification"]
  API --> DNS["DNS<br/>brand DKIM keys"]
  API --> DB[("PostgreSQL")]
  API --> RPC["Solana<br/>Helius RPC"]
  API --> BaseRPC["Base<br/>B20 transfers"]
  RPC --> Wallet(["User wallet"])
  BaseRPC --> Wallet
```

| Path | Description |
| --- | --- |
| `apps/web` | Next.js 15 frontend (App Router) |
| `apps/api` | Express API for receipt verification and payouts |
| `apps/api/db` | PostgreSQL schema migrations |
| `packages/solana` | Shared Solana logic: brands, Token-2022, pricing, rewards |
| `packages/base` | Base payouts: B20 transfers, receipt memos, price guard, attribution |
| `scripts` | Operations tooling: devnet setup, key generation, readiness checks |

The repository is an npm workspace. `packages/solana` and `packages/base` ship as
TypeScript and are compiled by Next.js through `transpilePackages`.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 15, React 19, Tailwind CSS, Solana Wallet Adapter |
| Backend | Node.js, Express |
| AI | Claude, via the Anthropic API or OpenRouter |
| Blockchain | Solana, Token-2022; Base, B20, viem |
| Data | PostgreSQL (Supabase) |
| Pricing | Jupiter Price API, ECB reference rates |
| Hosting | Vercel (web, and the API as a Vercel Function) |

## Getting started

### Prerequisites

- Node.js 22
- A [Helius](https://helius.dev) RPC key
- A PostgreSQL database
- An Anthropic API key, or an OpenRouter key

### Setup

```bash
npm install
cp .env.example apps/web/.env.local
cp .env.example apps/api/.env
```

Fill in the values described in `.env.example`, then apply the migrations in
`apps/api/db/migrations` in filename order.

### Run locally

```bash
npm run devnet:setup                  # devnet test tokens and a funded treasury
npm run dev                           # web app on http://localhost:3000
npm run dev --workspace=@stackd/api   # API on http://localhost:4000
```

Set `SOLANA_CLUSTER` to `devnet` or `mainnet`. On devnet, Stackd uses Token-2022
test tokens that mirror each xStock's decimals and scaled-amount multiplier, so
the full payout path runs without real assets.

### Test

```bash
npm test
```

## Technical notes

### Token-2022 and the Scaled UI Amount extension

Every supported xStock is a Token-2022 asset, so all account derivations and
transfers use the Token-2022 program. Backed Finance applies corporate actions
such as splits through a multiplier on the mint rather than by minting or
burning:

```
displayed balance = raw amount ÷ 10^decimals × multiplier
```

Stackd reads decimals and the active multiplier per mint, never per issuer, and
sends every payout through the inverse conversion, so the amount a user is shown
is the amount they receive. The logic lives in
[`packages/solana/src/scaled-amount.ts`](packages/solana/src/scaled-amount.ts).

## Security

- Signing keys are held server-side and never reach the browser.
- Browser RPC traffic goes through a proxy restricted to read-only methods.
- The database lives in a private schema with row-level security; only the API
  can read or write it.
- Payouts are idempotent and bounded by a daily limit.
- Receipt emails are accepted only with a valid DKIM signature from the brand's
  own domain, and are read in memory, never stored.

To report a vulnerability, please use GitHub's private vulnerability reporting on
this repository rather than opening a public issue.

## Disclaimer

Tokenized equities are issued by Backed Finance and Backpack Securities on Solana,
and by Coinbase on Base. Stackd is not a broker-dealer and does not provide
investment advice. Tokenized equities carry risk, including loss of principal.

## License

[MIT](LICENSE)

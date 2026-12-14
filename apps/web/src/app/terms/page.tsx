import type { Metadata } from 'next';
import Link from 'next/link';
import { MAX_PCT_BACK } from '@stackd/solana';
import { LegalSection, PageShell } from '@/components/layout/PageShell';
import { BASE_BRAND_NAMES, BASE_TEST_BRAND_NAMES } from '@/lib/base-brands';

/**
 * Plain-language terms describing what the code actually does: every limit
 * quoted here is enforced in apps/api (receipt age, per-wallet quota, global
 * duplicate check, receipt cap, daily payout cap). If a limit changes in the
 * code, change it here too.
 *
 * TODO before onboarding real users: have a lawyer review this, and add a
 * governing-law clause naming your jurisdiction. It is deliberately omitted
 * rather than guessed at.
 */

const UPDATED = '2026-12-14';
const CONTACT = 'https://github.com/noobshole/stackd/issues';

export const metadata: Metadata = {
  title: 'Terms',
  description: 'The terms that apply when you use Stackd.',
};

export default function TermsPage() {
  return (
    <PageShell
      title="Terms of use"
      intro="Stackd pays cashback in tokenized shares. These terms explain what that means, what the limits are, and what we do and do not promise. Plain language on purpose."
      updated={UPDATED}
    >
      <LegalSection n={1} title="What Stackd does">
        <p>
          You upload a photo of a receipt from a supported brand. Claude, an AI model, reads the
          merchant, total, date and transaction number, and judges whether the receipt looks
          genuine. You can also upload the receipt email the brand sent you, as the original .eml
          file: then the brand&apos;s own email signature (DKIM) proves it genuine, and Claude only
          reads it. If it passes, Stackd transfers tokenized shares of that brand from its treasury
          to the Solana or Base address you provided, up to {MAX_PCT_BACK}% of the receipt total,
          depending on the brand.
        </p>
        <p>
          On Base, Stackd pays {BASE_BRAND_NAMES} receipts in Coinbase Tokenized Stocks. Other
          brands pay on Solana. A receipt is paid on one chain only: you choose which before you
          send it.
        </p>
        <p>
          While Stackd tests Base payouts, they may run on Base Sepolia, Base&apos;s test network,
          instead. The site then labels Base &quot;Testnet&quot;. On the test network Stackd pays
          receipts from {BASE_TEST_BRAND_NAMES}, in Stackd test tokens (such as tMCD, tAMZN and
          tAAPL). Test tokens have no value, are not issued by Coinbase and give no rights in any
          company. A receipt paid on the test network can still be paid once on Solana.
        </p>
        <p>
          Owner status, on Base: if your Base address still holds everything Stackd has paid it in
          a brand&apos;s token, and the first of those payouts is at least 30 days old (a shorter
          period on the test network, shown on the site), that brand&apos;s receipts earn 1
          percentage point more cashback on the first $250 of its receipts each calendar month
          (UTC). We check the address&apos;s balance when you send a receipt, and the rate shown
          before you claim is the rate you are paid. Owner status is a Stackd cashback level only:
          it gives no rights in the company, such as votes or dividends, and we may change or end
          it for receipts not yet sent.
        </p>
        <p>
          Stackd never holds your tokens. They go straight to your wallet, and only you can move
          them.
        </p>
      </LegalSection>

      <LegalSection n={2} title="Not advice, and not a broker">
        <p>
          Stackd is not a broker, dealer, exchange, bank or investment adviser, and nothing here is
          investment advice or a recommendation to buy or hold anything. The tokenized shares are
          issued by third parties under their own terms: on Solana by Backed Finance and Backpack
          Securities, and on Base by Coinbase. Their availability may be restricted where you
          live. Coinbase Tokenized Stocks are offered only in eligible jurisdictions outside the
          US. Check the issuer&apos;s terms before you use Stackd.
        </p>
        <p>
          Tokenized equities carry risk, including the loss of the full value of the token. Prices
          can fall. Past performance tells you nothing about future performance.
        </p>
      </LegalSection>

      <LegalSection n={3} title="Who can use it">
        <p>
          You must be at least 18 and legally able to hold tokenized securities where you live.
          Complying with your local law is your responsibility, not ours. You must use your own
          wallet and submit only your own receipts.
        </p>
        <p>
          Stackd doesn&apos;t pay out in countries and regions under comprehensive US sanctions, and
          refuses receipts sent from them, judged by the location of your IP address.
        </p>
        <p>
          On Solana, Stackd also follows each issuer&apos;s own list of excluded countries, judged
          the same way when you send a receipt and again when you claim:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="font-medium text-ink">Backed Finance</strong> shares (the xStocks,
            such as MCDx) aren&apos;t paid out in the US, the UK, Canada, Australia or the countries
            on{' '}
            <a
              href="https://assets.backed.fi/legal-documentation/restricted-countries"
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline"
            >
              Backed&apos;s restricted list
            </a>
            .
          </li>
          <li>
            <strong className="font-medium text-ink">Backpack Securities</strong> shares (such as
            NKE) aren&apos;t paid out in the US, the UK, Canada, Japan, New Zealand, the United Arab
            Emirates or the European Economic Area.
          </li>
        </ul>
        <p>
          A receipt sent from one of these countries is still checked, and you&apos;re shown what it
          would earn, but it isn&apos;t claimable and nothing is held or owed for it.
        </p>
        <p>
          Payouts on Base are not available to US persons. To be paid on Base you must confirm
          you&apos;re not one, and receipts sent from the US are refused for Base. Confirming
          falsely breaks these terms.
        </p>
      </LegalSection>

      <LegalSection n={4} title="How rewards are calculated, and their limits">
        <p>Rewards are discretionary and subject to these limits, which the service enforces:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>The cashback rate depends on the brand and is shown on the brands page.</li>
          <li>
            Receipts must be dated within the last 14 days, and not in the future. Dates are
            compared in UTC, with a day of allowance for time zones.
          </li>
          <li>Receipts totaling over $1,000 are refused.</li>
          <li>
            Online orders shown as screenshots or PDFs earn cashback on up to $100 of the order
            total.
          </li>
          <li>
            Receipt emails count only when they come straight from the brand and its signature
            verifies. Forwarded emails, refunds, cancellations and edited emails are refused. A
            verified receipt email earns on the full order total.
          </li>
          <li>
            Three receipts per wallet per 24 hours. A file we can&apos;t read a receipt in still
            counts; a check that fails on our side doesn&apos;t.
          </li>
          <li>
            Each receipt can be claimed once, ever, by anyone, on either chain. Payouts in test
            tokens on Base&apos;s test network don&apos;t count (see section 1). We identify a
            receipt by its merchant, date, total, transaction number and time of purchase, and by
            a fingerprint of the image. An online order counts once per order number, however many
            emails or screenshots show it, and a receipt email is also identified by its
            signature.
          </li>
          <li>
            Images labeled as AI-generated, or saved from photo-editing software, are refused.
            Upload the original photo or screenshot.
          </li>
          <li>
            Stackd applies a daily cap on total payouts, separately on each chain. When it is
            reached, claims on that chain pause until the next day; your verified receipt stays
            claimable.
          </li>
          <li>
            When the treasury holds none of a brand&apos;s stock, payouts in it are paused. A
            receipt sent then is still checked, and you are shown what it would earn, but it is
            not claimable and nothing is held or owed for it. It isn&apos;t used up either: you can
            send it again once payouts reopen, while it is still within the date window.
          </li>
          <li>
            Receipts in other currencies are converted to US dollars at the European Central Bank
            reference rate for that day. If no rate is available, the receipt is refused rather
            than guessed at.
          </li>
          <li>
            The number of shares depends on the share price at the moment of payout, so the figure
            you are shown before claiming is an estimate. The price is checked against two
            sources: on Solana the onchain market price, on Base a Chainlink price feed, each
            against the listed share price. Where they differ, the higher is used. If they differ
            by too much to trust either, the payout waits and your receipt stays claimable. On
            Base&apos;s test network, a stock with no Chainlink feed on Base is priced from the listed
            share price alone.
          </li>
        </ul>
        <p>
          We may change the rates and limits at any time. Changes apply to receipts submitted after
          the change.
        </p>
      </LegalSection>

      <LegalSection n={5} title="Fair use">
        <p>Do not:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>submit altered, generated, duplicated or someone else&apos;s receipts;</li>
          <li>submit the same receipt from several wallets;</li>
          <li>script, scrape or otherwise automate submissions;</li>
          <li>attempt to bypass the limits above.</li>
        </ul>
        <p>
          We may refuse a receipt, withhold a payout, or block a wallet or network address where we
          reasonably believe these rules were broken.
        </p>
      </LegalSection>

      <LegalSection n={6} title="Blockchain transfers are final">
        <p>
          Payouts are Solana or Base transactions. Once one is confirmed it cannot be reversed by
          us or by anyone else. If you give an address you do not control, or an exchange deposit address
          that does not support these tokens, the tokens are gone and we cannot recover them.
        </p>
        <p>
          You are responsible for your wallet and your keys. Stackd never asks for your seed phrase
          or private key, and nobody from Stackd will ever ask you for them.
        </p>
      </LegalSection>

      <LegalSection n={7} title="Availability">
        <p>
          Stackd is an early-stage project, originally built for a hackathon. It may be
          unavailable, paused, changed or discontinued at any time, and payouts depend on the
          treasury holding inventory. A test version runs on Solana&apos;s devnet, where tokens are
          worthless test assets.
        </p>
      </LegalSection>

      <LegalSection n={8} title="Services we rely on">
        <p>
          Verification uses Anthropic&apos;s Claude API. Solana reads and writes go through
          Helius, and Base ones through an RPC provider. Prices come from Jupiter and, on Base,
          Chainlink price feeds; exchange rates from the European Central Bank via Frankfurter;
          hosting from Vercel; and the database from Supabase. Their outages are
          outside our control. What each one receives is set out in the{' '}
          <Link href="/privacy" className="text-primary hover:underline">
            privacy policy
          </Link>
          .
        </p>
      </LegalSection>

      <LegalSection n={9} title="No warranty, and limited liability">
        <p>
          Stackd is provided as-is and free of charge, with no warranty of any kind. To the fullest
          extent the law allows, we are not liable for lost profits, lost tokens, missed rewards,
          price movements, or any indirect or consequential loss arising from your use of Stackd.
        </p>
        <p>Nothing here limits liability that cannot be limited by law.</p>
      </LegalSection>

      <LegalSection n={10} title="Changes and contact">
        <p>
          We may update these terms. The date at the top always reflects the current version, and
          continuing to use Stackd means accepting it.
        </p>
        <p>
          Questions, or a problem with a payout?{' '}
          <a
            href={CONTACT}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            Open an issue on GitHub
          </a>
          .
        </p>
      </LegalSection>
    </PageShell>
  );
}

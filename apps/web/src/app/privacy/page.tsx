import type { Metadata } from 'next';
import { LegalSection, PageShell } from '@/components/layout/PageShell';

/**
 * Every claim here is checked against the code, not aspirational:
 *   - the receipt image is sent to Claude and never persisted
 *     (apps/api/src/routes/verify-receipt.ts passes imageUrl: null)
 *   - a receipt email is held in memory only: its DKIM signature is checked
 *     (apps/api/src/lib/email-receipt.ts), then only its subject, the sender's
 *     domain and its body text go to Claude, never its address headers; what
 *     is kept is hashes of its signature and Message-ID (emailIdentityKeys)
 *     plus the same extracted fields as a photo
 *   - a SHA-256 of the image and a fingerprint of its printed details are
 *     stored, which is what makes duplicates detectable without keeping photos
 *   - IP + wallet + timestamp rows live in stackd.submission_attempts and are
 *     deleted once they are 25 hours old, by the next submission or the
 *     scheduled uptime check, whichever comes first (purgeOldAttempts)
 *   - usage is counted in aggregate only: scripts/mainnet/check.ts reports
 *     totals and a repeat rate, and never prints an address
 *   - a receipt that verifies for a brand whose payouts are paused is not
 *     stored either: stackd.paused_demand keeps hashes of its duplicate keys,
 *     its brand and the reward it would have paid, with no wallet or IP
 *     (apps/api/src/lib/store/demand.ts)
 *   - the approximate location (Vercel's IP country and region headers) and
 *     the Base not-a-US-person declaration are checked per request and never
 *     stored (apps/api/src/lib/eligibility.ts)
 *   - a receipt record keeps the chain it is paid on; a Base payout's memo is
 *     an HMAC of the receipt fingerprint (packages/base/src/memo.ts), public
 *     on Base and meaningless without the secret
 *   - connecting a Base wallet only asks it for its address
 *     (eth_requestAccounts, components/submit/BaseWallet.tsx); nothing is
 *     signed, and the browser keeps only which wallet it was (localStorage
 *     "stackd:base-wallet"), to reconnect
 *   - Owner status reads the public token balance of the Base address and that
 *     address's own past Base receipts (apps/api/src/lib/owner.ts); it stores
 *     nothing new beyond the receipt's rate and raw payout amount
 *   - no analytics, no tracking cookies anywhere in apps/web
 * If any of that changes, this page has to change with it.
 */

const UPDATED = '2026-12-14';
const CONTACT = 'https://github.com/noobshole/stackd/issues';

export const metadata: Metadata = {
  title: 'Privacy',
  description: 'What Stackd collects, who else sees it, and how long it is kept.',
};

export default function PrivacyPage() {
  return (
    <PageShell
      title="Privacy"
      intro="Stackd has no accounts, no passwords and no tracking. It does handle receipts and wallet addresses, so here is exactly what happens to them."
      updated={UPDATED}
    >
      <LegalSection n={1} title="What we collect">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="font-medium text-ink">The wallet address you submit,</strong> on
            Solana or Base. Needed to send the payout. Connecting a wallet shares only its address
            with the site: you never sign anything to be paid.
          </li>
          <li>
            <strong className="font-medium text-ink">The receipt image.</strong> It is sent to
            Claude to be read, and <strong className="font-medium text-ink">we do not store it</strong>.
          </li>
          <li>
            <strong className="font-medium text-ink">Or the receipt email, if you upload one.</strong>{' '}
            We check the store&apos;s signature on it, then send Claude only its subject and text,
            not the addresses in its headers.{' '}
            <strong className="font-medium text-ink">We do not store the email.</strong> Its text
            can include your name or delivery address, which Claude sees while reading it. We keep
            a one-way hash of the email&apos;s signature and message ID, so it cannot be claimed
            twice.
          </li>
          <li>
            <strong className="font-medium text-ink">A fingerprint of the receipt.</strong> A
            one-way hash of the image, plus the merchant, date, total and transaction number. This
            is how the same receipt is refused a second time without keeping the photo. A hash
            cannot be turned back into your image.
          </li>
          <li>
            <strong className="font-medium text-ink">What Claude read:</strong> merchant, total,
            currency, date, transaction number, and how confident it was.
          </li>
          <li>
            <strong className="font-medium text-ink">The payout record:</strong> the amount, the
            exchange rate used, the chain it was paid on, and the transaction signatures or hashes.
          </li>
          <li>
            <strong className="font-medium text-ink">Your IP address and a timestamp,</strong> used
            only to enforce rate limits.
          </li>
          <li>
            <strong className="font-medium text-ink">Your approximate location:</strong> the
            country and region our host, Vercel, works out from your IP address. We check it on each
            submission and claim, because Stackd can&apos;t pay out in countries and regions under
            US sanctions, on Base in the US, or where a share&apos;s issuer doesn&apos;t offer it,
            and{' '}
            <strong className="font-medium text-ink">we do not store it</strong>. A receipt we
            can&apos;t pay because of where you are is not stored either.
          </li>
          <li>
            <strong className="font-medium text-ink">If you&apos;re paid on Base,</strong> your
            confirmation that you&apos;re not a US person. It&apos;s checked with that submission and{' '}
            <strong className="font-medium text-ink">not stored</strong>.
          </li>
          <li>
            <strong className="font-medium text-ink">For Owner status on Base,</strong> we read
            the public balance of your Base address in the brands&apos; tokens, and count that
            address&apos;s past Base receipts with us. Each receipt record keeps the rate it was paid
            at and the exact token amount sent. Nothing else is collected for it.
          </li>
          <li>
            <strong className="font-medium text-ink">If a brand&apos;s payouts are paused</strong>{' '}
            while we restock, your receipt is not stored and nothing is paid. We count it toward that
            brand&apos;s demand: a one-way hash of its fingerprint, the brand and the reward it would
            have paid, with no wallet address or IP. The hash means the same receipt is counted
            once.
          </li>
        </ul>
        <p>
          We never ask for your name, email address, phone number, date of birth, payment details
          or any government ID. A receipt email you choose to upload may contain some of these; it
          is handled as described above. There is no account to create and no password to store. We never
          ask for your seed phrase or private key.
        </p>
      </LegalSection>

      <LegalSection n={2} title="Why we collect it">
        <p>
          To read your receipt, to check it is genuine and has not already been claimed, to convert
          the total to US dollars, to check we are allowed to pay you where you are, to send the
          payout, and to stop one person draining the treasury
          with repeated or automated submissions.
        </p>
        <p>
          We also count receipts in aggregate, for example how many wallets come back for a second
          claim, or how many receipts arrived for a brand while its payouts were paused, to
          learn whether Stackd works and which brands to restock. Those figures are totals and never identify a
          person or a wallet. Nothing is used for advertising or profiling, and nothing is sold.
        </p>
      </LegalSection>

      <LegalSection n={3} title="Who else sees it">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="font-medium text-ink">Anthropic (Claude API)</strong> receives the
            receipt image, or a receipt email&apos;s subject and text, and returns the extracted
            fields, either directly or through{' '}
            <strong className="font-medium text-ink">OpenRouter</strong>, which relays the request
            to Anthropic. Their terms govern what they do with it.
          </li>
          <li>
            <strong className="font-medium text-ink">Supabase</strong> hosts the database, in
            Singapore, holding the receipt records described above.
          </li>
          <li>
            <strong className="font-medium text-ink">Helius</strong> relays our Solana requests, so
            it sees the addresses being looked up. The service we use to reach{' '}
            <strong className="font-medium text-ink">Base</strong> does the same for Base payouts.
          </li>
          <li>
            <strong className="font-medium text-ink">Vercel</strong> hosts the site, and runs the
            service that checks receipts and sends payouts in Singapore. It keeps standard server
            logs.
          </li>
          <li>
            To check a receipt email&apos;s signature we look up the store&apos;s public signing
            key in <strong className="font-medium text-ink">DNS</strong>. The lookup names the
            store, never you.
          </li>
          <li>
            <strong className="font-medium text-ink">Jupiter</strong>,{' '}
            <strong className="font-medium text-ink">Chainlink</strong>&apos;s price feeds on Base
            and the{' '}
            <strong className="font-medium text-ink">European Central Bank (via Frankfurter)</strong>{' '}
            provide prices and exchange rates. None of them receives anything about you.
          </li>
        </ul>
      </LegalSection>

      <LegalSection n={4} title="Blockchains are public and permanent">
        <p>
          Your payout is a public transaction on Solana or Base. Your wallet address, the token,
          the amount and the time are visible to anyone, forever, and cannot be deleted or hidden
          by us or by you. Anyone who knows your address can also see everything else it holds.
        </p>
        <p>
          A payout on Base also carries a short code in its memo: a keyed hash of the receipt, so
          anyone can see that no receipt was paid twice. Without our secret key it reveals nothing
          about what you bought.
        </p>
        <p>If that matters to you, use a separate wallet address for Stackd.</p>
      </LegalSection>

      <LegalSection n={5} title="How long we keep it">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="font-medium text-ink">Receipt records</strong> (the fingerprint,
            extracted fields and payout details) are kept indefinitely. Deleting them would let the
            same receipt be claimed again.
          </li>
          <li>
            <strong className="font-medium text-ink">Paused-brand counts</strong> are kept
            indefinitely. They hold no wallet address, IP or receipt details.
          </li>
          <li>
            <strong className="font-medium text-ink">IP addresses</strong> are deleted
            automatically, usually within two days of the submission.
          </li>
          <li>
            <strong className="font-medium text-ink">Your location</strong>, and on Base your
            not-a-US-person confirmation, are checked and discarded, never stored.
          </li>
          <li>
            <strong className="font-medium text-ink">Receipt images and emails</strong> are never
            written to our storage at all.
          </li>
        </ul>
      </LegalSection>

      <LegalSection n={6} title="Cookies and tracking">
        <p>
          Stackd sets no cookies, runs no analytics and embeds no third-party trackers. Your
          browser remembers which wallet you connected, so it can reconnect next time. That stays
          on your device.
        </p>
      </LegalSection>

      <LegalSection n={7} title="Your choices">
        <p>
          The simplest control is not submitting a receipt: nothing is collected until you do. You
          can ask what we hold about an address, or ask us to delete it, and we will do what is
          technically possible. Two limits are worth stating plainly: blockchain transactions
          cannot be deleted by anyone, and we keep receipt fingerprints so a deleted receipt cannot
          be claimed again.
        </p>
      </LegalSection>

      <LegalSection n={8} title="Children">
        <p>Stackd is not for anyone under 18, and we do not knowingly collect their data.</p>
      </LegalSection>

      <LegalSection n={9} title="Changes and contact">
        <p>
          If what we collect changes, this page changes with it, and the date at the top will show
          it.
        </p>
        <p>
          To ask a question or request deletion,{' '}
          <a
            href={CONTACT}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            open an issue on GitHub
          </a>
          .
        </p>
      </LegalSection>
    </PageShell>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useWallet } from '@solana/wallet-adapter-react';
import { BRANDS, BRAND_BY_SLUG, BRAND_BY_TICKER, type Brand } from '@stackd/solana';
import { baseStock, baseTokenLabel, parseBaseAddress, type BaseNetwork } from '@stackd/base/web';
import { useXStockPrices } from '@/hooks/useXStockData';
import { useBaseNetwork } from '@/hooks/useBaseNetwork';
import { ownerStatusKey, useOwnerStatus } from '@/hooks/useOwnerStatus';
import {
  confirmReceipt,
  PayoutPendingError,
  verifyReceipt,
  type ConfirmResponse,
  type OwnerBrandStatus,
  type OwnerStatus,
  type PayoutChain,
  type VerifyResponse,
} from '@/lib/verify';
import { ConnectPrompt } from '@/components/ui/ConnectPrompt';
import { BrandMark, SectionHeader } from '@/components/ui/primitives';
import { PayoutDestination } from '@/components/submit/PayoutDestination';
import { useReportPayoutChain } from '@/components/layout/payout-chain';
import { baseBrandNames, baseBrands } from '@/lib/base-brands';
import { formatMoney, formatTokenAmount, formatUsd } from '@/lib/format';

/** The brand behind a result: its Solana xStock ticker, or its Base stock's. */
function brandOf(ticker: string | null | undefined): Brand | undefined {
  if (!ticker) return undefined;
  const stock = baseStock(ticker);
  return BRAND_BY_TICKER[ticker] ?? (stock ? BRAND_BY_SLUG[stock.slug] : undefined);
}

// The API refuses anything bigger (its host caps a request at 4.5 MB).
const MAX_BYTES = 4 * 1024 * 1024;
const ACCEPTED = ['image/jpeg', 'image/png', 'application/pdf'];

/**
 * A saved receipt email. Browsers label .eml files message/rfc822 when the OS
 * knows the type and leave it empty when it doesn't, so the name decides too.
 */
function isEmailFile(file: File): boolean {
  return file.type === 'message/rfc822' || /\.eml$/i.test(file.name);
}

type Stage = 'idle' | 'verifying' | 'result';

/**
 * The phases the backend actually moves through, surfaced while the request is
 * in flight. Claude's call is the long pole and reports no progress of its
 * own, so these advance on a timer rather than on real events.
 */
const PHOTO_PHASES = [
  'Uploading receipt',
  'Reading the image',
  'Extracting merchant and total',
  'Checking for tampering',
  'Matching against Stackd brands',
];

const EMAIL_PHASES = [
  'Uploading email',
  "Checking the store's signature",
  'Reading the total',
  'Matching against Stackd brands',
];

export function SubmitForm() {
  const { publicKey } = useWallet();
  const { data: prices } = useXStockPrices();
  const { network: baseNetwork } = useBaseNetwork();
  const params = useSearchParams();

  // ?chain=base preselects Base; it only takes effect while the API pays on Base.
  const [chainChoice, setChainChoice] = useState<PayoutChain>(
    params.get('chain') === 'base' ? 'base' : 'solana',
  );
  const chain: PayoutChain = baseNetwork ? chainChoice : 'solana';
  useReportPayoutChain(chain);
  const [baseInput, setBaseInput] = useState('');
  const [notUsPerson, setNotUsPerson] = useState(false);
  const baseAddress = chain === 'base' ? parseBaseAddress(baseInput) : null;
  const ownerStatus = useOwnerStatus(chain === 'base', baseAddress);
  const queryClient = useQueryClient();

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [stage, setStage] = useState<Stage>('idle');
  const [phase, setPhase] = useState(0);
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [claim, setClaim] = useState<ConfirmResponse | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [pending, setPending] = useState<PayoutPendingError | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isEmail = file ? isEmailFile(file) : false;
  const phases = isEmail ? EMAIL_PHASES : PHOTO_PHASES;

  // Object URLs leak until revoked.
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Advance the status line while the request is in flight.
  useEffect(() => {
    if (stage !== 'verifying') return;
    setPhase(0);
    const id = window.setInterval(() => {
      setPhase((p) => Math.min(p + 1, phases.length - 1));
    }, 1700);
    return () => window.clearInterval(id);
  }, [stage, phases.length]);

  const busy = stage === 'verifying';
  // A payout under way belongs to the receipt on screen, so the receipt stays
  // until the answer is back.
  const locked = busy || claiming;

  // The chain can't change under a result: a verified receipt is claimable
  // only on the chain it was checked for.
  const destination = baseNetwork && (
    <PayoutDestination
      chain={chain}
      onChain={setChainChoice}
      network={baseNetwork}
      locked={busy || stage === 'result'}
      baseInput={baseInput}
      onBaseInput={setBaseInput}
      notUsPerson={notUsPerson}
      onNotUsPerson={setNotUsPerson}
    />
  );

  if (chain === 'solana' && !publicKey) {
    return (
      <>
        <SectionHeader
          title="Submit a receipt"
          description="Upload a receipt and get the brand's tokenized shares sent to your wallet."
        />
        {destination && <div className="mb-4 max-w-xl">{destination}</div>}
        <ConnectPrompt
          body={
            baseNetwork
              ? 'Cashback on Solana is paid straight to your Solana address, so connect a wallet first. Or choose Base above and paste a Base address.'
              : 'Cashback is paid straight to your Solana address, so Stackd needs a wallet connected before you can submit a receipt.'
          }
        />
      </>
    );
  }

  function acceptFile(next: File | null) {
    if (!next || locked) return;

    // A file we can't take leaves whatever is on screen as it was.
    if (!ACCEPTED.includes(next.type) && !isEmailFile(next)) {
      setFileError('Upload a JPG, PNG or PDF receipt, or the receipt email as an .eml file.');
      return;
    }
    if (next.size > MAX_BYTES) {
      setFileError('That file is over 4 MB. Try a photo instead of a full-resolution scan.');
      return;
    }
    reset();
    setFile(next);
  }

  const wallet = chain === 'base' ? baseAddress : (publicKey?.toBase58() ?? null);
  const ready = Boolean(file && wallet && (chain === 'solana' || notUsPerson));

  async function submit() {
    if (!file || !wallet || !ready) return;

    setStage('verifying');
    setRequestError(null);
    setResult(null);

    try {
      const response = await verifyReceipt(
        file,
        wallet,
        chain === 'base' ? { chain, notUsPerson } : {},
      );
      setResult(response);
      setStage('result');
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Verification failed.');
      setStage('idle');
    }
  }

  async function claimReward() {
    if (!result?.receiptId) return;

    setClaiming(true);
    setClaimError(null);
    try {
      setClaim(await confirmReceipt(result.receiptId));
      // A Base payout starts (or adds to) a hold period: show it.
      if (chain === 'base') void queryClient.invalidateQueries({ queryKey: ownerStatusKey(baseAddress) });
    } catch (error) {
      if (error instanceof PayoutPendingError) setPending(error);
      else setClaimError(error instanceof Error ? error.message : 'Payout failed.');
    } finally {
      setClaiming(false);
    }
  }

  function reset() {
    setFile(null);
    setResult(null);
    setRequestError(null);
    setFileError(null);
    setClaim(null);
    setClaimError(null);
    setPending(null);
    setClaiming(false);
    setStage('idle');
  }

  // Convert the USD cashback into a share count using the live Jupiter price.
  // Solana only: a Base stock's token price carries its own multiplier, so the
  // count there is worked out by the API at payout.
  const resultChain: PayoutChain = result?.chain ?? chain;
  const brand = resultChain === 'solana' ? brandOf(result?.ticker) : undefined;
  const price = brand ? (prices?.[brand.mint]?.usd ?? null) : null;
  const shares =
    result?.cashbackUsd != null && price ? result.cashbackUsd / price : null;

  // Which brands Base pays depends on the network: McDonald's is test-network only.
  const paidOnBase = baseBrands(baseNetwork ?? 'mainnet');
  const paidOnBaseNames = baseBrandNames(baseNetwork ?? 'mainnet');

  const brandList = (
    <section className="card p-5">
      <h2 className="text-sm font-medium text-ink">
        {chain === 'base' ? 'Brands paid on Base' : 'Supported brands'}
      </h2>
      {chain === 'base' && (
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          {baseNetwork === 'sepolia'
            ? `On the Base Sepolia test network, Stackd pays ${paidOnBaseNames} receipts in Stackd test tokens. They have no value and are not issued by Coinbase. Other brands pay on Solana.`
            : `On Base, Stackd pays ${paidOnBaseNames} receipts in Coinbase Tokenized Stocks. Other brands pay on Solana.`}
        </p>
      )}
      <ul className="mt-3 grid grid-cols-2 gap-2">
        {(chain === 'base'
          ? paidOnBase
          : BRANDS.map((b) => ({ brand: b, ticker: null }))
        ).map(({ brand: b, ticker }) => (
          <li key={b.slug} className="flex items-center gap-2.5 rounded-lg bg-sunken px-3 py-2">
            <BrandMark brand={b} size={26} />
            <span className="min-w-0">
              <span className="block truncate text-xs text-ink">{b.name}</span>
              <span className="num block text-2xs text-ink-muted">
                {b.pctBack}% back{ticker ? ` · ${baseTokenLabel(ticker, baseNetwork)}` : ''}
              </span>
              {ticker && ownerStatus && (
                <OwnerLine
                  status={ownerStatus.brands.find((s) => s.ticker === ticker)}
                  ownerPct={b.pctBack + ownerStatus.bonusPoints}
                />
              )}
            </span>
          </li>
        ))}
      </ul>
      {chain === 'base' && ownerStatus && <OwnerNote status={ownerStatus} />}
    </section>
  );

  return (
    <>
      <SectionHeader
        title="Submit a receipt"
        description="We check the receipt is genuine, read the total, and work out what you've earned."
      />

      <div className="grid gap-4 lg:grid-cols-[1.15fr_1fr]">
        {/* --- Upload --- */}
        <div className="space-y-4">
          {destination}

          {/* On Base only some brands pay: say so before the upload, not after it. */}
          {chain === 'base' && brandList}

          <section className="card p-5">
            <h2 className="text-sm font-medium text-ink">Your receipt</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">
              Any receipt from a supported brand. The merchant and total are read for you, so there&apos;s
              nothing to type in.
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
              <span className="font-medium text-ink">Got the receipt by email?</span> Upload the email
              itself as an .eml file (Gmail: ⋮ → Download message). It carries the store&apos;s own
              signature, so it&apos;s proved genuine and earns on the full total.
            </p>

            <div
              // Always cancelled, even while locked: otherwise the browser opens
              // the dropped file in place of the page.
              onDragOver={(e) => {
                e.preventDefault();
                if (!locked) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                acceptFile(e.dataTransfer.files?.[0] ?? null);
              }}
              className={`mt-3.5 rounded-xl border border-dashed transition-colors ${
                dragging ? 'border-primary bg-primary-soft' : 'border-line-strong bg-sunken'
              }`}
            >
              {previewUrl ? (
                <div className="flex items-center gap-4 p-4">
                  <div className="relative h-28 w-20 shrink-0 overflow-hidden rounded-lg border border-line">
                    {file?.type === 'application/pdf' || isEmail ? (
                      <div className="flex h-28 w-20 items-center justify-center bg-surface text-2xs text-ink-subtle">
                        {isEmail ? 'Email' : 'PDF'}
                      </div>
                    ) : (
                      /* Local object URL; next/image would only add indirection. */
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={previewUrl}
                        alt="Receipt preview"
                        className="h-28 w-20 object-cover"
                      />
                    )}

                    {/* Scan line, only while Claude is actually reading it. */}
                    {busy && (
                      <div
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 top-0 h-full"
                      >
                        <div className="h-8 w-full animate-scan bg-gradient-to-b from-transparent via-primary/35 to-transparent" />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-ink">{file?.name}</p>
                    <p className="num text-xs text-ink-subtle">
                      {((file?.size ?? 0) / 1024).toFixed(0)} KB
                    </p>
                    {!locked && (
                      <button
                        type="button"
                        onClick={() => inputRef.current?.click()}
                        className="mt-2 text-xs font-medium text-primary hover:underline"
                      >
                        Replace
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="flex w-full flex-col items-center gap-2 px-6 py-9 text-center"
                >
                  <svg
                    width="26"
                    height="26"
                    viewBox="0 0 26 26"
                    fill="none"
                    aria-hidden
                    className="text-ink-subtle"
                  >
                    <path
                      d="M13 17V6m0 0L8.5 10.5M13 6l4.5 4.5M4 18v2a2 2 0 002 2h14a2 2 0 002-2v-2"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {/* Touch screens can't drop a file, but they can take a photo. */}
                  <span className="text-sm text-ink [@media(pointer:coarse)]:hidden">
                    Drop a receipt or browse
                  </span>
                  <span className="hidden text-sm text-ink [@media(pointer:coarse)]:inline">
                    Take a photo or choose a file
                  </span>
                  <span className="text-xs text-ink-subtle">
                    JPG, PNG, PDF or receipt email (.eml) · up to 4 MB
                  </span>
                </button>
              )}
            </div>

            <input
              ref={inputRef}
              type="file"
              accept="image/jpeg,image/png,application/pdf,message/rfc822,.eml"
              className="sr-only"
              onChange={(e) => {
                const next = e.target.files?.[0] ?? null;
                // Cleared, or picking the same file again would not count as a change.
                e.target.value = '';
                acceptFile(next);
              }}
            />

            {fileError && <p className="mt-2.5 text-xs text-loss">{fileError}</p>}
            {requestError && <p className="mt-2.5 text-xs text-loss">{requestError}</p>}
          </section>

          {chain !== 'base' && brandList}
        </div>

        {/* --- Result rail --- */}
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="card p-5">
            {stage === 'verifying' && <Verifying phases={phases} phase={phase} />}

            {stage !== 'verifying' && !result && (
              <>
                <h2 className="text-sm font-medium text-ink">Ready when you are</h2>
                <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                  {isEmail
                    ? "We check the store's signature on the email, then read the total, date and order number."
                    : 'Claude extracts the merchant, total and date, and flags anything that looks edited or generated.'}
                </p>
                <button
                  type="button"
                  onClick={submit}
                  disabled={!ready}
                  className="btn-primary mt-5 w-full"
                >
                  Verify receipt
                </button>
                {chain === 'base' && !(baseAddress && notUsPerson) && (
                  <p className="mt-2.5 text-center text-2xs leading-relaxed text-ink-muted">
                    {baseAddress
                      ? "Confirm you're not a US person to be paid on Base."
                      : "Add the Base address to pay, then confirm you're not a US person."}
                  </p>
                )}
                <p className="mt-3 text-center text-2xs leading-relaxed text-ink-subtle">
                  3 receipts per wallet per day. Duplicates are rejected.
                </p>
              </>
            )}

            {stage === 'result' && result && (
              <Result
                result={result}
                chain={resultChain}
                baseNetwork={baseNetwork}
                shares={shares}
                priceKnown={price != null}
                claim={claim}
                claiming={claiming}
                claimError={claimError}
                pending={pending}
                onClaim={claimReward}
                onReset={reset}
              />
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

function Verifying({ phases, phase }: { phases: string[]; phase: number }) {
  return (
    <div className="py-2">
      <h2 className="text-sm font-medium text-ink">Verifying</h2>

      <ul className="mt-4 space-y-2.5">
        {phases.map((label, i) => {
          const done = i < phase;
          const active = i === phase;
          return (
            <li
              key={label}
              className={`flex items-center gap-2.5 text-xs transition-colors ${
                active ? 'text-ink' : done ? 'text-ink-muted' : 'text-ink-subtle'
              }`}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {done ? (
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
                    <path
                      d="M2.5 6.5l2.5 2.5 4.5-5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : active ? (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-primary" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-line-strong" />
                )}
              </span>
              {label}
            </li>
          );
        })}
      </ul>

      <div className="skeleton mt-5 h-9 w-full rounded-lg" />
    </div>
  );
}

function Result({
  result,
  chain,
  baseNetwork,
  shares,
  priceKnown,
  claim,
  claiming,
  claimError,
  pending,
  onClaim,
  onReset,
}: {
  result: VerifyResponse;
  chain: PayoutChain;
  baseNetwork: BaseNetwork | null;
  shares: number | null;
  priceKnown: boolean;
  claim: ConfirmResponse | null;
  claiming: boolean;
  claimError: string | null;
  pending: PayoutPendingError | null;
  onClaim: () => void;
  onReset: () => void;
}) {
  const brand = brandOf(result.ticker);
  // On Base Sepolia the payout is a Stackd test token, named by its own symbol.
  const testnet = chain === 'base' && baseNetwork === 'sepolia';
  const token = chain === 'base' && result.ticker ? baseTokenLabel(result.ticker, baseNetwork) : result.ticker;
  const converted =
    result.currency != null && result.currency !== 'USD' && result.originalAmount != null;

  const header = (
    <div className="flex items-center gap-3">
      {brand && <BrandMark brand={brand} size={38} />}
      <div className="min-w-0">
        <h2 className="text-sm font-medium text-ink">{result.brand} receipt verified</h2>
        <p className="num text-xs text-ink-muted">
          {result.verifiedBy
            ? `Signed by ${result.verifiedBy.domain}`
            : result.confidence != null && `${Math.round(result.confidence * 100)}% confidence`}
        </p>
      </div>
    </div>
  );

  const breakdown = (
    <>
      <dl className="num mt-4 space-y-2.5 text-sm">
        <Row
          label="Receipt total"
          value={
            converted
              ? `${formatMoney(result.originalAmount, result.currency)} ≈ ${formatUsd(result.amountUsd)}`
              : formatUsd(result.amountUsd)
          }
          muted
        />
        {result.eligibleUsd != null && (
          <Row label="Earns cashback" value={formatUsd(result.eligibleUsd)} muted />
        )}
        <Row label={cashbackLabel(result)} value={formatUsd(result.cashbackUsd)} muted />
        <div className="border-t border-line pt-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-ink-muted">
              {result.regionBlocked ? `${token} it would earn` : `${token} to you`}
            </dt>
            <dd className="text-base font-medium text-ink">
              {chain === 'base'
                ? `${formatUsd(result.cashbackUsd)} worth`
                : shares != null
                  ? formatTokenAmount(shares)
                  : '—'}
            </dd>
          </div>
        </div>
      </dl>

      {chain === 'base' && (
        <p className="mt-2 text-2xs leading-relaxed text-ink-subtle">
          {testnet
            ? `Paid on the Base Sepolia test network in ${token}, a Stackd test token with no value. The amount is worked out from the real stock's live price when you claim.`
            : 'Paid on Base in Coinbase Tokenized Stocks. The number of shares is worked out from the live price when you claim.'}
        </p>
      )}

      {converted && result.fxRate != null && (
        <p className="num mt-2 text-2xs leading-relaxed text-ink-subtle">
          Converted at 1 USD = {result.fxRate.toLocaleString('en-US')} {result.currency}
          {result.fxRateDate && `, ECB reference rate for ${result.fxRateDate}`}.
        </p>
      )}

      {result.digitalCapUsd != null && (
        <p className="num mt-2 text-2xs leading-relaxed text-ink-subtle">
          Online orders earn cashback on up to {formatUsd(result.digitalCapUsd)} of the total.
        </p>
      )}

      {chain === 'solana' && !priceKnown && (
        <p className="mt-2 text-2xs leading-relaxed text-ink-subtle">
          Share count pending: no live price for {result.ticker} right now.
        </p>
      )}
    </>
  );

  const remaining = result.submissionsRemaining != null && (
    <p className="num mt-2 text-center text-2xs text-ink-subtle">
      {result.submissionsRemaining} of 3 submissions left today
    </p>
  );

  if (result.regionBlocked) {
    return (
      <>
        {header}
        {breakdown}

        <p className="mt-4 rounded-lg bg-sunken px-3 py-2.5 text-2xs leading-relaxed text-ink-muted">
          {result.reason}
        </p>

        <button type="button" onClick={onReset} className="btn-ghost mt-5 w-full">
          Try another receipt
        </button>
        {remaining}
      </>
    );
  }

  if (result.paused) {
    return (
      <>
        {header}
        <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-2.5 py-1 text-2xs font-medium text-primary">
          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />
          Payout pending
        </span>
        {breakdown}

        <p className="mt-4 rounded-lg bg-sunken px-3 py-2.5 text-2xs leading-relaxed text-ink-muted">
          Payouts in {token} are paused while we restock. This receipt wasn&apos;t used up
          {result.resendBy
            ? `: if they reopen by ${formatDay(result.resendBy)}, send it again then.`
            : ': send it again once they reopen.'}
        </p>

        <a
          href={shareOnXUrl(result, shares, token, testnet)}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-primary mt-5 w-full"
        >
          Share on X
        </a>
        <button type="button" onClick={onReset} className="btn-ghost mt-2 w-full">
          Try another receipt
        </button>
        {remaining}
      </>
    );
  }

  if (result.flagged) {
    return (
      <>
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-loss-soft">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path
                d="M8 4.5v4M8 11.5h.01"
                stroke="#DC2626"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-ink">Not eligible</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">{result.reason}</p>
          </div>
        </div>

        {(result.merchantName || result.confidence != null) && (
          <div className="mt-4 rounded-lg bg-sunken px-3.5 py-3">
            <p className="label-caps">What Claude read</p>
            <dl className="num mt-2 space-y-1 text-xs text-ink-muted">
              {result.merchantName && <Row label="Merchant" value={result.merchantName} />}
              {result.date && <Row label="Date" value={result.date} />}
              {result.confidence != null && (
                <Row label="Confidence" value={`${Math.round(result.confidence * 100)}%`} />
              )}
            </dl>
          </div>
        )}

        <button type="button" onClick={onReset} className="btn-secondary mt-5 w-full">
          Try another receipt
        </button>

        {result.submissionsRemaining != null && (
          <p className="num mt-3 text-center text-2xs text-ink-subtle">
            {result.submissionsRemaining} of 3 submissions left today
          </p>
        )}
      </>
    );
  }

  return (
    <>
      {header}
      {breakdown}

      {claim ? (
        <Claimed claim={claim} baseNetwork={baseNetwork} />
      ) : pending ? (
        <div className="mt-5 rounded-lg bg-sunken px-3 py-2.5 text-2xs leading-relaxed text-ink-muted">
          {pending.message}
          {pending.explorer && (
            <>
              {' '}
              <a
                href={pending.explorer}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-primary hover:underline"
              >
                {explorerName(chain)}
              </a>
            </>
          )}
        </div>
      ) : (
        <>
          <button
            type="button"
            onClick={onClaim}
            disabled={claiming || !result.receiptId}
            className="btn-primary mt-5 w-full"
          >
            {claiming ? `Sending ${token}…` : `Claim ${token}`}
          </button>
          {claimError && <p className="mt-2.5 text-xs text-loss">{claimError}</p>}
        </>
      )}

      <button type="button" onClick={onReset} disabled={claiming} className="btn-ghost mt-2 w-full">
        Submit another
      </button>
      {remaining}
    </>
  );
}

/** "Cashback (2%)", or with the Owner rate on all or part of the receipt. */
function cashbackLabel(result: VerifyResponse): string {
  if (result.ownerPct == null || result.ownerUsd == null) return `Cashback (${result.pctBack}%)`;
  const earning = result.eligibleUsd ?? result.amountUsd ?? 0;
  return result.ownerUsd >= earning - 0.005
    ? `Cashback (${result.ownerPct}%, Owner rate)`
    : `Cashback (${result.ownerPct}% on ${formatMoney(result.ownerUsd, 'USD')}, then ${result.pctBack}%)`;
}

/** "10 minutes", "6 hours", "30 days". */
function formatHold(seconds: number): string {
  if (seconds < 3600) {
    const m = Math.max(1, Math.round(seconds / 60));
    return `${m} minute${m === 1 ? '' : 's'}`;
  }
  if (seconds < 2 * 86_400) {
    const h = Math.round(seconds / 3600);
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  return `${Math.round(seconds / 86_400)} days`;
}

/** How long until `iso`: "a minute", "7 min", "5 h", "12 days". */
function until(iso: string): string {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 60_000) return 'a minute';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.ceil(hours / 24)} days`;
}

/** One brand's Owner status, under its rate on the Base brand list. */
function OwnerLine({ status, ownerPct }: { status: OwnerBrandStatus | undefined; ownerPct: number }) {
  const waiting = Boolean(status?.paid && status.kept === true && !status.owner && status.ownerFrom);
  // Keep the countdown moving between refreshes.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => tick((t) => t + 1), 20_000);
    return () => window.clearInterval(id);
  }, [waiting]);

  if (status?.owner) {
    return (
      <span className="num mt-0.5 flex items-center gap-1 text-2xs font-medium text-primary">
        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
        {status.remainingUsd > 0
          ? `Owner · ${ownerPct}% on your next ${formatMoney(status.remainingUsd, 'USD')}`
          : `Owner · ${ownerPct}% again next month`}
      </span>
    );
  }
  const text =
    waiting && status?.ownerFrom
      ? `Owner in ${until(status.ownerFrom)}`
      : status?.paid && status.kept === false
        ? `Hold all your ${status.token} for ${ownerPct}%`
        : `Owners get ${ownerPct}%`;
  return <span className="num mt-0.5 block text-2xs text-ink-subtle">{text}</span>;
}

/** What Owner status is, in one line. A Stackd cashback level, never a shareholder right. */
function OwnerNote({ status }: { status: OwnerStatus }) {
  const hold = `${formatHold(status.holdSeconds)}${status.network === 'sepolia' ? ' on this test network' : ''}`;
  const points = `${status.bonusPoints} point${status.bonusPoints === 1 ? '' : 's'}`;
  return (
    <p className="mt-3 text-2xs leading-relaxed text-ink-subtle">
      <span className="font-medium text-ink-muted">Owner status:</span> keep what Stackd pays you in a
      brand for {hold}, and that brand&apos;s receipts earn {points} more on your first{' '}
      {formatMoney(status.monthlyLimitUsd, 'USD')} each month. It&apos;s a Stackd cashback level, not
      a shareholder right.
    </p>
  );
}

/** "2026-11-03" → "3 Nov", read as the calendar day it names. */
function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/**
 * A post about a paused receipt's reward. The brand and the amount only: no
 * receipt total, image or wallet address.
 */
function shareOnXUrl(
  result: VerifyResponse,
  shares: number | null,
  token: string | null,
  testnet: boolean,
): string {
  const amount =
    shares != null ? `${formatTokenAmount(shares)} ${token}` : `${formatUsd(result.cashbackUsd)} of ${token}`;
  // A test token is worth nothing, so a testnet post never calls it stock.
  const text = testnet
    ? `Testing @stackd_ on Base Sepolia: my ${result.brand} receipt earned ${amount}, a Stackd test token.`
    : `My ${result.brand} receipt is worth ${amount} on @stackd_: cashback paid in tokenized ${result.brand} stock.`;
  const site =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : 'https://usestackd.vercel.app');
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(site)}`;
}

/** The landed payout, linked to the chain's explorer. */
function Claimed({ claim, baseNetwork }: { claim: ConfirmResponse; baseNetwork: BaseNetwork | null }) {
  const chain = claim.chain ?? 'solana';
  const href = claim.xstock.explorer ?? claim.xstock.solscan;
  const token = chain === 'base' ? baseTokenLabel(claim.xstock.ticker, baseNetwork) : claim.xstock.ticker;
  const where = chain === 'base' ? (baseNetwork === 'sepolia' ? ' on Base Sepolia' : ' on Base') : '';
  return (
    <div className="mt-5">
      <p className="label-caps">Sent{where}</p>

      <ul className="mt-2.5 space-y-2">
        <PayoutRow
          label={`${token}${
            claim.xstock.amount != null ? ` · ${formatTokenAmount(claim.xstock.amount)}` : ''
          }`}
          href={href}
          explorer={explorerName(chain)}
        />
      </ul>
    </div>
  );
}

function explorerName(chain: PayoutChain): string {
  return chain === 'base' ? 'Basescan' : 'Solscan';
}

function PayoutRow({
  label,
  href,
  explorer,
}: {
  label: string;
  href: string | undefined;
  explorer: string;
}) {
  return (
    <li className="flex items-center gap-2.5 rounded-lg bg-sunken px-3 py-2.5">
      {/* Indigo, not green — green means "the number went up", not "it sent". */}
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary-soft">
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden>
          <path
            d="M2.5 6.5l2.5 2.5 4.5-5"
            stroke="#4046B5"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="num min-w-0 flex-1 truncate text-xs text-ink">{label}</span>
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 text-2xs font-medium text-primary hover:underline"
        >
          {explorer}
        </a>
      )}
    </li>
  );
}

function Row({
  label,
  value,
  muted = false,
}: {
  label: string;
  value: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={muted ? 'text-ink-muted' : 'text-ink-subtle'}>{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  );
}

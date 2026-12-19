import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { getInitData, tg } from '../lib/telegram';
import { apiUrl } from '../lib/apiBase';

type Deposit = {
  id: string;
  amount_usd: number;
  minimum_usd: number;
  maximum_usd: number;
  payment_method: 'crypto';
  status: 'pending' | 'confirmed' | 'failed' | 'expired' | 'refunded' | string;
  provider_status: string | null;
  recovery_state: 'eligible' | 'stale' | 'terminal' | 'processing' | 'status_unavailable';
  pay_currency: string | null;
  payment_hash: string | null;
  can_edit_amount: boolean;
  has_invoice: boolean;
  can_resume: boolean;
  numeric_reference: string;
  invoice_created_at: string | null;
  replacement_warning: boolean;
};

type ApiResult = Record<string, unknown>;

function isRecord(value: unknown): value is ApiResult {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function money(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function shortened(value: string): string {
  return value.length > 22 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
}

function miniAppHeaders(accessToken: string): HeadersInit {
  return {
    Authorization: `Bearer ${accessToken}`,
    'X-Telegram-Init-Data': getInitData(),
  };
}

async function responseJson(response: Response): Promise<ApiResult> {
  const data: unknown = await response.json().catch(() => null);
  if (!isRecord(data)) throw new Error('The server returned an invalid response.');
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : 'The request could not be completed.');
  }
  return data;
}

function returnToBot() {
  const url = 'https://t.me/FaucetXbot';
  if (tg?.openTelegramLink) tg.openTelegramLink(url);
  else window.location.assign(url);
}

export function CryptoDepositScreen({ referenceId }: { referenceId: string }) {
  const { profile, session, isInTelegram, authError } = useAuth();
  const [deposit, setDeposit] = useState<Deposit | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [clock, setClock] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [checkoutFallbackUrl, setCheckoutFallbackUrl] = useState<string | null>(null);

  const loadDeposit = useCallback(async () => {
    if (!session?.access_token) return;
    const response = await fetch(apiUrl(`/api/ad-deposit/crypto-deposit/${encodeURIComponent(referenceId)}`), {
      headers: miniAppHeaders(session.access_token),
      cache: 'no-store',
    });
    const data = await responseJson(response);
    if (!isRecord(data.deposit)) throw new Error('Deposit details are unavailable.');
    const row = data.deposit;
    if (
      typeof row.id !== 'string' ||
      typeof row.amount_usd !== 'number' ||
      typeof row.minimum_usd !== 'number' ||
      typeof row.maximum_usd !== 'number' ||
      typeof row.status !== 'string'
    ) throw new Error('Deposit details are invalid.');
    setDeposit({
      id: row.id,
      amount_usd: row.amount_usd,
      minimum_usd: row.minimum_usd,
      maximum_usd: row.maximum_usd,
      payment_method: 'crypto',
      status: row.status,
      provider_status: typeof row.provider_status === 'string' ? row.provider_status : null,
      recovery_state: row.recovery_state === 'stale' ||
          row.recovery_state === 'terminal' ||
          row.recovery_state === 'processing' ||
          row.recovery_state === 'status_unavailable'
        ? row.recovery_state
        : 'eligible',
      pay_currency: typeof row.pay_currency === 'string' ? row.pay_currency : null,
      payment_hash: typeof row.payment_hash === 'string' ? row.payment_hash : null,
      can_edit_amount: row.can_edit_amount === true,
      has_invoice: row.has_invoice === true,
      can_resume: row.can_resume === true,
      numeric_reference: typeof row.numeric_reference === 'string' ? row.numeric_reference : row.id,
      invoice_created_at: typeof row.invoice_created_at === 'string' ? row.invoice_created_at : null,
      replacement_warning: row.replacement_warning === true,
    });
    setAmountInput(row.amount_usd.toFixed(2));
  }, [referenceId, session?.access_token]);

  useEffect(() => {
    if (!session?.access_token || !profile) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    void loadDeposit().catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load deposit.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [loadDeposit, profile, session?.access_token]);

  const refreshStatus = useCallback(async () => {
    if (!session?.access_token) return;
    const response = await fetch(apiUrl(`/api/ad-deposit/crypto-deposit/${encodeURIComponent(referenceId)}/status`), {
      headers: miniAppHeaders(session.access_token),
      cache: 'no-store',
    });
    const data = await responseJson(response);
    setDeposit((current) => current && typeof data.status === 'string'
      ? {
          ...current,
          status: data.status,
          provider_status: typeof data.provider_status === 'string' ? data.provider_status : null,
          recovery_state: data.recovery_state === 'stale' ||
              data.recovery_state === 'terminal' ||
              data.recovery_state === 'processing' ||
              data.recovery_state === 'status_unavailable'
            ? data.recovery_state
            : 'eligible',
          can_resume: data.can_resume === true,
          amount_usd: typeof data.amount_usd === 'number' ? data.amount_usd : current.amount_usd,
          numeric_reference: typeof data.numeric_reference === 'string' ? data.numeric_reference : current.numeric_reference,
          invoice_created_at: typeof data.invoice_created_at === 'string' ? data.invoice_created_at : current.invoice_created_at,
          pay_currency: typeof data.pay_currency === 'string' ? data.pay_currency : null,
          payment_hash: typeof data.payment_hash === 'string' ? data.payment_hash : null,
        }
      : current);
  }, [referenceId, session?.access_token]);

  useEffect(() => {
    if (
      !deposit ||
      (!['pending', 'expired', 'failed'].includes(deposit.status)) ||
      !session?.access_token
    ) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const poll = async () => {
      if (!active || attempts >= 74) return;
      attempts += 1;
      try {
        await refreshStatus();
        setError(null);
      } catch {
        setError('Payment status is temporarily unavailable. FaucetX will keep checking automatically.');
      }
      if (!active || attempts >= 74) return;
      const delay = attempts <= 20 ? 3_000 : attempts <= 44 ? 10_000 : 30_000;
      timeout = setTimeout(() => { void poll(); }, delay);
    };
    timeout = setTimeout(() => { void poll(); }, 3_000);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [deposit?.status, refreshStatus, session?.access_token]);

  async function confirmDeposit() {
    if (!session?.access_token || !deposit?.can_resume) return;
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amountInput.trim())) {
      setError('Enter a USD amount with no more than two decimal places.');
      return;
    }
    const amount = Number(amountInput);
    if (!Number.isFinite(amount) || amount < deposit.minimum_usd || amount > deposit.maximum_usd) {
      setError(`Amount must be between ${money(deposit.minimum_usd)} and ${money(deposit.maximum_usd)}.`);
      return;
    }
    setBusy(true);
    setError(null);
    let fallbackTimer: number | undefined;
    try {
      const response = await fetch(apiUrl(`/api/ad-deposit/crypto-deposit/${encodeURIComponent(referenceId)}/invoice`), {
        method: 'POST',
        headers: { ...miniAppHeaders(session.access_token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount_usd: amount }),
      });
      const data = await responseJson(response);
      if (data.replacement_created === true && typeof data.deposit_id === 'string') {
        const pathMarker = '/ad-deposit/crypto-deposit/';
        const markerIndex = window.location.pathname.lastIndexOf(pathMarker);
        const basePath = markerIndex >= 0 ? window.location.pathname.slice(0, markerIndex) : '';
        window.location.replace(`${basePath}${pathMarker}${encodeURIComponent(data.deposit_id)}`);
        return;
      }
      if (typeof data.invoice_url !== 'string') throw new Error('NOWPayments did not return a hosted invoice URL.');
      const invoiceUrl = new URL(data.invoice_url);
      if (
        invoiceUrl.protocol !== 'https:' ||
        !(invoiceUrl.hostname === 'nowpayments.io' || invoiceUrl.hostname.endsWith('.nowpayments.io'))
      ) throw new Error('The hosted invoice URL is not a trusted NOWPayments address.');
      setCheckoutFallbackUrl(null);
      fallbackTimer = window.setTimeout(() => {
        setCheckoutFallbackUrl(invoiceUrl.toString());
        setBusy(false);
      }, 2500);
      window.location.assign(invoiceUrl.toString());
    } catch (confirmError) {
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      setError(confirmError instanceof Error ? confirmError.message : 'Could not open the payment invoice.');
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!deposit?.has_invoice || deposit.status !== 'pending') return;
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [deposit?.has_invoice, deposit?.status]);

  function openCheckoutExternally() {
    if (!checkoutFallbackUrl) return;
    if (tg?.openLink) tg.openLink(checkoutFallbackUrl);
    else window.open(checkoutFallbackUrl, '_blank', 'noopener,noreferrer');
  }

  async function copyReference() {
    try {
      await navigator.clipboard.writeText(deposit?.numeric_reference ?? referenceId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Could not copy the deposit reference on this device.');
    }
  }

  function closePage() {
    if (tg?.close) tg.close();
    else returnToBot();
  }

  if (!isInTelegram || !getInitData()) {
    return <DepositMessage title="Open in Telegram" body="This private deposit page is available only through the FaucetX Telegram bot." action={returnToBot} actionText="Return to FaucetX Bot" />;
  }
  if (!profile || !session) {
    return <DepositMessage title="Telegram authentication required" body={authError ?? 'Open this deposit from the Confirm Deposit button in your FaucetX Telegram bot.'} action={returnToBot} actionText="Return to FaucetX Bot" />;
  }
  if (loading) {
    return <div className="flex min-h-[100dvh] items-center justify-center bg-[#100b1b] text-violet-100"><LoaderCircle className="h-7 w-7 animate-spin text-emerald-300" /></div>;
  }
  if (error && !deposit) {
    return <DepositMessage title="Deposit unavailable" body={error} action={() => { setError(null); setLoading(true); void loadDeposit().catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load deposit.')).finally(() => setLoading(false)); }} actionText="Try again" />;
  }
  if (!deposit) return null;

  const isSuccessful = deposit.status === 'confirmed';
  const isFailed = ['failed', 'expired', 'refunded'].includes(deposit.status) && deposit.recovery_state !== 'processing';
  const isPartial = deposit.provider_status === 'partially_paid';
  const isStale = deposit.recovery_state === 'stale';
  const cannotSafelyResume = deposit.recovery_state === 'status_unavailable' && !deposit.can_resume;
  const checkoutReturn = new URLSearchParams(window.location.search).get('checkout');
  const amountChanged = Number(amountInput) !== deposit.amount_usd;
  const invoiceExpiresAt = deposit.invoice_created_at
    ? Date.parse(deposit.invoice_created_at) + 72 * 60 * 60 * 1000
    : Number.NaN;
  const invoiceSecondsRemaining = Number.isFinite(invoiceExpiresAt)
    ? Math.max(0, Math.ceil((invoiceExpiresAt - clock) / 1000))
    : null;

  return (
    <main className="min-h-[100dvh] bg-[#100b1b] px-4 pb-8 pt-[max(20px,env(safe-area-inset-top))] text-white">
      <div className="mx-auto w-full max-w-lg">
        <header className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-violet-300/15 bg-violet-400/10">
              <ShieldCheck className="h-5 w-5 text-emerald-300" />
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-violet-200/50">FaucetX Rewards</p>
              <h1 className="text-base font-bold">Crypto Deposit</h1>
            </div>
          </div>
          {!isSuccessful && (
            <button type="button" onClick={returnToBot} className="flex items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-violet-100/70">
              <ArrowLeft className="h-3.5 w-3.5" /> Bot
            </button>
          )}
        </header>

        {isSuccessful ? (
          <section className="rounded-[28px] border border-emerald-300/20 bg-[#191629] p-6 text-center shadow-[0_24px_70px_rgba(0,0,0,0.3)] sm:p-8">
            <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-400/15">
              <CheckCircle2 className="h-9 w-9 text-emerald-300" />
            </div>
            <h2 className="text-2xl font-extrabold">Deposit Successful!</h2>
            <p className="mt-2 text-sm leading-6 text-violet-100/65">Your advertising balance has been credited successfully.</p>
            <div className="mt-7 space-y-3 rounded-2xl border border-white/8 bg-black/15 p-4 text-left">
              <Detail label="Deposit Reference" value={deposit.numeric_reference} />
              <Detail label="Internal Order ID" value={shortened(deposit.id)} />
              <Detail label="Amount Credited" value={`${money(deposit.amount_usd)} USD`} />
              <Detail label="Payment Currency" value={deposit.pay_currency?.toUpperCase() ?? 'Cryptocurrency'} />
              {deposit.payment_hash && <Detail label="Payment Hash" value={deposit.payment_hash} />}
              <Detail label="Payment Status" value="Successful" success />
            </div>
            <button type="button" onClick={closePage} className="mt-6 w-full rounded-2xl bg-emerald-400 px-5 py-4 font-extrabold text-[#102016] shadow-lg shadow-emerald-950/30 transition active:scale-[0.99]">
              Close Page
            </button>
            <button type="button" onClick={returnToBot} className="mt-3 inline-flex items-center gap-2 text-xs font-semibold text-violet-100/60">
              Return to FaucetX Bot <ExternalLink className="h-3 w-3" />
            </button>
          </section>
        ) : (
          <>
            <section className="rounded-[28px] border border-violet-200/10 bg-gradient-to-br from-[#211a34] to-[#191629] p-5 shadow-[0_24px_70px_rgba(0,0,0,0.3)] sm:p-6">
              <div className="mb-5 flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-100/45">Advertising Balance</p>
                  <h2 className="mt-2 text-2xl font-extrabold tracking-tight">{money(deposit.amount_usd)} <span className="text-sm font-bold text-violet-100/55">USD</span></h2>
                </div>
              </div>
              {deposit.can_edit_amount && !isFailed && (
                <div className="mb-5 rounded-2xl border border-violet-200/10 bg-black/15 p-3">
                  <label htmlFor="deposit-amount" className="mb-2 block text-xs font-semibold text-violet-100/60">
                    Deposit amount (min {money(deposit.minimum_usd)} · max {money(deposit.maximum_usd)})
                  </label>
                  <input
                    id="deposit-amount"
                    type="number"
                    min={deposit.minimum_usd}
                    max={deposit.maximum_usd}
                    step="0.01"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(event) => setAmountInput(event.target.value)}
                    disabled={busy || !deposit.can_resume}
                    className="w-full rounded-xl border border-white/10 bg-[#100b1b] px-3 py-3 text-sm font-bold outline-none focus:border-emerald-300/50 disabled:opacity-60"
                  />
                  {deposit.has_invoice && amountChanged && (
                    <p className="mt-2 text-xs leading-5 text-amber-100/70">
                      Creating an updated invoice will supersede the current one. Do not pay through the old invoice.
                    </p>
                  )}
                </div>
              )}
              <div className="space-y-3 border-t border-white/8 pt-4">
                <Detail label="Deposit Reference" value={deposit.numeric_reference} action={<button type="button" onClick={() => void copyReference()} className="rounded-lg p-1.5 text-violet-100/55" aria-label="Copy deposit reference">{copied ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}</button>} />
                <Detail label="Internal Order ID" value={shortened(deposit.id)} />
                <Detail label="Payment Method" value="Crypto / NOWPayments" />
                <Detail label="Payment Status" value={isFailed ? deposit.status : isPartial ? 'Partially paid · Not credited' : deposit.provider_status ?? 'Awaiting confirmation'} success={false} />
                {deposit.has_invoice && invoiceSecondsRemaining !== null && invoiceSecondsRemaining > 0 && (
                  <Detail
                    label="FaucetX resumption window"
                    value={`${Math.floor(invoiceSecondsRemaining / 3600)}h ${Math.floor((invoiceSecondsRemaining % 3600) / 60)}m remaining`}
                  />
                )}
              </div>
            </section>

            {deposit.replacement_warning && (
              <section className="mt-4 rounded-2xl border border-amber-300/15 bg-amber-400/5 p-4 text-xs leading-5 text-amber-100/80">
                This invoice replaces a previous deposit invoice. Do not pay through the previous checkout page. Any late verified payment to that earlier invoice will still be reconciled separately.
              </section>
            )}

            {isFailed ? (
              <section className="mt-4 rounded-2xl border border-rose-300/15 bg-rose-500/5 p-4">
                <div className="flex gap-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
                  <div>
                    <h3 className="font-bold text-rose-100">Payment {deposit.status}</h3>
                    <p className="mt-1 text-sm leading-5 text-rose-100/65">No Advertising Balance was credited. Return to the Telegram bot for help or to start another deposit.</p>
                  </div>
                </div>
              </section>
            ) : isStale || cannotSafelyResume ? (
              <section className="mt-4 rounded-2xl border border-amber-300/15 bg-amber-400/5 p-4">
                <div className="flex gap-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                  <div>
                    <h3 className="font-bold text-amber-100">
                      {isStale ? 'Invoice no longer resumable through FaucetX' : 'Payment status needs reconciliation'}
                    </h3>
                    <p className="mt-1 text-sm leading-5 text-amber-100/70">
                      {isStale
                        ? 'This unpaid attempt reached FaucetX’s 72-hour resumption limit. Do not pay through the old checkout page. Return to the Telegram bot to start a new deposit.'
                        : 'FaucetX could not safely verify this payment attempt. Your deposit is preserved. Retry the status check or contact support; do not pay through an old invoice or create another deposit yet.'}
                    </p>
                  </div>
                </div>
                {isStale && (
                  <button type="button" onClick={returnToBot} className="mt-4 w-full rounded-xl bg-emerald-400 px-4 py-3 text-sm font-bold text-[#102016]">
                    Return to Telegram Bot
                  </button>
                )}
              </section>
            ) : (
              <>
                {deposit.provider_status && !isPartial && (
                  <section className="mt-4 rounded-2xl border border-violet-200/10 bg-[#191629] p-4">
                    <h3 className="text-sm font-bold">Payment Processing</h3>
                    <p className="mt-1 text-xs leading-5 text-violet-100/60">
                      Your payment has been received or is awaiting network confirmation. Your Advertising Balance will update after verification.
                    </p>
                  </section>
                )}
                <section className="mt-4 rounded-2xl border border-violet-200/10 bg-[#191629] p-4">
                  <div className="flex gap-3">
                    {isPartial
                      ? <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                      : <LockKeyhole className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />}
                    <div>
                      <h3 className="text-sm font-bold">{isPartial ? 'Payment partially received' : 'Important payment notice'}</h3>
                      <p className="mt-1 text-xs leading-5 text-violet-100/60">
                        {isPartial
                          ? 'The payment is under the requested amount and has not been credited. Do not create another deposit; complete or resolve this invoice.'
                          : 'Pay only through the secure NOWPayments invoice. FaucetX credits your Advertising Balance only after server-side payment verification.'}
                      </p>
                    </div>
                  </div>
                </section>

                {checkoutReturn && (
                  <p className="mt-4 rounded-xl border border-white/10 bg-white/5 p-3 text-xs leading-5 text-violet-100/60">
                    Checkout returned to FaucetX. This page checks the verified payment status; the return URL alone does not confirm payment.
                  </p>
                )}

                <button
                  type="button"
                  disabled={busy || deposit.status !== 'pending' || !deposit.can_resume}
                  onClick={() => void confirmDeposit()}
                  className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-400 px-5 py-4 font-extrabold text-[#102016] shadow-lg shadow-emerald-950/30 transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
                  {busy
                    ? (deposit.has_invoice && amountChanged ? 'Creating updated invoice…' : 'Preparing secure checkout…')
                    : deposit.has_invoice && amountChanged
                      ? 'Create Updated Invoice'
                      : 'Continue to Payment'}
                </button>
                <p className="mt-3 text-center text-[11px] leading-5 text-violet-100/40">
                  The official NOWPayments checkout opens full-screen in this Telegram WebView. Your balance updates only after server-side payment verification.
                </p>
                {checkoutFallbackUrl && (
                  <div className="mt-4 rounded-2xl border border-amber-300/15 bg-amber-400/5 p-4">
                    <p className="text-sm font-semibold text-amber-100">The Telegram WebView did not open the checkout.</p>
                    <p className="mt-1 text-xs leading-5 text-amber-100/65">You can open the verified NOWPayments checkout externally, or try Confirm Deposit again.</p>
                    <button
                      type="button"
                      onClick={openCheckoutExternally}
                      className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-amber-200/20 bg-amber-200/10 px-4 py-3 text-sm font-bold text-amber-50"
                    >
                      Open checkout externally <ExternalLink className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </>
            )}

            <button type="button" onClick={() => void refreshStatus().catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not refresh payment status.'))} className="mx-auto mt-5 block text-xs font-semibold text-violet-100/55 underline decoration-white/20 underline-offset-4">
              Refresh payment status
            </button>
          </>
        )}

        {error && deposit && (
          <div role="alert" className="mt-4 rounded-xl border border-rose-300/15 bg-rose-500/5 px-4 py-3 text-sm text-rose-100/85">
            {error}
          </div>
        )}
      </div>
    </main>
  );
}

function Detail({
  label,
  value,
  action,
  success = false,
}: {
  label: string;
  value: string;
  action?: ReactNode;
  success?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span className="shrink-0 text-xs text-violet-100/45">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={`truncate text-right text-xs font-semibold ${success ? 'text-emerald-300' : 'text-violet-50/85'}`}>{value}</span>
        {action}
      </div>
    </div>
  );
}

function DepositMessage({
  title,
  body,
  action,
  actionText,
}: {
  title: string;
  body: string;
  action: () => void;
  actionText: string;
}) {
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[#100b1b] px-5 text-white">
      <section className="w-full max-w-sm rounded-[28px] border border-violet-200/10 bg-[#191629] p-6 text-center">
        <AlertCircle className="mx-auto h-10 w-10 text-violet-200/70" />
        <h1 className="mt-4 text-xl font-extrabold">{title}</h1>
        <p className="mt-2 text-sm leading-6 text-violet-100/60">{body}</p>
        <button type="button" onClick={action} className="mt-6 w-full rounded-2xl bg-emerald-400 px-5 py-3.5 font-bold text-[#102016]">{actionText}</button>
      </section>
    </main>
  );
}

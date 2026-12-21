import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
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
  numeric_reference: string;
  status: string;
  can_edit_amount: boolean;
  checkout_submitted: boolean;
  provider_enabled: boolean;
  pricing_currency: string;
  transaction_id: string | null;
  payment_currency: string | null;
  amount_paid: number | null;
  verified_amount_usd: number | null;
  payer_username: string | null;
  created_at: string;
  confirmed_at: string | null;
};

type ApiRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ApiRecord {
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

function requestHeaders(accessToken: string): HeadersInit {
  return {
    Authorization: `Bearer ${accessToken}`,
    'X-Telegram-Init-Data': getInitData(),
  };
}

async function responseJson(response: Response): Promise<ApiRecord> {
  const payload: unknown = await response.json().catch(() => null);
  if (!isRecord(payload)) throw new Error('The server returned an invalid response.');
  if (!response.ok) {
    throw new Error(typeof payload.error === 'string'
      ? payload.error
      : 'The request could not be completed.');
  }
  return payload;
}

function returnToBot() {
  const url = 'https://t.me/FaucetXbot';
  if (tg?.openTelegramLink) tg.openTelegramLink(url);
  else window.location.assign(url);
}

export function FaucetPayDepositScreen({ referenceId }: { referenceId: string }) {
  const { profile, session, isInTelegram, authError } = useAuth();
  const [deposit, setDeposit] = useState<Deposit | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);

  const loadDeposit = useCallback(async (initial = false) => {
    if (!session?.access_token) return;
    const response = await fetch(apiUrl(`/api/ad-deposit/faucetpay/${encodeURIComponent(referenceId)}`), {
      headers: requestHeaders(session.access_token),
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
      typeof row.numeric_reference !== 'string' ||
      typeof row.status !== 'string'
    ) throw new Error('Deposit details are invalid.');
    const savedDeposit: Deposit = {
      id: row.id,
      amount_usd: row.amount_usd,
      minimum_usd: row.minimum_usd,
      maximum_usd: row.maximum_usd,
      numeric_reference: row.numeric_reference,
      status: row.status,
      can_edit_amount: row.can_edit_amount === true,
      checkout_submitted: row.checkout_submitted === true,
      provider_enabled: row.provider_enabled === true,
      pricing_currency: typeof row.pricing_currency === 'string' ? row.pricing_currency : 'USDT',
      transaction_id: typeof row.transaction_id === 'string' ? row.transaction_id : null,
      payment_currency: typeof row.payment_currency === 'string' ? row.payment_currency : null,
      amount_paid: typeof row.amount_paid === 'number' ? row.amount_paid : null,
      verified_amount_usd: typeof row.verified_amount_usd === 'number' ? row.verified_amount_usd : null,
      payer_username: typeof row.payer_username === 'string' ? row.payer_username : null,
      created_at: typeof row.created_at === 'string' ? row.created_at : '',
      confirmed_at: typeof row.confirmed_at === 'string' ? row.confirmed_at : null,
    };
    setDeposit((current) => {
      const checkoutSubmitted = savedDeposit.checkout_submitted || current?.checkout_submitted === true;
      return {
        ...savedDeposit,
        can_edit_amount: savedDeposit.can_edit_amount && !checkoutSubmitted,
        checkout_submitted: checkoutSubmitted,
      };
    });
    if (initial) setAmountInput(row.amount_usd.toFixed(2));
  }, [referenceId, session?.access_token]);

  useEffect(() => {
    if (!session?.access_token || !profile) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    void loadDeposit(true)
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load deposit.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [loadDeposit, profile, session?.access_token]);

  useEffect(() => {
    if (deposit?.status !== 'pending' || !session?.access_token) return;
    let active = true;
    const interval = window.setInterval(() => {
      if (active) void loadDeposit().catch(() => {
        if (active) setError('Payment status is temporarily unavailable. Your deposit remains protected.');
      });
    }, 10_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [deposit?.status, loadDeposit, session?.access_token]);

  async function confirmDeposit() {
    if (!session?.access_token || !deposit?.can_edit_amount || busy) return;
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amountInput.trim())) {
      setError('Enter an amount with no more than two decimal places.');
      return;
    }
    const amount = Number(amountInput);
    if (!Number.isFinite(amount) || amount < deposit.minimum_usd || amount > deposit.maximum_usd) {
      setError(`Amount must be between ${money(deposit.minimum_usd)} and ${money(deposit.maximum_usd)}.`);
      return;
    }
    setBusy(true);
    setError(null);
    setCheckoutUrl(null);
    try {
      const response = await fetch(apiUrl(`/api/ad-deposit/faucetpay/${encodeURIComponent(referenceId)}/checkout`), {
        method: 'POST',
        headers: { ...requestHeaders(session.access_token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount_usd: amount }),
      });
      const data = await responseJson(response);
      if (typeof data.checkout_url !== 'string') throw new Error('Secure FaucetPay checkout is unavailable.');
      const url = new URL(data.checkout_url);
      if (
        url.protocol !== 'https:' ||
        url.origin !== new URL(apiUrl('/')).origin ||
        url.pathname !== '/api/ad-deposit/faucetpay/checkout/handoff' ||
        !/^[0-9a-f]{64}$/.test(url.searchParams.get('token') ?? '')
      ) {
        throw new Error('The checkout handoff is not a trusted FaucetX address.');
      }
      setCheckoutUrl(url.toString());
      setDeposit((current) => current
        ? { ...current, can_edit_amount: false, checkout_submitted: true }
        : current);
      if (tg?.openLink) tg.openLink(url.toString());
      else {
        const opened = window.open(url.toString(), '_blank', 'noopener,noreferrer');
        if (!opened) setError('Allow pop-ups or use the button below to open the external checkout.');
      }
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : 'Could not prepare FaucetPay checkout.');
    } finally {
      setBusy(false);
    }
  }

  function openCheckout() {
    if (!checkoutUrl) return;
    if (tg?.openLink) tg.openLink(checkoutUrl);
    else window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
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
  if (!deposit) {
    return <DepositMessage title="Deposit unavailable" body={error ?? 'Could not load this deposit.'} action={() => { setError(null); setLoading(true); void loadDeposit(true).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load deposit.')).finally(() => setLoading(false)); }} actionText="Try again" />;
  }

  const confirmed = deposit.status === 'confirmed';
  const closed = ['failed', 'expired', 'refunded'].includes(deposit.status);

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
              <h1 className="text-base font-bold">FaucetPay Deposit</h1>
            </div>
          </div>
          <button type="button" onClick={returnToBot} className="flex items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-violet-100/70">
            <ArrowLeft className="h-3.5 w-3.5" /> Bot
          </button>
        </header>

        <section className="rounded-[28px] border border-violet-200/10 bg-gradient-to-br from-[#211a34] to-[#191629] p-5 shadow-[0_24px_70px_rgba(0,0,0,0.3)] sm:p-6">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-100/45">Advertising Balance Deposit</p>
              <h2 className="mt-2 text-2xl font-extrabold tracking-tight">{money(deposit.amount_usd)} <span className="text-sm font-bold text-violet-100/55">USD</span></h2>
            </div>
          </div>
          <label htmlFor="faucetpay-amount" className="mb-2 block text-xs font-semibold text-violet-100/60">
            Amount (USD) · min {money(deposit.minimum_usd)} · max {money(deposit.maximum_usd)}
          </label>
          <input
            id="faucetpay-amount"
            type="number"
            inputMode="decimal"
            min={deposit.minimum_usd}
            max={deposit.maximum_usd}
            step="0.01"
            value={amountInput}
            onChange={(event) => setAmountInput(event.target.value)}
            disabled={busy || !deposit.can_edit_amount}
            className="w-full rounded-xl border border-white/10 bg-[#100b1b] px-3 py-3 text-sm font-bold outline-none focus:border-emerald-300/50 disabled:opacity-60"
          />
          <div className="mt-5 space-y-3 border-t border-white/8 pt-4">
            <Detail label="Deposit Reference" value={deposit.numeric_reference} />
            <Detail label="Internal Order ID" value={deposit.id} />
            <Detail label="Payment Status" value={confirmed ? 'Completed' : deposit.status} success={confirmed} />
            <Detail label="Pricing Currency" value={deposit.pricing_currency} />
            {deposit.payment_currency && <Detail label="Paid Currency" value={deposit.payment_currency} />}
            {deposit.amount_paid !== null && <Detail label="Amount Paid" value={`${deposit.amount_paid} ${deposit.payment_currency ?? ''}`} />}
            {deposit.payer_username && <Detail label="Payer" value={deposit.payer_username} />}
            {deposit.transaction_id && <Detail label="Provider Transaction" value={deposit.transaction_id} />}
          </div>
        </section>

        {confirmed ? (
          <section className="mt-4 rounded-2xl border border-emerald-300/20 bg-emerald-400/5 p-5">
            <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-300" />
            <h2 className="font-bold text-emerald-100">Deposit received</h2>
            <p className="mt-1 text-sm leading-6 text-emerald-100/70">
              {money(deposit.verified_amount_usd ?? deposit.amount_usd)} USD was credited to your Advertising Balance after server-side payment verification.
            </p>
          </section>
        ) : closed ? (
          <section className="mt-4 rounded-2xl border border-rose-300/15 bg-rose-500/5 p-4 text-sm leading-6 text-rose-100/75">
            This deposit is {deposit.status} and cannot be confirmed again. No balance is credited unless FaucetPay independently verifies a valid payment.
          </section>
        ) : (
          <>
            <section className="mt-4 rounded-2xl border border-violet-200/10 bg-[#191629] p-4">
              <div className="flex gap-3">
                <LockKeyhole className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />
                <div>
                  <h3 className="text-sm font-bold">Important payment notice</h3>
                  <p className="mt-1 text-xs leading-5 text-violet-100/60">
                    Pricing is in USDT as a USD equivalent. Confirm only through FaucetPay’s official merchant checkout. FaucetX credits your Advertising Balance only after verifying the payment directly with FaucetPay. Checkout opens in your external browser, not in this Mini App.
                  </p>
                </div>
              </div>
            </section>
            {!deposit.provider_enabled && (
              <section className="mt-4 rounded-2xl border border-amber-300/15 bg-amber-400/5 p-4 text-sm leading-6 text-amber-100/75">
                FaucetPay deposits are temporarily disabled. Your pending deposit is preserved; try again later or contact support.
              </section>
            )}
            {deposit.checkout_submitted && (
              <section className="mt-4 rounded-2xl border border-amber-300/15 bg-amber-400/5 p-4 text-sm leading-6 text-amber-100/75">
                A checkout has already been submitted for this deposit. If you did not complete payment, return to the Telegram bot and choose Start a New. Any late verified payment to this reference will still be reconciled.
              </section>
            )}
            <button
              type="button"
              onClick={() => void confirmDeposit()}
              disabled={busy || !deposit.can_edit_amount || !deposit.provider_enabled}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-400 px-5 py-4 font-extrabold text-[#102016] shadow-lg shadow-emerald-950/30 transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
              {busy ? 'Preparing secure checkout…' : '✅ Confirm'}
            </button>
          </>
        )}

        {checkoutUrl && !confirmed && (
          <button
            type="button"
            onClick={openCheckout}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald-200/20 bg-emerald-200/10 px-5 py-3 font-bold text-emerald-50"
          >
            Open FaucetPay externally <ExternalLink className="h-4 w-4" />
          </button>
        )}
        {error && (
          <div role="alert" className="mt-4 flex gap-2 rounded-xl border border-rose-300/15 bg-rose-500/5 px-4 py-3 text-sm text-rose-100/85">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" /> {error}
          </div>
        )}
      </div>
    </main>
  );
}

function Detail({ label, value, success = false }: { label: string; value: string; success?: boolean }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span className="shrink-0 text-xs text-violet-100/45">{label}</span>
      <span className={`truncate text-right text-xs font-semibold ${success ? 'text-emerald-300' : 'text-violet-50/85'}`}>{value}</span>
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

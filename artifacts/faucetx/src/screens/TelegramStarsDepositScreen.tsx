import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  LoaderCircle,
  ShieldCheck,
  Star,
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
  provider_enabled: boolean;
  current_stars_per_usd: number | null;
  invoice_ready: boolean;
  invoice_url: string | null;
  invoice_amount_usd: number | null;
  invoice_stars_per_usd: number | null;
  invoice_stars_amount: number | null;
  invoice_state: string | null;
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

function exactUnits(value: string): { units: bigint; scale: bigint } | null {
  if (!/^\d{1,8}(?:\.\d{1,4})?$/.test(value)) return null;
  const [whole = '', fraction = ''] = value.split('.');
  return { units: BigInt(`${whole}${fraction}`), scale: 10n ** BigInt(fraction.length) };
}

function calculateStars(amount: string, rate: number | null): number | null {
  if (rate === null || !Number.isFinite(rate) || rate <= 0) return null;
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) return null;
  const amountParts = exactUnits(amount);
  const rateParts = exactUnits(rate.toString());
  if (!amountParts || !rateParts) return null;
  const numerator = amountParts.units * rateParts.units;
  const denominator = amountParts.scale * rateParts.scale;
  const stars = (numerator + denominator - 1n) / denominator;
  return stars > 0n && stars <= 1_000_000_000_000n ? Number(stars) : null;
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

function DepositMessage({
  title,
  body,
  action,
  actionText,
}: {
  title: string;
  body: string;
  action?: () => void;
  actionText?: string;
}) {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#100b1b] px-5 text-center text-white">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-violet-200/10 bg-violet-400/10">
        <AlertCircle className="h-7 w-7 text-violet-200" />
      </div>
      <h1 className="text-xl font-bold">{title}</h1>
      <p className="mt-2 max-w-sm text-sm leading-6 text-violet-100/60">{body}</p>
      {action && actionText && (
        <button type="button" onClick={action} className="mt-6 rounded-xl bg-violet-500 px-5 py-3 text-sm font-bold">
          {actionText}
        </button>
      )}
    </main>
  );
}

export function TelegramStarsDepositScreen({ referenceId }: { referenceId: string }) {
  const { profile, session, isInTelegram, authError } = useAuth();
  const [deposit, setDeposit] = useState<Deposit | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);

  const loadDeposit = useCallback(async (initial = false) => {
    if (!session?.access_token) return;
    const response = await fetch(apiUrl(`/api/ad-deposit/telegram-stars/${encodeURIComponent(referenceId)}`), {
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
    const saved: Deposit = {
      id: row.id,
      amount_usd: row.amount_usd,
      minimum_usd: row.minimum_usd,
      maximum_usd: row.maximum_usd,
      numeric_reference: row.numeric_reference,
      status: row.status,
      provider_enabled: row.provider_enabled === true,
      current_stars_per_usd: typeof row.current_stars_per_usd === 'number'
        ? row.current_stars_per_usd
        : null,
      invoice_ready: row.invoice_ready === true,
      invoice_url: typeof row.invoice_url === 'string' ? row.invoice_url : null,
      invoice_amount_usd: typeof row.invoice_amount_usd === 'number'
        ? row.invoice_amount_usd
        : null,
      invoice_stars_per_usd: typeof row.invoice_stars_per_usd === 'number'
        ? row.invoice_stars_per_usd
        : null,
      invoice_stars_amount: typeof row.invoice_stars_amount === 'number'
        ? row.invoice_stars_amount
        : null,
      invoice_state: typeof row.invoice_state === 'string' ? row.invoice_state : null,
    };
    setDeposit(saved);
    if (initial) setAmountInput(saved.amount_usd.toFixed(2));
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
    if (!deposit || !['pending', 'expired'].includes(deposit.status) || !session?.access_token) return;
    let active = true;
    const interval = window.setInterval(() => {
      if (active) {
        void loadDeposit().catch(() => {
          if (active) setError('Payment status is temporarily unavailable. Your deposit remains protected.');
        });
      }
    }, 5_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [deposit?.status, loadDeposit, session?.access_token]);

  const invoiceFixed = deposit?.invoice_ready === true;
  const rate = invoiceFixed
    ? deposit?.invoice_stars_per_usd ?? null
    : deposit?.current_stars_per_usd ?? null;
  const previewAmount = invoiceFixed && deposit?.invoice_amount_usd !== null
    ? deposit?.invoice_amount_usd.toFixed(2) ?? ''
    : amountInput;
  const stars = useMemo(
    () => invoiceFixed && deposit?.invoice_stars_amount !== null
      ? deposit?.invoice_stars_amount ?? null
      : calculateStars(previewAmount, rate),
    [deposit?.invoice_stars_amount, invoiceFixed, previewAmount, rate],
  );
  const canPay = deposit?.status === 'pending' &&
    (deposit.provider_enabled || deposit.invoice_ready) &&
    (invoiceFixed ? Boolean(deposit.invoice_url) : stars !== null);
  const canEdit = deposit?.status === 'pending' && !invoiceFixed;
  const editedAmount = /^\d{1,8}(?:\.\d{1,2})?$/.test(amountInput.trim())
    ? Number(amountInput)
    : null;

  async function payWithStars() {
    if (!session?.access_token || !deposit || busy || !canPay) return;
    if (!invoiceFixed) {
      if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amountInput.trim())) {
        setError('Enter an amount with no more than two decimal places.');
        return;
      }
      const amount = Number(amountInput);
      if (!Number.isFinite(amount) || amount < deposit.minimum_usd || amount > deposit.maximum_usd) {
        setError(`Amount must be between ${money(deposit.minimum_usd)} and ${money(deposit.maximum_usd)}.`);
        return;
      }
    }
    if (!tg?.openInvoice) {
      setError('Update Telegram to use its native Stars payment screen, then reopen this deposit.');
      return;
    }
    setBusy(true);
    setError(null);
    setPaymentNotice(null);
    try {
      let invoiceUrl = deposit.invoice_url;
      if (!invoiceFixed) {
        const response = await fetch(
          apiUrl(`/api/ad-deposit/telegram-stars/${encodeURIComponent(referenceId)}/invoice`),
          {
            method: 'POST',
            headers: { ...requestHeaders(session.access_token), 'Content-Type': 'application/json' },
            body: JSON.stringify({ amount_usd: Number(amountInput) }),
          },
        );
        const data = await responseJson(response);
        if (
          typeof data.invoice_url !== 'string' ||
          typeof data.amount_usd !== 'number' ||
          typeof data.stars_per_usd !== 'number' ||
          typeof data.stars_amount !== 'number' ||
          !Number.isSafeInteger(data.stars_amount)
        ) throw new Error('Telegram Stars invoice details are unavailable.');
        invoiceUrl = data.invoice_url;
        const invoiceAmountUsd = data.amount_usd;
        const invoiceRate = data.stars_per_usd;
        const invoiceStars = data.stars_amount;
        const savedInvoiceUrl = data.invoice_url;
        setDeposit((current) => current
          ? {
              ...current,
              amount_usd: invoiceAmountUsd,
              invoice_ready: true,
              invoice_url: savedInvoiceUrl,
              invoice_amount_usd: invoiceAmountUsd,
              invoice_stars_per_usd: invoiceRate,
              invoice_stars_amount: invoiceStars,
              invoice_state: 'ready',
            }
          : current);
      }
      if (!invoiceUrl) throw new Error('The saved Telegram Stars invoice is unavailable.');
      const url = new URL(invoiceUrl);
      if (url.protocol !== 'https:' || url.hostname !== 't.me') {
        throw new Error('The payment invoice is not a trusted Telegram address.');
      }
      setPaymentNotice('Opening Telegram’s secure Stars payment confirmation…');
      tg.openInvoice(url.toString(), (status) => {
        setBusy(false);
        if (status === 'paid') {
          setPaymentNotice('Payment submitted. Verifying your deposit with Telegram…');
          void loadDeposit().catch(() => {
            setError('Payment verification is taking longer than expected. Your balance will update after server verification.');
          });
        } else if (status === 'cancelled') {
          setPaymentNotice('Payment cancelled. Your deposit is still pending.');
        } else {
          setError('Telegram could not complete the payment. Your balance has not been credited.');
        }
      });
    } catch (payError) {
      setError(payError instanceof Error ? payError.message : 'Could not prepare Telegram Stars payment.');
      setBusy(false);
    }
  }

  if (!isInTelegram || !getInitData()) {
    return <DepositMessage title="Open in Telegram" body="This private Stars deposit page is available only through the FaucetX Telegram bot." action={returnToBot} actionText="Return to FaucetX Bot" />;
  }
  if (!profile || !session) {
    return <DepositMessage title="Telegram authentication required" body={authError ?? 'Open this deposit from the Confirm Deposit button in your FaucetX Telegram bot.'} action={returnToBot} actionText="Return to FaucetX Bot" />;
  }
  if (loading) {
    return <div className="flex min-h-[100dvh] items-center justify-center bg-[#100b1b] text-violet-100"><LoaderCircle className="h-7 w-7 animate-spin text-violet-300" /></div>;
  }
  if (!deposit) {
    return <DepositMessage title="Deposit unavailable" body={error ?? 'Could not load this deposit.'} action={() => { setError(null); setLoading(true); void loadDeposit(true).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load deposit.')).finally(() => setLoading(false)); }} actionText="Try again" />;
  }

  const complete = deposit.status === 'confirmed';
  const terminal = ['failed', 'refunded'].includes(deposit.status);

  return (
    <main className="min-h-[100dvh] bg-[#100b1b] px-4 pb-8 pt-[max(20px,env(safe-area-inset-top))] text-white">
      <div className="mx-auto w-full max-w-lg">
        <header className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-violet-300/15 bg-violet-400/10">
              <ShieldCheck className="h-5 w-5 text-violet-200" />
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-violet-200/50">FaucetX Rewards</p>
              <h1 className="text-base font-bold">Telegram Stars Deposit</h1>
            </div>
          </div>
          <button type="button" onClick={returnToBot} className="flex items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-violet-100/70">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Bot
          </button>
        </header>

        <section className="rounded-[28px] border border-violet-200/10 bg-gradient-to-br from-[#211a34] to-[#191629] p-5 shadow-[0_24px_70px_rgba(0,0,0,0.3)] sm:p-6">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#7452ff]/15 text-[#c5b5ff]">
              <Star className="h-5 w-5 fill-current" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-100/45">Advertising Balance</p>
              <h2 className="mt-1 text-xl font-extrabold tracking-tight">⭐ Telegram Stars Deposit</h2>
            </div>
          </div>

          <label htmlFor="telegram-stars-amount" className="mb-2 block text-xs font-semibold text-violet-100/60">
            Deposit amount (USD) · min {money(deposit.minimum_usd)} · max {money(deposit.maximum_usd)}
          </label>
          <input
            id="telegram-stars-amount"
            type="text"
            inputMode="decimal"
            value={invoiceFixed && deposit.invoice_amount_usd !== null
              ? deposit.invoice_amount_usd.toFixed(2)
              : amountInput}
            onChange={(event) => setAmountInput(event.target.value)}
            disabled={!canEdit || busy}
            className="w-full rounded-xl border border-white/10 bg-[#100b1b] px-3 py-3 text-sm font-bold outline-none focus:border-violet-300/50 disabled:opacity-60"
          />

          <div className="mt-5 space-y-3 border-t border-white/8 pt-4">
            <Detail label="Deposit Reference" value={deposit.numeric_reference} />
            <Detail
              label="Deposit Amount"
              value={money(invoiceFixed && deposit.invoice_amount_usd !== null
                ? deposit.invoice_amount_usd
                : editedAmount ?? deposit.amount_usd)}
            />
            <Detail
              label="Conversion Rate"
              value={rate === null ? 'Not configured' : `${rate.toLocaleString('en-US')} Stars per $1 USD`}
            />
            <Detail label="Stars Required" value={stars === null ? 'Unavailable' : `${stars.toLocaleString('en-US')} ⭐`} />
            <Detail label="Payment Status" value={complete ? 'Completed' : deposit.status} success={complete} />
          </div>
        </section>

        {complete ? (
          <section className="mt-4 rounded-2xl border border-emerald-300/20 bg-emerald-400/5 p-5">
            <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-300" />
            <h2 className="font-bold text-emerald-100">Deposit received</h2>
            <p className="mt-1 text-sm leading-6 text-emerald-100/70">
              {money(deposit.invoice_amount_usd ?? deposit.amount_usd)} USD was credited to your Advertising Balance after Telegram payment verification.
            </p>
          </section>
        ) : terminal || deposit.status === 'expired' ? (
          <section className="mt-4 rounded-2xl border border-rose-300/15 bg-rose-500/5 p-4 text-sm leading-6 text-rose-100/75">
            This deposit is {deposit.status} and cannot be changed. FaucetX credits your balance only after server-side verification of a valid Telegram Stars payment.
          </section>
        ) : (
          <button
            type="button"
            onClick={() => void payWithStars()}
            disabled={!canPay || busy}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#7050ed] to-[#8a5cf6] px-5 py-4 text-sm font-extrabold shadow-[0_12px_30px_rgba(112,80,237,0.25)] transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Star className="h-5 w-5 fill-current" />}
            {invoiceFixed ? '⭐ Open Telegram Stars Payment' : '⭐ Pay with Telegram Stars'}
          </button>
        )}

        {!deposit.provider_enabled && !deposit.invoice_ready && deposit.status === 'pending' && (
          <p className="mt-3 text-center text-xs text-amber-100/70">Telegram Stars deposits are currently disabled. Your pending request is saved.</p>
        )}
        {paymentNotice && <p className="mt-3 text-center text-xs leading-5 text-violet-100/70">{paymentNotice}</p>}
        {error && (
          <div role="alert" className="mt-4 flex gap-2 rounded-xl border border-rose-300/15 bg-rose-500/5 p-3 text-sm text-rose-100/80">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <p className="mt-4 text-center text-[11px] leading-5 text-violet-100/35">
          Payment is credited only after Telegram confirms it to FaucetX. No external checkout is used.
        </p>
      </div>
    </main>
  );
}

function Detail({ label, value, success = false }: { label: string; value: string; success?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="text-violet-100/50">{label}</span>
      <span className={`text-right font-semibold ${success ? 'text-emerald-200' : 'text-white'}`}>{value}</span>
    </div>
  );
}

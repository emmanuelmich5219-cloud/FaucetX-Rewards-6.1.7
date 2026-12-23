import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  CircleDollarSign,
  Clock3,
  Copy,
  LoaderCircle,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { TonConnectButton, useTonConnectUI, useTonWallet } from '@tonconnect/ui-react';
import { apiUrl } from '../lib/apiBase';
import { useAuth } from '../lib/auth';
import { getInitData, tg } from '../lib/telegram';
import { formatTonWalletAddress } from '../lib/tonWalletAddress';

type Asset = 'usdt_ton' | 'ton';
type Quote = {
  quote_id: string;
  asset: Asset;
  amount_usd: number | string;
  crypto_amount_units: string;
  crypto_decimals: number;
  crypto_amount: string;
  usd_per_coin: number | string;
  memo: string;
  quoted_at: string;
  expires_at: string;
};
type Deposit = {
  id: string;
  amount_usd: number;
  minimum_usd: number;
  maximum_usd: number;
  numeric_reference: string;
  status: string;
  ton_connect_enabled: boolean;
  usdt_enabled: boolean;
  ton_enabled: boolean;
  usdt_usd_rate: string | number;
  treasury_address: string | null;
  usdt_jetton_master: string;
  ton_price: { usd_per_ton: string; provider: string; quoted_at: string } | null;
  ton_price_unavailable: boolean;
  quote_id: string | null;
  quote_asset: Asset | null;
  quote_amount_usd: number | string | null;
  quote_crypto_amount_units: string | number | null;
  quote_crypto_decimals: number | null;
  quote_usd_per_coin: string | number | null;
  quote_treasury_address: string | null;
  quote_memo: string | null;
  quote_status: string | null;
  quote_expires_at: string | null;
  attempt_id: string | null;
  attempt_status: string | null;
  attempt_sender_wallet: string | null;
  payment_asset: Asset | null;
  payment_amount_units: string | number | null;
  payment_decimals: number | null;
  payment_usd_credited: number | string | null;
  payment_sender_wallet: string | null;
  payment_transaction_id: string | null;
  payment_status: string | null;
};
type ApiRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ApiRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decimalParts(value: string | number): { units: bigint; scale: bigint } | null {
  let text = String(value).trim();
  const exponent = /^(\d+)(?:\.(\d*))?e([+-]?\d+)$/i.exec(text);
  if (exponent) {
    const digits = `${exponent[1]}${exponent[2] ?? ''}`;
    const point = exponent[1]!.length + Number(exponent[3]);
    text = point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${'0'.repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole = '', fraction = ''] = text.split('.');
  return { units: BigInt(`${whole}${fraction}`), scale: 10n ** BigInt(fraction.length) };
}

function calculateCrypto(amountUsd: string, rateValue: string | number, decimals: number): string | null {
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amountUsd)) return null;
  const amount = decimalParts(amountUsd);
  const rate = decimalParts(rateValue);
  if (!amount || !rate || amount.units <= 0n || rate.units <= 0n) return null;
  const numerator = amount.units * rate.scale * 10n ** BigInt(decimals);
  const denominator = amount.scale * rate.units;
  const units = (numerator + denominator - 1n) / denominator;
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const fraction = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function money(value: number | string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value));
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
    throw new Error(typeof payload['error'] === 'string'
      ? payload['error']
      : 'The request could not be completed.');
  }
  return payload;
}

function returnToBot() {
  const url = 'https://t.me/FaucetXbot';
  if (tg?.openTelegramLink) tg.openTelegramLink(url);
  else window.location.assign(url);
}

function asQuote(row: Deposit): Quote | null {
  if (
    !row.quote_id ||
    (row.quote_asset !== 'ton' && row.quote_asset !== 'usdt_ton') ||
    row.quote_status !== 'quoted' ||
    !row.quote_expires_at ||
    Date.parse(row.quote_expires_at) <= Date.now() ||
    row.quote_crypto_amount_units === null ||
    row.quote_crypto_decimals === null ||
    row.quote_usd_per_coin === null ||
    !row.quote_memo ||
    row.quote_amount_usd === null
  ) return null;
  const units = BigInt(String(row.quote_crypto_amount_units));
  const scale = 10n ** BigInt(row.quote_crypto_decimals);
  const whole = units / scale;
  const fraction = (units % scale).toString().padStart(row.quote_crypto_decimals, '0').replace(/0+$/, '');
  return {
    quote_id: row.quote_id,
    asset: row.quote_asset,
    amount_usd: row.quote_amount_usd,
    crypto_amount_units: String(row.quote_crypto_amount_units),
    crypto_decimals: row.quote_crypto_decimals,
    crypto_amount: fraction ? `${whole}.${fraction}` : whole.toString(),
    usd_per_coin: row.quote_usd_per_coin,
    memo: row.quote_memo,
    quoted_at: '',
    expires_at: row.quote_expires_at,
  };
}

export function TonConnectDepositScreen({ referenceId }: { referenceId: string }) {
  const { profile, session } = useAuth();
  const [tonConnectUI] = useTonConnectUI();
  const wallet = useTonWallet();
  const [deposit, setDeposit] = useState<Deposit | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [asset, setAsset] = useState<Asset>('usdt_ton');
  const [amountInput, setAmountInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [quoteRefreshRevision, setQuoteRefreshRevision] = useState(0);

  const loadDeposit = useCallback(async (initial = false) => {
    if (!session?.access_token) return;
    const response = await fetch(
      apiUrl(`/api/ad-deposit/ton-connect/${encodeURIComponent(referenceId)}`),
      { headers: requestHeaders(session.access_token), cache: 'no-store' },
    );
    const data = await responseJson(response);
    if (!isRecord(data['deposit'])) throw new Error('Deposit details are unavailable.');
    const row = data['deposit'];
    if (
      typeof row['id'] !== 'string' ||
      typeof row['amount_usd'] !== 'number' ||
      typeof row['minimum_usd'] !== 'number' ||
      typeof row['maximum_usd'] !== 'number' ||
      typeof row['numeric_reference'] !== 'string' ||
      typeof row['status'] !== 'string'
    ) throw new Error('Deposit details are invalid.');
    const saved = row as unknown as Deposit;
    setDeposit(saved);
    if (initial) {
      setAmountInput(Number(saved.amount_usd).toFixed(2));
      setAsset(
        saved.quote_asset === 'usdt_ton' && saved.usdt_enabled
          ? 'usdt_ton'
          : saved.quote_asset === 'ton' && saved.ton_enabled
            ? 'ton'
            : saved.usdt_enabled ? 'usdt_ton' : 'ton',
      );
      const restored = asQuote(saved);
      setQuote(restored);
    } else if (saved.status === 'confirmed') {
      setQuote(null);
    }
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
    if (!deposit || deposit.status !== 'pending' || !session?.access_token) return;
    let active = true;
    const interval = window.setInterval(() => {
      if (active) {
        void loadDeposit().catch(() => {
          if (active) setError('Payment status is temporarily unavailable. Your deposit remains protected.');
        });
      }
    }, 10_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [deposit?.status, loadDeposit, session?.access_token]);

  const activeAttempt = deposit?.attempt_status === 'awaiting_wallet' ||
    deposit?.attempt_status === 'submitted' ||
    deposit?.attempt_status === 'payment_detected' ||
    deposit?.attempt_status === 'verifying';
  const canEdit = deposit?.status === 'pending' &&
    deposit.ton_connect_enabled &&
    !activeAttempt;
  const displayedRate = asset === 'usdt_ton'
    ? deposit?.usdt_usd_rate ?? null
    : deposit?.ton_price?.usd_per_ton ?? null;
  const estimatedAmount = useMemo(() => displayedRate === null
    ? null
    : calculateCrypto(amountInput.trim(), displayedRate, asset === 'usdt_ton' ? 6 : 9),
  [amountInput, asset, displayedRate]);

  useEffect(() => {
    if (!canEdit || !session?.access_token || !deposit) return;
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amountInput.trim())) {
      setQuote(null);
      return;
    }
    if (
      quote &&
      quote.asset === asset &&
      Number(quote.amount_usd) === Number(amountInput.trim()) &&
      Date.parse(quote.expires_at) > Date.now()
    ) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setQuote(null);
      setError(null);
      void (async () => {
        try {
          const response = await fetch(
            apiUrl(`/api/ad-deposit/ton-connect/${encodeURIComponent(referenceId)}/quote`),
            {
              method: 'POST',
              headers: { ...requestHeaders(session.access_token), 'Content-Type': 'application/json' },
              body: JSON.stringify({ asset, amount_usd: amountInput.trim() }),
            },
          );
          const data = await responseJson(response);
          if (!active) return;
          if (!isRecord(data['quote'])) throw new Error('Payment quote is unavailable.');
          const result = data['quote'];
          if (
            typeof result['quote_id'] !== 'string' ||
            (result['asset'] !== 'usdt_ton' && result['asset'] !== 'ton') ||
            typeof result['crypto_amount_units'] !== 'string' ||
            typeof result['crypto_decimals'] !== 'number' ||
            typeof result['crypto_amount'] !== 'string' ||
            typeof result['usd_per_coin'] !== 'number' && typeof result['usd_per_coin'] !== 'string' ||
            typeof result['memo'] !== 'string' ||
            typeof result['expires_at'] !== 'string'
          ) throw new Error('Payment quote response is invalid.');
          setQuote(result as unknown as Quote);
          await loadDeposit();
        } catch (quoteError) {
          if (active) setError(quoteError instanceof Error ? quoteError.message : 'Could not create a payment quote.');
        }
      })();
    }, 650);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [amountInput, asset, canEdit, deposit, quote, quoteRefreshRevision, referenceId, session?.access_token]);

  useEffect(() => {
    if (!quote || !canEdit) return;
    const remaining = Date.parse(quote.expires_at) - Date.now();
    if (remaining <= 0) {
      setQuote(null);
      setQuoteRefreshRevision((revision) => revision + 1);
      return;
    }
    const timer = window.setTimeout(() => {
      setQuote(null);
      setQuoteRefreshRevision((revision) => revision + 1);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [canEdit, quote]);

  const walletAddress = wallet?.account.address ?? null;
  const friendlyWalletAddress = useMemo(
    () => walletAddress ? formatTonWalletAddress(walletAddress) : null,
    [walletAddress],
  );
  const isMainnet = wallet?.account.chain === '-239';
  const quoteMatchesSelection = quote !== null &&
    quote.asset === asset &&
    Number(quote.amount_usd) === Number(amountInput.trim());
  const quoteValid = quoteMatchesSelection && Date.parse(quote.expires_at) > Date.now();
  const canPay = Boolean(
    deposit?.status === 'pending' &&
    deposit.ton_connect_enabled &&
    quoteValid &&
    walletAddress &&
    isMainnet &&
    !activeAttempt &&
    !busy,
  );
  const statusText = deposit?.status === 'confirmed'
    ? 'Deposit successful'
    : deposit?.status === 'expired'
      ? 'Deposit expired'
      : deposit?.payment_status === 'underpaid'
        ? 'Underpaid — awaiting review'
        : deposit?.payment_status === 'excess_review'
          ? 'Payment detected — excess payment review'
          : activeAttempt
            ? deposit?.attempt_status === 'submitted'
              ? 'Transaction submitted — waiting for independent verification'
              : 'Payment attempt pending — verify before retrying'
            : 'Awaiting payment';

  async function createAttemptAndPay() {
    if (!session?.access_token || !deposit || !quote || !walletAddress || !canPay) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let startedAttemptId: string | null = null;
    try {
      const response = await fetch(
        apiUrl(`/api/ad-deposit/ton-connect/${encodeURIComponent(referenceId)}/attempt`),
        {
          method: 'POST',
          headers: { ...requestHeaders(session.access_token), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            quote_id: quote.quote_id,
            wallet_address: walletAddress,
          }),
        },
      );
      const data = await responseJson(response);
      if (!isRecord(data['attempt']) || !isRecord(data['attempt']['message'])) {
        throw new Error('TON payment transaction could not be prepared.');
      }
      const prepared = data['attempt'];
      if (typeof prepared['id'] !== 'string' || typeof prepared['valid_until'] !== 'number') {
        throw new Error('TON payment attempt is invalid.');
      }
      startedAttemptId = prepared['id'];
      const message = prepared['message'] as { address: string; amount: string; payload?: string };
      await tonConnectUI.sendTransaction({
        validUntil: prepared['valid_until'],
        network: '-239',
        messages: [message],
      });
      const saved = await fetch(
        apiUrl(`/api/ad-deposit/ton-connect/${encodeURIComponent(referenceId)}/attempt/${encodeURIComponent(startedAttemptId)}/status`),
        {
          method: 'POST',
          headers: { ...requestHeaders(session.access_token), 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'submitted' }),
        },
      );
      await responseJson(saved);
      setNotice('Transaction submitted. FaucetX will independently verify the payment before crediting your Advertising Balance.');
      await loadDeposit();
    } catch (paymentError) {
      if (startedAttemptId && session?.access_token) {
        try {
          const cancelled = await fetch(
            apiUrl(`/api/ad-deposit/ton-connect/${encodeURIComponent(referenceId)}/attempt/${encodeURIComponent(startedAttemptId)}/status`),
            {
              method: 'POST',
              headers: { ...requestHeaders(session.access_token), 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: 'cancelled' }),
            },
          );
          await responseJson(cancelled);
        } catch {
          setNotice('The wallet response could not be recorded. Check payment status before attempting another transfer.');
        }
      }
      setError(paymentError instanceof Error ? paymentError.message : 'Payment submission was not completed.');
      await loadDeposit().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function verifyPayment() {
    if (!session?.access_token || !deposit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        apiUrl(`/api/ad-deposit/ton-connect/${encodeURIComponent(referenceId)}/verify`),
        {
          method: 'POST',
          headers: requestHeaders(session.access_token),
        },
      );
      const data = await responseJson(response);
      const verification = isRecord(data['verification']) ? data['verification'] : null;
      const settled = verification && typeof verification['settled'] === 'number'
        ? verification['settled']
        : 0;
      setNotice(settled > 0
        ? 'Payment verified. Your Advertising Balance is being updated.'
        : 'No final, matching payment was found yet. Your deposit remains pending and will continue to be monitored.');
      await loadDeposit();
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Could not verify the payment right now.');
    } finally {
      setBusy(false);
    }
  }

  async function copyReference() {
    if (!deposit) return;
    await navigator.clipboard.writeText(deposit.numeric_reference);
    setNotice('Deposit reference copied.');
  }

  async function copyConnectedWalletAddress() {
    if (!friendlyWalletAddress) return;
    try {
      await navigator.clipboard.writeText(friendlyWalletAddress);
      setError(null);
      setNotice('Connected wallet address copied.');
    } catch {
      setError('Could not copy the connected wallet address.');
    }
  }

  if (loading) {
    return (
      <main className="flex min-h-[100dvh] items-center justify-center bg-[#100b1b] text-white">
        <LoaderCircle className="h-8 w-8 animate-spin text-violet-300" />
      </main>
    );
  }
  if (error && !deposit) {
    return (
      <DepositMessage title="Deposit unavailable" body={error} action={returnToBot} actionText="Return to FaucetX" />
    );
  }
  if (!session?.access_token || !profile) {
    return (
      <DepositMessage
        title="Open in Telegram"
        body="Open this deposit from the FaucetX Telegram bot to verify your account and continue."
        action={returnToBot}
        actionText="Return to FaucetX"
      />
    );
  }
  if (!deposit) return null;

  return (
    <main className="min-h-[100dvh] bg-[#100b1b] px-4 pb-10 pt-5 text-white">
      <div className="mx-auto max-w-lg">
        <button type="button" onClick={returnToBot} className="mb-5 inline-flex items-center gap-2 text-sm text-violet-100/60">
          <ArrowLeft className="h-4 w-4" /> FaucetX Rewards
        </button>
        <header className="mb-6 rounded-3xl border border-violet-200/10 bg-gradient-to-br from-violet-500/20 via-[#1a1230] to-[#11101e] p-5 shadow-xl shadow-violet-950/30">
          <div className="flex items-center gap-3">
            <img src="/FaucetX_Logo_Transparent%20(1).png" alt="FaucetX Rewards" className="h-12 w-12 rounded-2xl object-cover" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-200/60">FaucetX Rewards</p>
              <h1 className="mt-1 text-xl font-extrabold">TON Connect Deposit</h1>
            </div>
          </div>
          <div className="mt-5 flex items-center justify-between rounded-2xl border border-white/10 bg-black/20 px-4 py-3">
            <div>
              <p className="text-xs text-white/50">TON Mainnet</p>
              <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" /> Network protected
              </p>
            </div>
            <ShieldCheck className="h-6 w-6 text-emerald-300" />
          </div>
        </header>

        <section className="mb-4 rounded-3xl border border-white/10 bg-white/[0.04] p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-bold">Connect wallet</h2>
            {walletAddress && (
              <button
                type="button"
                onClick={() => void tonConnectUI.disconnect()}
                className="text-xs text-violet-200/70 underline underline-offset-4"
              >
                Disconnect
              </button>
            )}
          </div>
          {walletAddress ? (
            <div className="flex items-center gap-3 rounded-2xl border border-emerald-300/15 bg-emerald-300/[0.06] p-4">
              <Wallet className="h-5 w-5 shrink-0 text-emerald-300" />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-white/45">Connected address</p>
                <p className="mt-1 break-all font-mono text-xs">{friendlyWalletAddress}</p>
                {!isMainnet && <p className="mt-2 text-xs font-medium text-rose-300">Switch your wallet to TON Mainnet before paying.</p>}
              </div>
              <button
                type="button"
                onClick={() => void copyConnectedWalletAddress()}
                aria-label="Copy connected wallet address"
                className="shrink-0 rounded-xl bg-white/5 p-2 text-white/65"
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm leading-6 text-white/55">Connect a compatible TON wallet. FaucetX never asks for your private key or recovery phrase.</p>
              <TonConnectButton />
            </div>
          )}
        </section>

        <section className="mb-4 rounded-3xl border border-white/10 bg-white/[0.04] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-bold">Choose payment asset</h2>
            <span className="text-xs text-white/40">Separate payments</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {([
              ['usdt_ton', 'USDT', 'Official Jetton · TON'],
              ['ton', 'TON Coin', 'Native TON'],
            ] as const).map(([value, name, subtitle]) => {
              const enabled = value === 'usdt_ton' ? deposit.usdt_enabled : deposit.ton_enabled;
              return (
                <button
                  type="button"
                  key={value}
                  disabled={!enabled || !canEdit}
                  onClick={() => {
                    setAsset(value);
                    setQuote(null);
                    setError(null);
                  }}
                  className={`rounded-2xl border p-4 text-left transition ${
                    asset === value
                      ? 'border-violet-300/70 bg-violet-400/15 shadow-lg shadow-violet-950/20'
                      : 'border-white/10 bg-black/10'
                  } disabled:cursor-not-allowed disabled:opacity-45`}
                >
                  <span className="flex items-center justify-between">
                    <span className="font-bold">{name}</span>
                    {asset === value && <CheckCircle2 className="h-4 w-4 text-violet-200" />}
                  </span>
                  <span className="mt-1 block text-xs text-white/45">{subtitle}</span>
                  {!enabled && <span className="mt-2 block text-[11px] text-amber-200/70">Not enabled</span>}
                </button>
              );
            })}
          </div>

          <label className="mt-5 block text-sm font-semibold text-white/75" htmlFor="ton-deposit-amount">
            USD deposit amount
          </label>
          <div className="mt-2 flex items-center rounded-2xl border border-white/10 bg-black/25 px-4 py-3 focus-within:border-violet-300/50">
            <span className="mr-2 text-white/40">$</span>
            <input
              id="ton-deposit-amount"
              type="text"
              inputMode="decimal"
              value={amountInput}
              disabled={!canEdit}
              readOnly
              className="w-full bg-transparent text-lg font-bold outline-none disabled:opacity-60"
              aria-describedby="ton-deposit-range"
            />
            <span className="text-xs text-white/40">USD</span>
          </div>
          <p id="ton-deposit-range" className="mt-2 text-xs text-white/40">
            Allowed range: {money(deposit.minimum_usd)}–{money(deposit.maximum_usd)}
          </p>

          <div className="mt-4 rounded-2xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-white/50">Live conversion estimate</span>
              <span className="font-semibold">
                {estimatedAmount ? `${estimatedAmount} ${asset === 'usdt_ton' ? 'USDT' : 'TON'}` : 'Unavailable'}
              </span>
            </div>
            <p className="mt-2 text-xs text-white/40">
              {displayedRate !== null
                ? `Rate: 1 ${asset === 'usdt_ton' ? 'USDT' : 'TON'} = ${money(displayedRate)} USD`
                : asset === 'ton' && deposit.ton_price_unavailable
                  ? 'TON/USD price providers are temporarily unavailable. No stale price is being used.'
                  : 'Waiting for a fresh exchange rate.'}
            </p>
            {asset === 'ton' && deposit.ton_price && (
              <p className="mt-1 text-[11px] text-white/30">
                Source: {deposit.ton_price.provider} · Updated {new Date(deposit.ton_price.quoted_at).toLocaleTimeString()}
              </p>
            )}
          </div>
          {quote && (
            <div className="mt-4 rounded-2xl border border-violet-300/20 bg-violet-300/[0.06] p-4">
              <div className="flex items-center justify-between gap-4 text-sm">
                <span className="text-white/50">Verified payment quote</span>
                <span className="font-bold">{quote.crypto_amount} {quote.asset === 'usdt_ton' ? 'USDT' : 'TON'}</span>
              </div>
              <p className="mt-2 text-xs text-white/45">
                {money(quote.amount_usd)} at {money(quote.usd_per_coin)} per {quote.asset === 'usdt_ton' ? 'USDT' : 'TON'}
              </p>
              <p className="mt-1 flex items-center gap-1 text-xs text-amber-200/75">
                <Clock3 className="h-3 w-3" /> Quote expires {new Date(quote.expires_at).toLocaleTimeString()}
              </p>
              <div className="mt-3 border-t border-white/10 pt-3">
                <p className="text-xs font-semibold text-white/55">Payment instructions · TON Mainnet</p>
                {(deposit.quote_treasury_address || deposit.treasury_address) && (
                  <p className="mt-2 break-all text-xs text-white/45">
                    Treasury: {deposit.quote_treasury_address ?? deposit.treasury_address}
                  </p>
                )}
                <p className="mt-2 break-all font-mono text-xs text-violet-100/75">
                  Memo: {quote.memo}
                </p>
              </div>
            </div>
          )}
        </section>

        <section className="mb-4 rounded-3xl border border-white/10 bg-white/[0.04] p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-bold">Deposit details</h2>
            <span className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
              deposit.status === 'confirmed'
                ? 'bg-emerald-300/10 text-emerald-300'
                : deposit.status === 'expired'
                  ? 'bg-rose-300/10 text-rose-300'
                  : 'bg-amber-300/10 text-amber-200'
            }`}>{statusText}</span>
          </div>
          <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/10 bg-black/20 p-4">
            <div>
              <p className="text-xs text-white/45">Deposit reference</p>
              <p className="mt-1 font-mono text-lg font-bold tracking-widest">{deposit.numeric_reference}</p>
            </div>
            <button type="button" onClick={() => void copyReference()} aria-label="Copy deposit reference" className="rounded-xl bg-white/5 p-3 text-white/65">
              <Copy className="h-4 w-4" />
            </button>
          </div>
          {deposit.payment_transaction_id && (
            <p className="mt-3 break-all text-xs text-white/45">Transaction: {deposit.payment_transaction_id}</p>
          )}
        </section>

        {(error || notice) && (
          <div className={`mb-4 flex gap-3 rounded-2xl border p-4 text-sm ${
            error ? 'border-rose-300/20 bg-rose-300/[0.06] text-rose-100' : 'border-emerald-300/20 bg-emerald-300/[0.06] text-emerald-100'
          }`}>
            {error ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
            <p className="leading-5">{error ?? notice}</p>
          </div>
        )}

        <div className="grid gap-3">
          {activeAttempt ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void verifyPayment()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-500 to-blue-500 px-5 py-4 font-bold shadow-lg shadow-violet-950/30 disabled:opacity-50"
            >
              {busy ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <ShieldCheck className="h-5 w-5" />}
              Check payment status
            </button>
          ) : deposit.status === 'confirmed' ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-emerald-300/20 bg-emerald-300/[0.07] px-5 py-4 font-bold text-emerald-200">
              <CheckCircle2 className="h-5 w-5" /> Advertising balance credited
            </div>
          ) : (
            <button
              type="button"
              disabled={!canPay}
              onClick={() => void createAttemptAndPay()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-500 to-blue-500 px-5 py-4 font-bold shadow-lg shadow-violet-950/30 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <CircleDollarSign className="h-5 w-5" />}
              {busy ? 'Waiting for wallet…' : 'Confirm Payment'}
            </button>
          )}
          <p className="text-center text-[11px] leading-5 text-white/35">
            {asset === 'ton' ? 'TON network fees are paid separately.' : 'USDT Jetton transfers also require a small TON network fee.'}
            {' '}FaucetX credits your Advertising Balance only after independent Mainnet verification.
          </p>
        </div>
      </div>
    </main>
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

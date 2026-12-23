# TON Connect Advertising Deposits

TON Connect deposits support two separate TON Mainnet assets:

- Native TON Coin.
- Official TON USDT Jetton, master
  `EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs`.

Both asset switches and the shared TON Connect switch are disabled in the
database by default. Do not enable them until the treasury, providers, and
end-to-end production checks have been completed.

## Database and API configuration

Apply the full Supabase migration history, including
`supabase/migrations/20261222100000_ton_connect_dual_asset_deposits.sql`,
`supabase/migrations/20261223100000_telegram_ton_connect_deposit_amount_entry.sql`,
before deploying the API and frontend. The migration reuses
`advertiser_deposits`, stores quote/attempt/chain records in the private schema,
and grants settlement RPC access only to `service_role`. It does not reset
balances or alter the existing NOWPayments, FaucetPay, or Telegram Stars
settlement flows.

The amount-entry migration adds a private, 30-minute Telegram session. Starting
TON Connect creates only this session; the pending advertiser deposit and its
10-digit reference are created atomically after the amount passes server-side
limits. An existing pending order is returned for continuation rather than
replaced. The amount entered in Telegram is immutable for the resulting order,
and the database prevents later amount changes.

Set these server-only Vercel environment variables:

```text
TONCENTER_API_KEY=<TON Center Mainnet API key>
COINGECKO_API_KEY=<same key value used by FaucetX CoinGecko integrations>
CRON_SECRET=<random bearer secret shared with an external scheduler>
```

`TONCENTER_API_URL` is an optional HTTPS endpoint override; the default is
`https://toncenter.com/api/v2/jsonRPC`. Never add provider credentials to a
`VITE_` variable for the server integration. The existing wallet UI reads
`VITE_COINGECKO_API_KEY` in its browser price service; the Vercel API must
receive the same CoinGecko key value separately as server-only
`COINGECKO_API_KEY`. This is the same key used by the existing swap Edge
Function, not a second CoinGecko credential. `COINGECKO_API_KEY_TYPE` is
optional and defaults to `demo`; set it to `pro` for a Pro key. The server
uses `x-cg-demo-api-key` with the standard API host or
`x-cg-pro-api-key` with the Pro API host.

TON/USD quotes use CoinGecko's `the-open-network` USD price and its source
timestamp, with a fresh CoinPaprika response as fallback. The API caches only
valid source data for at most 30 seconds and rejects source data older than
120 seconds. It never reuses an expired price for a quote; if neither provider
returns a valid fresh price, quote creation fails with a provider error.

Vercel Hobby scheduling is not used. Configure a trusted external scheduler to
call `GET https://<production-api-host>/api/internal/ton-connect/verify` every
minute in UTC, over HTTPS, with
`Authorization: Bearer <CRON_SECRET>`. Store the same secret in Vercel's
server-only environment and the scheduler's secret store; never put it in a
query string or log request headers.

One-minute polling is the recommended cadence for transaction monitoring and
pending-order recovery. The same worker verifies pending/recently expired
attempts and expires abandoned orders; no second recovery schedule is needed.
Set the scheduler timeout to at most 60 seconds and avoid overlapping runs
when possible. Settlement is atomic and idempotent under retries and concurrent
invocations: chain transaction IDs are unique, and the settlement RPC locks the
advertiser/deposit/attempt before crediting. Overlapping scans can repeat
provider work but cannot credit a transaction twice.

Retry network failures, timeouts, and HTTP 5xx responses with bounded backoff.
Do not retry 401 responses; fix the secret configuration. A missing
`CRON_SECRET` returns 503, and an invalid bearer secret returns 401. Provider
errors fail closed without settlement; the next scheduled run can retry.
Confirm an authorized run returns HTTP 200 before treating monitoring as
operational.

## Frontend manifest and treasury

The public manifest is served at:

```text
https://faucet-x-rewards-nine.vercel.app/tonconnect-manifest.json
```

The manifest currently identifies FaucetX Rewards and the production Vercel
domain. If production moves to another domain, update the `url` and `iconUrl`
in `artifacts/faucetx/public/tonconnect-manifest.json`, then deploy that domain
and configure the existing Telegram Mini App URL to the same HTTPS origin.

In Admin → Bot Deposit Methods, enter the FaucetX TON Mainnet treasury address,
set the minimum/maximum USD amounts, the order expiry, quote lifetime, and the
USDT/USD accounting rate. The API stores the treasury in canonical address
form and snapshots it into each quote. The official USDT master is fixed in
server code and displayed read-only; it is not administrator-editable.

The treasury wallet address is public and does not require a private key in
FaucetX. Keep all wallet seed phrases, private keys, and API credentials outside
the application and never request them from users.

## Verification and enabling checklist

- USDT quotes use the configured USDT/USD rate. The API resolves the payer's
  official USDT Jetton wallet through TON Center. Verification reads the raw
  transaction for the treasury's resolved Jetton wallet, parses the TEP-74
  transfer-notification body, and checks the official master-derived sender and
  recipient Jetton wallets, owner, amount, reference comment, execution result,
  and finality. It does not settle based only on an indexer's parsed action.
- Native TON quotes use a fresh market price. Verification independently checks
  the raw incoming internal message to the treasury, sender, actual TON value,
  comment, transaction execution result, and finality.
- Quote amounts and rates are server-calculated and saved with their asset,
  provider, treasury, reference memo, timestamps, and expiry. The frontend
  cannot choose settlement amounts or rates.
- The wallet transaction validity is capped at the quote expiry, and the
  independently verified on-chain transaction timestamp must be no later than
  that expiry. A payment included after expiry will not settle against that
  quote; refresh before submitting if the quote is close to expiring.
- Settlement records each chain action uniquely and credits the advertiser
  atomically once. An underpayment is not credited; an exact or overpayment
  credits no more than the quote's USD amount, and an overpayment is flagged
  for review.
- A connected wallet is not payment evidence. Only matching raw TON Center
  Mainnet transactions can settle. No manual claim or frontend callback credits a balance.
- Exercise the payload and verification tests with fixtures, then complete
  controlled low-value mainnet tests only after the treasury and monitoring
  setup have been independently confirmed. This implementation is Mainnet-only;
  it does not construct Testnet transactions.

After all checks, an authorized administrator may enable the shared provider
and each asset independently. This implementation does not enable payments or
deploy changes automatically.

# Vercel Deployment Guide - FaucetX Rewards

## Overview
This guide covers deploying the FaucetX-Rewards application to Vercel. The app consists of:
- **Frontend**: React 19 + Vite app served as static files
- **Backend**: Express 5 API server exposed through the root `api/[...path].js` Vercel function
- **Database**: Supabase PostgreSQL (external)

## Configuration Files

### 1. Root `vercel.json`
Located at `/vercel.json` - Defines overall build and routing configuration
- Builds the frontend from `artifacts/faucetx`

### 2. Required Vercel environment variables
Set these in Vercel under **Settings -> Environment Variables** for the
Production environment, then redeploy:

```text
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<Supabase anon key>
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<Supabase service-role key>
FAUCETX_INTERNAL_SERVICE_SECRET=<same random secret configured for telegram-channel-campaign>
TELEGRAM_BOT_TOKEN=<Telegram bot token>
TELEGRAM_WEBHOOK_SECRET=<random webhook secret>
CRON_SECRET=<random secret shared with external worker schedulers>
TONCENTER_API_KEY=<server-only TON Center Mainnet key>
COINGECKO_API_KEY=<same CoinGecko key used by FaucetX price integrations>
# Optional: set to "pro" only when COINGECKO_API_KEY is a CoinGecko Pro key.
COINGECKO_API_KEY_TYPE=demo
PUBLIC_APP_URL=https://<your Mini App URL>
MONETAG_POSTBACK_SECRET=<long random value>
OFFERWALLME_PUBLIC_API_KEY=<Offerwall.me placement public API key>
OFFERWALLME_SECRET_KEY=<Offerwall.me private placement secret>
OFFERWALLME_API_TOKEN=<Offerwall.me API Calls bearer token>
```

These are the frontend's public Supabase connection values, not service-role
secrets. Do not expose `SUPABASE_SERVICE_ROLE_KEY` in the frontend or as a
`VITE_` variable.

`FAUCETX_INTERNAL_SERVICE_SECRET` is server-only. Configure the same securely
generated value in the API server's hosting environment and as a Supabase
Edge Function secret for `telegram-channel-campaign`. Never put it in a
`VITE_` variable or commit its value.

The Monetag Daily Task postback endpoint is:

```text
https://<your-production-domain>/api/monetag/postback
```

Configure it as a GET postback with the fixed `secret` parameter set to the
same value as the API server's `MONETAG_POSTBACK_SECRET`, and Monetag's
documented macros for `ymid`, `zone_id`, `sub_zone_id`, `event_type`,
`reward_event_type`, `telegram_id`, `request_var`, and `estimated_price`.
Do not use legacy `session_id`, `event_id`, or `user_id` parameters. The
Rewarded Popup SDK receives
`requestVar=visit_sponsored_task`; Monetag sends the callback value as
`<zone_id>_visit_sponsored_task`, which the API validates before mapping the
known task placement to the database RPC.

Never commit the secret, expose it through frontend environment variables, or
include it in application logs.

Offerwall.me's native Offers, PTC, Shortlinks, and Tasks feeds use the server-side
API Calls bearer token in addition to a signed user identity. Configure its
public placement key, private placement secret, and API Calls bearer token as
server-only Vercel environment variables. The API token is distinct from the
private placement secret used for identity signing and postback verification.
The hosted Offerwall.me wall remains available for surveys and unsupported
modules. The database migration
`20261015100000_offerwallme_reward_settlement.sql` must be applied separately;
Vercel deployments do not apply Supabase migrations.

After deployment, configure all Offerwall.me approval, reversal, PTC, shortlink,
and task postback slots to:

```text
https://faucetx-rewards-60.vercel.app/api/offerwallme-postback
```

Do not enable Offerwall.me in Admin until the migration, placement settings,
environment variables, and callback test are complete. See
[OFFERWALLME_SETUP.md](./OFFERWALLME_SETUP.md) for the provider field mapping,
signature rules, and safe reversal behavior.

The Telegram webhook is `POST /api/telegram/webhook`. Configure Telegram with
the same `TELEGRAM_WEBHOOK_SECRET` as its `secret_token`; the handler reads
wallet data by the update's numeric `from.id` and requires a private chat.

Before changing the registered webhook, inspect its current URL and
`allowed_updates` with Telegram's `getWebhookInfo`. Preserve the existing URL,
secret, and every update type already in use. Telegram's `setWebhook` replaces
webhook configuration. The reaction mission requires explicitly adding
`message_reaction` to the complete existing `allowed_updates` list; do not use
a shortened list or change the webhook automatically. Keep the bot token out
of shell history, logs, and frontend configuration. Do not enable the reaction
mission's admin readiness setting until the existing webhook and bot channel
permissions have been verified.

Telegram Stars deposits also require `pre_checkout_query` and `message` in
`allowed_updates` (successful payments arrive as messages). Preserve all
existing update types and append these types when updating a registered
webhook. Do not expose the webhook secret or bot token.

Only when the webhook is not registered, configure the existing endpoint with:

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
   -d "url=https://faucetx-rewards-611.vercel.app/api/telegram/webhook" \
   -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
```

For a registered webhook, do not copy this example as-is. If updating
`allowed_updates`, submit the existing URL and secret unchanged and include the
complete current update list plus `message_reaction`, `pre_checkout_query`, and
`message`.

### 3. Apply Supabase migrations
Vercel deployment does not apply database migrations. From a machine with the
Supabase CLI authenticated and the project linked, run:

```bash
supabase db push
```

Task drafts and publishing require the migrations through
`20260906000000_add_advertiser_task_policies.sql`. Task verification secrets
also require `20260904050000_secure_task_verification_secrets.sql`, which
creates the `set_task_verification_secrets` RPC.
Banner uploads require `20260907100000_repair_task_banner_storage.sql`, which
creates or repairs the public `task-banners` bucket and its authenticated upload
policy.

Telegram Bot Crypto deposits require
`20261215100000_telegram_crypto_deposit_checkout.sql`. Apply it before enabling
the flow. It adds Bot Deposit Methods settings, private amount-entry state and
order ownership mappings, plus the notification outbox, while reusing
`advertiser_deposits` and `credit_advertiser_deposit`. Configure `CRON_SECRET`
for an external scheduler; Vercel Cron is not configured for this Hobby
deployment. Configure the Telegram campaign notification scheduler described
in [telegram-campaign-notification-scheduler.md](./docs/telegram-campaign-notification-scheduler.md)
to run every five minutes. Notification retries never repeat the balance
credit, though Telegram delivery can be duplicated if Telegram accepts a
message and the worker loses the response before recording delivery.
Keep `NOWPAYMENTS_API_KEY`,
`NOWPAYMENTS_IPN_SECRET`, and `TELEGRAM_BOT_TOKEN` configured server-side, and
set the existing `telegram_mini_app_url` to the HTTPS app URL. `PUBLIC_API_URL`
may be set when the IPN endpoint is served from a different origin; otherwise
the configured Mini App URL is used. Hosted-checkout navigation and return
behavior must still be verified on the supported Telegram clients before
claiming a consistent in-app experience.

FaucetPay Advertising Balance deposits require migration
`20261220132000_faucetpay_advertising_deposits.sql` in addition to the prior
numeric-reference migration. Apply the migrations before deploying the API and
Mini App. Set the server-only `FAUCETPAY_MERCHANT_USERNAME` to the approved
merchant username and set `PUBLIC_API_URL` to the HTTPS origin that serves the
API. `FAUCETPAY_BASE_URL` is optional and must remain the official
`https://faucetpay.io` host. No FaucetPay API key or callback secret is used by
the token-verification flow.

The Admin → Bot Deposit Methods section controls FaucetPay enablement, username,
limits and the USDT pricing currency. The displayed callback URL must be entered
in the FaucetPay merchant dashboard as
`https://<PUBLIC_API_URL>/api/advertiser/faucetpay-ipn`. The Mini App prepares
a short-lived, single-use server checkout handoff; the handoff submits the
official Merchant API form from the external browser. Balance settlement occurs
only after the callback token is checked against FaucetPay's
`/merchant/get-payment/{token}` endpoint.

FaucetPay's published API documentation available during implementation did
not confirm that USD pricing or the exact Merchant API verification response
shape is supported. This integration prices in USDT and treats 1 USDT as a
1 USD-equivalent; confirm this with FaucetPay merchant support/dashboard and
verify the actual verification response fields before enabling the provider.
Complete a real low-value end-to-end payment and confirm callback delivery,
settlement and Telegram notification before treating this payment method as
production-ready. Late verified callbacks still settle deposits locally marked
expired; expiration does not discard a legitimate payment.

Telegram Stars Advertising Balance deposits require
`20261221120000_telegram_stars_advertising_deposits.sql`. Apply it before
deploying the API and Mini App. The migration stores provider settings,
deposit ownership, invoice snapshots, payment charges, and settlement data
server-side; it does not require another payment-provider secret. Keep
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, and `SUPABASE_SERVICE_ROLE_KEY`
server-only, and confirm `telegram_mini_app_url` is the current HTTPS Mini App
URL. Existing deployments must update Telegram `allowed_updates` to include
`pre_checkout_query` and `message` without removing any currently registered
types. The Admin → Bot Deposit Methods section controls Stars enablement, rate,
and deposit limits. Stars deposits remain disabled until an administrator
configures a valid conversion rate and enables the method. Verify native
`openInvoice` behavior on supported Telegram clients and a real end-to-end
payment before enabling production deposits. Do not treat frontend checkout
callbacks as payment confirmation; only the authenticated Telegram webhook
settles a deposit. This migration depends on
`20261215100000_telegram_crypto_deposit_checkout.sql` and
`20261219100000_telegram_crypto_deposit_replacements_and_references.sql`, so
apply the full migration history with `supabase db push` rather than applying
the Stars migration in isolation.

Dual-asset TON Connect deposits require
`20261222100000_ton_connect_dual_asset_deposits.sql`,
`20261223100000_telegram_ton_connect_deposit_amount_entry.sql`, and the
server-side TON Center credential listed above. Vercel Cron is intentionally
not configured.
Use a trusted external scheduler to call
`GET /api/internal/ton-connect/verify` every minute with
`Authorization: Bearer <CRON_SECRET>`; see
[TON_CONNECT_DEPOSITS.md](./docs/TON_CONNECT_DEPOSITS.md) for retry, overlap,
and recovery requirements. TON/USD pricing uses CoinGecko with CoinPaprika
fallback; `TONCENTER_API_URL` is an optional server-only endpoint override.
TON Connect uses the public
`https://faucet-x-rewards-nine.vercel.app/tonconnect-manifest.json` manifest.
Keep the provider and both asset switches disabled until the treasury and
verification setup are validated. See
[TON_CONNECT_DEPOSITS.md](./docs/TON_CONNECT_DEPOSITS.md) for treasury setup,
separate USDT and native TON verification, and the production checklist.

If the UI reports `new row violates row-level security policy`, the advertiser
task policies have not been applied. If it reports `function
set_task_verification_secrets(...) does not exist`, the secure verification
migration has not been applied. Neither error is fixed by adding a Vercel
secret.
1. Vercel Dashboard → Your Project
2. Deployments → Click on deployment
3. View "Build Logs"

### View Function Logs
1. Vercel Dashboard → Your Project
2. Deployments → Active deployment
3. Functions section → Click on the `/api/[...path]` function

### Monitor Performance
1. Vercel Analytics (if enabled)
2. Check function cold start times
3. Monitor database query times via Supabase dashboard

## Rollback & Redeployment

### Rollback to Previous Deployment
```bash
vercel rollback
```

### Redeploy from Git
- Push to main branch (if auto-deploy is enabled)
- Or run `vercel --prod` to manually deploy

## Custom Domain Setup

1. Vercel Dashboard → Your Project → Settings → Domains
2. Add your custom domain (e.g., `faucetx.app`)
3. Update DNS records as instructed
4. SSL certificate is automatically generated

## Maintenance Mode

To put the app in maintenance mode without deploying:
1. Update `settings.maintenance_mode` in database
2. Users will see maintenance screen (already handled in frontend code)

## Performance Optimization Tips

1. **Reduce bundle size**:
   - Review frontend dependencies with `vite-plugin-visualizer`
   - Remove unused packages

2. **Optimize database queries**:
   - Add indexes for frequently queried columns
   - Use Drizzle ORM query optimization

3. **Serverless function optimization**:
   - Reduce memory if not needed (1024MB is default)
   - Reuse database connections with connection pooling
   - Reduce bundle size with tree-shaking

4. **Caching strategy**:
   - Static assets are cached long-term (31536000 seconds)
   - API responses use no-cache headers
   - Consider Redis for frequently accessed data

## Security Considerations

- [ ] Never commit `.env` file with secrets
- [ ] Use Vercel Secret environment variables for sensitive data
- [ ] Enable branch protection rules for main branch
- [ ] Review Supabase security policies
- [ ] Set up rate limiting for API endpoints
- [ ] Use HTTPS for all communication
- [ ] Validate and sanitize all user inputs
- [ ] Keep dependencies updated

## Support

For issues:
1. Check Vercel documentation: https://vercel.com/docs
2. Check Supabase documentation: https://supabase.io/docs
3. Review deployment logs in Vercel Dashboard
4. Check GitHub Issues in repository

---

**Last Updated**: 2026-09-01
**Configuration Version**: 3 (single-project frontend + API function)

BEGIN;

SELECT plan(23);

SET LOCAL request.jwt.claim.role = 'service_role';

INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009801'),
  ('00000000-0000-0000-0000-000000009802');
INSERT INTO public.profiles (id, telegram_id, first_name, wallet_balance)
VALUES
  ('00000000-0000-0000-0000-000000009801', 99801, 'Stars advertiser', 0),
  ('00000000-0000-0000-0000-000000009802', 99802, 'Other advertiser', 0);
INSERT INTO public.advertisers (user_id, wallet_balance, status)
VALUES
  ('00000000-0000-0000-0000-000000009801', 0, 'active'),
  ('00000000-0000-0000-0000-000000009802', 0, 'active');
UPDATE public.platform_settings
SET telegram_stars_enabled = true,
    telegram_stars_per_usd = 100,
    bot_telegram_stars_min_deposit_usd = 1,
    bot_telegram_stars_max_deposit_usd = 1000
WHERE id = 1;

CREATE TEMP TABLE telegram_stars_test_state (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

DO $$
DECLARE
  v_result jsonb;
  v_user_id uuid := '00000000-0000-0000-0000-000000009801';
  v_deposit_id uuid;
BEGIN
  v_result := public.begin_telegram_stars_deposit(99801);
  INSERT INTO telegram_stars_test_state VALUES ('begin', v_result);

  v_result := public.create_telegram_stars_deposit(99801, 5);
  INSERT INTO telegram_stars_test_state VALUES ('created', v_result);
  v_deposit_id := (v_result->>'deposit_id')::uuid;

  v_result := public.begin_telegram_stars_deposit(99801);
  INSERT INTO telegram_stars_test_state VALUES ('resumed', v_result);

  v_result := public.update_telegram_stars_deposit_amount(v_user_id, v_deposit_id, 5.25);
  INSERT INTO telegram_stars_test_state VALUES ('amount_updated', v_result);

  v_result := public.claim_telegram_stars_invoice(
    v_user_id, v_deposit_id, 5.25, 'fxstars_test_invoice_1'
  );
  INSERT INTO telegram_stars_test_state VALUES ('invoice', v_result);

  v_result := public.complete_telegram_stars_invoice_creation(
    v_user_id, v_deposit_id, 'fxstars_test_invoice_1', 'https://t.me/$stars-test-invoice'
  );
  INSERT INTO telegram_stars_test_state VALUES ('invoice_ready', v_result);

  UPDATE public.platform_settings SET telegram_stars_per_usd = 200 WHERE id = 1;

  v_result := public.claim_telegram_stars_invoice(
    v_user_id, v_deposit_id, 10, 'fxstars_test_invoice_ignored'
  );
  INSERT INTO telegram_stars_test_state VALUES ('invoice_resumed', v_result);

  v_result := public.update_telegram_stars_deposit_amount(v_user_id, v_deposit_id, 6);
  INSERT INTO telegram_stars_test_state VALUES ('locked_amount_update', v_result);

  v_result := public.settle_telegram_stars_deposit(
    'fxstars_test_invoice_1', 99801, 'XTR', 525,
    'stars-test-charge-1', NULL, 99801
  );
  INSERT INTO telegram_stars_test_state VALUES ('settled', v_result);

  v_result := public.settle_telegram_stars_deposit(
    'fxstars_test_invoice_1', 99801, 'XTR', 525,
    'stars-test-charge-1', NULL, 99801
  );
  INSERT INTO telegram_stars_test_state VALUES ('duplicate_settlement', v_result);

  v_result := public.settle_telegram_stars_deposit(
    'fxstars_test_invoice_1', 99802, 'XTR', 525,
    'stars-test-charge-foreign', NULL, 99802
  );
  INSERT INTO telegram_stars_test_state VALUES ('foreign_settlement', v_result);

  v_result := public.begin_telegram_stars_deposit(99801);
  INSERT INTO telegram_stars_test_state VALUES ('second_begin', v_result);
  v_result := public.create_telegram_stars_deposit(99801, 1);
  INSERT INTO telegram_stars_test_state VALUES ('second_created', v_result);
  v_deposit_id := (v_result->>'deposit_id')::uuid;
  v_result := public.claim_telegram_stars_invoice(
    v_user_id, v_deposit_id, 1, 'fxstars_test_invoice_2'
  );
  INSERT INTO telegram_stars_test_state VALUES ('dynamic_rate_invoice', v_result);
END;
$$;

SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'begin'),
  'amount_session_started',
  'enabled Stars deposits create an amount-entry session'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'created'),
  'created',
  'an amount submission creates a pending Stars deposit'
);
SELECT ok(
  (SELECT value->>'numeric_reference' ~ '^[0-9]{10}$'
   FROM telegram_stars_test_state WHERE key = 'created'),
  'deposit references contain exactly ten numeric digits'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'resumed'),
  'pending_exists',
  'the existing pending deposit can be resumed'
);
SELECT is(
  (SELECT value->>'amount_usd' FROM telegram_stars_test_state WHERE key = 'amount_updated'),
  '5.25',
  'an unpaid deposit amount can be edited'
);
SELECT is(
  (SELECT value->>'stars_amount' FROM telegram_stars_test_state WHERE key = 'invoice'),
  '525',
  'invoice Stars are rounded up using the current conversion rate'
);
SELECT is(
  (SELECT value->>'success' FROM telegram_stars_test_state WHERE key = 'invoice_ready'),
  'true',
  'an invoice is saved before checkout can be verified'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'invoice_resumed'),
  'existing',
  'resuming reuses the saved invoice instead of changing its snapshot'
);
SELECT is(
  (SELECT value->>'stars_per_usd' FROM telegram_stars_test_state WHERE key = 'invoice_resumed'),
  '100',
  'a settings rate change does not change an existing invoice'
);
SELECT is(
  (SELECT value->>'amount_usd' FROM telegram_stars_test_state WHERE key = 'invoice_resumed'),
  '5.25',
  'a resumed invoice retains its original USD amount'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'locked_amount_update'),
  'invoice_already_created',
  'an invoice-backed deposit amount is immutable'
);
SELECT is(
  public.validate_telegram_stars_pre_checkout(
    'fxstars_test_invoice_1', 99801, 'XTR', 525
  )->>'success',
  'true',
  'a valid owner, XTR currency, and Stars amount pass pre-checkout'
);
SELECT is(
  public.validate_telegram_stars_pre_checkout(
    'fxstars_test_invoice_1', 99802, 'XTR', 525
  )->>'success',
  'false',
  'another Telegram user cannot pay the invoice'
);
SELECT is(
  public.validate_telegram_stars_pre_checkout(
    'fxstars_test_invoice_1', 99801, 'USD', 525
  )->>'success',
  'false',
  'non-XTR pre-checkout is rejected'
);
SELECT is(
  public.validate_telegram_stars_pre_checkout(
    'fxstars_test_invoice_1', 99801, 'XTR', 526
  )->>'success',
  'false',
  'a mismatched Stars total is rejected'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'settled'),
  'settled',
  'a valid successful payment settles the advertising deposit'
);
SELECT is(
  (SELECT wallet_balance::text FROM public.advertisers
   WHERE user_id = '00000000-0000-0000-0000-000000009801'),
  '5.2500',
  'settlement credits the saved USD amount, not the Stars conversion'
);
SELECT is(
  (SELECT status FROM public.advertiser_deposits
   WHERE id = ((SELECT value->>'deposit_id' FROM telegram_stars_test_state WHERE key = 'created'))::uuid),
  'confirmed',
  'the advertiser deposit history records the confirmed payment'
);
SELECT is(
  (SELECT count(*)::integer FROM private.telegram_stars_payment_transactions),
  1,
  'the Stars transaction ledger stores one verified charge'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'duplicate_settlement'),
  'already_processed',
  'a replayed successful payment update is idempotent'
);
SELECT is(
  (SELECT wallet_balance::text FROM public.advertisers
   WHERE user_id = '00000000-0000-0000-0000-000000009801'),
  '5.2500',
  'a duplicate payment does not credit the balance twice'
);
SELECT is(
  (SELECT value->>'code' FROM telegram_stars_test_state WHERE key = 'dynamic_rate_invoice'),
  'create',
  'a new invoice can be created after the earlier deposit is paid'
);
SELECT is(
  (SELECT value->>'stars_amount' FROM telegram_stars_test_state WHERE key = 'dynamic_rate_invoice'),
  '200',
  'a new invoice loads the updated conversion rate'
);

SELECT * FROM finish();
ROLLBACK;

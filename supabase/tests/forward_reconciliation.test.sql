BEGIN;

SELECT plan(18);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009901'),
  ('00000000-0000-0000-0000-000000009902');
INSERT INTO public.profiles (id, telegram_id, wallet_balance, earned_balance, promotional_balance)
VALUES
  ('00000000-0000-0000-0000-000000009901', 99901, 50, 40, 10),
  ('00000000-0000-0000-0000-000000009902', 99902, 0, 0, 0)
ON CONFLICT (id) DO UPDATE SET
  telegram_id = EXCLUDED.telegram_id,
  wallet_balance = EXCLUDED.wallet_balance,
  earned_balance = EXCLUDED.earned_balance,
  promotional_balance = EXCLUDED.promotional_balance;
INSERT INTO public.admin_users (user_id, role)
VALUES ('00000000-0000-0000-0000-000000009902', 'finance');

INSERT INTO public.fcx_transactions (user_id, type, amount, balance_after, status)
VALUES
  ('00000000-0000-0000-0000-000000009901', 'bonus', 1, 50, 'completed'),
  ('00000000-0000-0000-0000-000000009902', 'bonus', 1, 1, 'completed');
INSERT INTO public.crypto_wallets (user_id, currency, balance)
VALUES
  ('00000000-0000-0000-0000-000000009901', 'USDT', 2),
  ('00000000-0000-0000-0000-000000009902', 'USDT', 3);

SELECT ok(
  (SELECT pg_get_constraintdef(oid)
   FROM pg_constraint
   WHERE conrelid = 'public.swap_requests'::regclass
     AND conname = 'swap_requests_target_currency_check') LIKE '%ton%',
  'swap currency check includes TON'
);

SELECT lives_ok(
  $$INSERT INTO public.swap_requests (
      user_id, fcx_amount, fee, amount_after_fee, exchange_rate,
      estimated_usd, target_currency, target_price_usd, token_amount
    ) VALUES (
      '00000000-0000-0000-0000-000000009901', 100, 5, 95, 0.001, 0.095, 'ton', 1, 0.095
    )$$,
  'TON swap request can be recorded'
);
SELECT lives_ok(
  $$INSERT INTO public.swap_requests (
      user_id, fcx_amount, fee, amount_after_fee, exchange_rate,
      estimated_usd, target_currency, target_price_usd, token_amount
    ) VALUES (
      '00000000-0000-0000-0000-000000009901', 100, 5, 95, 0.001, 0.095, 'usdt', 1, 0.095
    )$$,
  'existing USDT swap requests remain valid'
);
SELECT lives_ok(
  $$INSERT INTO public.swap_requests (
      user_id, fcx_amount, fee, amount_after_fee, exchange_rate,
      estimated_usd, target_currency, target_price_usd, token_amount
    ) VALUES (
      '00000000-0000-0000-0000-000000009901', 100, 5, 95, 0.001, 0.095, 'usdc', 1, 0.095
    )$$,
  'existing USDC swap requests remain valid'
);
INSERT INTO public.swap_requests (
  user_id, fcx_amount, fee, amount_after_fee, exchange_rate,
  estimated_usd, target_currency, target_price_usd, token_amount
) VALUES (
  '00000000-0000-0000-0000-000000009902', 100, 5, 95, 0.001, 0.095, 'usdt', 1, 0.095
);
SELECT throws_ok(
  $$INSERT INTO public.swap_requests (
      user_id, fcx_amount, fee, amount_after_fee, exchange_rate,
      estimated_usd, target_currency, target_price_usd, token_amount
    ) VALUES (
      '00000000-0000-0000-0000-000000009901', 100, 5, 95, 0.001, 0.095, 'doge', 1, 0.095
    )$$,
  '23514',
  'new row for relation "swap_requests" violates check constraint "swap_requests_target_currency_check"',
  'unsupported swap currencies remain rejected'
);

SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.fcx_transactions'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.crypto_wallets'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.payment_requests'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.swap_requests'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.wallet_audit_logs'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.wallet_contacts'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.withdrawal_level_settings'::regclass)
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.withdrawal_success_events'::regclass),
  'financial and wallet tables enforce RLS'
);
SELECT ok(
  has_table_privilege('authenticated', 'public.fcx_transactions', 'SELECT')
    AND NOT has_table_privilege('anon', 'public.fcx_transactions', 'SELECT'),
  'FCX transaction history remains authenticated-only'
);
SELECT ok(
  has_table_privilege('service_role', 'public.wallet_audit_logs', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.wallet_audit_logs', 'INSERT'),
  'wallet audit writes remain server-only'
);

SELECT ok(
  has_function_privilege(
    'service_role',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)',
    'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)',
    'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)',
    'EXECUTE'
  ),
  'idempotent FCX transfer RPC is restricted to the service role'
);
SELECT ok(
  has_function_privilege(
    'service_role',
    'public.fcx_transfer(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated',
    'public.fcx_transfer(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon',
    'public.fcx_transfer(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ),
  'legacy FCX transfer remains available to server callers while clients are blocked'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.credit_advertiser_wallet(uuid,numeric)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated', 'public.credit_advertiser_wallet(uuid,numeric)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon', 'public.credit_advertiser_wallet(uuid,numeric)', 'EXECUTE'
  ),
  'advertiser deposit credit is service-role-only'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009901', true);
SELECT throws_ok(
  $$INSERT INTO public.payment_requests (
      requester_id, requester_handle, sender_id, amount, status, paid_at
    ) VALUES (
      '00000000-0000-0000-0000-000000009901',
      'owner',
      '00000000-0000-0000-0000-000000009902',
      1,
      'paid',
      now()
    )$$,
  '42501',
  NULL,
  'authenticated users cannot directly create a paid payment request'
);
SELECT throws_ok(
  $$UPDATE public.payment_requests
    SET status = 'paid', paid_at = now()
    WHERE requester_id = '00000000-0000-0000-0000-000000009901'$$,
  '42501',
  NULL,
  'authenticated users cannot directly mark a payment request paid'
);
SELECT is(
  (SELECT count(*)::int FROM public.fcx_transactions),
  1,
  'authenticated users can see only their own FCX transaction history'
);
SELECT is(
  (SELECT count(*)::int FROM public.crypto_wallets),
  1,
  'authenticated users can see only their own crypto wallets'
);
SELECT is(
  (SELECT count(*)::int FROM public.swap_requests),
  3,
  'authenticated users can see only their own swap requests'
);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009902', true);
SELECT is(
  (SELECT count(*)::int FROM public.swap_requests),
  4,
  'finance admins retain access to all swap requests'
);
SELECT ok(
  has_function_privilege(
    'authenticated', 'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)', 'EXECUTE'
  ) IS FALSE,
  'authenticated users cannot invoke the privileged transfer overload'
);

SELECT * FROM finish();
ROLLBACK;

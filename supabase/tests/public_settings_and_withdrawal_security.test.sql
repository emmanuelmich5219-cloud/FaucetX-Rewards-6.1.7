BEGIN;

SELECT plan(26);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009801'),
  ('00000000-0000-0000-0000-000000009802'),
  ('00000000-0000-0000-0000-000000009803');
INSERT INTO public.profiles (id, telegram_id) VALUES
  ('00000000-0000-0000-0000-000000009801', 99801),
  ('00000000-0000-0000-0000-000000009802', 99802),
  ('00000000-0000-0000-0000-000000009803', 99803);
INSERT INTO public.advertisers (id, user_id, wallet_balance) VALUES (
  '00000000-0000-0000-0000-000000009804',
  '00000000-0000-0000-0000-000000009803',
  0
);

SELECT ok(
  NOT has_column_privilege(
    'anon', 'public.platform_settings', 'nowpayments_api_key', 'SELECT'
  ) AND NOT has_column_privilege(
    'authenticated', 'public.platform_settings', 'nowpayments_api_key', 'SELECT'
  ),
  'public clients cannot read the payment provider API key column'
);
SELECT ok(
  NOT has_column_privilege(
    'anon', 'public.platform_settings', 'nowpayments_ip_secret', 'SELECT'
  ) AND NOT has_column_privilege(
    'authenticated', 'public.platform_settings', 'nowpayments_ip_secret', 'SELECT'
  ),
  'public clients cannot read the payment provider webhook secret column'
);
SELECT ok(
  has_column_privilege(
    'anon', 'public.platform_settings', 'exchange_rate_fcx_usd', 'SELECT'
  ),
  'anonymous users retain access only to allowlisted public settings columns'
);
SELECT ok(
  has_table_privilege('service_role', 'public.platform_settings', 'SELECT')
    AND has_table_privilege('service_role', 'public.platform_settings', 'UPDATE'),
  'server-side settings access remains available'
);
SELECT ok(
  NOT has_function_privilege(
    'anon', 'public.credit_advertiser_wallet(uuid,numeric)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated', 'public.credit_advertiser_wallet(uuid,numeric)', 'EXECUTE'
  ),
  'client roles cannot execute the advertiser wallet credit RPC'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.credit_advertiser_wallet(uuid,numeric)', 'EXECUTE'
  ),
  'trusted payment callbacks retain advertiser wallet credit access'
);
SELECT ok(
  (SELECT reloptions @> ARRAY['security_invoker=true']
   FROM pg_class WHERE oid = 'public.public_settings_view'::regclass),
  'public settings view uses caller permissions'
);
SELECT ok(
  (SELECT reloptions @> ARRAY['security_invoker=true']
   FROM pg_class WHERE oid = 'public.telegram_campaign_pricing_view'::regclass),
  'campaign pricing view uses caller permissions'
);
SELECT ok(
  NOT has_table_privilege('anon', 'public.leaderboard_view', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.leaderboard_view', 'SELECT'),
  'legacy leaderboard view does not publicly expose wallet balances'
);
SELECT ok(
  has_function_privilege('anon', 'public.get_weekly_leaderboard()', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.get_weekly_leaderboard()', 'EXECUTE'),
  'the supported weekly leaderboard endpoint remains available'
);

SET LOCAL ROLE anon;
SELECT is(
  (SELECT count(*) FROM public.public_settings_view),
  1::bigint,
  'anonymous app clients can still read the public settings view'
);
SELECT is(
  (SELECT count(*) FROM public.telegram_campaign_pricing_view),
  1::bigint,
  'anonymous app clients can still read campaign pricing'
);

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claim.sub',
  '00000000-0000-0000-0000-000000009801',
  true
);
SELECT is(
  public.get_user_withdrawal_summary(
    '00000000-0000-0000-0000-000000009801'
  )->>'success',
  'true',
  'wallet screen can read the signed-in user withdrawal summary'
);
SELECT throws_ok(
  $$SELECT public.get_user_withdrawal_summary(
      '00000000-0000-0000-0000-000000009802'
    )$$,
  '42501',
  'Unauthorized',
  'signed-in users cannot read another profile withdrawal summary'
);
SELECT is(
  public.get_withdrawal_level_status(
    '00000000-0000-0000-0000-000000009801'
  )->>'success',
  'true',
  'authenticated withdrawal status endpoint remains available for self'
);

SELECT ok(
  NOT has_function_privilege(
    'anon', 'public.get_user_withdrawal_summary(uuid)', 'EXECUTE'
  ) AND has_function_privilege(
    'authenticated', 'public.get_user_withdrawal_summary(uuid)', 'EXECUTE'
  ),
  'withdrawal summary is not anonymously executable'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.record_successful_withdrawal(uuid,numeric,text)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated', 'public.record_successful_withdrawal(uuid,numeric,text)', 'EXECUTE'
  ),
  'withdrawal settlement is reserved for server-side callers'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.record_successful_withdrawal_once(uuid,numeric,text,text,uuid)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon', 'public.record_successful_withdrawal_once(uuid,numeric,text,text,uuid)', 'EXECUTE'
  ),
  'idempotent withdrawal settlement is server-only'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.settle_weekly_leaderboard_rewards(uuid)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon', 'public.settle_weekly_leaderboard_rewards(uuid)', 'EXECUTE'
  ),
  'weekly leaderboard rewards cannot be settled by public callers'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.rollover_weekly_leaderboard()', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated', 'public.rollover_weekly_leaderboard()', 'EXECUTE'
  ),
  'weekly leaderboard rollover remains available to server-side jobs only'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.validate_withdrawal_gate(uuid,numeric)', 'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon', 'public.validate_withdrawal_gate(uuid,numeric)', 'EXECUTE'
  ),
  'withdrawal eligibility checks are not publicly callable'
);
SELECT ok(
  NOT has_function_privilege(
    'authenticated', 'public.ensure_user_withdrawal_state(uuid)', 'EXECUTE'
  ) AND has_function_privilege(
    'service_role', 'public.ensure_user_withdrawal_state(uuid)', 'EXECUTE'
  ),
  'withdrawal state helper is restricted to server-side execution'
);
SELECT ok(
  NOT has_function_privilege(
    'authenticated', 'public.weekly_leaderboard_scores(date)', 'EXECUTE'
  ),
  'raw leaderboard scoring data is not directly exposed'
);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SET LOCAL request.jwt.claim.sub = '';
SELECT is(
  public.get_user_withdrawal_summary(
    '00000000-0000-0000-0000-000000009802'
  )->>'success',
  'true',
  'server-side admin clients retain withdrawal summary access'
);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT is(
  public.credit_advertiser_wallet(
    '00000000-0000-0000-0000-000000009804',
    25
  )->>'success',
  'true',
  'trusted payment callbacks can credit advertiser deposits'
);
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT wallet_balance FROM public.advertisers
   WHERE id = '00000000-0000-0000-0000-000000009804'),
  25::numeric,
  'server-side advertiser credit updates the intended wallet'
);

SELECT * FROM finish();
ROLLBACK;

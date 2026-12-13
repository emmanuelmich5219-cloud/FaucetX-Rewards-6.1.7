BEGIN;

SELECT plan(18);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009601'),
  ('00000000-0000-0000-0000-000000009602'),
  ('00000000-0000-0000-0000-000000009603');
INSERT INTO public.profiles (id, telegram_id, earned_balance, promotional_balance)
VALUES
  ('00000000-0000-0000-0000-000000009601', 99601, 0, 0),
  ('00000000-0000-0000-0000-000000009602', 99602, 0, 0),
  ('00000000-0000-0000-0000-000000009603', 99603, 0, 0);
INSERT INTO public.admin_users (user_id, role)
VALUES ('00000000-0000-0000-0000-000000009602', 'super_admin');
INSERT INTO public.mining_sessions (
  id, user_id, ends_at, base_reward, boost_multiplier, total_reward, status
) VALUES
  ('00000000-0000-0000-0000-000000009611',
   '00000000-0000-0000-0000-000000009601',
   now() - interval '1 minute', 10, 1, 10, 'completed'),
  ('00000000-0000-0000-0000-000000009612',
   '00000000-0000-0000-0000-000000009603',
   now() - interval '1 minute', 7, 1, 7, 'completed'),
  ('00000000-0000-0000-0000-000000009613',
   '00000000-0000-0000-0000-000000009601',
   now() + interval '1 hour', 5, 1, 5, 'active'),
  ('00000000-0000-0000-0000-000000009614',
   '00000000-0000-0000-0000-000000009601',
   now() - interval '1 minute', 5, 2, 11, 'completed');
INSERT INTO public.ad_views (
  id, user_id, mining_session_id, provider_order
) VALUES (
  '00000000-0000-0000-0000-000000009621',
  '00000000-0000-0000-0000-000000009601',
  '00000000-0000-0000-0000-000000009611',
  'adsgram_then_monetag'
);
CREATE TEMP TABLE mining_security_test_state (
  key text PRIMARY KEY,
  value boolean NOT NULL
);
GRANT SELECT, INSERT ON mining_security_test_state TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009601', true);

SELECT ok(
  has_function_privilege('authenticated', 'public.verify_ad_view(uuid,text,text)', 'EXECUTE'),
  'legacy mining boost endpoint returns a safe rejection to authenticated users'
);
SELECT is(
  public.verify_ad_view(
    '00000000-0000-0000-0000-000000009621',
    'adsgram',
    'client-forged-ad-event'
  )->>'success',
  'false',
  'client-supplied ad event IDs cannot settle mining boosts'
);
SELECT is(
  public.verify_ad_view(
    '00000000-0000-0000-0000-000000009621',
    'unknown-provider',
    'client-forged-ad-event'
  )->>'error',
  'Invalid ad verification request',
  'unsupported providers are rejected'
);
SELECT is(
  public.verify_ad_view(
    NULL,
    'adsgram',
    'client-forged-ad-event'
  )->>'error',
  'Invalid ad verification request',
  'missing ad view identifiers are rejected'
);
SELECT is(
  (SELECT completion_count FROM public.ad_views
   WHERE id = '00000000-0000-0000-0000-000000009621'),
  0,
  'forged provider event leaves ad completion unchanged'
);
SELECT is(
  (SELECT total_reward FROM public.mining_sessions
   WHERE id = '00000000-0000-0000-0000-000000009611'),
  10::numeric,
  'forged provider event leaves mining reward unchanged'
);

DO $$
BEGIN
  PERFORM public.get_admin_user_statistics(
    '00000000-0000-0000-0000-000000009602', now(), now()
  );
  INSERT INTO mining_security_test_state VALUES ('admin_id_spoofing', false);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO mining_security_test_state VALUES ('admin_id_spoofing', true);
END;
$$;
SELECT ok(
  (SELECT value FROM mining_security_test_state WHERE key = 'admin_id_spoofing'),
  'ordinary users cannot spoof another admin ID to read global statistics'
);

SELECT is(
  public.claim_mining('00000000-0000-0000-0000-000000009611')->>'success',
  'true',
  'authenticated owner can claim a completed mining session'
);
SELECT is(
  (SELECT earned_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009601'),
  10::numeric,
  'valid mining claim credits the earned balance'
);
SELECT is(
  public.claim_mining('00000000-0000-0000-0000-000000009611')->>'success',
  'false',
  'replayed mining claims are rejected'
);
SELECT is(
  (SELECT count(*) FROM public.transactions
   WHERE reference_id = '00000000-0000-0000-0000-000000009611'),
  1::bigint,
  'mining claim replay creates no second transaction'
);
SELECT is(
  public.claim_mining('00000000-0000-0000-0000-000000009612')->>'error',
  'Not your session',
  'users cannot claim another profile mining session'
);
SELECT is(
  public.claim_mining('00000000-0000-0000-0000-000000009613')->>'error',
  'Mining not finished',
  'unfinished mining sessions cannot be claimed'
);
SELECT is(
  public.claim_mining('00000000-0000-0000-0000-000000009614')->>'error',
  'Invalid mining reward',
  'invalid reward arithmetic is rejected'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009602', true);
SELECT ok(
  public.get_admin_user_statistics(
    '00000000-0000-0000-0000-000000009602', now(), now()
  ) ? 'total_users',
  'super admins can retrieve their authorized statistics'
);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(
  public.claim_mining('00000000-0000-0000-0000-000000009611')->>'error',
  'Unauthorized',
  'service role without a user identity cannot claim mining rewards'
);
SELECT ok(
  public.get_admin_user_statistics(
    '00000000-0000-0000-0000-000000009602', now(), now()
  ) ? 'total_users',
  'server-side admin statistics callers remain supported'
);

SET LOCAL ROLE anon;
SELECT ok(
  NOT has_function_privilege('anon', 'public.verify_ad_view(uuid,text,text)', 'EXECUTE'),
  'anonymous callers cannot invoke mining ad verification'
);

SELECT * FROM finish();
ROLLBACK;

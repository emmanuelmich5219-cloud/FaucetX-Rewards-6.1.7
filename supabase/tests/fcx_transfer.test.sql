BEGIN;

SELECT plan(30);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009301'),
  ('00000000-0000-0000-0000-000000009302');
INSERT INTO public.profiles (
  id, telegram_id, faucetx_handle, wallet_balance, earned_balance,
  promotional_balance, daily_transfer_limit, daily_transfer_used
) VALUES
  ('00000000-0000-0000-0000-000000009301', 99301, 'sender', 100, 60, 40, 100, 0),
  ('00000000-0000-0000-0000-000000009302', 99302, 'receiver', 10, 10, 10, 100, 0);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009301', true);

SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 10, 'earned', 'earned transfer',
    '00000000-0000-0000-0000-000000009311'
  )->>'success',
  'true',
  'earned balance transfers succeed'
);
SELECT is(
  (SELECT earned_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009301'),
  50::numeric,
  'earned sender balance is debited'
);
SELECT is(
  (SELECT earned_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009302'),
  19.95::numeric,
  'earned recipient balance is credited without converting funds'
);

SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 5, 'promotional', 'promo transfer',
    '00000000-0000-0000-0000-000000009312'
  )->>'success',
  'true',
  'promotional balance transfers succeed'
);
SELECT is(
  (SELECT promotional_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009301'),
  35::numeric,
  'promotional sender balance is debited'
);
SELECT is(
  (SELECT promotional_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009302'),
  14.975::numeric,
  'promotional recipient balance is credited without conversion'
);

SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 100, 'promotional', 'overdraft',
    '00000000-0000-0000-0000-000000009313'
  )->>'error',
  'Insufficient balance',
  'promotional overdrafts are rejected'
);
SELECT is(
  (SELECT promotional_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009301'),
  35::numeric,
  'rejected transfer leaves promotional balance unchanged and nonnegative'
);
SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'missing-user', false, 1, 'earned', 'missing',
    '00000000-0000-0000-0000-000000009314'
  )->>'error',
  'Recipient not found or inactive',
  'unknown recipients are rejected'
);
SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'sender', false, 1, 'invalid', 'invalid',
    '00000000-0000-0000-0000-000000009315'
  )->>'error',
  'Invalid transfer arguments',
  'invalid balance types are rejected'
);
SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'sender', false, 1, 'earned', 'self',
    '00000000-0000-0000-0000-000000009316'
  )->>'error',
  'Cannot send to yourself',
  'self transfers are rejected'
);

SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 2, 'earned', 'duplicate',
    '00000000-0000-0000-0000-000000009317'
  )->>'request_id',
  '00000000-0000-0000-0000-000000009317',
  'a replay key is accepted and returned'
);
SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 2, 'earned', 'duplicate',
    '00000000-0000-0000-0000-000000009317'
  )->>'transaction_id',
  (
    SELECT public.fcx_transfer_v2(
      '00000000-0000-0000-0000-000000009301',
      'receiver', false, 2, 'earned', 'duplicate',
      '00000000-0000-0000-0000-000000009317'
    )->>'transaction_id'
  ),
  'same replay key returns the original transaction'
);
SELECT is(
  (SELECT count(*) FROM public.fcx_transactions
   WHERE reference_id = '00000000-0000-0000-0000-000000009317'),
  1::bigint,
  'outbound replayed transfer creates one ledger row'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.fcx_transactions AS incoming
    JOIN public.fcx_transactions AS outgoing
      ON incoming.reference_id = outgoing.id::text
    WHERE outgoing.reference_id = '00000000-0000-0000-0000-000000009317'
      AND incoming.user_id = '00000000-0000-0000-0000-000000009302'
      AND incoming.type = 'transfer_in'
  ),
  1::bigint,
  'replayed transfer credits the recipient exactly once'
);
SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 1, 'five-argument overload'
  )->>'balance_type',
  'earned',
  'five-argument overload defaults to earned balance'
);
SELECT is(
  public.fcx_transfer_v2(
    '00000000-0000-0000-0000-000000009301',
    'receiver', false, 1, 'promotional', 'six-argument overload'
  )->>'balance_type',
  'promotional',
  'six-argument overload preserves promotional balance'
);
SELECT is(
  pg_get_function_result(
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)'::regprocedure
  ),
  'jsonb',
  'seven-argument RPC returns jsonb'
);
SELECT is(
  (
    SELECT array_to_string(proargnames, ',')
    FROM pg_proc
    WHERE oid = 'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)'::regprocedure
  ),
  'p_sender_id,p_recipient_identifier,p_is_telegram_id,p_amount,p_balance_type,p_note,p_request_id',
  'seven-argument RPC names match the Edge Function payload'
);
SELECT ok(
  has_function_privilege(
    'service_role',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ),
  'service role can execute the five-argument overload'
);
SELECT ok(
  has_function_privilege(
    'service_role',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text)',
    'EXECUTE'
  ),
  'service role can execute the six-argument overload'
);
SELECT ok(
  has_function_privilege(
    'service_role',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)',
    'EXECUTE'
  ),
  'service role can execute the seven-argument overload'
);
SELECT ok(
  NOT has_function_privilege(
    'authenticated',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ),
  'authenticated users cannot execute the five-argument overload'
);
SELECT ok(
  NOT has_function_privilege(
    'authenticated',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text)',
    'EXECUTE'
  ),
  'authenticated users cannot execute the six-argument overload'
);
SELECT ok(
  NOT has_function_privilege(
    'anon',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ),
  'anonymous users cannot execute the five-argument overload'
);
SELECT ok(
  NOT has_function_privilege(
    'anon',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text)',
    'EXECUTE'
  ),
  'anonymous users cannot execute the six-argument overload'
);
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT count(*) FROM private.fcx_transfer_requests
   WHERE sender_id = '00000000-0000-0000-0000-000000009301'
     AND request_id = '00000000-0000-0000-0000-000000009317'),
  1::bigint,
  'completed replay key is retained exactly once'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009302', true);
SELECT ok(
  NOT has_function_privilege(
    'authenticated',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)',
    'EXECUTE'
  ),
  'authenticated users cannot directly execute privileged transfer RPC overload'
);
SELECT ok(
  NOT has_function_privilege(
    'anon',
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)',
    'EXECUTE'
  ),
  'anonymous users cannot execute transfer RPC overload'
);
SELECT ok(
  has_function_privilege(
    'service_role',
    'public.fcx_transfer(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ) AND NOT has_function_privilege(
    'anon',
    'public.fcx_transfer(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ) AND NOT has_function_privilege(
    'authenticated',
    'public.fcx_transfer(uuid,text,boolean,numeric,text)',
    'EXECUTE'
  ),
  'legacy transfer remains available to the server but not direct client callers'
);

SELECT * FROM finish();
ROLLBACK;

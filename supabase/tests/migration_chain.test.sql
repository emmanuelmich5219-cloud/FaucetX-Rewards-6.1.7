BEGIN;

SELECT plan(15);

SELECT ok(to_regclass('public.profiles') IS NOT NULL, 'profile foundation exists');
SELECT ok(to_regclass('public.mining_sessions') IS NOT NULL, 'mining session foundation exists');
SELECT ok(to_regclass('public.swap_requests') IS NOT NULL, 'FaucetX Pay swap table exists');
SELECT ok(to_regclass('public.crypto_withdrawal_requests') IS NOT NULL, 'crypto withdrawals exist');
SELECT ok(to_regclass('public.task_sessions') IS NOT NULL, 'task session migration is applied');
SELECT ok(to_regclass('public.mining_boost_sessions') IS NOT NULL, 'mining boost schema is applied');
SELECT ok(to_regprocedure('public.verify_ad_view(uuid,text,text)') IS NOT NULL, 'two-ad RPC exists');
SELECT ok(
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ad_views'
      AND column_name = 'completion_event_ids'
  ),
  'ad event id ledger column exists'
);
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.payment_requests'::regclass),
  'payment requests enforce row-level security'
);
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.swap_requests'::regclass),
  'swap requests enforce row-level security'
);
SELECT ok(
  has_function_privilege(
    'authenticated', 'public.verify_ad_view(uuid,text,text)', 'EXECUTE'
  ),
  'authenticated users can call the mining verification RPC'
);
SELECT ok(
  NOT has_function_privilege(
    'anon', 'public.verify_ad_view(uuid,text,text)', 'EXECUTE'
  ),
  'anonymous users cannot call the mining verification RPC'
);
SELECT ok(
  has_function_privilege(
    'service_role', 'public.fcx_transfer_v2(uuid,text,boolean,numeric,text)', 'EXECUTE'
  ),
  'server-side five-argument transfer RPC is available to service role'
);
SELECT ok(
  NOT has_function_privilege(
    'authenticated', 'public.fcx_transfer_v2(uuid,text,boolean,numeric,text)', 'EXECUTE'
  ),
  'users cannot directly invoke the transfer RPC'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname IN ('public', 'private')
      AND NOT EXISTS (
        SELECT 1 FROM unnest(p.proconfig) AS cfg
        WHERE cfg = 'search_path=pg_catalog, public, private, auth, extensions, pg_temp'
      )
  ),
  'security-definer functions pin trusted schemas before pg_temp'
);

SELECT * FROM finish();
ROLLBACK;

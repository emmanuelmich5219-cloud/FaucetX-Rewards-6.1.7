BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_policy
    WHERE polrelid IN (
      'public.fcx_transactions'::regclass,
      'public.crypto_wallets'::regclass,
      'public.payment_requests'::regclass,
      'public.swap_requests'::regclass,
      'public.wallet_audit_logs'::regclass,
      'public.wallet_contacts'::regclass,
      'public.withdrawal_level_settings'::regclass,
      'public.withdrawal_success_events'::regclass
    )
      AND NOT (
        (polrelid = 'public.fcx_transactions'::regclass
          AND polname = 'fcx_transactions_select_own' AND polcmd = 'r')
        OR (polrelid = 'public.crypto_wallets'::regclass
          AND polname = 'crypto_wallets_select_own' AND polcmd = 'r')
        OR (polrelid = 'public.swap_requests'::regclass
          AND polname = 'swap_requests_select_own' AND polcmd = 'r')
        OR (polrelid = 'public.swap_requests'::regclass
          AND polname = 'select_admin_crypto_swaps' AND polcmd = 'r')
        OR (polrelid = 'public.payment_requests'::regclass
          AND polname = 'payment_requests_select_participant' AND polcmd = 'r')
        OR (polrelid = 'public.payment_requests'::regclass
          AND polname = 'payment_requests_insert_requester' AND polcmd = 'a')
        OR (polrelid = 'public.payment_requests'::regclass
          AND polname = 'payment_requests_pay_sender' AND polcmd = 'w')
        OR (polrelid = 'public.wallet_contacts'::regclass
          AND polname = 'wallet_contacts_manage_own' AND polcmd = '*')
      )
  ) THEN
    RAISE EXCEPTION
      'Unexpected existing wallet RLS policy found; inspect it before enabling RLS';
  END IF;
END;
$$;

ALTER TABLE public.fcx_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.swap_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_level_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_success_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.fcx_transactions,
  public.crypto_wallets,
  public.payment_requests,
  public.swap_requests,
  public.wallet_audit_logs,
  public.wallet_contacts,
  public.withdrawal_level_settings,
  public.withdrawal_success_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.fcx_transactions,
  public.crypto_wallets,
  public.swap_requests
TO authenticated;
GRANT SELECT, INSERT ON TABLE public.payment_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.wallet_contacts TO authenticated;
GRANT ALL ON TABLE
  public.fcx_transactions,
  public.crypto_wallets,
  public.payment_requests,
  public.swap_requests,
  public.wallet_audit_logs,
  public.wallet_contacts,
  public.withdrawal_level_settings,
  public.withdrawal_success_events
TO service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.fcx_transactions'::regclass
      AND polname = 'fcx_transactions_select_own'
  ) THEN
    EXECUTE 'ALTER POLICY fcx_transactions_select_own ON public.fcx_transactions
      TO authenticated USING (user_id = auth.uid())';
  ELSE
    EXECUTE 'CREATE POLICY fcx_transactions_select_own ON public.fcx_transactions
      FOR SELECT TO authenticated USING (user_id = auth.uid())';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.crypto_wallets'::regclass
      AND polname = 'crypto_wallets_select_own'
  ) THEN
    EXECUTE 'ALTER POLICY crypto_wallets_select_own ON public.crypto_wallets
      TO authenticated USING (user_id = auth.uid())';
  ELSE
    EXECUTE 'CREATE POLICY crypto_wallets_select_own ON public.crypto_wallets
      FOR SELECT TO authenticated USING (user_id = auth.uid())';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.swap_requests'::regclass
      AND polname = 'swap_requests_select_own'
  ) THEN
    EXECUTE 'ALTER POLICY swap_requests_select_own ON public.swap_requests
      TO authenticated USING (user_id = auth.uid())';
  ELSE
    EXECUTE 'CREATE POLICY swap_requests_select_own ON public.swap_requests
      FOR SELECT TO authenticated USING (user_id = auth.uid())';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.swap_requests'::regclass
      AND polname = 'select_admin_crypto_swaps'
  ) THEN
    EXECUTE 'ALTER POLICY select_admin_crypto_swaps ON public.swap_requests
      TO authenticated USING (EXISTS (
        SELECT 1
        FROM public.admin_users
        WHERE user_id = auth.uid()
          AND role IN (''admin'', ''super_admin'', ''moderator'', ''finance'')
      ))';
  ELSE
    EXECUTE 'CREATE POLICY select_admin_crypto_swaps ON public.swap_requests
      FOR SELECT TO authenticated USING (EXISTS (
        SELECT 1
        FROM public.admin_users
        WHERE user_id = auth.uid()
          AND role IN (''admin'', ''super_admin'', ''moderator'', ''finance'')
      ))';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.payment_requests'::regclass
      AND polname = 'payment_requests_select_participant'
  ) THEN
    EXECUTE 'ALTER POLICY payment_requests_select_participant ON public.payment_requests
      TO authenticated USING (requester_id = auth.uid() OR sender_id = auth.uid())';
  ELSE
    EXECUTE 'CREATE POLICY payment_requests_select_participant ON public.payment_requests
      FOR SELECT TO authenticated
      USING (requester_id = auth.uid() OR sender_id = auth.uid())';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.payment_requests'::regclass
      AND polname = 'payment_requests_insert_requester'
  ) THEN
    EXECUTE 'ALTER POLICY payment_requests_insert_requester ON public.payment_requests
      TO authenticated WITH CHECK (
        requester_id = auth.uid()
        AND status = ''pending''
        AND paid_at IS NULL
        AND sender_id IS NOT NULL
        AND sender_id <> requester_id
        AND amount > 0
      )';
  ELSE
    EXECUTE 'CREATE POLICY payment_requests_insert_requester ON public.payment_requests
      FOR INSERT TO authenticated WITH CHECK (
        requester_id = auth.uid()
        AND status = ''pending''
        AND paid_at IS NULL
        AND sender_id IS NOT NULL
        AND sender_id <> requester_id
        AND amount > 0
      )';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.payment_requests'::regclass
      AND polname = 'payment_requests_pay_sender'
  ) THEN
    EXECUTE 'DROP POLICY payment_requests_pay_sender ON public.payment_requests';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.wallet_contacts'::regclass
      AND polname = 'wallet_contacts_manage_own'
  ) THEN
    EXECUTE 'ALTER POLICY wallet_contacts_manage_own ON public.wallet_contacts
      TO authenticated USING (user_id = auth.uid())
      WITH CHECK (user_id = auth.uid())';
  ELSE
    EXECUTE 'CREATE POLICY wallet_contacts_manage_own ON public.wallet_contacts
      FOR ALL TO authenticated USING (user_id = auth.uid())
      WITH CHECK (user_id = auth.uid())';
  END IF;
END;
$$;

COMMIT;

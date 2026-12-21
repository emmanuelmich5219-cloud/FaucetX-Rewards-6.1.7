BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS telegram_stars_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS telegram_stars_per_usd numeric(12, 4),
  ADD COLUMN IF NOT EXISTS bot_telegram_stars_max_deposit_usd numeric(20, 2) NOT NULL DEFAULT 10000.00;

UPDATE public.platform_settings
SET bot_telegram_stars_max_deposit_usd = bot_telegram_stars_min_deposit_usd
WHERE bot_telegram_stars_max_deposit_usd < bot_telegram_stars_min_deposit_usd;

ALTER TABLE public.platform_settings
  DROP CONSTRAINT IF EXISTS platform_settings_telegram_stars_deposit_settings_check,
  ADD CONSTRAINT platform_settings_telegram_stars_deposit_settings_check
    CHECK (
      bot_telegram_stars_min_deposit_usd > 0
      AND bot_telegram_stars_max_deposit_usd >= bot_telegram_stars_min_deposit_usd
      AND bot_telegram_stars_max_deposit_usd <= 10000000
      AND (
        telegram_stars_per_usd IS NULL
        OR (telegram_stars_per_usd > 0 AND telegram_stars_per_usd <= 1000000)
      )
      AND (
        telegram_stars_enabled = false
        OR telegram_stars_per_usd IS NOT NULL
      )
    );

ALTER TABLE public.advertiser_deposits
  DROP CONSTRAINT IF EXISTS advertiser_deposits_payment_method_check,
  ADD CONSTRAINT advertiser_deposits_payment_method_check
    CHECK (payment_method IN ('crypto', 'card', 'faucetpay', 'telegram_stars'));

CREATE INDEX IF NOT EXISTS advertiser_deposits_telegram_stars_pending_idx
  ON public.advertiser_deposits(advertiser_id, created_at DESC)
  WHERE payment_method = 'telegram_stars' AND status = 'pending';

CREATE TABLE IF NOT EXISTS private.telegram_stars_deposit_sessions (
  telegram_id bigint PRIMARY KEY REFERENCES public.profiles(telegram_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'awaiting_amount' CHECK (status = 'awaiting_amount'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);

CREATE TABLE IF NOT EXISTS private.telegram_stars_deposit_orders (
  deposit_id uuid PRIMARY KEY REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  advertiser_id uuid NOT NULL REFERENCES public.advertisers(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deposit_id, advertiser_id, user_id, telegram_id)
);

CREATE TABLE IF NOT EXISTS private.telegram_stars_payment_invoices (
  deposit_id uuid PRIMARY KEY REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  payload text NOT NULL UNIQUE CHECK (length(payload) BETWEEN 1 AND 128),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  amount_usd numeric(20, 2) NOT NULL CHECK (amount_usd > 0),
  stars_per_usd numeric(12, 4) NOT NULL CHECK (stars_per_usd > 0),
  stars_amount bigint NOT NULL CHECK (stars_amount BETWEEN 1 AND 1000000000000),
  invoice_url text,
  state text NOT NULL DEFAULT 'creating'
    CHECK (state IN ('creating', 'ready', 'paid')),
  creation_lease_until timestamptz NOT NULL DEFAULT now() + interval '90 seconds',
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);

CREATE TABLE IF NOT EXISTS private.telegram_stars_payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deposit_id uuid NOT NULL UNIQUE REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  payload text NOT NULL UNIQUE REFERENCES private.telegram_stars_payment_invoices(payload) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  numeric_reference text NOT NULL CHECK (numeric_reference ~ '^[0-9]{10}$'),
  amount_usd numeric(20, 2) NOT NULL CHECK (amount_usd > 0),
  stars_amount bigint NOT NULL CHECK (stars_amount BETWEEN 1 AND 1000000000000),
  stars_per_usd numeric(12, 4) NOT NULL CHECK (stars_per_usd > 0),
  currency text NOT NULL CHECK (currency = 'XTR'),
  telegram_payment_charge_id text NOT NULL UNIQUE CHECK (length(telegram_payment_charge_id) BETWEEN 1 AND 128),
  provider_payment_charge_id text CHECK (
    provider_payment_charge_id IS NULL
    OR length(provider_payment_charge_id) BETWEEN 1 AND 128
  ),
  update_id bigint NOT NULL UNIQUE,
  payment_status text NOT NULL DEFAULT 'paid' CHECK (payment_status = 'paid'),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS telegram_stars_provider_charge_uidx
  ON private.telegram_stars_payment_transactions(provider_payment_charge_id)
  WHERE provider_payment_charge_id IS NOT NULL AND provider_payment_charge_id <> '';
CREATE INDEX IF NOT EXISTS telegram_stars_payment_transactions_user_idx
  ON private.telegram_stars_payment_transactions(user_id, created_at DESC);

ALTER TABLE private.telegram_stars_deposit_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.telegram_stars_deposit_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.telegram_stars_payment_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.telegram_stars_payment_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.telegram_stars_deposit_sessions,
  private.telegram_stars_deposit_orders,
  private.telegram_stars_payment_invoices,
  private.telegram_stars_payment_transactions
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.begin_telegram_stars_deposit(
  p_telegram_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_advertiser public.advertisers%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_invoice private.telegram_stars_payment_invoices%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_telegram_identity');
  END IF;
  SELECT id INTO v_user_id FROM public.profiles
  WHERE telegram_id = p_telegram_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'profile_not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = v_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_stars_deposit_orders AS stars_order
    ON stars_order.deposit_id = d.id
   AND stars_order.advertiser_id = d.advertiser_id
   AND stars_order.user_id = v_user_id
   AND stars_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'telegram_stars'
    AND d.status = 'pending'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF FOUND THEN
    SELECT * INTO v_invoice FROM private.telegram_stars_payment_invoices
    WHERE deposit_id = v_deposit.id;
    DELETE FROM private.telegram_stars_deposit_sessions
    WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id,
      'amount_usd', v_deposit.amount_usd,
      'numeric_reference', v_deposit.numeric_order_reference,
      'invoice_ready', FOUND AND v_invoice.state IN ('ready', 'paid')
    );
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.telegram_stars_enabled IS DISTINCT FROM true
     OR v_settings.telegram_stars_per_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  INSERT INTO private.telegram_stars_deposit_sessions(telegram_id, user_id, status)
  VALUES (p_telegram_id, v_user_id, 'awaiting_amount')
  ON CONFLICT (telegram_id) DO UPDATE
  SET user_id = EXCLUDED.user_id,
      status = 'awaiting_amount',
      created_at = now(),
      expires_at = now() + interval '30 minutes';
  RETURN jsonb_build_object(
    'success', true, 'code', 'amount_session_started',
    'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
    'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd,
    'stars_per_usd', v_settings.telegram_stars_per_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_stars_deposit_session(p_telegram_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_settings public.platform_settings%ROWTYPE;
  v_session private.telegram_stars_deposit_sessions%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_user_id FROM public.profiles WHERE telegram_id = p_telegram_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'profile_not_found'); END IF;
  SELECT * INTO v_session
  FROM private.telegram_stars_deposit_sessions
  WHERE telegram_id = p_telegram_id AND user_id = v_user_id
    AND status = 'awaiting_amount' AND expires_at > now();
  IF NOT FOUND THEN RETURN jsonb_build_object('success', true, 'awaiting_amount', false); END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.telegram_stars_enabled IS DISTINCT FROM true
     OR v_settings.telegram_stars_per_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  RETURN jsonb_build_object(
    'success', true, 'awaiting_amount', true,
    'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
    'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_telegram_stars_deposit_session(p_telegram_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  DELETE FROM private.telegram_stars_deposit_sessions
  WHERE telegram_id = p_telegram_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_telegram_stars_deposit(
  p_telegram_id bigint,
  p_amount_usd numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_advertiser public.advertisers%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
  v_session private.telegram_stars_deposit_sessions%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_telegram_identity');
  END IF;
  SELECT id INTO v_user_id FROM public.profiles WHERE telegram_id = p_telegram_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'profile_not_found'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  SELECT * INTO v_session FROM private.telegram_stars_deposit_sessions
  WHERE telegram_id = p_telegram_id AND user_id = v_user_id
    AND status = 'awaiting_amount' AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'amount_session_expired'); END IF;
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = v_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.telegram_stars_enabled IS DISTINCT FROM true
     OR v_settings.telegram_stars_per_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.bot_telegram_stars_min_deposit_usd
     OR p_amount_usd > v_settings.bot_telegram_stars_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
      'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd
    );
  END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_stars_deposit_orders AS stars_order
    ON stars_order.deposit_id = d.id AND stars_order.user_id = v_user_id
   AND stars_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'telegram_stars' AND d.status = 'pending'
  ORDER BY d.created_at DESC LIMIT 1 FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.telegram_stars_deposit_sessions WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd,
      'numeric_reference', v_deposit.numeric_order_reference
    );
  END IF;
  INSERT INTO public.advertiser_deposits(
    advertiser_id, amount_usd, payment_method, status, metadata
  )
  VALUES (
    v_advertiser.id, p_amount_usd, 'telegram_stars', 'pending',
    jsonb_build_object(
      'payment_provider', 'telegram_stars',
      'telegram_bot_deposit', true,
      'telegram_id', p_telegram_id,
      'source', 'telegram_bot_wallet',
      'created_at', now()
    )
  )
  RETURNING * INTO v_deposit;
  INSERT INTO private.telegram_stars_deposit_orders(deposit_id, advertiser_id, user_id, telegram_id)
  VALUES (v_deposit.id, v_advertiser.id, v_user_id, p_telegram_id);
  DELETE FROM private.telegram_stars_deposit_sessions WHERE telegram_id = p_telegram_id;
  RETURN jsonb_build_object(
    'success', true, 'code', 'created',
    'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restart_telegram_stars_deposit(
  p_telegram_id bigint,
  p_deposit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_advertiser public.advertisers%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_user_id FROM public.profiles WHERE telegram_id = p_telegram_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'profile_not_found'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = v_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_stars_deposit_orders AS stars_order
    ON stars_order.deposit_id = d.id AND stars_order.user_id = v_user_id
   AND stars_order.telegram_id = p_telegram_id
  WHERE d.id = p_deposit_id AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'telegram_stars'
  FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status = 'confirmed' THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_completed');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.telegram_stars_enabled IS DISTINCT FROM true
     OR v_settings.telegram_stars_per_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF v_deposit.status = 'pending' THEN
    UPDATE public.advertiser_deposits
    SET status = 'expired',
        metadata = COALESCE(metadata, '{}'::jsonb) ||
          jsonb_build_object(
            'telegram_stars_recovery_state', 'superseded',
            'telegram_stars_superseded_at', now()
          )
    WHERE id = v_deposit.id;
  END IF;
  INSERT INTO private.telegram_stars_deposit_sessions(telegram_id, user_id, status)
  VALUES (p_telegram_id, v_user_id, 'awaiting_amount')
  ON CONFLICT (telegram_id) DO UPDATE
  SET user_id = EXCLUDED.user_id, status = 'awaiting_amount',
      created_at = now(), expires_at = now() + interval '30 minutes';
  RETURN jsonb_build_object(
    'success', true, 'code', 'amount_session_started',
    'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
    'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_telegram_stars_deposit_order_owner(
  p_user_id uuid,
  p_deposit_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM private.telegram_stars_deposit_orders AS stars_order
    JOIN public.advertisers AS advertiser
      ON advertiser.id = stars_order.advertiser_id
     AND advertiser.user_id = stars_order.user_id
    JOIN public.advertiser_deposits AS d
      ON d.id = stars_order.deposit_id AND d.advertiser_id = stars_order.advertiser_id
    WHERE stars_order.user_id = p_user_id AND stars_order.deposit_id = p_deposit_id
      AND advertiser.status = 'active' AND d.payment_method = 'telegram_stars'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_stars_deposit_details(
  p_user_id uuid,
  p_deposit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_invoice private.telegram_stars_payment_invoices%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_stars_deposit_orders AS stars_order
    ON stars_order.deposit_id = d.id AND stars_order.user_id = p_user_id
  WHERE d.id = p_deposit_id AND d.payment_method = 'telegram_stars';
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  SELECT * INTO v_invoice FROM private.telegram_stars_payment_invoices
  WHERE deposit_id = v_deposit.id;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'settings_unavailable'); END IF;
  RETURN jsonb_build_object(
    'success', true,
    'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference,
    'status', v_deposit.status,
    'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
    'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd,
    'current_stars_per_usd', v_settings.telegram_stars_per_usd,
    'provider_enabled', v_settings.telegram_stars_enabled,
    'invoice_ready', v_invoice.deposit_id IS NOT NULL AND v_invoice.state IN ('ready', 'paid'),
    'invoice_url', v_invoice.invoice_url,
    'invoice_payload', v_invoice.payload,
    'invoice_amount_usd', v_invoice.amount_usd,
    'invoice_stars_per_usd', v_invoice.stars_per_usd,
    'invoice_stars_amount', v_invoice.stars_amount,
    'invoice_state', v_invoice.state,
    'created_at', v_deposit.created_at,
    'confirmed_at', v_deposit.confirmed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_telegram_stars_deposit_amount(
  p_user_id uuid,
  p_deposit_id uuid,
  p_amount_usd numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_advertiser public.advertisers%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = p_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_stars_deposit_orders AS stars_order
    ON stars_order.deposit_id = d.id AND stars_order.user_id = p_user_id
  WHERE d.id = p_deposit_id AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'telegram_stars'
  FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.telegram_stars_payment_invoices
    WHERE deposit_id = v_deposit.id
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_already_created');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.telegram_stars_enabled IS DISTINCT FROM true
     OR v_settings.telegram_stars_per_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.bot_telegram_stars_min_deposit_usd
     OR p_amount_usd > v_settings.bot_telegram_stars_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
      'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd
    );
  END IF;
  UPDATE public.advertiser_deposits SET amount_usd = p_amount_usd,
    metadata = COALESCE(metadata, '{}'::jsonb) ||
      jsonb_build_object('stars_amount_updated_at', now())
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object('success', true, 'amount_usd', p_amount_usd);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_telegram_stars_invoice(
  p_user_id uuid,
  p_deposit_id uuid,
  p_amount_usd numeric,
  p_payload text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_advertiser public.advertisers%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_invoice private.telegram_stars_payment_invoices%ROWTYPE;
  v_stars bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_payload IS NULL OR length(p_payload) NOT BETWEEN 1 AND 128 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_payload');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = p_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_stars_deposit_orders AS stars_order
    ON stars_order.deposit_id = d.id AND stars_order.user_id = p_user_id
  WHERE d.id = p_deposit_id AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'telegram_stars'
  FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  SELECT * INTO v_invoice FROM private.telegram_stars_payment_invoices
  WHERE deposit_id = v_deposit.id FOR UPDATE;
  IF FOUND THEN
    IF v_invoice.state IN ('ready', 'paid') AND v_invoice.invoice_url IS NOT NULL THEN
      RETURN jsonb_build_object(
        'success', true, 'code', 'existing',
        'invoice_url', v_invoice.invoice_url,
        'amount_usd', v_invoice.amount_usd,
        'stars_amount', v_invoice.stars_amount,
        'stars_per_usd', v_invoice.stars_per_usd,
        'payload', v_invoice.payload
      );
    END IF;
    IF v_invoice.creation_lease_until > now() THEN
      RETURN jsonb_build_object('success', false, 'code', 'invoice_in_progress');
    END IF;
    UPDATE private.telegram_stars_payment_invoices
    SET creation_lease_until = now() + interval '90 seconds'
    WHERE deposit_id = v_deposit.id
    RETURNING * INTO v_invoice;
    RETURN jsonb_build_object(
      'success', true, 'code', 'create',
      'payload', v_invoice.payload,
      'amount_usd', v_invoice.amount_usd,
      'stars_amount', v_invoice.stars_amount,
      'stars_per_usd', v_invoice.stars_per_usd,
      'numeric_reference', v_deposit.numeric_order_reference
    );
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.telegram_stars_enabled IS DISTINCT FROM true
     OR v_settings.telegram_stars_per_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.bot_telegram_stars_min_deposit_usd
     OR p_amount_usd > v_settings.bot_telegram_stars_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_telegram_stars_min_deposit_usd,
      'maximum_usd', v_settings.bot_telegram_stars_max_deposit_usd
    );
  END IF;
  v_stars := ceil(p_amount_usd * v_settings.telegram_stars_per_usd)::bigint;
  IF v_stars < 1 OR v_stars > 1000000000000 THEN
    RETURN jsonb_build_object('success', false, 'code', 'stars_amount_out_of_range');
  END IF;
  UPDATE public.advertiser_deposits SET amount_usd = p_amount_usd
  WHERE id = v_deposit.id;
  INSERT INTO private.telegram_stars_payment_invoices(
    deposit_id, payload, user_id, telegram_id, amount_usd,
    stars_per_usd, stars_amount, creation_lease_until
  )
  SELECT v_deposit.id, p_payload, p_user_id, stars_order.telegram_id,
         p_amount_usd, v_settings.telegram_stars_per_usd, v_stars,
         now() + interval '90 seconds'
  FROM private.telegram_stars_deposit_orders AS stars_order
  WHERE stars_order.deposit_id = v_deposit.id AND stars_order.user_id = p_user_id;
  RETURN jsonb_build_object(
    'success', true, 'code', 'create',
    'payload', p_payload,
    'amount_usd', p_amount_usd,
    'stars_amount', v_stars,
    'stars_per_usd', v_settings.telegram_stars_per_usd,
    'numeric_reference', v_deposit.numeric_order_reference
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_telegram_stars_invoice_creation(
  p_user_id uuid,
  p_deposit_id uuid,
  p_payload text,
  p_invoice_url text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_invoice private.telegram_stars_payment_invoices%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_invoice_url IS NULL OR p_invoice_url !~ '^https://t\.me/' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_invoice_url');
  END IF;
  UPDATE private.telegram_stars_payment_invoices AS invoice
  SET invoice_url = p_invoice_url,
      state = 'ready',
      creation_lease_until = now()
  WHERE invoice.deposit_id = p_deposit_id
    AND invoice.payload = p_payload
    AND invoice.user_id = p_user_id
    AND invoice.state = 'creating'
  RETURNING invoice.* INTO v_invoice;
  IF NOT FOUND THEN
    SELECT * INTO v_invoice
    FROM private.telegram_stars_payment_invoices AS invoice
    WHERE invoice.deposit_id = p_deposit_id AND invoice.payload = p_payload
      AND invoice.user_id = p_user_id;
    IF NOT FOUND OR v_invoice.invoice_url IS NULL THEN
      RETURN jsonb_build_object('success', false, 'code', 'invoice_not_found');
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'invoice_url', v_invoice.invoice_url,
    'amount_usd', v_invoice.amount_usd,
    'stars_amount', v_invoice.stars_amount,
    'stars_per_usd', v_invoice.stars_per_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_telegram_stars_invoice_creation(
  p_user_id uuid,
  p_deposit_id uuid,
  p_payload text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  UPDATE private.telegram_stars_payment_invoices AS invoice
  SET creation_lease_until = now()
  FROM private.telegram_stars_deposit_orders AS stars_order
  WHERE invoice.deposit_id = p_deposit_id AND invoice.payload = p_payload
    AND invoice.user_id = p_user_id AND invoice.state = 'creating'
    AND stars_order.deposit_id = invoice.deposit_id AND stars_order.user_id = p_user_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_telegram_stars_pre_checkout(
  p_payload text,
  p_telegram_id bigint,
  p_currency text,
  p_total_amount bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_invoice private.telegram_stars_payment_invoices%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_invoice FROM private.telegram_stars_payment_invoices
  WHERE payload = p_payload;
  IF NOT FOUND OR v_invoice.state <> 'ready' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_unavailable');
  END IF;
  SELECT * INTO v_deposit FROM public.advertiser_deposits
  WHERE id = v_invoice.deposit_id AND payment_method = 'telegram_stars';
  IF NOT FOUND OR v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private.telegram_stars_deposit_orders AS stars_order
    WHERE stars_order.deposit_id = v_deposit.id
      AND stars_order.advertiser_id = v_deposit.advertiser_id
      AND stars_order.user_id = v_invoice.user_id
      AND stars_order.telegram_id = v_invoice.telegram_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_owner_mismatch');
  END IF;
  IF v_invoice.telegram_id IS DISTINCT FROM p_telegram_id
     OR p_currency IS DISTINCT FROM 'XTR'
     OR v_invoice.stars_amount IS DISTINCT FROM p_total_amount
     OR v_invoice.amount_usd IS DISTINCT FROM v_deposit.amount_usd THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_details_mismatch');
  END IF;
  RETURN jsonb_build_object(
    'success', true, 'code', 'valid',
    'deposit_id', v_deposit.id,
    'numeric_reference', v_deposit.numeric_order_reference,
    'stars_amount', v_invoice.stars_amount
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_telegram_stars_deposit(
  p_payload text,
  p_telegram_id bigint,
  p_currency text,
  p_total_amount bigint,
  p_telegram_payment_charge_id text,
  p_provider_payment_charge_id text,
  p_update_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_invoice private.telegram_stars_payment_invoices%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_advertiser public.advertisers%ROWTYPE;
  v_existing private.telegram_stars_payment_transactions%ROWTYPE;
  v_new_balance numeric(20,4);
  v_paid_at timestamptz := now();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_payload IS NULL OR p_telegram_id IS NULL OR p_currency IS DISTINCT FROM 'XTR'
     OR p_total_amount IS NULL OR p_total_amount < 1
     OR p_telegram_payment_charge_id IS NULL
     OR length(p_telegram_payment_charge_id) NOT BETWEEN 1 AND 128
     OR (p_provider_payment_charge_id IS NOT NULL
         AND p_provider_payment_charge_id <> ''
         AND length(p_provider_payment_charge_id) NOT BETWEEN 1 AND 128)
     OR p_update_id IS NULL OR p_update_id < 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_payment');
  END IF;
  SELECT * INTO v_invoice FROM private.telegram_stars_payment_invoices
  WHERE payload = p_payload;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'invoice_unavailable'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_invoice.user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE id = (SELECT advertiser_id FROM public.advertiser_deposits WHERE id = v_invoice.deposit_id)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT * INTO v_invoice FROM private.telegram_stars_payment_invoices
  WHERE payload = p_payload FOR UPDATE;
  SELECT * INTO v_deposit FROM public.advertiser_deposits
  WHERE id = v_invoice.deposit_id AND payment_method = 'telegram_stars'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_advertiser.user_id IS DISTINCT FROM v_invoice.user_id OR NOT EXISTS (
    SELECT 1 FROM private.telegram_stars_deposit_orders AS stars_order
    WHERE stars_order.deposit_id = v_deposit.id
      AND stars_order.advertiser_id = v_deposit.advertiser_id
      AND stars_order.user_id = v_invoice.user_id
      AND stars_order.telegram_id = v_invoice.telegram_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_owner_mismatch');
  END IF;

  SELECT * INTO v_existing FROM private.telegram_stars_payment_transactions
  WHERE telegram_payment_charge_id = p_telegram_payment_charge_id;
  IF FOUND THEN
    IF v_existing.deposit_id = v_deposit.id THEN
      RETURN jsonb_build_object(
        'success', true, 'code', 'already_processed',
        'deposit_id', v_deposit.id
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'code', 'charge_id_already_used');
  END IF;
  IF v_invoice.state = 'paid' OR v_deposit.status = 'confirmed' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_already_paid');
  END IF;
  IF v_invoice.state <> 'ready'
     OR v_invoice.telegram_id IS DISTINCT FROM p_telegram_id
     OR v_invoice.stars_amount IS DISTINCT FROM p_total_amount
     OR v_invoice.amount_usd IS DISTINCT FROM v_deposit.amount_usd
     OR v_deposit.status NOT IN ('pending', 'expired') THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_details_mismatch');
  END IF;
  IF p_provider_payment_charge_id IS NOT NULL AND p_provider_payment_charge_id <> '' THEN
    SELECT * INTO v_existing FROM private.telegram_stars_payment_transactions
    WHERE provider_payment_charge_id = p_provider_payment_charge_id;
    IF FOUND THEN
      RETURN jsonb_build_object('success', false, 'code', 'provider_charge_id_already_used');
    END IF;
  END IF;
  INSERT INTO private.telegram_stars_payment_transactions(
    deposit_id, payload, user_id, telegram_id, numeric_reference, amount_usd,
    stars_amount, stars_per_usd, currency, telegram_payment_charge_id,
    provider_payment_charge_id, update_id, paid_at
  )
  VALUES (
    v_deposit.id, v_invoice.payload, v_invoice.user_id, v_invoice.telegram_id,
    v_deposit.numeric_order_reference, v_invoice.amount_usd, v_invoice.stars_amount,
    v_invoice.stars_per_usd, p_currency, p_telegram_payment_charge_id,
    NULLIF(p_provider_payment_charge_id, ''), p_update_id, v_paid_at
  )
  ON CONFLICT DO NOTHING
  RETURNING * INTO v_existing;
  IF NOT FOUND THEN
    SELECT * INTO v_existing FROM private.telegram_stars_payment_transactions
    WHERE telegram_payment_charge_id = p_telegram_payment_charge_id
       OR (provider_payment_charge_id = NULLIF(p_provider_payment_charge_id, ''))
       OR update_id = p_update_id
    LIMIT 1;
    IF FOUND AND v_existing.deposit_id = v_deposit.id THEN
      RETURN jsonb_build_object('success', true, 'code', 'already_processed', 'deposit_id', v_deposit.id);
    END IF;
    RETURN jsonb_build_object('success', false, 'code', 'payment_replay');
  END IF;

  UPDATE public.advertisers
  SET wallet_balance = ROUND(COALESCE(wallet_balance, 0) + v_invoice.amount_usd, 4),
      updated_at = v_paid_at
  WHERE id = v_deposit.advertiser_id
  RETURNING wallet_balance INTO v_new_balance;
  IF NOT FOUND THEN RAISE EXCEPTION 'Advertiser not found for Telegram Stars deposit'; END IF;
  UPDATE public.advertiser_deposits
  SET status = 'confirmed',
      confirmed_at = v_paid_at,
      pay_currency = 'XTR',
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'payment_provider', 'telegram_stars',
          'payment_status', 'paid',
          'telegram_stars_amount', v_invoice.stars_amount,
          'telegram_stars_per_usd', v_invoice.stars_per_usd,
          'telegram_stars_payload', v_invoice.payload,
          'telegram_payment_charge_id', p_telegram_payment_charge_id,
          'provider_payment_charge_id', NULLIF(p_provider_payment_charge_id, ''),
          'paid_at', v_paid_at
        )
  WHERE id = v_deposit.id;
  UPDATE private.telegram_stars_payment_invoices
  SET state = 'paid', paid_at = v_paid_at
  WHERE deposit_id = v_deposit.id;
  INSERT INTO private.telegram_crypto_deposit_notification_outbox(deposit_id, telegram_id, payload)
  VALUES (
    v_deposit.id,
    v_invoice.telegram_id,
    jsonb_build_object(
      'payment_provider', 'telegram_stars',
      'amount_usd', v_invoice.amount_usd,
      'order_id', v_deposit.id,
      'numeric_reference', v_deposit.numeric_order_reference,
      'stars_amount', v_invoice.stars_amount
    )
  )
  ON CONFLICT (deposit_id) DO NOTHING;
  RETURN jsonb_build_object(
    'success', true, 'code', 'settled',
    'deposit_id', v_deposit.id,
    'wallet_balance', v_new_balance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.begin_telegram_stars_deposit(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_stars_deposit_session(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_telegram_stars_deposit_session(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_telegram_stars_deposit(bigint, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restart_telegram_stars_deposit(bigint, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_telegram_stars_deposit_order_owner(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_stars_deposit_details(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_telegram_stars_deposit_amount(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_telegram_stars_invoice(uuid, uuid, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_telegram_stars_invoice_creation(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_telegram_stars_invoice_creation(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_telegram_stars_pre_checkout(text, bigint, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_telegram_stars_deposit(text, bigint, text, bigint, text, text, bigint) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.begin_telegram_stars_deposit(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_stars_deposit_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_telegram_stars_deposit_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_telegram_stars_deposit(bigint, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.restart_telegram_stars_deposit(bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.is_telegram_stars_deposit_order_owner(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_stars_deposit_details(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_telegram_stars_deposit_amount(uuid, uuid, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_telegram_stars_invoice(uuid, uuid, numeric, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_telegram_stars_invoice_creation(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_telegram_stars_invoice_creation(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_telegram_stars_pre_checkout(text, bigint, text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_telegram_stars_deposit(text, bigint, text, bigint, text, text, bigint) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

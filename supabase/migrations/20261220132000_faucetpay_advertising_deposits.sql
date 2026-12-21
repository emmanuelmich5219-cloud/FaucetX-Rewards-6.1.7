BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS faucetpay_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS faucetpay_merchant_username text,
  ADD COLUMN IF NOT EXISTS faucetpay_pricing_currency text NOT NULL DEFAULT 'USDT',
  ADD COLUMN IF NOT EXISTS bot_faucetpay_max_deposit_usd numeric(20, 2) NOT NULL DEFAULT 10000.00;

ALTER TABLE public.platform_settings
  DROP CONSTRAINT IF EXISTS platform_settings_faucetpay_pricing_currency_check,
  ADD CONSTRAINT platform_settings_faucetpay_pricing_currency_check
    CHECK (faucetpay_pricing_currency = 'USDT'),
  DROP CONSTRAINT IF EXISTS platform_settings_faucetpay_deposit_amounts_check,
  ADD CONSTRAINT platform_settings_faucetpay_deposit_amounts_check
    CHECK (
      bot_faucetpay_min_deposit_usd > 0
      AND bot_faucetpay_max_deposit_usd >= bot_faucetpay_min_deposit_usd
      AND bot_faucetpay_max_deposit_usd <= 10000000
    );

ALTER TABLE public.advertiser_deposits
  ADD COLUMN IF NOT EXISTS faucetpay_transaction_id text,
  ADD COLUMN IF NOT EXISTS faucetpay_verification_token_hash text,
  ADD COLUMN IF NOT EXISTS faucetpay_amount_paid numeric(20, 8),
  ADD COLUMN IF NOT EXISTS faucetpay_payment_currency text,
  ADD COLUMN IF NOT EXISTS faucetpay_payer_username text,
  ADD COLUMN IF NOT EXISTS faucetpay_verified_amount_usd numeric(20, 2);

ALTER TABLE public.advertiser_deposits
  DROP CONSTRAINT IF EXISTS advertiser_deposits_payment_method_check,
  ADD CONSTRAINT advertiser_deposits_payment_method_check
    CHECK (payment_method IN ('crypto', 'card', 'faucetpay'));

CREATE UNIQUE INDEX IF NOT EXISTS advertiser_deposits_faucetpay_transaction_id_uidx
  ON public.advertiser_deposits(faucetpay_transaction_id)
  WHERE faucetpay_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS advertiser_deposits_faucetpay_token_hash_uidx
  ON public.advertiser_deposits(faucetpay_verification_token_hash)
  WHERE faucetpay_verification_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS advertiser_deposits_faucetpay_pending_idx
  ON public.advertiser_deposits(advertiser_id, created_at DESC)
  WHERE payment_method = 'faucetpay' AND status = 'pending';

CREATE TABLE IF NOT EXISTS private.telegram_faucetpay_deposit_sessions (
  telegram_id bigint PRIMARY KEY REFERENCES public.profiles(telegram_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'awaiting_amount' CHECK (status = 'awaiting_amount'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);

CREATE TABLE IF NOT EXISTS private.telegram_faucetpay_deposit_orders (
  deposit_id uuid PRIMARY KEY REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  advertiser_id uuid NOT NULL REFERENCES public.advertisers(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deposit_id, advertiser_id, user_id, telegram_id)
);

CREATE TABLE IF NOT EXISTS private.faucetpay_checkout_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deposit_id uuid NOT NULL REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS faucetpay_checkout_sessions_deposit_idx
  ON private.faucetpay_checkout_sessions(deposit_id, expires_at DESC)
  WHERE used_at IS NULL;

ALTER TABLE private.telegram_faucetpay_deposit_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.telegram_faucetpay_deposit_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.faucetpay_checkout_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.telegram_faucetpay_deposit_sessions,
  private.telegram_faucetpay_deposit_orders,
  private.faucetpay_checkout_sessions
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.begin_telegram_faucetpay_deposit(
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
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_telegram_identity');
  END IF;
  SELECT id INTO v_user_id
  FROM public.profiles
  WHERE telegram_id = p_telegram_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'profile_not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  SELECT * INTO v_advertiser
  FROM public.advertisers
  WHERE user_id = v_user_id
  FOR UPDATE;
  IF NOT FOUND OR v_advertiser.status <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;

  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_faucetpay_deposit_orders AS fp_order
    ON fp_order.deposit_id = d.id
   AND fp_order.advertiser_id = d.advertiser_id
   AND fp_order.user_id = v_user_id
   AND fp_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'faucetpay'
    AND d.status = 'pending'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.telegram_faucetpay_deposit_sessions
    WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id,
      'amount_usd', v_deposit.amount_usd,
      'numeric_reference', v_deposit.numeric_order_reference
    );
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.faucetpay_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;

  INSERT INTO private.telegram_faucetpay_deposit_sessions(
    telegram_id, user_id, status, created_at, expires_at
  )
  VALUES (p_telegram_id, v_user_id, 'awaiting_amount', now(), now() + interval '30 minutes')
  ON CONFLICT (telegram_id) DO UPDATE
  SET user_id = EXCLUDED.user_id,
      status = EXCLUDED.status,
      created_at = EXCLUDED.created_at,
      expires_at = EXCLUDED.expires_at;
  RETURN jsonb_build_object(
    'success', true, 'code', 'amount_session_started',
    'minimum_usd', v_settings.bot_faucetpay_min_deposit_usd,
    'maximum_usd', v_settings.bot_faucetpay_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_telegram_faucetpay_deposit(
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
  v_session private.telegram_faucetpay_deposit_sessions%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_telegram_identity');
  END IF;
  SELECT id INTO v_user_id FROM public.profiles WHERE telegram_id = p_telegram_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'profile_not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  SELECT * INTO v_session
  FROM private.telegram_faucetpay_deposit_sessions
  WHERE telegram_id = p_telegram_id AND user_id = v_user_id
    AND status = 'awaiting_amount' AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'amount_session_expired');
  END IF;
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = v_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.faucetpay_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.bot_faucetpay_min_deposit_usd
     OR p_amount_usd > v_settings.bot_faucetpay_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_faucetpay_min_deposit_usd,
      'maximum_usd', v_settings.bot_faucetpay_max_deposit_usd
    );
  END IF;

  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_faucetpay_deposit_orders AS fp_order
    ON fp_order.deposit_id = d.id AND fp_order.user_id = v_user_id
   AND fp_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'faucetpay' AND d.status = 'pending'
  ORDER BY d.created_at DESC LIMIT 1 FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.telegram_faucetpay_deposit_sessions
    WHERE telegram_id = p_telegram_id AND user_id = v_user_id;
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
    v_advertiser.id, p_amount_usd, 'faucetpay', 'pending',
    jsonb_build_object(
      'payment_provider', 'faucetpay',
      'telegram_bot_deposit', true,
      'telegram_id', p_telegram_id,
      'source', 'telegram_bot_wallet',
      'pricing_currency', v_settings.faucetpay_pricing_currency,
      'expected_amount_usd', p_amount_usd,
      'created_at', now()
    )
  )
  RETURNING * INTO v_deposit;
  INSERT INTO private.telegram_faucetpay_deposit_orders(
    deposit_id, advertiser_id, user_id, telegram_id
  )
  VALUES (v_deposit.id, v_advertiser.id, v_user_id, p_telegram_id);
  DELETE FROM private.telegram_faucetpay_deposit_sessions
  WHERE telegram_id = p_telegram_id AND user_id = v_user_id;
  RETURN jsonb_build_object(
    'success', true, 'code', 'created',
    'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restart_telegram_faucetpay_deposit(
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
  v_settings public.platform_settings%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_user_id FROM public.profiles
  WHERE telegram_id = p_telegram_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'profile_not_found'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = v_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_faucetpay_deposit_orders AS fp_order
    ON fp_order.deposit_id = d.id AND fp_order.user_id = v_user_id
   AND fp_order.telegram_id = p_telegram_id
  WHERE d.id = p_deposit_id AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'faucetpay'
  FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status = 'confirmed' THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_completed');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.faucetpay_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF v_deposit.status = 'pending' THEN
    UPDATE public.advertiser_deposits
    SET status = 'expired',
        metadata = COALESCE(metadata, '{}'::jsonb) ||
          jsonb_build_object(
            'faucetpay_recovery_state', 'explicitly_expired',
            'faucetpay_recovery_expired_at', now(),
            'faucetpay_recovery_reason', 'user_requested_new_deposit'
          )
    WHERE id = v_deposit.id;
  END IF;
  INSERT INTO private.telegram_faucetpay_deposit_sessions(
    telegram_id, user_id, status, created_at, expires_at
  )
  VALUES (p_telegram_id, v_user_id, 'awaiting_amount', now(), now() + interval '30 minutes')
  ON CONFLICT (telegram_id) DO UPDATE
  SET user_id = EXCLUDED.user_id, status = EXCLUDED.status,
      created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at;
  RETURN jsonb_build_object(
    'success', true, 'code', 'amount_session_started',
    'minimum_usd', v_settings.bot_faucetpay_min_deposit_usd,
    'maximum_usd', v_settings.bot_faucetpay_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_faucetpay_deposit_session(
  p_telegram_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_session private.telegram_faucetpay_deposit_sessions%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_user_id FROM public.profiles WHERE telegram_id = p_telegram_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'profile_not_found');
  END IF;
  SELECT * INTO v_session
  FROM private.telegram_faucetpay_deposit_sessions
  WHERE telegram_id = p_telegram_id AND user_id = v_user_id
    AND status = 'awaiting_amount' AND expires_at > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'awaiting_amount', false);
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'settings_unavailable');
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'awaiting_amount', true,
    'minimum_usd', v_settings.bot_faucetpay_min_deposit_usd,
    'maximum_usd', v_settings.bot_faucetpay_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_telegram_faucetpay_deposit_session(
  p_telegram_id bigint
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
  DELETE FROM private.telegram_faucetpay_deposit_sessions
  WHERE telegram_id = p_telegram_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_telegram_faucetpay_deposit_order_owner(
  p_user_id uuid,
  p_deposit_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM private.telegram_faucetpay_deposit_orders AS fp_order
    JOIN public.advertiser_deposits AS d
      ON d.id = fp_order.deposit_id AND d.advertiser_id = fp_order.advertiser_id
    WHERE fp_order.user_id = p_user_id AND fp_order.deposit_id = p_deposit_id
      AND d.payment_method = 'faucetpay'
  );
$$;

CREATE OR REPLACE FUNCTION public.prepare_telegram_faucetpay_checkout(
  p_user_id uuid,
  p_deposit_id uuid,
  p_amount_usd numeric,
  p_token_hash text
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
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_checkout_token');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = p_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_faucetpay_deposit_orders AS fp_order
    ON fp_order.deposit_id = d.id AND fp_order.user_id = p_user_id
  WHERE d.id = p_deposit_id AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'faucetpay'
  FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF COALESCE(v_deposit.metadata, '{}'::jsonb) ? 'faucetpay_checkout_submitted_at' THEN
    RETURN jsonb_build_object('success', false, 'code', 'checkout_already_submitted');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.faucetpay_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.bot_faucetpay_min_deposit_usd
     OR p_amount_usd > v_settings.bot_faucetpay_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_faucetpay_min_deposit_usd,
      'maximum_usd', v_settings.bot_faucetpay_max_deposit_usd
    );
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.faucetpay_checkout_sessions
    WHERE deposit_id = v_deposit.id AND used_at IS NULL AND expires_at > now()
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'checkout_in_progress');
  END IF;
  UPDATE public.advertiser_deposits
  SET amount_usd = p_amount_usd,
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'expected_amount_usd', p_amount_usd,
          'pricing_currency', v_settings.faucetpay_pricing_currency,
          'faucetpay_checkout_prepared_at', now()
        )
  WHERE id = v_deposit.id;
  INSERT INTO private.faucetpay_checkout_sessions(deposit_id, token_hash)
  VALUES (v_deposit.id, p_token_hash);
  RETURN jsonb_build_object(
    'success', true, 'code', 'checkout_prepared',
    'deposit_id', v_deposit.id,
    'amount_usd', p_amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference,
    'merchant_username', v_settings.faucetpay_merchant_username,
    'pricing_currency', v_settings.faucetpay_pricing_currency
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_faucetpay_checkout_session(
  p_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_session private.faucetpay_checkout_sessions%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  UPDATE private.faucetpay_checkout_sessions
  SET used_at = now()
  WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > now()
  RETURNING * INTO v_session;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'checkout_session_unavailable');
  END IF;
  SELECT * INTO v_deposit FROM public.advertiser_deposits
  WHERE id = v_session.deposit_id AND payment_method = 'faucetpay'
  FOR UPDATE;
  IF NOT FOUND OR v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.faucetpay_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  UPDATE public.advertiser_deposits
  SET metadata = COALESCE(metadata, '{}'::jsonb) ||
      jsonb_build_object('faucetpay_checkout_submitted_at', now())
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object(
    'success', true,
    'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference,
    'merchant_username', v_settings.faucetpay_merchant_username,
    'pricing_currency', v_settings.faucetpay_pricing_currency
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_faucetpay_advertiser_deposit(
  p_deposit_id uuid,
  p_transaction_id text,
  p_verification_token_hash text,
  p_metadata jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_advertiser public.advertisers%ROWTYPE;
  v_new_balance numeric(20,4);
  v_telegram_id bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_transaction_id IS NULL OR length(p_transaction_id) NOT BETWEEN 1 AND 128
     OR p_verification_token_hash IS NULL
     OR p_verification_token_hash !~ '^[0-9a-f]{64}$'
     OR COALESCE(p_metadata->>'verification_result', '') <> 'verified' THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'verification_invalid');
  END IF;
  SELECT * INTO v_deposit FROM public.advertiser_deposits
  WHERE id = p_deposit_id;
  IF NOT FOUND OR v_deposit.payment_method <> 'faucetpay' THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_found');
  END IF;
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE id = v_deposit.advertiser_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'advertiser_not_found');
  END IF;
  SELECT * INTO v_deposit FROM public.advertiser_deposits
  WHERE id = p_deposit_id FOR UPDATE;
  IF NOT FOUND OR v_deposit.payment_method <> 'faucetpay' THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_found');
  END IF;
  IF v_deposit.status = 'confirmed' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_processed', true,
      'deposit_id', v_deposit.id,
      'status', 'confirmed'
    );
  END IF;
  IF v_deposit.status NOT IN ('pending', 'expired') THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_pending');
  END IF;
  IF p_metadata->>'numeric_reference' IS DISTINCT FROM v_deposit.numeric_order_reference
     OR p_metadata->>'transaction_id' IS DISTINCT FROM p_transaction_id
     OR p_metadata->>'pricing_currency' IS DISTINCT FROM 'USDT'
     OR p_metadata->>'merchant_username' IS NULL
     OR round((p_metadata->>'verified_amount_usd')::numeric, 2)
       IS DISTINCT FROM round(v_deposit.amount_usd, 2) THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'payment_details_mismatch');
  END IF;
  UPDATE public.advertisers
  SET wallet_balance = ROUND(COALESCE(wallet_balance, 0) + v_deposit.amount_usd, 4),
      updated_at = now()
  WHERE id = v_deposit.advertiser_id
  RETURNING wallet_balance INTO v_new_balance;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Advertiser % not found for FaucetPay deposit %',
      v_deposit.advertiser_id, v_deposit.id;
  END IF;
  SELECT fp_order.telegram_id INTO v_telegram_id
  FROM private.telegram_faucetpay_deposit_orders AS fp_order
  WHERE fp_order.deposit_id = v_deposit.id
    AND fp_order.advertiser_id = v_deposit.advertiser_id;
  UPDATE public.advertiser_deposits
  SET status = 'confirmed',
      confirmed_at = now(),
      faucetpay_transaction_id = p_transaction_id,
      faucetpay_verification_token_hash = p_verification_token_hash,
      faucetpay_amount_paid = (p_metadata->>'amount_paid')::numeric,
      faucetpay_payment_currency = p_metadata->>'payment_currency',
      faucetpay_payer_username = p_metadata->>'payer_username',
      faucetpay_verified_amount_usd = (p_metadata->>'verified_amount_usd')::numeric,
      pay_currency = COALESCE(p_metadata->>'payment_currency', 'USDT'),
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        COALESCE(p_metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'payment_provider', 'faucetpay',
          'payment_status', 'completed',
          'faucetpay_transaction_id', p_transaction_id,
          'faucetpay_token_hash', p_verification_token_hash,
          'pricing_currency', 'USDT',
          'verified_at', now()
        )
  WHERE id = v_deposit.id;
  IF v_telegram_id IS NOT NULL THEN
    INSERT INTO private.telegram_crypto_deposit_notification_outbox(
      deposit_id, telegram_id, payload
    )
    VALUES (
      v_deposit.id,
      v_telegram_id,
      jsonb_build_object(
        'amount_usd', v_deposit.amount_usd,
        'order_id', v_deposit.id,
        'numeric_reference', v_deposit.numeric_order_reference,
        'payment_provider', 'faucetpay'
      )
    )
    ON CONFLICT (deposit_id) DO NOTHING;
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'already_processed', false,
    'deposit_id', v_deposit.id,
    'status', 'confirmed',
    'wallet_balance', v_new_balance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.begin_telegram_faucetpay_deposit(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_telegram_faucetpay_deposit(bigint, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restart_telegram_faucetpay_deposit(bigint, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_faucetpay_deposit_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_telegram_faucetpay_deposit_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_telegram_faucetpay_deposit_order_owner(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prepare_telegram_faucetpay_checkout(uuid, uuid, numeric, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_faucetpay_checkout_session(text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_faucetpay_advertiser_deposit(uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.begin_telegram_faucetpay_deposit(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_telegram_faucetpay_deposit(bigint, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.restart_telegram_faucetpay_deposit(bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_faucetpay_deposit_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_telegram_faucetpay_deposit_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.is_telegram_faucetpay_deposit_order_owner(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.prepare_telegram_faucetpay_checkout(uuid, uuid, numeric, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_faucetpay_checkout_session(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_faucetpay_advertiser_deposit(uuid, text, text, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

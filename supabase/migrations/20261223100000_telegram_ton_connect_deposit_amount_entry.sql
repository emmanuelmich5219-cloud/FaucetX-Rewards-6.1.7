BEGIN;

CREATE TABLE IF NOT EXISTS private.ton_connect_deposit_amount_sessions (
  telegram_id bigint PRIMARY KEY REFERENCES public.profiles(telegram_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'awaiting_amount'
    CHECK (status IN ('awaiting_amount')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);

ALTER TABLE private.ton_connect_deposit_amount_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ton_connect_deposit_amount_sessions
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.prevent_ton_connect_quoted_deposit_amount_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, pg_temp
AS $$
BEGIN
  IF OLD.payment_method = 'ton_connect'
     AND NEW.amount_usd IS DISTINCT FROM OLD.amount_usd THEN
    RAISE EXCEPTION 'TON Connect deposit amount is immutable after order creation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.prevent_ton_connect_quoted_deposit_amount_change()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS prevent_ton_connect_quoted_deposit_amount_change
  ON public.advertiser_deposits;
CREATE TRIGGER prevent_ton_connect_quoted_deposit_amount_change
  BEFORE UPDATE OF amount_usd ON public.advertiser_deposits
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_ton_connect_quoted_deposit_amount_change();

DROP FUNCTION IF EXISTS public.begin_telegram_ton_connect_deposit(bigint);

CREATE OR REPLACE FUNCTION public.start_telegram_ton_connect_deposit_session(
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

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.ton_connect_enabled IS DISTINCT FROM true
     OR (v_settings.ton_usdt_enabled IS DISTINCT FROM true
         AND v_settings.ton_native_enabled IS DISTINCT FROM true)
     OR v_settings.ton_connect_treasury_address IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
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
  WHERE user_id = v_user_id AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;

  PERFORM public.expire_telegram_ton_connect_deposits();
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.ton_connect_deposit_orders AS orders
    ON orders.deposit_id = d.id
   AND orders.advertiser_id = d.advertiser_id
   AND orders.user_id = v_user_id
   AND orders.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'ton_connect'
    AND d.status = 'pending'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.ton_connect_deposit_amount_sessions
    WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id,
      'amount_usd', v_deposit.amount_usd,
      'numeric_reference', v_deposit.numeric_order_reference
    );
  END IF;

  INSERT INTO private.ton_connect_deposit_amount_sessions(
    telegram_id, user_id, status, created_at, expires_at
  )
  VALUES (
    p_telegram_id, v_user_id, 'awaiting_amount', now(), now() + interval '30 minutes'
  )
  ON CONFLICT (telegram_id) DO UPDATE
  SET user_id = EXCLUDED.user_id,
      status = EXCLUDED.status,
      created_at = EXCLUDED.created_at,
      expires_at = EXCLUDED.expires_at;
  RETURN jsonb_build_object(
    'success', true, 'code', 'amount_session_started',
    'minimum_usd', v_settings.ton_connect_min_deposit_usd,
    'maximum_usd', v_settings.ton_connect_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_ton_connect_deposit_session(
  p_telegram_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_user_id uuid;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_user_id
  FROM public.profiles
  WHERE telegram_id = p_telegram_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'profile_not_found');
  END IF;
  DELETE FROM private.ton_connect_deposit_amount_sessions
  WHERE telegram_id = p_telegram_id AND expires_at <= now();
  IF NOT EXISTS (
    SELECT 1
    FROM private.ton_connect_deposit_amount_sessions
    WHERE telegram_id = p_telegram_id
      AND user_id = v_user_id
      AND status = 'awaiting_amount'
      AND expires_at > now()
  ) THEN
    RETURN jsonb_build_object('success', true, 'awaiting_amount', false);
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.ton_connect_enabled IS DISTINCT FROM true
     OR (v_settings.ton_usdt_enabled IS DISTINCT FROM true
         AND v_settings.ton_native_enabled IS DISTINCT FROM true) THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'awaiting_amount', true,
    'minimum_usd', v_settings.ton_connect_min_deposit_usd,
    'maximum_usd', v_settings.ton_connect_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_telegram_ton_connect_deposit_session(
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
  DELETE FROM private.ton_connect_deposit_amount_sessions
  WHERE telegram_id = p_telegram_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_telegram_ton_connect_deposit(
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
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_session private.ton_connect_deposit_amount_sessions%ROWTYPE;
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
  WHERE user_id = v_user_id AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.ton_connect_enabled IS DISTINCT FROM true
     OR (v_settings.ton_usdt_enabled IS DISTINCT FROM true
         AND v_settings.ton_native_enabled IS DISTINCT FROM true)
     OR v_settings.ton_connect_treasury_address IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;

  SELECT * INTO v_session
  FROM private.ton_connect_deposit_amount_sessions
  WHERE telegram_id = p_telegram_id
    AND user_id = v_user_id
    AND status = 'awaiting_amount'
    AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'amount_session_expired');
  END IF;

  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.ton_connect_min_deposit_usd
     OR p_amount_usd > v_settings.ton_connect_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.ton_connect_min_deposit_usd,
      'maximum_usd', v_settings.ton_connect_max_deposit_usd
    );
  END IF;

  PERFORM public.expire_telegram_ton_connect_deposits();
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.ton_connect_deposit_orders AS orders
    ON orders.deposit_id = d.id
   AND orders.advertiser_id = d.advertiser_id
   AND orders.user_id = v_user_id
   AND orders.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'ton_connect'
    AND d.status = 'pending'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.ton_connect_deposit_amount_sessions
    WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id,
      'amount_usd', v_deposit.amount_usd,
      'numeric_reference', v_deposit.numeric_order_reference
    );
  END IF;

  INSERT INTO public.advertiser_deposits(
    advertiser_id, amount_usd, payment_method, status, metadata
  )
  VALUES (
    v_advertiser.id, p_amount_usd,
    'ton_connect', 'pending',
    jsonb_build_object(
      'payment_provider', 'ton_connect',
      'deposit_asset', null,
      'created_source', 'telegram_bot',
      'created_at', now()
    )
  )
  RETURNING * INTO v_deposit;
  INSERT INTO private.ton_connect_deposit_orders(
    deposit_id, advertiser_id, user_id, telegram_id
  )
  VALUES (v_deposit.id, v_advertiser.id, v_user_id, p_telegram_id);
  DELETE FROM private.ton_connect_deposit_amount_sessions
  WHERE telegram_id = p_telegram_id;
  RETURN jsonb_build_object(
    'success', true, 'code', 'created',
    'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_telegram_ton_connect_deposit_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_ton_connect_deposit_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_telegram_ton_connect_deposit_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_telegram_ton_connect_deposit(bigint, numeric)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.start_telegram_ton_connect_deposit_session(bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_ton_connect_deposit_session(bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_telegram_ton_connect_deposit_session(bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_telegram_ton_connect_deposit(bigint, numeric)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

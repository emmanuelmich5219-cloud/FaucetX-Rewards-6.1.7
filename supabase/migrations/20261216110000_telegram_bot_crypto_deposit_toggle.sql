pnBEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS bot_crypto_enabled boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.begin_telegram_crypto_deposit_amount_session(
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
  JOIN private.telegram_crypto_deposit_orders AS bot_order
    ON bot_order.deposit_id = d.id
   AND bot_order.advertiser_id = d.advertiser_id
   AND bot_order.user_id = v_user_id
   AND bot_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'crypto' AND d.status = 'pending'
  ORDER BY d.created_at DESC LIMIT 1 FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.telegram_crypto_deposit_sessions
    WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd,
      'payment_url', v_deposit.payment_url
    );
  END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND
     OR v_settings.bot_crypto_enabled IS DISTINCT FROM true
     OR v_settings.nowpayments_enabled IS DISTINCT FROM true THEN
    DELETE FROM private.telegram_crypto_deposit_sessions
    WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;

  INSERT INTO private.telegram_crypto_deposit_sessions(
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
    'minimum_usd', v_settings.bot_crypto_min_deposit_usd,
    'maximum_usd', v_settings.bot_crypto_max_deposit_usd
  );
END;
$$;

REVOKE ALL ON FUNCTION public.begin_telegram_crypto_deposit_amount_session(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_telegram_crypto_deposit_amount_session(bigint)
  TO service_role;

CREATE OR REPLACE FUNCTION public.create_telegram_crypto_deposit(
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

  IF NOT EXISTS (
    SELECT 1 FROM private.telegram_crypto_deposit_sessions
    WHERE telegram_id = p_telegram_id AND user_id = v_user_id
      AND status = 'awaiting_amount' AND expires_at > now()
    FOR UPDATE
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'amount_session_expired');
  END IF;

  SELECT * INTO v_advertiser
  FROM public.advertisers
  WHERE user_id = v_user_id
  FOR UPDATE;
  IF NOT FOUND OR v_advertiser.status <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND
     OR v_settings.bot_crypto_enabled IS DISTINCT FROM true
     OR v_settings.nowpayments_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd <= 0
     OR p_amount_usd < v_settings.bot_crypto_min_deposit_usd
     OR p_amount_usd > v_settings.bot_crypto_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_crypto_min_deposit_usd,
      'maximum_usd', v_settings.bot_crypto_max_deposit_usd
    );
  END IF;

  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_crypto_deposit_orders AS bot_order
    ON bot_order.deposit_id = d.id
   AND bot_order.advertiser_id = d.advertiser_id
   AND bot_order.user_id = v_user_id
   AND bot_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'crypto' AND d.status = 'pending'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF FOUND THEN
    DELETE FROM private.telegram_crypto_deposit_sessions
    WHERE telegram_id = p_telegram_id AND user_id = v_user_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd,
      'payment_url', v_deposit.payment_url,
      'invoice_id', v_deposit.nowpayments_invoice_id
    );
  END IF;

  INSERT INTO public.advertiser_deposits(
    advertiser_id, amount_usd, payment_method, status, metadata
  )
  VALUES (
    v_advertiser.id, p_amount_usd, 'crypto', 'pending',
    jsonb_build_object(
      'telegram_bot_deposit', true,
      'telegram_id', p_telegram_id,
      'source', 'telegram_bot_wallet'
    )
  )
  RETURNING * INTO v_deposit;

  INSERT INTO private.telegram_crypto_deposit_orders(
    deposit_id, advertiser_id, user_id, telegram_id
  )
  VALUES (v_deposit.id, v_advertiser.id, v_user_id, p_telegram_id);

  DELETE FROM private.telegram_crypto_deposit_sessions
  WHERE telegram_id = p_telegram_id AND user_id = v_user_id;

  RETURN jsonb_build_object(
    'success', true, 'code', 'created',
    'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd,
    'payment_url', null, 'invoice_id', null
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_telegram_crypto_deposit(bigint, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_telegram_crypto_deposit(bigint, numeric)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

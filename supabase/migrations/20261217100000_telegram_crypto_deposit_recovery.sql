BEGIN;

CREATE OR REPLACE FUNCTION public.mark_telegram_crypto_deposit_stale(
  p_user_id uuid,
  p_deposit_id uuid,
  p_provider_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_created_at timestamptz;
  v_checked_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_crypto_deposit_orders AS bot_order
    ON bot_order.deposit_id = d.id
   AND bot_order.user_id = p_user_id
  WHERE d.id = p_deposit_id
    AND d.payment_method = 'crypto'
  FOR UPDATE OF d;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found');
  END IF;
  IF v_deposit.status <> 'pending'
     OR v_deposit.payment_url IS NULL
     OR v_deposit.nowpayments_invoice_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_not_waiting');
  END IF;
  IF v_deposit.metadata->>'faucetx_recovery_state' = 'stale' THEN
    RETURN jsonb_build_object('success', true, 'code', 'stale');
  END IF;

  v_created_at := COALESCE(
    NULLIF(v_deposit.metadata->>'nowpayments_invoice_created_at', '')::timestamptz,
    v_deposit.created_at
  );
  IF v_deposit.nowpayments_id IS NULL THEN
    IF p_provider_status IS NOT NULL
       OR v_deposit.metadata->>'payment_status' IS NOT NULL
       OR v_created_at > now() - interval '72 hours' THEN
      RETURN jsonb_build_object('success', false, 'code', 'payment_status_unknown');
    END IF;
    UPDATE public.advertiser_deposits
    SET metadata = COALESCE(metadata, '{}'::jsonb) ||
      jsonb_build_object(
        'faucetx_recovery_state', 'stale',
        'faucetx_recovery_stale_at', now(),
        'faucetx_recovery_reason', 'invoice_without_payment_id_after_72_hours'
      )
    WHERE id = v_deposit.id;
    RETURN jsonb_build_object('success', true, 'code', 'stale');
  END IF;
  IF p_provider_status IS DISTINCT FROM 'waiting'
     OR v_deposit.metadata->>'payment_status' IS DISTINCT FROM 'waiting' THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_not_waiting');
  END IF;

  v_checked_at := NULLIF(v_deposit.metadata->>'nowpayments_status_checked_at', '')::timestamptz;
  IF v_created_at > now() - interval '72 hours'
     OR v_checked_at IS NULL
     OR v_checked_at < now() - interval '2 minutes' THEN
    RETURN jsonb_build_object('success', false, 'code', 'fresh_status_check_required');
  END IF;

  UPDATE public.advertiser_deposits
  SET metadata = COALESCE(metadata, '{}'::jsonb) ||
    jsonb_build_object(
      'faucetx_recovery_state', 'stale',
      'faucetx_recovery_stale_at', now(),
      'faucetx_recovery_reason', 'waiting_after_72_hours'
    )
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object('success', true, 'code', 'stale');
END;
$$;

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
    AND d.payment_method = 'crypto'
    AND d.status = 'pending'
    AND COALESCE(d.metadata->>'faucetx_recovery_state', '') <> 'stale'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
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
  v_existing_deposit_id uuid;
  v_supersedes_deposit_id uuid;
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

  SELECT d.id INTO v_existing_deposit_id
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_crypto_deposit_orders AS bot_order
    ON bot_order.deposit_id = d.id
   AND bot_order.advertiser_id = d.advertiser_id
   AND bot_order.user_id = v_user_id
   AND bot_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'crypto'
    AND d.status = 'pending'
    AND COALESCE(d.metadata->>'faucetx_recovery_state', '') <> 'stale'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF v_existing_deposit_id IS NOT NULL THEN
    DELETE FROM private.telegram_crypto_deposit_sessions
    WHERE telegram_id = p_telegram_id AND user_id = v_user_id;
    SELECT * INTO v_deposit FROM public.advertiser_deposits WHERE id = v_existing_deposit_id;
    RETURN jsonb_build_object(
      'success', true, 'code', 'pending_exists',
      'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd,
      'payment_url', v_deposit.payment_url,
      'invoice_id', v_deposit.nowpayments_invoice_id
    );
  END IF;

  SELECT d.id INTO v_supersedes_deposit_id
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_crypto_deposit_orders AS bot_order
    ON bot_order.deposit_id = d.id
   AND bot_order.user_id = v_user_id
   AND bot_order.telegram_id = p_telegram_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'crypto'
    AND d.status = 'pending'
    AND d.metadata->>'faucetx_recovery_state' = 'stale'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;

  INSERT INTO public.advertiser_deposits(
    advertiser_id, amount_usd, payment_method, status, metadata
  )
  VALUES (
    v_advertiser.id, p_amount_usd, 'crypto', 'pending',
    jsonb_strip_nulls(jsonb_build_object(
      'telegram_bot_deposit', true,
      'telegram_id', p_telegram_id,
      'source', 'telegram_bot_wallet',
      'faucetx_supersedes_deposit_id', v_supersedes_deposit_id
    ))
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

CREATE OR REPLACE FUNCTION public.claim_telegram_crypto_deposit_invoice(
  p_user_id uuid,
  p_deposit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_advertiser_id uuid;
  v_settings public.platform_settings%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_token uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_advertiser_id
  FROM public.advertisers WHERE user_id = p_user_id AND status = 'active';
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;

  SELECT * INTO v_deposit
  FROM public.advertiser_deposits
  WHERE id = p_deposit_id AND advertiser_id = v_advertiser_id
    AND payment_method = 'crypto'
    AND EXISTS (
      SELECT 1 FROM private.telegram_crypto_deposit_orders AS bot_order
      WHERE bot_order.deposit_id = p_deposit_id
        AND bot_order.advertiser_id = v_advertiser_id
        AND bot_order.user_id = p_user_id
    )
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF v_deposit.metadata->>'faucetx_recovery_state' = 'stale' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_stale');
  END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND
     OR v_deposit.amount_usd < v_settings.bot_crypto_min_deposit_usd
     OR v_deposit.amount_usd > v_settings.bot_crypto_max_deposit_usd
     OR round(v_deposit.amount_usd, 2) <> v_deposit.amount_usd THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_amount');
  END IF;
  IF v_deposit.payment_url IS NOT NULL AND v_deposit.nowpayments_invoice_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true, 'code', 'existing',
      'invoice_id', v_deposit.nowpayments_invoice_id,
      'invoice_url', v_deposit.payment_url,
      'amount_usd', v_deposit.amount_usd
    );
  END IF;
  IF COALESCE(v_deposit.metadata, '{}'::jsonb) ? 'invoice_creation_token' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_creation_in_progress');
  END IF;
  IF v_settings.nowpayments_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF v_deposit.nowpayments_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_already_started');
  END IF;

  v_token := gen_random_uuid();
  UPDATE public.advertiser_deposits
  SET metadata = COALESCE(metadata, '{}'::jsonb) ||
    jsonb_build_object(
      'invoice_creation_token', v_token,
      'invoice_creation_started_at', now()
    )
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object(
    'success', true, 'code', 'claimed', 'claim_token', v_token,
    'deposit_id', v_deposit.id, 'amount_usd', v_deposit.amount_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_telegram_crypto_deposit_invoice(
  p_user_id uuid,
  p_deposit_id uuid,
  p_claim_token uuid,
  p_invoice_id text,
  p_invoice_url text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_advertiser_id uuid;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_advertiser_id
  FROM public.advertisers WHERE user_id = p_user_id AND status = 'active';
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT * INTO v_deposit
  FROM public.advertiser_deposits
  WHERE id = p_deposit_id AND advertiser_id = v_advertiser_id
    AND payment_method = 'crypto'
    AND EXISTS (
      SELECT 1 FROM private.telegram_crypto_deposit_orders AS bot_order
      WHERE bot_order.deposit_id = p_deposit_id
        AND bot_order.advertiser_id = v_advertiser_id
        AND bot_order.user_id = p_user_id
    )
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status <> 'pending'
     OR v_deposit.metadata->>'faucetx_recovery_state' = 'stale'
     OR v_deposit.metadata->>'invoice_creation_token' IS DISTINCT FROM p_claim_token::text THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_claim_lost');
  END IF;
  IF p_invoice_id IS NULL OR length(p_invoice_id) NOT BETWEEN 1 AND 128
     OR p_invoice_url IS NULL OR length(p_invoice_url) NOT BETWEEN 1 AND 2048 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_invoice_response');
  END IF;

  UPDATE public.advertiser_deposits
  SET nowpayments_invoice_id = p_invoice_id,
      payment_url = p_invoice_url,
      metadata = (COALESCE(metadata, '{}'::jsonb) - 'invoice_creation_token' - 'invoice_creation_started_at') ||
        jsonb_build_object(
          'nowpayments_invoice_id', p_invoice_id,
          'nowpayments_invoice_created_at', now(),
          'nowpayments_expected_amount_usd', v_deposit.amount_usd,
          'nowpayments_expected_currency', 'usd'
        )
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object('success', true, 'code', 'created');
END;
$$;

REVOKE ALL ON FUNCTION public.mark_telegram_crypto_deposit_stale(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_telegram_crypto_deposit_stale(uuid, uuid, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.begin_telegram_crypto_deposit_amount_session(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_telegram_crypto_deposit_amount_session(bigint)
  TO service_role;
REVOKE ALL ON FUNCTION public.create_telegram_crypto_deposit(bigint, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_telegram_crypto_deposit(bigint, numeric)
  TO service_role;
REVOKE ALL ON FUNCTION public.claim_telegram_crypto_deposit_invoice(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_telegram_crypto_deposit_invoice(uuid, uuid)
  TO service_role;
REVOKE ALL ON FUNCTION public.complete_telegram_crypto_deposit_invoice(uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_telegram_crypto_deposit_invoice(uuid, uuid, uuid, text, text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

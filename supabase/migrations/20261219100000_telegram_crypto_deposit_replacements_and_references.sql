BEGIN;

ALTER TABLE public.advertiser_deposits
  ADD COLUMN IF NOT EXISTS numeric_order_reference text;

CREATE UNIQUE INDEX IF NOT EXISTS advertiser_deposits_numeric_order_reference_unique
  ON public.advertiser_deposits(numeric_order_reference)
  WHERE numeric_order_reference IS NOT NULL;

CREATE OR REPLACE FUNCTION private.assign_advertiser_deposit_numeric_reference()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, extensions, pg_temp
AS $$
DECLARE
  v_bytes bytea;
  v_number bigint;
  v_reference text;
  v_index integer;
BEGIN
  IF NEW.numeric_order_reference IS NOT NULL THEN
    RETURN NEW;
  END IF;

  LOOP
    v_bytes := extensions.gen_random_bytes(5);
    v_number := 0;
    FOR v_index IN 0..4 LOOP
      v_number := v_number * 256 + get_byte(v_bytes, v_index);
    END LOOP;
    v_reference := lpad((v_number % 10000000000)::text, 10, '0');
    PERFORM pg_advisory_xact_lock(hashtextextended(v_reference, 0));
    EXIT WHEN NOT EXISTS (
      SELECT 1
      FROM public.advertiser_deposits AS d
      WHERE d.numeric_order_reference = v_reference
    );
  END LOOP;

  NEW.numeric_order_reference := v_reference;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS assign_advertiser_deposit_numeric_reference
  ON public.advertiser_deposits;
CREATE TRIGGER assign_advertiser_deposit_numeric_reference
  BEFORE INSERT OR UPDATE OF numeric_order_reference
  ON public.advertiser_deposits
  FOR EACH ROW
  WHEN (NEW.numeric_order_reference IS NULL)
  EXECUTE FUNCTION private.assign_advertiser_deposit_numeric_reference();

UPDATE public.advertiser_deposits
SET numeric_order_reference = NULL
WHERE numeric_order_reference IS NULL;

ALTER TABLE public.advertiser_deposits
  ADD CONSTRAINT advertiser_deposits_numeric_order_reference_format
  CHECK (numeric_order_reference ~ '^[0-9]{8,10}$') NOT VALID;
ALTER TABLE public.advertiser_deposits
  VALIDATE CONSTRAINT advertiser_deposits_numeric_order_reference_format;

REVOKE ALL ON FUNCTION private.assign_advertiser_deposit_numeric_reference()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.replace_telegram_crypto_deposit(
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
  v_previous public.advertiser_deposits%ROWTYPE;
  v_replacement public.advertiser_deposits%ROWTYPE;
  v_telegram_id bigint;
  v_existing_replacement_id uuid;
  v_recovery_state text;
  v_provider_status text;
  v_invoice_created_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_advertiser
  FROM public.advertisers
  WHERE user_id = p_user_id AND status = 'active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  SELECT d.* INTO v_previous
  FROM public.advertiser_deposits AS d
  JOIN private.telegram_crypto_deposit_orders AS bot_order
    ON bot_order.deposit_id = d.id
   AND bot_order.advertiser_id = d.advertiser_id
   AND bot_order.user_id = p_user_id
  WHERE d.id = p_deposit_id
    AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'crypto'
  FOR UPDATE OF d;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found');
  END IF;

  SELECT bot_order.telegram_id INTO v_telegram_id
  FROM private.telegram_crypto_deposit_orders AS bot_order
  WHERE bot_order.deposit_id = v_previous.id
    AND bot_order.user_id = p_user_id;

  v_recovery_state := v_previous.metadata->>'faucetx_recovery_state';
  v_provider_status := v_previous.metadata->>'payment_status';
  IF v_previous.metadata->>'faucetx_superseded_by_deposit_id' IS NOT NULL THEN
    v_existing_replacement_id :=
      (v_previous.metadata->>'faucetx_superseded_by_deposit_id')::uuid;
    SELECT * INTO v_replacement
    FROM public.advertiser_deposits
    WHERE id = v_existing_replacement_id
      AND advertiser_id = v_advertiser.id
      AND payment_method = 'crypto';
    IF FOUND AND v_replacement.amount_usd = p_amount_usd THEN
      RETURN jsonb_build_object(
        'success', true, 'code', 'existing_replacement',
        'deposit_id', v_replacement.id,
        'amount_usd', v_replacement.amount_usd,
        'numeric_reference', v_replacement.numeric_order_reference
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'code', 'deposit_already_replaced');
  END IF;

  IF v_previous.status IN ('confirmed', 'refunded') THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_replaceable');
  END IF;
  IF v_previous.status = 'pending'
     AND v_provider_status IN ('confirming', 'confirmed', 'partially_paid', 'sending', 'finished') THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_processing');
  END IF;
  IF v_previous.status = 'pending'
     AND v_provider_status IS NOT NULL
     AND v_provider_status <> 'waiting'
     AND v_provider_status NOT IN ('failed', 'expired', 'refunded') THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_status_unknown');
  END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
     OR p_amount_usd < v_settings.bot_crypto_min_deposit_usd
     OR p_amount_usd > v_settings.bot_crypto_max_deposit_usd
     OR round(p_amount_usd, 2) <> p_amount_usd THEN
    RETURN jsonb_build_object(
      'success', false, 'code', 'invalid_amount',
      'minimum_usd', v_settings.bot_crypto_min_deposit_usd,
      'maximum_usd', v_settings.bot_crypto_max_deposit_usd
    );
  END IF;
  IF v_settings.nowpayments_enabled IS DISTINCT FROM true
     OR v_settings.bot_crypto_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;

  IF v_previous.status = 'pending' THEN
    v_invoice_created_at := COALESCE(
      NULLIF(v_previous.metadata->>'nowpayments_invoice_created_at', '')::timestamptz,
      v_previous.created_at
    );
    IF v_previous.payment_url IS NOT NULL
       AND v_invoice_created_at <= now() - interval '72 hours'
       AND v_recovery_state IS DISTINCT FROM 'stale' THEN
      RETURN jsonb_build_object('success', false, 'code', 'fresh_status_check_required');
    END IF;
    UPDATE public.advertiser_deposits
    SET metadata = COALESCE(metadata, '{}'::jsonb) ||
      jsonb_build_object(
        'faucetx_recovery_state', 'stale',
        'faucetx_recovery_stale_at', now(),
        'faucetx_recovery_reason', 'superseded_by_replacement'
      )
    WHERE id = v_previous.id;
  END IF;

  INSERT INTO public.advertiser_deposits(
    advertiser_id, amount_usd, payment_method, status, metadata
  )
  VALUES (
    v_advertiser.id, p_amount_usd, 'crypto', 'pending',
    jsonb_build_object(
      'telegram_bot_deposit', true,
      'telegram_id', v_telegram_id,
      'source', 'telegram_bot_wallet',
      'faucetx_supersedes_deposit_id', v_previous.id
    )
  )
  RETURNING * INTO v_replacement;

  INSERT INTO private.telegram_crypto_deposit_orders(
    deposit_id, advertiser_id, user_id, telegram_id
  )
  VALUES (v_replacement.id, v_advertiser.id, p_user_id, v_telegram_id);

  UPDATE public.advertiser_deposits
  SET metadata = COALESCE(metadata, '{}'::jsonb) ||
    jsonb_build_object('faucetx_superseded_by_deposit_id', v_replacement.id)
  WHERE id = v_previous.id;

  RETURN jsonb_build_object(
    'success', true, 'code', 'replacement_created',
    'deposit_id', v_replacement.id,
    'amount_usd', v_replacement.amount_usd,
    'numeric_reference', v_replacement.numeric_order_reference
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.credit_advertiser_deposit(
  p_deposit_id uuid,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_new_balance numeric(20,4);
  v_telegram_id bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_deposit
  FROM public.advertiser_deposits
  WHERE id = p_deposit_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_found', 'error', 'Deposit not found');
  END IF;
  IF v_deposit.status = 'confirmed' THEN
    RETURN jsonb_build_object('success', true, 'already_processed', true, 'deposit_id', v_deposit.id, 'status', v_deposit.status);
  END IF;
  IF v_deposit.status <> 'pending'
     AND NOT (v_deposit.payment_method = 'crypto' AND v_deposit.status IN ('expired', 'failed')) THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_pending', 'error', 'Deposit is no longer pending', 'deposit_id', v_deposit.id, 'status', v_deposit.status);
  END IF;
  IF COALESCE(p_metadata->>'payment_status', '') <> 'finished' THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'payment_not_finished', 'error', 'Payment is not verified as finished', 'deposit_id', v_deposit.id);
  END IF;

  UPDATE public.advertisers
  SET wallet_balance = ROUND(COALESCE(wallet_balance, 0) + v_deposit.amount_usd, 4),
      updated_at = now()
  WHERE id = v_deposit.advertiser_id
  RETURNING wallet_balance INTO v_new_balance;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Advertiser % not found for deposit %', v_deposit.advertiser_id, v_deposit.id;
  END IF;

  SELECT bot_order.telegram_id INTO v_telegram_id
  FROM private.telegram_crypto_deposit_orders AS bot_order
  WHERE bot_order.deposit_id = v_deposit.id
    AND bot_order.advertiser_id = v_deposit.advertiser_id;

  UPDATE public.advertiser_deposits
  SET status = 'confirmed',
      confirmed_at = now(),
      nowpayments_id = COALESCE(nowpayments_id, p_metadata->>'payment_id'),
      pay_currency = COALESCE(pay_currency, p_metadata->>'pay_currency'),
      metadata = COALESCE(v_deposit.metadata, '{}'::jsonb) ||
        COALESCE(p_metadata, '{}'::jsonb) ||
        jsonb_build_object('numeric_reference', COALESCE(v_deposit.numeric_order_reference, v_deposit.id::text))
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
        'numeric_reference', COALESCE(v_deposit.numeric_order_reference, v_deposit.id::text),
        'pay_currency', p_metadata->>'pay_currency',
        'payin_hash', COALESCE(p_metadata->>'payin_hash', p_metadata->>'payment_hash'),
        'payment_status', p_metadata->>'payment_status'
      )
    )
    ON CONFLICT (deposit_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'already_processed', false, 'deposit_id', v_deposit.id,
    'status', 'confirmed', 'wallet_balance', v_new_balance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.replace_telegram_crypto_deposit(uuid, uuid, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_telegram_crypto_deposit(uuid, uuid, numeric)
  TO service_role;
REVOKE ALL ON FUNCTION public.credit_advertiser_deposit(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_advertiser_deposit(uuid, jsonb)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

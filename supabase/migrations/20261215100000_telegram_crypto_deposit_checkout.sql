BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS bot_crypto_min_deposit_usd numeric(20, 2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS bot_crypto_max_deposit_usd numeric(20, 2) NOT NULL DEFAULT 10000.00,
  ADD COLUMN IF NOT EXISTS bot_faucetpay_min_deposit_usd numeric(20, 2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS bot_card_min_deposit_usd numeric(20, 2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS bot_telegram_stars_min_deposit_usd numeric(20, 2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS bot_ton_connect_min_deposit_usd numeric(20, 2) NOT NULL DEFAULT 1.00;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'platform_settings_bot_deposit_amounts_check'
      AND conrelid = 'public.platform_settings'::regclass
  ) THEN
    ALTER TABLE public.platform_settings
      ADD CONSTRAINT platform_settings_bot_deposit_amounts_check CHECK (
        bot_crypto_min_deposit_usd > 0
        AND bot_crypto_max_deposit_usd >= bot_crypto_min_deposit_usd
        AND bot_faucetpay_min_deposit_usd > 0
        AND bot_card_min_deposit_usd > 0
        AND bot_telegram_stars_min_deposit_usd > 0
        AND bot_ton_connect_min_deposit_usd > 0
      );
  END IF;
END;
$$;

ALTER TABLE public.advertiser_deposits
  ADD COLUMN IF NOT EXISTS nowpayments_invoice_id text;

CREATE UNIQUE INDEX IF NOT EXISTS advertiser_deposits_nowpayments_invoice_id_unique
  ON public.advertiser_deposits(nowpayments_invoice_id)
  WHERE nowpayments_invoice_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS private.telegram_crypto_deposit_sessions (
  telegram_id bigint PRIMARY KEY REFERENCES public.profiles(telegram_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'awaiting_amount'
    CHECK (status IN ('awaiting_amount')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);

ALTER TABLE private.telegram_crypto_deposit_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.telegram_crypto_deposit_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON private.telegram_crypto_deposit_sessions TO service_role;

CREATE TABLE IF NOT EXISTS private.telegram_crypto_deposit_orders (
  deposit_id uuid PRIMARY KEY REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  advertiser_id uuid NOT NULL REFERENCES public.advertisers(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deposit_id, advertiser_id, user_id, telegram_id)
);

ALTER TABLE private.telegram_crypto_deposit_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.telegram_crypto_deposit_orders FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS private.telegram_crypto_deposit_notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deposit_id uuid NOT NULL UNIQUE REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'delivered', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS telegram_crypto_deposit_notification_ready_idx
  ON private.telegram_crypto_deposit_notification_outbox(status, next_attempt_at, created_at)
  WHERE status IN ('pending', 'processing');
ALTER TABLE private.telegram_crypto_deposit_notification_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.telegram_crypto_deposit_notification_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON private.telegram_crypto_deposit_notification_outbox TO service_role;

CREATE OR REPLACE FUNCTION public.is_telegram_crypto_deposit_order_owner(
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
    SELECT 1
    FROM private.telegram_crypto_deposit_orders AS bot_order
    JOIN public.advertisers AS advertiser
      ON advertiser.id = bot_order.advertiser_id
    WHERE bot_order.deposit_id = p_deposit_id
      AND bot_order.user_id = p_user_id
      AND advertiser.user_id = p_user_id
      AND advertiser.status = 'active'
  );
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
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.nowpayments_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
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

CREATE OR REPLACE FUNCTION public.cancel_telegram_crypto_deposit_amount_session(
  p_telegram_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  DELETE FROM private.telegram_crypto_deposit_sessions
  WHERE telegram_id = p_telegram_id AND expires_at > now();
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_crypto_deposit_amount_session(
  p_telegram_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_session private.telegram_crypto_deposit_sessions%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_session
  FROM private.telegram_crypto_deposit_sessions
  WHERE telegram_id = p_telegram_id
  FOR UPDATE;
  IF NOT FOUND OR v_session.expires_at <= now() THEN
    DELETE FROM private.telegram_crypto_deposit_sessions
    WHERE telegram_id = p_telegram_id AND expires_at <= now();
    RETURN jsonb_build_object('success', true, 'awaiting_amount', false);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_session.user_id AND telegram_id = p_telegram_id
  ) THEN
    DELETE FROM private.telegram_crypto_deposit_sessions WHERE telegram_id = p_telegram_id;
    RETURN jsonb_build_object('success', true, 'awaiting_amount', false);
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'settings_unavailable');
  END IF;
  RETURN jsonb_build_object(
    'success', true, 'awaiting_amount', true,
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
  IF NOT FOUND OR v_settings.nowpayments_enabled IS DISTINCT FROM true THEN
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

CREATE OR REPLACE FUNCTION public.abandon_telegram_crypto_deposit(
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
  v_advertiser_id uuid;
  v_deposit public.advertiser_deposits%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_user_id
  FROM public.profiles WHERE telegram_id = p_telegram_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'profile_not_found');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  SELECT id INTO v_advertiser_id
  FROM public.advertisers
  WHERE user_id = v_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable');
  END IF;

  SELECT * INTO v_deposit
  FROM public.advertiser_deposits
  WHERE id = p_deposit_id AND advertiser_id = v_advertiser_id
    AND payment_method = 'crypto'
    AND EXISTS (
      SELECT 1 FROM private.telegram_crypto_deposit_orders AS bot_order
      WHERE bot_order.deposit_id = p_deposit_id
        AND bot_order.advertiser_id = v_advertiser_id
        AND bot_order.user_id = v_user_id
        AND bot_order.telegram_id = p_telegram_id
    )
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found');
  END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF v_deposit.payment_url IS NOT NULL
     OR v_deposit.nowpayments_invoice_id IS NOT NULL
     OR v_deposit.nowpayments_id IS NOT NULL
     OR COALESCE(v_deposit.metadata, '{}'::jsonb) ? 'invoice_creation_token' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_already_started');
  END IF;

  UPDATE public.advertiser_deposits
  SET status = 'expired',
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object('telegram_bot_abandoned_at', now())
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object('success', true, 'code', 'abandoned');
END;
$$;

CREATE OR REPLACE FUNCTION public.update_telegram_crypto_deposit_amount(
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
  v_advertiser_id uuid;
  v_settings public.platform_settings%ROWTYPE;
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
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF v_deposit.payment_url IS NOT NULL OR v_deposit.nowpayments_invoice_id IS NOT NULL
     OR v_deposit.nowpayments_id IS NOT NULL
     OR COALESCE(v_deposit.metadata, '{}'::jsonb) ? 'invoice_creation_token' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invoice_already_started');
  END IF;

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR p_amount_usd IS NULL OR p_amount_usd::text = 'NaN'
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

  UPDATE public.advertiser_deposits
  SET amount_usd = p_amount_usd
  WHERE id = v_deposit.id
  RETURNING * INTO v_deposit;
  RETURN jsonb_build_object(
    'success', true, 'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd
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
        jsonb_build_object('nowpayments_invoice_id', p_invoice_id)
  WHERE id = v_deposit.id;
  RETURN jsonb_build_object('success', true, 'code', 'created');
END;
$$;

CREATE OR REPLACE FUNCTION public.release_telegram_crypto_deposit_invoice_claim(
  p_user_id uuid,
  p_deposit_id uuid,
  p_claim_token uuid,
  p_error_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_advertiser_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_advertiser_id
  FROM public.advertisers WHERE user_id = p_user_id AND status = 'active';
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;

  UPDATE public.advertiser_deposits
  SET metadata = (COALESCE(metadata, '{}'::jsonb) - 'invoice_creation_token' - 'invoice_creation_started_at') ||
    jsonb_build_object('invoice_creation_error_code', left(COALESCE(p_error_code, 'provider_error'), 64))
  WHERE id = p_deposit_id AND advertiser_id = v_advertiser_id
    AND payment_method = 'crypto' AND status = 'pending'
    AND EXISTS (
      SELECT 1 FROM private.telegram_crypto_deposit_orders AS bot_order
      WHERE bot_order.deposit_id = p_deposit_id
        AND bot_order.advertiser_id = v_advertiser_id
        AND bot_order.user_id = p_user_id
    )
    AND metadata->>'invoice_creation_token' = p_claim_token::text;
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_telegram_crypto_deposit_notifications(
  p_limit integer DEFAULT 5
)
RETURNS TABLE (
  notification_id uuid,
  deposit_id uuid,
  telegram_id bigint,
  payload jsonb,
  attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_limit NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'Service authentication required or notification limit invalid';
  END IF;
  UPDATE private.telegram_crypto_deposit_notification_outbox AS o
  SET status = 'dead_letter', locked_until = NULL,
      last_error = COALESCE(last_error, 'Delivery lease expired after maximum attempts'),
      updated_at = now()
  WHERE o.status = 'processing' AND o.locked_until <= now() AND o.attempts >= 10;

  RETURN QUERY
  WITH candidates AS (
    SELECT o.id FROM private.telegram_crypto_deposit_notification_outbox AS o
    WHERE (
      (o.status = 'pending' AND o.next_attempt_at <= now())
      OR (o.status = 'processing' AND o.locked_until <= now() AND o.attempts < 10)
    )
    ORDER BY o.created_at, o.id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  ), claimed AS (
    UPDATE private.telegram_crypto_deposit_notification_outbox AS o
    SET status = 'processing', attempts = o.attempts + 1,
        locked_until = now() + interval '2 minutes', updated_at = now()
    FROM candidates
    WHERE o.id = candidates.id
    RETURNING o.id, o.deposit_id, o.telegram_id, o.payload, o.attempts
  )
  SELECT claimed.id, claimed.deposit_id, claimed.telegram_id,
         claimed.payload, claimed.attempts
  FROM claimed;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_telegram_crypto_deposit_notification(
  p_notification_id uuid,
  p_delivered boolean,
  p_error text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_row private.telegram_crypto_deposit_notification_outbox%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_notification_id IS NULL THEN
    RAISE EXCEPTION 'Service authentication required';
  END IF;
  SELECT * INTO v_row
  FROM private.telegram_crypto_deposit_notification_outbox
  WHERE id = p_notification_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deposit notification not found'; END IF;
  IF v_row.status = 'delivered' THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  IF v_row.status <> 'processing' THEN
    RAISE EXCEPTION 'Deposit notification is not claimed';
  END IF;
  IF p_delivered THEN
    UPDATE private.telegram_crypto_deposit_notification_outbox
    SET status = 'delivered', delivered_at = now(), locked_until = NULL,
        last_error = NULL, updated_at = now()
    WHERE id = p_notification_id;
    RETURN jsonb_build_object('success', true);
  END IF;
  UPDATE private.telegram_crypto_deposit_notification_outbox
  SET status = CASE WHEN attempts >= 10 THEN 'dead_letter' ELSE 'pending' END,
      next_attempt_at = CASE WHEN attempts >= 10 THEN next_attempt_at
        ELSE now() + make_interval(
          secs => LEAST(21600, 60 * power(2, LEAST(attempts - 1, 8)))::double precision
        )
      END,
      locked_until = NULL,
      last_error = left(COALESCE(NULLIF(p_error, ''), 'Telegram delivery failed'), 1000),
      updated_at = now()
  WHERE id = p_notification_id;
  RETURN jsonb_build_object('success', true, 'retrying', v_row.attempts < 10);
END;
$$;

CREATE OR REPLACE FUNCTION public.credit_advertiser_deposit(
  p_deposit_id uuid,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $function$
DECLARE
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_new_balance numeric(20,4);
  v_telegram_id bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_deposit
  FROM public.advertiser_deposits
  WHERE id = p_deposit_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_found', 'error', 'Deposit not found');
  END IF;
  IF v_deposit.status = 'confirmed' THEN
    RETURN jsonb_build_object('success', true, 'already_processed', true, 'deposit_id', v_deposit.id, 'status', v_deposit.status);
  END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'deposit_not_pending', 'error', 'Deposit is no longer pending', 'deposit_id', v_deposit.id, 'status', v_deposit.status);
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
        COALESCE(p_metadata, '{}'::jsonb)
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
        'pay_currency', p_metadata->>'pay_currency',
        'payin_hash', COALESCE(p_metadata->>'payin_hash', p_metadata->>'payment_hash'),
        'payment_status', p_metadata->>'payment_status'
      )
    )
    ON CONFLICT (deposit_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('success', true, 'already_processed', false, 'deposit_id', v_deposit.id, 'status', 'confirmed', 'wallet_balance', v_new_balance);
END;
$function$;

REVOKE ALL ON FUNCTION public.create_telegram_crypto_deposit(bigint, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_telegram_crypto_deposit_order_owner(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_telegram_crypto_deposit_amount_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_telegram_crypto_deposit_amount_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_crypto_deposit_amount_session(bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.abandon_telegram_crypto_deposit(bigint, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_telegram_crypto_deposit_amount(uuid, uuid, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_telegram_crypto_deposit_invoice(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_telegram_crypto_deposit_invoice(uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_telegram_crypto_deposit_invoice_claim(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_telegram_crypto_deposit_notifications(integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_telegram_crypto_deposit_notification(uuid, boolean, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.credit_advertiser_deposit(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_telegram_crypto_deposit(bigint, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.is_telegram_crypto_deposit_order_owner(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_telegram_crypto_deposit_amount_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_telegram_crypto_deposit_amount_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_crypto_deposit_amount_session(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.abandon_telegram_crypto_deposit(bigint, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_telegram_crypto_deposit_amount(uuid, uuid, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_telegram_crypto_deposit_invoice(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_telegram_crypto_deposit_invoice(uuid, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_telegram_crypto_deposit_invoice_claim(uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_telegram_crypto_deposit_notifications(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_telegram_crypto_deposit_notification(uuid, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.credit_advertiser_deposit(uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

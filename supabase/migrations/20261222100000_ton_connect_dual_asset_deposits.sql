BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS ton_connect_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ton_usdt_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ton_native_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ton_connect_min_deposit_usd numeric(20, 2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS ton_connect_max_deposit_usd numeric(20, 2) NOT NULL DEFAULT 10000.00,
  ADD COLUMN IF NOT EXISTS ton_connect_pending_expiry_minutes integer NOT NULL DEFAULT 1440,
  ADD COLUMN IF NOT EXISTS ton_connect_quote_validity_minutes integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS ton_connect_usdt_usd_rate numeric(20, 8) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS ton_connect_treasury_address text;

ALTER TABLE public.platform_settings
  DROP CONSTRAINT IF EXISTS platform_settings_ton_connect_deposit_settings_check,
  ADD CONSTRAINT platform_settings_ton_connect_deposit_settings_check
    CHECK (
      ton_connect_min_deposit_usd > 0
      AND ton_connect_max_deposit_usd >= ton_connect_min_deposit_usd
      AND ton_connect_max_deposit_usd <= 1000000
      AND ton_connect_pending_expiry_minutes BETWEEN 15 AND 10080
      AND ton_connect_quote_validity_minutes BETWEEN 1 AND 30
      AND ton_connect_usdt_usd_rate > 0
      AND ton_connect_usdt_usd_rate <= 10
      AND (
        ton_connect_enabled = false
        OR (
          ton_connect_treasury_address IS NOT NULL
          AND btrim(ton_connect_treasury_address) <> ''
          AND (ton_usdt_enabled OR ton_native_enabled)
        )
      )
    );

ALTER TABLE public.advertiser_deposits
  DROP CONSTRAINT IF EXISTS advertiser_deposits_payment_method_check,
  ADD CONSTRAINT advertiser_deposits_payment_method_check
    CHECK (payment_method IN ('crypto', 'card', 'faucetpay', 'telegram_stars', 'ton_connect'));

CREATE INDEX IF NOT EXISTS advertiser_deposits_ton_connect_pending_idx
  ON public.advertiser_deposits(advertiser_id, created_at DESC)
  WHERE payment_method = 'ton_connect' AND status = 'pending';

CREATE TABLE IF NOT EXISTS private.ton_connect_deposit_orders (
  deposit_id uuid PRIMARY KEY REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  advertiser_id uuid NOT NULL REFERENCES public.advertisers(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deposit_id, advertiser_id, user_id, telegram_id)
);

CREATE TABLE IF NOT EXISTS private.ton_connect_payment_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deposit_id uuid NOT NULL REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  asset text NOT NULL CHECK (asset IN ('usdt_ton', 'ton')),
  amount_usd numeric(20, 2) NOT NULL CHECK (amount_usd > 0),
  crypto_amount_units numeric(40, 0) NOT NULL CHECK (crypto_amount_units > 0),
  crypto_decimals smallint NOT NULL CHECK (crypto_decimals IN (6, 9)),
  usd_per_coin numeric(20, 12) NOT NULL CHECK (usd_per_coin > 0),
  treasury_address text NOT NULL,
  price_provider text NOT NULL CHECK (
    price_provider IN ('admin_configured', 'coingecko', 'coinpaprika')
  ),
  jetton_master text,
  memo text NOT NULL UNIQUE CHECK (memo ~ '^FX-[0-9]{10}-[0-9a-f]{8}$'),
  status text NOT NULL DEFAULT 'quoted'
    CHECK (status IN ('quoted', 'superseded', 'settled', 'expired')),
  quoted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, deposit_id)
);

CREATE INDEX IF NOT EXISTS ton_connect_quotes_deposit_idx
  ON private.ton_connect_payment_quotes(deposit_id, created_at DESC);

CREATE TABLE IF NOT EXISTS private.ton_connect_payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES private.ton_connect_payment_quotes(id) ON DELETE RESTRICT,
  deposit_id uuid NOT NULL REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  sender_wallet text NOT NULL,
  sender_jetton_wallet text,
  status text NOT NULL DEFAULT 'awaiting_wallet'
    CHECK (status IN (
      'awaiting_wallet', 'submitted', 'payment_detected', 'verifying',
      'underpaid', 'overpaid_review', 'settled', 'failed', 'cancelled'
    )),
  transaction_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (quote_id, deposit_id)
    REFERENCES private.ton_connect_payment_quotes(id, deposit_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS ton_connect_attempts_deposit_idx
  ON private.ton_connect_payment_attempts(deposit_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ton_connect_attempts_verification_idx
  ON private.ton_connect_payment_attempts(status, created_at)
  WHERE status IN ('awaiting_wallet', 'submitted', 'payment_detected', 'verifying');

CREATE TABLE IF NOT EXISTS private.ton_connect_payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_transaction_id text NOT NULL UNIQUE,
  action_index integer NOT NULL CHECK (action_index >= 0),
  deposit_id uuid NOT NULL REFERENCES public.advertiser_deposits(id) ON DELETE RESTRICT,
  quote_id uuid NOT NULL REFERENCES private.ton_connect_payment_quotes(id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL REFERENCES private.ton_connect_payment_attempts(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  numeric_reference text NOT NULL CHECK (numeric_reference ~ '^[0-9]{10}$'),
  asset text NOT NULL CHECK (asset IN ('usdt_ton', 'ton')),
  amount_units numeric(40, 0) NOT NULL CHECK (amount_units > 0),
  crypto_decimals smallint NOT NULL CHECK (crypto_decimals IN (6, 9)),
  usd_per_coin numeric(20, 12) NOT NULL CHECK (usd_per_coin > 0),
  usd_credited numeric(20, 2) NOT NULL DEFAULT 0 CHECK (usd_credited >= 0),
  sender_wallet text NOT NULL,
  recipient_wallet text NOT NULL,
  payment_status text NOT NULL CHECK (
    payment_status IN ('credited', 'underpaid', 'excess_review')
  ),
  confirmed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ton_connect_transactions_user_idx
  ON private.ton_connect_payment_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ton_connect_transactions_deposit_idx
  ON private.ton_connect_payment_transactions(deposit_id, created_at DESC);

ALTER TABLE private.ton_connect_deposit_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ton_connect_payment_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ton_connect_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ton_connect_payment_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ton_connect_deposit_orders,
  private.ton_connect_payment_quotes,
  private.ton_connect_payment_attempts,
  private.ton_connect_payment_transactions
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.begin_telegram_ton_connect_deposit(p_telegram_id bigint)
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
  JOIN private.ton_connect_deposit_orders AS orders
    ON orders.deposit_id = d.id AND orders.user_id = v_user_id
   AND orders.telegram_id = p_telegram_id AND orders.advertiser_id = d.advertiser_id
  WHERE d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'ton_connect'
    AND d.status = 'pending'
  ORDER BY d.created_at DESC
  LIMIT 1
  FOR UPDATE OF d;
  IF FOUND THEN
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
    v_advertiser.id, v_settings.ton_connect_min_deposit_usd,
    'ton_connect', 'pending',
    jsonb_build_object(
      'payment_provider', 'ton_connect',
      'deposit_asset', null,
      'created_source', 'telegram_bot',
      'created_at', now()
    )
  )
  RETURNING * INTO v_deposit;
  INSERT INTO private.ton_connect_deposit_orders(deposit_id, advertiser_id, user_id, telegram_id)
  VALUES (v_deposit.id, v_advertiser.id, v_user_id, p_telegram_id);
  RETURN jsonb_build_object(
    'success', true, 'code', 'created',
    'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference,
    'minimum_usd', v_settings.ton_connect_min_deposit_usd,
    'maximum_usd', v_settings.ton_connect_max_deposit_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_ton_connect_deposit(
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
  v_settings public.platform_settings%ROWTYPE;
  v_quote private.ton_connect_payment_quotes%ROWTYPE;
  v_attempt private.ton_connect_payment_attempts%ROWTYPE;
  v_transaction private.ton_connect_payment_transactions%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.ton_connect_deposit_orders AS orders
    ON orders.deposit_id = d.id AND orders.user_id = p_user_id
   AND orders.advertiser_id = d.advertiser_id
  WHERE d.id = p_deposit_id AND d.payment_method = 'ton_connect';
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'settings_unavailable'); END IF;
  SELECT * INTO v_quote FROM private.ton_connect_payment_quotes
  WHERE deposit_id = p_deposit_id
  ORDER BY created_at DESC LIMIT 1;
  SELECT * INTO v_attempt FROM private.ton_connect_payment_attempts
  WHERE deposit_id = p_deposit_id
  ORDER BY created_at DESC LIMIT 1;
  SELECT * INTO v_transaction FROM private.ton_connect_payment_transactions
  WHERE deposit_id = p_deposit_id AND payment_status IN ('credited', 'excess_review')
  ORDER BY created_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'success', true,
    'deposit_id', v_deposit.id,
    'amount_usd', v_deposit.amount_usd,
    'numeric_reference', v_deposit.numeric_order_reference,
    'status', v_deposit.status,
    'minimum_usd', v_settings.ton_connect_min_deposit_usd,
    'maximum_usd', v_settings.ton_connect_max_deposit_usd,
    'pending_expiry_minutes', v_settings.ton_connect_pending_expiry_minutes,
    'quote_validity_minutes', v_settings.ton_connect_quote_validity_minutes,
    'ton_connect_enabled', v_settings.ton_connect_enabled,
    'usdt_enabled', v_settings.ton_usdt_enabled,
    'ton_enabled', v_settings.ton_native_enabled,
    'usdt_usd_rate', v_settings.ton_connect_usdt_usd_rate::text,
    'treasury_address', v_settings.ton_connect_treasury_address,
    'quote_id', v_quote.id,
    'quote_asset', v_quote.asset,
    'quote_amount_usd', v_quote.amount_usd,
    'quote_crypto_amount_units', v_quote.crypto_amount_units::text,
    'quote_crypto_decimals', v_quote.crypto_decimals,
    'quote_usd_per_coin', v_quote.usd_per_coin::text,
    'quote_treasury_address', v_quote.treasury_address,
    'quote_price_provider', v_quote.price_provider,
    'quote_jetton_master', v_quote.jetton_master,
    'quote_memo', v_quote.memo,
    'quote_status', v_quote.status,
    'quote_expires_at', v_quote.expires_at,
    'attempt_id', v_attempt.id,
    'attempt_status', v_attempt.status,
    'attempt_sender_wallet', v_attempt.sender_wallet,
    'attempt_transaction_id', v_attempt.transaction_id,
    'payment_asset', v_transaction.asset,
    'payment_amount_units', v_transaction.amount_units::text,
    'payment_decimals', v_transaction.crypto_decimals,
    'payment_usd_credited', v_transaction.usd_credited,
    'payment_sender_wallet', v_transaction.sender_wallet,
    'payment_transaction_id', v_transaction.chain_transaction_id,
    'payment_status', v_transaction.payment_status,
    'created_at', v_deposit.created_at,
    'confirmed_at', v_deposit.confirmed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_telegram_ton_connect_quote(
  p_user_id uuid,
  p_deposit_id uuid,
  p_asset text,
  p_amount_usd numeric,
  p_usd_per_coin numeric,
  p_crypto_amount_units numeric,
  p_price_provider text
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
  v_quote private.ton_connect_payment_quotes%ROWTYPE;
  v_decimals smallint;
  v_expected_units numeric;
  v_jetton_master constant text := 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_asset NOT IN ('usdt_ton', 'ton') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_asset');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  SELECT * INTO v_advertiser FROM public.advertisers
  WHERE user_id = p_user_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'advertiser_unavailable'); END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.ton_connect_deposit_orders AS orders
    ON orders.deposit_id = d.id AND orders.user_id = p_user_id
   AND orders.advertiser_id = d.advertiser_id
  WHERE d.id = p_deposit_id AND d.advertiser_id = v_advertiser.id
    AND d.payment_method = 'ton_connect'
  FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  IF v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.ton_connect_enabled IS DISTINCT FROM true
     OR v_settings.ton_connect_treasury_address IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  IF (p_asset = 'usdt_ton' AND v_settings.ton_usdt_enabled IS DISTINCT FROM true)
     OR (p_asset = 'ton' AND v_settings.ton_native_enabled IS DISTINCT FROM true) THEN
    RETURN jsonb_build_object('success', false, 'code', 'asset_disabled');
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
  IF p_usd_per_coin IS NULL OR p_usd_per_coin::text = 'NaN'
     OR p_usd_per_coin <= 0 OR p_usd_per_coin > 1000000
     OR p_crypto_amount_units IS NULL OR p_crypto_amount_units::text = 'NaN'
     OR p_crypto_amount_units <= 0 OR p_crypto_amount_units <> trunc(p_crypto_amount_units) THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_quote');
  END IF;
  IF p_price_provider IS NULL OR
     (p_asset = 'usdt_ton' AND p_price_provider <> 'admin_configured') OR
     (p_asset = 'ton' AND p_price_provider NOT IN ('coingecko', 'coinpaprika')) THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_quote');
  END IF;
  v_decimals := CASE WHEN p_asset = 'usdt_ton' THEN 6 ELSE 9 END;
  IF p_asset = 'usdt_ton' AND p_usd_per_coin <> v_settings.ton_connect_usdt_usd_rate THEN
    RETURN jsonb_build_object('success', false, 'code', 'rate_changed');
  END IF;
  v_expected_units := ceil(p_amount_usd * (10::numeric ^ v_decimals) / p_usd_per_coin);
  IF p_crypto_amount_units <> v_expected_units THEN
    RETURN jsonb_build_object('success', false, 'code', 'crypto_amount_mismatch');
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.ton_connect_payment_attempts AS attempt
    WHERE attempt.deposit_id = p_deposit_id
      AND attempt.status IN ('awaiting_wallet', 'submitted', 'payment_detected', 'verifying')
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_attempt_active');
  END IF;
  UPDATE private.ton_connect_payment_quotes
  SET status = 'superseded'
  WHERE deposit_id = p_deposit_id AND status = 'quoted';
  INSERT INTO private.ton_connect_payment_quotes(
    deposit_id, user_id, asset, amount_usd, crypto_amount_units,
    crypto_decimals, usd_per_coin, price_provider, treasury_address,
    jetton_master, memo, expires_at
  )
  VALUES (
    p_deposit_id, p_user_id, p_asset, p_amount_usd, p_crypto_amount_units,
    v_decimals, p_usd_per_coin, p_price_provider,
    v_settings.ton_connect_treasury_address,
    CASE WHEN p_asset = 'usdt_ton' THEN v_jetton_master ELSE NULL END,
    'FX-' || v_deposit.numeric_order_reference || '-' ||
      substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
    now() + make_interval(mins => v_settings.ton_connect_quote_validity_minutes)
  )
  RETURNING * INTO v_quote;
  UPDATE public.advertiser_deposits
  SET amount_usd = p_amount_usd,
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'payment_provider', 'ton_connect',
          'ton_asset', p_asset,
          'ton_quote_id', v_quote.id,
          'ton_quote_created_at', v_quote.quoted_at
        )
  WHERE id = p_deposit_id;
  RETURN jsonb_build_object(
    'success', true,
    'quote_id', v_quote.id,
    'asset', v_quote.asset,
    'amount_usd', v_quote.amount_usd,
    'crypto_amount_units', v_quote.crypto_amount_units::text,
    'crypto_decimals', v_quote.crypto_decimals,
    'usd_per_coin', v_quote.usd_per_coin::text,
    'treasury_address', v_quote.treasury_address,
    'price_provider', v_quote.price_provider,
    'jetton_master', v_quote.jetton_master,
    'memo', v_quote.memo,
    'quoted_at', v_quote.quoted_at,
    'expires_at', v_quote.expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_telegram_ton_connect_attempt(
  p_user_id uuid,
  p_deposit_id uuid,
  p_quote_id uuid,
  p_sender_wallet text,
  p_sender_jetton_wallet text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_quote private.ton_connect_payment_quotes%ROWTYPE;
  v_attempt private.ton_connect_payment_attempts%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_settings public.platform_settings%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT d.* INTO v_deposit
  FROM public.advertiser_deposits AS d
  JOIN private.ton_connect_deposit_orders AS orders
    ON orders.deposit_id = d.id AND orders.user_id = p_user_id
  WHERE d.id = p_deposit_id AND d.payment_method = 'ton_connect'
  FOR UPDATE OF d;
  IF NOT FOUND OR v_deposit.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
  IF NOT FOUND OR v_settings.ton_connect_enabled IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'code', 'provider_disabled');
  END IF;
  SELECT * INTO v_quote FROM private.ton_connect_payment_quotes
  WHERE id = p_quote_id AND deposit_id = p_deposit_id AND user_id = p_user_id
    AND status = 'quoted' AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'quote_expired'); END IF;
  IF (v_quote.asset = 'usdt_ton' AND v_settings.ton_usdt_enabled IS DISTINCT FROM true)
     OR (v_quote.asset = 'ton' AND v_settings.ton_native_enabled IS DISTINCT FROM true) THEN
    RETURN jsonb_build_object('success', false, 'code', 'asset_disabled');
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.ton_connect_payment_attempts AS attempt
    WHERE attempt.deposit_id = p_deposit_id
      AND attempt.status IN ('awaiting_wallet', 'submitted', 'payment_detected', 'verifying')
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_attempt_active');
  END IF;
  IF p_sender_wallet IS NULL OR btrim(p_sender_wallet) = '' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_wallet');
  END IF;
  IF v_quote.asset = 'usdt_ton'
     AND (p_sender_jetton_wallet IS NULL OR btrim(p_sender_jetton_wallet) = '') THEN
    RETURN jsonb_build_object('success', false, 'code', 'jetton_wallet_unavailable');
  END IF;
  INSERT INTO private.ton_connect_payment_attempts(
    quote_id, deposit_id, user_id, sender_wallet, sender_jetton_wallet
  )
  VALUES (
    v_quote.id, p_deposit_id, p_user_id, p_sender_wallet, p_sender_jetton_wallet
  )
  RETURNING * INTO v_attempt;
  RETURN jsonb_build_object(
    'success', true, 'attempt_id', v_attempt.id,
    'asset', v_quote.asset,
    'quote_id', v_quote.id,
    'amount_units', v_quote.crypto_amount_units::text,
    'decimals', v_quote.crypto_decimals,
    'usd_per_coin', v_quote.usd_per_coin,
    'memo', v_quote.memo,
    'expires_at', v_quote.expires_at,
    'sender_wallet', v_attempt.sender_wallet,
    'sender_jetton_wallet', v_attempt.sender_jetton_wallet
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_telegram_ton_connect_attempt(
  p_user_id uuid,
  p_attempt_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_attempt private.ton_connect_payment_attempts%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('submitted', 'cancelled', 'failed') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_attempt_status');
  END IF;
  UPDATE private.ton_connect_payment_attempts
  SET status = p_status,
      submitted_at = CASE WHEN p_status = 'submitted' THEN COALESCE(submitted_at, now()) ELSE submitted_at END,
      updated_at = now()
  WHERE id = p_attempt_id AND user_id = p_user_id
    AND status IN ('awaiting_wallet', 'submitted')
  RETURNING * INTO v_attempt;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'attempt_not_found'); END IF;
  RETURN jsonb_build_object('success', true, 'status', v_attempt.status);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_telegram_ton_connect_verification_targets(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('success', true, 'targets', COALESCE((
    SELECT jsonb_agg(to_jsonb(target))
    FROM (
      SELECT
        attempt.id AS attempt_id,
        attempt.deposit_id,
        attempt.user_id,
        attempt.sender_wallet,
        attempt.sender_jetton_wallet,
        attempt.status AS attempt_status,
        attempt.created_at AS attempt_created_at,
        quote.id AS quote_id,
        quote.asset,
        quote.crypto_amount_units::text AS crypto_amount_units,
        quote.crypto_decimals,
        quote.usd_per_coin::text AS usd_per_coin,
        quote.jetton_master,
        quote.memo,
        quote.expires_at,
        deposit.numeric_order_reference,
        quote.treasury_address
      FROM private.ton_connect_payment_attempts AS attempt
      JOIN private.ton_connect_payment_quotes AS quote
        ON quote.id = attempt.quote_id
      JOIN public.advertiser_deposits AS deposit
        ON deposit.id = attempt.deposit_id
      WHERE attempt.status IN (
          'awaiting_wallet', 'submitted', 'payment_detected', 'verifying',
          'failed', 'cancelled'
        )
        AND deposit.status IN ('pending', 'expired', 'confirmed')
        AND quote.status IN ('quoted', 'expired', 'superseded')
        AND attempt.created_at <= quote.expires_at
        AND attempt.created_at > now() - interval '30 days'
      ORDER BY attempt.created_at
      LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
    ) AS target
  ), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_ton_connect_verification_targets(
  p_user_id uuid,
  p_deposit_id uuid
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
  IF NOT EXISTS (
    SELECT 1 FROM private.ton_connect_deposit_orders
    WHERE user_id = p_user_id AND deposit_id = p_deposit_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found');
  END IF;
  RETURN jsonb_build_object('success', true, 'targets', COALESCE((
    SELECT jsonb_agg(to_jsonb(target))
    FROM (
      SELECT
        attempt.id AS attempt_id,
        attempt.deposit_id,
        attempt.sender_wallet,
        attempt.sender_jetton_wallet,
        attempt.status AS attempt_status,
        attempt.created_at AS attempt_created_at,
        quote.id AS quote_id,
        quote.asset,
        quote.crypto_amount_units::text AS crypto_amount_units,
        quote.crypto_decimals,
        quote.usd_per_coin::text AS usd_per_coin,
        quote.jetton_master,
        quote.memo,
        quote.expires_at,
        deposit.numeric_order_reference,
        quote.treasury_address
      FROM private.ton_connect_payment_attempts AS attempt
      JOIN private.ton_connect_payment_quotes AS quote ON quote.id = attempt.quote_id
      JOIN public.advertiser_deposits AS deposit ON deposit.id = attempt.deposit_id
      WHERE attempt.user_id = p_user_id
        AND attempt.deposit_id = p_deposit_id
        AND attempt.status IN (
          'awaiting_wallet', 'submitted', 'payment_detected', 'verifying',
          'failed', 'cancelled'
        )
        AND deposit.status IN ('pending', 'expired', 'confirmed')
        AND quote.status IN ('quoted', 'expired', 'superseded')
        AND attempt.created_at <= quote.expires_at
      ORDER BY attempt.created_at
    ) AS target
  ), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_telegram_ton_connect_payment(
  p_attempt_id uuid,
  p_chain_transaction_id text,
  p_action_index integer,
  p_asset text,
  p_amount_units numeric,
  p_sender_wallet text,
  p_recipient_wallet text,
  p_comment text,
  p_event_timestamp timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_attempt private.ton_connect_payment_attempts%ROWTYPE;
  v_quote private.ton_connect_payment_quotes%ROWTYPE;
  v_deposit public.advertiser_deposits%ROWTYPE;
  v_advertiser public.advertisers%ROWTYPE;
  v_transaction private.ton_connect_payment_transactions%ROWTYPE;
  v_credit numeric(20,2);
  v_status text;
  v_now timestamptz := now();
  v_new_balance numeric(20,4);
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_chain_transaction_id IS NULL OR length(p_chain_transaction_id) NOT BETWEEN 1 AND 256
     OR p_action_index IS NULL OR p_action_index < 0
     OR p_asset NOT IN ('usdt_ton', 'ton')
     OR p_amount_units IS NULL OR p_amount_units::text = 'NaN'
     OR p_amount_units <= 0 OR p_amount_units <> trunc(p_amount_units)
     OR p_sender_wallet IS NULL OR p_recipient_wallet IS NULL
     OR p_comment IS NULL OR p_event_timestamp IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_payment');
  END IF;
  SELECT advertiser.* INTO v_advertiser
  FROM public.advertisers AS advertiser
  JOIN public.advertiser_deposits AS deposit
    ON deposit.advertiser_id = advertiser.id
  JOIN private.ton_connect_payment_attempts AS attempt
    ON attempt.deposit_id = deposit.id
  WHERE attempt.id = p_attempt_id
  FOR UPDATE OF advertiser;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'attempt_not_found'); END IF;
  SELECT deposit.* INTO v_deposit
  FROM public.advertiser_deposits AS deposit
  JOIN private.ton_connect_payment_attempts AS attempt
    ON attempt.deposit_id = deposit.id
  WHERE attempt.id = p_attempt_id AND deposit.payment_method = 'ton_connect'
  FOR UPDATE OF deposit;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'deposit_not_found'); END IF;
  SELECT * INTO v_attempt FROM private.ton_connect_payment_attempts
  WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'attempt_not_found'); END IF;
  SELECT * INTO v_quote FROM private.ton_connect_payment_quotes
  WHERE id = v_attempt.quote_id FOR UPDATE;
  SELECT * INTO v_transaction FROM private.ton_connect_payment_transactions
  WHERE chain_transaction_id = p_chain_transaction_id;
  IF FOUND THEN
    IF v_transaction.attempt_id = v_attempt.id THEN
      RETURN jsonb_build_object(
        'success', true, 'code', 'already_processed',
        'deposit_id', v_transaction.deposit_id,
        'payment_status', v_transaction.payment_status
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'code', 'transaction_reused');
  END IF;
  IF v_attempt.status NOT IN (
       'awaiting_wallet', 'submitted', 'payment_detected', 'verifying',
       'failed', 'cancelled'
     )
     OR p_asset <> v_quote.asset
     OR p_comment <> v_quote.memo
     OR p_sender_wallet <> v_attempt.sender_wallet
     OR p_recipient_wallet <> v_quote.treasury_address
     OR p_event_timestamp < v_attempt.created_at - interval '30 seconds'
     OR p_event_timestamp > v_quote.expires_at
     OR v_attempt.created_at > v_quote.expires_at
     OR p_event_timestamp > v_now
     OR (v_quote.asset = 'usdt_ton' AND v_quote.jetton_master <>
        'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs') THEN
    RETURN jsonb_build_object('success', false, 'code', 'payment_details_mismatch');
  END IF;
  IF v_deposit.status = 'confirmed' THEN
    INSERT INTO private.ton_connect_payment_transactions(
      chain_transaction_id, action_index, deposit_id, quote_id, attempt_id,
      user_id, numeric_reference, asset, amount_units, crypto_decimals,
      usd_per_coin, usd_credited, sender_wallet, recipient_wallet,
      payment_status, confirmed_at
    )
    VALUES (
      p_chain_transaction_id, p_action_index, v_deposit.id, v_quote.id,
      v_attempt.id, v_attempt.user_id, v_deposit.numeric_order_reference,
      p_asset, p_amount_units, v_quote.crypto_decimals, v_quote.usd_per_coin,
      0, p_sender_wallet, p_recipient_wallet, 'excess_review', v_now
    );
    UPDATE private.ton_connect_payment_attempts
    SET status = 'overpaid_review', transaction_id = p_chain_transaction_id, updated_at = v_now
    WHERE id = v_attempt.id;
    RETURN jsonb_build_object('success', true, 'code', 'excess_review', 'deposit_id', v_deposit.id);
  END IF;
  IF v_deposit.status NOT IN ('pending', 'expired') THEN
    RETURN jsonb_build_object('success', false, 'code', 'deposit_not_pending');
  END IF;
  IF p_amount_units < v_quote.crypto_amount_units THEN
    INSERT INTO private.ton_connect_payment_transactions(
      chain_transaction_id, action_index, deposit_id, quote_id, attempt_id,
      user_id, numeric_reference, asset, amount_units, crypto_decimals,
      usd_per_coin, usd_credited, sender_wallet, recipient_wallet,
      payment_status, confirmed_at
    )
    VALUES (
      p_chain_transaction_id, p_action_index, v_deposit.id, v_quote.id,
      v_attempt.id, v_attempt.user_id, v_deposit.numeric_order_reference,
      p_asset, p_amount_units, v_quote.crypto_decimals, v_quote.usd_per_coin,
      0, p_sender_wallet, p_recipient_wallet, 'underpaid', p_event_timestamp
    );
    UPDATE private.ton_connect_payment_attempts
    SET status = 'underpaid', transaction_id = p_chain_transaction_id, updated_at = v_now
    WHERE id = v_attempt.id;
    RETURN jsonb_build_object('success', true, 'code', 'underpaid', 'deposit_id', v_deposit.id);
  END IF;

  v_credit := v_quote.amount_usd;
  IF v_credit <= 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_usd_value');
  END IF;
  v_status := CASE WHEN p_amount_units > v_quote.crypto_amount_units
    THEN 'excess_review' ELSE 'credited' END;

  INSERT INTO private.ton_connect_payment_transactions(
    chain_transaction_id, action_index, deposit_id, quote_id, attempt_id,
    user_id, numeric_reference, asset, amount_units, crypto_decimals,
    usd_per_coin, usd_credited, sender_wallet, recipient_wallet,
    payment_status, confirmed_at
  )
  VALUES (
    p_chain_transaction_id, p_action_index, v_deposit.id, v_quote.id,
    v_attempt.id, v_attempt.user_id, v_deposit.numeric_order_reference,
    p_asset, p_amount_units, v_quote.crypto_decimals, v_quote.usd_per_coin,
    v_credit, p_sender_wallet, p_recipient_wallet, v_status, p_event_timestamp
  )
  ON CONFLICT (chain_transaction_id) DO NOTHING
  RETURNING * INTO v_transaction;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'code', 'already_processed', 'deposit_id', v_deposit.id);
  END IF;

  UPDATE public.advertisers
  SET wallet_balance = ROUND(COALESCE(wallet_balance, 0) + v_credit, 4),
      updated_at = v_now
  WHERE id = v_deposit.advertiser_id
  RETURNING wallet_balance INTO v_new_balance;
  IF NOT FOUND THEN RAISE EXCEPTION 'Advertiser not found for TON Connect deposit'; END IF;
  UPDATE public.advertiser_deposits
  SET amount_usd = v_quote.amount_usd,
      status = 'confirmed',
      confirmed_at = v_now,
      pay_currency = CASE WHEN p_asset = 'usdt_ton' THEN 'USDT' ELSE 'TON' END,
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object(
          'payment_provider', 'ton_connect',
          'payment_asset', p_asset,
          'payment_amount', p_amount_units / (10::numeric ^ v_quote.crypto_decimals),
          'payment_usd_per_coin', v_quote.usd_per_coin,
          'payment_usd_credited', v_credit,
          'payment_transaction_id', p_chain_transaction_id,
          'payment_sender_wallet', p_sender_wallet,
          'payment_reference', v_deposit.numeric_order_reference,
          'payment_quote_id', v_quote.id,
          'payment_status', v_status,
          'payment_settled_at', v_now
        )
  WHERE id = v_deposit.id;
  UPDATE private.ton_connect_payment_quotes SET status = 'settled'
  WHERE id = v_quote.id;
  UPDATE private.ton_connect_payment_attempts
  SET status = CASE WHEN v_status = 'excess_review' THEN 'overpaid_review' ELSE 'settled' END,
      transaction_id = p_chain_transaction_id,
      updated_at = v_now
  WHERE id = v_attempt.id;
  INSERT INTO private.telegram_crypto_deposit_notification_outbox(deposit_id, telegram_id, payload)
  SELECT
    v_deposit.id,
    orders.telegram_id,
    jsonb_build_object(
      'payment_provider', 'ton_connect',
      'asset', p_asset,
      'crypto_amount', p_amount_units / (10::numeric ^ v_quote.crypto_decimals),
      'crypto_amount_units', p_amount_units,
      'crypto_decimals', v_quote.crypto_decimals,
      'amount_usd', v_credit,
      'usd_per_coin', v_quote.usd_per_coin,
      'order_id', v_deposit.id,
      'numeric_reference', v_deposit.numeric_order_reference,
      'transaction_id', p_chain_transaction_id,
      'sender_wallet', p_sender_wallet,
      'payment_status', v_status
    )
  FROM private.ton_connect_deposit_orders AS orders
  WHERE orders.deposit_id = v_deposit.id
  ON CONFLICT (deposit_id) DO NOTHING;
  RETURN jsonb_build_object(
    'success', true,
    'code', CASE WHEN v_status = 'excess_review' THEN 'excess_review' ELSE 'settled' END,
    'deposit_id', v_deposit.id,
    'usd_credited', v_credit,
    'wallet_balance', v_new_balance
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_telegram_ton_connect_deposits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.advertiser_deposits AS deposit
  SET status = 'expired',
      metadata = COALESCE(metadata, '{}'::jsonb) ||
        jsonb_build_object('ton_connect_expired_at', now())
  FROM private.ton_connect_deposit_orders AS orders,
       public.platform_settings AS settings
  WHERE deposit.id = orders.deposit_id
    AND deposit.status = 'pending'
    AND deposit.payment_method = 'ton_connect'
    AND deposit.created_at + make_interval(mins => settings.ton_connect_pending_expiry_minutes) <= now()
    AND NOT EXISTS (
      SELECT 1 FROM private.ton_connect_payment_attempts AS attempt
      WHERE attempt.deposit_id = deposit.id
        AND attempt.status IN ('awaiting_wallet', 'submitted', 'payment_detected', 'verifying')
    )
    AND NOT EXISTS (
      SELECT 1 FROM private.ton_connect_payment_transactions AS tx
      WHERE tx.deposit_id = deposit.id AND tx.payment_status = 'underpaid'
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE private.ton_connect_payment_attempts AS attempt
  SET status = 'failed', updated_at = now()
  FROM public.platform_settings AS settings
  WHERE settings.id = 1
    AND attempt.status IN ('awaiting_wallet', 'submitted')
    AND attempt.created_at + make_interval(mins => settings.ton_connect_pending_expiry_minutes) <= now()
    AND NOT EXISTS (
      SELECT 1 FROM private.ton_connect_payment_transactions AS tx
      WHERE tx.attempt_id = attempt.id AND tx.payment_status = 'underpaid'
    );
  UPDATE private.ton_connect_payment_quotes AS quote
  SET status = 'expired'
  WHERE quote.status = 'quoted'
    AND quote.expires_at <= now();
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_telegram_ton_connect_deposit(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_ton_connect_deposit(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_telegram_ton_connect_quote(uuid, uuid, text, numeric, numeric, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_telegram_ton_connect_attempt(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_telegram_ton_connect_attempt(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_telegram_ton_connect_verification_targets(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_ton_connect_verification_targets(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_telegram_ton_connect_payment(uuid, text, integer, text, numeric, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_telegram_ton_connect_deposits() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.begin_telegram_ton_connect_deposit(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_ton_connect_deposit(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_telegram_ton_connect_quote(uuid, uuid, text, numeric, numeric, numeric, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_telegram_ton_connect_attempt(uuid, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_telegram_ton_connect_attempt(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_telegram_ton_connect_verification_targets(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_telegram_ton_connect_verification_targets(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_telegram_ton_connect_payment(uuid, text, integer, text, numeric, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_telegram_ton_connect_deposits() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

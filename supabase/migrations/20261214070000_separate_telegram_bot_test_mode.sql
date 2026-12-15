BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS bot_test_mode boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.platform_settings'::regclass
      AND conname = 'platform_settings_bot_test_mode_requires_admin_check'
  ) THEN
    ALTER TABLE public.platform_settings
      ADD CONSTRAINT platform_settings_bot_test_mode_requires_admin_check
      CHECK (NOT bot_test_mode OR bot_admin_mode);
  END IF;
END;
$$;

ALTER TABLE public.telegram_advertiser_wizards
  ADD COLUMN IF NOT EXISTS bot_admin_mode_snapshot boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.telegram_bot_admin_state_for_user(
  p_telegram_user_id bigint
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
  SELECT jsonb_build_object(
    'is_primary', auth.role() = 'service_role' AND EXISTS (
      SELECT 1
      FROM private.telegram_bot_admin_identity i
      JOIN public.profiles p ON p.telegram_id = i.telegram_user_id
      WHERE i.singleton
        AND i.telegram_user_id = p_telegram_user_id
    ),
    'mode_enabled', auth.role() = 'service_role'
      AND COALESCE((
        SELECT s.bot_admin_mode
        FROM public.platform_settings s
        WHERE s.id = 1
      ), false)
      AND EXISTS (
        SELECT 1
        FROM private.telegram_bot_admin_identity i
        JOIN public.profiles p ON p.telegram_id = i.telegram_user_id
        WHERE i.singleton
          AND i.telegram_user_id = p_telegram_user_id
      ),
    'test_mode_enabled', auth.role() = 'service_role'
      AND COALESCE((
        SELECT s.bot_admin_mode AND s.bot_test_mode
        FROM public.platform_settings s
        WHERE s.id = 1
      ), false)
      AND EXISTS (
        SELECT 1
        FROM private.telegram_bot_admin_identity i
        JOIN public.profiles p ON p.telegram_id = i.telegram_user_id
        WHERE i.singleton
          AND i.telegram_user_id = p_telegram_user_id
      )
  )
$$;

REVOKE ALL ON FUNCTION public.telegram_bot_admin_state_for_user(bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.telegram_bot_admin_state_for_user(bigint)
  TO service_role;

CREATE OR REPLACE FUNCTION public.start_telegram_advertiser_wizard(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_campaign_type text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_admin_mode boolean;
  v_test_mode boolean;
  v_is_primary boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_campaign_type IS NULL OR p_campaign_type NOT IN ('channel', 'group', 'bot') THEN
    RAISE EXCEPTION 'Unsupported advertiser campaign type' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_profile_id AND telegram_id = p_telegram_user_id
  ) THEN
    RAISE EXCEPTION 'A linked Telegram identity is required';
  END IF;

  SELECT bot_admin_mode, bot_test_mode
  INTO STRICT v_admin_mode, v_test_mode
  FROM public.platform_settings
  WHERE id = 1
  FOR SHARE;
  v_is_primary := private.is_primary_telegram_bot_admin(
    p_profile_id, p_telegram_user_id
  );

  IF v_is_primary AND NOT v_test_mode THEN
    RAISE EXCEPTION
      'Real Bot Admin campaigns are unavailable until platform-sponsored funding is connected';
  END IF;
  IF NOT (v_is_primary AND v_admin_mode AND v_test_mode)
     AND NOT EXISTS (
       SELECT 1 FROM public.advertisers
       WHERE user_id = p_profile_id AND status = 'active'
     ) THEN
    RAISE EXCEPTION 'A linked Telegram identity and active advertiser account are required';
  END IF;
  IF v_is_primary AND v_test_mode AND p_campaign_type = 'bot'
     AND NOT EXISTS (
       SELECT 1 FROM public.advertisers
       WHERE user_id = p_profile_id AND status = 'active'
     ) THEN
    RAISE EXCEPTION
      'Bot campaign tests require an active advertiser-owned tested integration';
  END IF;

  UPDATE public.telegram_advertiser_wizards
  SET status = 'cancelled', updated_at = now(), version = version + 1
  WHERE profile_id = p_profile_id AND status = 'collecting';

  INSERT INTO public.telegram_advertiser_wizards(
    profile_id, telegram_user_id, campaign_type, step, admin_test_mode,
    bot_admin_mode_snapshot
  ) VALUES (
    p_profile_id, p_telegram_user_id, p_campaign_type, 'title',
    v_is_primary AND v_admin_mode AND v_test_mode,
    v_is_primary AND v_admin_mode
  )
  RETURNING id INTO v_id;
  RETURN jsonb_build_object(
    'success', true, 'wizard_id', v_id, 'step', 'title', 'version', 0,
    'admin_test_mode', v_is_primary AND v_admin_mode AND v_test_mode,
    'bot_admin_mode', v_is_primary AND v_admin_mode
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_telegram_advertiser_wizard(uuid, bigint, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_telegram_advertiser_wizard(uuid, bigint, text)
  TO service_role;

CREATE OR REPLACE FUNCTION private.guard_admin_test_wizard_live_submission()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_bot_admin_mode boolean;
  v_bot_test_mode boolean;
  v_is_primary boolean;
BEGIN
  SELECT bot_admin_mode, bot_test_mode
  INTO STRICT v_bot_admin_mode, v_bot_test_mode
  FROM public.platform_settings
  WHERE id = 1
  FOR SHARE;
  v_is_primary := private.is_primary_telegram_bot_admin(
    NEW.profile_id, NEW.telegram_user_id
  );

  IF TG_OP = 'INSERT' THEN
    IF v_is_primary AND NOT v_bot_test_mode THEN
      RAISE EXCEPTION
        'Real Bot Admin campaigns are unavailable until platform-sponsored funding is connected'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.admin_test_mode AND NOT (v_is_primary AND v_bot_admin_mode AND v_bot_test_mode) THEN
      RAISE EXCEPTION 'Test Mode and primary Telegram administrator authorization are required'
        USING ERRCODE = '42501';
    END IF;
    NEW.bot_admin_mode_snapshot := v_is_primary AND v_bot_admin_mode;
    NEW.admin_test_mode := v_is_primary AND v_bot_admin_mode AND v_bot_test_mode;
    RETURN NEW;
  END IF;

  IF OLD.admin_test_mode IS DISTINCT FROM NEW.admin_test_mode
     OR OLD.bot_admin_mode_snapshot IS DISTINCT FROM NEW.bot_admin_mode_snapshot THEN
    RAISE EXCEPTION 'Bot administrator wizard mode snapshots cannot be changed'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.status <> 'cancelled' THEN
    IF OLD.bot_admin_mode_snapshot IS DISTINCT FROM (v_is_primary AND v_bot_admin_mode)
       OR OLD.admin_test_mode IS DISTINCT FROM (v_is_primary AND v_bot_admin_mode AND v_bot_test_mode) THEN
      RAISE EXCEPTION 'Bot administrator identity or mode changed; restart this wizard'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  IF OLD.admin_test_mode AND NEW.campaign_task_id IS NOT NULL THEN
    RAISE EXCEPTION 'Admin test wizards cannot be attached to a live campaign task'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.admin_test_mode AND NEW.status = 'submitted'
     AND NOT EXISTS (
       SELECT 1 FROM private.telegram_admin_test_campaigns
       WHERE wizard_id = OLD.id AND profile_id = OLD.profile_id
         AND telegram_user_id = OLD.telegram_user_id AND test_only
     ) THEN
    RAISE EXCEPTION 'Admin test wizards can only submit isolated test records'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_admin_test_wizard_live_submission
  ON public.telegram_advertiser_wizards;
CREATE TRIGGER guard_admin_test_wizard_live_submission
  BEFORE INSERT OR UPDATE ON public.telegram_advertiser_wizards
  FOR EACH ROW EXECUTE FUNCTION private.guard_admin_test_wizard_live_submission();

CREATE OR REPLACE FUNCTION private.guard_telegram_admin_test_campaign_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_bot_admin_mode boolean;
  v_bot_test_mode boolean;
BEGIN
  SELECT bot_admin_mode, bot_test_mode
  INTO STRICT v_bot_admin_mode, v_bot_test_mode
  FROM public.platform_settings
  WHERE id = 1
  FOR SHARE;

  IF auth.role() IS DISTINCT FROM 'service_role'
     OR NOT v_bot_admin_mode
     OR NOT v_bot_test_mode
     OR NOT private.is_primary_telegram_bot_admin(
       NEW.profile_id, NEW.telegram_user_id
     )
     OR NOT EXISTS (
       SELECT 1
       FROM public.telegram_advertiser_wizards w
       WHERE w.id = NEW.wizard_id
         AND w.profile_id = NEW.profile_id
         AND w.telegram_user_id = NEW.telegram_user_id
         AND w.admin_test_mode
         AND w.bot_admin_mode_snapshot
     ) THEN
    RAISE EXCEPTION 'Test Mode and primary Telegram administrator authorization are required'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_telegram_admin_test_campaign_insert
  ON private.telegram_admin_test_campaigns;
CREATE TRIGGER guard_telegram_admin_test_campaign_insert
  BEFORE INSERT ON private.telegram_admin_test_campaigns
  FOR EACH ROW EXECUTE FUNCTION private.guard_telegram_admin_test_campaign_insert();

REVOKE ALL ON FUNCTION private.guard_admin_test_wizard_live_submission()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.guard_telegram_admin_test_campaign_insert()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.cancel_admin_test_wizards_when_mode_disabled()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF (OLD.bot_admin_mode AND NOT NEW.bot_admin_mode)
     OR (OLD.bot_test_mode AND NOT NEW.bot_test_mode) THEN
    UPDATE public.telegram_advertiser_wizards
    SET status = 'cancelled', version = version + 1, updated_at = now()
    WHERE admin_test_mode
      AND status IN ('collecting', 'saved_draft');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cancel_admin_test_wizards_when_mode_disabled
  ON public.platform_settings;
CREATE TRIGGER cancel_admin_test_wizards_when_mode_disabled
  AFTER UPDATE OF bot_admin_mode, bot_test_mode ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION private.cancel_admin_test_wizards_when_mode_disabled();

REVOKE ALL ON FUNCTION private.cancel_admin_test_wizards_when_mode_disabled()
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

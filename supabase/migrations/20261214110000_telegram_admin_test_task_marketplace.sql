BEGIN;

ALTER TABLE private.telegram_admin_test_campaigns
  DROP CONSTRAINT IF EXISTS telegram_admin_test_campaigns_campaign_type_check,
  ADD CONSTRAINT telegram_admin_test_campaigns_campaign_type_check
    CHECK (campaign_type IN ('channel', 'group', 'bot', 'post_ad')),
  ADD COLUMN IF NOT EXISTS task_category text NOT NULL DEFAULT 'telegram_join'
    CHECK (task_category IN (
      'telegram_join', 'website_visit', 'app_install',
      'social_follow', 'survey', 'custom'
    )),
  ADD COLUMN IF NOT EXISTS destination_url text,
  ADD COLUMN IF NOT EXISTS instructions text,
  ADD COLUMN IF NOT EXISTS verification_configuration jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(verification_configuration) = 'object'),
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled'));

CREATE OR REPLACE FUNCTION private.populate_telegram_admin_test_campaign_task()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_draft jsonb := NEW.configuration;
BEGIN
  NEW.task_category := CASE WHEN NEW.campaign_type = 'post_ad'
    THEN 'website_visit' ELSE 'telegram_join' END;
  NEW.destination_url := COALESCE(
    v_draft->>'destination_url',
    v_draft->>'original_post_url'
  );
  NEW.instructions := COALESCE(
    v_draft->>'instructions',
    CASE WHEN NEW.campaign_type = 'post_ad'
      THEN format(
        'Open the original post and view it for at least %s seconds.',
        COALESCE(v_draft->>'view_seconds', '0')
      )
      ELSE v_draft->>'description'
    END
  );
  NEW.verification_configuration := CASE NEW.campaign_type
    WHEN 'channel' THEN jsonb_build_object(
      'method', 'telegram_membership',
      'chat_id', v_draft->'admin_verification'->>'chat_id',
      'retention_hours', v_draft->>'retention_hours'
    )
    WHEN 'group' THEN jsonb_build_object(
      'method', 'telegram_membership',
      'chat_id', v_draft->>'group_chat_id',
      'retention_hours', v_draft->>'retention_hours'
    )
    WHEN 'post_ad' THEN jsonb_build_object(
      'method', 'post_ad_timer',
      'view_seconds', (v_draft->>'view_seconds')::integer
    )
    ELSE jsonb_build_object(
      'method', 'admin_simulation',
      'objective', v_draft->>'objective'
    )
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS populate_telegram_admin_test_campaign_task
  ON private.telegram_admin_test_campaigns;
CREATE TRIGGER populate_telegram_admin_test_campaign_task
  BEFORE INSERT OR UPDATE OF campaign_type, configuration
  ON private.telegram_admin_test_campaigns
  FOR EACH ROW EXECUTE FUNCTION private.populate_telegram_admin_test_campaign_task();

CREATE TABLE IF NOT EXISTS private.telegram_admin_test_task_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL
    REFERENCES private.telegram_admin_test_campaigns(id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  telegram_user_id bigint NOT NULL CHECK (telegram_user_id > 0),
  status text NOT NULL DEFAULT 'started'
    CHECK (status IN ('started', 'completed', 'cancelled')),
  started_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  completed_at timestamptz,
  verification_evidence jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(verification_evidence) = 'object'),
  UNIQUE (campaign_id, profile_id),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS private.telegram_admin_test_task_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE
    REFERENCES private.telegram_admin_test_task_sessions(id) ON DELETE RESTRICT,
  campaign_id uuid NOT NULL
    REFERENCES private.telegram_admin_test_campaigns(id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  verification_method text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE private.telegram_admin_test_task_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.telegram_admin_test_task_completions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.telegram_admin_test_task_sessions,
  private.telegram_admin_test_task_completions
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON private.telegram_admin_test_task_sessions,
  private.telegram_admin_test_task_completions
  TO service_role;

CREATE OR REPLACE FUNCTION private.current_telegram_bot_test_admin()
RETURNS TABLE(profile_id uuid, telegram_user_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
  SELECT p.id, p.telegram_id
  FROM public.profiles p
  JOIN private.telegram_bot_admin_identity i
    ON i.singleton AND i.telegram_user_id = p.telegram_id
  JOIN public.platform_settings s
    ON s.id = 1 AND s.bot_admin_mode AND s.bot_test_mode
  WHERE p.id = auth.uid()
    AND auth.role() = 'authenticated'
$$;

CREATE OR REPLACE FUNCTION private.enabled_telegram_bot_test_identity(
  p_profile_id uuid
)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
  SELECT p.telegram_id
  FROM public.profiles p
  JOIN private.telegram_bot_admin_identity i
    ON i.singleton AND i.telegram_user_id = p.telegram_id
  JOIN public.platform_settings s
    ON s.id = 1 AND s.bot_admin_mode AND s.bot_test_mode
  WHERE p.id = p_profile_id
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_admin_test_tasks()
RETURNS TABLE(
  id uuid,
  campaign_type text,
  title text,
  description text,
  task_category text,
  destination_url text,
  banner_image text,
  instructions text,
  configuration jsonb,
  verification_configuration jsonb,
  estimated_participants integer,
  session_id uuid,
  session_status text,
  session_started_at timestamptz,
  session_verified_at timestamptz,
  session_completed_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
  SELECT c.id, c.campaign_type,
    COALESCE(c.configuration->>'title', 'Admin test campaign'),
    c.configuration->>'description',
    c.task_category, c.destination_url,
    NULLIF(c.configuration->>'post_image_url', ''),
    c.instructions, c.configuration, c.verification_configuration,
    c.estimated_participants, ts.id, ts.status, ts.started_at,
    ts.verified_at, ts.completed_at
  FROM private.current_telegram_bot_test_admin() a
  JOIN private.telegram_admin_test_campaigns c
    ON c.profile_id = a.profile_id
   AND c.telegram_user_id = a.telegram_user_id
   AND c.test_only AND c.status = 'active'
  LEFT JOIN private.telegram_admin_test_task_sessions ts
    ON ts.campaign_id = c.id AND ts.profile_id = a.profile_id
  ORDER BY c.created_at DESC
$$;

CREATE OR REPLACE FUNCTION public.start_telegram_admin_test_task(
  p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  a record;
  c private.telegram_admin_test_campaigns%ROWTYPE;
  v_session private.telegram_admin_test_task_sessions%ROWTYPE;
BEGIN
  SELECT * INTO a FROM private.current_telegram_bot_test_admin();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Primary Telegram administrator Test Mode is required'
      USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM private.telegram_admin_test_campaigns
  WHERE id = p_campaign_id AND profile_id = a.profile_id
    AND telegram_user_id = a.telegram_user_id
    AND test_only AND status = 'active'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Test campaign is unavailable' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.telegram_admin_test_task_sessions(
    campaign_id, profile_id, telegram_user_id
  ) VALUES (c.id, a.profile_id, a.telegram_user_id)
  ON CONFLICT (campaign_id, profile_id) DO NOTHING;
  SELECT * INTO STRICT v_session
  FROM private.telegram_admin_test_task_sessions
  WHERE campaign_id = c.id AND profile_id = a.profile_id;
  IF v_session.status = 'cancelled' THEN
    RAISE EXCEPTION 'This test task session was cancelled';
  END IF;
  RETURN jsonb_build_object(
    'success', true, 'session_id', v_session.id,
    'status', v_session.status, 'started_at', v_session.started_at,
    'destination_url', c.destination_url,
    'verification_configuration', c.verification_configuration
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_telegram_admin_test_session_context(
  p_session_id uuid,
  p_profile_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_telegram_user_id bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  v_telegram_user_id := private.enabled_telegram_bot_test_identity(p_profile_id);
  IF v_telegram_user_id IS NULL THEN
    RAISE EXCEPTION 'Primary Telegram administrator Test Mode is required'
      USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'session_id', ts.id,
    'profile_id', ts.profile_id,
    'telegram_user_id', ts.telegram_user_id,
    'campaign_type', c.campaign_type,
    'destination_url', c.destination_url,
    'verification_configuration', c.verification_configuration,
    'status', ts.status
  ) INTO v_result
  FROM private.telegram_admin_test_task_sessions ts
  JOIN private.telegram_admin_test_campaigns c
    ON c.id = ts.campaign_id AND c.test_only AND c.status = 'active'
  WHERE ts.profile_id = p_profile_id
    AND ts.telegram_user_id = v_telegram_user_id
    AND ts.id = p_session_id AND ts.status = 'started';
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'Authorized active test session not found'
      USING ERRCODE = '42501';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_telegram_admin_test_verification(
  p_session_id uuid,
  p_profile_id uuid,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_session private.telegram_admin_test_task_sessions%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR p_evidence IS NULL OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Service authentication and verification evidence are required'
      USING ERRCODE = '42501';
  END IF;
  UPDATE private.telegram_admin_test_task_sessions ts
  SET verified_at = COALESCE(ts.verified_at, now()),
      verification_evidence = p_evidence
  FROM public.profiles p
  JOIN private.telegram_bot_admin_identity i
    ON i.singleton AND i.telegram_user_id = p.telegram_id
  JOIN public.platform_settings s
    ON s.id = 1 AND s.bot_admin_mode AND s.bot_test_mode
  JOIN private.telegram_admin_test_campaigns c
    ON c.profile_id = p.id AND c.telegram_user_id = p.telegram_id
   AND c.test_only AND c.status = 'active'
  WHERE ts.id = p_session_id AND ts.profile_id = p_profile_id
    AND p.id = p_profile_id
    AND ts.telegram_user_id = p.telegram_id
    AND ts.campaign_id = c.id
    AND ts.status = 'started'
    AND c.verification_configuration->>'method' = 'telegram_membership'
  RETURNING ts.* INTO v_session;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Test task cannot be marked verified'
      USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'success', true, 'verified_at', v_session.verified_at,
    'evidence', v_session.verification_evidence
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_telegram_admin_test_task(
  p_session_id uuid,
  p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  a record;
  v_session private.telegram_admin_test_task_sessions%ROWTYPE;
  v_campaign private.telegram_admin_test_campaigns%ROWTYPE;
  v_method text;
  v_required_seconds integer;
  v_completion private.telegram_admin_test_task_completions%ROWTYPE;
BEGIN
  SELECT * INTO a FROM private.current_telegram_bot_test_admin();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Primary Telegram administrator Test Mode is required'
      USING ERRCODE = '42501';
  END IF;
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Test completion evidence must be a JSON object'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session FROM private.telegram_admin_test_task_sessions
  WHERE id = p_session_id AND profile_id = a.profile_id
    AND telegram_user_id = a.telegram_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Test task session not found' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT v_campaign FROM private.telegram_admin_test_campaigns
  WHERE id = v_session.campaign_id AND profile_id = a.profile_id
    AND telegram_user_id = a.telegram_user_id AND test_only AND status = 'active'
  FOR SHARE;
  SELECT * INTO v_completion
  FROM private.telegram_admin_test_task_completions
  WHERE session_id = v_session.id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true, 'duplicate', true,
      'completion_id', v_completion.id, 'status', 'completed'
    );
  END IF;
  IF v_session.status <> 'started' THEN
    RAISE EXCEPTION 'Test task session is not completable';
  END IF;

  v_method := v_campaign.verification_configuration->>'method';
  IF v_method = 'telegram_membership' AND v_session.verified_at IS NULL THEN
    RAISE EXCEPTION 'Verify Telegram membership before completing this test task';
  ELSIF v_method = 'post_ad_timer' THEN
    v_required_seconds :=
      (v_campaign.verification_configuration->>'view_seconds')::integer;
    IF v_required_seconds NOT BETWEEN 5 AND 3600
       OR v_session.started_at + make_interval(secs => v_required_seconds) > now() THEN
      RAISE EXCEPTION 'Required Post Ad viewing time has not elapsed';
    END IF;
  ELSIF v_method <> 'admin_simulation' THEN
    RAISE EXCEPTION 'This test campaign verification method is unsupported';
  END IF;

  INSERT INTO private.telegram_admin_test_task_completions(
    session_id, campaign_id, profile_id, verification_method, evidence
  ) VALUES (
    v_session.id, v_campaign.id, a.profile_id, v_method,
    v_session.verification_evidence || p_evidence
  )
  RETURNING * INTO v_completion;
  UPDATE private.telegram_admin_test_task_sessions
  SET status = 'completed', completed_at = now()
  WHERE id = v_session.id
  RETURNING * INTO v_session;
  RETURN jsonb_build_object(
    'success', true, 'completion_id', v_completion.id,
    'status', v_session.status, 'completed_at', v_session.completed_at,
    'rewarded', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.can_use_telegram_admin_post_test_mode(
  p_profile_id uuid,
  p_telegram_user_id bigint
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
  SELECT private.is_primary_telegram_bot_admin(
      p_profile_id, p_telegram_user_id
    )
    AND EXISTS (
      SELECT 1 FROM public.platform_settings
      WHERE id = 1 AND bot_admin_mode AND bot_test_mode
    )
$$;

CREATE OR REPLACE FUNCTION public.start_telegram_post_ad_wizard(
  p_profile_id uuid,
  p_telegram_user_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_wizard_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_profile_id IS NULL OR p_telegram_user_id IS NULL
     OR p_telegram_user_id <= 0
     OR NOT EXISTS (
       SELECT 1 FROM public.profiles
       WHERE id = p_profile_id AND telegram_id = p_telegram_user_id
     )
     OR (
       NOT private.can_use_telegram_admin_post_test_mode(
         p_profile_id, p_telegram_user_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.advertisers
         WHERE user_id = p_profile_id AND status = 'active'
       )
     ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'advertiser_unavailable',
      'error', 'A linked active advertiser account or authorized Test Mode is required'
    );
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
  UPDATE public.telegram_advertiser_wizards
  SET status = 'cancelled', updated_at = now(), version = version + 1
  WHERE profile_id = p_profile_id AND status = 'collecting';

  INSERT INTO public.telegram_advertiser_wizards(
    profile_id, telegram_user_id, campaign_type, step
  ) VALUES (
    p_profile_id, p_telegram_user_id, 'post_ad', 'title'
  )
  RETURNING id INTO v_wizard_id;

  RETURN jsonb_build_object(
    'success', true, 'wizard_id', v_wizard_id, 'step', 'title', 'version', 0
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_telegram_post_ad_wizard(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_wizard_id uuid,
  p_expected_version integer,
  p_step text,
  p_draft jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_row public.telegram_advertiser_wizards%ROWTYPE;
  v_value numeric;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_step IS NULL OR p_step NOT IN (
       'title', 'description', 'original_post_url', 'post_image',
       'reward_fcx', 'view_seconds', 'budget_usd', 'duration_days', 'review'
     )
     OR p_draft IS NULL OR jsonb_typeof(p_draft) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Post Ad wizard data is invalid' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM public.telegram_advertiser_wizards
  WHERE id = p_wizard_id AND profile_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id
    AND campaign_type = 'post_ad'
    AND status = 'collecting'
    AND expires_at > now()
    AND version = p_expected_version
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post Ad wizard is expired, stale, or belongs to another user';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_profile_id AND telegram_id = p_telegram_user_id
  ) OR (
    NOT (
      v_row.admin_test_mode
      AND v_row.bot_admin_mode_snapshot
      AND private.can_use_telegram_admin_post_test_mode(
        p_profile_id, p_telegram_user_id
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.advertisers
      WHERE user_id = p_profile_id AND status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'Linked active advertiser account or authorized Test Mode not found'
      USING ERRCODE = '42501';
  END IF;

  IF p_draft ? 'title'
     AND (jsonb_typeof(p_draft->'title') IS DISTINCT FROM 'string'
       OR length(btrim(p_draft->>'title')) NOT BETWEEN 3 AND 100) THEN
    RAISE EXCEPTION 'Post Ad title must be between 3 and 100 characters' USING ERRCODE = '22023';
  END IF;
  IF p_draft ? 'description'
     AND (jsonb_typeof(p_draft->'description') IS DISTINCT FROM 'string'
       OR length(btrim(p_draft->>'description')) NOT BETWEEN 10 AND 2000) THEN
    RAISE EXCEPTION 'Post Ad description must be between 10 and 2000 characters' USING ERRCODE = '22023';
  END IF;
  IF p_draft ? 'original_post_url'
     AND (jsonb_typeof(p_draft->'original_post_url') IS DISTINCT FROM 'string'
       OR p_draft->>'original_post_url' !~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}([/?#][^[:space:]]*)?$'
       OR p_draft->>'original_post_url' ~* '^https://(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)') THEN
    RAISE EXCEPTION 'Enter a publicly accessible HTTPS post URL' USING ERRCODE = '22023';
  END IF;
  IF p_draft ? 'post_image_url'
     AND jsonb_typeof(p_draft->'post_image_url') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'Post image data is invalid' USING ERRCODE = '22023';
  END IF;
  IF p_draft ? 'reward_fcx' THEN
    IF jsonb_typeof(p_draft->'reward_fcx') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Reward must be a positive FCX amount' USING ERRCODE = '22023';
    END IF;
    v_value := (p_draft->>'reward_fcx')::numeric;
    IF v_value <= 0 OR v_value > 1000000000000 OR v_value <> round(v_value, 4) THEN
      RAISE EXCEPTION 'Reward must be a positive FCX amount with up to 4 decimal places' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_draft ? 'view_seconds'
     AND (jsonb_typeof(p_draft->'view_seconds') IS DISTINCT FROM 'number'
       OR (p_draft->>'view_seconds') !~ '^[0-9]+$'
       OR (p_draft->>'view_seconds')::integer NOT BETWEEN 5 AND 3600) THEN
    RAISE EXCEPTION 'Viewing duration must be a whole number from 5 to 3600 seconds' USING ERRCODE = '22023';
  END IF;
  IF p_draft ? 'budget_usd' THEN
    IF jsonb_typeof(p_draft->'budget_usd') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Campaign budget must be a positive USD amount' USING ERRCODE = '22023';
    END IF;
    v_value := (p_draft->>'budget_usd')::numeric;
    IF v_value <= 0 OR v_value > 1000000000 OR v_value <> round(v_value, 4) THEN
      RAISE EXCEPTION 'Campaign budget must be positive with up to 4 decimal places' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_draft ? 'duration_days'
     AND (jsonb_typeof(p_draft->'duration_days') IS DISTINCT FROM 'number'
       OR (p_draft->>'duration_days') !~ '^[0-9]+$'
       OR (p_draft->>'duration_days')::integer NOT BETWEEN 1 AND 90) THEN
    RAISE EXCEPTION 'Campaign duration must be a whole number from 1 to 90 days' USING ERRCODE = '22023';
  END IF;
  IF p_step = 'review' THEN
    IF jsonb_typeof(p_draft->'title') IS DISTINCT FROM 'string'
       OR length(btrim(p_draft->>'title')) NOT BETWEEN 3 AND 100
       OR jsonb_typeof(p_draft->'description') IS DISTINCT FROM 'string'
       OR length(btrim(p_draft->>'description')) NOT BETWEEN 10 AND 2000
       OR jsonb_typeof(p_draft->'original_post_url') IS DISTINCT FROM 'string'
       OR p_draft->>'original_post_url' !~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}([/?#][^[:space:]]*)?$'
       OR jsonb_typeof(p_draft->'reward_fcx') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_draft->'view_seconds') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_draft->'budget_usd') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_draft->'duration_days') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Complete all required Post Ad fields before review' USING ERRCODE = '22023';
    END IF;
    IF (p_draft->>'reward_fcx')::numeric <= 0
       OR (p_draft->>'reward_fcx')::numeric <> round((p_draft->>'reward_fcx')::numeric, 4)
       OR (p_draft->>'view_seconds') !~ '^[0-9]+$'
       OR (p_draft->>'view_seconds')::integer NOT BETWEEN 5 AND 3600
       OR (p_draft->>'budget_usd')::numeric <= 0
       OR (p_draft->>'budget_usd')::numeric <> round((p_draft->>'budget_usd')::numeric, 4)
       OR (p_draft->>'duration_days') !~ '^[0-9]+$'
       OR (p_draft->>'duration_days')::integer NOT BETWEEN 1 AND 90
       OR (p_draft->>'original_post_url') ~* '^https://(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' THEN
      RAISE EXCEPTION 'Post Ad fields are invalid' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.telegram_advertiser_wizards
  SET step = p_step, draft = p_draft, version = version + 1,
      expires_at = now() + interval '24 hours', updated_at = now()
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'success', true, 'wizard_id', v_row.id, 'step', v_row.step,
    'draft', v_row.draft, 'version', v_row.version
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_telegram_admin_post_test_campaign(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_wizard_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  w public.telegram_advertiser_wizards%ROWTYPE;
  v_test private.telegram_admin_test_campaigns%ROWTYPE;
  v_draft jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR NOT private.is_primary_telegram_bot_admin(p_profile_id, p_telegram_user_id)
     OR NOT EXISTS (
       SELECT 1 FROM public.platform_settings
       WHERE id = 1 AND bot_admin_mode AND bot_test_mode
     ) THEN
    RAISE EXCEPTION 'Bot Admin Mode and Test Mode are required'
      USING ERRCODE = '42501';
  END IF;
  SELECT * INTO w FROM public.telegram_advertiser_wizards
  WHERE id = p_wizard_id AND profile_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id
    AND campaign_type = 'post_ad' AND admin_test_mode
    AND bot_admin_mode_snapshot AND version = p_expected_version
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post Ad test wizard is unavailable or stale'
      USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_test FROM private.telegram_admin_test_campaigns
  WHERE wizard_id = w.id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true, 'duplicate', true,
      'admin_test_campaign_id', v_test.id, 'test_only', true
    );
  END IF;
  IF w.status <> 'collecting' OR w.expires_at <= now() OR w.step <> 'review'
     OR jsonb_typeof(w.draft) IS DISTINCT FROM 'object'
     OR length(btrim(COALESCE(w.draft->>'title', ''))) NOT BETWEEN 3 AND 100
     OR length(btrim(COALESCE(w.draft->>'description', ''))) NOT BETWEEN 10 AND 2000
     OR w.draft->>'original_post_url' !~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}([/?#][^[:space:]]*)?$'
     OR (w.draft->>'reward_fcx')::numeric <= 0
     OR (w.draft->>'view_seconds')::integer NOT BETWEEN 5 AND 3600
     OR (w.draft->>'budget_usd')::numeric <= 0
     OR (w.draft->>'duration_days')::integer NOT BETWEEN 1 AND 90 THEN
    RAISE EXCEPTION 'Post Ad test configuration is incomplete or invalid'
      USING ERRCODE = '22023';
  END IF;

  v_draft := w.draft || jsonb_build_object(
    'admin_test_campaign', true, 'test_only', true,
    'live_delivery', false, 'funding_bypassed', true
  );
  INSERT INTO private.telegram_admin_test_campaigns(
    wizard_id, profile_id, telegram_user_id, campaign_type,
    configuration, estimated_participants
  ) VALUES (
    w.id, p_profile_id, p_telegram_user_id, 'post_ad', v_draft,
    GREATEST(0, floor(
      (w.draft->>'budget_usd')::numeric /
      GREATEST(
        (w.draft->>'reward_fcx')::numeric *
        (SELECT exchange_rate_fcx_usd FROM public.platform_settings WHERE id = 1),
        0.00000001
      )
    ))::integer
  )
  RETURNING * INTO v_test;
  UPDATE public.telegram_advertiser_wizards
  SET status = 'submitted', version = version + 1, updated_at = now()
  WHERE id = w.id;
  RETURN jsonb_build_object(
    'success', true, 'admin_test', true,
    'admin_test_campaign_id', v_test.id,
    'campaign_type', v_test.campaign_type,
    'estimated_participants', v_test.estimated_participants,
    'test_only', true
  );
END;
$$;

REVOKE ALL ON FUNCTION private.current_telegram_bot_test_admin()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.enabled_telegram_bot_test_identity(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_admin_test_tasks()
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_telegram_admin_test_task(uuid)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_telegram_admin_test_task(uuid, jsonb)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_telegram_admin_test_session_context(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_telegram_admin_test_verification(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_telegram_admin_post_test_campaign(uuid, bigint, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_telegram_admin_test_tasks()
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_telegram_admin_test_task(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_telegram_admin_test_task(uuid, jsonb)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_telegram_admin_test_session_context(uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.record_telegram_admin_test_verification(uuid, uuid, jsonb)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_telegram_admin_post_test_campaign(uuid, bigint, uuid, integer)
  TO service_role;

REVOKE ALL ON FUNCTION private.populate_telegram_admin_test_campaign_task()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.can_use_telegram_admin_post_test_mode(uuid, bigint)
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

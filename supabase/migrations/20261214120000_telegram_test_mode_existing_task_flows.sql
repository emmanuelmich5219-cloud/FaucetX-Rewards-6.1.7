Review the existing Telegram Wallet implementation only. Do not rebuild or refactor it.

Verify these two points:

1. Identify the exact database setting/function used to convert Earned FCX and Promotional FCX into USD. Confirm it uses FaucetX's existing configured FCX-to-USD rate and is not hardcoded.
2. Inspect how Advertising Balance is retrieved. Do not silently treat a missing advertiser account or failed database query as a confirmed $0.00 balance. Distinguish a valid zero balance from missing or failed data.

Also confirm:
- Total Assets = Earned FCX USD value + Promotional FCX USD value + Advertising Balance USD value.
- Each balance belongs exclusively to the requesting Telegram user.
- The five Deposit callbacks only return informational responses and cannot create or credit deposits.
- Withdraw remains displayed but unimplemented.
- 🏠 Home is removed only from the primary keyboard.

Make only a necessary minimal correction if a real defect is found. Run focused tests and report exact findings. No production access, migrations, deployment, commit, or push.

BEGIN;

ALTER TABLE public.telegram_task_browse_sessions
  ADD COLUMN IF NOT EXISTS admin_test_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS current_test_campaign_id uuid,
  ADD COLUMN IF NOT EXISTS current_test_task_session_id uuid;

ALTER TABLE private.telegram_post_ad_browse_sessions
  ADD COLUMN IF NOT EXISTS admin_test_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS current_test_campaign_id uuid,
  ADD COLUMN IF NOT EXISTS current_test_task_session_id uuid;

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
      'retention_hours', v_draft->>'retention_hours',
      'retention_required', COALESCE(
        (v_draft->>'retention_required')::boolean,
        COALESCE((v_draft->>'retention_hours')::integer, 0) > 0
      )
    )
    WHEN 'group' THEN jsonb_build_object(
      'method', 'telegram_membership',
      'chat_id', v_draft->>'group_chat_id',
      'retention_hours', v_draft->>'retention_hours',
      'retention_required', COALESCE(
        (v_draft->>'retention_required')::boolean,
        COALESCE((v_draft->>'retention_hours')::integer, 0) > 0
      )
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

CREATE OR REPLACE FUNCTION public.get_telegram_admin_test_tasks_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_category text
)
RETURNS TABLE(
  id uuid,
  campaign_type text,
  title text,
  description text,
  task_category text,
  destination_url text,
  instructions text,
  configuration jsonb,
  verification_configuration jsonb,
  session_id uuid,
  session_status text,
  session_started_at timestamptz,
  session_verified_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR p_category NOT IN ('join_chat', 'message_bot')
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RAISE EXCEPTION 'Primary Telegram administrator Test Mode is required'
      USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.id, c.campaign_type,
    COALESCE(c.configuration->>'title', 'Admin test campaign'),
    c.configuration->>'description', c.task_category, c.destination_url,
    c.instructions, c.configuration, c.verification_configuration,
    ts.id, ts.status, ts.started_at, ts.verified_at
  FROM private.telegram_admin_test_campaigns c
  LEFT JOIN private.telegram_admin_test_task_sessions ts
    ON ts.campaign_id = c.id AND ts.profile_id = p_profile_id
  WHERE c.profile_id = p_profile_id
    AND c.telegram_user_id = p_telegram_user_id
    AND c.test_only AND c.status = 'active'
    AND (
      (p_category = 'join_chat' AND c.campaign_type IN ('channel', 'group'))
      OR (p_category = 'message_bot' AND c.campaign_type = 'bot')
    )
    AND (ts.id IS NULL OR ts.status = 'started')
  ORDER BY c.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_telegram_admin_test_task_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  c private.telegram_admin_test_campaigns%ROWTYPE;
  v_session private.telegram_admin_test_task_sessions%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RAISE EXCEPTION 'Primary Telegram administrator Test Mode is required'
      USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM private.telegram_admin_test_campaigns
  WHERE id = p_campaign_id AND profile_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id
    AND test_only AND status = 'active'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Test campaign is unavailable' USING ERRCODE = '42501';
  END IF;
  INSERT INTO private.telegram_admin_test_task_sessions(
    campaign_id, profile_id, telegram_user_id
  ) VALUES (c.id, p_profile_id, p_telegram_user_id)
  ON CONFLICT (campaign_id, profile_id) DO NOTHING;
  SELECT * INTO STRICT v_session
  FROM private.telegram_admin_test_task_sessions
  WHERE campaign_id = c.id AND profile_id = p_profile_id;
  IF v_session.status <> 'started' THEN
    RAISE EXCEPTION 'This isolated test task is no longer available';
  END IF;
  RETURN jsonb_build_object(
    'success', true, 'campaign_id', c.id, 'session_id', v_session.id,
    'status', v_session.status, 'started_at', v_session.started_at,
    'campaign_type', c.campaign_type,
    'destination_url', c.destination_url,
    'configuration', c.configuration,
    'verification_configuration', c.verification_configuration
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_telegram_admin_test_task_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_session_id uuid,
  p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_previous_role text := current_setting('request.jwt.claim.role', true);
  v_previous_sub text := current_setting('request.jwt.claim.sub', true);
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication is required'
      USING ERRCODE = '42501';
  END IF;
  IF private.enabled_telegram_bot_test_identity(p_profile_id)
       IS DISTINCT FROM p_telegram_user_id THEN
    RAISE EXCEPTION 'Primary Telegram administrator Test Mode is required'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM private.telegram_admin_test_task_sessions ts
    JOIN private.telegram_admin_test_campaigns c
      ON c.id = ts.campaign_id AND c.profile_id = p_profile_id
     AND c.telegram_user_id = p_telegram_user_id
     AND c.test_only AND c.status = 'active'
    WHERE ts.id = p_session_id
      AND ts.profile_id = p_profile_id
      AND ts.telegram_user_id = p_telegram_user_id
  ) THEN
    RAISE EXCEPTION 'Isolated test task session is unavailable'
      USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', p_profile_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    v_result := public.complete_telegram_admin_test_task(p_session_id, p_evidence);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config(
      'request.jwt.claim.sub', COALESCE(v_previous_sub, ''), true
    );
    PERFORM set_config(
      'request.jwt.claim.role', COALESCE(v_previous_role, ''), true
    );
    RAISE;
  END;
  PERFORM set_config(
    'request.jwt.claim.sub', COALESCE(v_previous_sub, ''), true
  );
  PERFORM set_config(
    'request.jwt.claim.role', COALESCE(v_previous_role, ''), true
  );
  RETURN v_result;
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
  v_retention_hours integer;
  v_retention_required boolean;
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
  IF v_method = 'telegram_membership' THEN
    IF v_session.verified_at IS NULL THEN
      RAISE EXCEPTION 'Verify Telegram membership before completing this test task';
    END IF;
    v_retention_hours := COALESCE(
      NULLIF(v_campaign.verification_configuration->>'retention_hours', '')::integer,
      0
    );
    v_retention_required := COALESCE(
      (v_campaign.verification_configuration->>'retention_required')::boolean,
      v_retention_hours > 0
    );
    IF v_retention_required AND (
      v_retention_hours < 1
      OR v_session.verified_at + make_interval(hours => v_retention_hours) > now()
    ) THEN
      RAISE EXCEPTION 'Required Telegram membership retention time has not elapsed';
    END IF;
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
    v_session.id, v_campaign.id, a.profile_id, v_method, p_evidence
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

CREATE OR REPLACE FUNCTION private.telegram_admin_test_post_next(
  p_browse_id uuid,
  p_profile_id uuid,
  p_telegram_user_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  b private.telegram_post_ad_browse_sessions%ROWTYPE;
  c private.telegram_admin_test_campaigns%ROWTYPE;
  v_session private.telegram_admin_test_task_sessions%ROWTYPE;
  v_rate numeric;
  v_campaign jsonb;
BEGIN
  IF private.enabled_telegram_bot_test_identity(p_profile_id)
       IS DISTINCT FROM p_telegram_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Test Mode is disabled or unavailable');
  END IF;
  SELECT * INTO b FROM private.telegram_post_ad_browse_sessions
  WHERE id = p_browse_id AND user_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id
    AND admin_test_mode AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Post Ad browsing session expired');
  END IF;
  IF b.current_test_campaign_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Skip or complete the current test post first');
  END IF;

  SELECT * INTO c
  FROM private.telegram_admin_test_campaigns candidate
  WHERE candidate.profile_id = p_profile_id
    AND candidate.telegram_user_id = p_telegram_user_id
    AND candidate.campaign_type = 'post_ad'
    AND candidate.test_only AND candidate.status = 'active'
    AND NOT (candidate.id = ANY(b.skipped_task_ids))
    AND NOT EXISTS (
      SELECT 1
      FROM private.telegram_admin_test_task_sessions ts
      WHERE ts.campaign_id = candidate.id
        AND ts.profile_id = p_profile_id
        AND ts.status = 'completed'
    )
  ORDER BY candidate.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    UPDATE private.telegram_post_ad_browse_sessions
    SET current_task_id = NULL, current_task_session_id = NULL,
        current_test_campaign_id = NULL, current_test_task_session_id = NULL,
        version = version + 1, updated_at = now()
    WHERE id = b.id
    RETURNING * INTO b;
    RETURN jsonb_build_object(
      'success', true, 'no_posts', true, 'admin_test', true,
      'browse_id', b.id, 'version', b.version
    );
  END IF;

  SELECT exchange_rate_fcx_usd INTO v_rate
  FROM public.platform_settings WHERE id = 1;
  v_campaign := jsonb_build_object(
    'campaign_id', c.id,
    'task_id', c.id,
    'title', c.configuration->>'title',
    'description', c.configuration->>'description',
    'original_post_url', c.destination_url,
    'post_image_url', NULLIF(c.configuration->>'post_image_url', ''),
    'reward_fcx', 0,
    'reward_usd', NULL,
    'view_seconds', (c.verification_configuration->>'view_seconds')::integer,
    'admin_test', true
  );
  UPDATE private.telegram_post_ad_browse_sessions
  SET current_task_id = NULL, current_task_session_id = NULL,
      current_test_campaign_id = c.id, current_test_task_session_id = NULL,
      version = version + 1, updated_at = now()
  WHERE id = b.id
  RETURNING * INTO b;
  RETURN jsonb_build_object(
    'success', true, 'no_posts', false, 'admin_test', true,
    'browse_id', b.id, 'version', b.version, 'campaign', v_campaign
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.telegram_admin_test_post_start_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_browse_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bot Admin Mode and Test Mode are required');
  END IF;
  INSERT INTO private.telegram_post_ad_browse_sessions(
    user_id, telegram_user_id, admin_test_mode
  ) VALUES (p_profile_id, p_telegram_user_id, true)
  RETURNING id INTO v_browse_id;
  RETURN private.telegram_admin_test_post_next(
    v_browse_id, p_profile_id, p_telegram_user_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.telegram_admin_test_post_open_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_browse_id uuid,
  p_version integer
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  b private.telegram_post_ad_browse_sessions%ROWTYPE;
  c private.telegram_admin_test_campaigns%ROWTYPE;
  v_session jsonb;
  v_started jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bot Admin Mode and Test Mode are required');
  END IF;
  SELECT * INTO b FROM private.telegram_post_ad_browse_sessions
  WHERE id = p_browse_id AND user_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id AND admin_test_mode
    AND version = p_version AND expires_at > now()
    AND current_test_campaign_id IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Post Ad button has expired');
  END IF;
  SELECT * INTO STRICT c FROM private.telegram_admin_test_campaigns
  WHERE id = b.current_test_campaign_id AND profile_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id AND campaign_type = 'post_ad'
    AND test_only AND status = 'active';
  v_started := public.start_telegram_admin_test_task_for_bot(
    p_profile_id, p_telegram_user_id, c.id
  );
  IF v_started->>'success' IS DISTINCT FROM 'true' THEN
    RETURN v_started;
  END IF;
  v_session := jsonb_build_object(
    'success', true, 'admin_test', true,
    'browse_id', b.id, 'version', b.version + 1,
    'session_id', v_started->>'session_id',
    'original_post_url', c.destination_url,
    'title', c.configuration->>'title',
    'description', c.configuration->>'description',
    'post_image_url', NULLIF(c.configuration->>'post_image_url', ''),
    'reward_fcx', 0,
    'view_seconds', c.verification_configuration->>'view_seconds'
  );
  UPDATE private.telegram_post_ad_browse_sessions
  SET current_test_task_session_id = (v_started->>'session_id')::uuid,
      version = version + 1, updated_at = now()
  WHERE id = b.id;
  RETURN v_session;
END;
$$;

CREATE OR REPLACE FUNCTION public.telegram_admin_test_post_skip_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_browse_id uuid,
  p_version integer
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  b private.telegram_post_ad_browse_sessions%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bot Admin Mode and Test Mode are required');
  END IF;
  SELECT * INTO b FROM private.telegram_post_ad_browse_sessions
  WHERE id = p_browse_id AND user_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id AND admin_test_mode
    AND version = p_version AND expires_at > now()
    AND current_test_campaign_id IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Post Ad button has expired');
  END IF;
  UPDATE private.telegram_post_ad_browse_sessions
  SET skipped_task_ids = array_append(skipped_task_ids, b.current_test_campaign_id),
      current_test_campaign_id = NULL, current_test_task_session_id = NULL,
      current_task_id = NULL, current_task_session_id = NULL,
      version = version + 1, updated_at = now()
  WHERE id = b.id;
  RETURN private.telegram_admin_test_post_next(
    b.id, p_profile_id, p_telegram_user_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.telegram_admin_test_post_next_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_browse_id uuid,
  p_version integer
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  b private.telegram_post_ad_browse_sessions%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bot Admin Mode and Test Mode are required');
  END IF;
  SELECT * INTO b FROM private.telegram_post_ad_browse_sessions
  WHERE id = p_browse_id AND user_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id AND admin_test_mode
    AND version = p_version AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND OR b.current_test_campaign_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Skip or complete the current test post first');
  END IF;
  RETURN private.telegram_admin_test_post_next(
    b.id, p_profile_id, p_telegram_user_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.telegram_admin_test_post_claim_for_bot(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_browse_id uuid,
  p_version integer
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  b private.telegram_post_ad_browse_sessions%ROWTYPE;
  v_completion jsonb;
  v_next jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR private.enabled_telegram_bot_test_identity(p_profile_id)
        IS DISTINCT FROM p_telegram_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bot Admin Mode and Test Mode are required');
  END IF;
  SELECT * INTO b FROM private.telegram_post_ad_browse_sessions
  WHERE id = p_browse_id AND user_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id AND admin_test_mode
    AND version = p_version AND expires_at > now()
    AND current_test_task_session_id IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Post Ad claim button has expired');
  END IF;
  v_completion := public.complete_telegram_admin_test_task_for_bot(
    p_profile_id,
    p_telegram_user_id,
    b.current_test_task_session_id,
    jsonb_build_object('source', 'telegram_view_post_button')
  );
  IF v_completion->>'success' IS DISTINCT FROM 'true' THEN
    RETURN v_completion;
  END IF;
  UPDATE private.telegram_post_ad_browse_sessions
  SET current_test_campaign_id = NULL, current_test_task_session_id = NULL,
      version = version + 1, updated_at = now()
  WHERE id = b.id;
  v_next := private.telegram_admin_test_post_next(
    b.id, p_profile_id, p_telegram_user_id
  );
  RETURN jsonb_build_object(
    'success', true, 'admin_test', true, 'rewarded', false,
    'completion_id', v_completion->>'completion_id',
    'next', v_next
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.telegram_post_ad_next(
  p_telegram_user_id bigint,
  p_browse_id uuid,
  p_version integer
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_profile_id uuid;
  v_browse private.telegram_post_ad_browse_sessions%ROWTYPE;
BEGIN
  v_profile_id := private.telegram_post_ad_profile(p_telegram_user_id);
  PERFORM set_config('request.jwt.claim.sub', v_profile_id::text, true);
  SELECT * INTO v_browse
  FROM private.telegram_post_ad_browse_sessions
  WHERE id = p_browse_id AND user_id = v_profile_id
    AND telegram_user_id = p_telegram_user_id
    AND version = p_version AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Post Ad browsing session expired');
  END IF;
  IF v_browse.admin_test_mode THEN
    RETURN jsonb_build_object('success', false, 'error', 'Isolated test posts require the active administrator Test Mode');
  END IF;
  IF v_browse.current_task_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Skip or complete the current post first');
  END IF;
  RETURN private.telegram_post_ad_next(
    p_browse_id, v_profile_id, p_telegram_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION private.telegram_admin_test_post_next(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_admin_test_tasks()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_telegram_admin_test_task(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_telegram_admin_test_task(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_telegram_admin_test_session_context(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_telegram_admin_test_tasks_for_bot(uuid, bigint, text),
  public.start_telegram_admin_test_task_for_bot(uuid, bigint, uuid),
  public.complete_telegram_admin_test_task_for_bot(uuid, bigint, uuid, jsonb),
  public.telegram_admin_test_post_start_for_bot(uuid, bigint),
  public.telegram_admin_test_post_open_for_bot(uuid, bigint, uuid, integer),
  public.telegram_admin_test_post_skip_for_bot(uuid, bigint, uuid, integer),
  public.telegram_admin_test_post_next_for_bot(uuid, bigint, uuid, integer),
  public.telegram_admin_test_post_claim_for_bot(uuid, bigint, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_telegram_admin_test_tasks_for_bot(uuid, bigint, text),
  public.start_telegram_admin_test_task_for_bot(uuid, bigint, uuid),
  public.complete_telegram_admin_test_task_for_bot(uuid, bigint, uuid, jsonb),
  public.telegram_admin_test_post_start_for_bot(uuid, bigint),
  public.telegram_admin_test_post_open_for_bot(uuid, bigint, uuid, integer),
  public.telegram_admin_test_post_skip_for_bot(uuid, bigint, uuid, integer),
  public.telegram_admin_test_post_next_for_bot(uuid, bigint, uuid, integer),
  public.telegram_admin_test_post_claim_for_bot(uuid, bigint, uuid, integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

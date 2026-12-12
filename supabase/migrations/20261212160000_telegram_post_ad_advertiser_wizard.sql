ALTER TABLE public.telegram_advertiser_wizards
  DROP CONSTRAINT IF EXISTS telegram_advertiser_wizards_campaign_type_check,
  ADD CONSTRAINT telegram_advertiser_wizards_campaign_type_check
    CHECK (campaign_type IN ('channel', 'group', 'bot', 'post_ad'));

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
  IF p_profile_id IS NULL OR p_telegram_user_id IS NULL OR p_telegram_user_id <= 0
     OR NOT EXISTS (
       SELECT 1 FROM public.profiles
       WHERE id = p_profile_id AND telegram_id = p_telegram_user_id
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.advertisers
       WHERE user_id = p_profile_id AND status = 'active'
     ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'advertiser_unavailable',
      'error', 'A linked Telegram identity and active advertiser account are required'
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
  ) OR NOT EXISTS (
    SELECT 1 FROM public.advertisers
    WHERE user_id = p_profile_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Linked active advertiser account not found' USING ERRCODE = '42501';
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

CREATE OR REPLACE FUNCTION public.cancel_telegram_post_ad_wizard(
  p_profile_id uuid,
  p_telegram_user_id bigint,
  p_wizard_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.telegram_advertiser_wizards
  SET status = 'cancelled', version = version + 1, updated_at = now()
  WHERE id = p_wizard_id AND profile_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id
    AND campaign_type = 'post_ad' AND status = 'collecting';
  RETURN jsonb_build_object('success', true, 'cancelled', FOUND);
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_telegram_post_ad_wizard(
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
  v_wizard public.telegram_advertiser_wizards%ROWTYPE;
  v_result jsonb;
  v_campaign_id uuid;
  v_task_id uuid;
  v_view_seconds integer;
  v_status text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_profile_id AND telegram_id = p_telegram_user_id
  ) OR NOT EXISTS (
    SELECT 1 FROM public.advertisers
    WHERE user_id = p_profile_id AND status = 'active'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'advertiser_unavailable',
      'error', 'A linked Telegram identity and active advertiser account are required'
    );
  END IF;

  SELECT * INTO v_wizard
  FROM public.telegram_advertiser_wizards
  WHERE id = p_wizard_id AND profile_id = p_profile_id
    AND telegram_user_id = p_telegram_user_id AND campaign_type = 'post_ad'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'wizard_unavailable');
  END IF;
  IF v_wizard.status = 'submitted' THEN
    SELECT c.id, c.status INTO v_campaign_id, v_status
    FROM public.sponsored_tasks t
    JOIN public.campaigns c ON c.id = t.campaign_id
    WHERE t.id = v_wizard.campaign_task_id
      AND t.advertiser_id = (SELECT a.id FROM public.advertisers a WHERE a.user_id = p_profile_id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Submitted Post Ad campaign record is unavailable';
    END IF;
    RETURN jsonb_build_object(
      'success', true, 'duplicate', true, 'campaign_id', v_campaign_id,
      'task_id', v_wizard.campaign_task_id, 'status', v_status
    );
  END IF;
  IF v_wizard.status <> 'collecting' OR v_wizard.expires_at <= now()
     OR v_wizard.step <> 'review' OR v_wizard.version <> p_expected_version THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'wizard_stale');
  END IF;

  v_view_seconds := (v_wizard.draft->>'view_seconds')::integer;
  PERFORM set_config('request.jwt.claim.sub', p_profile_id::text, true);
  v_result := public.create_post_ad_campaign(
    v_wizard.draft->>'title',
    v_wizard.draft->>'description',
    v_wizard.draft->>'original_post_url',
    nullif(v_wizard.draft->>'post_image_url', ''),
    (v_wizard.draft->>'reward_fcx')::numeric,
    (v_wizard.draft->>'budget_usd')::numeric,
    (v_wizard.draft->>'duration_days')::integer
  );
  IF v_result->>'success' IS DISTINCT FROM 'true' THEN
    RETURN v_result;
  END IF;

  v_campaign_id := (v_result->>'campaign_id')::uuid;
  v_task_id := (v_result->>'task_id')::uuid;
  UPDATE public.campaigns
  SET post_ad_view_seconds = v_view_seconds, updated_at = now()
  WHERE id = v_campaign_id AND advertiser_id = (
    SELECT id FROM public.advertisers WHERE user_id = p_profile_id
  );
  UPDATE public.sponsored_tasks
  SET instructions = format(
        'Open the original post and view it for at least %s seconds.',
        v_view_seconds
      ),
      task_config = jsonb_set(
        task_config, '{post_ad,view_seconds}', to_jsonb(v_view_seconds), false
      ),
      updated_at = now()
  WHERE id = v_task_id AND advertiser_id = (
    SELECT id FROM public.advertisers WHERE user_id = p_profile_id
  );

  SELECT status INTO v_status FROM public.campaigns WHERE id = v_campaign_id;
  UPDATE public.telegram_advertiser_wizards
  SET status = 'submitted', campaign_task_id = v_task_id,
      version = version + 1, updated_at = now()
  WHERE id = v_wizard.id;

  RETURN v_result || jsonb_build_object(
    'status', v_status, 'campaign_id', v_campaign_id, 'task_id', v_task_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_telegram_post_ad_wizard(uuid, bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_telegram_post_ad_wizard(uuid, bigint, uuid, integer, text, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_telegram_post_ad_wizard(uuid, bigint, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_telegram_post_ad_wizard(uuid, bigint, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_telegram_post_ad_wizard(uuid, bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.save_telegram_post_ad_wizard(uuid, bigint, uuid, integer, text, jsonb)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_telegram_post_ad_wizard(uuid, bigint, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_telegram_post_ad_wizard(uuid, bigint, uuid, integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';

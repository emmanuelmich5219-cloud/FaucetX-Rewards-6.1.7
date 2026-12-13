BEGIN;

CREATE OR REPLACE FUNCTION public.get_admin_user_statistics(
  p_admin_id uuid,
  p_weekly_since timestamptz,
  p_daily_since timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_authorized_id uuid;
  v_role text;
  v_result jsonb;
BEGIN
  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF auth.role() <> 'service_role' THEN
    IF v_caller_id IS NULL
       OR v_caller_id IS DISTINCT FROM p_admin_id
       OR auth.role() <> 'authenticated' THEN
      RAISE EXCEPTION 'Unauthorized';
    END IF;
  END IF;
  v_authorized_id := CASE
    WHEN auth.role() = 'service_role' THEN p_admin_id
    ELSE v_caller_id
  END;

  SELECT role INTO v_role
  FROM public.admin_users
  WHERE user_id = v_authorized_id;

  IF v_role IS NULL
     OR v_role NOT IN ('admin', 'super_admin', 'moderator', 'finance') THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT jsonb_build_object(
    'total_users', count(*),
    'active_now', count(*) FILTER (WHERE last_active_at >= now() - interval '5 minutes'),
    'daily_active', count(*) FILTER (WHERE last_active_at >= p_daily_since),
    'weekly_active', count(*) FILTER (WHERE last_active_at >= p_weekly_since),
    'monthly_active', count(*) FILTER (WHERE last_active_at >= now() - interval '30 days'),
    'new_users_today', count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC')),
    'suspended', count(*) FILTER (WHERE is_banned = true),
    'suspicious', count(*) FILTER (WHERE risk_level IN ('restricted', 'manual_review')),
    'verified', count(*) FILTER (WHERE is_verified = true),
    'earned_balance_total', coalesce(sum(earned_balance), 0),
    'promotional_balance_total', coalesce(sum(promotional_balance), 0)
  ) INTO v_result
  FROM public.profiles;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_user_statistics(uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_user_statistics(uuid, timestamptz, timestamptz)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.verify_ad_view(
  p_ad_view_id uuid,
  p_provider text,
  p_event_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;
  IF p_ad_view_id IS NULL
     OR p_provider NOT IN ('adsgram', 'monetag')
     OR p_event_id IS NULL
     OR length(p_event_id) = 0
     OR length(p_event_id) > 256 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid ad verification request');
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'error', 'Mining boost settlement is disabled pending provider-authenticated verification'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_ad_view(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_ad_view(uuid, text, text)
  TO authenticated;

DO $$
BEGIN
  IF to_regprocedure('public.verify_ad_view(uuid,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.verify_ad_view(uuid,text) FROM PUBLIC, anon, authenticated';
  END IF;
END;
$$;

COMMIT;

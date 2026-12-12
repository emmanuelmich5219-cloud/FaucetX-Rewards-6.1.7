ALTER FUNCTION public.get_admin_user_statistics(uuid, timestamptz, timestamptz)
  SET search_path = pg_catalog, public, private, auth, extensions, pg_temp;
ALTER FUNCTION public.verify_ad_view(uuid, text, text)
  SET search_path = pg_catalog, public, private, auth, extensions, pg_temp;

DO $$
BEGIN
  IF to_regprocedure('public.fcx_transfer(uuid,text,boolean,numeric,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.fcx_transfer(uuid,text,boolean,numeric,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.fcx_transfer(uuid,text,boolean,numeric,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.fcx_transfer(uuid,text,boolean,numeric,text,text) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$$;

BEGIN;

DO $$
BEGIN
  IF to_regprocedure(
    'public.fcx_transfer_v2(uuid,text,boolean,numeric,text,text,uuid)'
  ) IS NULL THEN
    RAISE EXCEPTION 'The idempotent FCX transfer replacement is missing';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.fcx_transfer_v2(
  uuid, text, boolean, numeric, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fcx_transfer_v2(
  uuid, text, boolean, numeric, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fcx_transfer_v2(
  uuid, text, boolean, numeric, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fcx_transfer_v2(
  uuid, text, boolean, numeric, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.fcx_transfer_v2(
  uuid, text, boolean, numeric, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.fcx_transfer_v2(
  uuid, text, boolean, numeric, text, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.credit_advertiser_wallet(uuid, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_advertiser_wallet(uuid, numeric)
  TO service_role;

DO $$
BEGIN
  IF to_regprocedure('public.fcx_transfer(uuid,text,boolean,numeric,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.fcx_transfer(uuid,text,boolean,numeric,text)
      FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.fcx_transfer(uuid,text,boolean,numeric,text)
      TO service_role';
  END IF;
  IF to_regprocedure('public.fcx_transfer(uuid,text,boolean,numeric,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.fcx_transfer(uuid,text,boolean,numeric,text,text)
      FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.fcx_transfer(uuid,text,boolean,numeric,text,text)
      TO service_role';
  END IF;
END;
$$;

COMMIT;

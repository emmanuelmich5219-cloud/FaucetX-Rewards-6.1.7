BEGIN;

ALTER TABLE public.swap_requests
  DROP CONSTRAINT IF EXISTS swap_requests_target_currency_check;

ALTER TABLE public.swap_requests
  ADD CONSTRAINT swap_requests_target_currency_check
  CHECK (target_currency IN ('usdt', 'usdc', 'ton'));

COMMIT;

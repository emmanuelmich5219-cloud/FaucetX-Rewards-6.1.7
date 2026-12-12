#!/usr/bin/env bash
set -euo pipefail

: "${FCX_TRANSFER_TEST_DATABASE_URL:?Set this to a disposable local database URL}"

case "$FCX_TRANSFER_TEST_DATABASE_URL" in
  postgresql://*localhost:*|postgresql://*127.0.0.1:*|postgresql://*@127.0.0.1:*|postgresql://*@localhost:*|postgres://*localhost:*|postgres://*127.0.0.1:*|postgres://*@127.0.0.1:*|postgres://*@localhost:* ) ;;
  *) echo "Refusing to run against a non-local database URL." >&2; exit 2 ;;
esac

sender_id=00000000-0000-0000-0000-000000009401
recipient_id=00000000-0000-0000-0000-000000009402
request_id=00000000-0000-0000-0000-000000009411

psql "$FCX_TRANSFER_TEST_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 <<SQL
BEGIN;
INSERT INTO auth.users (id) VALUES ('$sender_id'), ('$recipient_id')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.profiles (
  id, telegram_id, faucetx_handle, wallet_balance, earned_balance,
  promotional_balance, daily_transfer_limit, daily_transfer_used
) VALUES
  ('$sender_id', 99401, 'fxsender', 100, 100, 20, 1000, 0),
  ('$recipient_id', 99402, 'fxreceiver', 10, 10, 10, 1000, 0)
ON CONFLICT (id) DO UPDATE SET
  wallet_balance = 100,
  earned_balance = 100,
  promotional_balance = 20,
  daily_transfer_used = 0;
COMMIT;
SQL

work_dir=$(mktemp -d)
cleanup() {
  psql "$FCX_TRANSFER_TEST_DATABASE_URL" -Xq -v ON_ERROR_STOP=1 <<SQL >/dev/null || true
DELETE FROM public.fcx_transactions
WHERE user_id IN ('$sender_id', '$recipient_id');
DELETE FROM private.fcx_transfer_requests
WHERE sender_id = '$sender_id';
DELETE FROM public.wallet_audit_logs
WHERE user_id = '$sender_id';
DELETE FROM public.profiles
WHERE id IN ('$sender_id', '$recipient_id');
DELETE FROM auth.users
WHERE id IN ('$sender_id', '$recipient_id');
SQL
  rm -rf -- "$work_dir"
}
trap cleanup EXIT

rpc_call() {
  local key=$1
  psql "$FCX_TRANSFER_TEST_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 <<SQL
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.fcx_transfer_v2(
  '$sender_id'::uuid,
  'fxreceiver',
  false,
  10,
  'earned',
  'concurrency test',
  '$key'::uuid
);
COMMIT;
SQL
}

for i in 1 2 3 4 5 6; do
  rpc_call "$request_id" >"$work_dir/replay-$i" &
done
wait

success_count=$(grep -l '"success": true' "$work_dir"/replay-* | wc -l)
if [ "$success_count" != "6" ]; then
  echo "Concurrent replay did not return success for all requests." >&2
  exit 1
fi
transaction_count=$(grep -h -o '"transaction_id": "[^"]*"' "$work_dir"/replay-* | sort -u | wc -l)
if [ "$transaction_count" != "1" ]; then
  echo "Concurrent replay did not return one shared transaction id." >&2
  exit 1
fi

count=$(psql "$FCX_TRANSFER_TEST_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c \
  "SELECT count(*) FROM public.fcx_transactions WHERE reference_id = '$request_id'")
if [ "$count" != "1" ]; then
  echo "Concurrent replay did not create exactly one outbound ledger row." >&2
  exit 1
fi

sender_balance=$(psql "$FCX_TRANSFER_TEST_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c \
  "SELECT earned_balance FROM public.profiles WHERE id = '$sender_id'")
if ! awk -v balance="$sender_balance" 'BEGIN { exit !(balance >= 0) }'; then
  echo "Concurrent transfer produced a negative earned balance." >&2
  exit 1
fi

for i in $(seq 1 12); do
  printf -v concurrent_request_id '00000000-0000-0000-0000-00000000%04d' "$i"
  rpc_call "$concurrent_request_id" >"$work_dir/concurrent-$i" &
done
wait

success_count=$(grep -l '"success": true' "$work_dir"/concurrent-* | wc -l)
if [ "$success_count" != "9" ]; then
  echo "Concurrent distinct requests did not settle exactly the available balance." >&2
  exit 1
fi

transaction_count=$(psql "$FCX_TRANSFER_TEST_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c \
  "SELECT count(*) FROM public.fcx_transactions
   WHERE user_id = '$sender_id' AND type = 'transfer_out'
     AND reference_id <> '$request_id'")
if [ "$transaction_count" != "9" ]; then
  echo "Concurrent distinct requests created an unexpected number of transfers." >&2
  exit 1
fi

sender_balance=$(psql "$FCX_TRANSFER_TEST_DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c \
  "SELECT earned_balance FROM public.profiles WHERE id = '$sender_id'")
if ! awk -v balance="$sender_balance" 'BEGIN { exit !(balance == 0) }'; then
  echo "Concurrent distinct requests left an unexpected sender balance." >&2
  exit 1
fi

echo "FCX transfer replay and overspend concurrency tests passed."

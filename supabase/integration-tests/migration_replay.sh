#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
temp_root=${TMPDIR:-/tmp}
work_dir=$(mktemp -d "$temp_root/faucetx-migration-replay.XXXXXX")
db_port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')

case "$work_dir" in
  "$temp_root"/faucetx-migration-replay.*) ;;
  *)
    echo "Temporary project path is outside the expected directory." >&2
    exit 2
    ;;
esac

stack_started=0
cleanup() {
  local status=$?
  if [ "$stack_started" -eq 1 ]; then
    env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_DB_PASSWORD \
      -u DEV_DATABASE_URL -u PROD_DATABASE_URL -u DATABASE_URL \
      -u SUPABASE_DB_URL -u POSTGRES_URL \
      npx --yes supabase@latest stop --workdir "$work_dir" --no-backup \
      >/dev/null || status=1
  fi
  rm -rf -- "$work_dir"
  exit "$status"
}
trap cleanup EXIT

mkdir -p "$work_dir/supabase"
cat >"$work_dir/supabase/config.toml" <<EOF
project_id = "faucetx-migration-replay-${db_port}"

[db]
port = ${db_port}
EOF
cp -R "$repo_root/supabase/migrations" "$work_dir/supabase/"
cp -R "$repo_root/supabase/tests" "$work_dir/supabase/"

stack_started=1
env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_DB_PASSWORD \
  -u DEV_DATABASE_URL -u PROD_DATABASE_URL -u DATABASE_URL \
  -u SUPABASE_DB_URL -u POSTGRES_URL \
  npx --yes supabase@latest start \
  --exclude gotrue,realtime,storage-api,imgproxy,kong,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor \
  --workdir "$work_dir"

env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_DB_PASSWORD \
  -u DEV_DATABASE_URL -u PROD_DATABASE_URL -u DATABASE_URL \
  -u SUPABASE_DB_URL -u POSTGRES_URL \
  npx --yes supabase@latest db reset --local --workdir "$work_dir"

container_name="supabase_db_faucetx-migration-replay-${db_port}"
env -u SUPABASE_ACCESS_TOKEN -u SUPABASE_DB_PASSWORD \
  -u DEV_DATABASE_URL -u PROD_DATABASE_URL -u DATABASE_URL \
  -u SUPABASE_DB_URL -u POSTGRES_URL \
  npx --yes supabase@latest test db --workdir "$work_dir" supabase/tests

docker exec -i "$container_name" \
  psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  <"$repo_root/supabase/integration-tests/post_ad_campaigns.sql"

docker exec "$container_name" mkdir -p \
  /tmp/faucetx-migration-replay/integration-tests \
  /tmp/faucetx-migration-replay/migrations
docker cp "$repo_root/supabase/integration-tests/post_ad_migration_replay.sql" \
  "$container_name:/tmp/faucetx-migration-replay/integration-tests/"
docker cp "$repo_root/supabase/migrations/20261211100000_post_ad_campaigns.sql" \
  "$container_name:/tmp/faucetx-migration-replay/migrations/"
docker exec "$container_name" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /tmp/faucetx-migration-replay/integration-tests/post_ad_migration_replay.sql

docker cp "$repo_root/supabase/integration-tests/telegram_post_ad_concurrency.sh" \
  "$container_name:/tmp/telegram_post_ad_concurrency.sh"
docker exec -e TELEGRAM_POST_AD_TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/postgres" \
  "$container_name" bash /tmp/telegram_post_ad_concurrency.sh

docker cp "$repo_root/supabase/migrations/20261212120000_fcx_transfer_balance_types.sql" \
  "$container_name:/tmp/fcx_transfer_balance_types.sql"
docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /tmp/fcx_transfer_balance_types.sql
docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /tmp/fcx_transfer_balance_types.sql
docker cp "$repo_root/supabase/migrations/20261212150000_lock_down_legacy_fcx_transfer.sql" \
  "$container_name:/tmp/lock_down_legacy_fcx_transfer.sql"
docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /tmp/lock_down_legacy_fcx_transfer.sql
docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /tmp/lock_down_legacy_fcx_transfer.sql

for migration_name in \
  20261213030000_reconcile_ton_swap_currency.sql \
  20261213031000_reconcile_wallet_rls.sql \
  20261213032000_preserve_server_fcx_transfer.sql \
  20261213040000_secure_admin_mining_rpcs.sql
do
  docker cp "$repo_root/supabase/migrations/$migration_name" \
    "$container_name:/tmp/$migration_name"
  docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
    -f "/tmp/$migration_name"
  docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
    -f "/tmp/$migration_name"
done

if docker exec -i "$container_name" psql -Xv ON_ERROR_STOP=1 -U postgres -d postgres \
  <<'SQL' >/dev/null 2>&1
BEGIN;
CREATE TABLE private.deliberate_migration_failure_probe (id integer);
SELECT * FROM public.table_that_does_not_exist;
ROLLBACK;
SQL
then
  echo "Deliberate migration failure unexpectedly succeeded." >&2
  exit 1
fi

if docker exec "$container_name" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c "SELECT to_regclass('private.deliberate_migration_failure_probe') IS NULL" | grep -qx t
then
  :
else
  echo "Failed migration left schema objects behind." >&2
  exit 1
fi

docker exec "$container_name" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /tmp/fcx_transfer_balance_types.sql

docker cp "$repo_root/supabase/integration-tests/fcx_transfer_concurrency.sh" \
  "$container_name:/tmp/fcx_transfer_concurrency.sh"
docker exec -e FCX_TRANSFER_TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/postgres" \
  "$container_name" bash /tmp/fcx_transfer_concurrency.sh

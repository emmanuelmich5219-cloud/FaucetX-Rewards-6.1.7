BEGIN;

SELECT plan(41);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009811'),
  ('00000000-0000-0000-0000-000000009812');
INSERT INTO public.profiles (
  id, telegram_id, wallet_balance, total_earned, earned_balance, promotional_balance
) VALUES
  ('00000000-0000-0000-0000-000000009811', 8307302561, 25, 10, 7, 3),
  ('00000000-0000-0000-0000-000000009812', 99812, 30, 20, 2, 4);
INSERT INTO public.advertisers (user_id, status, wallet_balance)
VALUES ('00000000-0000-0000-0000-000000009811', 'pending', 12);
UPDATE public.platform_settings
SET bot_admin_mode = true, bot_test_mode = true, exchange_rate_fcx_usd = 0.001
WHERE id = 1;

CREATE TEMP TABLE admin_test_task_fixture (
  campaign_id uuid,
  session_id uuid,
  completion_id uuid,
  channel_campaign_id uuid,
  channel_session_id uuid,
  bot_campaign_id uuid,
  bot_session_id uuid,
  post_browse_id uuid,
  post_version integer,
  post_start_result jsonb,
  post_open_result jsonb,
  post_claim_result jsonb
);
GRANT SELECT, INSERT, UPDATE ON admin_test_task_fixture TO service_role, authenticated;

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';

SELECT is(
  (public.start_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009811', 8307302561
  )->>'success'),
  'true',
  'primary administrator can start a Post Ad wizard in Test Mode'
);

INSERT INTO admin_test_task_fixture(campaign_id)
SELECT id FROM public.telegram_advertiser_wizards
WHERE profile_id = '00000000-0000-0000-0000-000000009811'
  AND campaign_type = 'post_ad' AND status = 'collecting';

SELECT is(
  (public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    (SELECT campaign_id FROM admin_test_task_fixture),
    0,
    'review',
    jsonb_build_object(
      'title', 'Isolated Post test',
      'description', 'A Post Ad used only to test the isolated admin workflow.',
      'original_post_url', 'https://example.com/public-post',
      'post_image_url', 'https://example.com/post-image.png',
      'reward_fcx', 2,
      'view_seconds', 5,
      'budget_usd', 10,
      'duration_days', 7
    )
  )->>'step'),
  'review',
  'Post Ad test draft uses existing server-side validation'
);

UPDATE admin_test_task_fixture
SET campaign_id = (
  SELECT (public.submit_telegram_admin_post_test_campaign(
    '00000000-0000-0000-0000-000000009811', 8307302561,
    id, version
  )->>'admin_test_campaign_id')::uuid
  FROM public.telegram_advertiser_wizards
  WHERE profile_id = '00000000-0000-0000-0000-000000009811'
    AND campaign_type = 'post_ad'
);

SET LOCAL ROLE postgres;
INSERT INTO public.telegram_advertiser_wizards (
  id, profile_id, telegram_user_id, campaign_type, step, draft, status,
  version, expires_at, admin_test_mode, bot_admin_mode_snapshot
) VALUES
  (
    '00000000-0000-0000-0000-000000009821',
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    'channel',
    'review',
    jsonb_build_object(
      'title', 'Isolated Channel test',
      'description', 'Test membership in the isolated channel.',
      'destination_url', 'https://t.me/FaucetX_test',
      'admin_verification', jsonb_build_object('chat_id', '-1001234567890'),
      'retention_hours', '1'
    ),
    'submitted', 0, now() + interval '1 day', true, true
  ),
  (
    '00000000-0000-0000-0000-000000009822',
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    'bot',
    'review',
    jsonb_build_object(
      'title', 'Isolated Bot test',
      'description', 'Test the existing Message Bot task button.',
      'destination_url', 'https://t.me/FaucetXTestBot',
      'objective', 'start_bot'
    ),
    'submitted', 0, now() + interval '1 day', true, true
  );
INSERT INTO private.telegram_admin_test_campaigns (
  wizard_id, profile_id, telegram_user_id, campaign_type, configuration,
  estimated_participants
) VALUES
  (
    '00000000-0000-0000-0000-000000009821',
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    'channel',
    (SELECT draft FROM public.telegram_advertiser_wizards
     WHERE id = '00000000-0000-0000-0000-000000009821'),
    0
  ),
  (
    '00000000-0000-0000-0000-000000009822',
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    'bot',
    (SELECT draft FROM public.telegram_advertiser_wizards
     WHERE id = '00000000-0000-0000-0000-000000009822'),
    0
  );
UPDATE admin_test_task_fixture
SET channel_campaign_id = (
  SELECT id FROM private.telegram_admin_test_campaigns
  WHERE wizard_id = '00000000-0000-0000-0000-000000009821'
), bot_campaign_id = (
  SELECT id FROM private.telegram_admin_test_campaigns
  WHERE wizard_id = '00000000-0000-0000-0000-000000009822'
);

SELECT is(
  (SELECT task_category FROM private.telegram_admin_test_campaigns
   WHERE id = (SELECT campaign_id FROM admin_test_task_fixture)),
  'website_visit',
  'Post Ad test campaign is stored separately with its existing marketplace category'
);
SELECT is(
  (SELECT destination_url FROM private.telegram_admin_test_campaigns
   WHERE id = (SELECT campaign_id FROM admin_test_task_fixture)),
  'https://example.com/public-post',
  'Post Ad test task retains the public destination'
);
SELECT is(
  (SELECT verification_configuration->>'method'
   FROM private.telegram_admin_test_campaigns
   WHERE id = (SELECT campaign_id FROM admin_test_task_fixture)),
  'post_ad_timer',
  'Post Ad test uses the supported isolated viewing timer'
);
SELECT is(
  (SELECT count(*)::integer FROM public.campaigns c
   JOIN public.advertisers a ON a.id = c.advertiser_id
   WHERE a.user_id = '00000000-0000-0000-0000-000000009811'),
  0,
  'Post Ad test submission does not create a live campaign'
);
SELECT is(
  (SELECT count(*)::integer FROM public.sponsored_tasks t
   JOIN public.advertisers a ON a.id = t.advertiser_id
   WHERE a.user_id = '00000000-0000-0000-0000-000000009811'),
  0,
  'Post Ad test submission does not create a live sponsored task'
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role = 'authenticated';
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000009812';
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks()$$,
  '42501',
  NULL,
  'ordinary users cannot use the retired Mini App test-task retrieval RPC'
);
SELECT throws_ok(
  $$SELECT public.start_telegram_admin_test_task(
      (SELECT campaign_id FROM admin_test_task_fixture)
    )$$,
  '42501',
  NULL,
  'ordinary users cannot start a test task directly'
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000009811';
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks()$$,
  '42501',
  NULL,
  'test tasks are no longer retrieved through a separate Mini App path'
);
SELECT throws_ok(
  $$SELECT public.start_telegram_admin_test_task(
      (SELECT campaign_id FROM admin_test_task_fixture)
    )$$,
  '42501',
  NULL,
  'test tasks cannot be started through the retired Mini App RPC'
);
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks_for_bot(
      '00000000-0000-0000-0000-000000009811', 8307302561, 'join_chat'
    )$$,
  '42501',
  NULL,
  'authenticated clients cannot directly call the Telegram bot test-task RPC'
);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT is(
  (SELECT count(*)::integer FROM public.get_telegram_admin_test_tasks_for_bot(
    '00000000-0000-0000-0000-000000009811', 8307302561, 'join_chat'
  )),
  1,
  'existing Join Chats flow retrieves the isolated channel test task'
);
SELECT is(
  (SELECT count(*)::integer FROM public.get_telegram_admin_test_tasks_for_bot(
    '00000000-0000-0000-0000-000000009811', 8307302561, 'message_bot'
  )),
  1,
  'existing Message Bot flow retrieves the isolated Bot test task'
);
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks_for_bot(
      '00000000-0000-0000-0000-000000009812', 99812, 'join_chat'
    )$$,
  '42501',
  NULL,
  'server-side retrieval rejects an ordinary Telegram identity'
);
UPDATE admin_test_task_fixture
SET channel_session_id = (
  public.start_telegram_admin_test_task_for_bot(
    '00000000-0000-0000-0000-000000009811', 8307302561, channel_campaign_id
  )->>'session_id'
)::uuid,
bot_session_id = (
  public.start_telegram_admin_test_task_for_bot(
    '00000000-0000-0000-0000-000000009811', 8307302561, bot_campaign_id
  )->>'session_id'
)::uuid;
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT status FROM private.telegram_admin_test_task_sessions
   WHERE id = (SELECT channel_session_id FROM admin_test_task_fixture)),
  'started',
  'Join Chats starts a separate test session'
);
SELECT is(
  (SELECT status FROM private.telegram_admin_test_task_sessions
   WHERE id = (SELECT bot_session_id FROM admin_test_task_fixture)),
  'started',
  'Message Bot starts a separate test session'
);
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT is(
  (public.record_telegram_admin_test_verification(
    (SELECT channel_session_id FROM admin_test_task_fixture),
    '00000000-0000-0000-0000-000000009811',
    jsonb_build_object('method', 'telegram_getChatMember')
  )->>'success'),
  'true',
  'Join Chats records existing membership verification in isolation'
);
SELECT throws_ok(
  $$SELECT public.complete_telegram_admin_test_task_for_bot(
      '00000000-0000-0000-0000-000000009811',
      8307302561,
      (SELECT channel_session_id FROM admin_test_task_fixture),
      jsonb_build_object('source', 'telegram_joined_button')
    )$$,
  'P0001',
  NULL,
  'Join Chats cannot complete before its configured retention interval'
);
SET LOCAL ROLE postgres;
UPDATE private.telegram_admin_test_task_sessions
SET verified_at = now() - interval '1 hour'
WHERE id = (SELECT channel_session_id FROM admin_test_task_fixture);
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT is(
  (public.complete_telegram_admin_test_task_for_bot(
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    (SELECT channel_session_id FROM admin_test_task_fixture),
    jsonb_build_object('source', 'telegram_joined_button')
  )->>'rewarded'),
  'false',
  'Join Chats completion through the existing button explicitly creates no reward'
);
SELECT is(
  (public.complete_telegram_admin_test_task_for_bot(
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    (SELECT bot_session_id FROM admin_test_task_fixture),
    jsonb_build_object('source', 'telegram_started_button')
  )->>'rewarded'),
  'false',
  'Message Bot completion through the existing button explicitly creates no reward'
);
SELECT ok(
  (public.complete_telegram_admin_test_task_for_bot(
    '00000000-0000-0000-0000-000000009811',
    8307302561,
    (SELECT bot_session_id FROM admin_test_task_fixture),
    jsonb_build_object('source', 'duplicate_button')
  )->>'duplicate')::boolean,
  'duplicate Message Bot completion is idempotent'
);
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT count(*)::integer FROM private.telegram_admin_test_task_completions
   WHERE session_id IN (
     (SELECT channel_session_id FROM admin_test_task_fixture),
     (SELECT bot_session_id FROM admin_test_task_fixture)
   )),
  2,
  'Join Chats and Message Bot completions stay in isolated completion records'
);
SELECT is(
  (SELECT count(*)::integer FROM public.transactions
   WHERE user_id = '00000000-0000-0000-0000-000000009811'),
  0,
  'existing Telegram task buttons create no normal reward transactions'
);
SELECT is(
  (SELECT wallet_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009811'),
  25::numeric,
  'existing Telegram task buttons do not credit the administrator wallet'
);
SELECT is(
  (SELECT jsonb_build_object(
    'earned', earned_balance,
    'promotional', promotional_balance,
    'total_earned', total_earned
  ) FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009811'),
  jsonb_build_object('earned', 7, 'promotional', 3, 'total_earned', 10),
  'existing Telegram task buttons preserve Earned and Promotional balances'
);
SELECT is(
  (SELECT wallet_balance FROM public.advertisers
   WHERE user_id = '00000000-0000-0000-0000-000000009811'),
  12::numeric,
  'isolated task creation and completion do not deduct advertiser funds'
);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
UPDATE admin_test_task_fixture
SET post_start_result = public.telegram_admin_test_post_start_for_bot(
  '00000000-0000-0000-0000-000000009811', 8307302561
);
UPDATE admin_test_task_fixture
SET post_browse_id = (post_start_result->>'browse_id')::uuid,
    post_version = (post_start_result->>'version')::integer;
SELECT is(
  (SELECT post_start_result->>'admin_test' FROM admin_test_task_fixture),
  'true',
  'View Post entry starts the existing Post Ad flow in isolated Test Mode'
);
UPDATE admin_test_task_fixture
SET post_open_result = public.telegram_admin_test_post_open_for_bot(
  '00000000-0000-0000-0000-000000009811',
  8307302561,
  post_browse_id,
  post_version
);
SELECT is(
  (SELECT post_open_result->>'admin_test' FROM admin_test_task_fixture),
  'true',
  'View Post button opens an isolated server-timed session'
);
UPDATE admin_test_task_fixture
SET post_version = (post_open_result->>'version')::integer
WHERE post_open_result->>'success' = 'true';
SET LOCAL ROLE postgres;
UPDATE private.telegram_admin_test_task_sessions
SET started_at = now() - interval '6 seconds'
WHERE campaign_id = (SELECT campaign_id FROM admin_test_task_fixture);
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
UPDATE admin_test_task_fixture
SET post_claim_result = public.telegram_admin_test_post_claim_for_bot(
  '00000000-0000-0000-0000-000000009811',
  8307302561,
  post_browse_id,
  post_version
);
SELECT is(
  (SELECT post_claim_result->>'rewarded' FROM admin_test_task_fixture),
  'false',
  'View Post claim completes only after the test timer and never settles a reward'
);
UPDATE admin_test_task_fixture
SET post_version = (post_claim_result->'next'->>'version')::integer
WHERE post_claim_result->>'success' = 'true';
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT count(*)::integer FROM private.telegram_admin_test_task_completions
   WHERE campaign_id = (SELECT campaign_id FROM admin_test_task_fixture)),
  1,
  'View Post produces one isolated completion record'
);
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT wallet_balance FROM public.profiles
   WHERE id = '00000000-0000-0000-0000-000000009811'),
  25::numeric,
  'View Post completion leaves the administrator wallet unchanged'
);
SELECT is(
  (SELECT count(*)::integer FROM public.transactions
   WHERE user_id = '00000000-0000-0000-0000-000000009811'),
  0,
  'View Post completion creates no normal reward transaction'
);

UPDATE private.telegram_bot_admin_identity SET telegram_user_id = 99812
WHERE singleton;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks_for_bot(
      '00000000-0000-0000-0000-000000009811', 8307302561, 'join_chat'
    )$$,
  '42501',
  NULL,
  'revoking the primary Telegram identity immediately blocks task retrieval'
);
SELECT throws_ok(
  $$SELECT public.complete_telegram_admin_test_task_for_bot(
      '00000000-0000-0000-0000-000000009811',
      8307302561,
      (SELECT channel_session_id FROM admin_test_task_fixture),
      '{}'::jsonb
    )$$,
  '42501',
  NULL,
  'revoking the primary Telegram identity immediately blocks completion'
);

SET LOCAL ROLE postgres;
UPDATE private.telegram_bot_admin_identity SET telegram_user_id = 8307302561
WHERE singleton;
UPDATE public.platform_settings SET bot_test_mode = false WHERE id = 1;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks_for_bot(
      '00000000-0000-0000-0000-000000009811', 8307302561, 'join_chat'
    )$$,
  '42501',
  NULL,
  'turning Test Mode OFF blocks new Telegram task retrieval'
);
SELECT throws_ok(
  $$SELECT public.complete_telegram_admin_test_task_for_bot(
      '00000000-0000-0000-0000-000000009811',
      8307302561,
      (SELECT bot_session_id FROM admin_test_task_fixture),
      '{}'::jsonb
    )$$,
  '42501',
  NULL,
  'turning Test Mode OFF blocks completion'
);

SET LOCAL ROLE postgres;
UPDATE public.platform_settings
SET bot_admin_mode = false, bot_test_mode = false
WHERE id = 1;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT throws_ok(
  $$SELECT * FROM public.get_telegram_admin_test_tasks_for_bot(
      '00000000-0000-0000-0000-000000009811', 8307302561, 'join_chat'
    )$$,
  '42501',
  NULL,
  'turning Bot Admin Mode OFF blocks test-task retrieval'
);
SELECT throws_ok(
  $$SELECT public.complete_telegram_admin_test_task_for_bot(
      '00000000-0000-0000-0000-000000009811',
      8307302561,
      (SELECT bot_session_id FROM admin_test_task_fixture),
      '{}'::jsonb
    )$$,
  '42501',
  NULL,
  'turning Bot Admin Mode OFF blocks completion'
);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
SELECT is(
  (public.telegram_post_ad_next(
    8307302561,
    (SELECT post_browse_id FROM admin_test_task_fixture),
    (SELECT post_version FROM admin_test_task_fixture)
  )->>'success'),
  'false',
  'stale test-post callbacks cannot enter live Post Ad delivery'
);
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT current_task_id IS NULL
   FROM private.telegram_post_ad_browse_sessions
   WHERE id = (SELECT post_browse_id FROM admin_test_task_fixture)),
  true,
  'rejected stale callbacks do not attach live tasks to a test browse session'
);

SELECT * FROM finish();
ROLLBACK;

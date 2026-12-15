BEGIN;

SELECT plan(11);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009801'),
  ('00000000-0000-0000-0000-000000009802');
INSERT INTO public.profiles (id, telegram_id) VALUES
  ('00000000-0000-0000-0000-000000009801', 8307302561),
  ('00000000-0000-0000-0000-000000009802', 99802);
INSERT INTO public.advertisers (user_id, status)
VALUES ('00000000-0000-0000-0000-000000009802', 'active');

SELECT is(
  (SELECT bot_test_mode FROM public.platform_settings WHERE id = 1),
  false,
  'Test Mode defaults to OFF'
);
SELECT throws_ok(
  $$UPDATE public.platform_settings
    SET bot_test_mode = true, bot_admin_mode = false
    WHERE id = 1$$,
  '23514',
  NULL,
  'database rejects Test Mode when Bot Admin Mode is OFF'
);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';

SELECT is(
  public.telegram_bot_admin_state_for_user(8307302561)->>'test_mode_enabled',
  'false',
  'configured primary identity is not in Test Mode by default'
);
UPDATE public.platform_settings SET bot_admin_mode = true WHERE id = 1;
SELECT is(
  public.telegram_bot_admin_state_for_user(8307302561)->>'mode_enabled',
  'true',
  'Bot Admin Mode can be enabled independently'
);
SELECT is(
  public.telegram_bot_admin_state_for_user(8307302561)->>'test_mode_enabled',
  'falseQa1',
  'Bot Admin Mode ON does not imply Test Mode ON'
);
SELECT throws_ok(
  $$SELECT public.start_telegram_advertiser_wizard(
      '00000000-0000-0000-0000-000000009801', 8307302561, 'channel'
    )$$,
  'P0001',
  'Real Bot Admin campaigns are unavailable until platform-sponsored funding is connected',
  'real administrator campaign creation fails closed without sponsor funding integration'
);

UPDATE public.platform_settings SET bot_test_mode = true WHERE id = 1;
SELECT is(
  public.telegram_bot_admin_state_for_user(8307302561)->>'test_mode_enabled',
  'true',
  'Test Mode is enabled only with Bot Admin Mode'
);
CREATE TEMP TABLE telegram_admin_test_mode_state (
  wizard_id uuid PRIMARY KEY,
  result jsonb NOT NULL
);
INSERT INTO telegram_admin_test_mode_state
SELECT (result->>'wizard_id')::uuid, result
FROM (
  SELECT public.start_telegram_advertiser_wizard(
    '00000000-0000-0000-0000-000000009801', 8307302561, 'channel'
  ) AS result
) started;
SELECT is(
  (SELECT result->>'admin_test_mode' FROM telegram_admin_test_mode_state),
  'true',
  'wizard snapshots actual Test Mode state'
);
SELECT is(
  (SELECT bot_admin_mode_snapshot
   FROM public.telegram_advertiser_wizards
   WHERE id = (SELECT wizard_id FROM telegram_admin_test_mode_state)),
  true,
  'wizard snapshots Bot Admin Mode separately'
);

UPDATE public.platform_settings SET bot_test_mode = false WHERE id = 1;
SELECT is(
  (SELECT status FROM public.telegram_advertiser_wizards
   WHERE id = (SELECT wizard_id FROM telegram_admin_test_mode_state)),
  'cancelled',
  'disabling Test Mode cancels active test wizards'
);
UPDATE public.platform_settings SET bot_admin_mode = false WHERE id = 1;
SELECT is(
  public.telegram_bot_admin_state_for_user(8307302561)->>'mode_enabled',
  'false',
  'Bot Admin Mode OFF returns normal-user state'
);

SELECT * FROM finish();
ROLLBACK;

BEGIN;

SELECT plan(24);

SET LOCAL ROLE postgres;
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000009701'),
  ('00000000-0000-0000-0000-000000009702');
INSERT INTO public.profiles (id, telegram_id) VALUES
  ('00000000-0000-0000-0000-000000009701', 99701),
  ('00000000-0000-0000-0000-000000009702', 99702);
INSERT INTO public.advertisers (user_id, wallet_balance, status)
VALUES ('00000000-0000-0000-0000-000000009701', 0.05, 'active');
UPDATE public.platform_settings
SET minimum_campaign_budget_usd = 0.10, exchange_rate_fcx_usd = 0.001
WHERE id = 1;
CREATE TEMP TABLE post_ad_wizard_test_state (
  wizard_id uuid PRIMARY KEY,
  version integer NOT NULL DEFAULT 0,
  draft jsonb NOT NULL DEFAULT '{}'::jsonb,
  task_id uuid,
  campaign_id uuid,
  submit_result jsonb
);
GRANT SELECT, INSERT, UPDATE ON post_ad_wizard_test_state TO service_role;
GRANT SELECT ON post_ad_wizard_test_state TO authenticated;

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';

SELECT is(
  public.start_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701', 99702
  )->>'success',
  'false',
  'a Telegram ID not linked to the requested profile cannot start a wizard'
);

INSERT INTO post_ad_wizard_test_state (wizard_id)
SELECT (public.start_telegram_post_ad_wizard(
  '00000000-0000-0000-0000-000000009701', 99701
)->>'wizard_id')::uuid;
SELECT is(
  (SELECT count(*) FROM public.telegram_advertiser_wizards
   WHERE id = (SELECT wizard_id FROM post_ad_wizard_test_state)
     AND campaign_type = 'post_ad' AND status = 'collecting'),
  1::bigint,
  'wizard starts in the existing persisted advertiser wizard table'
);
SELECT ok(
  has_function_privilege(
    'service_role',
    'public.submit_telegram_post_ad_wizard(uuid,bigint,uuid,integer)',
    'EXECUTE'
  ),
  'server-side service can submit the Telegram wizard'
);
SELECT ok(
  NOT has_function_privilege(
    'authenticated',
    'public.submit_telegram_post_ad_wizard(uuid,bigint,uuid,integer)',
    'EXECUTE'
  ),
  'authenticated clients cannot directly execute the privileged submission RPC'
);

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701,
    wizard_id, version, 'description',
    jsonb_build_object('title', 'In-chat Post Ad')
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'valid title advances the persisted wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'original_post_url',
    draft || jsonb_build_object(
      'description', 'A sponsored post created using the Telegram bot wizard.'
    )
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'valid description advances the persisted wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'post_image',
    draft || jsonb_build_object(
      'original_post_url', 'https://example.com/telegram-post'
    )
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'valid public HTTPS URL advances the persisted wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'reward_fcx',
    draft || jsonb_build_object('post_image_url', NULL)
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'optional image can be skipped while advancing the wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'view_seconds',
    draft || jsonb_build_object('reward_fcx', 25)
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'valid per-view reward advances the persisted wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'budget_usd',
    draft || jsonb_build_object('view_seconds', 45)
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'valid viewing duration advances the persisted wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'duration_days',
    draft || jsonb_build_object('budget_usd', 0.2)
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'valid campaign budget advances the persisted wizard'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.save_telegram_post_ad_wizard(
    '00000000-0000-0000-0000-000000009701',
    99701, wizard_id, version, 'review',
    draft || jsonb_build_object('duration_days', 7)
  );
SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'complete valid details advance to campaign review'
);
UPDATE post_ad_wizard_test_state
SET version = (submit_result->>'version')::integer,
    draft = submit_result->'draft';

UPDATE post_ad_wizard_test_state
SET submit_result = public.submit_telegram_post_ad_wizard(
  '00000000-0000-0000-0000-000000009701',
  99701, wizard_id, version
);
SELECT is(
  (SELECT submit_result->>'error_code' FROM post_ad_wizard_test_state),
  'insufficient_advertising_balance',
  'insufficient advertising balance prevents campaign submission'
);
SELECT is(
  (SELECT count(*) FROM public.campaigns
   WHERE advertiser_id = (
     SELECT id FROM public.advertisers
     WHERE user_id = '00000000-0000-0000-0000-000000009701'
   )),
  0::bigint,
  'failed funding check creates no campaign and reserves no funds'
);

SET LOCAL ROLE postgres;
UPDATE public.advertisers
SET wallet_balance = 1
WHERE user_id = '00000000-0000-0000-0000-000000009701';
SET LOCAL ROLE service_role;

UPDATE post_ad_wizard_test_state
SET submit_result = public.submit_telegram_post_ad_wizard(
  '00000000-0000-0000-0000-000000009701',
  99701, wizard_id, version
);
UPDATE post_ad_wizard_test_state
SET task_id = (submit_result->>'task_id')::uuid,
    campaign_id = (submit_result->>'campaign_id')::uuid;

SELECT is(
  (SELECT submit_result->>'success' FROM post_ad_wizard_test_state),
  'true',
  'funded campaign submits successfully'
);
SELECT is(
  (SELECT submit_result->>'status' FROM post_ad_wizard_test_state),
  'pending_approval',
  'new campaign is held for administrator approval'
);
SELECT is(
  (SELECT c.post_ad_view_seconds
   FROM public.campaigns c
   WHERE c.id = (SELECT campaign_id FROM post_ad_wizard_test_state)),
  45,
  'selected view duration is stored in the campaign'
);
SELECT is(
  (SELECT t.task_config->'post_ad'->>'view_seconds'
   FROM public.sponsored_tasks t
   WHERE t.id = (SELECT task_id FROM post_ad_wizard_test_state)),
  '45',
  'selected view duration is stored in the reward task configuration'
);
SELECT is(
  (SELECT t.status FROM public.sponsored_tasks t
   WHERE t.id = (SELECT task_id FROM post_ad_wizard_test_state)),
  'pending_approval',
  'pending campaign task is not enabled for reward delivery'
);
SELECT is(
  (SELECT a.wallet_balance FROM public.advertisers a
   WHERE a.user_id = '00000000-0000-0000-0000-000000009701'),
  0.8::numeric,
  'campaign budget is reserved exactly once from the advertiser balance'
);
SET LOCAL ROLE postgres;
SELECT is(
  (SELECT count(*) FROM private.post_ad_financial_ledger
   WHERE campaign_id = (SELECT campaign_id FROM post_ad_wizard_test_state)
     AND entry_type = 'reservation'),
  1::bigint,
  'successful submission creates exactly one reservation ledger entry'
);

SET LOCAL ROLE service_role;
UPDATE post_ad_wizard_test_state
SET submit_result = public.submit_telegram_post_ad_wizard(
  '00000000-0000-0000-0000-000000009701',
  99701, wizard_id, 1
);
SELECT is(
  (SELECT submit_result->>'duplicate' FROM post_ad_wizard_test_state),
  'true',
  'replayed submit callback returns the original campaign'
);
SELECT is(
  (SELECT a.wallet_balance FROM public.advertisers a
   WHERE a.user_id = '00000000-0000-0000-0000-000000009701'),
  0.8::numeric,
  'replayed submit does not reserve advertising funds a second time'
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000009702';
SELECT is(
  (
    SELECT count(*)
    FROM public.get_available_post_ads() AS available(campaign)
    WHERE (available.campaign->>'campaign_id')::uuid =
      (SELECT campaign_id FROM post_ad_wizard_test_state)
  ),
  0::bigint,
  'earning users cannot see pending Post Ad campaigns'
);

SELECT * FROM finish();
ROLLBACK;

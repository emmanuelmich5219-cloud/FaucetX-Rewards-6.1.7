BEGIN;

REVOKE ALL ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.platform_settings TO service_role;
GRANT SELECT (
  id,
  exchange_rate_fcx_usd,
  mining_duration_hours,
  base_mining_reward,
  ad_boost_multiplier,
  daily_bonus_base,
  daily_bonus_max,
  referral_reward_referrer,
  referral_reward_referred,
  min_withdrawal_fcx,
  min_swap_fcx,
  max_daily_swap_fcx,
  swap_fee_percent,
  withdrawal_fee_percent,
  max_mining_level,
  adsgram_enabled,
  monetag_enabled,
  adsgram_block_id,
  monetag_zone_id,
  monetag_sdk_url,
  max_ads_per_session,
  nowpayments_enabled,
  min_deposit_usd,
  platform_fee_percent,
  maintenance_mode,
  advertising_enabled,
  signup_bonus,
  referral_enabled,
  referral_reward_type,
  referral_reward_amount,
  referral_qualification_requirement,
  referral_max_reward,
  referral_multi_level_enabled,
  referral_level_2_reward,
  rewarded_popup_enabled,
  rewarded_popup_global_cooldown_seconds,
  rewarded_popup_individual_cooldown_seconds,
  rewarded_popup_default_reward,
  rewarded_popup_max_ads,
  weekly_leaderboard_enabled,
  weekly_leaderboard_reward_pool,
  weekly_leaderboard_first_reward,
  weekly_leaderboard_second_reward,
  weekly_leaderboard_third_reward,
  weekly_leaderboard_4_10_reward,
  weekly_leaderboard_participation_reward,
  cpx_enabled,
  cpx_reward_share,
  cpx_min_reward,
  cpx_max_reward,
  cpx_daily_reward_limit,
  cpx_cache_seconds,
  telegram_official_channel_url,
  telegram_payment_channel_url,
  mining_boost_enabled,
  mining_boost_reward,
  mining_boost_adsgram_fallback_enabled,
  offerwallme_enabled,
  offerwallme_reward_share,
  offerwallme_reward_value,
  adsgram_task_block_id,
  daily_adsgram_task_enabled,
  daily_monetag_task_enabled,
  telegram_channel_global_cpc_usd,
  telegram_channel_user_reward_usd,
  telegram_channel_base_commission_usd,
  telegram_channel_geography_surcharge_usd,
  telegram_channel_default_retention_hours,
  telegram_channel_min_budget_usd,
  telegram_channel_max_budget_usd,
  telegram_channel_min_participants,
  telegram_channel_max_participants,
  telegram_channel_min_retention_hours,
  telegram_channel_max_retention_hours,
  telegram_chat_minimum_cpc_usd,
  telegram_chat_platform_charge_usd,
  telegram_bot_minimum_cpc_usd,
  telegram_bot_platform_charge_usd
) ON public.platform_settings TO anon, authenticated;

REVOKE SELECT (nowpayments_api_key, nowpayments_ip_secret)
  ON public.platform_settings FROM PUBLIC, anon, authenticated;
ALTER POLICY select_platform_settings ON public.platform_settings
  USING (id = 1);

ALTER VIEW public.public_settings_view SET (security_invoker = true);
ALTER VIEW public.telegram_campaign_pricing_view SET (security_invoker = true);
ALTER VIEW public.leaderboard_view SET (security_invoker = true);
REVOKE ALL ON TABLE public.leaderboard_view FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_user_withdrawal_summary(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = pg_catalog, public, private, auth, extensions, pg_temp
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_level public.user_withdrawal_levels%ROWTYPE;
  v_settings public.withdrawal_level_settings%ROWTYPE;
  v_next_settings public.withdrawal_level_settings%ROWTYPE;
  v_active_referrals integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND (auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'User not found');
  END IF;

  PERFORM public.ensure_user_withdrawal_state(p_user_id);
  SELECT * INTO v_level FROM public.user_withdrawal_levels WHERE user_id = p_user_id;

  SELECT * INTO v_settings
  FROM public.withdrawal_level_settings
  WHERE level = COALESCE(v_level.current_level, 0)
  LIMIT 1;

  SELECT * INTO v_next_settings
  FROM public.withdrawal_level_settings
  WHERE level = COALESCE(v_level.current_level, 0) + 1
  LIMIT 1;

  SELECT count(*) INTO v_active_referrals
  FROM public.referral_relationships
  WHERE referrer_user_id = p_user_id AND status = 'ACTIVE';

  RETURN jsonb_build_object(
    'success', true,
    'user_id', p_user_id,
    'current_level', COALESCE(v_level.current_level, 0),
    'minimum_withdrawal', COALESCE(v_settings.minimum_withdrawal, 0.05),
    'successful_withdrawals_at_level', COALESCE(v_level.successful_withdrawals_at_level, 0),
    'withdrawals_before_upgrade', COALESCE(v_settings.withdrawals_before_upgrade, 5),
    'required_active_referrals', COALESCE(v_next_settings.required_active_referrals, 0),
    'active_referrals', v_active_referrals,
    'next_level', CASE
      WHEN COALESCE(v_level.current_level, 0) < 5
      THEN COALESCE(v_level.current_level, 0) + 1
      ELSE NULL
    END,
    'upgrade_required', COALESCE(v_level.upgrade_required, false),
    'cooldown_until', v_profile.next_withdrawal_available_at,
    'last_successful_withdrawal_at', v_profile.last_successful_withdrawal_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_withdrawal_summary(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_withdrawal_summary(uuid)
  TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_withdrawal_level_status(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_withdrawal_level_status(uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION
  public.ensure_user_withdrawal_state(uuid),
  public.complete_level_upgrade_if_ready(uuid),
  public.record_successful_withdrawal(uuid, numeric, text),
  public.record_successful_withdrawal_once(uuid, numeric, text, text, uuid),
  public.get_withdrawal_eligibility(uuid, text, numeric),
  public.validate_withdrawal_gate(uuid, numeric),
  public.ensure_weekly_leaderboard_period(date),
  public.weekly_leaderboard_scores(date),
  public.settle_weekly_leaderboard_rewards(uuid),
  public.rollover_weekly_leaderboard()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.ensure_user_withdrawal_state(uuid),
  public.complete_level_upgrade_if_ready(uuid),
  public.record_successful_withdrawal(uuid, numeric, text),
  public.record_successful_withdrawal_once(uuid, numeric, text, text, uuid),
  public.get_withdrawal_eligibility(uuid, text, numeric),
  public.validate_withdrawal_gate(uuid, numeric),
  public.ensure_weekly_leaderboard_period(date),
  public.weekly_leaderboard_scores(date),
  public.settle_weekly_leaderboard_rewards(uuid),
  public.rollover_weekly_leaderboard()
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

export interface Profile {
  id: string;
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  photo_url: string | null;
  language_code: string;
  referral_code: string;
  referred_by: string | null;
  wallet_balance: number;
  earned_balance: number;
  promotional_balance: number;
  total_earned: number;
  withdrawal_level: number;
  last_successful_withdrawal_at: string | null;
  next_withdrawal_available_at: string | null;
  upgrade_required: boolean;
  successful_withdrawals_total: number;
  mining_level: number;
  mining_power: number;
  total_mines: number;
  total_ads_watched: number;
  total_tasks_done: number;
  referral_count: number;
  streak_days: number;
  last_bonus_date: string | null;
  is_banned: boolean;
  faucetx_handle: string | null;
  is_verified: boolean;
  wallet_status: 'active' | 'frozen' | 'suspended';
  daily_transfer_limit: number;
  daily_transfer_used: number;
  created_at: string;
  updated_at: string;
  last_active_at: string | null;
  risk_score: number;
  risk_level: 'normal' | 'monitor' | 'restricted' | 'manual_review';
  risk_reasons: Array<{ code: string; detail: string }>;
  risk_updated_at: string | null;
}

export interface WithdrawalLevelSummary {
  current_level: number;
  minimum_withdrawal: number;
  successful_withdrawals_at_level: number;
  withdrawals_before_upgrade: number;
  required_active_referrals: number;
  active_referrals: number;
  next_level: number | null;
  upgrade_required: boolean;
  cooldown_until: string | null;
}

export interface WithdrawalEligibility {
  allowed: boolean;
  reason: string | null;
  level: number;
  minimumWithdrawal: number;
  maximumWithdrawal: number;
  cooldownHours: number;
  successfulWithdrawalsAtLevel: number;
  withdrawalsRequiredAtLevel: number;
  activeReferrals: number;
  activeReferralsRequiredForNextLevel: number;
  nextLevel: number | null;
  cooldownActive: boolean;
  nextWithdrawalAt: string | null;
  earnedBalance: number;
  availableToWithdraw: number;
}

export interface MiningSession {
  id: string;
  user_id: string;
  started_at: string;
  ends_at: string;
  claimed_at: string | null;
  base_reward: number;
  boost_multiplier: number;
  total_reward: number;
  ads_watched: number;
  status: 'active' | 'completed' | 'claimed' | 'expired';
  created_at: string;
}

export interface AdView {
  id: string;
  user_id: string;
  mining_session_id: string | null;
  adsgram_verified: boolean;
  monetag_verified: boolean;
  adsgram_token: string | null;
  monetag_token: string | null;
  reward_amount: number;
  rewarded: boolean;
  provider_order: string;
  completion_count: number;
  completion_provider: 'adsgram' | 'monetag' | null;
  completion_event_ids: string[];
  created_at: string;
  verified_at: string | null;
}

export interface SponsoredTask {
  id: string;
  advertiser_id: string | null;
  campaign_id: string | null;
  title: string;
  description: string | null;
  category: TaskCategory;
  url: string | null;
  banner_image: string | null;
  reward_amount: number;
  task_type: 'visit' | 'join' | 'follow' | 'subscribe' | 'custom';
  target_count: number;
  max_participants: number;
  completed_count: number;
  budget: number;
  spent: number;
  status: TaskStatus;
  verification_method: VerificationMethod;
  secret_code: string | null;
  instructions: string | null;
  task_config?: SponsoredTaskConfig | null;
  starts_at: string;
  expires_at: string | null;
  country_targeting: string[] | null;
  device_targeting: string[] | null;
  created_at: string;
  updated_at: string;
}

export type TaskCategory =
  | 'telegram_join'
  | 'website_visit'
  | 'app_install'
  | 'social_follow'
  | 'survey'
  | 'custom';

export type VerificationMethod =
  | 'automatic'
  | 'manual'
  | 'proof_upload'
  | 'secret_code';

export type BuilderVerificationMethod =
  | 'automatic'
  | 'manual'
  | 'completion_threshold'
  | 'secret_code'
  | 'screenshot_proof'
  | 'postback';

export interface SponsoredTaskConfig {
  version: 1;
  experience: 'watch_earn';
  platform: string;
  subcategory: string;
  channel_campaign?: {
    version: 1;
    campaign_type?: 'channel' | 'group' | 'bot';
    retention_hours?: number;
    retention_required?: boolean;
    pricing_snapshot?: Record<string, number | string>;
  };
  telegram_bot_campaign?: {
    version: 1;
    bot_username: string;
    objective: 'start_bot' | 'complete_interaction' | 'advertiser_action';
    action_description?: string | null;
    affiliate_tracking_status: string;
  };
  post_ad?: {
    version: 1;
    original_post_url: string;
    post_image_url: string | null;
    view_seconds: number;
  };
  reward: {
    bonus_amount: number;
    daily_user_limit: number | null;
    estimated_completion_minutes: number;
    allow_repeats?: boolean;
    max_repeats?: number | null;
  };
  targeting: {
    countries: string[];
    devices: string[];
    audience: 'all' | 'new_users' | 'existing_users';
    user_limit: number | null;
  };
  verification: {
    method: BuilderVerificationMethod;
    proof_mode?: 'text' | 'image' | 'both' | null;
    completion_threshold_seconds: number;
    secret_code?: string | null;
    postback_url: string | null;
    postback_secret?: string | null;
    telegram_chat_id?: string | null;
    telegram_chat_type?: 'channel' | 'group' | 'supergroup' | null;
    telegram_join_url?: string | null;
    telegram_membership_status?: 'any_member' | 'member_only' | null;
    telegram_auto_verification_enabled?: boolean;
    telegram_bot_status?: 'accessible' | 'not_accessible' | 'verification_failed' | null;
    completion_challenge?: string | null;
  };
}

export type TaskSessionStatus =
  | 'in_progress'
  | 'verification'
  | 'verification_failed'
  | 'pending_review'
  | 'retention_pending'
  | 'verified'
  | 'rewarded'
  | 'rejected'
  | 'expired';

export interface TaskSession {
  id: string;
  task_id: string;
  user_id: string;
  status: TaskSessionStatus;
  verification_data: Record<string, unknown> | null;
  proof_url: string | null;
  started_at: string;
  action_opened_at: string | null;
  verification_started_at: string | null;
  verified_at: string | null;
  membership_verified_at?: string | null;
  retention_deadline?: string | null;
  retention_last_checked_at?: string | null;
  rewarded_at: string | null;
  expires_at: string | null;
  attempt_count: number;
  last_error: string | null;
  last_error_code: string | null;
  review_note: string | null;
  repeat_number: number;
  completion_id: string | null;
  reward_amount?: number | null;
  created_at: string;
  updated_at?: string;
  sponsored_tasks?: SponsoredTask | null;
  profiles?: Pick<Profile, 'first_name' | 'last_name' | 'username' | 'photo_url'> | null;
}

export type TaskDisputeStatus =
  | 'under_investigation'
  | 'waiting_for_advertiser'
  | 'escalated'
  | 'resolved_approved'
  | 'resolved_rejected'
  | 'closed';

export interface TaskDispute {
  id: string;
  session_id: string;
  task_id: string;
  user_id: string;
  reward_amount: number;
  reason: string;
  evidence: string | null;
  status: TaskDisputeStatus;
  advertiser_response: string | null;
  admin_response: string | null;
  resolution: string | null;
  evidence_reviewed_at: string | null;
  advertiser_responded_at: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  sponsored_tasks?: SponsoredTask | null;
  task_sessions?: TaskSession | null;
  profiles?: Pick<Profile, 'first_name' | 'last_name' | 'username' | 'photo_url'> | null;
}

export type TaskStatus =
  | 'draft'
  | 'pending_approval'
  | 'active'
  | 'paused'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export interface TaskCompletion {
  id: string;
  user_id: string;
  task_id: string;
  reward_amount: number;
  verified: boolean;
  verification_data: Record<string, unknown> | null;
  repeat_number?: number;
  created_at: string;
  sponsored_tasks?: Pick<SponsoredTask, 'id' | 'title' | 'description' | 'category' | 'banner_image'> | null;
}

export interface DailyBonus {
  id: string;
  user_id: string;
  claim_date: string;
  day_number: number;
  reward_amount: number;
  created_at: string;
}

export interface Referral {
  id: string;
  referrer_id: string;
  referred_id: string;
  reward_amount: number;
  referrer_reward: number;
  referred_reward: number;
  status: 'pending' | 'active' | 'disqualified' | 'completed';
  created_at: string;
}

export interface Transaction {
  id: string;
  user_id: string;
  type: 'mining' | 'ad' | 'task' | 'bonus' | 'referral' | 'withdrawal' | 'adjustment' | 'deposit' | 'penalty';
  amount: number;
  balance_after: number;
  description: string | null;
  reference_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface WithdrawalRequest {
  id: string;
  user_id: string;
  amount_fcx: number;
  amount_usd: number;
  currency: 'USDT' | 'USDC';
  wallet_address: string;
  status: 'pending' | 'approved' | 'rejected' | 'paid' | 'cancelled';
  tx_hash: string | null;
  admin_note: string | null;
  processed_by: string | null;
  processed_at: string | null;
  risk_review_required: boolean;
  risk_score_at_request: number | null;
  risk_reasons_at_request: Array<{ code: string; detail: string }> | null;
  created_at: string;
}

export interface AdminWithdrawal {
  id: string;
  record_type: 'fcx' | 'crypto';
  user_id: string;
  status: 'pending' | 'processing' | 'paid' | 'rejected' | 'cancelled';
  source_status: string;
  amount_fcx: number | null;
  amount_usd: number | null;
  amount: number | null;
  currency: string;
  network: string | null;
  wallet_address: string;
  tx_hash: string | null;
  admin_note: string | null;
  processed_by: string | null;
  processed_at: string | null;
  created_at: string;
  profiles?: { first_name: string | null; username: string | null } | null;
}

export interface Notification {
  id: string;
  user_id: string;
  title: string;
  body: string | null;
  type: 'info' | 'success' | 'warning' | 'error' | 'reward' | 'system';
  is_read: boolean;
  action_url: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface Advertiser {
  id: string;
  user_id: string;
  company_name: string | null;
  contact_email: string | null;
  wallet_balance: number;
  total_spent: number;
  status: 'active' | 'suspended' | 'pending';
  created_at: string;
  updated_at: string;
}

export interface AdvertiserDeposit {
  id: string;
  advertiser_id: string;
  amount_usd: number;
  payment_method: 'crypto' | 'card';
  nowpayments_id: string | null;
  pay_currency: string | null;
  pay_address: string | null;
  payment_url: string | null;
  status: 'pending' | 'confirmed' | 'failed' | 'expired' | 'refunded';
  metadata: Record<string, unknown> | null;
  created_at: string;
  confirmed_at: string | null;
}

export interface Campaign {
  id: string;
  advertiser_id: string;
  name: string;
  description: string | null;
  budget: number;
  spent: number;
  reward_per_action: number;
  action_type: 'view' | 'click' | 'complete' | 'install';
  target_url: string | null;
  impressions: number;
  clicks: number;
  completions: number;
  status: 'draft' | 'pending_approval' | 'active' | 'paused' | 'completed' | 'rejected';
  starts_at: string;
  ends_at: string | null;
  post_image_url?: string | null;
  post_ad_reward_fcx?: number | null;
  post_ad_view_seconds?: number | null;
  post_ad_duration_days?: number | null;
  post_ad_max_views?: number | null;
  post_ad_view_cost_usd?: number | null;
  post_ad_refunded_usd?: number | null;
  created_at: string;
  updated_at: string;
}

export interface PostAdCampaign {
  campaign_id: string;
  task_id: string;
  title: string;
  description: string;
  original_post_url: string;
  post_image_url: string | null;
  reward_fcx: number;
  budget_usd: number;
  completed_views: number;
  max_views: number;
  remaining_views: number;
  ends_at: string | null;
  view_seconds: number;
}

export interface PostAdViewSession extends PostAdCampaign {
  session_id: string;
  status: string;
}

export interface CampaignEvent {
  id: string;
  campaign_id: string;
  user_id: string | null;
  event_type: 'impression' | 'click' | 'complete';
  reward_amount: number;
  created_at: string;
}

export interface PlatformSettings {
  telegram_mini_app_url?: string;
  telegram_official_channel_url?: string;
  telegram_payment_channel_url?: string;
  exchange_rate_fcx_usd: number;
  mining_duration_hours: number;
  base_mining_reward: number;
  daily_bonus_base: number;
  daily_bonus_max: number;
  referral_reward_referrer: number;
  referral_reward_referred: number;
  referral_enabled: boolean;
  referral_reward_type: 'fixed' | 'percentage';
  referral_reward_amount: number;
  referral_qualification_requirement: 'first_earning' | 'manual';
  referral_max_reward: number;
  referral_multi_level_enabled: boolean;
  referral_level_2_reward: number;
  min_withdrawal_fcx: number;
  min_swap_fcx: number;
  withdrawal_fee_percent: number;
  max_mining_level: number;
  adsgram_enabled: boolean;
  monetag_enabled: boolean;
  adsgram_block_id: string;
  adsgram_task_block_id: string;
  daily_missions_enabled?: boolean;
  daily_channel_visit_enabled?: boolean;
  daily_channel_visit_url?: string;
  daily_channel_visit_reward?: number;
  daily_channel_visit_duration_seconds?: number;
  daily_follow_enabled?: boolean;
  daily_follow_chat_id?: string;
  daily_follow_signup_window_days?: number;
  daily_follow_reward?: number;
  daily_reaction_enabled?: boolean;
  daily_reaction_post_id?: string;
  daily_reaction_chat_id?: string;
  daily_reaction_post_url?: string;
  daily_reaction_required_emoji?: string;
  daily_reaction_webhook_ready?: boolean;
  daily_reaction_reward?: number;
  daily_mining_boost_enabled?: boolean;
  daily_mining_boost_reward?: number;
  daily_adsgram_task_enabled?: boolean;
  daily_adsgram_task_reward?: number;
  daily_adsgram_task_daily_limit?: number;
  daily_monetag_task_enabled?: boolean;
  daily_monetag_task_reward?: number;
  daily_monetag_task_sub_zone_id?: string;
  daily_monetag_task_daily_limit?: number;
  daily_referral_enabled?: boolean;
  daily_referral_reward?: number;
  daily_referral_repeat?: boolean;
  monetag_zone_id: string;
  monetag_sdk_url: string;
  ad_boost_multiplier: number;
  max_ads_per_session: number;
  mining_boost_enabled: boolean;
  mining_boost_reward: number;
  nowpayments_enabled: boolean;
  min_deposit_usd: number;
  bot_crypto_enabled?: boolean;
  bot_crypto_min_deposit_usd?: number;
  bot_crypto_max_deposit_usd?: number;
  faucetpay_enabled?: boolean;
  faucetpay_merchant_username?: string | null;
  faucetpay_pricing_currency?: string;
  faucetpay_configuration_ready?: boolean;
  faucetpay_callback_url?: string | null;
  bot_faucetpay_min_deposit_usd?: number;
  bot_faucetpay_max_deposit_usd?: number;
  bot_card_min_deposit_usd?: number;
  telegram_stars_enabled?: boolean;
  telegram_stars_per_usd?: number | null;
  bot_telegram_stars_min_deposit_usd?: number;
  bot_telegram_stars_max_deposit_usd?: number;
  bot_ton_connect_min_deposit_usd?: number;
  ton_connect_enabled?: boolean;
  ton_usdt_enabled?: boolean;
  ton_native_enabled?: boolean;
  ton_connect_min_deposit_usd?: number;
  ton_connect_max_deposit_usd?: number;
  ton_connect_pending_expiry_minutes?: number;
  ton_connect_quote_validity_minutes?: number;
  ton_connect_usdt_usd_rate?: number;
  ton_connect_treasury_address?: string | null;
  ton_connect_configuration_ready?: boolean;
  ton_connect_monitoring_status?: string;
  ton_connect_usdt_jetton_master?: string;
  platform_fee_percent: number;
  telegram_channel_global_cpc_usd: number;
  telegram_channel_user_reward_usd: number;
  telegram_channel_base_commission_usd: number;
  telegram_channel_geography_surcharge_usd: number;
  telegram_chat_minimum_cpc_usd: number;
  telegram_chat_platform_charge_usd: number;
  telegram_bot_minimum_cpc_usd: number;
  telegram_bot_platform_charge_usd: number;
  telegram_channel_default_retention_hours: number;
  minimum_campaign_budget_usd: number;
  bot_admin_mode: boolean;
  bot_test_mode: boolean;
  telegram_channel_min_budget_usd: number;
  telegram_channel_max_budget_usd: number;
  telegram_channel_min_participants: number;
  telegram_channel_max_participants: number;
  telegram_channel_min_retention_hours: number;
  telegram_channel_max_retention_hours: number;
  maintenance_mode: boolean;
  earning_ads_maintenance_mode: boolean;
  advertising_enabled: boolean;
  signup_bonus: number;
  rewarded_popup_enabled: boolean;
  rewarded_popup_global_cooldown_seconds: number;
  rewarded_popup_individual_cooldown_seconds: number;
  rewarded_popup_default_reward: number;
  rewarded_popup_max_ads: number;
  weekly_leaderboard_enabled: boolean;
  weekly_leaderboard_reward_pool: number;
  weekly_leaderboard_first_reward: number;
  weekly_leaderboard_second_reward: number;
  weekly_leaderboard_third_reward: number;
  weekly_leaderboard_4_10_reward: number;
  weekly_leaderboard_participation_reward: number;
  cpx_enabled: boolean;
  cpx_reward_share: number;
  cpx_min_reward: number;
  cpx_max_reward: number;
  cpx_daily_reward_limit: number;
  cpx_cache_seconds: number;
  offerwallme_enabled: boolean;
  offerwallme_reward_share: number;
  offerwallme_reward_value: number;
}

export interface MiningBoostSession {
  id: string;
  user_id: string;
  mining_session_id: string;
  adsgram_status: 'pending' | 'completed' | 'failed' | 'unavailable' | 'skipped';
  monetag_status: 'pending' | 'completed' | 'failed' | 'unavailable' | 'skipped';
  reward_fcx: number;
  boost_multiplier: number | null;
  fallback_enabled: boolean;
  completion_status: 'pending' | 'completed' | 'failed';
  adsgram_event_id: string | null;
  adsgram_started_at: string | null;
  monetag_event_id: string | null;
  monetag_started_at: string | null;
  monetag_callback_received_at: string | null;
  monetag_postback_received_at: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface RewardedPopupAd {
  id: string;
  slot_number: number;
  name: string;
  description: string | null;
  reward_amount: number;
  active: boolean;
  sort_order: number;
  monetag_placement_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface RewardedPopupSession {
  id: string;
  user_id: string;
  ad_id: string;
  status: 'STARTED' | 'PENDING' | 'COMPLETED' | 'REJECTED' | 'EXPIRED';
  started_at: string;
  expires_at: string;
  completed_at: string | null;
  reward_amount: number;
  monetag_event_id: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

export interface AdminUser {
  id: string;
  user_id: string;
  role: 'admin' | 'super_admin' | 'moderator' | 'finance' | 'finance_admin' | 'advertiser_reviewer';
  permissions: string[];
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, unknown> | null;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface FraudFlag {
  id: string;
  user_id: string;
  reason: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  auto_detected: boolean;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface LeaderboardEntry {
  id: string;
  username: string | null;
  first_name: string | null;
  photo_url: string | null;
  wallet_balance: number;
  total_earned: number;
  referral_count: number;
  mining_level: number;
  total_mines: number;
  total_ads_watched: number;
  streak_days: number;
  rank: number;
}

export interface WeeklyLeaderboardEntry {
  rank: number;
  user_id: string;
  username: string | null;
  display_name: string;
  photo_url: string | null;
  weekly_earned: number;
}

export interface WeeklyLeaderboardData {
  period_id: string;
  week_start: string;
  week_end: string;
  top_users: WeeklyLeaderboardEntry[];
  current_user_rank: number | null;
  current_user_weekly_earned: number;
  distance_to_next_rank: number;
}

// ─── FaucetX Pay Types ──────────────────────────────────────────────────────

export interface FaucetXPayHandle {
  id: string;
  user_id: string;
  handle: string;
  created_at: string;
}

export interface WalletContact {
  id: string;
  user_id: string;
  contact_user_id: string;
  contact_handle: string | null;
  contact_display_name: string;
  contact_photo_url: string | null;
  is_favorite: boolean;
  last_interacted: string | null;
  created_at: string;
}

export interface FCXTransaction {
  id: string;
  user_id: string;
  type: 'transfer_in' | 'transfer_out' | 'swap_out' | 'swap_refund' | 'deposit' | 'withdrawal' | 'mining' | 'ad' | 'task' | 'bonus' | 'referral' | 'adjustment' | 'penalty' | 'payment_request';
  amount: number;
  balance_after: number;
  description: string | null;
  reference_id: string | null;
  counterparty_id: string | null;
  counterparty_handle: string | null;
  counterparty_name: string | null;
  status: 'completed' | 'pending' | 'failed';
  note: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface CryptoWallet {
  id: string;
  user_id: string;
  currency: 'USDT' | 'USDC' | 'TON';
  wallet_address: string | null;
  balance: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SwapRequest {
  id: string;
  user_id: string;
  fcx_amount: number;
  fee: number;
  amount_after_fee: number;
  exchange_rate: number;
  estimated_usd: number;
  target_currency: 'usdt' | 'usdc' | 'ton';
  status: 'pending' | 'approved' | 'rejected' | 'completed';
  processed_by: string | null;
  processed_at: string | null;
  tx_hash: string | null;
  created_at: string;
}

export interface CryptoWithdrawalRequest {
  id: string;
  user_id: string;
  currency: 'USDT' | 'USDC' | 'TON';
  network: string;
  amount: number;
  wallet_address: string;
  status: 'pending' | 'processing' | 'completed' | 'rejected';
  tx_hash: string | null;
  admin_note: string | null;
  processed_by: string | null;
  processed_at: string | null;
  risk_review_required: boolean;
  risk_score_at_request: number | null;
  risk_reasons_at_request: Array<{ code: string; detail: string }> | null;
  created_at: string;
}

export interface PaymentRequest {
  id: string;
  requester_id: string;
  requester_handle: string;
  requester_name: string;
  sender_id: string | null;
  amount: number;
  note: string | null;
  status: 'pending' | 'paid' | 'cancelled' | 'expired';
  created_at: string;
  paid_at: string | null;
}

export interface WalletEarnings {
  today: number;
  weekly: number;
  monthly: number;
  mining: number;
  referral: number;
  task: number;
}

export interface SwapSettings {
  exchange_rate_fcx_usd: number;
  min_swap_fcx: number;
  max_daily_swap_fcx: number;
  swap_fee_percent: number;
}

export type WalletTab = 'home' | 'send' | 'request' | 'swap' | 'contacts' | 'history' | 'qr' | 'crypto' | 'withdraw';

export type AppView =
  | 'home'
  | 'mining'
  | 'tasks'
  | 'earn-tasks'
  | 'view-post'
  | 'surveys'
  | 'games'
  | 'offerwalls'
  | 'offerwallme-hosted'
  | 'shortlinks'
  | 'paid-clicks'
  | 'hourly-crown'
  | 'rewards-history'
  | 'wallet'
  | 'referrals'
  | 'leaderboard'
  | 'bonus'
   | 'bonus-code'
  | 'notifications'
  | 'profile'
  | 'settings'
  | 'advertiser'
  | 'admin';


export type AdminTab =
  | 'overview'
  | 'users'
  | 'economy'
  | 'bonus-codes'
  | 'tasks'
  | 'withdrawals'
  | 'swaps'
  | 'advertisers'
  | 'campaigns'
  | 'settings'
  | 'audit'
  | 'fraud'
  | 'rewarded-popup'
  | 'notifications';

// ─── Bonus Codes ─────────────────────────────────────────────────────────────

export type BonusCodeStatus = 'active' | 'inactive' | 'expired';

export interface BonusCode {
  id: string;
  code: string;
  code_normalized: string;
  reward_amount: number;
  max_claims: number;
  total_claims: number;
  max_claims_per_user: number;
  starts_at: string;
  expires_at: string;
  status: BonusCodeStatus;
  description: string | null;
  minimum_account_age_days: number;
  minimum_user_level: number;
  created_at: string;
  updated_at: string;
}

export interface BonusCodeClaim {
  id: string;
  bonus_code_id: string;
  user_id: string;
  code: string;
  reward_amount: number;
  claim_number: number;
  claimed_at: string;
  created_at: string;
  profiles?: {
    first_name: string | null;
    last_name: string | null;
    username: string | null;
    telegram_id: number;
  } | null;
}

export interface BonusCodeRedemptionResult {
  success: boolean;
  error_code?: string;
  error?: string;
  code?: string;
  reward?: number;
  new_balance?: number;
  claim_number?: number;
}

// ─── Survey Rewards ──────────────────────────────────────────────────────────

export interface SurveyReward {
  id: string;
  telegram_id: number;
  provider: string;
  transaction_id: string;
  survey_id: string | null;
  usd_reward: number;
  fcx_reward: number;
  status: 'completed' | 'reversed' | 'pending';
  completed_at: string | null;
  created_at: string;
}

export type AdvertiserTab =
  | 'overview'
  | 'deposit'
  | 'campaigns'
  | 'wallet'
  | 'analytics';

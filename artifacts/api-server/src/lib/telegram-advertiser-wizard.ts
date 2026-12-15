import { getAdminClient } from "./supabaseAdmin.js";
import { telegramInternalServiceOptions } from "./telegram-internal-service.js";
import { logger } from "./logger.js";
import { sendTelegramCampaignMessage } from "./telegram-bot.js";
import {
  makeTelegramCampaignDiagnosticError,
  newTelegramCampaignRequestId,
  safeTelegramCampaignDiagnosticLog,
  telegramCampaignDiagnostic,
} from "./telegram-campaign-diagnostics.js";
import { sendTelegramMessage } from "./telegram-bot.js";
import {
  telegramBotAdminMenu,
  telegramBotAdminModeEnabled,
  telegramBotAdminState,
  telegramBotTestModeEnabled,
  telegramBotUserReplyKeyboard,
} from "./telegram-bot-admin-mode.ts";
import {
  campaignStatusLabel,
  escapeTelegramHtml as escapeHtml,
  formatCampaignDate,
  telegramAdvertiserCampaignDashboard,
  telegramAdvertiserAdminVerificationMessage,
  telegramAdvertiserDraftLabel,
  telegramAdvertiserReviewKeyboard,
  telegramAdvertiserSummary,
  insufficientAdvertisingBalanceMessage,
  minimumCampaignBudgetMessage,
} from "./telegram-advertiser-format.js";
import {
  nextTelegramAdvertiserStep,
  parseTelegramAdvertiserCallback,
  parseTelegramAdvertiserBotLink,
  parseTelegramAdvertiserResponse,
  previousTelegramAdvertiserStep,
  skippedTelegramAdvertiserDraft,
  telegramAdvertiserSkipCode,
  campaignBudgetMeetsMinimum,
} from "./telegram-advertiser-validation.js";
import { handleTelegramAdvertiserCampaignCallback as handleCampaignCallback } from "./telegram-advertiser-callback.js";
import {
  telegramAdvertiserMenu,
  telegramMyAdsComingSoon,
  telegramMyAdsMenu,
} from "./telegram-advertiser-menu.js";

type JsonRecord = Record<string, unknown>;
type Wizard = {
  id: string;
  telegram_user_id: number;
  step: string;
  draft: JsonRecord;
  version: number;
  campaign_type: "channel" | "group" | "bot";
  admin_test_mode?: boolean;
  bot_admin_mode_snapshot?: boolean;
};
type AdvertiserIdentity = {
  admin: ReturnType<typeof getAdminClient>;
  profileId: string;
  advertiserId: string | null;
  botAdminMode: boolean;
  botTestMode: boolean;
};

const controls = {
  keyboard: [["🔙 Back", "❌ Cancel"], ["🏠 Home"]],
  resize_keyboard: true as const,
  is_persistent: true as const,
};

const prompts: Record<string, string> = {
  title: "<b>✏️ Campaign title</b>\n\n<i>Choose a clear name that helps you recognize this campaign.</i>\n\nEnter 3–80 characters.",
  description: "<b>📝 Campaign description</b>\n\n<i>Explain what your campaign promotes in a concise, advertiser-friendly way.</i>\n\nEnter 10–300 characters.",
  destination_url: "<b>🔗 Telegram destination</b>\n\n<i>Send the public Telegram channel or group link that participants should visit.</i>\n\nUse a link such as <code>https://t.me/YourCommunity</code>. Private groups also require their numeric group ID in the next step.",
  group_chat_id: "<b>🆔 Group ID</b>\n\n<i>This helps FaucetX verify membership in the correct group.</i>\n\nEnter the numeric Telegram group or supergroup ID.",
  instructions: "<b>📋 Participant instructions</b>\n\n<i>Tell participants exactly what to do after opening your destination.</i>\n\nEnter 3–1,000 characters.",
  retention_hours: "<b>⏱ Membership retention</b>\n\n<i>Choose how long participants must remain members before receiving a reward.</i>\n\nEnter a whole number within the configured range, or tap <b>⏭️ Skip</b> for no retention requirement. Eligible participants can receive a reward only after successful server-side membership verification.",
  objective: "<b>🎯 Bot campaign objective</b>\n\n<i>Participants start your public Telegram bot and forward one actual message from it to FaucetX Rewards for verification.</i>\n\nThe supported objective is <code>start_bot</code>.",
  budget_usd: "<b>💰 Campaign budget</b>\n\n<i>Choose the total budget for this campaign.</i>\n\nEnter an amount in USD. FaucetX checks configured budget limits and available advertiser funds before submission.",
  cpc_usd: "<b>🧾 Cost per completion</b>\n\n<i>Choose the amount you will pay for each verified completion.</i>\n\nEnter a CPC in USD. The administrator-configured minimum applies.",
  daily_budget_usd: "<b>📆 Daily spending limit</b>\n\n<i>Choose an optional cap on campaign spending per UTC day.</i>\n\nEnter a daily USD limit, or tap <b>⏭️ No Daily Limit</b>.",
  countries: "<b>🌍 Geography targeting</b>\n\n<i>Choose the countries where you want your campaign to appear.</i>\n\nEnter 2-letter country codes separated by commas.\nExamples: <code>US,GB</code> or <code>NG,GH,KE</code>.\n\nTap <b>⏭️ Skip</b> for worldwide targeting.",
  devices: "<b>📱 Device targeting</b>\n\n<i>Choose which supported devices can see your campaign.</i>\n\nEnter <code>mobile</code>, <code>desktop</code> and/or <code>tablet</code>, separated by commas.\nExample: <code>mobile,desktop</code>.\n\nTap <b>⏭️ Skip</b> to allow all supported devices.",
  expires_at: "<b>📅 Campaign end date</b>\n\n<i>Choose when your campaign should stop accepting participants.</i>\n\nEnter a date in <code>YYYY-MM-DD</code> format, or tap <b>⏭️ Skip</b> for no scheduled end date.",
  review: "<b>🔎 Review your campaign</b>\n\n<i>Check the details below, then choose Submit Campaign or Save as Draft.</i>",
};
const unrelatedNavigation = new Set([
  "🏠 Home",
  "💰 Balance",
  "👥 Referral",
  "💸 Start Earning",
  "📢 Join chats",
  "🤖 Message Bot",
  "📊 Ads",
  "📣 New Chats Ad",
  "📢 New Chats Ad",
  "➕ New Ad",
  "📁 My Ads",
  "📊 My Ads",
  "🔙 Back to Ads",
  "🔙 Back to New Ad",
  "🔙 Back to New Chats Ad",
  "📄 New Post Ad",
  "💻 New Surf Ad",
  "🎥 New Video Ad",
  "👨‍💻 New Micro Ad",
  "🖼️ New Banner Ad",
]);

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function controlsForStep(step: string) {
  return controls;
}

function previousStep(wizard: Wizard): string {
  return previousTelegramAdvertiserStep(wizard.campaign_type, wizard.step);
}

function stepMarkup(wizard: Wizard) {
  if (wizard.step === "review") {
    return {
      replyMarkup: telegramAdvertiserReviewKeyboard(wizard.id, wizard.version),
    };
  }
  if (wizard.step === "daily_budget_usd") {
    return {
      replyMarkup: {
        inline_keyboard: [[
          { text: "💰 Set Daily Budget", callback_data: `adw:${wizard.id}:${wizard.version}:setdaily` },
          { text: "⏭️ No Daily Limit", callback_data: `adw:${wizard.id}:${wizard.version}:l` },
        ]],
      },
    };
  }
  if (wizard.step === "verify_admin") {
    return {
      replyMarkup: {
        inline_keyboard: [
          [{ text: "✅ Verify", callback_data: `adw:${wizard.id}:${wizard.version}:verify` }],
          [
            { text: "🔙 Back", callback_data: `adw:${wizard.id}:${wizard.version}:back` },
            { text: "❌ Cancel", callback_data: `adw:${wizard.id}:${wizard.version}:cancel` },
          ],
        ],
      },
    };
  }
  const code = telegramAdvertiserSkipCode(wizard.step);
  if (!code) return { replyMarkup: controlsForStep(wizard.step) };
  return {
    replyMarkup: {
      inline_keyboard: [[{
        text: "⏭️ Skip",
        callback_data: `adw:${wizard.id}:${wizard.version}:${code}`,
      }]],
    },
  };
}

async function sendWizardStep(
  chatId: number,
  linked: NonNullable<Awaited<ReturnType<typeof identity>>>,
  wizard: Wizard,
  prefix = "",
  requestId?: string,
): Promise<void> {
  let reviewDraft = wizard.draft;
  if (wizard.step === "review") {
    const minimumKey = wizard.campaign_type === "bot"
      ? "telegram_bot_minimum_cpc_usd"
      : "telegram_chat_minimum_cpc_usd";
    const platformChargeKey = wizard.campaign_type === "bot"
      ? "telegram_bot_platform_charge_usd"
      : "telegram_chat_platform_charge_usd";
    const { data: settings, error } = await linked.admin.from("platform_settings")
      .select("*")
      .eq("id", 1).maybeSingle();
    if (error || !settings) throw new Error("Unable to load final campaign pricing.");
    const advertiserCpc = Number(wizard.draft.cpc_usd);
    const platformCharge = Number(settings[platformChargeKey as keyof typeof settings]);
    const geographySurcharge = Array.isArray(wizard.draft.countries) &&
      wizard.draft.countries.length > 0
      ? Number(settings.telegram_channel_geography_surcharge_usd)
      : 0;
    reviewDraft = {
      ...wizard.draft,
      pricing_breakdown: {
        minimum_cpc_usd: Math.max(0.005, Number(settings[minimumKey as keyof typeof settings])),
        ...(wizard.campaign_type === "bot"
          ? {}
          : { minimum_campaign_budget_usd: Number(settings.minimum_campaign_budget_usd) }),
        advertiser_cpc_usd: advertiserCpc,
        platform_charge_usd: platformCharge,
        participant_reward_usd: advertiserCpc - platformCharge,
        geography_surcharge_usd: geographySurcharge,
        targeted_cost_usd: advertiserCpc + geographySurcharge,
      },
    };
  }
  const text = wizard.step === "review"
    ? telegramAdvertiserSummary(wizard, reviewDraft)
    : wizard.step === "verify_admin"
      ? await adminVerificationPrompt(linked, wizard, requestId)
      : await promptForStep(linked, wizard);
  const testNotice = wizard.admin_test_mode
    ? "<b>🧪 ADMIN TEST ONLY — NEVER ACTIVATED</b>\n\n<i>This submission is stored separately from live campaigns. No balance, task, delivery, settlement, or financial record will be created.</i>\n\n"
    : "";
  if (wizard.campaign_type === "channel" || wizard.campaign_type === "group") {
    await sendTelegramCampaignMessage(chatId, `${prefix}${testNotice}${text}`, stepMarkup(wizard));
  } else {
    await sendTelegramMessage(chatId, `${prefix}${testNotice}${text}`, stepMarkup(wizard));
  }
  if (wizard.step === "verify_admin") {
    logger.info({ request_id: requestId, stage: "campaign_setup_prompt_sent", action: "telegram_wizard_bot_identity" }, "Telegram campaign setup prompt sent");
  }
}

async function promptForStep(
  linked: NonNullable<Awaited<ReturnType<typeof identity>>>,
  wizard: Wizard,
): Promise<string> {
  if (wizard.step === "retention_hours") {
    const { data, error } = await linked.admin.from("platform_settings")
      .select("telegram_channel_min_retention_hours,telegram_channel_max_retention_hours")
      .eq("id", 1).maybeSingle();
    if (error || !data) throw new Error("Unable to load current Telegram campaign limits.");
    return `<b>⏱ Membership retention</b>\n\n<i>Choose how long participants must remain members before receiving a reward.</i>\n\nEnter a whole number from <code>${escapeHtml(data.telegram_channel_min_retention_hours)}</code> to <code>${escapeHtml(data.telegram_channel_max_retention_hours)}</code> hours, or tap <b>⏭️ Skip</b> for no retention requirement. Eligible participants can receive a reward only after successful server-side membership verification.`;
  }
  if (wizard.step === "budget_usd") {
    const minimumKey = wizard.campaign_type === "bot"
      ? "telegram_channel_min_budget_usd"
      : "minimum_campaign_budget_usd";
    const { data, error } = await linked.admin.from("platform_settings")
      .select(`${minimumKey},telegram_channel_max_budget_usd`)
      .eq("id", 1).maybeSingle();
    if (error || !data) throw new Error("Unable to load current Telegram campaign limits.");
    const minimumBudget = Number(data[minimumKey as keyof typeof data]);
    if (!Number.isFinite(minimumBudget) || minimumBudget <= 0) {
      throw new Error("The current minimum campaign budget is unavailable.");
    }
    if (linked.botTestMode) {
      return `<b>💰 Campaign budget — isolated admin test</b>\n\n<i>Enter a positive USD amount. The configured minimum is waived for this test. No Advertising Balance is required or changed, and this campaign will never be activated for paid delivery.</i>\n\n<b>Maximum campaign budget:</b> $${escapeHtml(data.telegram_channel_max_budget_usd)} USD`;
    }
    if (!linked.advertiserId) throw new Error("An active advertiser account is required for a live campaign.");
    const { data: advertiser, error: advertiserError } = await linked.admin.from("advertisers")
      .select("wallet_balance").eq("id", linked.advertiserId).maybeSingle();
    if (advertiserError || !advertiser) throw new Error("Unable to load your Advertising Balance.");
    return `<b>💰 Campaign budget</b>\n\n<i>Choose the total budget for this campaign.</i>\n\n<b>Minimum campaign budget:</b> $${minimumBudget.toFixed(2)} USD\n<b>Available Advertising Balance:</b> $${escapeHtml(advertiser.wallet_balance)} USD\nEnter an amount from <code>$${minimumBudget.toFixed(2)}</code> to <code>$${escapeHtml(data.telegram_channel_max_budget_usd)}</code> USD. Funds are reserved from your Advertising Balance after campaign approval.`;
  }
  if (wizard.step === "cpc_usd") {
    const minimumKey = wizard.campaign_type === "bot"
      ? "telegram_bot_minimum_cpc_usd"
      : "telegram_chat_minimum_cpc_usd";
    const platformChargeKey = wizard.campaign_type === "bot"
      ? "telegram_bot_platform_charge_usd"
      : "telegram_chat_platform_charge_usd";
    const { data, error } = await linked.admin.from("platform_settings")
      .select(`${minimumKey},${platformChargeKey}`).eq("id", 1).maybeSingle();
    if (error || !data) throw new Error("Unable to load current campaign pricing.");
    const minimum = Math.max(0.005, Number(data[minimumKey as keyof typeof data]));
    const charge = Number(data[platformChargeKey as keyof typeof data]);
    return `<b>🧾 Cost per completion</b>\n\n<i>Choose the advertiser CPC you will pay for each verified completion.</i>\n\n<b>Minimum CPC:</b> $${minimum.toFixed(5)}\n<b>Platform charge:</b> $${charge.toFixed(5)} per verified completion\n<b>Participant reward:</b> Advertiser CPC − platform charge\n<b>Targeted campaign cost:</b> Advertiser CPC + geography surcharge\n\nEnter a CPC with up to five decimal places. The server validates current pricing when you submit.`;
  }
  if (wizard.step === "daily_budget_usd") {
    return `${prompts.daily_budget_usd}\n\nDaily limits reset at 00:00 UTC. Your total campaign budget never resets.`;
  }
  if (wizard.campaign_type === "bot" && wizard.step === "destination_url") {
    return botLinkPrompt();
  }
  return prompts[wizard.step] ?? prompts.title;
}

async function adminVerificationPrompt(
  linked: NonNullable<Awaited<ReturnType<typeof identity>>>,
  wizard: Wizard,
  requestId = newTelegramCampaignRequestId(),
): Promise<string> {
  const action = "telegram_wizard_bot_identity";
  const functionName = "telegram-channel-campaign";
  logger.info({ request_id: requestId, stage: "bot_identity_action_started", action, function_name: functionName }, "Telegram campaign bot identity action started");
  let options: ReturnType<typeof telegramInternalServiceOptions>;
  try {
    options = telegramInternalServiceOptions({
      action: "telegram_wizard_bot_identity",
      telegram_user_id: wizard.telegram_user_id,
      wizard_id: wizard.id,
    }, undefined, requestId);
  } catch (error) {
    throw await makeTelegramCampaignDiagnosticError(error, {
      stage: "internal_authentication_configuration",
      action,
      functionName,
      requestId,
    });
  }
  logger.info({
    request_id: requestId,
    stage: "internal_authentication_request_prepared",
    action,
    function_name: functionName,
    internal_secret_header_present: Boolean(options.headers["x-faucetx-internal-secret"]),
  }, "Telegram campaign internal request prepared");
  logger.info({ request_id: requestId, stage: "edge_function_invocation_started", action, function_name: functionName }, "Telegram campaign Edge Function invocation started");
  let invocation: Awaited<ReturnType<typeof linked.admin.functions.invoke>>;
  try {
    invocation = await linked.admin.functions.invoke(functionName, options);
  } catch (error) {
    throw await makeTelegramCampaignDiagnosticError(error, {
      stage: "edge_function_invocation",
      action,
      functionName,
      requestId,
    });
  }
  const { data, error } = invocation;
  const status = error && typeof error === "object" && "context" in error &&
      error.context instanceof Response
    ? error.context.status
    : 200;
  logger.info({ request_id: requestId, stage: "edge_function_response_received", action, function_name: functionName, http_status: status }, "Telegram campaign Edge Function response received");
  if (error) {
    const diagnostic = await telegramCampaignDiagnostic(error, {
      stage: "bot_identity_retrieval",
      action,
      functionName,
      requestId,
    });
    logger.error(safeTelegramCampaignDiagnosticLog(diagnostic), "Telegram campaign bot identity retrieval failed");
    throw await makeTelegramCampaignDiagnosticError(error, {
      stage: "bot_identity_retrieval",
      action,
      functionName,
      requestId,
    });
  }
  if (!isRecord(data) || data.success !== true ||
      typeof data.bot_username !== "string" ||
      !/^[A-Za-z0-9_]{5,32}$/.test(data.bot_username)) {
    const responseStatus = isRecord(data) && typeof data.http_status === "number"
      ? data.http_status
      : 502;
    const response = new Response(JSON.stringify(data ?? { error: "Invalid bot identity response." }), {
      status: responseStatus,
      headers: { "Content-Type": "application/json" },
    });
    const responseError = Object.assign(
      new Error(isRecord(data) && typeof data.error === "string" ? data.error : "Invalid bot identity response."),
      { context: response },
    );
    throw await makeTelegramCampaignDiagnosticError(responseError, {
      stage: isRecord(data) && typeof data.stage === "string" ? data.stage : "bot_identity_response_validation",
      action,
      functionName,
      requestId: isRecord(data) && typeof data.request_id === "string" ? data.request_id : requestId,
    });
  }
  logger.info({ request_id: requestId, stage: "bot_identity_retrieved", action, function_name: functionName }, "Telegram campaign bot identity retrieved");
  return telegramAdvertiserAdminVerificationMessage(data.bot_username);
}

function botLinkPrompt(): string {
  return "<b>🤖 Telegram bot link</b>\n\n<i>Send the public link of the bot you want to promote.</i>\n\nExample: <code>https://t.me/YourExampleBot</code>\n\nOnly a public Telegram Bot link is needed. Never provide a bot token or integration secret. Channel, group and invite links cannot be used here.";
}

async function identity(telegramId: number, allowBotAdminTest = false): Promise<AdvertiserIdentity | null> {
  const admin = getAdminClient();
  const { data: profile, error } = await admin.from("profiles").select("id").eq("telegram_id", telegramId).maybeSingle();
  if (error) throw Object.assign(new Error(error.message), {
    code: error.code,
    database_code: error.code,
    database_message: error.message,
    stage: "profile_lookup",
  });
  if (!profile) return null;
  const botAdminState = allowBotAdminTest
    ? await telegramBotAdminState(telegramId, admin)
    : null;
  const botAdminMode = botAdminState?.modeEnabled ?? false;
  const botTestMode = botAdminState?.testModeEnabled ?? false;
  const { data: advertiser, error: advertiserError } = await admin.from("advertisers")
    .select("id,status").eq("user_id", profile.id).maybeSingle();
  if (advertiserError) throw Object.assign(new Error(advertiserError.message), {
    code: advertiserError.code,
    database_code: advertiserError.code,
    database_message: advertiserError.message,
    stage: "advertiser_lookup",
  });
  const advertiserId = advertiser?.status === "active" ? advertiser.id as string : null;
  if (!advertiserId && !botAdminMode) return null;
  return {
    admin,
    profileId: profile.id as string,
    advertiserId,
    botAdminMode,
    botTestMode,
  };
}

function wizardModeMatchesCurrentState(
  wizard: Wizard,
  linked: NonNullable<Awaited<ReturnType<typeof identity>>>,
): boolean {
  return Boolean(wizard.bot_admin_mode_snapshot) === linked.botAdminMode &&
    Boolean(wizard.admin_test_mode) === linked.botTestMode;
}

async function activeWizard(
  telegramId: number,
  requestId?: string,
  allowBotAdminTest = false,
): Promise<{ identity: NonNullable<Awaited<ReturnType<typeof identity>>>; wizard: Wizard } | null> {
  const linked = await identity(telegramId, allowBotAdminTest);
  if (!linked) return null;
  logger.info({ request_id: requestId, stage: "existing_draft_check_started", action: "telegram_wizard_resume" }, "Telegram campaign draft check started");
  const { data, error } = await linked.admin.from("telegram_advertiser_wizards")
    .select("id,telegram_user_id,step,draft,version,campaign_type,admin_test_mode,bot_admin_mode_snapshot")
    .eq("profile_id", linked.profileId).eq("telegram_user_id", telegramId)
    .eq("status", "collecting").gt("expires_at", new Date().toISOString()).maybeSingle();
  if (error) throw Object.assign(new Error(error.message), {
    code: error.code,
    database_code: error.code,
    database_message: error.message,
    stage: "draft_recovery",
  });
  logger.info({ request_id: requestId, stage: "existing_draft_check_completed", action: "telegram_wizard_resume", draft_found: Boolean(data) }, "Telegram campaign draft check completed");
  if (!data || !isRecord(data.draft)) return null;
  const wizard = data as Wizard;
  if (!wizardModeMatchesCurrentState(wizard, linked)) return null;
  return { identity: linked, wizard };
}

async function saveWizard(
  identityData: NonNullable<Awaited<ReturnType<typeof identity>>>,
  telegramId: number,
  wizard: Wizard,
  step: string,
  draft: JsonRecord,
): Promise<Wizard> {
  const { data, error } = await identityData.admin.rpc("save_telegram_advertiser_wizard", {
    p_profile_id: identityData.profileId,
    p_telegram_user_id: telegramId,
    p_wizard_id: wizard.id,
    p_expected_version: wizard.version,
    p_step: step,
    p_draft: draft,
  });
  if (error || !isRecord(data)) {
    throw Object.assign(new Error(error?.message ?? "Unable to save campaign progress. Please retry the current step."), {
      ...(error?.code ? { code: error.code, database_code: error.code } : {}),
      ...(error?.message ? { database_message: error.message } : {}),
      stage: "campaign_progress_save",
    });
  }
  if (data.success === false && data.error_code === "minimum_campaign_budget_not_met") {
    throw Object.assign(new Error("Minimum campaign budget not met"), {
      budgetValidation: {
        minimum: Number(data.minimum_campaign_budget_usd),
        entered: Number(data.entered_budget_usd),
      },
    });
  }
  if (data.success !== true) {
    throw new Error("Unable to save campaign progress. Please retry the current step.");
  }
  return { ...wizard, step: String(data.step), draft: isRecord(data.draft) ? data.draft : draft, version: Number(data.version) };
}

async function showCampaignCategory(
  chatId: number,
  telegramId: number,
  category: "chat" | "bot",
): Promise<void> {
  const linked = await identity(telegramId);
  if (!linked) {
    await sendTelegramMessage(chatId, "<b>🔗 Link your account</b>\n\n<i>Connect your Telegram account to an active FaucetX advertiser account to view your campaigns.</i>");
    return;
  }
  const campaignTypes = category === "chat" ? ["channel", "group"] : ["bot"];
  const title = category === "chat" ? "📣 My Chat Ads" : "🤖 My Bot Ads";
  const { data: campaigns, error } = await linked.admin.from("telegram_channel_campaigns")
    .select("task_id,campaign_type,budget_usd,reserved_budget_usd,spent_usd,released_usd,daily_budget_usd,pause_reason,deleted_at,live_pricing,pricing_snapshot,retention_hours,retention_required,channel_url,bot_objective")
    .eq("advertiser_id", linked.advertiserId)
    .in("campaign_type", campaignTypes)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Unable to load your campaigns.");
  const ids = (campaigns ?? []).map((item) => item.task_id);
  const { data: tasks, error: taskError } = await linked.admin.from("sponsored_tasks")
    .select("id,title,status,created_at,expires_at,completed_count,max_participants")
    .eq("advertiser_id", linked.advertiserId)
    .in("id", ids);
  if (taskError) throw new Error("Unable to load your campaign statuses.");
  if (!campaigns?.length) {
    await sendTelegramMessage(
      chatId,
      `<b>${escapeHtml(title)}</b>\n\n<i>Your campaigns in this category will appear here after you submit them.</i>\n\nYou have no campaigns in this category yet.`,
      { replyMarkup: telegramMyAdsMenu().replyMarkup },
    );
  } else {
    const utcDayStart = new Date();
    utcDayStart.setUTCHours(0, 0, 0, 0);
    for (const campaign of campaigns) {
      const task = (tasks ?? []).find((item) => item.id === campaign.task_id);
      if (!task) throw new Error("A campaign task record is unavailable.");
      const [{ data: ledger, error: ledgerError }, { count: todayCount, error: completionError }] =
        await Promise.all([
          linked.admin.from("telegram_channel_campaign_ledger")
            .select("entry_type,amount_usd")
            .eq("task_id", campaign.task_id)
            .gte("created_at", utcDayStart.toISOString())
            .in("entry_type", ["user_reward", "base_commission", "geography_surcharge"]),
          linked.admin.from("task_completions")
            .select("id", { count: "exact", head: true })
            .eq("task_id", campaign.task_id)
            .gte("created_at", utcDayStart.toISOString()),
        ]);
      if (ledgerError || completionError) {
        throw new Error("Unable to load campaign spending and completion statistics.");
      }
      const todaySpent = (ledger ?? []).reduce(
        (sum, entry) => sum + Number(entry.amount_usd),
        0,
      );
      const dashboard = telegramAdvertiserCampaignDashboard(
        campaign,
        task,
        {
          today_spent_usd: todaySpent,
          today_completions: todayCount ?? 0,
          total_completions: Number(task.completed_count ?? 0),
        },
      );
      await sendTelegramMessage(chatId, dashboard.text, {
        replyMarkup: dashboard.replyMarkup,
      });
    }
  }

  const { data: drafts, error: draftError } = await linked.admin.from("telegram_advertiser_wizards")
    .select("id,step,draft,version,campaign_type,status")
    .eq("profile_id", linked.profileId)
    .eq("telegram_user_id", telegramId)
    .in("campaign_type", campaignTypes)
    .in("status", ["saved_draft", "collecting"])
    .gt("expires_at", new Date().toISOString())
    .order("updated_at", { ascending: false })
    .limit(10);
  if (draftError) throw new Error("Unable to load your saved campaign drafts.");
  for (const draft of drafts ?? []) {
    const campaignDraft = isRecord(draft.draft) ? draft.draft : {};
    const wizardType = String(draft.campaign_type);
    await sendTelegramMessage(
      chatId,
      `${telegramAdvertiserDraftLabel(wizardType, campaignDraft.title)}\n\n<i>Saved campaign setup; not submitted for approval or payment.</i>`,
      {
        replyMarkup: {
          inline_keyboard: [[{
            text: "✏️ Resume Draft",
            callback_data: `adw:${draft.id}:${draft.version}:resume`,
          }]],
        },
      },
    );
  }
}

async function manageAdvertiserCampaign(
  linked: NonNullable<Awaited<ReturnType<typeof identity>>>,
  telegramId: number,
  taskId: string,
  action: string,
  requestKey: string,
  amountUsd: number | null = null,
  changes: JsonRecord = {},
): Promise<JsonRecord> {
  const { data, error } = await linked.admin.rpc("manage_telegram_advertiser_campaign", {
    p_profile_id: linked.profileId,
    p_telegram_user_id: telegramId,
    p_task_id: taskId,
    p_action: action,
    p_request_key: requestKey,
    p_amount_usd: amountUsd,
    p_changes: changes,
  });
  if (error || !isRecord(data)) {
    throw new Error(error?.message ?? "Unable to update this campaign.");
  }
  return data;
}

async function refreshAdvertiserCampaigns(
  chatId: number,
  telegramId: number,
  taskId: string,
  linked: NonNullable<Awaited<ReturnType<typeof identity>>>,
): Promise<void> {
  const { data, error } = await linked.admin.from("telegram_channel_campaigns")
    .select("campaign_type")
    .eq("task_id", taskId)
    .eq("advertiser_id", linked.advertiserId)
    .maybeSingle();
  if (error || !data) throw new Error("Unable to refresh your campaign dashboard.");
  await showCampaignCategory(chatId, telegramId, data.campaign_type === "bot" ? "bot" : "chat");
}

export async function handleTelegramAdvertiserCampaignCallback(
  callback: {
    id: string;
    from: { id: number };
    data?: string;
    message?: { chat: { id: number; type: string } };
  },
): Promise<boolean> {
  if (
    callback.data?.startsWith("tcm:") &&
    await telegramBotAdminModeEnabled(callback.from.id)
  ) {
    const chat = callback.message?.chat;
    if (chat?.type === "private" && chat.id === callback.from.id) {
      await sendTelegramMessage(
        chat.id,
        "<b>🧪 Bot Admin Mode is enabled</b>\n\n<i>Live advertiser management is disabled in this mode. Use /botadmin for isolated campaign tests; use the website dashboard for real campaigns.</i>",
      );
    }
    return true;
  }
  return handleCampaignCallback(callback, {
    identity,
    manage: manageAdvertiserCampaign,
    sendMessage: sendTelegramMessage,
    refresh: refreshAdvertiserCampaigns,
    cancelAction: async (linked, telegramId, requestId) => {
      const { data, error } = await linked.admin.rpc("cancel_telegram_advertiser_campaign_action", {
        p_profile_id: linked.profileId,
        p_telegram_user_id: telegramId,
        p_request_id: requestId,
      });
      if (error || !isRecord(data)) throw new Error("Unable to cancel the campaign action.");
    },
  });
}

export async function handleTelegramAdvertiserCampaignText(
  chatId: number,
  telegramId: number,
  rawText: string,
): Promise<boolean> {
  const linked = await identity(telegramId);
  if (!linked) return false;
  const { data: pending, error } = await linked.admin.rpc(
    "get_telegram_advertiser_campaign_pending_action",
    { p_profile_id: linked.profileId, p_telegram_user_id: telegramId },
  );
  if (error || !isRecord(pending)) {
    throw new Error("Unable to check for a pending campaign action.");
  }
  if (pending.found !== true || typeof pending.request_id !== "string" ||
      typeof pending.task_id !== "string" || typeof pending.action_type !== "string") {
    return false;
  }
  if (await telegramBotAdminModeEnabled(telegramId)) {
    await sendTelegramMessage(
      chatId,
      "<b>🧪 Bot Admin Mode is enabled</b>\n\n<i>Real campaign funding and management are disabled in this mode. Use /botadmin for isolated tests; use the website dashboard for live campaigns.</i>",
    );
    return true;
  }
  const input = rawText.trim();
  if (input.toLowerCase() === "/cancel") {
    const { error: cancelError } = await linked.admin.rpc("cancel_telegram_advertiser_campaign_action", {
      p_profile_id: linked.profileId,
      p_telegram_user_id: telegramId,
      p_request_id: pending.request_id,
    });
    if (cancelError) throw new Error("Unable to cancel the campaign action.");
    await sendTelegramMessage(chatId, "<b>↩️ Action cancelled</b>\n\n<i>No campaign funds or settings were changed.</i>");
    return true;
  }

  let amountUsd: number | null = null;
  let changes: JsonRecord = {};
  if (pending.action_type === "funding") {
    if (!/^\d+(?:\.\d{1,8})?$/.test(input)) {
      await sendTelegramMessage(chatId, "<b>⚠️ Invalid funding amount</b>\n\n<i>Enter a positive USD amount with up to eight decimal places, or /cancel.</i>");
      return true;
    }
    amountUsd = Number(input);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      await sendTelegramMessage(chatId, "<b>⚠️ Invalid funding amount</b>\n\n<i>Enter a positive USD amount, or /cancel.</i>");
      return true;
    }
  } else if (pending.action_type === "edit") {
    if (pending.field === "end_date" && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
      const endDate = new Date(`${input}T23:59:59.000Z`);
      if (!Number.isFinite(endDate.getTime()) || endDate.toISOString().slice(0, 10) !== input) {
        await sendTelegramMessage(chatId, "<b>⚠️ Invalid end date</b>\n\n<i>Enter a valid future date as YYYY-MM-DD, “none” for no end date, or /cancel.</i>");
        return true;
      }
      changes = { value: endDate.toISOString() };
    } else {
      changes = { value: input };
    }
  } else {
    return false;
  }
  const result = await manageAdvertiserCampaign(
    linked,
    telegramId,
    pending.task_id,
    "complete_input",
    pending.request_id,
    amountUsd,
    changes,
  );
  if (result.success !== true) {
    await sendTelegramMessage(chatId, `<b>⚠️ Campaign action was not completed</b>\n\n<i>${escapeHtml(result.reason ?? "Check the amount and campaign state, then retry.")}</i>`);
    return true;
  }
  const text = pending.action_type === "funding"
    ? `<b>✅ Campaign funded</b>\n\n<b>Transferred:</b> $${escapeHtml(result.amount_usd)} USD`
    : `<b>✅ Campaign updated</b>\n\n<i>${escapeHtml(pending.field)} changed successfully.</i>`;
  await sendTelegramMessage(chatId, text);
  await refreshAdvertiserCampaigns(chatId, telegramId, pending.task_id, linked);
  return true;
}

export async function handleTelegramAdvertiserWizard(
  chatId: number,
  telegramId: number,
  rawText: string,
  requestId = newTelegramCampaignRequestId(),
): Promise<boolean> {
  const input = rawText.trim();
  const testMenuTypes = new Map([
    ["🧪 Test Channel Campaign", "channel"],
    ["🧪 Test Group Campaign", "group"],
    ["🧪 Test Bot Campaign", "bot"],
    ["🧪 Test Post Ad", "post_ad"],
  ] as const);
  const testMenuType = testMenuTypes.get(input as
    | "🧪 Test Channel Campaign"
    | "🧪 Test Group Campaign"
    | "🧪 Test Bot Campaign"
    | "🧪 Test Post Ad");
  if (testMenuType && !await telegramBotTestModeEnabled(telegramId)) {
    await sendTelegramMessage(chatId, "Bot Admin Mode is unavailable.", {
      replyMarkup: telegramBotUserReplyKeyboard,
    });
    return true;
  }
  if (
    ["📁 My Ads", "📊 My Ads", "📣 My Chat Ads", "🤖 My Bot Ads"].includes(input) &&
    await telegramBotTestModeEnabled(telegramId)
  ) {
    const adminMenu = telegramBotAdminMenu();
    await sendTelegramMessage(chatId, adminMenu.text, {
      replyMarkup: adminMenu.replyMarkup,
    });
    return true;
  }
  const type = testMenuType ??
    (input === "📢 Channel" ? "channel" : input === "👥 Group" ? "group" : input === "🤖 New Bot Ad" ? "bot" : null);
  if (type) {
    if (type === "channel" || type === "group") {
      logger.info({ request_id: requestId, stage: "channel_wizard_entered", action: "telegram_wizard_start", campaign_type: type }, "Telegram chat campaign wizard entered");
    }
    let linked: Awaited<ReturnType<typeof identity>>;
    try {
      linked = await identity(telegramId, true);
    } catch (error) {
      if (type === "channel" || type === "group") {
        throw await makeTelegramCampaignDiagnosticError(error, {
          stage: "advertiser_identity_lookup",
          action: "telegram_wizard_start",
          requestId,
        });
      }
      throw error;
    }
    if (!linked) {
      await sendTelegramMessage(chatId, "<b>🔗 Link your account</b>\n\n<i>Connect your Telegram account to an active FaucetX advertiser account before creating a campaign.</i>");
      return true;
    }
    if (linked.botAdminMode && !linked.botTestMode) {
      await sendTelegramMessage(
        chatId,
        "<b>🛡️ Real Bot Admin campaigns are not ready</b>\n\n<i>Platform-sponsored funding and verified settlement must be connected before live campaigns can be created. No advertiser balance or campaign was changed.</i>",
      );
      return true;
    }
    let active: Awaited<ReturnType<typeof activeWizard>>;
    try {
      active = await activeWizard(telegramId, requestId, true);
    } catch (error) {
      if (type === "channel" || type === "group") {
        throw await makeTelegramCampaignDiagnosticError(error, {
          stage: error && typeof error === "object" && "stage" in error && typeof error.stage === "string"
            ? error.stage
            : "draft_recovery",
          action: "telegram_wizard_resume",
          requestId,
        });
      }
      throw error;
    }
    if (active) {
      const current = active.wizard;
      if (!wizardModeMatchesCurrentState(current, linked)) {
        await sendTelegramMessage(
          chatId,
          "<b>⚠️ Existing draft mode changed</b>\n\n<i>Cancel this stale draft and start again under the current Bot Admin and Test Mode settings.</i>",
          { replyMarkup: controls },
        );
        return true;
      }
      await sendWizardStep(
        chatId,
        active.identity,
        current,
        current.campaign_type === type
          ? `You already have a saved ${type} campaign draft. Resuming it:\n\n`
          : `Finish or cancel your existing ${current.campaign_type} campaign draft before starting another.\n\n`,
        requestId,
      );
      return true;
    }
    const { data, error } = await linked.admin.rpc("start_telegram_advertiser_wizard", {
      p_profile_id: linked.profileId,
      p_telegram_user_id: telegramId,
      p_campaign_type: type,
    });
    if (error || !isRecord(data) || typeof data.wizard_id !== "string") {
      const startError = error ?? new Error("Unable to start campaign setup.");
      if (type === "channel" || type === "group") {
        throw await makeTelegramCampaignDiagnosticError(startError, {
          stage: "campaign_wizard_start",
          action: "start_telegram_advertiser_wizard",
          requestId,
        });
      }
      throw startError;
    }
    if (type === "channel" || type === "group") {
      logger.info({ request_id: requestId, stage: "campaign_wizard_started", action: "start_telegram_advertiser_wizard", campaign_type: type }, "Telegram chat campaign wizard started");
    }
    const introduction = `<b>🚀 Set up a ${escapeHtml(type)} campaign</b>\n\n<i>Your progress is saved as you go. Use Back to review an earlier step or Cancel to close this setup without submitting.</i>\n\n${prompts.title}`;
    if (type === "channel" || type === "group") {
      await sendTelegramCampaignMessage(chatId, introduction, { replyMarkup: controls });
    } else {
      await sendTelegramMessage(chatId, introduction, { replyMarkup: controls });
    }
    if (type === "channel" || type === "group") {
      logger.info({ request_id: requestId, stage: "campaign_setup_prompt_sent", action: "start_telegram_advertiser_wizard", campaign_type: type }, "Telegram campaign setup prompt sent");
    }
    return true;
  }

  if (input === "📁 My Ads" || input === "📊 My Ads") {
    const linked = await identity(telegramId);
    if (!linked) {
      await sendTelegramMessage(chatId, "<b>🔗 Link your account</b>\n\n<i>Connect your Telegram account to an active FaucetX advertiser account to view your campaigns.</i>");
      return true;
    }
    await sendTelegramMessage(chatId, telegramMyAdsMenu().text, {
      replyMarkup: telegramMyAdsMenu().replyMarkup,
    });
    return true;
  }
  if (input === "📣 My Chat Ads") {
    await showCampaignCategory(chatId, telegramId, "chat");
    return true;
  }
  if (input === "🤖 My Bot Ads") {
    await showCampaignCategory(chatId, telegramId, "bot");
    return true;
  }
  const comingSoonCategories: Record<string, string> = {
    "📄 My Post Ads": "Post",
    "🖥️ My Surf Ads": "Surf",
    "🎥 My Video Ads": "Video",
    "👨‍💻 My Micro Ads": "Micro",
    "🖼️ My Banner Ads": "Banner",
  };
  if (comingSoonCategories[input]) {
    const response = telegramMyAdsComingSoon(comingSoonCategories[input]!);
    await sendTelegramMessage(chatId, response.text, { replyMarkup: response.replyMarkup });
    return true;
  }

  const command = input.toLowerCase().split(/\s+/)[0]?.split("@")[0];
  if (unrelatedNavigation.has(input) || command === "/start" || command === "/balance") {
    return false;
  }
  const active = await activeWizard(telegramId, requestId, true);
  if (!active) return false;
  let { wizard } = active;
  const { identity: linked } = active;
  if (
    !wizardModeMatchesCurrentState(wizard, linked) &&
    !["🏠 Home", "❌ Cancel"].includes(input) && input.toLowerCase() !== "/cancel"
  ) {
    await sendTelegramMessage(
      chatId,
      "<b>⚠️ Campaign mode changed</b>\n\n<i>This wizard was created under different Bot Admin or Test Mode settings. Cancel it and start a new campaign.</i>",
      { replyMarkup: controls },
    );
    return true;
  }
  if (input === "🏠 Home") return false;
  if (input === "❌ Cancel" || input.toLowerCase() === "/cancel") {
    const { error } = await linked.admin.rpc("cancel_telegram_advertiser_wizard", {
      p_profile_id: linked.profileId, p_telegram_user_id: telegramId, p_wizard_id: wizard.id,
    });
    if (error) throw new Error("Unable to cancel the campaign draft.");
    await sendTelegramMessage(
      chatId,
      "<b>❌ Setup cancelled</b>\n\n<i>This setup is closed and will not resume as an active draft.</i>\n\nNo campaign was submitted. You can start a new campaign whenever you are ready.",
      { replyMarkup: controls },
    );
    return true;
  }
  if (input === "🔙 Back" || input.toLowerCase() === "/back") {
    if (wizard.step === "title") {
      const { error } = await linked.admin.rpc("cancel_telegram_advertiser_wizard", {
        p_profile_id: linked.profileId, p_telegram_user_id: telegramId, p_wizard_id: wizard.id,
      });
      if (error) throw new Error("Unable to leave campaign setup.");
      const text = wizard.campaign_type === "bot"
        ? "<b>↩️ Returned to New Ad</b>\n\n<i>This campaign setup is closed. No campaign was submitted; start a new setup when you are ready.</i>"
        : "<b>↩️ Returned to Chats Advertising</b>\n\n<i>This campaign setup is closed. No campaign was submitted; choose Channel or Group to start again.</i>";
      const keyboard = wizard.campaign_type === "bot"
        ? telegramAdvertiserMenu("➕ New Ad")?.replyMarkup
        : { keyboard: [["📢 Channel", "👥 Group"], ["🔙 Back to New Ad"], ["🏠 Home"]], resize_keyboard: true as const, is_persistent: true as const };
      await sendTelegramMessage(chatId, text, keyboard ? { replyMarkup: keyboard } : {});
      return true;
    }
    const draft = { ...wizard.draft };
    delete draft.admin_verification;
    wizard = await saveWizard(linked, telegramId, wizard, previousStep(wizard), draft);
    await sendWizardStep(
      chatId,
      linked,
      wizard,
      "<b>↩️ Back to the previous step</b>\n\n<i>Your saved campaign details are still available to review.</i>\n\n",
      requestId,
    );
    return true;
  }
  if (wizard.step === "review") {
    await sendWizardStep(chatId, linked, wizard, "", requestId);
    return true;
  }
  if (wizard.step === "verify_admin") {
    await sendWizardStep(chatId, linked, wizard, "", requestId);
    return true;
  }
  if (wizard.campaign_type === "bot" && wizard.step === "destination_url" && input === "Skip") {
    await sendTelegramMessage(chatId, botLinkPrompt(), { replyMarkup: controls });
    return true;
  }
  const result = parseTelegramAdvertiserResponse(wizard.step, input, wizard.campaign_type);
  if (typeof result === "string") {
    await sendTelegramMessage(
      chatId,
      `<b>⚠️ Please check this entry</b>\n\n<i>${escapeHtml(result)}</i>\n\nReview the instructions above and try again. Use Back to change the previous step, or Cancel to close this setup.`,
      { replyMarkup: controls },
    );
    return true;
  }
  const draft: JsonRecord = {
    ...wizard.draft,
    [result.key]: result.value,
    ...(wizard.step === "retention_hours" ? { retention_required: true } : {}),
  };
  delete draft.admin_verification;
  if (wizard.step === "budget_usd" && wizard.campaign_type !== "bot") {
    const { data: settings, error: settingsError } = await linked.admin.from("platform_settings")
      .select("minimum_campaign_budget_usd")
      .eq("id", 1)
      .maybeSingle();
    const minimum = Number(settings?.minimum_campaign_budget_usd);
    const entered = Number(result.value);
    if (settingsError || !settings || !Number.isFinite(minimum) || minimum <= 0) {
      throw new Error("Unable to load the current minimum campaign budget.");
    }
    if (!campaignBudgetMeetsMinimum(entered, minimum)) {
      await sendTelegramMessage(chatId, minimumCampaignBudgetMessage(minimum, entered), { replyMarkup: controls });
      return true;
    }
  }
  try {
    wizard = await saveWizard(linked, telegramId, wizard, nextTelegramAdvertiserStep(wizard.campaign_type, wizard.step), draft);
  } catch (error) {
    if (error && typeof error === "object" && "budgetValidation" in error) {
      const validation = error.budgetValidation;
      if (isRecord(validation) && Number.isFinite(validation.minimum) && Number.isFinite(validation.entered)) {
        await sendTelegramMessage(
          chatId,
          minimumCampaignBudgetMessage(Number(validation.minimum), Number(validation.entered)),
          { replyMarkup: controls },
        );
        return true;
      }
    }
    throw error;
  }
  await sendWizardStep(chatId, linked, wizard, "", requestId);
  return true;
}

export async function handleTelegramAdvertiserWizardCallback(
  callback: { from: { id: number }; data?: string; message?: { chat: { id: number; type: string } } },
  requestId = newTelegramCampaignRequestId(),
): Promise<boolean> {
  const data = callback.data ?? "";
  if (!data.startsWith("adw:")) return false;
  const chat = callback.message?.chat;
  if (!chat || chat.type !== "private" || chat.id !== callback.from.id) return true;
  const parsed = parseTelegramAdvertiserCallback(data);
  if (!parsed) {
    await sendTelegramMessage(chat.id, "<b>⚠️ Campaign action unavailable</b>\n\n<i>This button is invalid or has expired.</i>\n\nUse the latest campaign prompt or My Ads to continue.");
    return true;
  }
  const linked = await identity(callback.from.id, true);
  if (!linked) {
    await sendTelegramMessage(chat.id, "<b>🔗 Link your account</b>\n\n<i>Connect your Telegram account to an active FaucetX advertiser account before continuing.</i>");
    return true;
  }
  const { data: row, error } = await linked.admin.from("telegram_advertiser_wizards")
    .select("id,telegram_user_id,step,draft,version,campaign_type,status,admin_test_mode,bot_admin_mode_snapshot")
    .eq("id", parsed.wizardId)
    .eq("profile_id", linked.profileId)
    .eq("telegram_user_id", callback.from.id)
    .in("status", "action" in parsed && parsed.action === "resume" ? ["collecting", "saved_draft"] : ["collecting"])
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw new Error("Unable to validate this campaign action.");
  if (!row || !isRecord(row.draft) || row.version !== parsed.version ||
      ("step" in parsed && row.step !== parsed.step)) {
    await sendTelegramMessage(chat.id, "<b>⚠️ This campaign button has expired</b>\n\n<i>Your campaign step or draft may have changed.</i>\n\nUse the latest campaign prompt.");
    return true;
  }
  let wizard = row as Wizard & { status: string };
  if (!wizardModeMatchesCurrentState(wizard, linked) &&
      !("action" in parsed && parsed.action === "cancel")) {
    await sendTelegramMessage(
      chat.id,
      "<b>⚠️ Campaign mode changed</b>\n\n<i>This wizard was created under different Bot Admin or Test Mode settings. Cancel it and start a new campaign.</i>",
    );
    return true;
  }

  if ("action" in parsed && parsed.action === "resume") {
    if (wizard.status === "saved_draft") {
      const { data: resumed, error: resumeError } = await linked.admin.rpc("resume_telegram_advertiser_wizard", {
        p_profile_id: linked.profileId,
        p_telegram_user_id: callback.from.id,
        p_wizard_id: wizard.id,
        p_expected_version: wizard.version,
      });
      if (resumeError || !isRecord(resumed) || !isRecord(resumed.draft)) {
        await sendTelegramMessage(chat.id, "<b>⚠️ Draft could not be resumed</b>\n\n<i>Finish or save your current campaign setup, then try again.</i>");
        return true;
      }
      wizard = {
        ...wizard,
        step: String(resumed.step),
        draft: resumed.draft,
        version: Number(resumed.version),
        status: "collecting",
      };
    }
    await sendWizardStep(chat.id, linked, wizard, "", requestId);
    return true;
  }

  if ("step" in parsed) {
    const draft = skippedTelegramAdvertiserDraft(wizard.step, wizard.draft);
    if (!draft) {
      await sendTelegramMessage(chat.id, "<b>⚠️ Skip is not available</b>\n\n<i>This field must be completed to continue.</i>");
      return true;
    }
    delete draft.admin_verification;
    const next = nextTelegramAdvertiserStep(wizard.campaign_type, wizard.step);
    const saved = await saveWizard(linked, callback.from.id, wizard, next, draft);
    const skippedText: Record<string, string> = {
      retention_hours: "No retention requirement selected. Eligible participants can receive a reward only after successful server-side membership verification.",
      countries: "Worldwide targeting selected.",
      devices: "All supported devices selected.",
      expires_at: "No scheduled end date selected.",
    };
    await sendWizardStep(
      chat.id,
      linked,
      saved,
      `<b>⏭️ Optional field skipped</b>\n\n<i>${skippedText[wizard.step] ?? "The optional field was skipped."}</i>\n\n`,
      requestId,
    );
    return true;
  }

  if (parsed.action === "set_daily_budget") {
    if (wizard.step !== "daily_budget_usd") {
      await sendTelegramMessage(chat.id, "<b>⚠️ Daily budget setup is unavailable</b>\n\n<i>Return to the latest campaign setup prompt and retry.</i>");
      return true;
    }
    await sendWizardStep(chat.id, linked, wizard, "", requestId);
    return true;
  }

  if (parsed.action === "verify") {
    if (wizard.step !== "verify_admin" || wizard.campaign_type === "bot") {
      await sendTelegramMessage(chat.id, "<b>⚠️ Verification is not available</b>\n\n<i>Return to the latest campaign setup prompt and retry.</i>");
      return true;
    }
    const { data: result, error: verificationError } = await linked.admin.functions.invoke(
      "telegram-channel-campaign",
      telegramInternalServiceOptions({
        action: "telegram_verify_wizard_admin",
        telegram_user_id: callback.from.id,
        wizard_id: wizard.id,
      }, undefined, requestId),
    );
    if (verificationError || !isRecord(result) || result.success !== true ||
        typeof result.verified_chat_id !== "string" ||
        typeof result.verified_destination_url !== "string" ||
        typeof result.verified_at !== "string" ||
        result.wizard_version !== wizard.version) {
      const reason = await functionErrorMessage(
        verificationError,
        result,
        "Telegram could not verify this destination. Check the chat and retry.",
      );
      await sendTelegramMessage(
        chat.id,
        `<b>⚠️ Administrator verification unsuccessful</b>\n\n<i>${escapeHtml(reason)}</i>\n\nAdd the FaucetX bot as an administrator of the exact campaign destination, then tap Verify again.`,
        stepMarkup(wizard),
      );
      return true;
    }
    const verifiedDraft = {
      ...wizard.draft,
      admin_verification: {
        wizard_id: wizard.id,
        chat_id: result.verified_chat_id,
        destination_url: result.verified_destination_url,
        group_chat_id: wizard.campaign_type === "group" ? wizard.draft.group_chat_id : null,
        wizard_version: wizard.version + 1,
        verified_at: result.verified_at,
      },
    };
    const reviewed = await saveWizard(linked, callback.from.id, wizard, "review", verifiedDraft);
    await sendWizardStep(
      chat.id,
      linked,
      reviewed,
      "<b>✅ Administrator Verification Successful</b>\n\n<i>FaucetX confirmed that the bot is an administrator of your channel or group. You can now review your campaign.</i>\n\n",
      requestId,
    );
    return true;
  }

  if (parsed.action === "submit") {
    if (wizard.step !== "review") {
      await sendTelegramMessage(chat.id, "<b>⚠️ Campaign is not ready to submit</b>\n\n<i>Return to the latest campaign review and try again.</i>");
      return true;
    }
    if (wizard.admin_test_mode) {
      const { data: testResult, error: testError } = await linked.admin.rpc(
        "submit_telegram_admin_test_campaign",
        {
          p_profile_id: linked.profileId,
          p_telegram_user_id: callback.from.id,
          p_wizard_id: wizard.id,
        },
      );
      if (testError || !isRecord(testResult) || testResult.success !== true ||
          typeof testResult.admin_test_campaign_id !== "string") {
        await sendTelegramMessage(
          chat.id,
          "<b>⚠️ Test campaign was not saved</b>\n\n<i>Bot Admin Mode may have been switched off, or this test configuration is invalid. No live campaign or financial record was created.</i>",
          stepMarkup(wizard),
        );
        return true;
      }
      await sendTelegramMessage(
        chat.id,
        `<b>✅ Isolated test configuration saved</b>\n\n<i>This is a test record only. It is not a FaucetX task, cannot be approved or delivered, and did not change any balance or financial record.</i>\n\n<b>Type:</b> ${escapeHtml(wizard.campaign_type)}\n<b>Test ID:</b> <code>${escapeHtml(testResult.admin_test_campaign_id)}</code>\n<b>Estimated completions:</b> ${escapeHtml(testResult.estimated_participants ?? 0)}`,
        { replyMarkup: telegramBotAdminMenu().replyMarkup },
      );
      return true;
    }
    const functionName = wizard.campaign_type === "bot" ? "telegram-bot-campaign" : "telegram-channel-campaign";
    const submitBody = {
      action: "telegram_wizard_submit",
      telegram_user_id: callback.from.id,
      wizard_id: wizard.id,
      wizard_version: wizard.version,
    };
    const invokeOptions = functionName === "telegram-channel-campaign"
      ? telegramInternalServiceOptions(submitBody, undefined, requestId)
      : { body: submitBody };
    const { data: result, error: submitError } = await linked.admin.functions.invoke(functionName, invokeOptions);
    if (!submitError && isRecord(result) && result.success === false) {
      let businessMessage: string | null = null;
      if (result.error_code === "minimum_campaign_budget_not_met") {
        const minimum = Number(result.minimum_campaign_budget_usd);
        const entered = Number(result.entered_budget_usd);
        if (Number.isFinite(minimum) && minimum > 0 && Number.isFinite(entered) && entered >= 0) {
          businessMessage = minimumCampaignBudgetMessage(minimum, entered);
        }
      } else if (result.error_code === "insufficient_advertising_balance") {
        businessMessage = insufficientAdvertisingBalanceMessage(
          Number(result.required_campaign_budget_usd),
          Number(result.available_advertising_balance_usd),
        );
      }
      if (businessMessage) {
        await sendTelegramMessage(chat.id, businessMessage, stepMarkup(wizard));
        return true;
      }
    }
    if (submitError || !isRecord(result) || result.success !== true ||
        typeof result.task_id !== "string" || typeof result.status !== "string" ||
        result.campaign_type !== wizard.campaign_type ||
        campaignStatusLabel(result.status) === "Status unavailable") {
      const reason = await functionErrorMessage(
        submitError,
        result,
        "FaucetX could not confirm submission. Check My Ads for the campaign's current status before retrying.",
      );
      await sendTelegramMessage(
        chat.id,
        `<b>⚠️ Campaign status could not be confirmed</b>\n\n<i>${escapeHtml(reason)}</i>\n\nCheck My Ads before retrying so a successful submission is not duplicated.`,
        stepMarkup(wizard),
      );
      return true;
    }
    await sendTelegramMessage(
      chat.id,
      `<b>✅ Campaign submitted</b>\n\n<i>Your campaign has entered FaucetX's existing approval and payment process. Submission does not mean it is active.</i>\n\n<b>Status:</b> ${escapeHtml(campaignStatusLabel(result.status))}\n<b>Campaign ID:</b> <code>${escapeHtml(result.task_id)}</code>`,
      { replyMarkup: telegramMyAdsMenu().replyMarkup },
    );
    return true;
  }

  if (parsed.action === "draft") {
    if (wizard.step !== "review") {
      await sendTelegramMessage(chat.id, "<b>⚠️ Draft action is not available</b>\n\n<i>Save from the final campaign review.</i>");
      return true;
    }
    const { data: saved, error: saveError } = await linked.admin.rpc("save_telegram_advertiser_wizard_as_draft", {
      p_profile_id: linked.profileId,
      p_telegram_user_id: callback.from.id,
      p_wizard_id: wizard.id,
      p_expected_version: wizard.version,
    });
    if (!saveError && isRecord(saved) && saved.success === false &&
        saved.error_code === "minimum_campaign_budget_not_met") {
      const minimum = Number(saved.minimum_campaign_budget_usd);
      const entered = Number(saved.entered_budget_usd);
      if (Number.isFinite(minimum) && minimum > 0 && Number.isFinite(entered) && entered >= 0) {
        await sendTelegramMessage(chat.id, minimumCampaignBudgetMessage(minimum, entered), stepMarkup(wizard));
        return true;
      }
    }
    if (saveError || !isRecord(saved) || saved.success !== true) {
      await sendTelegramMessage(chat.id, "<b>⚠️ Draft could not be saved</b>\n\n<i>Your campaign remains open. Please retry from the latest review.</i>", stepMarkup(wizard));
      return true;
    }
    await sendTelegramMessage(
      chat.id,
      "<b>💾 Draft saved</b>\n\n<i>Your campaign configuration is saved in My Ads. It was not submitted for approval, no payment was charged, and it is not active.</i>",
      { replyMarkup: telegramMyAdsMenu().replyMarkup },
    );
    return true;
  }

  if (parsed.action === "back") {
    if (wizard.step === "title") {
      await sendTelegramMessage(chat.id, "<b>⚠️ There is no earlier setup step</b>\n\n<i>Cancel this setup or continue with the campaign title.</i>", stepMarkup(wizard));
      return true;
    }
    const draft = { ...wizard.draft };
    delete draft.admin_verification;
    const previous = await saveWizard(
      linked,
      callback.from.id,
      wizard,
      previousTelegramAdvertiserStep(wizard.campaign_type, wizard.step),
      draft,
    );
    await sendWizardStep(chat.id, linked, previous, "", requestId);
    return true;
  }

  if (parsed.action === "cancel") {
    const { error: cancelError } = await linked.admin.rpc("cancel_telegram_advertiser_wizard", {
      p_profile_id: linked.profileId,
      p_telegram_user_id: callback.from.id,
      p_wizard_id: wizard.id,
    });
    if (cancelError) throw new Error("Unable to cancel the campaign draft.");
    await sendTelegramMessage(chat.id, "<b>❌ Setup cancelled</b>\n\n<i>This setup is closed and was not submitted.</i>", {
      replyMarkup: controls,
    });
    return true;
  }
  return true;
}

async function functionErrorMessage(
  error: unknown,
  data: unknown,
  fallback: string,
): Promise<string> {
  if (isRecord(data) && typeof data.error === "string") return data.error;
  if (isRecord(error) && error.context instanceof Response) {
    const body = await error.context.clone().json().catch(() => null);
    if (isRecord(body) && typeof body.error === "string") return body.error;
  }
  return fallback;
}

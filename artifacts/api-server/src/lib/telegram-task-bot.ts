import type { SupabaseClient } from "@supabase/supabase-js";
import {
  editTelegramMessage,
  getTelegramChatMember,
  sendTelegramMessage,
  sendTelegramMessageWithId,
} from "./telegram-bot.js";
import { getAdminClient } from "./supabaseAdmin.js";
import { telegramInternalServiceOptions } from "./telegram-internal-service.js";
import { logger } from "./logger.js";
import {
  telegramBotAdminState,
  telegramBotEarningReplyKeyboard,
  telegramBotUserReplyKeyboard,
} from "./telegram-bot-admin-mode.js";
export { telegramBotEarningReplyKeyboard };
import {
  eligibleTelegramTasks,
  escapeTelegramText,
  parseTaskCallbackData,
  recentTelegramTaskTargetingContext,
  taskCallbackData,
  taskCardText,
  telegramTaskCategory,
  telegramTaskCampaignUnavailableReason,
  telegramTaskUrl,
  type EligibleTelegramTask,
  type TelegramTask,
  type TelegramTaskCampaign,
  type TelegramTaskCategory,
  type TelegramTaskTargetingContext,
} from "./telegram-task-format.js";

type JsonRecord = Record<string, unknown>;
type AdminClient = SupabaseClient;

class TelegramTaskUnavailableError extends Error {}

type TelegramProfile = {
  id: string;
  telegram_id: number;
  created_at: string;
  is_banned: boolean;
};

type BrowseSession = {
  id: string;
  user_id: string;
  telegram_user_id: number;
  category: TelegramTaskCategory;
  skipped_task_ids: string[];
  unavailable_task_ids: string[];
  current_task_id: string | null;
  current_task_session_id: string | null;
  admin_test_mode: boolean;
  current_test_campaign_id: string | null;
  current_test_task_session_id: string | null;
  awaiting_task_session_id: string | null;
  awaiting_input_mode: "code" | null;
  message_id: number | null;
  version: number;
  had_eligible_tasks: boolean;
  expires_at: string;
};

type TelegramTaskMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; file_size?: number }>;
  forward_origin?: {
    type: string;
    date?: number;
    sender_user?: {
      id: number;
      is_bot: boolean;
      username?: string;
    };
  };
};
type TelegramTaskCallback = {
  id: string;
  from: { id: number };
  data?: string;
  message?: TelegramTaskMessage;
};

const HOME_KEYBOARD = telegramBotUserReplyKeyboard;
const REPORT_REASONS = [
  { code: "broken_link", label: "Broken link" },
  { code: "misleading_task", label: "Misleading task" },
  { code: "inappropriate_content", label: "Inappropriate content" },
  { code: "other", label: "Other" },
] as const;
function object(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asBrowseSession(value: unknown): BrowseSession | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Partial<BrowseSession>;
  if (
    typeof row.id !== "string" ||
    typeof row.user_id !== "string" ||
    typeof row.telegram_user_id !== "number" ||
    (row.category !== "join_chat" && row.category !== "message_bot")
  )
    return null;
  return {
    id: row.id,
    user_id: row.user_id,
    telegram_user_id: row.telegram_user_id,
    category: row.category,
    skipped_task_ids: Array.isArray(row.skipped_task_ids)
      ? row.skipped_task_ids
      : [],
    unavailable_task_ids: Array.isArray(row.unavailable_task_ids)
      ? row.unavailable_task_ids
      : [],
    current_task_id:
      typeof row.current_task_id === "string" ? row.current_task_id : null,
    current_task_session_id:
      typeof row.current_task_session_id === "string"
        ? row.current_task_session_id
        : null,
    admin_test_mode: row.admin_test_mode === true,
    current_test_campaign_id:
      typeof row.current_test_campaign_id === "string"
        ? row.current_test_campaign_id
        : null,
    current_test_task_session_id:
      typeof row.current_test_task_session_id === "string"
        ? row.current_test_task_session_id
        : null,
    awaiting_task_session_id:
      typeof row.awaiting_task_session_id === "string"
        ? row.awaiting_task_session_id
        : null,
    awaiting_input_mode: row.awaiting_input_mode === "code" ? "code" : null,
    message_id: typeof row.message_id === "number" ? row.message_id : null,
    version: Number.isSafeInteger(row.version) ? Number(row.version) : 0,
    had_eligible_tasks: row.had_eligible_tasks === true,
    expires_at: typeof row.expires_at === "string" ? row.expires_at : "",
  };
}

function rpcObject(value: unknown): JsonRecord {
  if (typeof value === "string") {
    try {
      return object(JSON.parse(value) as unknown);
    } catch (error) {
      throw new Error("Task service returned invalid JSON.", { cause: error });
    }
  }
  return object(value);
}

function ensureRpcSuccess(value: unknown, fallback: string): JsonRecord {
  const result = rpcObject(value);
  if (result.success !== true) {
    throw new Error(typeof result.error === "string" ? result.error : fallback);
  }
  return result;
}

function normalizedCode(value: string): string | null {
  const code = value.trim().toUpperCase();
  return /^FX-[A-HJ-NP-Z2-9]{6}$/.test(code) ? code : null;
}

function activeTaskSessionStatus(status: string): boolean {
  return ["in_progress", "verification_failed", "retention_pending"].includes(
    status,
  );
}

function membershipPrecheck(status: string, isMember: boolean): string | null {
  if (status === "left" || status === "kicked") return status;
  if (status === "restricted" && !isMember) return "restricted_not_member";
  return null;
}

function telegramTaskInlineKeyboard(
  browse: BrowseSession,
  task: TelegramTask,
  targetUrl: string,
  campaign: TelegramTaskCampaign | null,
): { inline_keyboard: Array<Array<Record<string, unknown>>> } {
  const callback = (action: string) =>
    taskCallbackData(browse.id, browse.version, action);
  const isJoin = browse.category === "join_chat";
  const isForwardedBot = campaign?.verification_method === "forwarded_message";
  return {
    inline_keyboard: [
      [
        {
          text: isJoin
            ? "🔗 Join Chat"
            : isForwardedBot
            ? "🤖 OPEN ADVERTISER BOT"
            : "✉️ Message Bot",
          url: targetUrl,
        },
        {
          text: isJoin
            ? "✅ Joined"
            : isForwardedBot
            ? "✅ I pressed Start"
            : "✅ Started",
          callback_data: callback(isJoin ? "joined" : "started"),
        },
      ],
      [
        { text: "🔴 Report", callback_data: callback("report") },
        { text: "⏭️ Skip", callback_data: callback("skip") },
      ],
      [{ text: "🏠 Home", callback_data: callback("home") }],
    ],
  };
}

function emptyKeyboard(browse: BrowseSession): {
  inline_keyboard: Array<Array<Record<string, unknown>>>;
} {
  const callback = (action: string) =>
    taskCallbackData(browse.id, browse.version, action);
  if (browse.skipped_task_ids.length && browse.had_eligible_tasks) {
    return {
      inline_keyboard: [
        [{ text: "🔄 Start Again", callback_data: callback("again") }],
        [{ text: "🤖 Message Bot", callback_data: callback("message_bot") }],
        [{ text: "🏠 Home", callback_data: callback("home") }],
      ],
    };
  }
  return {
    inline_keyboard: [
      [{ text: "🔄 Try Again", callback_data: callback("try") }],
      [{ text: "🔙 Back to Earning", callback_data: callback("back") }],
      [{ text: "🏠 Home", callback_data: callback("home") }],
    ],
  };
}

function reportKeyboard(browse: BrowseSession): {
  inline_keyboard: Array<Array<Record<string, unknown>>>;
} {
  const rows: Array<Array<Record<string, unknown>>> = REPORT_REASONS.map(
    (reason, index) => [
      {
        text: reason.label,
        callback_data: taskCallbackData(
          browse.id,
          browse.version,
          `r${index + 1}`,
        ),
      },
    ],
  );
  rows.push([
    {
      text: "🔙 Back",
      callback_data: taskCallbackData(
        browse.id,
        browse.version,
        "cancel_report",
      ),
    },
  ]);
  return {
    inline_keyboard: rows,
  };
}

async function telegramProfile(
  admin: AdminClient,
  telegramId: number,
): Promise<TelegramProfile | null> {
  const { data, error } = await admin
    .from("profiles")
    .select("id,telegram_id,created_at,is_banned")
    .eq("telegram_id", telegramId)
    .maybeSingle();
  if (error) throw new Error("Unable to load your linked FaucetX profile.");
  if (!data) return null;
  return data as TelegramProfile;
}

async function campaignsForTasks(
  admin: AdminClient,
  taskIds: string[],
): Promise<Map<string, TelegramTaskCampaign>> {
  if (!taskIds.length) return new Map();
  const { data, error } = await admin
    .from("telegram_channel_campaigns")
    .select(
      "task_id,advertiser_id,campaign_type,channel_url,channel_chat_id,verification_method,retention_hours,retention_required,bot_username,bot_objective,bot_action_description,reserved_budget_usd,spent_usd,released_usd,pricing_snapshot",
    )
    .in("task_id", taskIds);
  if (error) throw new Error("Unable to load Telegram task campaign settings.");
  return new Map(
    (data ?? []).map((row) => [row.task_id, row as TelegramTaskCampaign]),
  );
}

async function telegramTargetingContext(
  admin: AdminClient,
  userId: string,
): Promise<TelegramTaskTargetingContext> {
  const observedSince = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("task_sessions")
    .select("country_code,device_type,updated_at,verification_data")
    .eq("user_id", userId)
    .gte("updated_at", observedSince)
    .contains("verification_data", {
      targeting_context_source: "server_task_start",
    })
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) throw new Error("Unable to load recent task targeting context.");
  return recentTelegramTaskTargetingContext(data ?? []);
}

async function markTaskTargetingContext(
  admin: AdminClient,
  userId: string,
  sessionId: string,
  targetingContext: TelegramTaskTargetingContext,
): Promise<void> {
  const { data: session, error } = await admin
    .from("task_sessions")
    .select("country_code,device_type,verification_data")
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Unable to confirm task targeting context.");
  if (!session) throw new Error("Task session could not be confirmed.");
  if (
    session.country_code !== targetingContext.countryCode ||
    session.device_type !== targetingContext.deviceType
  ) {
    return;
  }
  const verificationData = object(session.verification_data);
  const recordedAt = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("task_sessions")
    .update({
      verification_data: {
        ...verificationData,
        targeting_context_source: "server_task_start",
        targeting_context_recorded_at: recordedAt,
      },
      updated_at: recordedAt,
    })
    .eq("id", sessionId)
    .eq("user_id", userId)
    .select("id")
    .maybeSingle();
  if (updateError) throw new Error("Unable to record task targeting context.");
  if (!updated) throw new Error("Task targeting context was not recorded.");
}

async function eligibleTasksFor(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  targetingContext: TelegramTaskTargetingContext,
): Promise<EligibleTelegramTask[]> {
  const { data: taskRows, error: taskError } = await admin
    .from("sponsored_tasks")
    .select(
      "id,advertiser_id,title,description,category,status,reward_amount,starts_at,expires_at,max_participants,completed_count,budget,spent,country_targeting,device_targeting,task_config",
    )
    .eq("status", "active")
    .order("reward_amount", { ascending: false })
    .limit(1000);
  if (taskError) throw new Error("Unable to load Telegram earning tasks.");
  const tasks = (taskRows ?? []) as TelegramTask[];
  const telegramTaskIds = tasks
    .filter((task) => task.category === "telegram_join")
    .map((task) => task.id);
  const campaignMap = await campaignsForTasks(admin, telegramTaskIds);
  const candidateIds = tasks
    .filter(
      (task) =>
        telegramTaskCategory(task, campaignMap.get(task.id) ?? null) ===
        browse.category,
    )
    .map((task) => task.id);
  if (!candidateIds.length) return [];

  const [completionResult, sessionResult] = await Promise.all([
    admin
      .from("task_completions")
      .select("task_id,created_at")
      .eq("user_id", profile.id)
      .in("task_id", candidateIds)
      .limit(5000),
    admin
      .from("task_sessions")
      .select("id,task_id,status,expires_at,created_at,country_code,device_type,verification_data")
      .eq("user_id", profile.id)
      .in("task_id", candidateIds)
      .order("created_at", { ascending: false })
      .limit(5000),
  ]);
  if (completionResult.error || sessionResult.error) {
    throw new Error("Unable to check Telegram task eligibility.");
  }

  return eligibleTelegramTasks(
    tasks,
    browse.category,
    profile,
    (completionResult.data ?? []) as Array<{
      task_id: string;
      created_at: string;
    }>,
    (sessionResult.data ?? []) as Array<{
      id: string;
      task_id: string;
      status: string;
      expires_at: string | null;
    }>,
    browse.skipped_task_ids,
    browse.unavailable_task_ids,
    campaignMap,
    targetingContext,
  );
}

type AdminTestTaskEntry = {
  task: TelegramTask;
  campaign: TelegramTaskCampaign;
  verificationConfiguration: JsonRecord;
  sessionId: string | null;
};

async function adminTestTasksFor(
  admin: AdminClient,
  profile: TelegramProfile,
  category: TelegramTaskCategory,
): Promise<AdminTestTaskEntry[]> {
  const { data, error } = await admin.rpc(
    "get_telegram_admin_test_tasks_for_bot",
    {
      p_profile_id: profile.id,
      p_telegram_user_id: profile.telegram_id,
      p_category: category,
    },
  );
  if (error) throw new Error("Unable to load isolated Telegram test tasks.");
  if (!Array.isArray(data)) {
    throw new Error("Isolated Telegram test tasks returned invalid data.");
  }
  return data.map((value) => {
    const row = object(value);
    const id = text(row.id);
    const campaignType = text(row.campaign_type);
    const destinationUrl = text(row.destination_url);
    const verificationConfiguration = object(row.verification_configuration);
    const configuration = object(row.configuration);
    if (
      !id ||
      (campaignType !== "channel" &&
        campaignType !== "group" &&
        campaignType !== "bot") ||
      !destinationUrl ||
      !["telegram_membership", "admin_simulation"].includes(
        text(verificationConfiguration.method),
      )
    ) {
      throw new Error("Isolated Telegram test task returned invalid configuration.");
    }
    const task: TelegramTask = {
      id,
      title: text(row.title) || "Admin test task",
      description: typeof row.description === "string" ? row.description : null,
      category: "telegram_join",
      status: "active",
      reward_amount: 0,
      starts_at: null,
      expires_at: null,
      max_participants: 0,
      completed_count: 0,
      budget: 0,
      spent: 0,
      country_targeting: [],
      device_targeting: [],
      task_config: null,
    };
    const campaign: TelegramTaskCampaign = {
      task_id: id,
      campaign_type: campaignType,
      channel_url: destinationUrl,
      channel_chat_id: text(verificationConfiguration.chat_id) || null,
      verification_method: null,
      retention_hours: Number(verificationConfiguration.retention_hours) || 0,
      retention_required: verificationConfiguration.retention_required === true,
      bot_username: text(configuration.bot_username) || null,
      bot_objective: text(configuration.objective) || null,
      bot_action_description: text(configuration.action_description) || null,
    };
    return {
      task,
      campaign,
      verificationConfiguration,
      sessionId: text(row.session_id) || null,
    };
  });
}

function adminTestTaskText(
  entry: AdminTestTaskEntry,
  category: TelegramTaskCategory,
): string {
  const campaign = entry.campaign;
  const details = entry.task.description
    ? `\n\n${escapeTelegramText(entry.task.description)}`
    : "";
  if (category === "join_chat") {
    return [
      "🧪 <b>ADMIN TEST · NO REWARD</b>",
      "",
      `${campaign.campaign_type === "group" ? "👥 Group" : "📣 Channel"}: <b>${escapeTelegramText(entry.task.title)}</b>`,
      details,
      "",
      "1. Press 🔗 Join Chat and join the destination.",
      "2. Return and press ✅ Joined to use the normal membership check.",
      "3. This test never credits FCX or changes campaign statistics.",
    ].join("\n");
  }
  const objective = campaign.bot_objective === "start_bot"
    ? "Open the test Bot and press START."
    : "Open the test Bot and complete the configured interaction.";
  return [
    "🧪 <b>ADMIN TEST · NO REWARD</b>",
    "",
    `🤖 <b>${escapeTelegramText(entry.task.title)}</b>`,
    details,
    "",
    `1. Press ✉️ Message Bot. ${escapeTelegramText(objective)}`,
    "2. Return and press ✅ Started to record this isolated test.",
    "3. This test never credits FCX or changes campaign statistics.",
  ].join("\n");
}

async function updateBrowse(
  admin: AdminClient,
  browse: BrowseSession,
  expectedVersion: number,
  patch: Partial<BrowseSession>,
): Promise<BrowseSession | null> {
  const { data, error } = await admin
    .from("telegram_task_browse_sessions")
    .update({
      ...(patch.current_task_id !== undefined
        ? { current_task_id: patch.current_task_id }
        : {}),
      ...(patch.current_task_session_id !== undefined
        ? { current_task_session_id: patch.current_task_session_id }
        : {}),
      ...(patch.current_test_campaign_id !== undefined
        ? { current_test_campaign_id: patch.current_test_campaign_id }
        : {}),
      ...(patch.current_test_task_session_id !== undefined
        ? { current_test_task_session_id: patch.current_test_task_session_id }
        : {}),
      ...(patch.awaiting_task_session_id !== undefined
        ? { awaiting_task_session_id: patch.awaiting_task_session_id }
        : {}),
      ...(patch.awaiting_input_mode !== undefined
        ? { awaiting_input_mode: patch.awaiting_input_mode }
        : {}),
      ...(patch.message_id !== undefined
        ? { message_id: patch.message_id }
        : {}),
      ...(patch.skipped_task_ids !== undefined
        ? { skipped_task_ids: patch.skipped_task_ids }
        : {}),
      ...(patch.unavailable_task_ids !== undefined
        ? { unavailable_task_ids: patch.unavailable_task_ids }
        : {}),
      ...(patch.had_eligible_tasks !== undefined
        ? { had_eligible_tasks: patch.had_eligible_tasks }
        : {}),
      ...(patch.version !== undefined ? { version: patch.version } : {}),
      ...(patch.expires_at !== undefined
        ? { expires_at: patch.expires_at }
        : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", browse.id)
    .eq("user_id", browse.user_id)
    .eq("version", expectedVersion)
    .gt("expires_at", new Date().toISOString())
    .select("*")
    .maybeSingle();
  if (error) throw new Error("Unable to update your Telegram task session.");
  return asBrowseSession(data);
}

async function startStandardTaskSession(
  admin: AdminClient,
  profile: TelegramProfile,
  taskId: string,
  targetingContext: TelegramTaskTargetingContext,
): Promise<string> {
  const { data, error } = await admin.rpc("start_task_session_for_user", {
    p_user_id: profile.id,
    p_task_id: taskId,
    p_country_code: targetingContext.countryCode,
    p_device_type: targetingContext.deviceType,
  });
  if (error) throw new Error("Unable to start this Telegram task session.");
  const result = rpcObject(data);
  if (result.success !== true) {
    throw new TelegramTaskUnavailableError(
      typeof result.error === "string"
        ? result.error
        : "This task is no longer available.",
    );
  }
  const sessionId = text(object(result.session).id);
  if (
    !sessionId ||
    !activeTaskSessionStatus(text(object(result.session).status))
  ) {
    throw new TelegramTaskUnavailableError(
      "This task already has an active or completed submission.",
    );
  }
  return sessionId;
}

async function prepareBotCampaign(
  admin: AdminClient,
  profile: TelegramProfile,
  task: TelegramTask,
  existingSessionId: string | null,
  targetingContext: TelegramTaskTargetingContext,
): Promise<{ sessionId: string; targetUrl: string }> {
  const action = existingSessionId ? "telegram_resume" : "telegram_start";
  const { data, error } = await admin.functions.invoke(
    "telegram-bot-campaign",
    {
      body: {
        action,
        telegram_user_id: String(profile.telegram_id),
        ...(existingSessionId
          ? { session_id: existingSessionId }
          : {
              task_id: task.id,
              country_code: targetingContext.countryCode,
              device_type: targetingContext.deviceType,
            }),
      },
    },
  );
  if (error)
    throw new Error(
      existingSessionId
        ? "This Telegram Bot task session is unavailable."
        : "This Telegram Bot task could not be started.",
    );
  const result = ensureRpcSuccess(
    data,
    "This Telegram Bot task session is unavailable.",
  );
  const sessionId = text(result.session_id);
  const expiresAt = text(result.expires_at);
  const expiryTime = Date.parse(expiresAt);
  const targetUrl = telegramTaskUrl(text(result.bot_url));
  if (
    !sessionId ||
    !expiresAt ||
    !Number.isFinite(expiryTime) ||
    expiryTime <= Date.now() ||
    !targetUrl
  ) {
    throw new Error(
      "Telegram Bot campaign settings are incomplete or expired.",
    );
  }
  return { sessionId, targetUrl };
}

async function prepareTaskSession(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  entry: EligibleTelegramTask,
): Promise<{ sessionId: string; targetUrl: string }> {
  const { task, campaign, existingSession } = entry;
  if (!campaign || telegramTaskCategory(task, campaign) !== browse.category) {
    throw new TelegramTaskUnavailableError(
      "This Telegram task has no supported advertiser campaign.",
    );
  }
  const campaignUrl = telegramTaskUrl(campaign.channel_url);
  if (
    !campaignUrl ||
    (campaign.campaign_type !== "bot" && !campaign.channel_chat_id)
  ) {
    throw new TelegramTaskUnavailableError(
      "This advertiser campaign is missing its verified Telegram destination.",
    );
  }
  const existingSessionId = existingSession?.id ?? null;
  let sessionId: string;
  let targetUrl = campaignUrl;

  if (browse.category === "message_bot" && campaign.campaign_type === "bot") {
    const prepared = await prepareBotCampaign(
      admin,
      profile,
      task,
      existingSessionId,
      entry.targetingContext,
    );
    sessionId = prepared.sessionId;
    targetUrl = prepared.targetUrl;
  } else if (browse.category === "message_bot") {
    throw new TelegramTaskUnavailableError(
      "This Bot task is not backed by an advertiser Bot campaign.",
    );
  } else if (
    existingSession &&
    activeTaskSessionStatus(existingSession.status)
  ) {
    sessionId = existingSession.id;
  } else if (campaign.campaign_type === "group") {
    if (!campaign.channel_chat_id) {
      throw new TelegramTaskUnavailableError(
        "This group campaign is missing its verified Telegram destination.",
      );
    }
    const member = await getTelegramChatMember(
      campaign.channel_chat_id,
      profile.telegram_id,
    );
    if (!member)
      throw new Error("Group membership eligibility could not be checked.");
    const precheck = membershipPrecheck(member.status, member.is_member);
    if (!precheck)
      throw new TelegramTaskUnavailableError(
        "This group task is only available to new members.",
      );
    const { data, error } = await admin.rpc(
      "start_telegram_group_campaign_participation",
      {
        p_user_id: profile.id,
        p_task_id: task.id,
        p_country_code: entry.targetingContext.countryCode,
        p_device_type: entry.targetingContext.deviceType,
        p_membership_precheck: precheck,
      },
    );
    if (error) throw new Error("Unable to start this group task session.");
    const result = rpcObject(data);
    if (result.success !== true) {
      throw new TelegramTaskUnavailableError(
        typeof result.error === "string"
          ? result.error
          : "This group task is no longer available.",
      );
    }
    sessionId = text(object(result.session).id);
    if (!sessionId) throw new Error("Group task session was not returned.");
  } else if (campaign.campaign_type === "channel") {
    sessionId = await startStandardTaskSession(
      admin,
      profile,
      task.id,
      entry.targetingContext,
    );
  } else {
    throw new TelegramTaskUnavailableError(
      "This task has no supported advertiser campaign type.",
    );
  }

  await markTaskTargetingContext(
    admin,
    profile.id,
    sessionId,
    entry.targetingContext,
  );
  const validatedUrl = telegramTaskUrl(targetUrl);
  if (!validatedUrl)
    throw new Error("This task does not have a valid Telegram destination.");
  return { sessionId, targetUrl: validatedUrl };
}

function taskMarkup(
  browse: BrowseSession,
  task: TelegramTask,
  targetUrl: string,
  campaign: TelegramTaskCampaign | null,
) {
  return telegramTaskInlineKeyboard(browse, task, targetUrl, campaign);
}

function taskInstructionsText(
  task: TelegramTask,
  category: TelegramTaskCategory,
  campaign: TelegramTaskCampaign | null,
): string {
  return taskCardText(task, category, campaign);
}

async function editOrSend(
  admin: AdminClient,
  browse: BrowseSession,
  chatId: number,
  content: string,
  replyMarkup: { inline_keyboard: Array<Array<Record<string, unknown>>> },
): Promise<void> {
  if (browse.message_id) {
    const edited = await editTelegramMessage(
      chatId,
      browse.message_id,
      content,
      replyMarkup,
    );
    if (edited) return;
  }
  const sent = await sendTelegramMessageWithId(chatId, content, {
    replyMarkup,
  });
  if (!sent) throw new Error("Unable to display Telegram task navigation.");
  const { error } = await admin
    .from("telegram_task_browse_sessions")
    .update({
      message_id: sent.message_id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", browse.id)
    .eq("user_id", browse.user_id)
    .eq("version", browse.version)
    .gt("expires_at", new Date().toISOString());
  if (error) throw new Error("Unable to save Telegram task message state.");
  browse.message_id = sent.message_id;
}

async function displayNextTask(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
  announcement = "",
): Promise<void> {
  const targetingContext = await telegramTargetingContext(admin, profile.id);
  let attempts = 0;
  while (attempts < 50) {
    attempts += 1;
    if (browse.admin_test_mode) {
      const entries = await adminTestTasksFor(
        admin,
        profile,
        browse.category,
      );
      const entry = entries.find((candidate) =>
        !browse.skipped_task_ids.includes(candidate.task.id) &&
        !browse.unavailable_task_ids.includes(candidate.task.id)
      );
      if (!entry) {
        const next = await updateBrowse(admin, browse, browse.version, {
          current_task_id: null,
          current_task_session_id: null,
          current_test_campaign_id: null,
          current_test_task_session_id: null,
          awaiting_task_session_id: null,
          awaiting_input_mode: null,
          version: browse.version + 1,
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        });
        if (!next) throw new Error("This Telegram task session has expired.");
        const content =
          `${announcement ? `${announcement}\n\n` : ""}<b>😔 No isolated test tasks available right now</b>\n\nThere are currently no test campaigns in this category. Normal paid tasks are not shown while Test Mode is active.`;
        await editOrSend(admin, next, chatId, content, emptyKeyboard(next));
        return;
      }

      const { data, error } = await admin.rpc(
        "start_telegram_admin_test_task_for_bot",
        {
          p_profile_id: profile.id,
          p_telegram_user_id: profile.telegram_id,
          p_campaign_id: entry.task.id,
        },
      );
      if (error) throw new Error("Unable to start the isolated Telegram test task.");
      const started = ensureRpcSuccess(
        data,
        "Unable to start the isolated Telegram test task.",
      );
      const sessionId = text(started.session_id);
      const targetUrl = telegramTaskUrl(text(started.destination_url));
      if (
        !sessionId ||
        started.status !== "started" ||
        !targetUrl ||
        started.campaign_type !== entry.campaign.campaign_type
      ) {
        throw new Error("Isolated Telegram task session returned invalid data.");
      }
      const next = await updateBrowse(admin, browse, browse.version, {
        current_task_id: null,
        current_task_session_id: null,
        current_test_campaign_id: entry.task.id,
        current_test_task_session_id: sessionId,
        awaiting_task_session_id: null,
        awaiting_input_mode: null,
        had_eligible_tasks: true,
        version: browse.version + 1,
        expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      });
      if (!next) throw new Error("This Telegram task session has expired.");
      await editOrSend(
        admin,
        next,
        chatId,
        `${announcement ? `${announcement}\n\n` : ""}${adminTestTaskText(entry, next.category)}`,
        taskMarkup(next, entry.task, targetUrl, entry.campaign),
      );
      return;
    }

    const candidates = await eligibleTasksFor(
      admin,
      profile,
      browse,
      targetingContext,
    );
    const entry = candidates[0];
    if (!entry) {
      const next = await updateBrowse(admin, browse, browse.version, {
        current_task_id: null,
        current_task_session_id: null,
        awaiting_task_session_id: null,
        awaiting_input_mode: null,
        version: browse.version + 1,
        expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      });
      if (!next) throw new Error("This Telegram task session has expired.");
      const allViewed =
        next.skipped_task_ids.length > 0 && next.had_eligible_tasks;
      const targetingNotice =
        !targetingContext.countryCode || !targetingContext.deviceType
          ? "\n\nSome targeted campaigns may be unavailable because your recent country or device context could not be determined. Open FaucetX and start a task from your current device to refresh it."
          : "";
      const content = allViewed
        ? `${announcement ? `${announcement}\n\n` : ""}<b>🎉 You've viewed all available tasks!</b>\n\nThere are no more tasks available in this category right now. Check back later for new opportunities.`
        : `${announcement ? `${announcement}\n\n` : ""}<b>😔 No tasks available right now</b>\n\nThere are currently no available tasks in this category. Please check back later.${targetingNotice}`;
      await editOrSend(admin, next, chatId, content, emptyKeyboard(next));
      return;
    }

    let prepared: { sessionId: string; targetUrl: string };
    try {
      prepared = await prepareTaskSession(admin, profile, browse, entry);
    } catch (error) {
      if (!(error instanceof TelegramTaskUnavailableError)) throw error;
      const updated = await updateBrowse(admin, browse, browse.version, {
        unavailable_task_ids: [...browse.unavailable_task_ids, entry.task.id],
        awaiting_task_session_id: null,
        awaiting_input_mode: null,
        version: browse.version + 1,
      });
      if (!updated) throw new Error("This Telegram task session has expired.");
      Object.assign(browse, updated);
      console.warn("telegram_task_unavailable", {
        taskId: entry.task.id,
        reason: error instanceof Error ? error.message : "unknown",
      });
      continue;
    }

    const next = await updateBrowse(admin, browse, browse.version, {
      current_task_id: entry.task.id,
      current_task_session_id: prepared.sessionId,
      awaiting_task_session_id: null,
      awaiting_input_mode: null,
      had_eligible_tasks: true,
      version: browse.version + 1,
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    });
    if (!next) throw new Error("This Telegram task session has expired.");
    const content = `${announcement ? `${announcement}\n\n` : ""}${taskInstructionsText(entry.task, next.category, entry.campaign)}`;
    await editOrSend(
      admin,
      next,
      chatId,
      content,
      taskMarkup(next, entry.task, prepared.targetUrl, entry.campaign),
    );
    return;
  }
  throw new Error("Unable to find an eligible Telegram task.");
}

async function beginBrowse(
  telegramId: number,
  category: TelegramTaskCategory,
  chatId: number,
): Promise<void> {
  const admin = getAdminClient();
  const profile = await telegramProfile(admin, telegramId);
  if (!profile) {
    await sendTelegramMessage(
      chatId,
      "Link your FaucetX account before browsing Telegram tasks.",
      {
        replyMarkup: HOME_KEYBOARD,
      },
    );
    return;
  }
  const adminState = await telegramBotAdminState(telegramId, admin);
  const now = new Date().toISOString();
  const { error: expireError } = await admin
    .from("telegram_task_browse_sessions")
    .update({ expires_at: now, updated_at: now })
    .eq("user_id", profile.id)
    .gt("expires_at", now);
  if (expireError) throw new Error("Unable to start Telegram task browsing.");
  const { data, error } = await admin
    .from("telegram_task_browse_sessions")
    .insert({
      user_id: profile.id,
      telegram_user_id: telegramId,
      category,
      admin_test_mode: adminState.testModeEnabled,
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    })
    .select("*")
    .single();
  if (error) throw new Error("Unable to start Telegram task browsing.");
  const browse = asBrowseSession(data);
  if (!browse) throw new Error("Unable to create Telegram task session.");
  await displayNextTask(admin, profile, browse, chatId);
}

async function currentBrowseForUser(
  admin: AdminClient,
  profile: TelegramProfile,
): Promise<BrowseSession | null> {
  const { data, error } = await admin
    .from("telegram_task_browse_sessions")
    .select("*")
    .eq("user_id", profile.id)
    .eq("telegram_user_id", profile.telegram_id)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("Unable to load your Telegram task session.");
  return asBrowseSession(data);
}

async function claimCallback(
  admin: AdminClient,
  callback: TelegramTaskCallback,
): Promise<{ browse: BrowseSession; action: string } | null> {
  const parsed = parseTaskCallbackData(callback.data);
  const message = callback.message;
  if (
    !parsed ||
    !message ||
    message.chat.type !== "private" ||
    message.chat.id !== callback.from.id
  )
    return null;
  const { data, error } = await admin
    .from("telegram_task_browse_sessions")
    .update({
      version: parsed.version + 1,
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", parsed.sessionId)
    .eq("telegram_user_id", callback.from.id)
    .eq("message_id", message.message_id)
    .eq("version", parsed.version)
    .gt("expires_at", new Date().toISOString())
    .select("*")
    .maybeSingle();
  if (error) throw new Error("Unable to validate Telegram task button.");
  const browse = asBrowseSession(data);
  return browse ? { browse, action: parsed.action } : null;
}

async function readTask(
  admin: AdminClient,
  taskId: string,
): Promise<TelegramTask | null> {
  const { data, error } = await admin
    .from("sponsored_tasks")
    .select(
      "id,advertiser_id,title,description,category,status,reward_amount,starts_at,expires_at,max_participants,completed_count,budget,spent,country_targeting,device_targeting,task_config",
    )
    .eq("id", taskId)
    .maybeSingle();
  if (error) throw new Error("Unable to load the current Telegram task.");
  return data as TelegramTask | null;
}

async function readCampaign(
  admin: AdminClient,
  taskId: string,
): Promise<TelegramTaskCampaign | null> {
  const campaigns = await campaignsForTasks(admin, [taskId]);
  return campaigns.get(taskId) ?? null;
}

async function refreshTaskCard(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
  prefix = "",
): Promise<void> {
  if (browse.admin_test_mode) {
    if (!browse.current_test_campaign_id) return;
    const entries = await adminTestTasksFor(admin, profile, browse.category);
    const entry = entries.find((candidate) =>
      candidate.task.id === browse.current_test_campaign_id
    );
    if (!entry) {
      throw new TelegramTaskUnavailableError(
        "This isolated Telegram test task is no longer available.",
      );
    }
    const targetUrl = telegramTaskUrl(entry.campaign.channel_url);
    if (!targetUrl) throw new Error("This test task link is unavailable.");
    await editOrSend(
      admin,
      browse,
      chatId,
      `${prefix ? `${escapeTelegramText(prefix)}\n\n` : ""}${adminTestTaskText(entry, browse.category)}`,
      taskMarkup(browse, entry.task, targetUrl, entry.campaign),
    );
    return;
  }
  if (!browse.current_task_id) return;
  const task = await readTask(admin, browse.current_task_id);
  const campaign = await readCampaign(admin, browse.current_task_id);
  if (!task) throw new Error("This Telegram task is no longer available.");
  if (!campaign || telegramTaskCategory(task, campaign) !== browse.category) {
    throw new TelegramTaskUnavailableError(
      "This Telegram campaign is no longer available.",
    );
  }
  const url =
    browse.category === "message_bot" && campaign?.campaign_type === "bot"
      ? await botCampaignTargetUrl(admin, profile, browse)
      : telegramTaskUrl(campaign.channel_url);
  if (!url) throw new Error("This Telegram task link is unavailable.");
  const content = `${prefix ? `${escapeTelegramText(prefix)}\n\n` : ""}${taskInstructionsText(task, browse.category, campaign)}`;
  await editOrSend(
    admin,
    browse,
    chatId,
    content,
    taskMarkup(browse, task, url, campaign),
  );
}

async function completeAdminTestTaskAndContinue(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
  evidence: JsonRecord,
): Promise<void> {
  if (!browse.current_test_campaign_id || !browse.current_test_task_session_id) {
    throw new Error("This isolated test task session is unavailable.");
  }
  const { data, error } = await admin.rpc(
    "complete_telegram_admin_test_task_for_bot",
    {
      p_profile_id: profile.id,
      p_telegram_user_id: profile.telegram_id,
      p_session_id: browse.current_test_task_session_id,
      p_evidence: evidence,
    },
  );
  if (error) throw new Error("Unable to record the isolated test completion.");
  const result = ensureRpcSuccess(
    data,
    "Unable to record the isolated test completion.",
  );
  if (result.rewarded !== false) {
    throw new Error("Isolated test completion returned an invalid reward state.");
  }
  const next = await updateBrowse(admin, browse, browse.version, {
    current_task_id: null,
    current_task_session_id: null,
    current_test_campaign_id: null,
    current_test_task_session_id: null,
    awaiting_task_session_id: null,
    awaiting_input_mode: null,
    version: browse.version + 1,
  });
  if (!next) throw new Error("This Telegram task session has expired.");
  await displayNextTask(
    admin,
    profile,
    next,
    chatId,
    "✅ Test completion recorded. No FCX reward or financial transaction was created.",
  );
}

async function verifyAdminTestMembership(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
): Promise<void> {
  if (!browse.current_test_campaign_id || !browse.current_test_task_session_id) {
    throw new Error("This isolated test task session is unavailable.");
  }
  const entries = await adminTestTasksFor(admin, profile, "join_chat");
  const entry = entries.find((candidate) =>
    candidate.task.id === browse.current_test_campaign_id
  );
  const chatIdValue = text(entry?.verificationConfiguration.chat_id);
  if (!entry || !chatIdValue) {
    throw new TelegramTaskUnavailableError(
      "This test campaign has no verified Telegram destination.",
    );
  }
  const member = await getTelegramChatMember(chatIdValue, profile.telegram_id);
  if (!member) throw new Error("Telegram membership eligibility could not be checked.");
  const precheck = membershipPrecheck(member.status, member.is_member);
  if (precheck) {
    await refreshTaskCard(
      admin,
      profile,
      browse,
      chatId,
      "Telegram does not currently report you as a member. Join the chat, then press ✅ Joined again.",
    );
    return;
  }

  const { data, error } = await admin.rpc(
    "record_telegram_admin_test_verification",
    {
      p_session_id: browse.current_test_task_session_id,
      p_profile_id: profile.id,
      p_evidence: {
        method: "telegram_getChatMember",
        campaign_type: entry.campaign.campaign_type,
        member_status: member.status,
        checked_at: new Date().toISOString(),
      },
    },
  );
  if (error) throw new Error("Unable to record isolated membership verification.");
  const result = ensureRpcSuccess(
    data,
    "Unable to record isolated membership verification.",
  );
  const retentionRequired =
    entry.verificationConfiguration.retention_required === true;
  const retentionHours = Number(entry.verificationConfiguration.retention_hours);
  if (retentionRequired) {
    if (!Number.isSafeInteger(retentionHours) || retentionHours < 1) {
      throw new Error("The isolated test campaign retention configuration is invalid.");
    }
    const verifiedAt = Date.parse(text(result.verified_at));
    if (!Number.isFinite(verifiedAt)) {
      throw new Error("Telegram membership verification returned an invalid timestamp.");
    }
    const remainingHours = Math.max(
      0,
      Math.ceil((verifiedAt + retentionHours * 3_600_000 - Date.now()) / 3_600_000),
    );
    if (remainingHours > 0) {
      await refreshTaskCard(
        admin,
        profile,
        browse,
        chatId,
        `Membership verified. Stay in the ${entry.campaign.campaign_type} for ${remainingHours} more hour(s), then press ✅ Joined again.`,
      );
      return;
    }
  }
  await completeAdminTestTaskAndContinue(
    admin,
    profile,
    browse,
    chatId,
    { source: "telegram_joined_button" },
  );
}

async function botCampaignTargetUrl(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
): Promise<string> {
  if (!browse.current_task_session_id)
    throw new Error("The Bot campaign session is unavailable.");
  const { data, error } = await admin.functions.invoke(
    "telegram-bot-campaign",
    {
      body: {
        action: "telegram_resume",
        telegram_user_id: String(profile.telegram_id),
        session_id: browse.current_task_session_id,
      },
    },
  );
  if (error) throw new Error("The Bot campaign session is unavailable.");
  const result = ensureRpcSuccess(
    data,
    "The Bot campaign link is unavailable.",
  );
  const expiresAt =
    typeof result.expires_at === "string" ? Date.parse(result.expires_at) : NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error("The Bot campaign session has expired.");
  }
  const url = telegramTaskUrl(text(result.bot_url));
  if (!url) throw new Error("The Bot campaign link is unavailable.");
  return url;
}

async function markUnavailableAndContinue(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
  announcement: string,
): Promise<void> {
  if (!browse.current_task_id) return;
  const updated = await updateBrowse(admin, browse, browse.version, {
    unavailable_task_ids: [
      ...browse.unavailable_task_ids,
      browse.current_task_id,
    ],
    current_task_id: null,
    current_task_session_id: null,
    awaiting_task_session_id: null,
    awaiting_input_mode: null,
    version: browse.version,
  });
  if (!updated) throw new Error("This Telegram task session has expired.");
  await displayNextTask(admin, profile, updated, chatId, announcement);
}

async function addTaskAttempt(
  admin: AdminClient,
  browse: BrowseSession,
  method: string,
  success: boolean,
  status: string,
  error?: string,
): Promise<void> {
  if (!browse.current_task_session_id) return;
  const { error: insertError } = await admin
    .from("task_verification_attempts")
    .insert({
      session_id: browse.current_task_session_id,
      user_id: browse.user_id,
      method,
      submitted_data: {},
      success,
      status,
      error_code: success ? null : status,
      error: error ?? null,
    });
  if (insertError)
    throw new Error("Unable to record Telegram verification attempt.");
}

async function setAwaitingInput(
  admin: AdminClient,
  browse: BrowseSession,
): Promise<void> {
  if (!browse.current_task_session_id)
    throw new Error("The task session is unavailable.");
  const updated = await updateBrowse(admin, browse, browse.version, {
    awaiting_task_session_id: browse.current_task_session_id,
    awaiting_input_mode: "code",
  });
  if (!updated) throw new Error("This Telegram task session has expired.");
  Object.assign(browse, updated);
}

async function verifyMembership(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  task: TelegramTask,
  campaign: TelegramTaskCampaign,
  chatId: number,
): Promise<void> {
  if (!browse.current_task_session_id)
    throw new Error("The task session is unavailable.");
  if (
    !["channel", "group"].includes(campaign.campaign_type ?? "") ||
    telegramTaskCategory(task, campaign) !== "join_chat"
  ) {
    throw new TelegramTaskUnavailableError(
      "This task has no supported channel or group campaign verification.",
    );
  }

  const { data, error } = await admin.functions.invoke(
    "telegram-channel-campaign",
    telegramInternalServiceOptions({
      action: "telegram_verify_initial",
      telegram_user_id: String(profile.telegram_id),
      session_id: browse.current_task_session_id,
    }),
  );
  if (error) throw new Error("Unable to verify Telegram campaign membership.");
  const result = rpcObject(data);
  if (result.status === "rewarded" || result.task_session_status === "rewarded") {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      `✅ Membership verified and ${Number(result.reward ?? 0).toLocaleString("en-US")} FCX was settled securely.`,
    );
    return;
  }
  if (result.error_code === "not_joined") {
    await refreshTaskCard(
      admin,
      profile,
      browse,
      chatId,
      "You are not a member yet. Join the chat first, then press ✅ Joined again.",
    );
    return;
  }
  if (result.success !== true || result.status !== "retention_pending") {
    throw new Error(
      typeof result.error === "string"
        ? result.error
        : "The campaign membership requirement could not be recorded.",
    );
  }
  const deadline =
    typeof result.retention_deadline === "string"
      ? Date.parse(result.retention_deadline)
      : NaN;
  if (!Number.isFinite(deadline)) {
    throw new Error("The campaign retention deadline was not returned.");
  }
  const remainingHours = Math.max(
    0,
    Math.ceil((deadline - Date.now()) / 3_600_000),
  );
  await refreshTaskCard(
    admin,
    profile,
    browse,
    chatId,
    remainingHours > 0
      ? `Membership verified. Stay in the ${campaign.campaign_type} for ${remainingHours} more hour(s), then press ✅ Joined again.`
      : "Membership verified. Press ✅ Joined again to complete the final membership check.",
  );
}

async function verifyChannelCampaignRetention(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  campaign: TelegramTaskCampaign,
  chatId: number,
): Promise<void> {
  if (!browse.current_task_session_id)
    throw new Error("The task session is unavailable.");
  const { data: session, error: sessionError } = await admin
    .from("task_sessions")
    .select("status,retention_deadline")
    .eq("id", browse.current_task_session_id)
    .eq("user_id", profile.id)
    .maybeSingle();
  if (sessionError) throw new Error("Unable to load your task progress.");
  if (session && ["rejected", "expired"].includes(session.status)) {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "This campaign participation is no longer available.",
    );
    return;
  }
  if (
    !session ||
    session.status !== "retention_pending" ||
    !session.retention_deadline
  ) {
    const task = browse.current_task_id
      ? await readTask(admin, browse.current_task_id)
      : null;
    if (!task) throw new Error("This Telegram task is no longer available.");
    await verifyMembership(admin, profile, browse, task, campaign, chatId);
    return;
  }
  const { data, error } = await admin.functions.invoke(
    "telegram-channel-campaign",
    telegramInternalServiceOptions({
      action: "telegram_verify_retention",
      telegram_user_id: String(profile.telegram_id),
      session_id: browse.current_task_session_id,
    }),
  );
  if (error) throw new Error("Unable to verify Telegram campaign retention.");
  const result = rpcObject(data);
  if (result.error_code === "retention_pending") {
    const deadline = Date.parse(String(result.retention_deadline ?? ""));
    const serverNow = Date.parse(String(result.server_now ?? ""));
    const hours =
      Number.isFinite(deadline) && Number.isFinite(serverNow)
        ? Math.max(1, Math.ceil((deadline - serverNow) / 3_600_000))
        : 1;
    await refreshTaskCard(
      admin,
      profile,
      browse,
      chatId,
      `You still need to remain a member for ${hours} more hour(s).`,
    );
    return;
  }
  if (result.status === "rejected" || result.status === "expired") {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      typeof result.error === "string"
        ? result.error
        : "Membership was not maintained for the required stay period.",
    );
    return;
  }
  if (result.success !== true || result.status !== "rewarded") {
    await refreshTaskCard(
      admin,
      profile,
      browse,
      chatId,
      typeof result.error === "string"
        ? result.error
        : "The campaign could not be settled.",
    );
    return;
  }
  await markUnavailableAndContinue(
    admin,
    profile,
    browse,
    chatId,
    `✅ Membership retained and ${Number(result.reward ?? 0).toLocaleString("en-US")} FCX was settled securely.`,
  );
}

async function checkBotCampaign(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
): Promise<void> {
  if (!browse.current_task_session_id)
    throw new Error("The Bot campaign session is unavailable.");
  const { data, error } = await admin.rpc("get_telegram_bot_campaign_session", {
    p_user_id: browse.user_id,
    p_session_id: browse.current_task_session_id,
  });
  if (error) throw new Error("Unable to check the Bot campaign.");
  const result = rpcObject(data);
  if (
    result.task_session_status === "rewarded" ||
    result.status === "rewarded"
  ) {
    const forwarded = result.verification_method === "forwarded_message";
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      forwarded
        ? "✅ Your forwarded advertiser bot message was verified and your reward was settled."
        : "✅ The advertiser’s signed verification and code were accepted. FaucetX settled your reward.",
    );
    return;
  }
  if (
    result.status === "expired" ||
    result.task_session_status === "expired" ||
    result.status === "rejected"
  ) {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "This Bot task session has expired.",
    );
    return;
  }
  if (result.verification_method === "forwarded_message") {
    await sendTelegramMessage(
      chatId,
      "🤖 OPEN ADVERTISER BOT\n\nOpen the advertiser's bot and press START.\n\nAfter the bot sends you a message:\n1. Return to FaucetX Rewards.\n2. Forward that actual message to this chat.\n3. FaucetX will verify it automatically.\n4. Your reward will be credited after successful verification.",
    );
    return;
  }
  let message =
    "Pressing ✅ Started does not award FCX. Open the advertiser bot and complete the configured interaction first.";
  if (result.status === "bot_started") {
    await setAwaitingInput(admin, browse);
    message =
      "The advertiser bot interaction was verified. Send the FX-XXXXXX verification code it provided here; FaucetX will still wait for the signed completion callback before settling the reward.";
  } else if (result.status === "code_submitted") {
    const updated = await updateBrowse(admin, browse, browse.version, {
      awaiting_task_session_id: null,
      awaiting_input_mode: null,
    });
    if (updated) Object.assign(browse, updated);
    message =
      "Your code was accepted. FaucetX is waiting for the advertiser bot’s signed verification callback. No reward is credited until both checks succeed.";
  }
  await sendTelegramMessage(chatId, message);
}

export async function handleTelegramForwardedBotProof(
  message: TelegramTaskMessage,
  updateId: number,
): Promise<boolean> {
  if (
    message.chat.type !== "private" ||
    message.from?.id !== message.chat.id
  ) return false;
  const admin = getAdminClient();
  const profile = await telegramProfile(admin, message.from.id);
  if (!profile) {
    if (message.forward_origin) {
      await sendTelegramMessage(
        message.chat.id,
        "Link your Telegram account to FaucetX Rewards, then start a Bot campaign before forwarding its message.",
      );
      return true;
    }
    return false;
  }
  const browse = await currentBrowseForUser(admin, profile);
  const task = browse?.current_task_id
    ? await readTask(admin, browse.current_task_id)
    : null;
  const campaign = task ? await readCampaign(admin, task.id) : null;
  const isForwardedBotSession = Boolean(
    browse?.current_task_session_id &&
      browse.category === "message_bot" &&
      campaign?.campaign_type === "bot" &&
      campaign.verification_method === "forwarded_message",
  );
  if (!message.forward_origin) {
    if (!isForwardedBotSession) return false;
    await sendTelegramMessage(
      message.chat.id,
      "Copied text and screenshots cannot be verified. Open the advertiser bot, press START, then forward the actual message it sends to this chat.",
    );
    return true;
  }
  if (!isForwardedBotSession || !browse?.current_task_session_id) {
    await sendTelegramMessage(
      message.chat.id,
      "There is no active Bot campaign session for this forwarded message. Start a Bot campaign from FaucetX Rewards first, then forward a new message from the advertiser's bot.",
    );
    return true;
  }
  const origin = message.forward_origin;
  if (
    origin.type !== "user" ||
    typeof origin.date !== "number" ||
    !Number.isSafeInteger(origin.date) ||
    !origin.sender_user ||
    !Number.isSafeInteger(origin.sender_user.id) ||
    typeof origin.sender_user.is_bot !== "boolean"
  ) {
    await sendTelegramMessage(
      message.chat.id,
      "This forward hides its original sender or came from a chat or channel. FaucetX can verify only a direct forward from the advertiser's bot. Forward the actual bot message instead.",
    );
    return true;
  }
  if (!Number.isSafeInteger(updateId) || updateId < 0) {
    throw new Error("Telegram update ID is invalid.");
  }
  const { data, error } = await admin.rpc(
    "verify_telegram_bot_forwarded_message",
    {
      p_session_id: browse.current_task_session_id,
      p_user_id: profile.id,
      p_telegram_user_id: String(profile.telegram_id),
      p_telegram_update_id: updateId,
      p_incoming_message_id: message.message_id,
      p_origin_type: origin.type,
      p_origin_sender_id: origin.sender_user.id,
      p_origin_is_bot: origin.sender_user.is_bot,
      p_origin_username: origin.sender_user.username ?? null,
      p_origin_date: new Date(origin.date * 1000).toISOString(),
    },
  );
  if (error) throw new Error("Unable to verify the forwarded Bot message.");
  const result = rpcObject(data);
  if (result.success === true && result.status === "rewarded") {
    const details = [
      Number.isFinite(Number(result.reward))
        ? `Reward credited: ${Number(result.reward).toLocaleString("en-US")} FCX.`
        : null,
      Number.isFinite(Number(result.new_balance))
        ? `Your new balance is ${Number(result.new_balance).toLocaleString("en-US")} FCX.`
        : null,
    ].filter(Boolean).join("\n");
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      message.chat.id,
      `✅ BOT MESSAGE VERIFIED\n\nYour forwarded message has been verified successfully.\n\n${result.already_processed === true ? "This proof was already processed." : "Your campaign reward has been processed."}${details ? `\n\n${details}` : ""}`,
    );
    return true;
  }
  if (result.proof_verified === true) {
    const settlementMessages: Record<string, string> = {
      budget_exhausted:
        "The campaign budget is exhausted. No reward was credited. Try again if the advertiser reopens or funds the campaign.",
      daily_limit:
        "The campaign's daily spending limit has been reached. No reward was credited. Try again after the daily limit resets.",
      participant_limit:
        "The campaign has reached its participant limit. No reward was credited.",
      campaign_inactive:
        "The campaign is paused or unavailable. No reward was credited.",
      expired:
        "The campaign session expired before settlement. No reward was credited.",
    };
    await sendTelegramMessage(
      message.chat.id,
      `✅ BOT MESSAGE VERIFIED\n\nYour forwarded message is genuine, but no reward was credited. ${settlementMessages[String(result.error_code)] ?? "The campaign could not settle this reward. Please try again later."}`,
    );
    return true;
  }
  if (result.error_code === "expired") {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      message.chat.id,
      "This Bot campaign session expired. Start another available Bot task, then forward a new message from that advertiser's bot.",
    );
    return true;
  }
  const errors: Record<string, string> = {
    wrong_username:
      "That message is from a different bot. Open the advertiser bot from the task card and forward a message from that bot.",
    wrong_bot_id:
      "The bot identity does not match this campaign. Reopen the advertiser bot from the task card and forward a new message.",
    origin_not_bot:
      "The original sender is not a bot. Forward a message sent directly by the advertiser's bot.",
    message_before_session:
      "That bot message was sent before this task started. Press START in the advertiser bot again and forward its new message.",
    expired:
      "This Bot campaign session has expired. Start the task again from FaucetX Rewards, then forward a new bot message.",
    campaign_inactive:
      "This Bot campaign is currently paused or unavailable, so no reward was credited. Try again when the campaign is active.",
    budget_exhausted:
      "This campaign has no available reward budget. Try again if the advertiser funds it.",
    daily_limit:
      "This campaign has reached its daily spending limit. Try again after it resets.",
    already_verified:
      "This task session has already been completed. Start a different available Bot campaign.",
    session_already_completed:
      "This Bot task session was already completed. Start a different available Bot campaign.",
    duplicate_update:
      "This Telegram message was already submitted. Forward a new message from the advertiser's bot.",
    wrong_participant:
      "This forward does not match your active FaucetX task session. Start the task from your own Telegram account and forward a new message.",
  };
  await sendTelegramMessage(
    message.chat.id,
    errors[String(result.error_code)] ??
      "This message could not be accepted. Open the advertiser bot, press START, and forward an actual new message from it to this chat.",
  );
  return true;
}

async function handleStarted(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  chatId: number,
): Promise<void> {
  if (!browse.current_task_id || !browse.current_task_session_id)
    throw new Error("This task button has expired.");
  const task = await readTask(admin, browse.current_task_id);
  if (!task) throw new Error("This task is no longer available.");
  const campaign = await readCampaign(admin, task.id);
  if (
    !campaign ||
    campaign.campaign_type !== "bot" ||
    telegramTaskCategory(task, campaign) !== "message_bot"
  ) {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "This task does not have a supported advertiser Bot campaign.",
    );
    return;
  }
  await checkBotCampaign(admin, profile, browse, chatId);
}

async function handleReport(
  admin: AdminClient,
  browse: BrowseSession,
  chatId: number,
): Promise<void> {
  if (!browse.current_task_id) throw new Error("This task button has expired.");
  const task = await readTask(admin, browse.current_task_id);
  if (!task) throw new Error("This task is no longer available.");
  const content =
    "<b>Report this task</b>\n\nChoose the reason that best describes the issue.";
  await editOrSend(admin, browse, chatId, content, reportKeyboard(browse));
}

async function recordTaskReport(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  action: string,
  chatId: number,
): Promise<void> {
  const selected = REPORT_REASONS[Number(action.slice(1)) - 1];
  if (!selected || !browse.current_task_id)
    throw new Error("Invalid task report selection.");
  const { error } = await admin.from("telegram_task_reports").insert({
    task_id: browse.current_task_id,
    user_id: browse.user_id,
    telegram_user_id: browse.telegram_user_id,
    category: browse.category,
    reason: selected.code,
  });
  if (error?.code === "23505") {
    await refreshTaskCard(
      admin,
      profile,
      browse,
      chatId,
      "You have already reported this task.",
    );
    return;
  }
  if (error) throw new Error("Unable to record your task report.");
  await refreshTaskCard(
    admin,
    profile,
    browse,
    chatId,
    "✅ Your report was recorded. Thank you for helping keep FaucetX tasks safe.",
  );
}

async function processCallback(
  admin: AdminClient,
  callback: TelegramTaskCallback,
): Promise<boolean> {
  if (!parseTaskCallbackData(callback.data)) return false;
  const message = callback.message;
  if (
    !message ||
    message.chat.type !== "private" ||
    message.chat.id !== callback.from.id
  )
    return true;
  const claimed = await claimCallback(admin, callback);
  if (!claimed) {
    await sendTelegramMessage(
      message.chat.id,
      "This task button has expired. Please start a new task browsing session.",
    );
    return true;
  }
  const { browse, action } = claimed;
  const profile = await telegramProfile(admin, browse.telegram_user_id);
  if (!profile || profile.id !== browse.user_id) {
    await sendTelegramMessage(
      message.chat.id,
      "Your FaucetX profile could not be verified.",
    );
    return true;
  }
  const activeAdminState = await telegramBotAdminState(
    browse.telegram_user_id,
    admin,
  );
  if (activeAdminState.testModeEnabled !== browse.admin_test_mode) {
    const now = new Date().toISOString();
    const { error } = await admin
      .from("telegram_task_browse_sessions")
      .update({ expires_at: now, updated_at: now })
      .eq("id", browse.id)
      .eq("version", browse.version);
    if (error) throw new Error("Unable to invalidate the stale task session.");
    await sendTelegramMessage(
      message.chat.id,
      "This task session is no longer valid because administrator authorization or Test Mode changed. Start browsing again.",
    );
    return true;
  }

  if (action === "home") {
    const now = new Date().toISOString();
    const { error } = await admin
      .from("telegram_task_browse_sessions")
      .update({ expires_at: now, updated_at: now })
      .eq("id", browse.id)
      .eq("version", browse.version);
    if (error) throw new Error("Unable to close your Telegram task session.");
    await sendTelegramMessage(message.chat.id, "Choose an option:", {
      replyMarkup: HOME_KEYBOARD,
    });
    return true;
  }
  if (action === "back") {
    const now = new Date().toISOString();
    const { error } = await admin
      .from("telegram_task_browse_sessions")
      .update({ expires_at: now, updated_at: now })
      .eq("id", browse.id)
      .eq("version", browse.version);
    if (error) throw new Error("Unable to close your Telegram task session.");
    await sendTelegramMessage(
      message.chat.id,
      "💸 <b>Start Earning</b>\n\nChoose an earning option below to start completing tasks and earning FCX rewards.\n\nSelect the task category you want to participate in:",
      { replyMarkup: telegramBotEarningReplyKeyboard },
    );
    return true;
  }
  if (action === "join_chat" || action === "message_bot") {
    await beginBrowse(callback.from.id, action, message.chat.id);
    return true;
  }
  if (action === "skip") {
    const currentTaskId = browse.admin_test_mode
      ? browse.current_test_campaign_id
      : browse.current_task_id;
    if (!currentTaskId) {
      await sendTelegramMessage(
        message.chat.id,
        "There is no current task to skip.",
      );
      return true;
    }
    const updated = await updateBrowse(admin, browse, browse.version, {
      skipped_task_ids: [...browse.skipped_task_ids, currentTaskId],
      current_task_id: null,
      current_task_session_id: null,
      current_test_campaign_id: null,
      current_test_task_session_id: null,
      awaiting_task_session_id: null,
      awaiting_input_mode: null,
    });
    if (!updated) {
      await sendTelegramMessage(
        message.chat.id,
        "This task session has expired. Start browsing again.",
      );
      return true;
    }
    await displayNextTask(admin, profile, updated, message.chat.id);
    return true;
  }
  if (action === "again") {
    const updated = await updateBrowse(admin, browse, browse.version, {
      skipped_task_ids: [],
      current_task_id: null,
      current_task_session_id: null,
      current_test_campaign_id: null,
      current_test_task_session_id: null,
      awaiting_task_session_id: null,
      awaiting_input_mode: null,
    });
    if (!updated) {
      await sendTelegramMessage(
        message.chat.id,
        "This task session has expired. Start browsing again.",
      );
      return true;
    }
    await displayNextTask(admin, profile, updated, message.chat.id);
    return true;
  }
  if (action === "try") {
    await displayNextTask(admin, profile, browse, message.chat.id);
    return true;
  }
  if (action === "report") {
    if (browse.admin_test_mode) {
      await refreshTaskCard(
        admin,
        profile,
        browse,
        message.chat.id,
        "Reports are disabled for isolated test campaigns.",
      );
      return true;
    }
    await handleReport(admin, browse, message.chat.id);
    return true;
  }
  if (action === "cancel_report") {
    if (browse.admin_test_mode) return true;
    await refreshTaskCard(admin, profile, browse, message.chat.id);
    return true;
  }
  if (/^r[1-4]$/.test(action)) {
    if (browse.admin_test_mode) return true;
    await recordTaskReport(admin, profile, browse, action, message.chat.id);
    return true;
  }
  if (action === "joined" || action === "started") {
    if (browse.admin_test_mode) {
      if (
        !browse.current_test_campaign_id ||
        !browse.current_test_task_session_id
      ) {
        await sendTelegramMessage(
          message.chat.id,
          "This isolated test task button has expired.",
        );
        return true;
      }
      if (action === "joined") {
        if (browse.category !== "join_chat") {
          await sendTelegramMessage(
            message.chat.id,
            "This button is not valid for the current test campaign.",
          );
          return true;
        }
        await verifyAdminTestMembership(
          admin,
          profile,
          browse,
          message.chat.id,
        );
      } else {
        if (browse.category !== "message_bot") {
          await sendTelegramMessage(
            message.chat.id,
            "This button is not valid for the current test campaign.",
          );
          return true;
        }
        const entries = await adminTestTasksFor(admin, profile, "message_bot");
        const entry = entries.find((candidate) =>
          candidate.task.id === browse.current_test_campaign_id
        );
        if (
          !entry ||
          entry.campaign.campaign_type !== "bot" ||
          entry.verificationConfiguration.method !== "admin_simulation"
        ) {
          throw new TelegramTaskUnavailableError(
            "This test Bot task does not support isolated completion.",
          );
        }
        await completeAdminTestTaskAndContinue(
          admin,
          profile,
          browse,
          message.chat.id,
          { source: "telegram_started_button" },
        );
      }
      return true;
    }
    if (!browse.current_task_id || !browse.current_task_session_id) {
      await sendTelegramMessage(
        message.chat.id,
        "This task button has expired.",
      );
      return true;
    }
    const task = await readTask(admin, browse.current_task_id);
    const campaign = task ? await readCampaign(admin, task.id) : null;
    const unavailableReason = task
      ? telegramTaskCampaignUnavailableReason(task, campaign, browse.category)
      : "task_missing";
    if (!task || !campaign || unavailableReason) {
      const diagnosticReason = unavailableReason ??
        (!task ? "task_missing" : "campaign_missing");
      logger.warn({
        task_id: browse.current_task_id,
        campaign_found: Boolean(campaign),
        category: browse.category,
        reason: diagnosticReason,
      }, "Telegram task callback rejected because campaign is unavailable");
      const messageByReason: Record<string, string> = {
        campaign_missing: "This campaign configuration is unavailable. Please return to the task list.",
        campaign_owner_mismatch: "This campaign is no longer available. Please return to the task list.",
        campaign_type_mismatch: "This campaign does not match the current task. Please return to the task list.",
        task_missing: "This task is no longer available. Please return to the task list.",
        task_not_active: "This campaign is paused or no longer active.",
        campaign_not_started: "This campaign is not available yet.",
        campaign_expired: "This campaign has expired.",
        participant_limit_reached: "This campaign has reached its participant limit.",
        task_budget_exhausted: "This campaign has no remaining task budget.",
        campaign_budget_exhausted: "This campaign has no remaining reserved budget.",
        campaign_destination_invalid: "This campaign destination is unavailable.",
        invalid_campaign_schedule: "This campaign has an invalid schedule and is unavailable.",
      };
      await sendTelegramMessage(
        message.chat.id,
        messageByReason[diagnosticReason] ?? "This campaign is unavailable. Please return to the task list.",
      );
      return true;
    }
    if (action === "joined") {
      if (browse.category !== "join_chat") {
        await sendTelegramMessage(
          message.chat.id,
          "This button is not valid for the current campaign.",
        );
        return true;
      }
      await verifyChannelCampaignRetention(
        admin,
        profile,
        browse,
        campaign,
        message.chat.id,
      );
    } else {
      if (browse.category !== "message_bot") {
        await sendTelegramMessage(
          message.chat.id,
          "This button is not valid for the current campaign.",
        );
        return true;
      }
      await handleStarted(admin, profile, browse, message.chat.id);
    }
    return true;
  }
  return true;
}

async function submitBotCampaignCode(
  admin: AdminClient,
  profile: TelegramProfile,
  browse: BrowseSession,
  rawCode: string,
  chatId: number,
): Promise<void> {
  const code = normalizedCode(rawCode);
  if (!code) {
    await sendTelegramMessage(
      chatId,
      "Send the verification code in FX-XXXXXX format. Pressing ✅ Started alone does not award FCX.",
    );
    return;
  }
  if (!browse.current_task_session_id)
    throw new Error("Bot campaign verification is unavailable.");
  const { data, error } = await admin.functions.invoke(
    "telegram-bot-campaign",
    {
      body: {
        action: "telegram_submit_code",
        telegram_user_id: String(profile.telegram_id),
        session_id: browse.current_task_session_id,
        code,
      },
    },
  );
  if (error) throw new Error("Unable to submit the Bot campaign code.");
  const result = rpcObject(data);
  if (
    result.status === "rewarded" ||
    result.task_session_status === "rewarded"
  ) {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "✅ Your code and the advertiser’s signed callback were accepted. FaucetX settled the reward securely.",
    );
    return;
  }
  if (result.error_code === "incorrect_code") {
    await sendTelegramMessage(
      chatId,
      `That code was not accepted. Attempts remaining: ${Number(result.attempts_remaining ?? 0)}.`,
    );
    return;
  }
  if (result.error_code === "attempt_limit" || result.status === "rejected") {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "This Bot task was rejected after the verification attempt limit.",
    );
    return;
  }
  if (result.status === "expired") {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "This Bot task session has expired.",
    );
    return;
  }
  if (result.error_code === "campaign_inactive") {
    await markUnavailableAndContinue(
      admin,
      profile,
      browse,
      chatId,
      "This Bot campaign is no longer active.",
    );
    return;
  }
  if (result.success !== true || result.status !== "code_submitted") {
    await sendTelegramMessage(
      chatId,
      "FaucetX could not confirm that code. Please check it and try again.",
    );
    return;
  }
  const updated = await updateBrowse(admin, browse, browse.version, {
    awaiting_task_session_id: null,
    awaiting_input_mode: null,
  });
  if (updated) Object.assign(browse, updated);
  await sendTelegramMessage(
    chatId,
    "Your code was accepted. The reward remains pending until FaucetX receives the advertiser’s signed verification callback.",
  );
}

export async function showTelegramEarningMenu(chatId: number): Promise<void> {
  await sendTelegramMessage(
    chatId,
    "💸 <b>Start Earning</b>\n\nChoose an earning option below to start completing tasks and earning FCX rewards.\n\nSelect the task category you want to participate in:",
    { replyMarkup: telegramBotEarningReplyKeyboard },
  );
}

export async function showTelegramHome(chatId: number): Promise<void> {
  await sendTelegramMessage(chatId, "Choose an option:", {
    replyMarkup: HOME_KEYBOARD,
  });
}

export async function handleTelegramTaskText(
  message: TelegramTaskMessage,
): Promise<boolean> {
  if (
    message.chat.type !== "private" ||
    message.from?.id !== message.chat.id ||
    (message.text ?? "").startsWith("/")
  )
    return false;
  const admin = getAdminClient();
  const profile = await telegramProfile(admin, message.from.id);
  if (!profile) return false;
  const browse = await currentBrowseForUser(admin, profile);
  if (browse) {
    const activeAdminState = await telegramBotAdminState(
      browse.telegram_user_id,
      admin,
    );
    if (activeAdminState.testModeEnabled !== browse.admin_test_mode) {
      const now = new Date().toISOString();
      const { error } = await admin
        .from("telegram_task_browse_sessions")
        .update({ expires_at: now, updated_at: now })
        .eq("id", browse.id)
        .eq("version", browse.version);
      if (error) throw new Error("Unable to invalidate the stale task session.");
      await sendTelegramMessage(
        message.chat.id,
        "This task session is no longer valid because administrator authorization or Test Mode changed. Start browsing again.",
      );
      return true;
    }
  }
  if (browse?.admin_test_mode) return false;
  if (
    !browse?.current_task_id ||
    browse.awaiting_task_session_id !== browse.current_task_session_id ||
    browse.category !== "message_bot" ||
    browse.awaiting_input_mode !== "code"
  )
    return false;
  if (!browse.current_task_session_id) {
    await sendTelegramMessage(
      message.chat.id,
      "This task session has expired. Start browsing again.",
    );
    return true;
  }
  const task = await readTask(admin, browse.current_task_id);
  const campaign = task ? await readCampaign(admin, task.id) : null;
  if (
    !task ||
    !campaign ||
    campaign.campaign_type !== "bot" ||
    telegramTaskCategory(task, campaign) !== "message_bot"
  ) {
    await sendTelegramMessage(
      message.chat.id,
      "This advertiser Bot campaign is no longer available.",
    );
    return true;
  }
  await submitBotCampaignCode(
    admin,
    profile,
    browse,
    message.text ?? message.caption ?? "",
    message.chat.id,
  );
  return true;
}

export async function handleTelegramTaskPhoto(
  message: TelegramTaskMessage,
): Promise<boolean> {
  if (
    !message.photo?.length ||
    message.chat.type !== "private" ||
    message.from?.id !== message.chat.id
  )
    return false;
  const admin = getAdminClient();
  const profile = await telegramProfile(admin, message.from.id);
  if (!profile) return false;
  const browse = await currentBrowseForUser(admin, profile);
  if (!browse?.current_task_id) return false;
  const campaign = await readCampaign(admin, browse.current_task_id);
  const messageText = browse.category === "join_chat"
    ? "Telegram channel and group tasks are verified by checking your live membership; screenshots cannot replace that check."
    : campaign?.verification_method === "forwarded_message"
    ? "Screenshots cannot be verified. Open the advertiser bot, press START, then forward its actual message to this chat."
    : "Advertiser Bot campaigns require their unique verification code and authenticated callback. Send the code as text.";
  await sendTelegramMessage(message.chat.id, messageText);
  return true;
}

export async function handleTelegramTaskCallback(
  callback: TelegramTaskCallback,
): Promise<boolean> {
  if (!parseTaskCallbackData(callback.data)) return false;
  await processCallback(getAdminClient(), callback);
  return true;
}

export async function startTelegramTaskCategory(
  telegramId: number,
  category: TelegramTaskCategory,
  chatId: number,
): Promise<void> {
  await beginBrowse(telegramId, category, chatId);
}

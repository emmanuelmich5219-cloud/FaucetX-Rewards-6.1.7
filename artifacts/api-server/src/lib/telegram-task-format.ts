export type TelegramTaskCategory = "join_chat" | "message_bot";

export type TelegramTask = {
  id: string;
  title: string;
  description: string | null;
  category: string;
  status: string;
  advertiser_id?: string | null;
  reward_amount: number | string;
  starts_at: string | null;
  expires_at: string | null;
  max_participants: number | null;
  completed_count: number | null;
  budget: number | string | null;
  spent: number | string | null;
  country_targeting: string[] | null;
  device_targeting: string[] | null;
  task_config: Record<string, unknown> | null;
};

export type TelegramTaskCampaign = {
  task_id: string;
  advertiser_id?: string | null;
  campaign_type: "channel" | "group" | "bot" | null;
  channel_url: string;
  channel_chat_id: string | null;
  verification_method?: "integration_callback" | "forwarded_message" | null;
  retention_hours: number;
  retention_required?: boolean;
  bot_username?: string | null;
  bot_objective?: string | null;
  bot_action_description?: string | null;
  reserved_budget_usd?: number | string | null;
  spent_usd?: number | string | null;
  released_usd?: number | string | null;
  pricing_snapshot?: Record<string, unknown> | null;
};

export type TelegramTaskProfile = {
  created_at: string;
  is_banned: boolean;
};

export type TelegramTaskTargetingContext = {
  countryCode: string | null;
  deviceType: string | null;
};

export type TelegramTaskTargetingObservation = {
  country_code: unknown;
  device_type: unknown;
  verification_data: unknown;
};

export type TelegramTaskCompletion = {
  task_id: string;
  created_at: string;
};

export type TelegramTaskSession = {
  task_id: string;
  status: string;
  expires_at: string | null;
  id: string;
  country_code?: string | null;
  device_type?: string | null;
  verification_data?: unknown;
};

export type EligibleTelegramTask = {
  task: TelegramTask;
  campaign: TelegramTaskCampaign | null;
  existingSession: TelegramTaskSession | null;
  targetingContext: TelegramTaskTargetingContext;
};

type JsonRecord = Record<string, unknown>;

function object(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function string(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function number(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function targetingArray(
  value: unknown,
  normalize: (value: string) => string | null,
): string[] | null {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const values: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const normalized = normalize(item);
    if (!normalized) return null;
    values.push(normalized);
  }
  return values;
}

function countryCode(value: string): string | null {
  const normalized = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(normalized) ? normalized : null;
}

function deviceType(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  return ["mobile", "desktop", "tablet"].includes(normalized)
    ? normalized
    : null;
}

export function recentTelegramTaskTargetingContext(
  observations: TelegramTaskTargetingObservation[],
  now = new Date(),
): TelegramTaskTargetingContext {
  const observedSince = now.getTime() - 24 * 60 * 60 * 1000;
  const countryCodes = new Set<string>();
  const deviceTypes = new Set<string>();
  for (const observation of observations) {
    const verificationData = object(observation.verification_data);
    if (verificationData.targeting_context_source !== "server_task_start") {
      continue;
    }
    const recordedAt = verificationData.targeting_context_recorded_at;
    const observedAt =
      typeof recordedAt === "string"
        ? Date.parse(recordedAt)
        : NaN;
    if (
      !Number.isFinite(observedAt) ||
      observedAt < observedSince ||
      observedAt > now.getTime()
    ) {
      continue;
    }
    if (typeof observation.country_code === "string") {
      const observedCountry = countryCode(observation.country_code);
      if (observedCountry) countryCodes.add(observedCountry);
    }
    if (typeof observation.device_type === "string") {
      const observedDevice = deviceType(observation.device_type);
      if (observedDevice) deviceTypes.add(observedDevice);
    }
  }
  return {
    countryCode: countryCodes.size === 1 ? [...countryCodes][0]! : null,
    deviceType: deviceTypes.size === 1 ? [...deviceTypes][0]! : null,
  };
}

function targetingContextFor(
  session: TelegramTaskSession | null,
  fallback: TelegramTaskTargetingContext,
): TelegramTaskTargetingContext {
  const verificationData = object(session?.verification_data);
  const hasTrustedSessionContext =
    verificationData.targeting_context_source === "server_task_start";
  return {
    countryCode:
      (hasTrustedSessionContext
        ? countryCode(session?.country_code ?? "")
        : null) ??
      (fallback.countryCode ? countryCode(fallback.countryCode) : null),
    deviceType:
      (hasTrustedSessionContext
        ? deviceType(session?.device_type ?? "")
        : null) ??
      (fallback.deviceType ? deviceType(fallback.deviceType) : null),
  };
}

function matchesTargetingDimension(
  targetLists: Array<string[] | null>,
  actualValue: string | null,
): boolean {
  if (targetLists.some((list) => list === null)) return false;
  const nonEmptyTargets = targetLists.filter(
    (list): list is string[] => list !== null && list.length > 0,
  );
  return nonEmptyTargets.every(
    (targets) => actualValue !== null && targets.includes(actualValue),
  );
}

function campaignBudgetAvailable(
  campaign: TelegramTaskCampaign | null,
): boolean {
  if (!campaign?.campaign_type) return true;
  const reserved = number(campaign.reserved_budget_usd);
  const spent = number(campaign.spent_usd);
  const released = number(campaign.released_usd);
  const costPerCompletion = number(
    object(campaign.pricing_snapshot).targeted_cpc_usd,
  );
  return (
    reserved > 0 &&
    costPerCompletion > 0 &&
    reserved - spent - released >= costPerCompletion
  );
}

export function telegramTaskCampaignUnavailableReason(
  task: TelegramTask,
  campaign: TelegramTaskCampaign | null,
  category: TelegramTaskCategory,
  now = new Date(),
): string | null {
  if (!campaign || campaign.task_id !== task.id) return "campaign_missing";
  if (
    !task.advertiser_id ||
    !campaign.advertiser_id ||
    task.advertiser_id !== campaign.advertiser_id
  ) return "campaign_owner_mismatch";
  if (telegramTaskCategory(task, campaign) !== category) return "campaign_type_mismatch";
  if (category === "join_chat" && !campaign.channel_chat_id) {
    return "campaign_destination_invalid";
  }
  if (task.status !== "active") return "task_not_active";

  const startsAt = task.starts_at ? new Date(task.starts_at) : null;
  const expiresAt = task.expires_at ? new Date(task.expires_at) : null;
  if (
    (startsAt && !Number.isFinite(startsAt.getTime())) ||
    (expiresAt && !Number.isFinite(expiresAt.getTime()))
  ) return "invalid_campaign_schedule";
  if (startsAt && startsAt > now) return "campaign_not_started";
  if (expiresAt && expiresAt < now) return "campaign_expired";
  if (
    number(task.max_participants) > 0 &&
    number(task.completed_count) >= number(task.max_participants)
  ) return "participant_limit_reached";
  if (
    number(task.budget) > 0 &&
    number(task.spent) + number(task.reward_amount) > number(task.budget)
  ) return "task_budget_exhausted";
  if (!campaignBudgetAvailable(campaign)) return "campaign_budget_exhausted";
  if (!telegramTaskUrl(campaign.channel_url)) return "campaign_destination_invalid";
  return null;
}

export function telegramTaskCategory(
  task: TelegramTask,
  campaign: TelegramTaskCampaign | null,
): TelegramTaskCategory | null {
  if (task.category !== "telegram_join") return null;
  if (
    !campaign ||
    campaign.task_id !== task.id ||
    !task.advertiser_id ||
    !campaign.advertiser_id ||
    task.advertiser_id !== campaign.advertiser_id
  ) {
    return null;
  }
  const campaignType = campaign?.campaign_type;
  if (campaign && ["channel", "group"].includes(campaignType ?? ""))
    return "join_chat";
  if (campaign && campaignType === "bot") return "message_bot";
  return null;
}

export function telegramTaskUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== "https:" ||
      !["t.me", "telegram.me"].includes(url.hostname.toLowerCase()) ||
      url.username ||
      url.password ||
      !url.pathname.split("/").filter(Boolean).length
    )
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function eligibleTelegramTasks(
  tasks: TelegramTask[],
  category: TelegramTaskCategory,
  profile: TelegramTaskProfile,
  completions: TelegramTaskCompletion[],
  sessions: TelegramTaskSession[],
  skippedTaskIds: string[],
  unavailableTaskIds: string[],
  campaigns: Map<string, TelegramTaskCampaign>,
  targetingContext: TelegramTaskTargetingContext,
  now = new Date(),
): EligibleTelegramTask[] {
  if (profile.is_banned) return [];
  const completedByTask = new Map<string, TelegramTaskCompletion[]>();
  const sessionByTask = new Map<string, TelegramTaskSession>();
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  let dailyCompletionCount = 0;
  for (const completion of completions) {
    completedByTask.set(completion.task_id, [
      ...(completedByTask.get(completion.task_id) ?? []),
      completion,
    ]);
    if (new Date(completion.created_at) >= dayStart) dailyCompletionCount += 1;
  }
  for (const session of sessions) {
    if (!sessionByTask.has(session.task_id))
      sessionByTask.set(session.task_id, session);
  }

  return tasks
    .filter((task) => {
      const campaign = campaigns.get(task.id) ?? null;
      if (telegramTaskCampaignUnavailableReason(task, campaign, category, now)) return false;
      if (
        skippedTaskIds.includes(task.id) ||
        unavailableTaskIds.includes(task.id)
      )
        return false;

      const config = object(task.task_config);
      const targeting = object(config.targeting);
      const session = sessionByTask.get(task.id) ?? null;
      const actualTargeting = targetingContextFor(session, targetingContext);
      const countryTargets = [
        targetingArray(task.country_targeting, countryCode),
        targetingArray(targeting.countries, countryCode),
      ];
      const deviceTargets = [
        targetingArray(task.device_targeting, deviceType),
        targetingArray(targeting.devices, deviceType),
      ];
      if (
        !matchesTargetingDimension(
          countryTargets,
          actualTargeting.countryCode,
        ) ||
        !matchesTargetingDimension(
          deviceTargets,
          actualTargeting.deviceType,
        )
      ) {
        return false;
      }

      const audience = string(targeting.audience) || "all";
      const profileCreatedAt = new Date(profile.created_at).getTime();
      if (!Number.isFinite(profileCreatedAt)) return false;
      const isNewUser =
        profileCreatedAt >= now.getTime() - 30 * 24 * 60 * 60 * 1000;
      if (audience === "new_users" && !isNewUser) return false;
      if (audience === "existing_users" && isNewUser) return false;

      const reward = object(config.reward);
      const repeatLimit =
        reward.allow_repeats === true
          ? Math.max(1, Math.floor(number(reward.max_repeats, 1)))
          : 1;
      const priorCompletions = completedByTask.get(task.id) ?? [];
      if (priorCompletions.length >= repeatLimit) return false;

      const userLimit = number(targeting.user_limit);
      if (userLimit > 0 && number(task.completed_count) >= userLimit)
        return false;
      const dailyLimit = number(reward.daily_user_limit);
      if (dailyLimit > 0 && dailyCompletionCount >= dailyLimit) return false;

      const existing = sessionByTask.get(task.id) ?? null;
      if (
        existing &&
        !["in_progress", "verification_failed", "retention_pending"].includes(
          existing.status,
        )
      ) {
        return false;
      }
      if (
        existing?.expires_at &&
        new Date(existing.expires_at) <= now &&
        existing.status !== "retention_pending"
      ) {
        return false;
      }

      return true;
    })
    .map((task) => ({
      task,
      campaign: campaigns.get(task.id) ?? null,
      existingSession: sessionByTask.get(task.id) ?? null,
      targetingContext: targetingContextFor(
        sessionByTask.get(task.id) ?? null,
        targetingContext,
      ),
    }));
}

export function taskCallbackData(
  sessionId: string,
  version: number,
  action: string,
): string {
  return `t:${sessionId}:${version}:${action}`;
}

export function parseTaskCallbackData(value: unknown): {
  sessionId: string;
  version: number;
  action: string;
} | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const match = /^t:([0-9a-f-]{36}):([0-9]{1,12}):([a-z0-9_]{1,12})$/i.exec(
    value,
  );
  if (!match) return null;
  const version = Number(match[2]);
  if (!Number.isSafeInteger(version)) return null;
  return { sessionId: match[1]!, version, action: match[3]! };
}

export function taskCardText(
  task: TelegramTask,
  category: TelegramTaskCategory,
  campaign: TelegramTaskCampaign | null,
): string {
  const reward = number(task.reward_amount);
  if (category === "join_chat") {
    if (
      !campaign ||
      !["channel", "group"].includes(campaign.campaign_type ?? "")
    )
      return "This advertiser channel or group campaign is unavailable.";
    const retention = number(campaign?.retention_hours);
    const targetType = campaign.campaign_type;
    return (
      "⚠️ Disclaimer: This is a third-party advertisement. We are not responsible for interactions with this third-party chat or channel.\n\n" +
      `${targetType === "group" ? "👥 Group task" : "📣 Channel task"}\n` +
      `💰 Reward: ${reward.toLocaleString("en-US")} FCX\n` +
      (campaign.retention_required === false
        ? "⏱ No waiting period — reward after successful membership verification\n"
        : retention > 0 ? `⏱ Stay required: ${retention} hours\n` : "") +
      "\n🔹 Steps to Earn:\n\n" +
      `1. Open the link below and join the ${targetType}.\n` +
      "2. Return to FaucetX and press ✅ Joined."
    );
  }

  if (!campaign || campaign.campaign_type !== "bot")
    return "This advertiser Bot campaign is unavailable.";
  if (campaign.verification_method === "forwarded_message") {
    return (
      "⚠️ Disclaimer: This is a third-party advertisement. We are not responsible for interactions with this third-party bot.\n\n" +
      `💰 Reward: ${reward.toLocaleString("en-US")} FCX\n\n` +
      "🤖 OPEN ADVERTISER BOT\n\n" +
      "Open the advertiser's bot and press START.\n\n" +
      "After the bot sends you a message:\n" +
      "1. Return to FaucetX Rewards.\n" +
      "2. Forward that actual message to this chat.\n" +
      "3. FaucetX will verify it automatically.\n" +
      "4. Your reward will be credited after successful verification."
    );
  }
  const objective = string(campaign.bot_objective);
  const actionDescription = string(campaign.bot_action_description);
  let actionStep =
    "Start the advertiser Bot and complete the configured interaction.";
  if (objective === "start_bot") {
    actionStep = "Start the advertiser Bot.";
  } else if (objective === "complete_interaction") {
    actionStep = "Complete the interaction requested by the advertiser Bot.";
  } else if (objective === "advertiser_action" && actionDescription) {
    actionStep = actionDescription;
  }

  return (
    "⚠️ Disclaimer: This is a third-party advertisement. We are not responsible for interactions with this third-party bot.\n\n" +
    `💰 Reward: ${reward.toLocaleString("en-US")} FCX\n\n` +
    "🔹 Steps to Earn:\n\n" +
    "1. Tap ✉️ Message Bot below to open the target bot.\n" +
    `2. ${escapeTelegramText(actionStep)}\n` +
    "3. Return and send the unique verification code within 10 minutes. FaucetX also requires the advertiser's authenticated callback before settlement."
  );
}

export function escapeTelegramText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

import assert from "node:assert/strict";
import test from "node:test";
import {
  eligibleTelegramTasks,
  parseTaskCallbackData,
  recentTelegramTaskTargetingContext,
  taskCallbackData,
  taskCardText,
  telegramTaskCategory,
  telegramTaskCampaignUnavailableReason,
  telegramTaskUrl,
  type TelegramTaskCampaign,
  type TelegramTask,
} from "../src/lib/telegram-task-format.ts";
import {
  normalizeVerificationCode,
  signBotCallback,
  verifyBotCallbackSignature,
} from "../../../supabase/functions/_shared/telegram-bot-campaign.ts";
import { settleAfterTelegramMembershipCheck } from "../../../supabase/functions/_shared/telegram-membership-settlement.ts";

const now = new Date("2026-11-30T12:00:00.000Z");
const profile = { created_at: "2026-11-20T12:00:00.000Z", is_banned: false };

function campaignRecord(
  taskId: string,
  campaignType: "channel" | "group" | "bot",
  overrides: Partial<TelegramTaskCampaign> = {},
): TelegramTaskCampaign {
  return {
    task_id: taskId,
    advertiser_id: "advertiser-1",
    campaign_type: campaignType,
    channel_url:
      campaignType === "bot"
        ? "https://t.me/RewardsBot"
        : "https://t.me/FaucetX_news",
    channel_chat_id: campaignType === "bot" ? "12345" : "@FaucetX_news",
    retention_hours: campaignType === "bot" ? 0 : 36,
    reserved_budget_usd: 100,
    spent_usd: 0,
    released_usd: 0,
    pricing_snapshot: { targeted_cpc_usd: 2 },
    ...overrides,
  };
}

function task(overrides: Partial<TelegramTask> = {}): TelegramTask {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    advertiser_id: "advertiser-1",
    title: "Join a community",
    description: null,
    category: "telegram_join",
    status: "active",
    reward_amount: 12.5,
    starts_at: "2026-11-01T00:00:00.000Z",
    expires_at: "2026-12-01T00:00:00.000Z",
    max_participants: 20,
    completed_count: 0,
    budget: 100,
    spent: 0,
    country_targeting: [],
    device_targeting: [],
    task_config: {
      version: 1,
      platform: "telegram",
      subcategory: "Channel join",
      reward: { allow_repeats: false, daily_user_limit: null },
      targeting: {
        countries: [],
        devices: [],
        audience: "all",
        user_limit: null,
      },
      verification: { method: "automatic" },
    },
    ...overrides,
  };
}

test("maps Telegram join and Bot campaigns without including unrelated platforms", () => {
  const channelTask = task();
  const botTask = task({ id: "00000000-0000-4000-8000-000000000002" });
  assert.equal(
    telegramTaskCategory(
      channelTask,
      campaignRecord(channelTask.id, "channel"),
    ),
    "join_chat",
  );
  assert.equal(
    telegramTaskCategory(channelTask, campaignRecord(channelTask.id, "group")),
    "join_chat",
  );
  assert.equal(
    telegramTaskCategory(botTask, campaignRecord(botTask.id, "bot")),
    "message_bot",
  );
  assert.equal(telegramTaskCategory(channelTask, null), null);
  assert.equal(
    telegramTaskCategory(
      task({
        task_config: {
          ...task().task_config,
          subcategory: "Bot interaction",
          channel_campaign: { version: 1, campaign_type: "bot" },
        },
      }),
      null,
    ),
    null,
  );
  assert.equal(
    telegramTaskCategory(
      task({
        category: "social_follow",
        task_config: { platform: "youtube", subcategory: "subscribe" },
      }),
      campaignRecord(channelTask.id, "channel"),
    ),
    null,
  );
  assert.equal(
    telegramTaskCategory(
      task({
        task_config: { platform: "telegram", subcategory: "Like or react" },
      }),
      null,
    ),
    null,
  );
});

test("requires dedicated campaign records and rejects generic Telegram verification settings", () => {
  const legacyTask = task({
    task_config: {
      ...task().task_config,
      subcategory: "Bot interaction",
      channel_campaign: { version: 1, campaign_type: "bot" },
      verification: { method: "completion_threshold" },
    },
  });
  assert.equal(telegramTaskCategory(legacyTask, null), null);
  assert.deepEqual(
    eligibleTelegramTasks(
      [legacyTask],
      "message_bot",
      profile,
      [],
      [],
      [],
      [],
      new Map(),
      { countryCode: null, deviceType: null },
      now,
    ),
    [],
  );
});

test("campaign listing and Joined callback share task status, schedule, and budget eligibility", () => {
  const activeTask = task();
  const activeCampaign = campaignRecord(activeTask.id, "channel");
  const taskMap = new Map([[activeTask.id, activeCampaign]]);
  assert.equal(
    telegramTaskCampaignUnavailableReason(activeTask, activeCampaign, "join_chat", now),
    null,
  );
  assert.equal(eligibleTelegramTasks(
    [activeTask],
    "join_chat",
    profile,
    [],
    [],
    [],
    [],
    taskMap,
    { countryCode: null, deviceType: null },
    now,
  ).length, 1);
  assert.equal(
    telegramTaskCampaignUnavailableReason(
      task({ status: "paused" }),
      activeCampaign,
      "join_chat",
      now,
    ),
    "task_not_active",
  );
  assert.equal(
    telegramTaskCampaignUnavailableReason(
      task({ expires_at: "2026-11-29T12:00:00.000Z" }),
      activeCampaign,
      "join_chat",
      now,
    ),
    "campaign_expired",
  );
  assert.equal(
    telegramTaskCampaignUnavailableReason(
      task({ completed_count: 20 }),
      activeCampaign,
      "join_chat",
      now,
    ),
    "participant_limit_reached",
  );
  assert.equal(eligibleTelegramTasks(
    [task({ status: "paused" })],
    "join_chat",
    profile,
    [],
    [],
    [],
    [],
    taskMap,
    { countryCode: null, deviceType: null },
    now,
  ).length, 0);
  assert.equal(
    telegramTaskCampaignUnavailableReason(
      activeTask,
      campaignRecord(activeTask.id, "channel", {
        reserved_budget_usd: 1.99,
      }),
      "join_chat",
      now,
    ),
    "campaign_budget_exhausted",
  );
  assert.equal(
    telegramTaskCampaignUnavailableReason(
      activeTask,
      campaignRecord(activeTask.id, "channel", { advertiser_id: "another-advertiser" }),
      "join_chat",
      now,
    ),
    "campaign_owner_mismatch",
  );
});

test("validates existing Bot campaign code format and authenticated callback signatures", async () => {
  assert.equal(normalizeVerificationCode(" fx-abcd23 "), "FX-ABCD23");
  assert.equal(normalizeVerificationCode("FX-OOOOOO"), null);
  const secret = "advertiser-integration-secret";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = '{"event_id":"evt-1","action":"complete"}';
  const signature = await signBotCallback(secret, timestamp, rawBody);
  assert.equal(
    await verifyBotCallbackSignature(secret, timestamp, rawBody, signature),
    true,
  );
  assert.equal(
    await verifyBotCallbackSignature(
      secret,
      timestamp,
      `${rawBody} `,
      signature,
    ),
    false,
  );
  assert.equal(
    await verifyBotCallbackSignature(secret, "0000000000", rawBody, signature),
    false,
  );
});

test("shows only currently eligible tasks and removes completed, skipped, targeted, and unavailable tasks", () => {
  const valid = task();
  const future = task({ id: "future", starts_at: "2026-12-01T00:00:00.000Z" });
  const expired = task({
    id: "expired",
    expires_at: "2026-11-29T00:00:00.000Z",
  });
  const exhausted = task({ id: "exhausted", budget: 10, spent: 0 });
  const countryTargeted = task({
    id: "country",
    country_targeting: ["US"],
  });
  const deviceTargeted = task({
    id: "device",
    device_targeting: ["mobile"],
  });
  const completed = task({ id: "completed" });
  const skipped = task({ id: "skipped" });
  const unavailable = task({ id: "unavailable" });
  const allTasks = [
    future,
    expired,
    exhausted,
    countryTargeted,
    deviceTargeted,
    completed,
    skipped,
    unavailable,
    valid,
  ];
  const candidates = eligibleTelegramTasks(
    allTasks,
    "join_chat",
    profile,
    [{ task_id: completed.id, created_at: "2026-11-29T10:00:00.000Z" }],
    [],
    [skipped.id],
    [unavailable.id],
    new Map(
      allTasks.map((item) => [item.id, campaignRecord(item.id, "channel")]),
    ),
    { countryCode: null, deviceType: null },
    now,
  );
  assert.deepEqual(
    candidates.map((candidate) => candidate.task.id),
    [valid.id],
  );
});

test("respects repeat limits, daily limits, and existing terminal sessions", () => {
  const taskId = task().id;
  const limitedTask = task({
    task_config: {
      ...task().task_config,
      reward: { allow_repeats: true, max_repeats: 2, daily_user_limit: 1 },
    },
  });
  const result = eligibleTelegramTasks(
    [limitedTask],
    "join_chat",
    profile,
    [{ task_id: taskId, created_at: "2026-11-30T08:00:00.000Z" }],
    [],
    [],
    [],
    new Map([[taskId, campaignRecord(taskId, "channel")]]),
    { countryCode: null, deviceType: null },
    now,
  );
  assert.equal(result.length, 0);

  const terminal = eligibleTelegramTasks(
    [task()],
    "join_chat",
    profile,
    [],
    [
      {
        id: "00000000-0000-4000-8000-000000000010",
        task_id: taskId,
        status: "pending_review",
        expires_at: null,
      },
    ],
    [],
    [],
    new Map([[taskId, campaignRecord(taskId, "channel")]]),
    { countryCode: null, deviceType: null },
    now,
  );
  assert.equal(terminal.length, 0);
});

test("discovers only eligible Bot tasks and excludes campaigns without enough settlement budget", () => {
  const botTask = task({
    id: "00000000-0000-4000-8000-000000000002",
    task_config: {
      ...task().task_config,
      subcategory: "Bot interaction",
      channel_campaign: { version: 1, campaign_type: "bot" },
    },
  });
  const botCampaign = campaignRecord(botTask.id, "bot", {
    reserved_budget_usd: 10,
    spent_usd: 8,
    pricing_snapshot: { targeted_cpc_usd: 3 },
  });
  assert.deepEqual(
    eligibleTelegramTasks(
      [task(), botTask],
      "message_bot",
      profile,
      [],
      [],
      [],
      [],
      new Map([[botTask.id, botCampaign]]),
      { countryCode: null, deviceType: null },
      now,
    ),
    [],
  );

  const funded = {
    ...botCampaign,
    reserved_budget_usd: 12,
  };
  const eligible = eligibleTelegramTasks(
    [task(), botTask],
    "message_bot",
    profile,
    [],
    [],
    [],
    [],
    new Map([[botTask.id, funded]]),
    { countryCode: null, deviceType: null },
    now,
  );
  assert.deepEqual(
    eligible.map(({ task: found }) => found.id),
    [botTask.id],
  );
});

test("worldwide, country and device targeting use the user's available context", () => {
  const worldwide = task();
  const countryTargeted = task({
    id: "country",
    country_targeting: ["US", "GB"],
    task_config: {
      ...task().task_config,
      targeting: {
        ...task().task_config?.targeting,
        countries: ["US", "GB"],
      },
    },
  });
  const deviceTargeted = task({
    id: "device",
    device_targeting: ["mobile"],
    task_config: {
      ...task().task_config,
      targeting: {
        ...task().task_config?.targeting,
        devices: ["mobile"],
      },
    },
  });
  const combined = task({
    id: "combined",
    country_targeting: ["US"],
    device_targeting: ["desktop"],
    task_config: {
      ...task().task_config,
      targeting: {
        ...task().task_config?.targeting,
        countries: ["US"],
        devices: ["desktop"],
      },
    },
  });
  const tasks = [worldwide, countryTargeted, deviceTargeted, combined];
  const campaigns = new Map(
    tasks.map((item) => [item.id, campaignRecord(item.id, "channel")]),
  );
  const available = (countryCode: string | null, deviceType: string | null) =>
    eligibleTelegramTasks(
      tasks,
      "join_chat",
      profile,
      [],
      [],
      [],
      [],
      campaigns,
      { countryCode, deviceType },
      now,
    ).map(({ task: found }) => found.id);

  assert.deepEqual(available(null, null), [worldwide.id]);
  assert.deepEqual(available("us", null), [worldwide.id, countryTargeted.id]);
  assert.deepEqual(available(null, "mobile"), [
    worldwide.id,
    deviceTargeted.id,
  ]);
  assert.deepEqual(available("US", null), [
    worldwide.id,
    countryTargeted.id,
  ]);
  assert.deepEqual(available("CA", "mobile"), [
    worldwide.id,
    deviceTargeted.id,
  ]);
  assert.deepEqual(available("US", "desktop"), [
    worldwide.id,
    countryTargeted.id,
    combined.id,
  ]);
  assert.deepEqual(available("US", "mobile"), [
    worldwide.id,
    countryTargeted.id,
    deviceTargeted.id,
  ]);
  assert.deepEqual(available(null, "desktop"), [worldwide.id]);
});

test("targeting context uses only valid observations from the last 24 hours", () => {
  const observedNow = new Date("2026-12-03T12:00:00.000Z");
  assert.deepEqual(
    recentTelegramTaskTargetingContext(
      [
        {
          country_code: "US",
          device_type: "mobile",
          verification_data: {
            targeting_context_source: "server_task_start",
            targeting_context_recorded_at: "2026-12-03T11:00:00.000Z",
          },
        },
        {
          country_code: null,
          device_type: "unknown",
          verification_data: {
            targeting_context_source: "server_task_start",
            targeting_context_recorded_at: "2026-12-02T11:00:00.000Z",
          },
        },
        {
          country_code: null,
          device_type: "unknown",
          verification_data: {
            targeting_context_source: "server_task_start",
            targeting_context_recorded_at: "2026-12-03T10:00:00.000Z",
          },
        },
      ],
      observedNow,
    ),
    { countryCode: "US", deviceType: "mobile" },
  );
  assert.deepEqual(
    recentTelegramTaskTargetingContext(
      [{
        country_code: "US",
        device_type: "mobile",
        verification_data: {
          targeting_context_source: "server_task_start",
          targeting_context_recorded_at: "2026-12-02T11:59:59.999Z",
        },
      }],
      observedNow,
    ),
    { countryCode: null, deviceType: null },
  );
  assert.deepEqual(
    recentTelegramTaskTargetingContext(
      [{
        country_code: "US",
        device_type: "mobile",
        verification_data: {
          targeting_context_source: "server_task_start",
          targeting_context_recorded_at: "2026-12-03T12:00:01.000Z",
        },
      }],
      observedNow,
    ),
    { countryCode: null, deviceType: null },
  );
  assert.deepEqual(
    recentTelegramTaskTargetingContext(
      [
        {
          country_code: "US",
          device_type: "mobile",
          verification_data: {
            targeting_context_source: "server_task_start",
            targeting_context_recorded_at: "2026-12-03T11:00:00.000Z",
          },
        },
        {
          country_code: "GB",
          device_type: "desktop",
          verification_data: {
            targeting_context_source: "server_task_start",
            targeting_context_recorded_at: "2026-12-03T10:00:00.000Z",
          },
        },
      ],
      observedNow,
    ),
    { countryCode: null, deviceType: null },
  );
  assert.deepEqual(
    recentTelegramTaskTargetingContext(
      [{
        country_code: "US",
        device_type: "mobile",
        verification_data: {
          targeting_context_recorded_at: "2026-12-03T11:00:00.000Z",
        },
      }],
      observedNow,
    ),
    { countryCode: null, deviceType: null },
  );
});

test("a task's stored targeting context is reused and invalid targeting fails closed", () => {
  const existing = task({
    country_targeting: ["US"],
    task_config: {
      ...task().task_config,
      targeting: {
        ...task().task_config?.targeting,
        countries: ["US"],
      },
    },
  });
  const campaign = campaignRecord(existing.id, "group");
  const listed = eligibleTelegramTasks(
    [existing],
    "join_chat",
    profile,
    [],
    [{
      id: "session-1",
      task_id: existing.id,
      status: "retention_pending",
      expires_at: null,
      country_code: "US",
      device_type: "tablet",
      verification_data: {
        targeting_context_source: "server_task_start",
        targeting_context_recorded_at: "2026-11-30T11:00:00.000Z",
      },
    }],
    [],
    [],
    new Map([[existing.id, campaign]]),
    { countryCode: null, deviceType: null },
    now,
  );
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0]?.targetingContext, {
    countryCode: "US",
    deviceType: "tablet",
  });
  assert.deepEqual(
    eligibleTelegramTasks(
      [existing],
      "join_chat",
      profile,
      [],
      [{
        id: "untrusted-session",
        task_id: existing.id,
        status: "retention_pending",
        expires_at: null,
        country_code: "US",
        device_type: "tablet",
        verification_data: {},
      }],
      [],
      [],
      new Map([[existing.id, campaign]]),
      { countryCode: null, deviceType: null },
      now,
    ),
    [],
  );
  assert.deepEqual(
    eligibleTelegramTasks(
      [task({
        country_targeting: ["US"],
        task_config: {
          ...task().task_config,
          targeting: {
            ...task().task_config?.targeting,
            countries: "US",
          },
        },
      })],
      "join_chat",
      profile,
      [],
      [],
      [],
      [],
      new Map([[task().id, campaignRecord(task().id, "channel")]]),
      { countryCode: "US", deviceType: "mobile" },
      now,
    ),
    [],
  );
});

test("channel and group task cards identify their campaign type and ownership is matched", () => {
  const channelTask = task({ id: "channel-task" });
  const groupTask = task({ id: "group-task" });
  assert.match(
    taskCardText(channelTask, "join_chat", campaignRecord(channelTask.id, "channel")),
    /📣 Channel task/,
  );
  assert.match(
    taskCardText(groupTask, "join_chat", campaignRecord(groupTask.id, "group")),
    /👥 Group task/,
  );
  assert.equal(
    telegramTaskCategory(
      channelTask,
      campaignRecord(channelTask.id, "channel", {
        advertiser_id: "different-advertiser",
      }),
    ),
    null,
  );
});

test("renders configured stay duration and omits the line for tasks without retention", () => {
  const campaign = {
    ...campaignRecord(task().id, "channel"),
  };
  assert.match(
    taskCardText(task(), "join_chat", campaign),
    /⏱ Stay required: 36 hours/,
  );
  assert.doesNotMatch(
    taskCardText(
      task(),
      "join_chat",
      campaignRecord(task().id, "channel", {
        retention_hours: 0,
      }),
    ),
    /Stay required/,
  );
  assert.match(
    taskCardText(task(), "join_chat", campaignRecord(task().id, "channel", {
      retention_required: false,
    })),
    /No waiting period — reward after successful membership verification/,
  );
  assert.match(
    taskCardText(task(), "join_chat", null),
    /campaign is unavailable/,
  );
  const botTask = task({
    task_config: {
      ...task().task_config,
      verification: { method: "completion_threshold" },
      telegram_bot_campaign: { objective: "wrong_objective" },
    },
  });
  const botCampaign = campaignRecord(botTask.id, "bot", {
    bot_objective: "advertiser_action",
    bot_action_description: "Send the requested keyword.",
  });
  assert.match(
    taskCardText(botTask, "message_bot", botCampaign),
    /Send the requested keyword/,
  );
  assert.match(
    taskCardText(botTask, "message_bot", botCampaign),
    /unique verification code within 10 minutes/,
  );
  assert.doesNotMatch(
    taskCardText(botTask, "message_bot", botCampaign),
    /completion.threshold|wrong_objective/,
  );
});

test("forwarded-message Bot task cards instruct participants to forward an actual bot message", () => {
  const botTask = task({ id: "forwarded-bot-task" });
  const text = taskCardText(
    botTask,
    "message_bot",
    campaignRecord(botTask.id, "bot", {
      bot_objective: "start_bot",
      verification_method: "forwarded_message",
    }),
  );
  assert.match(text, /OPEN ADVERTISER BOT/);
  assert.match(text, /press START/);
  assert.match(text, /Forward that actual message to this chat/);
  assert.match(text, /verify it automatically/);
  assert.doesNotMatch(text, /verification code|callback/i);
});

test("instant campaign settlement rechecks membership and delegates every outcome to the existing settlement RPC", async () => {
  const calls: string[] = [];
  const normalRetention = await settleAfterTelegramMembershipCheck(
    true,
    async () => {
      calls.push("verify");
      return { status: "member" };
    },
    async () => {
      calls.push("settle");
      return { status: "rewarded" };
    },
  );
  assert.equal(normalRetention, null);
  assert.deepEqual(calls, []);

  const rewarded = await settleAfterTelegramMembershipCheck(
    false,
    async () => {
      calls.push("verify");
      return { status: "member" };
    },
    async (status) => {
      calls.push(`settle:${status}`);
      return { status: "rewarded" };
    },
  );
  assert.deepEqual(rewarded, { status: "rewarded" });
  assert.deepEqual(calls, ["verify", "settle:member"]);

  const rejected = await settleAfterTelegramMembershipCheck(
    false,
    async () => ({ status: "left" }),
    async (status) => ({ status: status === "member" ? "rewarded" : "rejected" }),
  );
  assert.deepEqual(rejected, { status: "rejected" });
});

test("validates Telegram destination URLs and rejects non-Telegram destinations", () => {
  assert.equal(
    telegramTaskUrl("https://t.me/RewardsBot"),
    "https://t.me/RewardsBot",
  );
  assert.equal(
    telegramTaskUrl("https://telegram.me/RewardsBot"),
    "https://telegram.me/RewardsBot",
  );
  assert.equal(telegramTaskUrl("https://t.me/"), null);
  assert.equal(telegramTaskUrl("https://example.com/RewardsBot"), null);
  assert.equal(telegramTaskUrl("javascript:alert(1)"), null);
});

test("binds task callbacks to a specific browsing version", () => {
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const value = taskCallbackData(sessionId, 17, "joined");
  assert.deepEqual(parseTaskCallbackData(value), {
    sessionId,
    version: 17,
    action: "joined",
  });
  assert.equal(
    parseTaskCallbackData(`t:${sessionId}:17:joined:${"x".repeat(20)}`),
    null,
  );
});

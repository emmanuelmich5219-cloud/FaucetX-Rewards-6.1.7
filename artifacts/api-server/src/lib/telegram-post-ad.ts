import type { SupabaseClient } from "@supabase/supabase-js";
import {
  sendTelegramMessage,
  sendTelegramPhoto,
} from "./telegram-bot.js";
import { getAdminClient } from "./supabaseAdmin.js";
import { showTelegramEarningMenu } from "./telegram-task-bot.js";
import { telegramBotAdminState } from "./telegram-bot-admin-mode.js";

type JsonRecord = Record<string, unknown>;

type PostAdCallback = {
  id: string;
  from: { id: number };
  data?: string;
  message?: { chat: { id: number; type: string } };
};

type PostAdCampaign = {
  campaign_id: string;
  task_id: string;
  title: string;
  description: string;
  original_post_url: string;
  post_image_url: string | null;
  reward_fcx: number;
  reward_usd: number | null;
  view_seconds: number;
  admin_test?: boolean;
};

const REASONS = [
  { code: "broken", callbackCode: "b", label: "Broken link" },
  { code: "misleading", callbackCode: "m", label: "Misleading advertisement" },
  { code: "inappropriate", callbackCode: "i", label: "Inappropriate content" },
  { code: "other", callbackCode: "o", label: "Other issue" },
] as const;
const REPORT_REASON_BY_CALLBACK_CODE = Object.fromEntries(
  REASONS.map(({ code, callbackCode }) => [callbackCode, code]),
) as Record<string, (typeof REASONS)[number]["code"] | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POST_AD_CALLBACK =
  /^pa:(start|view|skip|claim|report|reason|again):([0-9a-f-]{36}|earning):([0-9a-z]{1,7})(?::([bmio]))?$/i;

function record(value: unknown): JsonRecord | null {
  if (typeof value === "string") {
    try {
      return record(JSON.parse(value) as unknown);
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function validCampaign(value: unknown): PostAdCampaign | null {
  const campaign = record(value);
  if (
    !campaign ||
    typeof campaign.campaign_id !== "string" ||
    typeof campaign.task_id !== "string" ||
    typeof campaign.title !== "string" ||
    typeof campaign.description !== "string" ||
    typeof campaign.original_post_url !== "string" ||
    typeof campaign.reward_fcx !== "number" ||
    !Number.isFinite(campaign.reward_fcx) ||
    typeof campaign.view_seconds !== "number" ||
    !Number.isSafeInteger(campaign.view_seconds) ||
    (campaign.reward_usd !== null &&
      (typeof campaign.reward_usd !== "number" ||
        !Number.isFinite(campaign.reward_usd))) ||
    (campaign.post_image_url !== null &&
      typeof campaign.post_image_url !== "string")
  ) return null;
  return campaign as PostAdCampaign;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.includes(".") ||
      url.hostname === "localhost" ||
      url.hostname.endsWith(".localhost")
    ) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function compactVersion(version: number): string {
  return version.toString(36);
}

export function telegramPostAdCallbackData(
  action: string,
  browseId: string,
  version: number,
  reason?: string,
): string {
  const reasonCode = reason
    ? REASONS.find(({ code }) => code === reason)?.callbackCode ?? reason
    : "";
  return `pa:${action}:${browseId}:${compactVersion(version)}${reasonCode ? `:${reasonCode}` : ""}`;
}

function inline(rows: Array<Array<Record<string, unknown>>>) {
  return { inline_keyboard: rows };
}

function cardKeyboard(browseId: string, version: number) {
  return inline([
    [{
      text: "👁 View Post",
      callback_data: telegramPostAdCallbackData("view", browseId, version),
    }],
    [
      {
        text: "🔴 Report",
        callback_data: telegramPostAdCallbackData("report", browseId, version),
      },
      {
        text: "⏭️ Skip",
        callback_data: telegramPostAdCallbackData("skip", browseId, version),
      },
    ],
  ]);
}

function formatFcx(amount: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(amount);
}

export function telegramPostAdCampaignCardText(campaign: PostAdCampaign): string {
  const description = campaign.description.trim();
  const shortened = description.length > 420
    ? `${description.slice(0, 420)}…`
    : description;
  const usd = campaign.reward_usd !== null && campaign.reward_usd > 0
    ? ` (≈ $${campaign.reward_usd.toFixed(4)} USD)`
    : "";
  if (campaign.admin_test) {
    return [
      "🧪 <b>ADMIN TEST · NO REWARD</b>",
      "",
      `📣 <b>${escapeHtml(campaign.title)}</b>`,
      shortened ? escapeHtml(shortened) : "",
      "",
      `⏱️ <b>Test viewing duration:</b> ${campaign.view_seconds} seconds`,
      "",
      "1. Press 👁 View Post to open the test post.",
      "2. View it for the required duration.",
      "3. Press ✅ Viewed to record isolated test completion.",
      "No FCX, advertiser funds, or live campaign statistics are affected.",
    ].filter(Boolean).join("\n");
  }
  return [
    "⚠️ <b>Disclaimer:</b> This is a third-party advertisement. FaucetX Rewards is not responsible for interactions with third-party content.",
    "",
    `📣 <b>${escapeHtml(campaign.title)}</b>`,
    shortened ? escapeHtml(shortened) : "",
    "",
    `💰 <b>Reward:</b> ${formatFcx(campaign.reward_fcx)} FCX${usd}`,
    `⏱️ <b>Stay required:</b> ${campaign.view_seconds} seconds`,
    "",
    "🔹 <b>Steps to Earn:</b>",
    "1. Press 👁 View Post to open the sponsored post.",
    "2. Read/view the post for the required duration.",
    "3. Press ✅ Viewed after the timer finishes.",
  ].filter(Boolean).join("\n");
}

export function telegramPostAdPhotoCaption(campaign: PostAdCampaign): string {
  const usd = campaign.reward_usd !== null && campaign.reward_usd > 0
    ? ` (≈ $${campaign.reward_usd.toFixed(4)} USD)`
    : "";
  if (campaign.admin_test) {
    return [
      "🧪 <b>ADMIN TEST · NO REWARD</b>",
      "",
      `📣 <b>${escapeHtml(campaign.title)}</b>`,
      `⏱️ Test viewing duration: ${campaign.view_seconds} seconds`,
      "",
      "Press 👁 View Post, view it for the required time, then press ✅ Viewed.",
      "No FCX, advertiser funds, or live campaign statistics are affected.",
    ].join("\n");
  }
  return [
    "⚠️ <b>Third-party advertisement.</b> FaucetX Rewards is not responsible for third-party content.",
    "",
    `📣 <b>${escapeHtml(campaign.title)}</b>`,
    `💰 Reward: ${formatFcx(campaign.reward_fcx)} FCX${usd}`,
    `⏱️ Stay required: ${campaign.view_seconds} seconds`,
    "",
    "Press 👁 View Post, stay for the required time, then press ✅ Viewed.",
  ].join("\n");
}

async function rpc(
  admin: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
): Promise<JsonRecord> {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw new Error(`Telegram Post Ad request failed (${error.code ?? "database"}).`);
  const result = record(data);
  if (!result) throw new Error("Telegram Post Ad service returned invalid data.");
  return result;
}

async function telegramProfileId(
  admin: SupabaseClient,
  telegramUserId: number,
): Promise<string | null> {
  const { data, error } = await admin
    .from("profiles")
    .select("id")
    .eq("telegram_id", telegramUserId)
    .eq("is_banned", false)
    .maybeSingle();
  if (error) throw new Error("Unable to load the primary administrator profile.");
  return typeof data?.id === "string" ? data.id : null;
}

async function sendCampaign(
  chatId: number,
  browseId: string,
  version: number,
  value: unknown,
): Promise<void> {
  const campaign = validCampaign(value);
  if (!campaign) throw new Error("Telegram Post Ad service returned invalid campaign data.");
  const markup = cardKeyboard(browseId, version);
  const image = campaign.post_image_url
    ? safeHttpsUrl(campaign.post_image_url)
    : null;
  if (image && await sendTelegramPhoto(
    chatId,
    image,
    telegramPostAdPhotoCaption(campaign),
    markup,
  )) {
    const description = campaign.description.trim();
    if (description) {
      const shortened = description.length > 3000
        ? `${description.slice(0, 3000)}…`
        : description;
      await sendTelegramMessage(
        chatId,
        `<b>Post description</b>\n${escapeHtml(shortened)}`,
      );
    }
    return;
  }
  await sendTelegramMessage(
    chatId,
    telegramPostAdCampaignCardText(campaign),
    { replyMarkup: markup },
  );
}

async function showNext(chatId: number, result: JsonRecord, notice?: string): Promise<void> {
  if (result.success !== true || typeof result.browse_id !== "string" ||
      typeof result.version !== "number") {
    throw new Error(typeof result.error === "string" ? result.error : "Post Ad browsing is unavailable.");
  }
  if (result.no_posts === true) {
    const emptyMessage = result.admin_test === true
      ? "No isolated test posts are available right now."
      : "No sponsored posts are available right now.";
    await sendTelegramMessage(
      chatId,
      `${notice ? `${escapeHtml(notice)}\n\n` : ""}${emptyMessage}`,
      {
        replyMarkup: inline([
          [{
            text: "🔄 Try Again",
            callback_data: telegramPostAdCallbackData(
              "again",
              result.browse_id,
              result.version,
            ),
          }],
          [{ text: "💸 Back to Start Earning", callback_data: "pa:again:earning:0" }],
        ]),
      },
    );
    return;
  }
  if (notice) await sendTelegramMessage(chatId, escapeHtml(notice));
  await sendCampaign(chatId, result.browse_id, result.version, result.campaign);
}

export async function startTelegramPostAdBrowse(
  telegramUserId: number,
  chatId: number,
  admin: SupabaseClient = getAdminClient(),
): Promise<void> {
  const adminState = await telegramBotAdminState(telegramUserId, admin);
  if (adminState.testModeEnabled) {
    const profileId = await telegramProfileId(admin, telegramUserId);
    if (!profileId) {
      await sendTelegramMessage(
        chatId,
        "Link an active FaucetX account to browse isolated test posts.",
      );
      return;
    }
    const result = await rpc(admin, "telegram_admin_test_post_start_for_bot", {
      p_profile_id: profileId,
      p_telegram_user_id: telegramUserId,
    });
    await showNext(chatId, result);
    return;
  }
  const result = await rpc(admin, "telegram_post_ad_start", {
    p_telegram_user_id: telegramUserId,
  });
  if (result.success !== true) {
    await sendTelegramMessage(
      chatId,
      typeof result.error === "string" ? escapeHtml(result.error) : "Link an active FaucetX account to browse sponsored posts.",
    );
    return;
  }
  await showNext(chatId, result);
}

export function telegramPostAdEntryAction(
  messageText: string,
): "browse" | "wizard" | null {
  if (messageText.trim() === "📃 View Post") return "browse";
  if (messageText.trim() === "📄 New Post Ad") return "wizard";
  return null;
}

export async function handleTelegramPostAdCallback(
  query: PostAdCallback,
  admin: SupabaseClient = getAdminClient(),
): Promise<boolean> {
  const match = POST_AD_CALLBACK.exec(query.data ?? "");
  if (!match) return false;
  const [, action, browseId, versionText, reason] = match;
  const message = query.message;
  if (
    !message ||
    message.chat.type !== "private" ||
    message.chat.id !== query.from.id
  ) return true;

  if (action === "again" && browseId === "earning") {
    await showTelegramEarningMenu(query.from.id);
    return true;
  }
  if (!browseId || !UUID.test(browseId) || !versionText) {
    await sendTelegramMessage(query.from.id, "This Post Ad button is invalid or expired.");
    return true;
  }
  const version = Number.parseInt(versionText, 36);
  if (!Number.isSafeInteger(version) || version < 0) {
    await sendTelegramMessage(query.from.id, "This Post Ad button is invalid or expired.");
    return true;
  }

  const testModeEnabled = (await telegramBotAdminState(query.from.id, admin))
    .testModeEnabled;
  const testProfileId = testModeEnabled
    ? await telegramProfileId(admin, query.from.id)
    : null;
  if (testModeEnabled && !testProfileId) {
    await sendTelegramMessage(
      query.from.id,
      "Link an active FaucetX account to use isolated test posts.",
    );
    return true;
  }
  if (testModeEnabled && testProfileId) {
    if (action === "report" || action === "reason") {
      await sendTelegramMessage(
        query.from.id,
        "Reporting is disabled for isolated test posts. Use ⏭️ Skip to continue.",
      );
      return true;
    }
    if (action === "view") {
      const result = await rpc(admin, "telegram_admin_test_post_open_for_bot", {
        p_profile_id: testProfileId,
        p_telegram_user_id: query.from.id,
        p_browse_id: browseId,
        p_version: version,
      });
      if (result.success !== true) {
        await sendTelegramMessage(
          query.from.id,
          typeof result.error === "string"
            ? escapeHtml(result.error)
            : "This test post is no longer available.",
        );
        return true;
      }
      const postUrl = typeof result.original_post_url === "string"
        ? safeHttpsUrl(result.original_post_url)
        : null;
      const viewSeconds = Number(result.view_seconds);
      if (
        !postUrl ||
        typeof result.version !== "number" ||
        typeof result.session_id !== "string" ||
        !Number.isSafeInteger(viewSeconds) ||
        viewSeconds < 1
      ) {
        throw new Error("Telegram test Post Ad service returned invalid view data.");
      }
      const openedKeyboard = inline([
        [{ text: "🔗 Open Test Post", url: postUrl }],
        [{
          text: "✅ Viewed",
          callback_data: telegramPostAdCallbackData(
            "claim",
            browseId,
            result.version,
          ),
        }],
        [{
          text: "⏭️ Skip",
          callback_data: telegramPostAdCallbackData(
            "skip",
            browseId,
            result.version,
          ),
        }],
      ]);
      const image = typeof result.post_image_url === "string"
        ? safeHttpsUrl(result.post_image_url)
        : null;
      const timerText =
        `🧪 Admin test: the server timer has started. Open the post and view it for at least <b>${viewSeconds} seconds</b>, then press ✅ Viewed.\n\nNo FCX reward or live campaign settlement will occur.`;
      if (
        image &&
        await sendTelegramPhoto(query.from.id, image, timerText, openedKeyboard)
      ) {
        return true;
      }
      await sendTelegramMessage(query.from.id, timerText, {
        replyMarkup: openedKeyboard,
      });
      return true;
    }
    if (action === "skip" || action === "again") {
      const result = await rpc(
        admin,
        action === "skip"
          ? "telegram_admin_test_post_skip_for_bot"
          : "telegram_admin_test_post_next_for_bot",
        {
          p_profile_id: testProfileId,
          p_telegram_user_id: query.from.id,
          p_browse_id: browseId,
          p_version: version,
        },
      );
      await showNext(
        query.from.id,
        result,
        action === "skip" ? "Test post skipped. No reward was issued." : undefined,
      );
      return true;
    }
    if (action === "claim") {
      const result = await rpc(admin, "telegram_admin_test_post_claim_for_bot", {
        p_profile_id: testProfileId,
        p_telegram_user_id: query.from.id,
        p_browse_id: browseId,
        p_version: version,
      });
      if (result.success !== true || result.rewarded !== false) {
        await sendTelegramMessage(
          query.from.id,
          typeof result.error === "string"
            ? escapeHtml(result.error)
            : "This test post could not be completed.",
        );
        return true;
      }
      await sendTelegramMessage(
        query.from.id,
        "✅ Test completion recorded. No FCX reward or live campaign settlement was created.",
      );
      const next = record(result.next);
      if (next) await showNext(query.from.id, next);
      return true;
    }
  }

  if (action === "report" || action === "reason") {
    if (action === "report") {
      await sendTelegramMessage(
        query.from.id,
        "Choose why you are reporting this sponsored post:",
        {
          replyMarkup: inline([
            ...REASONS.map(({ callbackCode, label }) => [{
              text: label,
              callback_data: telegramPostAdCallbackData(
                "reason",
                browseId,
                version,
                callbackCode,
              ),
            }]),
          ]),
        },
      );
      return true;
    }
    const reportReason = reason ? REPORT_REASON_BY_CALLBACK_CODE[reason] : undefined;
    if (!reportReason) return true;
    const result = await rpc(admin, "telegram_post_ad_report", {
      p_telegram_user_id: query.from.id,
      p_browse_id: browseId,
      p_version: version,
      p_reason: reportReason,
    });
    await showNext(
      query.from.id,
      result,
      result.report_recorded === true
        ? "✅ Your report was recorded. Thank you."
        : "You have already reported this post. Continuing to the next post.",
    );
    return true;
  }

  if (action === "view") {
    const result = await rpc(admin, "telegram_post_ad_open", {
      p_telegram_user_id: query.from.id,
      p_browse_id: browseId,
      p_version: version,
    });
    if (result.success !== true) {
      await sendTelegramMessage(
        query.from.id,
        typeof result.error === "string" ? escapeHtml(result.error) : "This sponsored post is no longer available.",
      );
      return true;
    }
    const postUrl = typeof result.original_post_url === "string"
      ? safeHttpsUrl(result.original_post_url)
      : null;
    if (!postUrl || typeof result.session_id !== "string" ||
        typeof result.version !== "number") {
      throw new Error("Telegram Post Ad service returned an invalid view session.");
    }
    const viewSeconds = Number(result.view_seconds);
    if (!Number.isSafeInteger(viewSeconds) || viewSeconds < 1) {
      throw new Error("Telegram Post Ad service returned an invalid viewing duration.");
    }
    const openedKeyboard = inline([
      [{ text: "🔗 Open Sponsored Post", url: postUrl }],
      [{
        text: "✅ Viewed",
        callback_data: telegramPostAdCallbackData(
          "claim",
          browseId,
          result.version,
        ),
      }],
      [
        {
          text: "🔴 Report",
          callback_data: telegramPostAdCallbackData(
            "report",
            browseId,
            result.version,
          ),
        },
        {
          text: "⏭️ Skip",
          callback_data: telegramPostAdCallbackData(
            "skip",
            browseId,
            result.version,
          ),
        },
      ],
    ]);
    const image = typeof result.post_image_url === "string"
      ? safeHttpsUrl(result.post_image_url)
      : null;
    const timerText =
      `The server timer has started. Open the public post, view it for at least <b>${viewSeconds} seconds</b>, then press ✅ Viewed.\n\n` +
      "FaucetX verifies the required time on the server; the button cannot bypass the timer.";
    if (image && await sendTelegramPhoto(query.from.id, image, timerText, openedKeyboard)) {
      return true;
    }
    await sendTelegramMessage(query.from.id, timerText, { replyMarkup: openedKeyboard });
    return true;
  }

  if (action === "skip") {
    const result = await rpc(admin, "telegram_post_ad_skip", {
      p_telegram_user_id: query.from.id,
      p_browse_id: browseId,
      p_version: version,
    });
    await showNext(query.from.id, result, "Post skipped. No reward was issued.");
    return true;
  }

  if (action === "claim") {
    const result = await rpc(admin, "telegram_post_ad_claim", {
      p_telegram_user_id: query.from.id,
      p_browse_id: browseId,
      p_version: version,
    });
    if (result.success !== true) {
      const remaining = Number(result.remaining_seconds);
      const message = Number.isSafeInteger(remaining) && remaining > 0
        ? `Too early. Keep viewing the post for ${remaining} more second${remaining === 1 ? "" : "s"}.`
        : typeof result.error === "string"
        ? escapeHtml(result.error)
        : "This view could not be claimed.";
      await sendTelegramMessage(query.from.id, message);
      return true;
    }
    const reward = Number(result.reward_fcx);
    if (!Number.isFinite(reward) || reward <= 0) {
      throw new Error("Telegram Post Ad service returned an invalid reward.");
    }
    await sendTelegramMessage(
      query.from.id,
      `✅ View confirmed. <b>+${formatFcx(reward)} FCX</b> was added to your Earned Balance.`,
    );
    const next = record(result.next);
    if (next) await showNext(query.from.id, next);
    return true;
  }

  if (action === "again") {
    const result = await rpc(admin, "telegram_post_ad_next", {
      p_telegram_user_id: query.from.id,
      p_browse_id: browseId,
      p_version: version,
    });
    await showNext(query.from.id, result);
    return true;
  }
  return true;
}

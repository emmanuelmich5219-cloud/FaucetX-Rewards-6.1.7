import { getAdminClient } from "./supabaseAdmin.ts";

type AdminModeClient = Pick<ReturnType<typeof getAdminClient>, "rpc">;

export type TelegramBotAdminState = {
  isPrimary: boolean;
  modeEnabled: boolean;
  testModeEnabled: boolean;
};

export async function telegramBotAdminState(
  telegramId: number,
  admin: AdminModeClient = getAdminClient(),
): Promise<TelegramBotAdminState> {
  if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
    return { isPrimary: false, modeEnabled: false, testModeEnabled: false };
  }
  const { data, error } = await admin.rpc("telegram_bot_admin_state_for_user", {
    p_telegram_user_id: telegramId,
  });
  if (error) throw new Error("Unable to verify Telegram Bot Admin Mode.");
  if (
    data === null || typeof data !== "object" || Array.isArray(data) ||
    typeof data["is_primary"] !== "boolean" ||
    typeof data["mode_enabled"] !== "boolean" ||
    typeof data["test_mode_enabled"] !== "boolean" ||
    (data["mode_enabled"] && !data["is_primary"]) ||
    (data["test_mode_enabled"] && !data["mode_enabled"])
  ) {
    throw new Error("Telegram Bot Admin Mode returned an invalid authorization result.");
  }
  return {
    isPrimary: data["is_primary"],
    modeEnabled: data["mode_enabled"],
    testModeEnabled: data["test_mode_enabled"],
  };
}

export async function telegramBotAdminModeEnabled(
  telegramId: number,
  admin: AdminModeClient = getAdminClient(),
): Promise<boolean> {
  return (await telegramBotAdminState(telegramId, admin)).modeEnabled;
}

export async function telegramBotTestModeEnabled(
  telegramId: number,
  admin: AdminModeClient = getAdminClient(),
): Promise<boolean> {
  return (await telegramBotAdminState(telegramId, admin)).testModeEnabled;
}

export function telegramBotAdminMenu() {
  return {
    text: "<b>🛠 FaucetX Bot Admin Mode · Test Mode</b>\n\n<i>Campaigns created here are isolated test records. They are never published to paid task delivery and do not touch advertiser balances or financial records.</i>\n\nChoose a campaign setup to test.",
    replyMarkup: {
      keyboard: [
        ["🧪 Test Channel Campaign", "🧪 Test Group Campaign"],
        ["🧪 Test Bot Campaign", "🧪 Test Post Ad"],
        ["🏠 Home"],
      ],
      resize_keyboard: true as const,
      is_persistent: true as const,
    },
  };
}

export const telegramBotUserReplyKeyboard = {
  keyboard: [["💰 Balance", "👥 Referral"], ["🏦 Wallet"], ["💸 Start Earning", "📊 Ads"]],
  resize_keyboard: true as const,
  is_persistent: true as const,
};

export const telegramBotEarningReplyKeyboard = {
  keyboard: [["📢 Join chats"], ["🤖 Message Bot"], ["📃 View Post"], ["🏠 Home"]],
  resize_keyboard: true as const,
  is_persistent: true as const,
};

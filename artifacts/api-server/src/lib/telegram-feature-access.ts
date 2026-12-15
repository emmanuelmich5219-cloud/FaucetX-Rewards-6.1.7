import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "./supabaseAdmin.ts";
import { parseTaskCallbackData } from "./telegram-task-format.ts";
import { telegramBotAdminState } from "./telegram-bot-admin-mode.ts";
import { parseTelegramWalletDepositCallback } from "./telegram-wallet.ts";

type AdminClient = SupabaseClient;

export type TelegramEarningAdsAccessDependencies = {
  isAdministrator: (telegramId: number) => Promise<boolean>;
  readMaintenanceSetting: () => Promise<boolean | null>;
};

export type TelegramMaintenanceSurface = {
  messageText?: string;
  callbackData?: string;
};

const maintenanceResponse =
  "<b>🛠️ Earnings &amp; Ads are temporarily unavailable</b>\n\n<i>Balance, Referral, Wallet, Deposit, Withdraw and Home are still available. Please try again later.</i>";

export function telegramMaintenanceMessageExempt(messageText: string): boolean {
  const text = messageText.trim();
  if (["💰 Balance", "👥 Referral", "🏦 Wallet", "📥 Deposit", "📤 Withdraw", "🏠 Home"].includes(text)) {
    return true;
  }
  const parts = text.split(/\s+/);
  const command = parts[0]?.toLowerCase().split("@")[0];
  return parts.length === 1 && ["/start", "/balance", "/referral"].includes(command ?? "");
}

export function telegramMaintenanceCallbackExempt(callbackData: string | undefined): boolean {
  if (
    callbackData === "balance_refresh" ||
    ["referral_refresh", "referral_dashboard", "referral_my", "referral_earnings"].includes(callbackData ?? "")
  ) return true;
  if (parseTelegramWalletDepositCallback(callbackData)) return true;
  if (callbackData === "wallet_crypto_cancel" || /^wallet_crypto_(?:continue|new):[0-9a-f-]{36}$/i.test(callbackData ?? "")) return true;
  return parseTaskCallbackData(callbackData)?.action === "home";
}

export async function canAccessTelegramEarningAds(
  telegramId: number,
  dependencies: TelegramEarningAdsAccessDependencies = createTelegramEarningAdsAccessDependencies(),
): Promise<boolean> {
  if (await dependencies.isAdministrator(telegramId)) return true;
  return (await dependencies.readMaintenanceSetting()) === false;
}

export async function shouldRestrictTelegramEarningAdsUpdate(
  telegramId: number,
  surface: TelegramMaintenanceSurface,
  dependencies?: TelegramEarningAdsAccessDependencies,
): Promise<boolean> {
  const exempt = surface.messageText !== undefined
    ? telegramMaintenanceMessageExempt(surface.messageText)
    : telegramMaintenanceCallbackExempt(surface.callbackData);
  return !exempt && !await canAccessTelegramEarningAds(telegramId, dependencies);
}

export function telegramEarningAdsMaintenanceResponse(): string {
  return maintenanceResponse;
}

export async function isVerifiedTelegramAdministrator(telegramId: number): Promise<boolean> {
  try {
    return await createTelegramEarningAdsAccessDependencies().isAdministrator(telegramId);
  } catch (error) {
    console.error("telegram_administrator_authorization_lookup_failed", {
      code: error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : "unknown",
    });
    return false;
  }
}

function createTelegramEarningAdsAccessDependencies(
  admin: AdminClient = getAdminClient(),
): TelegramEarningAdsAccessDependencies {
  return {
    async isAdministrator(telegramId) {
      const { data: profile, error: profileError } = await admin
        .from("profiles")
        .select("id")
        .eq("telegram_id", telegramId)
        .maybeSingle();
      if (profileError) throw new Error("Unable to verify Telegram administrator identity.");
      if (!profile) return false;

      const { data: administrator, error: administratorError } = await admin
        .from("admin_users")
        .select("user_id")
        .eq("user_id", profile.id)
        .maybeSingle();
      if (administratorError) throw new Error("Unable to verify Telegram administrator permissions.");
      const botAdminState = await telegramBotAdminState(telegramId, admin);
      if (botAdminState.isPrimary) return botAdminState.modeEnabled;
      return Boolean(administrator);
    },
    async readMaintenanceSetting() {
      const { data, error } = await admin
        .from("platform_settings")
        .select("earning_ads_maintenance_mode")
        .eq("id", 1)
        .maybeSingle();
      if (error || typeof data?.earning_ads_maintenance_mode !== "boolean") {
        console.error("telegram_earning_ads_maintenance_setting_unavailable", {
          code: error?.code ?? null,
        });
        return null;
      }
      return data.earning_ads_maintenance_mode;
    },
  };
}

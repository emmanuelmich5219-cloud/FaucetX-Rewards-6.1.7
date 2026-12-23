import { Router } from "express";
import { createClient } from "@supabase/supabase-js";
import {
  answerTelegramCallback,
  answerTelegramPreCheckoutQuery,
  editTelegramMessage,
  sendTelegramMessage,
} from "../lib/telegram-bot.js";
import {
  buildTelegramReactionDiagnostics,
  hasRequiredTelegramReaction,
  parseTelegramMessageReactionUpdate,
} from "../lib/telegram-reaction.js";
import { parseTelegramBotStartUpdate } from "../lib/telegram-bot-start.js";
import { telegramAdvertiserMenu } from "../lib/telegram-advertiser-menu.js";
import {
  isVerifiedTelegramAdministrator,
  shouldRestrictTelegramEarningAdsUpdate,
  telegramEarningAdsMaintenanceResponse,
} from "../lib/telegram-feature-access.js";
import {
  telegramBotAdminMenu,
  telegramBotAdminState,
  telegramBotUserReplyKeyboard,
} from "../lib/telegram-bot-admin-mode.js";
import {
  loadTelegramWalletOverview,
  telegramDepositInlineKeyboard,
  telegramDepositPrompt,
  telegramWalletDepositCallbackReply,
  telegramWalletOverviewText,
  telegramWalletReplyKeyboard,
  type TelegramWalletReader,
} from "../lib/telegram-wallet.js";
import {
  parseTelegramCryptoDepositAmount,
  telegramCryptoCancelKeyboard,
  telegramCryptoInvoiceKeyboard,
  telegramCryptoInvoiceMessage,
  telegramCryptoPendingKeyboard,
  telegramCryptoPendingMessage,
  telegramCryptoStaleKeyboard,
  telegramCryptoStaleMessage,
} from "../lib/telegram-crypto-deposit.js";
import {
  parseTelegramFaucetPayDepositAmount,
  telegramFaucetPayAmountPrompt,
  telegramFaucetPayCancelKeyboard,
  telegramFaucetPayConfirmKeyboard,
  telegramFaucetPayDepositMessage,
  telegramFaucetPayPendingKeyboard,
  telegramFaucetPayPendingMessage,
} from "../lib/telegram-faucetpay-deposit.js";
import { faucetPayMerchantUsername } from "../lib/faucetpay.js";
import {
  parseTelegramStarsDepositAmount,
  telegramStarsDepositAmountPrompt,
  telegramStarsCancelKeyboard,
  telegramStarsConfirmKeyboard,
  telegramStarsCreatedMessage,
  telegramStarsPendingKeyboard,
  telegramStarsPendingMessage,
} from "../lib/telegram-stars-deposit.js";
import {
  parseTelegramTonConnectDepositAmount,
  telegramTonConnectDepositAmountPrompt,
  telegramTonConnectDepositCancelKeyboard,
  telegramTonConnectDepositKeyboard,
  telegramTonConnectDepositMessage,
} from "../lib/telegram-ton-connect-deposit.js";
import {
  TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS,
  reconcileTelegramCryptoDeposit,
  telegramCryptoDepositInvoiceCreatedAt,
  type TelegramCryptoDepositRecoveryRecord,
} from "../lib/telegram-crypto-deposit-recovery.js";
import {
  checkTelegramCryptoDepositConfiguration,
  safeTelegramCryptoDiagnosticMessage,
  TelegramCryptoDepositConfigurationError,
  telegramCryptoDepositConfigurationMessage,
  telegramCryptoDepositRpcDiagnostics,
} from "../lib/telegram-crypto-deposit-diagnostics.js";
import {
  newTelegramCampaignRequestId,
  safeTelegramCampaignDiagnosticLog,
  telegramCampaignDiagnostic,
  telegramCampaignFailureMessage,
  TelegramCampaignDiagnosticError,
} from "../lib/telegram-campaign-diagnostics.js";
import { logger } from "../lib/logger.js";
import {
  handleTelegramAdvertiserCampaignCallback,
  handleTelegramAdvertiserCampaignText,
  handleTelegramAdvertiserWizard,
  handleTelegramAdvertiserWizardCallback,
} from "../lib/telegram-advertiser-wizard.js";
import {
  handleTelegramForwardedBotProof,
  handleTelegramTaskCallback,
  handleTelegramTaskPhoto,
  handleTelegramTaskText,
  showTelegramEarningMenu,
  showTelegramHome,
  startTelegramTaskCategory,
} from "../lib/telegram-task-bot.js";
import {
  handleTelegramPostAdCallback,
  startTelegramPostAdBrowse,
  telegramPostAdEntryAction,
} from "../lib/telegram-post-ad.js";
import {
  handleTelegramPostAdWizardCallback,
  handleTelegramPostAdWizardMessage,
} from "../lib/telegram-post-ad-wizard.js";

const router = Router();
const supabaseUrl = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"];
const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const defaultMiniAppUrl = "https://faucet-x-rewards-nine.vercel.app/";
const defaultOfficialChannelUrl = "https://t.me/FaucetX_officials";
const defaultPaymentChannelUrl = process.env["TELEGRAM_PAYMENT_CHANNEL_URL"] ?? "https://t.me/faucetx_pay";
const webhookSecret = process.env["TELEGRAM_WEBHOOK_SECRET"];
const supabase = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  : null;

type TelegramUser = { id: number };
type TelegramChat = { id: number; type: string };
type TelegramForwardOrigin =
  | {
      type: "user";
      date: number;
      sender_user: TelegramUser & {
        is_bot: boolean;
        username?: string;
      };
    }
  | {
      type: "hidden_user";
      date: number;
      sender_user_name: string;
      sender_user?: never;
    }
  | {
      type: "chat";
      date: number;
      sender_chat: TelegramChat & { title?: string; username?: string };
      author_signature?: string;
      sender_user?: never;
    }
  | {
      type: "channel";
      date: number;
      chat: TelegramChat & { title?: string; username?: string };
      message_id: number;
      author_signature?: string;
      sender_user?: never;
    };
type TelegramMessage = {
  message_id: number;
  date?: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; file_size?: number }>;
  forward_origin?: TelegramForwardOrigin;
  successful_payment?: {
    currency: string;
    total_amount: number;
    invoice_payload: string;
    telegram_payment_charge_id: string;
    provider_payment_charge_id?: string;
  };
};
type TelegramCallback = { id: string; from: TelegramUser; data?: string; message?: TelegramMessage };
type TelegramPreCheckoutQuery = {
  id: string;
  from: TelegramUser;
  currency: string;
  total_amount: number;
  invoice_payload: string;
};
type TelegramUpdate = {
  update_id?: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallback;
  pre_checkout_query?: TelegramPreCheckoutQuery;
  message_reaction?: unknown;
};

const replyKeyboard = telegramBotUserReplyKeyboard;

class TelegramBotStartTrackingError extends Error {}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatNumber(value: number, maximumFractionDigits = 4): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits }).format(value);
}

function formatDate(value: string | null): string {
  if (!value) return "Unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

function isPrivateUserMessage(message: TelegramMessage): boolean {
  return message.chat.type === "private" && message.from?.id === message.chat.id;
}

function isPrivateCallback(callback: TelegramCallback): boolean {
  return callback.message?.chat.type === "private" && callback.message.chat.id === callback.from.id;
}

function errorStringProperty(error: unknown, property: string): string | undefined {
  if (error && typeof error === "object" && property in error) {
    const value = (error as Record<string, unknown>)[property];
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

async function restrictTelegramEarningAds(
  telegramId: number,
  chatId: number,
  surface: { messageText?: string; callbackData?: string },
): Promise<boolean> {
  if (!await shouldRestrictTelegramEarningAdsUpdate(telegramId, surface)) return false;
  await sendTelegramMessage(chatId, telegramEarningAdsMaintenanceResponse(), {
    replyMarkup: replyKeyboard,
  });
  return true;
}

async function configuredMiniAppUrl(): Promise<string> {
  if (!supabase) return defaultMiniAppUrl;
  const { data, error } = await supabase
    .from("platform_settings")
    .select("telegram_mini_app_url")
    .eq("id", 1)
    .maybeSingle();
  const configuredUrl = data?.telegram_mini_app_url;
  if (error || typeof configuredUrl !== "string") return defaultMiniAppUrl;
  try {
    const parsed = new URL(configuredUrl);
    return parsed.protocol === "https:" ? parsed.toString() : defaultMiniAppUrl;
  } catch {
    return defaultMiniAppUrl;
  }
}

function telegramChannelUrl(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && ["t.me", "telegram.me"].includes(parsed.hostname.toLowerCase())
      ? parsed.toString()
      : fallback;
  } catch {
    return fallback;
  }
}

async function configuredChannelUrls(): Promise<{ official: string; payment: string }> {
  if (!supabase) return { official: defaultOfficialChannelUrl, payment: defaultPaymentChannelUrl };
  const { data, error } = await supabase
    .from("platform_settings")
    .select("telegram_official_channel_url, telegram_payment_channel_url")
    .eq("id", 1)
    .maybeSingle();
  if (error || !data) return { official: defaultOfficialChannelUrl, payment: defaultPaymentChannelUrl };
  return {
    official: telegramChannelUrl(data.telegram_official_channel_url, defaultOfficialChannelUrl),
    payment: telegramChannelUrl(data.telegram_payment_channel_url, defaultPaymentChannelUrl),
  };
}

async function inlineButtons() {
  const miniAppUrl = await configuredMiniAppUrl();
  return {
    inline_keyboard: [[
      { text: "🔄 Refresh", callback_data: "balance_refresh" },
      { text: "🚀 Open FaucetX", web_app: { url: miniAppUrl } },
    ]],
  };
}

async function startButtons() {
  const [miniAppUrl, channels] = await Promise.all([configuredMiniAppUrl(), configuredChannelUrls()]);
  return {
    inline_keyboard: [
      [{ text: "🚀 Open FaucetX", web_app: { url: miniAppUrl } }],
      [{ text: "📢 Official Channel", url: channels.official }],
      [{ text: "💳 Payment Channel", url: channels.payment }],
    ],
  };
}

async function showReplyKeyboard(chatId: number): Promise<void> {
  await sendTelegramMessage(chatId, "Choose an option:", { replyMarkup: replyKeyboard });
}

async function referralButtons(telegramId: number) {
  const miniAppUrl = await configuredMiniAppUrl();
  const referralLink = `https://t.me/FaucetXbot/Rewards?startapp=ref_${telegramId}`;
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(referralLink)}&text=${encodeURIComponent("Join me on FaucetX and earn FCX rewards.")}`;
  return {
    inline_keyboard: [
      [{ text: "📤 Invite Friends", url: shareUrl }],
      [
        { text: "📊 My Referrals", callback_data: "referral_my" },
        { text: "💰 Referral Earnings", callback_data: "referral_earnings" },
      ],
      [
        { text: "🚀 Open FaucetX", web_app: { url: miniAppUrl } },
        { text: "🔄 Refresh", callback_data: "referral_refresh" },
      ],
    ],
  };
}

async function balanceText(telegramId: number): Promise<string> {
  if (!supabase) throw new Error("Supabase server configuration is missing");

  const [{ data: profile, error: profileError }, { data: settings, error: settingsError }] = await Promise.all([
    supabase.from("profiles").select("id, first_name, wallet_balance, updated_at").eq("telegram_id", telegramId).maybeSingle(),
    supabase.from("platform_settings").select("exchange_rate_fcx_usd").eq("id", 1).maybeSingle(),
  ]);

  if (profileError || settingsError) {
    console.error("Telegram balance wallet query failed", { profileError, settingsError });
    throw new Error("Unable to load wallet data");
  }
  if (!profile) {
    return "👋 <b>Welcome to FaucetX</b>\n\nYour FaucetX account is not registered yet. Tap <b>🚀 Open FaucetX</b> to create your account.";
  }

  const { data: miningSession, error: miningError } = await supabase
    .from("mining_sessions")
    .select("total_reward, boost_multiplier, created_at")
    .eq("user_id", profile.id)
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (miningError) {
    console.error("Telegram balance mining query failed", { miningError, profileId: profile.id });
    throw new Error("Unable to load mining data");
  }

  const balance = Number(profile.wallet_balance ?? 0);
  const { data: advertiser, error: advertiserError } = await supabase
    .from("advertisers")
    .select("wallet_balance,status")
    .eq("user_id", profile.id)
    .maybeSingle();
  if (advertiserError) {
    console.error("Telegram advertiser balance query failed", {
      advertiserError,
      profileId: profile.id,
    });
    throw new Error("Unable to load Advertising Balance");
  }
  const rate = Number(settings?.exchange_rate_fcx_usd ?? 0.001);
  const pending = miningSession ? Number(miningSession.total_reward ?? 0) : 0;
  const boost = miningSession ? Number(miningSession.boost_multiplier ?? 1) : null;
  const name = escapeHtml(profile.first_name ?? "there");

  return `💰 <b>${name}'s FaucetX Balance</b>\n\n` +
    `🪙 <b>${formatNumber(balance)} FCX</b>\n` +
    `💵 USD value: <b>$${(balance * rate).toFixed(4)}</b>\n` +
    (advertiser
      ? `📣 Advertising Balance: <b>$${Number(advertiser.wallet_balance).toFixed(5)} USD</b>${advertiser.status === "active" ? "" : ` · ${escapeHtml(advertiser.status)}`}\n`
      : "📣 Advertising Balance: <b>Not available</b>\n") +
    `⏳ Pending rewards: <b>${formatNumber(pending)} FCX</b>\n` +
    (boost === null ? "⚡ Mining boost: <b>Not active</b>\n" : `⚡ Mining boost: <b>${boost.toFixed(2)}x</b>\n`) +
    `🕒 Last updated: <b>${formatDate(profile.updated_at)}</b>`;
}

function telegramWalletReader(): TelegramWalletReader {
  const client = supabase;
  if (!client) throw new Error("Supabase server configuration is missing");
  return {
    async findProfileByTelegramId(telegramId) {
      const { data, error } = await client
        .from("profiles")
        .select("id, earned_balance, promotional_balance")
        .eq("telegram_id", telegramId)
        .maybeSingle();
      if (error) {
        console.error("telegram_wallet_profile_query_failed", { code: error.code ?? null });
        throw new Error("Unable to load Telegram wallet profile.");
      }
      if (!data) return null;
      return {
        id: data.id,
        earned_balance: data.earned_balance,
        promotional_balance: data.promotional_balance,
      };
    },
    async readFcxUsdRate() {
      const { data, error } = await client
        .from("platform_settings")
        .select("exchange_rate_fcx_usd")
        .eq("id", 1)
        .maybeSingle();
      if (error) {
        console.error("telegram_wallet_exchange_rate_query_failed", { code: error.code ?? null });
        throw new Error("Unable to load the FCX conversion rate.");
      }
      return data?.exchange_rate_fcx_usd ?? null;
    },
    async readAdvertisingBalance(profileId) {
      const { data, error } = await client
        .from("advertisers")
        .select("wallet_balance")
        .eq("user_id", profileId)
        .maybeSingle();
      if (error) {
        console.error("telegram_wallet_advertising_balance_query_failed", { code: error.code ?? null });
        throw new Error("Unable to load advertising balance.");
      }
      if (!data) return null;
      if (data.wallet_balance === null || data.wallet_balance === undefined) {
        console.error("telegram_wallet_advertising_balance_missing", { profileId });
        throw new Error("Advertising balance is missing.");
      }
      return data.wallet_balance;
    },
  };
}

async function showTelegramWallet(chatId: number, telegramId: number): Promise<void> {
  let text: string;
  try {
    text = telegramWalletOverviewText(
      await loadTelegramWalletOverview(telegramId, telegramWalletReader()),
    );
  } catch {
    console.error("telegram_wallet_overview_unavailable", { telegramId });
    text = "Your wallet is temporarily unavailable. Please try again later.";
  }
  await sendTelegramMessage(chatId, text, { replyMarkup: telegramWalletReplyKeyboard });
}

async function sendTelegramWalletDepositCallback(
  chatId: number,
  telegramId: number,
  callbackData: string,
): Promise<void> {
  let response: Awaited<ReturnType<typeof telegramWalletDepositCallbackReply>>;
  try {
    response = await telegramWalletDepositCallbackReply(
      telegramId,
      callbackData,
      telegramWalletReader(),
    );
  } catch {
    console.error("telegram_wallet_deposit_callback_unavailable", { telegramId });
    response = { handled: true, text: "This deposit option is temporarily unavailable. Please try again later." };
  }
  if (!response.handled) return;
  if ("action" in response && response.action === "start_crypto_deposit") {
    try {
      await startTelegramCryptoDeposit(chatId, telegramId);
    } catch (error) {
      logger.error(
        {
          error: safeTelegramCryptoDiagnosticMessage(error instanceof Error ? error.message : null) ?? "unknown",
        },
        "Telegram Crypto deposit entry could not be started",
      );
      if (!await sendTelegramMessage(
        chatId,
        error instanceof TelegramCryptoDepositConfigurationError
          ? error.message
          : "Crypto deposits could not be started because the deposit service is unavailable. Please try again later.",
      )) throw new Error("Could not send Crypto deposit availability message to Telegram");
    }
    return;
  }
  if ("action" in response && response.action === "start_faucetpay_deposit") {
    try {
      await startTelegramFaucetPayDeposit(chatId, telegramId);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : "unknown" },
        "Telegram FaucetPay deposit entry could not be started",
      );
      if (!await sendTelegramMessage(
        chatId,
        "FaucetPay deposits are temporarily unavailable. Please try again later.",
      )) throw new Error("Could not send FaucetPay deposit availability message to Telegram");
    }
    return;
  }
  if ("action" in response && response.action === "start_telegram_stars_deposit") {
    try {
      await startTelegramStarsDeposit(chatId, telegramId);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : "unknown" },
        "Telegram Stars deposit entry could not be started",
      );
      if (!await sendTelegramMessage(
        chatId,
        "Telegram Stars deposits are temporarily unavailable. Please try again later.",
      )) throw new Error("Could not send Telegram Stars availability message");
    }
    return;
  }
  if ("action" in response && response.action === "start_ton_connect_deposit") {
    try {
      await startTelegramTonConnectDeposit(chatId, telegramId);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : "unknown" },
        "Telegram TON Connect deposit entry could not be started",
      );
      if (!await sendTelegramMessage(
        chatId,
        "TON Connect deposits are temporarily unavailable. Please try again later.",
      )) throw new Error("Could not send TON Connect availability message");
    }
    return;
  }
  if ("text" in response) await sendTelegramMessage(chatId, response.text);
}

async function telegramFaucetPayDepositSettings(
  requireEnabled = true,
  requireMerchant = true,
) {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data, error } = await supabase
    .from("platform_settings")
    .select("faucetpay_enabled,faucetpay_merchant_username,faucetpay_pricing_currency,bot_faucetpay_min_deposit_usd,bot_faucetpay_max_deposit_usd,telegram_mini_app_url")
    .eq("id", 1)
    .maybeSingle();
  if (error || !data) throw new Error("FaucetPay deposit settings are unavailable");
  if (requireEnabled && data.faucetpay_enabled !== true) throw new Error("FaucetPay deposits are disabled");
  if (requireMerchant && !faucetPayMerchantUsername(
    process.env["FAUCETPAY_MERCHANT_USERNAME"] || data.faucetpay_merchant_username,
  )) throw new Error("FaucetPay merchant username is not configured");
  if (data.faucetpay_pricing_currency !== "USDT") {
    throw new Error("FaucetPay pricing currency must be USDT");
  }
  const minimum = Number(data.bot_faucetpay_min_deposit_usd);
  const maximum = Number(data.bot_faucetpay_max_deposit_usd);
  if (!Number.isFinite(minimum) || minimum <= 0 ||
      !Number.isFinite(maximum) || maximum < minimum) {
    throw new Error("FaucetPay deposit limits are invalid");
  }
  let miniAppUrl: URL;
  try {
    miniAppUrl = new URL(String(data.telegram_mini_app_url));
  } catch {
    throw new Error("Telegram Mini App URL is not configured");
  }
  if (miniAppUrl.protocol !== "https:" || miniAppUrl.username || miniAppUrl.password) {
    throw new Error("Telegram Mini App URL must use HTTPS");
  }
  return { minimum, maximum, miniAppUrl: miniAppUrl.toString() };
}

async function sendTelegramFaucetPayPending(
  chatId: number,
  depositId: string,
  amount: number,
  numericReference: string,
): Promise<void> {
  const settings = await telegramFaucetPayDepositSettings(false, false);
  const sent = await sendTelegramMessage(
    chatId,
    telegramFaucetPayPendingMessage(amount, numericReference),
    { replyMarkup: telegramFaucetPayPendingKeyboard(depositId, settings.miniAppUrl) },
  );
  if (!sent) throw new Error("Could not send pending FaucetPay deposit details to Telegram");
}

async function startTelegramFaucetPayDeposit(
  chatId: number,
  telegramId: number,
): Promise<void> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data, error } = await supabase.rpc("begin_telegram_faucetpay_deposit", {
    p_telegram_id: telegramId,
  });
  if (error || !data || typeof data !== "object") {
    logger.error(
      { rpc_function: "begin_telegram_faucetpay_deposit", rpc_error_code: error?.code ?? null },
      "Telegram FaucetPay deposit amount-session RPC failed",
    );
    throw new Error("Unable to prepare FaucetPay deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    const message = result["code"] === "advertiser_unavailable"
      ? "An active advertiser account is required to receive Advertising Balance funds."
      : "FaucetPay deposits could not be started. Please contact FaucetX support.";
    if (!await sendTelegramMessage(chatId, message)) {
      throw new Error("Could not send FaucetPay deposit response to Telegram");
    }
    return;
  }
  if (result["code"] === "pending_exists") {
    if (
      typeof result["deposit_id"] !== "string" ||
      typeof result["numeric_reference"] !== "string" ||
      !/^\d{8,10}$/.test(result["numeric_reference"])
    ) throw new Error("Saved FaucetPay deposit details are invalid");
    await sendTelegramFaucetPayPending(
      chatId,
      result["deposit_id"],
      Number(result["amount_usd"]),
      result["numeric_reference"],
    );
    return;
  }
  if (result["code"] !== "amount_session_started") {
    throw new Error("FaucetPay deposit amount session could not be started");
  }
  let settings: Awaited<ReturnType<typeof telegramFaucetPayDepositSettings>>;
  try {
    settings = await telegramFaucetPayDepositSettings();
  } catch (configurationError) {
    const { error: cancelError } = await supabase.rpc(
      "cancel_telegram_faucetpay_deposit_session",
      { p_telegram_id: telegramId },
    );
    if (cancelError) logger.error({ rpc_error_code: cancelError.code }, "Could not cancel unusable FaucetPay amount session");
    throw configurationError;
  }
  const minimum = Number(result["minimum_usd"]);
  const maximum = Number(result["maximum_usd"]);
  if (minimum !== settings.minimum || maximum !== settings.maximum) {
    throw new Error("FaucetPay deposit limits changed while starting the deposit");
  }
  if (!await sendTelegramMessage(
    chatId,
    telegramFaucetPayAmountPrompt(minimum, maximum),
    { replyMarkup: telegramFaucetPayCancelKeyboard() },
  )) throw new Error("Could not send FaucetPay amount prompt to Telegram");
}

async function handleTelegramFaucetPayDepositCallback(
  chatId: number,
  telegramId: number,
  callbackData: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  if (callbackData === "wallet_faucetpay_cancel") {
    const { error } = await supabase.rpc("cancel_telegram_faucetpay_deposit_session", {
      p_telegram_id: telegramId,
    });
    if (error) throw new Error("Could not cancel FaucetPay amount entry");
    if (!await sendTelegramMessage(chatId, "FaucetPay deposit amount entry cancelled.")) {
      throw new Error("Could not send cancellation confirmation to Telegram");
    }
    return true;
  }
  const match = /^wallet_faucetpay_new:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(callbackData);
  if (!match) return false;
  await telegramFaucetPayDepositSettings();
  const { data, error } = await supabase.rpc("restart_telegram_faucetpay_deposit", {
    p_telegram_id: telegramId,
    p_deposit_id: match[1],
  });
  if (error || !data || typeof data !== "object") {
    throw new Error("Could not start a new FaucetPay deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    const message = result["code"] === "already_completed"
      ? "This FaucetPay deposit is already completed. Open Deposit to review the latest request."
      : result["code"] === "deposit_not_found"
        ? "This FaucetPay deposit is not available for your account."
        : "A new FaucetPay deposit could not be started. Please try again.";
    if (!await sendTelegramMessage(chatId, message)) {
      throw new Error("Could not send FaucetPay restart result to Telegram");
    }
    return true;
  }
  const minimum = Number(result["minimum_usd"]);
  const maximum = Number(result["maximum_usd"]);
  if (!Number.isFinite(minimum) || minimum <= 0 ||
      !Number.isFinite(maximum) || maximum < minimum) {
    throw new Error("FaucetPay deposit limits are invalid");
  }
  if (!await sendTelegramMessage(
    chatId,
    telegramFaucetPayAmountPrompt(minimum, maximum),
    { replyMarkup: telegramFaucetPayCancelKeyboard() },
  )) throw new Error("Could not send FaucetPay amount prompt to Telegram");
  return true;
}

async function handleTelegramFaucetPayDepositAmount(
  chatId: number,
  telegramId: number,
  messageText: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data: sessionData, error: sessionError } = await supabase.rpc(
    "get_telegram_faucetpay_deposit_session",
    { p_telegram_id: telegramId },
  );
  if (sessionError || !sessionData || typeof sessionData !== "object") {
    throw new Error("Could not verify FaucetPay deposit amount conversation");
  }
  const session = sessionData as Record<string, unknown>;
  if (session["success"] !== true || session["awaiting_amount"] !== true) return false;
  if (/^(?:\/cancel(?:@\w+)?|cancel)$/i.test(messageText)) {
    const { error } = await supabase.rpc("cancel_telegram_faucetpay_deposit_session", {
      p_telegram_id: telegramId,
    });
    if (error) throw new Error("Could not cancel FaucetPay amount entry");
    if (!await sendTelegramMessage(chatId, "FaucetPay deposit amount entry cancelled.")) {
      throw new Error("Could not send cancellation confirmation to Telegram");
    }
    return true;
  }
  const minimum = Number(session["minimum_usd"]);
  const maximum = Number(session["maximum_usd"]);
  const amount = parseTelegramFaucetPayDepositAmount(messageText, minimum, maximum);
  if (amount === null) {
    if (!await sendTelegramMessage(
      chatId,
      `Enter a valid amount between <b>$${minimum.toFixed(2)}</b> and <b>$${maximum.toFixed(2)}</b> USD, with no more than two decimal places. Send /cancel to stop.`,
      { replyMarkup: telegramFaucetPayCancelKeyboard() },
    )) throw new Error("Could not send FaucetPay amount validation message to Telegram");
    return true;
  }
  const settings = await telegramFaucetPayDepositSettings();
  const { data, error } = await supabase.rpc("create_telegram_faucetpay_deposit", {
    p_telegram_id: telegramId,
    p_amount_usd: amount,
  });
  if (error || !data || typeof data !== "object") {
    logger.error(
      { rpc_function: "create_telegram_faucetpay_deposit", rpc_error_code: error?.code ?? null },
      "Telegram FaucetPay deposit creation RPC failed",
    );
    throw new Error("Could not create FaucetPay deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    if (result["code"] === "invalid_amount") {
      if (!await sendTelegramMessage(
        chatId,
        `Enter an amount between <b>$${Number(result["minimum_usd"]).toFixed(2)}</b> and <b>$${Number(result["maximum_usd"]).toFixed(2)}</b> USD.`,
        { replyMarkup: telegramFaucetPayCancelKeyboard() },
      )) throw new Error("Could not send updated FaucetPay limits to Telegram");
      return true;
    }
    throw new Error("FaucetPay deposit could not be created");
  }
  if (result["code"] === "pending_exists") {
    if (
      typeof result["deposit_id"] !== "string" ||
      typeof result["numeric_reference"] !== "string"
    ) throw new Error("Pending FaucetPay deposit details are invalid");
    await sendTelegramFaucetPayPending(
      chatId,
      result["deposit_id"],
      Number(result["amount_usd"]),
      result["numeric_reference"],
    );
    return true;
  }
  if (
    result["code"] !== "created" ||
    typeof result["deposit_id"] !== "string" ||
    typeof result["numeric_reference"] !== "string" ||
    !/^\d{8,10}$/.test(result["numeric_reference"]) ||
    !Number.isFinite(Number(result["amount_usd"]))
  ) throw new Error("FaucetPay deposit creation response is invalid");
  if (!await sendTelegramMessage(
    chatId,
    telegramFaucetPayDepositMessage(Number(result["amount_usd"]), result["numeric_reference"]),
    { replyMarkup: telegramFaucetPayConfirmKeyboard(settings.miniAppUrl, result["deposit_id"]) },
  )) throw new Error("Could not send FaucetPay deposit confirmation to Telegram");
  return true;
}

async function startTelegramTonConnectDeposit(chatId: number, telegramId: number): Promise<void> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data, error } = await supabase.rpc("start_telegram_ton_connect_deposit_session", {
    p_telegram_id: telegramId,
  });
  if (error || !data || typeof data !== "object") {
    throw new Error("Could not start TON Connect deposit amount entry");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    if (result["code"] === "provider_disabled") {
      if (!await sendTelegramMessage(chatId, "TON Connect deposits are currently unavailable.")) {
        throw new Error("Could not send TON Connect availability message");
      }
      return;
    }
    const message = result["code"] === "advertiser_unavailable"
      ? "An active advertiser account is required to make a deposit."
      : "TON Connect deposit is not available for this account.";
    if (!await sendTelegramMessage(chatId, message)) {
      throw new Error("Could not send TON Connect eligibility message");
    }
    return;
  }
  if (result["code"] === "pending_exists") {
    if (
      typeof result["deposit_id"] !== "string" ||
      typeof result["numeric_reference"] !== "string" ||
      !/^\d{10}$/.test(result["numeric_reference"]) ||
      !Number.isFinite(Number(result["amount_usd"]))
    ) throw new Error("Pending TON Connect deposit details are invalid");
    const miniAppUrl = await configuredMiniAppUrl();
    if (!await sendTelegramMessage(
      chatId,
      telegramTonConnectDepositMessage(
        Number(result["amount_usd"]),
        result["numeric_reference"],
      ),
      { replyMarkup: telegramTonConnectDepositKeyboard(miniAppUrl, result["deposit_id"]) },
    )) throw new Error("Could not send pending TON Connect deposit");
    return;
  }
  if (
    result["code"] !== "amount_session_started" ||
    !Number.isFinite(Number(result["minimum_usd"])) ||
    !Number.isFinite(Number(result["maximum_usd"]))
  ) throw new Error("TON Connect deposit amount session could not be started");
  if (!await sendTelegramMessage(
    chatId,
    telegramTonConnectDepositAmountPrompt(
      Number(result["minimum_usd"]),
      Number(result["maximum_usd"]),
    ),
    { replyMarkup: telegramTonConnectDepositCancelKeyboard() },
  )) throw new Error("Could not send TON Connect deposit amount prompt");
}

async function handleTelegramTonConnectDepositCallback(
  chatId: number,
  telegramId: number,
  callbackData: string,
): Promise<boolean> {
  if (callbackData !== "wallet_ton_connect_cancel") return false;
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { error } = await supabase.rpc(
    "cancel_telegram_ton_connect_deposit_session",
    { p_telegram_id: telegramId },
  );
  if (error) throw new Error("Could not cancel TON Connect deposit amount entry");
  if (!await sendTelegramMessage(chatId, "TON Connect deposit amount entry cancelled.")) {
    throw new Error("Could not send TON Connect cancellation confirmation");
  }
  return true;
}

async function handleTelegramTonConnectDepositAmount(
  chatId: number,
  telegramId: number,
  messageText: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data: sessionData, error: sessionError } = await supabase.rpc(
    "get_telegram_ton_connect_deposit_session",
    { p_telegram_id: telegramId },
  );
  if (sessionError || !sessionData || typeof sessionData !== "object") {
    throw new Error("Could not verify TON Connect deposit amount session");
  }
  const session = sessionData as Record<string, unknown>;
  if (session["success"] !== true || session["awaiting_amount"] !== true) return false;

  if (/^(?:\/cancel(?:@\w+)?|cancel)$/i.test(messageText)) {
    const { error } = await supabase.rpc(
      "cancel_telegram_ton_connect_deposit_session",
      { p_telegram_id: telegramId },
    );
    if (error) throw new Error("Could not cancel TON Connect deposit amount entry");
    if (!await sendTelegramMessage(chatId, "TON Connect deposit amount entry cancelled.")) {
      throw new Error("Could not send TON Connect cancellation confirmation");
    }
    return true;
  }

  const minimum = Number(session["minimum_usd"]);
  const maximum = Number(session["maximum_usd"]);
  const amount = parseTelegramTonConnectDepositAmount(messageText, minimum, maximum);
  if (amount === null) {
    if (!await sendTelegramMessage(
      chatId,
      `Enter a valid amount between <b>$${minimum.toFixed(2)}</b> and <b>$${maximum.toFixed(2)}</b> USD, with no more than two decimal places. Send /cancel to stop.`,
      { replyMarkup: telegramTonConnectDepositCancelKeyboard() },
    )) throw new Error("Could not send TON Connect amount validation message");
    return true;
  }

  const { data, error } = await supabase.rpc("begin_telegram_ton_connect_deposit", {
    p_telegram_id: telegramId,
    p_amount_usd: amount,
  });
  if (error || !data || typeof data !== "object") {
    throw new Error("Could not create TON Connect deposit for the entered amount");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    if (result["code"] === "invalid_amount") {
      const newMinimum = Number(result["minimum_usd"]);
      const newMaximum = Number(result["maximum_usd"]);
      if (!await sendTelegramMessage(
        chatId,
        `Enter an amount between <b>$${newMinimum.toFixed(2)}</b> and <b>$${newMaximum.toFixed(2)}</b> USD.`,
        { replyMarkup: telegramTonConnectDepositCancelKeyboard() },
      )) throw new Error("Could not send updated TON Connect deposit limits");
      return true;
    }
    if (result["code"] === "amount_session_expired") {
      if (!await sendTelegramMessage(chatId, "This TON Connect amount-entry session expired. Tap 💎 TON Connect to start again.")) {
        throw new Error("Could not report expired TON Connect amount session");
      }
      return true;
    }
    throw new Error("TON Connect deposit could not be created");
  }

  if (
    (result["code"] !== "created" && result["code"] !== "pending_exists") ||
    typeof result["deposit_id"] !== "string" ||
    typeof result["numeric_reference"] !== "string" ||
    !/^\d{10}$/.test(result["numeric_reference"]) ||
    !Number.isFinite(Number(result["amount_usd"]))
  ) throw new Error("TON Connect deposit creation response is invalid");

  const miniAppUrl = await configuredMiniAppUrl();
  if (!await sendTelegramMessage(
    chatId,
    telegramTonConnectDepositMessage(
      Number(result["amount_usd"]),
      result["numeric_reference"],
    ),
    { replyMarkup: telegramTonConnectDepositKeyboard(miniAppUrl, result["deposit_id"]) },
  )) throw new Error("Could not send TON Connect deposit invoice");
  return true;
}

async function startTelegramStarsDeposit(chatId: number, telegramId: number): Promise<void> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data, error } = await supabase.rpc("begin_telegram_stars_deposit", {
    p_telegram_id: telegramId,
  });
  if (error || !data || typeof data !== "object") {
    throw new Error("Could not start Telegram Stars deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    if (result["code"] === "provider_disabled") {
      if (!await sendTelegramMessage(chatId, "Telegram Stars deposits are currently unavailable.")) {
        throw new Error("Could not send Telegram Stars availability message");
      }
      return;
    }
    throw new Error("Telegram Stars deposit is not available for this account");
  }
  const miniAppUrl = await configuredMiniAppUrl();
  if (result["code"] === "pending_exists") {
    if (
      typeof result["deposit_id"] !== "string" ||
      typeof result["numeric_reference"] !== "string" ||
      !/^\d{10}$/.test(result["numeric_reference"])
    ) throw new Error("Saved Telegram Stars deposit details are invalid");
    if (!await sendTelegramMessage(
      chatId,
      telegramStarsPendingMessage(Number(result["amount_usd"]), result["numeric_reference"]),
      { replyMarkup: telegramStarsPendingKeyboard(result["deposit_id"], miniAppUrl) },
    )) throw new Error("Could not send pending Telegram Stars deposit");
    return;
  }
  if (
    result["code"] !== "amount_session_started" ||
    !Number.isFinite(Number(result["minimum_usd"])) ||
    !Number.isFinite(Number(result["maximum_usd"]))
  ) throw new Error("Telegram Stars deposit amount session could not be started");
  if (!await sendTelegramMessage(
    chatId,
    telegramStarsDepositAmountPrompt(
      Number(result["minimum_usd"]),
      Number(result["maximum_usd"]),
    ),
    { replyMarkup: telegramStarsCancelKeyboard() },
  )) throw new Error("Could not send Telegram Stars amount prompt");
}

async function handleTelegramStarsDepositCallback(
  chatId: number,
  telegramId: number,
  callbackData: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  if (callbackData === "wallet_stars_cancel") {
    const { error } = await supabase.rpc("cancel_telegram_stars_deposit_session", {
      p_telegram_id: telegramId,
    });
    if (error) throw new Error("Could not cancel Telegram Stars amount entry");
    if (!await sendTelegramMessage(chatId, "Telegram Stars deposit amount entry cancelled.")) {
      throw new Error("Could not send Telegram Stars cancellation confirmation");
    }
    return true;
  }
  const match = /^wallet_stars_new:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(callbackData);
  if (!match) return false;
  const { data, error } = await supabase.rpc("restart_telegram_stars_deposit", {
    p_telegram_id: telegramId,
    p_deposit_id: match[1],
  });
  if (error || !data || typeof data !== "object") {
    throw new Error("Could not start a new Telegram Stars deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    const message = result["code"] === "already_completed"
      ? "This Telegram Stars deposit is already completed. Open Deposit to review the latest request."
      : result["code"] === "provider_disabled"
        ? "Telegram Stars deposits are currently unavailable."
        : "A new Telegram Stars deposit could not be started. Please try again.";
    if (!await sendTelegramMessage(chatId, message)) {
      throw new Error("Could not send Telegram Stars restart result");
    }
    return true;
  }
  if (
    result["code"] !== "amount_session_started" ||
    !Number.isFinite(Number(result["minimum_usd"])) ||
    !Number.isFinite(Number(result["maximum_usd"]))
  ) throw new Error("Telegram Stars restart limits are invalid");
  if (!await sendTelegramMessage(
    chatId,
    telegramStarsDepositAmountPrompt(
      Number(result["minimum_usd"]),
      Number(result["maximum_usd"]),
    ),
    { replyMarkup: telegramStarsCancelKeyboard() },
  )) throw new Error("Could not send Telegram Stars amount prompt");
  return true;
}

async function handleTelegramStarsDepositAmount(
  chatId: number,
  telegramId: number,
  messageText: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data: sessionData, error: sessionError } = await supabase.rpc(
    "get_telegram_stars_deposit_session",
    { p_telegram_id: telegramId },
  );
  if (sessionError || !sessionData || typeof sessionData !== "object") {
    throw new Error("Could not verify Telegram Stars deposit amount conversation");
  }
  const session = sessionData as Record<string, unknown>;
  if (session["success"] !== true || session["awaiting_amount"] !== true) return false;
  if (/^(?:\/cancel(?:@\w+)?|cancel)$/i.test(messageText)) {
    const { error } = await supabase.rpc("cancel_telegram_stars_deposit_session", {
      p_telegram_id: telegramId,
    });
    if (error) throw new Error("Could not cancel Telegram Stars amount entry");
    if (!await sendTelegramMessage(chatId, "Telegram Stars deposit amount entry cancelled.")) {
      throw new Error("Could not send Telegram Stars cancellation confirmation");
    }
    return true;
  }
  const minimum = Number(session["minimum_usd"]);
  const maximum = Number(session["maximum_usd"]);
  const amount = parseTelegramStarsDepositAmount(messageText, minimum, maximum);
  if (amount === null) {
    if (!await sendTelegramMessage(
      chatId,
      `Enter a valid amount between <b>$${minimum.toFixed(2)}</b> and <b>$${maximum.toFixed(2)}</b> USD, with no more than two decimal places. Send /cancel to stop.`,
      { replyMarkup: telegramStarsCancelKeyboard() },
    )) throw new Error("Could not send Telegram Stars amount validation message");
    return true;
  }
  const { data, error } = await supabase.rpc("create_telegram_stars_deposit", {
    p_telegram_id: telegramId,
    p_amount_usd: amount,
  });
  if (error || !data || typeof data !== "object") {
    throw new Error("Could not create Telegram Stars deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    if (result["code"] === "invalid_amount") {
      const newMinimum = Number(result["minimum_usd"]);
      const newMaximum = Number(result["maximum_usd"]);
      if (!await sendTelegramMessage(
        chatId,
        `Enter an amount between <b>$${newMinimum.toFixed(2)}</b> and <b>$${newMaximum.toFixed(2)}</b> USD.`,
        { replyMarkup: telegramStarsCancelKeyboard() },
      )) throw new Error("Could not send updated Telegram Stars limits");
      return true;
    }
    throw new Error("Telegram Stars deposit could not be created");
  }
  const miniAppUrl = await configuredMiniAppUrl();
  if (result["code"] === "pending_exists") {
    if (
      typeof result["deposit_id"] !== "string" ||
      typeof result["numeric_reference"] !== "string" ||
      !/^\d{10}$/.test(result["numeric_reference"])
    ) throw new Error("Pending Telegram Stars deposit details are invalid");
    if (!await sendTelegramMessage(
      chatId,
      telegramStarsPendingMessage(Number(result["amount_usd"]), result["numeric_reference"]),
      { replyMarkup: telegramStarsPendingKeyboard(result["deposit_id"], miniAppUrl) },
    )) throw new Error("Could not send pending Telegram Stars deposit");
    return true;
  }
  if (
    result["code"] !== "created" ||
    typeof result["deposit_id"] !== "string" ||
    typeof result["numeric_reference"] !== "string" ||
    !/^\d{10}$/.test(result["numeric_reference"])
  ) throw new Error("Telegram Stars deposit creation response is invalid");
  if (!await sendTelegramMessage(
    chatId,
    telegramStarsCreatedMessage(Number(result["amount_usd"]), result["numeric_reference"]),
    { replyMarkup: telegramStarsConfirmKeyboard(miniAppUrl, result["deposit_id"]) },
  )) throw new Error("Could not send Telegram Stars deposit confirmation");
  return true;
}

function telegramCryptoAmountPrompt(minimum: number, maximum: number): string {
  return "💵 Enter the amount you want to deposit (USD):\n\n" +
    "Add funds to your FaucetX Advertising Balance.\n\n" +
    `Minimum Crypto deposit: <b>$${minimum.toFixed(2)}</b>\n` +
    `Maximum Crypto deposit: <b>$${maximum.toFixed(2)}</b>\n\n` +
    "<i>Example: 1, 5, 10, 20 or 50.</i>";
}

async function diagnoseTelegramCryptoDepositConfiguration(requireCryptoEnabled = true) {
  if (!supabase) {
    const check = checkTelegramCryptoDepositConfiguration({
      supabaseClientAvailable: false,
      supabaseUrlPresent: Boolean(supabaseUrl),
      supabaseServiceRoleKeyPresent: Boolean(serviceRoleKey),
      settingsQuerySuccessful: false,
      settings: null,
      apiKeyOverride: process.env["NOWPAYMENTS_API_KEY"],
      ipnSecretOverride: process.env["NOWPAYMENTS_IPN_SECRET"],
      requireCryptoEnabled,
    });
    logger.error(
      { stage: "telegram_crypto_deposit_configuration", ...check.diagnostics, failure_reason: check.failure_reason },
      "Telegram Crypto deposit configuration is unavailable",
    );
    return check;
  }

  let data: Record<string, unknown> | null = null;
  let error: { code?: string; message?: string } | null = null;
  try {
    const result = await supabase
      .from("platform_settings")
      .select("bot_crypto_enabled,nowpayments_enabled,nowpayments_api_key,nowpayments_ip_secret,telegram_mini_app_url")
      .eq("id", 1)
      .maybeSingle();
    data = result.data;
    error = result.error;
  } catch (queryError) {
    error = {
      code: "SETTINGS_QUERY_THROWN",
      message: queryError instanceof Error ? queryError.message : "Unknown settings query failure",
    };
  }
  const check = checkTelegramCryptoDepositConfiguration({
    supabaseClientAvailable: true,
    supabaseUrlPresent: Boolean(supabaseUrl),
    supabaseServiceRoleKeyPresent: Boolean(serviceRoleKey),
    settingsQuerySuccessful: !error,
    settings: data,
    apiKeyOverride: process.env["NOWPAYMENTS_API_KEY"],
    ipnSecretOverride: process.env["NOWPAYMENTS_IPN_SECRET"],
    requireCryptoEnabled,
  });
  if (check.failure_reason) {
    logger.error(
      {
        stage: "telegram_crypto_deposit_configuration",
        ...check.diagnostics,
        failure_reason: check.failure_reason,
        settings_error_code: error?.code ?? null,
        settings_error_message: safeTelegramCryptoDiagnosticMessage(error?.message),
      },
      "Telegram Crypto deposit configuration is unavailable",
    );
  } else {
    logger.info(
      { stage: "telegram_crypto_deposit_configuration", ...check.diagnostics },
      "Telegram Crypto deposit configuration is ready",
    );
  }
  return check;
}

async function configuredCryptoDepositSettings(requireCryptoEnabled = true) {
  const check = await diagnoseTelegramCryptoDepositConfiguration(requireCryptoEnabled);
  if (check.failure_reason || !check.mini_app_url) {
    throw new TelegramCryptoDepositConfigurationError(
      check.failure_reason ?? "mini_app_url_invalid",
    );
  }
  return { miniAppUrl: check.mini_app_url };
}

async function sendTelegramCryptoInvoiceMessage(
  chatId: number,
  depositId: string,
): Promise<void> {
  const { miniAppUrl } = await configuredCryptoDepositSettings(false);
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data: deposit, error } = await supabase
    .from("advertiser_deposits")
    .select("numeric_order_reference")
    .eq("id", depositId)
    .maybeSingle();
  if (error || !deposit) throw new Error("Could not load Crypto deposit reference");
  const numericReference = typeof deposit.numeric_order_reference === "string"
    ? deposit.numeric_order_reference
    : depositId;
  const sent = await sendTelegramMessage(
    chatId,
    telegramCryptoInvoiceMessage(depositId, numericReference),
    { replyMarkup: telegramCryptoInvoiceKeyboard(miniAppUrl, depositId) },
  );
  if (!sent) throw new Error("Could not send Crypto deposit confirmation to Telegram");
}

async function reconcileTelegramCryptoDepositForUser(
  telegramId: number,
  depositId: string,
): Promise<{
  deposit: TelegramCryptoDepositRecoveryRecord;
  state: Awaited<ReturnType<typeof reconcileTelegramCryptoDeposit>>["state"];
  providerStatus: string | null;
}> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id")
    .eq("telegram_id", telegramId)
    .maybeSingle();
  if (profileError || !profile) throw new Error("Could not verify Telegram deposit ownership");
  const { data: isOwner, error: ownerError } = await supabase.rpc(
    "is_telegram_crypto_deposit_order_owner",
    { p_user_id: profile.id, p_deposit_id: depositId },
  );
  if (ownerError || isOwner !== true) throw new Error("Could not verify Telegram deposit ownership");
  const { data: deposit, error: depositError } = await supabase
    .from("advertiser_deposits")
    .select("id,amount_usd,status,nowpayments_id,nowpayments_invoice_id,payment_url,numeric_order_reference,created_at,metadata")
    .eq("id", depositId)
    .eq("payment_method", "crypto")
    .maybeSingle();
  if (depositError || !deposit) throw new Error("Could not retrieve Telegram Crypto deposit");

  let apiKey = process.env["NOWPAYMENTS_API_KEY"] ?? "";
  if (deposit.nowpayments_id && !apiKey) {
    const { data: settings, error: settingsError } = await supabase
      .from("platform_settings")
      .select("nowpayments_api_key")
      .eq("id", 1)
      .maybeSingle();
    if (settingsError || !settings) throw new Error("Could not load NOWPayments status configuration");
    apiKey = typeof settings.nowpayments_api_key === "string" ? settings.nowpayments_api_key : "";
  }
  const result = await reconcileTelegramCryptoDeposit(
    supabase,
    profile.id,
    deposit,
    apiKey,
  );
  return { deposit, state: result.state, providerStatus: result.providerStatus };
}

async function startTelegramCryptoDeposit(chatId: number, telegramId: number): Promise<void> {
  if (!supabase) {
    logger.error(
      {
        stage: "telegram_crypto_deposit_entry",
        rpc_function: "begin_telegram_crypto_deposit_amount_session",
        supabase_client_available: false,
      },
      "Telegram Crypto deposit entry could not call its amount-session RPC",
    );
    throw new Error("Supabase server configuration is unavailable");
  }
  const rpcFunction = "begin_telegram_crypto_deposit_amount_session";
  const { data, error } = await supabase.rpc("begin_telegram_crypto_deposit_amount_session", {
    p_telegram_id: telegramId,
  });
  if (error || !data || typeof data !== "object") {
    const diagnostics = telegramCryptoDepositRpcDiagnostics(data, error);
    logger.error(
      { stage: "telegram_crypto_deposit_entry", rpc_function: rpcFunction, ...diagnostics },
      "Telegram Crypto deposit amount-session RPC failed",
    );
    throw new Error("Unable to prepare Crypto deposit");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    const diagnostics = telegramCryptoDepositRpcDiagnostics(result);
    logger.warn(
      { stage: "telegram_crypto_deposit_entry", rpc_function: rpcFunction, ...diagnostics },
      "Telegram Crypto deposit amount session was not started",
    );
    let configurationCheck: Awaited<ReturnType<typeof diagnoseTelegramCryptoDepositConfiguration>> | null = null;
    if (result["code"] === "provider_disabled") {
      configurationCheck = await diagnoseTelegramCryptoDepositConfiguration();
    }
    const text = result["code"] === "profile_not_found"
      ? "Link your Telegram account to FaucetX before making an advertising deposit."
      : result["code"] === "advertiser_unavailable"
        ? "An active advertiser account is required to receive Advertising Balance funds."
        : result["code"] === "provider_disabled" && configurationCheck?.failure_reason
          ? telegramCryptoDepositConfigurationMessage(configurationCheck.failure_reason)
          : "Crypto deposits could not be started because the payment service is not ready. Please contact FaucetX support.";
    if (!await sendTelegramMessage(chatId, text)) {
      throw new Error("Could not send Crypto deposit response to Telegram");
    }
    return;
  }
  logger.info(
    {
      stage: "telegram_crypto_deposit_entry",
      rpc_function: rpcFunction,
      ...telegramCryptoDepositRpcDiagnostics(result),
    },
    "Telegram Crypto deposit amount-session RPC succeeded",
  );
  if (result["code"] === "pending_exists" && typeof result["deposit_id"] === "string") {
    const recovery = await reconcileTelegramCryptoDepositForUser(
      telegramId,
      result["deposit_id"],
    );
    if (recovery.state === "stale" || recovery.state === "terminal") {
      await startTelegramCryptoDeposit(chatId, telegramId);
      return;
    }
    const invoiceAge = Date.now() - telegramCryptoDepositInvoiceCreatedAt(recovery.deposit);
    if (recovery.state === "status_unavailable" && recovery.deposit.nowpayments_id) {
      if (!await sendTelegramMessage(
        chatId,
        "NOWPayments returned an unrecognized status for your payment. Your deposit is preserved. Retry the status check or contact support before paying again.",
      )) throw new Error("Could not send deposit reconciliation status to Telegram");
      return;
    }
    if (
      recovery.state === "status_unavailable" &&
      recovery.deposit.payment_url &&
      invoiceAge >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
    ) {
      if (!await sendTelegramMessage(
        chatId,
        "We could not safely verify the status of your older NOWPayments invoice. Your deposit remains protected. Please retry shortly or contact support; do not start or pay a second deposit yet.",
      )) throw new Error("Could not send deposit reconciliation status to Telegram");
      return;
    }
    const { miniAppUrl } = await configuredCryptoDepositSettings(false);
    if (!await sendTelegramMessage(
      chatId,
      telegramCryptoPendingMessage(
        result["deposit_id"],
        recovery.deposit.numeric_order_reference ?? result["deposit_id"],
        Boolean(recovery.deposit.payment_url && recovery.deposit.nowpayments_invoice_id),
      ),
      { replyMarkup: telegramCryptoPendingKeyboard(result["deposit_id"], miniAppUrl) },
    )) {
      throw new Error("Could not send pending Crypto deposit details to Telegram");
    }
    return;
  }
  const minimum = Number(result["minimum_usd"]);
  const maximum = Number(result["maximum_usd"]);
  if (
    result["code"] !== "amount_session_started" ||
    !Number.isFinite(minimum) || minimum <= 0 ||
    !Number.isFinite(maximum) || maximum < minimum
  ) {
    throw new Error("Crypto deposit amount settings are invalid");
  }
  try {
    await configuredCryptoDepositSettings();
  } catch (error) {
    const { error: cancelError } = await supabase.rpc(
      "cancel_telegram_crypto_deposit_amount_session",
      { p_telegram_id: telegramId },
    );
    if (cancelError) {
      logger.error(
        { telegram_id: telegramId, code: cancelError.code },
        "Could not cancel unavailable Crypto deposit amount session",
      );
    }
    throw error;
  }
  if (!await sendTelegramMessage(
    chatId,
    telegramCryptoAmountPrompt(minimum, maximum),
    { replyMarkup: telegramCryptoCancelKeyboard() },
  )) {
    throw new Error("Could not send Crypto deposit amount prompt to Telegram");
  }
}

async function handleTelegramCryptoDepositCallback(
  chatId: number,
  telegramId: number,
  callbackData: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  if (callbackData === "wallet_crypto_cancel") {
    const { error } = await supabase.rpc("cancel_telegram_crypto_deposit_amount_session", {
      p_telegram_id: telegramId,
    });
    if (error) throw new Error("Could not cancel Crypto deposit amount entry");
    if (!await sendTelegramMessage(chatId, "Crypto deposit amount entry cancelled.")) {
      throw new Error("Could not send cancellation confirmation to Telegram");
    }
    return true;
  }

  const match = /^wallet_crypto_(continue|new):([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(callbackData);
  if (!match) return false;
  const referenceId = match[2]!;
  if (match[1] === "new") {
    await configuredCryptoDepositSettings();
    const recovery = await reconcileTelegramCryptoDepositForUser(telegramId, referenceId);
    const hasInvoice = Boolean(recovery.deposit.payment_url && recovery.deposit.nowpayments_invoice_id);
    if (hasInvoice && recovery.state !== "stale" && recovery.state !== "terminal") {
      const age = Date.now() - telegramCryptoDepositInvoiceCreatedAt(recovery.deposit);
      const message = recovery.state === "processing"
        ? "Your existing NOWPayments payment is already being processed. Do not start or submit another payment. Continue the existing order to monitor its status."
        : recovery.state === "status_unavailable" && recovery.deposit.nowpayments_id
          ? "NOWPayments returned an unrecognized status for your payment. Your deposit is preserved. Retry the status check or contact support before paying again or starting a new deposit."
        : recovery.state === "status_unavailable" && age >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
          ? "We could not safely reconcile your older NOWPayments invoice. It remains protected. Please retry the status check or contact support; do not pay through the old invoice or start another deposit yet."
          : "Your previous NOWPayments invoice is still available. Use Continue to resume the same payment. Start a New is available only after FaucetX safely reconciles an expired attempt.";
      if (!await sendTelegramMessage(
        chatId,
        message,
        { replyMarkup: telegramCryptoPendingKeyboard(
          referenceId,
          (await configuredCryptoDepositSettings(false)).miniAppUrl,
        ) },
      )) throw new Error("Could not send deposit status to Telegram");
      return true;
    }

    if (!hasInvoice && recovery.deposit.status === "pending") {
      const { data, error } = await supabase.rpc("abandon_telegram_crypto_deposit", {
        p_telegram_id: telegramId,
        p_deposit_id: referenceId,
      });
      if (error || !data || typeof data !== "object") throw new Error("Could not start a new Crypto deposit");
      const result = data as Record<string, unknown>;
      if (result["success"] !== true) {
        const message = result["code"] === "invoice_already_started"
          ? "A payment invoice is still attached to this deposit. Continue it to avoid losing track of a payment."
          : "This deposit can no longer be abandoned. Continue with the current order or contact support.";
        if (!await sendTelegramMessage(chatId, message)) throw new Error("Could not send deposit status to Telegram");
        return true;
      }
    }
    await startTelegramCryptoDeposit(chatId, telegramId);
    return true;
  }

  const recovery = await reconcileTelegramCryptoDepositForUser(telegramId, referenceId);
  if (recovery.state === "stale") {
    if (!await sendTelegramMessage(
      chatId,
      telegramCryptoStaleMessage(
        referenceId,
        recovery.deposit.numeric_order_reference ?? referenceId,
      ),
      { replyMarkup: telegramCryptoStaleKeyboard(referenceId) },
    )) throw new Error("Could not send stale deposit status to Telegram");
    return true;
  }
  if (recovery.state === "terminal") {
    await startTelegramCryptoDeposit(chatId, telegramId);
    return true;
  }
  const invoiceAge = Date.now() - telegramCryptoDepositInvoiceCreatedAt(recovery.deposit);
  if (recovery.state === "status_unavailable" && recovery.deposit.nowpayments_id) {
    if (!await sendTelegramMessage(
      chatId,
      "NOWPayments returned an unrecognized status for your payment. Your deposit is preserved. Retry the status check or contact support before paying again.",
    )) throw new Error("Could not send deposit reconciliation status to Telegram");
    return true;
  }
  if (
    recovery.state === "status_unavailable" &&
    recovery.deposit.payment_url &&
    invoiceAge >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
  ) {
    if (!await sendTelegramMessage(
      chatId,
      "We could not safely verify the status of your older NOWPayments invoice. It remains protected. Please retry shortly or contact support; do not pay through the old checkout page.",
    )) throw new Error("Could not send deposit reconciliation status to Telegram");
    return true;
  }
  await sendTelegramCryptoInvoiceMessage(chatId, referenceId);
  return true;
}

async function handleTelegramCryptoDepositAmount(
  chatId: number,
  telegramId: number,
  messageText: string,
): Promise<boolean> {
  if (!supabase) throw new Error("Supabase server configuration is unavailable");
  const { data: sessionData, error: sessionError } = await supabase.rpc(
    "get_telegram_crypto_deposit_amount_session",
    { p_telegram_id: telegramId },
  );
  if (sessionError || !sessionData || typeof sessionData !== "object") {
    logger.error(
      {
        stage: "telegram_crypto_deposit_amount",
        rpc_function: "get_telegram_crypto_deposit_amount_session",
        rpc_error_code: sessionError?.code ?? null,
        rpc_error_message: safeTelegramCryptoDiagnosticMessage(sessionError?.message),
      },
      "Telegram Crypto amount-session lookup failed",
    );
    throw new Error("Could not verify Crypto deposit amount conversation");
  }
  const session = sessionData as Record<string, unknown>;
  if (session["success"] !== true || session["awaiting_amount"] !== true) return false;

  if (/^(?:\/cancel(?:@\w+)?|cancel)$/i.test(messageText)) {
    const { error } = await supabase.rpc("cancel_telegram_crypto_deposit_amount_session", {
      p_telegram_id: telegramId,
    });
    if (error) throw new Error("Could not cancel Crypto deposit amount entry");
    if (!await sendTelegramMessage(chatId, "Crypto deposit amount entry cancelled.")) {
      throw new Error("Could not send cancellation confirmation to Telegram");
    }
    return true;
  }
  const minimum = Number(session["minimum_usd"]);
  const maximum = Number(session["maximum_usd"]);
  const amount = parseTelegramCryptoDepositAmount(messageText, minimum, maximum);
  if (amount === null) {
    if (!await sendTelegramMessage(
      chatId,
      `Enter a valid amount between <b>$${minimum.toFixed(2)}</b> and <b>$${maximum.toFixed(2)}</b> USD, with no more than two decimal places. Send /cancel to stop.`,
      { replyMarkup: telegramCryptoCancelKeyboard() },
    )) {
      throw new Error("Could not send amount validation message to Telegram");
    }
    return true;
  }

  try {
    await configuredCryptoDepositSettings();
  } catch (error) {
    const { error: cancelError } = await supabase.rpc(
      "cancel_telegram_crypto_deposit_amount_session",
      { p_telegram_id: telegramId },
    );
    if (cancelError) {
      logger.error(
        { telegram_id: telegramId, code: cancelError.code },
        "Could not cancel disabled Crypto deposit amount session",
      );
    }
    const message = error instanceof TelegramCryptoDepositConfigurationError
      ? error.message
      : "Crypto deposits could not be started because the payment service is not ready. Please contact FaucetX support.";
    if (!await sendTelegramMessage(chatId, message)) {
      throw new Error("Could not send Crypto deposit availability message to Telegram");
    }
    return true;
  }

  const { data, error } = await supabase.rpc("create_telegram_crypto_deposit", {
    p_telegram_id: telegramId,
    p_amount_usd: amount,
  });
  if (error || !data || typeof data !== "object") {
    logger.error(
      {
        stage: "telegram_crypto_deposit_amount",
        rpc_function: "create_telegram_crypto_deposit",
        rpc_error_code: error?.code ?? null,
        rpc_error_message: safeTelegramCryptoDiagnosticMessage(error?.message),
      },
      "Telegram Crypto deposit order RPC failed",
    );
    throw new Error("Could not create Crypto deposit order");
  }
  const result = data as Record<string, unknown>;
  if (result["success"] !== true) {
    if (result["code"] === "invalid_amount") {
      const currentMinimum = Number(result["minimum_usd"]);
      const currentMaximum = Number(result["maximum_usd"]);
      if (!await sendTelegramMessage(
        chatId,
        `The Crypto deposit limit changed. Enter an amount between <b>$${currentMinimum.toFixed(2)}</b> and <b>$${currentMaximum.toFixed(2)}</b> USD.`,
        { replyMarkup: telegramCryptoCancelKeyboard() },
      )) throw new Error("Could not send updated deposit limits to Telegram");
      return true;
    }
    throw new Error("Crypto deposit order could not be created");
  }
  if (result["code"] === "pending_exists" && typeof result["deposit_id"] === "string") {
    const recovery = await reconcileTelegramCryptoDepositForUser(
      telegramId,
      result["deposit_id"],
    );
    const { miniAppUrl } = await configuredCryptoDepositSettings(false);
    if (!await sendTelegramMessage(
      chatId,
      telegramCryptoPendingMessage(
        result["deposit_id"],
        recovery.deposit.numeric_order_reference ?? result["deposit_id"],
        Boolean(recovery.deposit.payment_url && recovery.deposit.nowpayments_invoice_id),
      ),
      { replyMarkup: telegramCryptoPendingKeyboard(result["deposit_id"], miniAppUrl) },
    )) throw new Error("Could not send existing deposit details to Telegram");
    return true;
  }
  if (result["code"] !== "created" || typeof result["deposit_id"] !== "string") {
    throw new Error("Crypto deposit order could not be created");
  }
  await sendTelegramCryptoInvoiceMessage(chatId, result["deposit_id"]);
  return true;
}

async function showBalance(chatId: number, telegramId: number, messageId?: number): Promise<void> {
  const text = await balanceText(telegramId);
  if (messageId) {
    await editTelegramMessage(chatId, messageId, text, await inlineButtons());
  } else {
    await sendTelegramMessage(chatId, text, { replyMarkup: await inlineButtons() });
  }
}

type ReferralRecord = {
  id: string;
  referred_id: string;
  status: "pending" | "active" | "disqualified" | "completed";
  created_at: string;
  referrer_reward: number | string | null;
};

type ReferralTransaction = {
  id: string;
  amount: number | string;
  description: string | null;
  created_at: string;
  metadata: { referred_id?: string } | null;
};

async function referralData(telegramId: number) {
  if (!supabase) throw new Error("Supabase server configuration is missing");
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, telegram_id, referral_code, first_name")
    .eq("telegram_id", telegramId)
    .maybeSingle();
  if (profileError) throw profileError;
  if (!profile) return null;

  const [{ data: referrals, error: referralsError }, { data: transactions, error: transactionsError }, { data: settings, error: settingsError }] = await Promise.all([
    supabase.from("referrals").select("id, referred_id, status, created_at, referrer_reward").eq("referrer_id", profile.id).order("created_at", { ascending: false }),
    supabase.from("transactions").select("id, amount, description, created_at, metadata").eq("user_id", profile.id).eq("type", "referral").order("created_at", { ascending: false }).limit(20),
    supabase.from("platform_settings").select("referral_enabled, referral_reward_type, referral_reward_amount, referral_qualification_requirement").eq("id", 1).maybeSingle(),
  ]);
  if (referralsError || transactionsError || settingsError) throw referralsError ?? transactionsError ?? settingsError;

  const records = (referrals ?? []) as ReferralRecord[];
  const referredIds = records.map((row) => row.referred_id);
  const { data: referredProfilesData, error: referredProfilesError } = referredIds.length
    ? await supabase.from("profiles").select("id, first_name, last_name, username").in("id", referredIds)
    : { data: [], error: null };
  if (referredProfilesError) throw referredProfilesError;
  const referredProfiles = (referredProfilesData ?? []) as Array<{ id: string; first_name: string | null; last_name: string | null; username: string | null }>;

  return {
    profile,
    settings,
    referrals: records.map((row) => ({ ...row, profile: (referredProfiles ?? []).find((candidate) => candidate.id === row.referred_id) ?? null })),
    transactions: (transactions ?? []) as ReferralTransaction[],
  };
}

function referralStatus(status: ReferralRecord["status"]): string {
  if (status === "active" || status === "completed") return "Active";
  if (status === "disqualified") return "Disqualified";
  return "Pending";
}

async function referralText(telegramId: number, view: "dashboard" | "referrals" | "earnings" = "dashboard"): Promise<string> {
  const data = await referralData(telegramId);
  if (!data) return "👋 <b>Referral program</b>\n\nOpen FaucetX first to create your referral profile.";

  const { profile, settings, referrals, transactions } = data;
  const active = referrals.filter((row) => row.status === "active" || row.status === "completed").length;
  const pending = referrals.filter((row) => row.status === "pending").length;
  const earned = transactions.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const link = `https://t.me/FaucetXbot/Rewards?startapp=ref_${profile.telegram_id}`;
  const requirement = settings?.referral_qualification_requirement === "first_earning"
    ? "their first FCX earning action"
    : settings?.referral_qualification_requirement === "manual"
      ? "manual approval"
      : "all mining ad boosts in one session";

  if (view === "referrals") {
    const rows = referrals.slice(0, 12).map((row) => {
      const name = row.profile?.username ? `@${escapeHtml(row.profile.username)}` : escapeHtml(row.profile?.first_name ?? "FaucetX user");
      const reward = row.status === "active" || row.status === "completed" ? `${formatNumber(Number(row.referrer_reward ?? 0))} FCX` : "0 FCX";
      return `• <b>${name}</b> — ${referralStatus(row.status)} — ${formatDate(row.created_at)} — ${reward}`;
    });
    return `📊 <b>My Referrals</b>\n\n${rows.length ? rows.join("\n") : "No referrals yet."}\n\nActive: <b>${active}</b>  ·  Pending: <b>${pending}</b>`;
  }

  if (view === "earnings") {
    const rows = transactions.slice(0, 12).map((row) => {
      const sourceId = row.metadata?.referred_id;
      const source = referrals.find((referral) => referral.referred_id === sourceId)?.profile;
      const name = source?.username ? `@${escapeHtml(source.username)}` : escapeHtml(source?.first_name ?? "Referral");
      return `• <b>+${formatNumber(Number(row.amount || 0))} FCX</b> — ${name} — ${formatDate(row.created_at)}`;
    });
    return `💰 <b>Referral Earnings</b>\n\nTotal earned: <b>${formatNumber(earned)} FCX</b>\n\n${rows.length ? rows.join("\n") : "No referral rewards yet."}`;
  }

  return `👥 <b>${escapeHtml(profile.first_name ?? "Your")} Referral Dashboard</b>\n\n` +
    `👤 Total referrals: <b>${referrals.length}</b>\n` +
    `✅ Active/qualified: <b>${active}</b>\n` +
    `⏳ Pending: <b>${pending}</b>\n` +
    `💰 Total FCX earnings: <b>${formatNumber(earned)} FCX</b>\n\n` +
    `🔑 Referral code: <code>${escapeHtml(profile.referral_code)}</code>\n` +
    `🔗 Deep link:\n<code>${escapeHtml(link)}</code>\n\n` +
    `<b>How it works</b>\nShare your link. A new user is assigned to you once, and their referral starts as Pending. It becomes Active after they complete ${requirement}. Rewards are calculated a`;
}

async function showReferral(chatId: number, telegramId: number, messageId?: number, view: "dashboard" | "referrals" | "earnings" = "dashboard"): Promise<void> {
  const text = await referralText(telegramId, view);
  const markup = await referralButtons(telegramId);
  if (messageId) await editTelegramMessage(chatId, messageId, text, markup);
  else await sendTelegramMessage(chatId, text, { replyMarkup: markup });
}

router.post("/telegram/webhook", async (req, res) => {
  if (!webhookSecret || req.headers["x-telegram-bot-api-secret-token"] !== webhookSecret) {
    res.status(401).json({ error: "Invalid webhook secret" });
    return;
  }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({ error: "Malformed Telegram update" });
    return;
  }
  const update = req.body as TelegramUpdate;
  const requestId = newTelegramCampaignRequestId();
  try {
    if (update.pre_checkout_query) {
      const query = update.pre_checkout_query;
      if (typeof query.id !== "string" || !query.id) {
        logger.error({ update_id: update.update_id }, "Telegram Stars pre-checkout query was malformed");
        res.json({ ok: true });
        return;
      }
      let accepted = false;
      if (
        supabase &&
        typeof query.id === "string" &&
        Number.isSafeInteger(query.from?.id) &&
        typeof query.invoice_payload === "string" &&
        typeof query.currency === "string" &&
        Number.isSafeInteger(query.total_amount)
      ) {
        try {
          const { data, error } = await supabase.rpc(
            "validate_telegram_stars_pre_checkout",
            {
              p_payload: query.invoice_payload,
              p_telegram_id: query.from.id,
              p_currency: query.currency,
              p_total_amount: query.total_amount,
            },
          ).abortSignal(AbortSignal.timeout(4_000));
          accepted = !error && Boolean(
            data &&
            typeof data === "object" &&
            (data as Record<string, unknown>)["success"] === true,
          );
          if (error) {
            logger.error(
              { rpc_error_code: error.code },
              "Telegram Stars pre-checkout validation failed",
            );
          }
        } catch (error) {
          logger.error(
            { error: error instanceof Error ? error.message : "unknown" },
            "Telegram Stars pre-checkout validation timed out or failed",
          );
        }
      }
      const answered = await answerTelegramPreCheckoutQuery(
        query.id,
        accepted,
        accepted ? undefined : "This Stars payment is no longer available. Return to FaucetX and try again.",
      );
      if (!answered) {
        logger.error({ query_id: query.id }, "Telegram Stars pre-checkout response could not be delivered");
      }
      res.json({ ok: true });
      return;
    }

    if (update.message?.successful_payment) {
      const message = update.message;
      const payment = message.successful_payment;
      if (!payment) {
        res.json({ ok: true });
        return;
      }
      if (
        !supabase ||
        !isPrivateUserMessage(message) ||
        !Number.isSafeInteger(update.update_id) ||
        !Number.isSafeInteger(message.from?.id) ||
        typeof payment.invoice_payload !== "string" ||
        typeof payment.currency !== "string" ||
        !Number.isSafeInteger(payment.total_amount) ||
        typeof payment.telegram_payment_charge_id !== "string"
      ) {
        logger.error({ update_id: update.update_id }, "Telegram Stars successful payment update was malformed");
        res.json({ ok: true });
        return;
      }
      const settlement = await supabase.rpc(
        "settle_telegram_stars_deposit",
        {
          p_payload: payment.invoice_payload,
          p_telegram_id: message.from!.id,
          p_currency: payment.currency,
          p_total_amount: payment.total_amount,
          p_telegram_payment_charge_id: payment.telegram_payment_charge_id,
          p_provider_payment_charge_id: payment.provider_payment_charge_id ?? null,
          p_update_id: update.update_id,
        },
      ).abortSignal(AbortSignal.timeout(8_000)).then(
        (result) => result,
        (settlementError: unknown) => {
          logger.error(
            { error: settlementError instanceof Error ? settlementError.message : "unknown" },
            "Telegram Stars settlement request failed",
          );
          return null;
        },
      );
      if (settlement === null) {
        res.status(503).json({ error: "Telegram Stars payment settlement is temporarily unavailable" });
        return;
      }
      const { data, error } = settlement;
      if (error) {
        logger.error(
          {
            rpc_error_code: error.code,
            update_id: update.update_id,
          },
          "Telegram Stars settlement RPC failed",
        );
        res.status(503).json({ error: "Telegram Stars payment settlement is temporarily unavailable" });
        return;
      }
      if (
        !data ||
        typeof data !== "object" ||
        (data as Record<string, unknown>)["success"] !== true
      ) {
        logger.error(
          {
            result_code: data && typeof data === "object"
              ? (data as Record<string, unknown>)["code"] ?? null
              : null,
            update_id: update.update_id,
          },
          "Telegram Stars successful payment was rejected by settlement validation",
        );
        if (!await sendTelegramMessage(
          message.chat.id,
          "Telegram reported a Stars payment, but FaucetX could not match it to an eligible deposit. Please contact support and do not pay again.",
        )) {
          logger.error({ update_id: update.update_id }, "Could not notify user about unmatched Telegram Stars payment");
        }
        res.json({ ok: true });
        return;
      }
      logger.info(
        {
          result_code: (data as Record<string, unknown>)["code"],
          update_id: update.update_id,
        },
        "Telegram Stars payment update processed",
      );
      res.json({ ok: true });
      return;
    }

    if (update.message_reaction !== undefined) {
      const reactionUpdate = parseTelegramMessageReactionUpdate(update);
      if (!reactionUpdate) {
        console.warn("telegram_reaction_event", buildTelegramReactionDiagnostics({
          eventType: "message_reaction",
          updateId: typeof update?.update_id === "number" ? update.update_id : null,
          chatId: typeof update?.message_reaction === "object" && update.message_reaction && "chat" in update.message_reaction && typeof (update.message_reaction as { chat?: { id?: number } }).chat?.id === "number" ? (update.message_reaction as { chat: { id: number } }).chat.id : null,
          messageId: typeof update?.message_reaction === "object" && update.message_reaction && "message_id" in update.message_reaction && typeof (update.message_reaction as { message_id?: number }).message_id === "number" ? (update.message_reaction as { message_id: number }).message_id : null,
          targetMatch: null,
          profileMatch: null,
          reactionPresent: null,
          requiredEmoji: null,
          rpcSuccess: false,
          rpcIgnored: false,
          evidenceWriteSuccess: false,
          failureStage: "malformed_update",
        }));
        res.status(400).json({ error: "Malformed Telegram reaction update" });
        return;
      }
      const reaction = reactionUpdate.message_reaction;
      const reactionUser = reaction.user;
      if (!reactionUser) {
        console.info("telegram_reaction_event", buildTelegramReactionDiagnostics({
          eventType: "message_reaction",
          updateId: reactionUpdate.update_id,
          chatId: reaction.chat.id,
          messageId: reaction.message_id,
          targetMatch: null,
          profileMatch: null,
          reactionPresent: null,
          requiredEmoji: null,
          rpcSuccess: true,
          rpcIgnored: true,
          evidenceWriteSuccess: false,
          failureStage: "anonymous_reaction",
        }));
        res.json({ ok: true, ignored: true });
        return;
      }
      if (!supabase) {
        throw new Error("Supabase server configuration is missing");
      }

      const settingsResult = await supabase
        .from("platform_settings")
        .select("daily_reaction_chat_id, daily_reaction_post_id, daily_reaction_required_emoji")
        .eq("id", 1)
        .maybeSingle();

      if (settingsResult.error) {
        console.warn("telegram_reaction_event", buildTelegramReactionDiagnostics({
          updateId: reactionUpdate.update_id,
          chatId: reaction.chat.id,
          messageId: reaction.message_id,
          rpcSuccess: false,
          rpcIgnored: false,
          evidenceWriteSuccess: false,
          failureStage: "settings_lookup",
          databaseErrorCode: settingsResult.error.code,
        }));
        res.status(503).json({ error: "Reaction settings are temporarily unavailable" });
        return;
      }

      const configuredChatId = settingsResult.data && typeof settingsResult.data.daily_reaction_chat_id === "string"
        ? Number(settingsResult.data.daily_reaction_chat_id)
        : Number.NaN;
      const configuredPostId = settingsResult.data && typeof settingsResult.data.daily_reaction_post_id === "string"
        ? Number(settingsResult.data.daily_reaction_post_id)
        : Number.NaN;
      const requiredEmoji = settingsResult.data && typeof settingsResult.data.daily_reaction_required_emoji === "string"
        ? settingsResult.data.daily_reaction_required_emoji.trim()
        : null;
      const targetMatch = Number.isFinite(configuredChatId) && Number.isFinite(configuredPostId)
        ? reaction.chat.id === configuredChatId && reaction.message_id === configuredPostId
        : null;
      const reactionPresent = requiredEmoji ? hasRequiredTelegramReaction(reaction.new_reaction, requiredEmoji) : null;

      const profileQuery = await supabase
        .from("profiles")
        .select("id")
        .eq("telegram_id", reactionUser.id)
        .limit(2);
      if (profileQuery.error) {
        console.warn("telegram_reaction_event", buildTelegramReactionDiagnostics({
          updateId: reactionUpdate.update_id,
          chatId: reaction.chat.id,
          messageId: reaction.message_id,
          targetMatch,
          reactionPresent,
          requiredEmoji,
          rpcSuccess: false,
          rpcIgnored: false,
          evidenceWriteSuccess: false,
          failureStage: "profile_lookup",
          databaseErrorCode: profileQuery.error.code,
        }));
        res.status(503).json({ error: "Reaction account lookup is temporarily unavailable" });
        return;
      }
      const profileMatch = Array.isArray(profileQuery.data) ? profileQuery.data.length === 1 : null;

      const eventDate = new Date(reaction.date * 1000);
      if (!Number.isFinite(eventDate.getTime())) {
        console.warn("telegram_reaction_event", buildTelegramReactionDiagnostics({
          eventType: "message_reaction",
          updateId: reactionUpdate.update_id,
          chatId: reaction.chat.id,
          messageId: reaction.message_id,
          targetMatch,
          profileMatch,
          reactionPresent,
          requiredEmoji,
          rpcSuccess: false,
          rpcIgnored: false,
          evidenceWriteSuccess: false,
          failureStage: "timestamp_validation",
        }));
        res.status(400).json({ error: "Malformed Telegram reaction timestamp" });
        return;
      }

      console.info("telegram_reaction_event", buildTelegramReactionDiagnostics({
        eventType: "message_reaction",
        updateId: reactionUpdate.update_id,
        chatId: reaction.chat.id,
        messageId: reaction.message_id,
        targetMatch,
        profileMatch,
        reactionPresent,
        requiredEmoji,
        rpcSuccess: null,
        rpcIgnored: null,
        evidenceWriteSuccess: null,
      }));

      const { data, error } = await supabase.rpc(
        "process_daily_reaction_update",
        {
          p_update_id: reactionUpdate.update_id,
          p_chat_id: reaction.chat.id,
          p_message_id: reaction.message_id,
          p_telegram_user_id: reactionUser.id,
          p_old_reactions: reaction.old_reaction,
          p_new_reactions: reaction.new_reaction,
          p_event_at: eventDate.toISOString(),
        },
      );
      if (error || !data || typeof data !== "object" || data.success !== true) {
        console.warn("telegram_reaction_event", buildTelegramReactionDiagnostics({
          eventType: "message_reaction",
          updateId: reactionUpdate.update_id,
          chatId: reaction.chat.id,
          messageId: reaction.message_id,
          targetMatch,
          profileMatch,
          reactionPresent,
          requiredEmoji,
          rpcSuccess: false,
          rpcIgnored: false,
          evidenceWriteSuccess: false,
          failureStage: "reaction_rpc",
          databaseErrorCode: error?.code,
        }));
        throw new Error("Unable to process Telegram reaction update");
      }

      const outcome = data as { success?: boolean; ignored?: boolean; duplicate?: boolean; verified?: boolean };
      const rpcIgnored = outcome.ignored === true || outcome.duplicate === true;
      const evidenceWriteSuccess = outcome.success === true && !rpcIgnored;
      const evidenceVerified = typeof outcome.verified === "boolean"
        ? outcome.verified
        : null;
      console.info("telegram_reaction_event_result", buildTelegramReactionDiagnostics({
        eventType: "message_reaction",
        updateId: reactionUpdate.update_id,
        chatId: reaction.chat.id,
        messageId: reaction.message_id,
        targetMatch,
        profileMatch,
        reactionPresent,
        requiredEmoji,
        rpcSuccess: true,
        rpcIgnored,
        evidenceWriteSuccess,
        evidenceVerified,
      }));
      res.json({ ok: true });
      return;
    }

    if (update.callback_query) {
      const callback = update.callback_query;
      await answerTelegramCallback(callback.id);
      if (
        isPrivateCallback(callback) &&
        await restrictTelegramEarningAds(
          callback.from.id,
          callback.message!.chat.id,
          { callbackData: callback.data },
        )
      ) {
        res.json({ ok: true });
        return;
      }
      if (
        callback.data?.startsWith("wallet_deposit_") &&
        callback.message &&
        isPrivateCallback(callback)
      ) {
        await sendTelegramWalletDepositCallback(
          callback.message.chat.id,
          callback.from.id,
          callback.data,
        );
        res.json({ ok: true });
        return;
      }
      if (
        callback.data === "wallet_ton_connect_cancel" &&
        callback.message &&
        isPrivateCallback(callback)
      ) {
        await handleTelegramTonConnectDepositCallback(
          callback.message.chat.id,
          callback.from.id,
          callback.data,
        );
        res.json({ ok: true });
        return;
      }
      if (
        callback.data?.startsWith("wallet_crypto_") &&
        callback.message &&
        isPrivateCallback(callback)
      ) {
        await handleTelegramCryptoDepositCallback(
          callback.message.chat.id,
          callback.from.id,
          callback.data,
        );
        res.json({ ok: true });
        return;
      }
      if (
        callback.data?.startsWith("wallet_faucetpay_") &&
        callback.message &&
        isPrivateCallback(callback)
      ) {
        await handleTelegramFaucetPayDepositCallback(
          callback.message.chat.id,
          callback.from.id,
          callback.data,
        );
        res.json({ ok: true });
        return;
      }
      if (
        callback.data?.startsWith("wallet_stars_") &&
        callback.message &&
        isPrivateCallback(callback)
      ) {
        await handleTelegramStarsDepositCallback(
          callback.message.chat.id,
          callback.from.id,
          callback.data,
        );
        res.json({ ok: true });
        return;
      }
      if (await handleTelegramPostAdCallback(callback)) {
        res.json({ ok: true });
        return;
      }
      if (await handleTelegramPostAdWizardCallback(callback)) {
        res.json({ ok: true });
        return;
      }
      if (await handleTelegramTaskCallback(callback)) {
        res.json({ ok: true });
        return;
      }
      if (await handleTelegramAdvertiserCampaignCallback(callback)) {
        res.json({ ok: true });
        return;
      }
      if (await handleTelegramAdvertiserWizardCallback(callback, requestId)) {
        res.json({ ok: true });
        return;
      }
      const message = callback.message;
      if (callback.data === "balance_refresh" && message && isPrivateCallback(callback)) {
        await showBalance(message.chat.id, callback.from.id, message.message_id);
      }
      if (message && isPrivateCallback(callback) && ["referral_refresh", "referral_dashboard", "referral_my", "referral_earnings"].includes(callback.data ?? "")) {
        const view = callback.data === "referral_my" ? "referrals" : callback.data === "referral_earnings" ? "earnings" : "dashboard";
        await showReferral(message.chat.id, callback.from.id, message.message_id, view);
      }
      res.json({ ok: true });
      return;
    }

    const message = update.message;
    if (!message || !isPrivateUserMessage(message)) {
      res.json({ ok: true });
      return;
    }

    const messageText = message.text?.trim();
    const botAdminCommand = messageText?.split(/\s+/)[0]?.toLowerCase().split("@")[0];
    if (botAdminCommand === "/botadmin") {
      const adminState = await telegramBotAdminState(message.from!.id);
      if (!adminState.modeEnabled) {
        await sendTelegramMessage(message.chat.id, "Bot Admin Mode is unavailable.", {
          replyMarkup: replyKeyboard,
        });
        res.json({ ok: true });
        return;
      }
      if (!adminState.testModeEnabled) {
        await sendTelegramMessage(
          message.chat.id,
          "Real Bot Admin campaigns are unavailable until platform-sponsored funding and verified settlement are connected.",
          { replyMarkup: replyKeyboard },
        );
        res.json({ ok: true });
        return;
      }
      if (messageText === "📊 Ads" && adminState.modeEnabled) {
        const adminMenu = telegramBotAdminMenu();
        await sendTelegramMessage(message.chat.id, adminMenu.text, {
          replyMarkup: adminMenu.replyMarkup,
        });
        res.json({ ok: true });
        return;
      }
      const adminMenu = telegramBotAdminMenu();
      await sendTelegramMessage(message.chat.id, adminMenu.text, {
        replyMarkup: adminMenu.replyMarkup,
      });
      res.json({ ok: true });
      return;
    }
    if (messageText && await handleTelegramFaucetPayDepositAmount(
      message.chat.id,
      message.from!.id,
      messageText,
    )) {
      res.json({ ok: true });
      return;
    }
    if (messageText && await handleTelegramStarsDepositAmount(
      message.chat.id,
      message.from!.id,
      messageText,
    )) {
      res.json({ ok: true });
      return;
    }
    if (messageText && await handleTelegramTonConnectDepositAmount(
      message.chat.id,
      message.from!.id,
      messageText,
    )) {
      res.json({ ok: true });
      return;
    }
    if (messageText && await handleTelegramCryptoDepositAmount(
      message.chat.id,
      message.from!.id,
      messageText,
    )) {
      res.json({ ok: true });
      return;
    }
    if (
      await restrictTelegramEarningAds(
        message.from!.id,
        message.chat.id,
        { messageText: messageText ?? "" },
      )
    ) {
      res.json({ ok: true });
      return;
    }
    if (messageText === "🏦 Wallet") {
      await showTelegramWallet(message.chat.id, message.from!.id);
      res.json({ ok: true });
      return;
    }
    if (messageText === "📥 Deposit") {
      await sendTelegramMessage(message.chat.id, telegramDepositPrompt, {
        replyMarkup: telegramDepositInlineKeyboard(),
      });
      res.json({ ok: true });
      return;
    }
    if (messageText === "📤 Withdraw") {
      await sendTelegramMessage(
        message.chat.id,
        "Withdrawals are not available in the Telegram wallet conversation yet.",
        { replyMarkup: telegramWalletReplyKeyboard },
      );
      res.json({ ok: true });
      return;
    }
    if (await handleTelegramPostAdWizardMessage(message, message.from!.id)) {
      res.json({ ok: true });
      return;
    }
    if (await handleTelegramForwardedBotProof(message, update.update_id ?? -1)) {
      res.json({ ok: true });
      return;
    }
    if (message.photo?.length && await handleTelegramTaskPhoto(message)) {
      res.json({ ok: true });
      return;
    }
    if (messageText) {
      try {
        if (await handleTelegramAdvertiserCampaignText(message.chat.id, message.from!.id, messageText)) {
          res.json({ ok: true });
          return;
        }
        if (await handleTelegramAdvertiserWizard(message.chat.id, message.from!.id, messageText, requestId)) {
          res.json({ ok: true });
          return;
        }
      } catch (error) {
        const diagnostic = await telegramCampaignDiagnostic(error, {
          stage: error instanceof TelegramCampaignDiagnosticError
            ? error.diagnostic.stage
            : errorStringProperty(error, "stage") ?? "telegram_advertiser_wizard",
          action: error instanceof TelegramCampaignDiagnosticError
            ? error.diagnostic.action
            : errorStringProperty(error, "action") ?? "telegram_advertiser_wizard",
          functionName: error instanceof TelegramCampaignDiagnosticError
            ? error.diagnostic.functionName
            : errorStringProperty(error, "functionName"),
          requestId,
        });
        logger.error(safeTelegramCampaignDiagnosticLog(diagnostic), "Telegram advertiser wizard failed");
        const showDetails = await isVerifiedTelegramAdministrator(message.from!.id);
        await sendTelegramMessage(
          message.chat.id,
          telegramCampaignFailureMessage(diagnostic, showDetails),
        );
        res.json({ ok: true });
        return;
      }
    }
    const postAdEntry = telegramPostAdEntryAction(messageText ?? "");
    if (postAdEntry === "browse") {
      if (message.chat.type !== "private") {
        await sendTelegramMessage(
          message.chat.id,
          "Open a private chat with the bot to browse sponsored posts.",
          { replyMarkup: replyKeyboard },
        );
        res.json({ ok: true });
        return;
      }
      await startTelegramPostAdBrowse(message.from!.id, message.chat.id);
      res.json({ ok: true });
      return;
    }
    if (postAdEntry === "wizard") {
      if (message.chat.type !== "private") {
        await sendTelegramMessage(
          message.chat.id,
          "Open a private chat with this bot to create a Post Ad campaign.",
          { replyMarkup: replyKeyboard },
        );
        res.json({ ok: true });
        return;
      }
      await handleTelegramPostAdWizardMessage(message, message.from!.id);
      res.json({ ok: true });
      return;
    }

    const advertiserMenu = messageText
      ? telegramAdvertiserMenu(messageText)
      : null;
    if (advertiserMenu) {
      await sendTelegramMessage(message.chat.id, advertiserMenu.text, {
        replyMarkup: advertiserMenu.replyMarkup,
      });
      res.json({ ok: true });
      return;
    }
    if (messageText === "💸 Start Earning") {
      await showTelegramEarningMenu(message.chat.id);
      res.json({ ok: true });
      return;
    }
    if (messageText === "📢 Join chats" || messageText === "🤖 Message Bot") {
      await startTelegramTaskCategory(
        message.from!.id,
        messageText === "📢 Join chats" ? "join_chat" : "message_bot",
        message.chat.id,
      );
      res.json({ ok: true });
      return;
    }
    if (messageText && await handleTelegramTaskText(message)) {
      res.json({ ok: true });
      return;
    }
    if (messageText === "🏠 Home") {
      await showTelegramHome(message.chat.id);
      res.json({ ok: true });
      return;
    }

    const command = message.text?.trim().split(/\s+/)[0]?.toLowerCase().split("@")[0];
    if (command === "/start") {
      const startUpdate = parseTelegramBotStartUpdate(update);
      if (startUpdate) {
        if (!supabase) throw new TelegramBotStartTrackingError("Supabase server configuration is unavailable.");
        const { data, error } = await supabase.rpc("record_telegram_bot_start", {
          p_update_id: startUpdate.updateId,
          p_telegram_id: startUpdate.telegramUserId,
          p_private_chat_id: startUpdate.privateChatId,
          p_started_at: new Date(startUpdate.startedAt * 1000).toISOString(),
        });
        if (error || !data || typeof data !== "object" || data.success !== true) {
          console.warn("telegram_bot_start_record_failed", { code: error?.code ?? null });
          throw new TelegramBotStartTrackingError("Unable to record Telegram bot start.");
        }
        if (data.duplicate !== true && data.profile_matched !== true) {
          console.info("telegram_bot_start_profile_not_linked", { update_id: startUpdate.updateId });
        }
      }
      await sendTelegramMessage(
        message.chat.id,
        "🎉 Welcome to FaucetX Rewards!\nA growing Ecosystem that provides a reliable source of side incomes\n\n" +
        "Earn FCX by mining, completing microtasks, and referring friends.\n\n" +
        "FCX is FaucetX's reward currency, which can be swapped to USDT, USDC, or TON(GRAM) (subject to platform rules) or Can be held for future listing to major exchanges.\n\n" +
        "💸 Send FCX instantly to other users with FaucetX Pay.\n\n" +
        "📈 Grow your balance, complete more tasks, and unlock more rewards every day.\n\n" +
        "💎 Earn FCX, complete tasks, mine rewards, invite friends, and explore new ways to earn.\n\n" +
        "Start your FaucetX journey today! 🎉",
        { replyMarkup: await startButtons() },
      );
      await showReplyKeyboard(message.chat.id);
    } else if (command === "/balance" || message.text?.trim() === "💰 Balance") {
      await showBalance(message.chat.id, message.from!.id);
      await showReplyKeyboard(message.chat.id);
    } else if (message.text?.trim() === "👥 Referral") {
      await showReferral(message.chat.id, message.from!.id);
      await showReplyKeyboard(message.chat.id);
    } else if (messageText && !messageText.startsWith("/")) {
      await sendTelegramMessage(
        message.chat.id,
        "Please choose an option from the menu below.",
        { replyMarkup: replyKeyboard },
      );
    }

    res.json({ ok: true });
  } catch (error) {
    if (error instanceof TelegramBotStartTrackingError) {
      res.status(503).json({ error: "Telegram bot start tracking is temporarily unavailable." });
      return;
    }
    if (update.message_reaction !== undefined) {
      const reactionUpdate = parseTelegramMessageReactionUpdate(update);
      console.warn("telegram_reaction_event", buildTelegramReactionDiagnostics({
        updateId: reactionUpdate?.update_id,
        chatId: reactionUpdate?.message_reaction.chat.id,
        messageId: reactionUpdate?.message_reaction.message_id,
        rpcSuccess: false,
        rpcIgnored: false,
        evidenceWriteSuccess: false,
        failureStage: "unexpected_processing",
      }));
      res.status(500).json({ error: "Telegram reaction update processing failed" });
      return;
    }
    console.error("Telegram webhook error: request processing failed");
    const callback = update.callback_query;
    if (
      callback?.message &&
      callback.message.chat.type === "private" &&
      callback.message.chat.id === callback.from.id
    ) {
      const taskCallback = callback.data?.startsWith("t:") === true;
      const postAdCallback = callback.data?.startsWith("pa:") === true;
      const advertiserCallback = callback.data?.startsWith("adw:") === true;
      const verifiedAdministrator = advertiserCallback
        ? await isVerifiedTelegramAdministrator(callback.from.id)
        : false;
      const diagnostic = advertiserCallback
        ? await telegramCampaignDiagnostic(error, {
          stage: error instanceof TelegramCampaignDiagnosticError
            ? error.diagnostic.stage
            : errorStringProperty(error, "stage") ?? "advertiser_callback",
          action: error instanceof TelegramCampaignDiagnosticError
            ? error.diagnostic.action
            : errorStringProperty(error, "action") ?? "telegram_advertiser_wizard_callback",
          functionName: error instanceof TelegramCampaignDiagnosticError
            ? error.diagnostic.functionName
            : errorStringProperty(error, "functionName"),
          requestId,
        })
        : null;
      if (diagnostic) logger.error(safeTelegramCampaignDiagnosticLog(diagnostic), "Telegram advertiser callback failed");
      await sendTelegramMessage(
        callback.message.chat.id,
        advertiserCallback && verifiedAdministrator && diagnostic
          ? telegramCampaignFailureMessage(diagnostic, true)
          : advertiserCallback
          ? "<b>⚠️ Campaign action unavailable</b>\n\n<i>We could not complete this campaign step. Use the latest prompt and try again.</i>"
          : taskCallback
          ? "Sorry, this task action could not be completed. Please try again."
          : postAdCallback
          ? "Sorry, this sponsored post action could not be completed. Please try again."
          : "Sorry, this request could not be completed. Please try again.",
        taskCallback || postAdCallback || advertiserCallback ? {} : { replyMarkup: await inlineButtons() },
      );
    } else if (update.message && isPrivateUserMessage(update.message)) {
      const messageText = update.message.text?.trim() ?? "";
      const taskInput = Boolean(update.message.photo?.length)
        || (Boolean(messageText) && !messageText.startsWith("/")
          && !["💰 Balance", "👥 Referral"].includes(messageText));
      await sendTelegramMessage(
        update.message.chat.id,
        taskInput
          ? "Sorry, this task action could not be completed. Please try again."
          : "Sorry, your balance is temporarily unavailable. Please try again.",
        taskInput ? {} : { replyMarkup: await inlineButtons() },
      );
    }
    // Telegram retries non-2xx webhook responses, which can duplicate the
    // error message and create a growing delivery backlog.
    res.json({ ok: true });
  }
});

export default router;

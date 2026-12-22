export type TelegramWalletProfile = {
  id: string;
  earned_balance: number | string | null;
  promotional_balance: number | string | null;
};

export type TelegramWalletReader = {
  findProfileByTelegramId(telegramId: number): Promise<TelegramWalletProfile | null>;
  readFcxUsdRate(): Promise<number | string | null>;
  readAdvertisingBalance(profileId: string): Promise<number | string | null>;
};

export type TelegramWalletOverview = {
  earnedBalance: number;
  promotionalBalance: number;
  advertisingBalanceUsd: number | null;
  fcxUsdRate: number;
  totalAssetsUsd: number | null;
};

const depositMethods = {
  wallet_deposit_crypto: "Crypto",
  wallet_deposit_faucetpay: "FaucetPay",
  wallet_deposit_card: "💳 Card",
  wallet_deposit_telegram_star: "⭐ Telegram Star",
  wallet_deposit_ton_connect: "💎 TON Connect",
} as const;

export type TelegramWalletDepositCallback = keyof typeof depositMethods;
export type TelegramWalletDepositAction =
  | "start_crypto_deposit"
  | "start_faucetpay_deposit"
  | "start_telegram_stars_deposit"
  | "start_ton_connect_deposit";

export const telegramWalletReplyKeyboard = {
  keyboard: [["📥 Deposit", "📤 Withdraw"], ["🏠 Home"]],
  resize_keyboard: true as const,
  is_persistent: true as const,
};

export const telegramDepositPrompt =
  "<b>📥 Fund Your Advertising Balance</b>\n\n" +
  "Add funds to your Advertising Balance to launch campaigns and promote your content across FaucetX Rewards.\n\n" +
  "<b>Important Notice:</b> Deposited advertising funds are reserved exclusively for advertising services within FaucetX Rewards and cannot be withdrawn as personal funds.\n\n" +
  "Choose your preferred payment method below to continue.";

export function telegramDepositInlineKeyboard() {
  return {
    inline_keyboard: (Object.entries(depositMethods) as [TelegramWalletDepositCallback, string][])
      .map(([callbackData, label]) => [{ text: label, callback_data: callbackData }]),
  };
}

export function parseTelegramWalletDepositCallback(
  callbackData: string | undefined,
): TelegramWalletDepositCallback | null {
  return callbackData && Object.hasOwn(depositMethods, callbackData)
    ? callbackData as TelegramWalletDepositCallback
    : null;
}

function amount(value: number | string | null, label: string): number {
  if (value === null || value === "") throw new Error(`Wallet ${label} is unavailable.`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Wallet ${label} is invalid.`);
  return parsed;
}

export async function loadTelegramWalletOverview(
  telegramId: number,
  reader: TelegramWalletReader,
): Promise<TelegramWalletOverview | null> {
  if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
    throw new Error("Telegram identity is invalid.");
  }
  const profile = await reader.findProfileByTelegramId(telegramId);
  if (!profile) return null;

  const [rateValue, advertisingValue] = await Promise.all([
    reader.readFcxUsdRate(),
    reader.readAdvertisingBalance(profile.id),
  ]);
  const earnedBalance = amount(profile.earned_balance, "earned balance");
  const promotionalBalance = amount(profile.promotional_balance, "promotional balance");
  const fcxUsdRate = amount(rateValue, "FCX conversion rate");
  if (fcxUsdRate === 0) throw new Error("Wallet FCX conversion rate must be greater than zero.");
  const advertisingBalanceUsd = advertisingValue === null
    ? null
    : amount(advertisingValue, "advertising balance");
  const earnedBalanceUsd = earnedBalance * fcxUsdRate;
  const promotionalBalanceUsd = promotionalBalance * fcxUsdRate;

  return {
    earnedBalance,
    promotionalBalance,
    advertisingBalanceUsd,
    fcxUsdRate,
    totalAssetsUsd: advertisingBalanceUsd === null
      ? null
      : earnedBalanceUsd + promotionalBalanceUsd + advertisingBalanceUsd,
  };
}

export function telegramWalletOverviewText(overview: TelegramWalletOverview | null): string {
  if (!overview) {
    return "👋 <b>Welcome to FaucetX</b>\n\nYour FaucetX account is not registered yet. Tap <b>🚀 Open FaucetX</b> to create your account.";
  }
  const formatFCX = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(value);
  const totalAssets = overview.totalAssetsUsd === null
    ? "Unavailable"
    : `$${overview.totalAssetsUsd.toFixed(2)} USD`;
  const advertisingBalance = overview.advertisingBalanceUsd === null
    ? "No advertiser account"
    : `$${overview.advertisingBalanceUsd.toFixed(2)} USD`;
  return "🏦 <b>YOUR FAUCETX WALLET</b>\n\n" +
    `💰 TOTAL ASSETS: <b>${totalAssets}</b>\n\n` +
    "🪙 <b>FCX BALANCES</b>\n\n" +
    `- Earned Balance: ${formatFCX(overview.earnedBalance)} FCX\n` +
    `- Promotional Balance: ${formatFCX(overview.promotionalBalance)} FCX\n\n` +
    "📢 <b>ADVERTISING BALANCE</b>\n\n" +
    `- Available Advertising Funds: ${advertisingBalance}`;
}

export async function telegramWalletDepositCallbackReply(
  telegramId: number,
  callbackData: string | undefined,
  reader: TelegramWalletReader,
): Promise<
  | { handled: false }
  | { handled: true; text: string }
  | { handled: true; action: TelegramWalletDepositAction }
> {
  if (!callbackData?.startsWith("wallet_deposit_")) return { handled: false };
  const method = parseTelegramWalletDepositCallback(callbackData);
  if (!method) return { handled: true, text: "This deposit option is unavailable. Please open Deposit again." };
  if (method === "wallet_deposit_crypto") {
    return { handled: true, action: "start_crypto_deposit" };
  }
  if (method === "wallet_deposit_faucetpay") {
    if (!await reader.findProfileByTelegramId(telegramId)) {
      return { handled: true, text: "Link your Telegram account to FaucetX before using deposit options." };
    }
    return { handled: true, action: "start_faucetpay_deposit" };
  }
  if (method === "wallet_deposit_telegram_star") {
    if (!await reader.findProfileByTelegramId(telegramId)) {
      return { handled: true, text: "Link your Telegram account to FaucetX before using deposit options." };
    }
    return { handled: true, action: "start_telegram_stars_deposit" };
  }
  if (method === "wallet_deposit_ton_connect") {
    if (!await reader.findProfileByTelegramId(telegramId)) {
      return { handled: true, text: "Link your Telegram account to FaucetX before using deposit options." };
    }
    return { handled: true, action: "start_ton_connect_deposit" };
  }
  if (!await reader.findProfileByTelegramId(telegramId)) {
    return { handled: true, text: "Link your Telegram account to FaucetX before using deposit options." };
  }
  const label = depositMethods[method];
  return {
    handled: true,
    text: `<b>📥 ${label} deposits</b>\n\n${label} deposits are being prepared and will be configured soon.`,
  };
}

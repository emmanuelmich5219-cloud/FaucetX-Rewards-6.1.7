export const telegramBotDepositSettingKeys = [
  "bot_crypto_enabled",
  "bot_crypto_min_deposit_usd",
  "bot_crypto_max_deposit_usd",
  "faucetpay_enabled",
  "faucetpay_merchant_username",
  "faucetpay_pricing_currency",
  "bot_faucetpay_min_deposit_usd",
  "bot_faucetpay_max_deposit_usd",
  "bot_card_min_deposit_usd",
  "telegram_stars_enabled",
  "telegram_stars_per_usd",
  "bot_telegram_stars_min_deposit_usd",
  "bot_telegram_stars_max_deposit_usd",
  "bot_ton_connect_min_deposit_usd",
] as const;

type BotDepositSettingKey = typeof telegramBotDepositSettingKeys[number];

export function validateTelegramBotDepositSettings(
  payload: Record<string, unknown>,
  current: Partial<Record<BotDepositSettingKey, unknown>>,
): string | null {
  const merged: Partial<Record<BotDepositSettingKey, unknown>> = { ...current, ...payload };
  for (const key of telegramBotDepositSettingKeys) {
    if (!(key in payload)) continue;
    const value = payload[key];
    if (key === "bot_crypto_enabled") {
      if (typeof value !== "boolean") return "bot_crypto_enabled must be a boolean";
      continue;
    }
    if (key === "faucetpay_enabled") {
      if (typeof value !== "boolean") return "faucetpay_enabled must be a boolean";
      continue;
    }
    if (key === "telegram_stars_enabled") {
      if (typeof value !== "boolean") return "telegram_stars_enabled must be a boolean";
      continue;
    }
    if (key === "telegram_stars_per_usd") {
      if (value === null && merged["telegram_stars_enabled"] !== true) continue;
      if (value === null) {
        return "Set a valid Telegram Stars conversion rate before enabling deposits";
      }
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value <= 0 ||
        value > 1_000_000 ||
        Number(value.toFixed(4)) !== value
      ) return "telegram_stars_per_usd must be greater than zero and at most 1,000,000 with no more than four decimal places";
      continue;
    }
    if (key === "faucetpay_merchant_username") {
      if (typeof value !== "string" ||
          (value.trim() !== "" && !/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(value.trim()))) {
        return "faucetpay_merchant_username must be a valid FaucetPay merchant username";
      }
      continue;
    }
    if (key === "faucetpay_pricing_currency") {
      if (value !== "USDT") return "FaucetPay pricing currency must be USDT";
      continue;
    }
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 10_000_000 ||
      Number(value.toFixed(2)) !== value
    ) {
      return `${key} must be a positive USD amount with at most two decimal places`;
    }
  }

  const minimum = merged["bot_crypto_min_deposit_usd"];
  const maximum = merged["bot_crypto_max_deposit_usd"];
  if (
    typeof minimum !== "number" ||
    typeof maximum !== "number" ||
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    maximum < minimum
  ) {
    return "Crypto maximum deposit must be greater than or equal to the Crypto minimum deposit";
  }
  const faucetPayMinimum = merged["bot_faucetpay_min_deposit_usd"];
  const faucetPayMaximum = merged["bot_faucetpay_max_deposit_usd"];
  if (
    typeof faucetPayMinimum !== "number" ||
    typeof faucetPayMaximum !== "number" ||
    !Number.isFinite(faucetPayMinimum) ||
    !Number.isFinite(faucetPayMaximum) ||
    faucetPayMaximum < faucetPayMinimum
  ) {
    return "FaucetPay maximum deposit must be greater than or equal to the FaucetPay minimum deposit";
  }
  const starsMinimum = merged["bot_telegram_stars_min_deposit_usd"];
  const starsMaximum = merged["bot_telegram_stars_max_deposit_usd"];
  if (
    typeof starsMinimum !== "number" ||
    typeof starsMaximum !== "number" ||
    !Number.isFinite(starsMinimum) ||
    !Number.isFinite(starsMaximum) ||
    starsMaximum < starsMinimum
  ) {
    return "Telegram Stars maximum deposit must be greater than or equal to its minimum deposit";
  }
  if (merged["telegram_stars_enabled"] === true) {
    const starsRate = merged["telegram_stars_per_usd"];
    if (typeof starsRate !== "number" || !Number.isFinite(starsRate) ||
        starsRate <= 0 || starsRate > 1_000_000) {
      return "Set a valid Telegram Stars conversion rate before enabling deposits";
    }
  }
  return null;
}

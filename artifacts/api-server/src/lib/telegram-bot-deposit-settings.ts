export const telegramBotDepositSettingKeys = [
  "bot_crypto_enabled",
  "bot_crypto_min_deposit_usd",
  "bot_crypto_max_deposit_usd",
  "bot_faucetpay_min_deposit_usd",
  "bot_card_min_deposit_usd",
  "bot_telegram_stars_min_deposit_usd",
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
  return null;
}

const DEPOSIT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONEY_PATTERN = /^\d{1,12}(?:\.\d{1,8})?$/;
const RATE_PATTERN = /^\d{1,8}(?:\.\d{1,8})?$/;
export const TELEGRAM_STARS_MAX_AMOUNT = 1_000_000_000_000;

function decimalParts(value: number | string, pattern: RegExp): {
  units: bigint;
  scale: bigint;
} {
  const text = typeof value === "number" && Number.isFinite(value)
    ? value.toString()
    : typeof value === "string" ? value.trim() : "";
  if (!pattern.test(text)) throw new Error("Telegram Stars amount is invalid.");
  const [whole = "", fraction = ""] = text.split(".");
  return {
    units: BigInt(`${whole}${fraction}`),
    scale: 10n ** BigInt(fraction.length),
  };
}

export function telegramStarsRequired(
  amountUsd: number | string,
  starsPerUsd: number | string,
): number {
  const amount = decimalParts(amountUsd, MONEY_PATTERN);
  const rate = decimalParts(starsPerUsd, RATE_PATTERN);
  if (amount.units <= 0n || rate.units <= 0n) {
    throw new Error("Telegram Stars amount and conversion rate must be positive.");
  }
  const numerator = amount.units * rate.units;
  const denominator = amount.scale * rate.scale;
  const stars = (numerator + denominator - 1n) / denominator;
  if (stars <= 0n || stars > BigInt(TELEGRAM_STARS_MAX_AMOUNT)) {
    throw new Error("Telegram Stars total is outside Telegram's supported payment range.");
  }
  return Number(stars);
}

export function parseTelegramStarsDepositAmount(
  input: string,
  minimum: number,
  maximum: number,
): number | null {
  if (
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    minimum <= 0 ||
    maximum < minimum
  ) return null;
  const value = input.trim();
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount < minimum || amount > maximum) {
    return null;
  }
  return amount;
}

export function telegramStarsDepositPageUrl(
  configuredMiniAppUrl: string,
  depositId: string,
): string {
  if (!DEPOSIT_ID_PATTERN.test(depositId)) {
    throw new Error("Telegram Stars deposit ID is invalid.");
  }
  const base = new URL(configuredMiniAppUrl);
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("Telegram Stars Mini App URL must use HTTPS.");
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  base.pathname = `${prefix}/ad-deposit/telegram-stars/${encodeURIComponent(depositId)}`;
  base.search = "";
  base.hash = "";
  return base.toString();
}

export function telegramStarsDepositAmountPrompt(minimum: number, maximum: number): string {
  return "💳 <b>Telegram Stars Deposit</b>\n\n" +
    "Enter the amount you want to deposit (USD).\n\n" +
    "Add funds to your FaucetX Advertising Balance.\n\n" +
    `Minimum deposit: <b>$${minimum.toFixed(2)}</b>\n` +
    `Maximum deposit: <b>$${maximum.toFixed(2)}</b>\n\n` +
    "<i>Example: 1, 5, 10, 20 or 50.</i>";
}

export function telegramStarsCancelKeyboard() {
  return {
    inline_keyboard: [[{ text: "Cancel", callback_data: "wallet_stars_cancel" }]],
  };
}

export function telegramStarsPendingKeyboard(depositId: string, miniAppUrl: string) {
  return {
    inline_keyboard: [[
      { text: "Continue", web_app: { url: telegramStarsDepositPageUrl(miniAppUrl, depositId) } },
      { text: "Start a New", callback_data: `wallet_stars_new:${depositId}` },
    ]],
  };
}

export function telegramStarsConfirmKeyboard(miniAppUrl: string, depositId: string) {
  return {
    inline_keyboard: [[{
      text: "✅ Confirm Deposit",
      web_app: { url: telegramStarsDepositPageUrl(miniAppUrl, depositId) },
    }]],
  };
}

export function telegramStarsCreatedMessage(amountUsd: number, reference: string): string {
  if (!/^\d{10}$/.test(reference)) {
    throw new Error("Telegram Stars deposit reference must contain exactly 10 digits.");
  }
  return "⭐ <b>Telegram Stars Deposit Created!</b>\n\n" +
    "Your deposit request has been created.\n\n" +
    `Deposit Reference: <code>${reference}</code>\n\n` +
    `Amount: <b>$${amountUsd.toFixed(2)} USD</b>\n\n` +
    "Please continue to the deposit page to review your payment and complete your deposit.";
}

export function telegramStarsPendingMessage(amountUsd: number, reference: string): string {
  return "⭐ <b>Pending Telegram Stars Deposit</b>\n\n" +
    `Deposit Reference: <code>${reference}</code>\n` +
    `Amount: <b>$${amountUsd.toFixed(2)} USD</b>\n\n` +
    "Continue to review your deposit, or start a new request. An existing Stars invoice remains payable; any verified payment will be reconciled to its saved amount.";
}

export function telegramStarsInvoiceRequest(input: {
  title: string;
  description: string;
  payload: string;
  starsAmount: number;
}) {
  if (
    !input.payload ||
    input.payload.length > 128 ||
    !Number.isSafeInteger(input.starsAmount) ||
    input.starsAmount < 1 ||
    input.starsAmount > TELEGRAM_STARS_MAX_AMOUNT
  ) throw new Error("Telegram Stars invoice details are invalid.");
  return {
    title: input.title.slice(0, 32),
    description: input.description.slice(0, 255),
    payload: input.payload,
    provider_token: "",
    currency: "XTR",
    prices: [{ label: "FaucetX Advertising Balance", amount: input.starsAmount }],
  };
}

export function telegramStarsPaymentMatches(
  input: {
    payload: unknown;
    telegramId: unknown;
    currency: unknown;
    totalAmount: unknown;
    chargeId: unknown;
  },
  expected: {
    payload: string;
    telegramId: number;
    starsAmount: number;
  },
): boolean {
  return input.payload === expected.payload &&
    input.telegramId === expected.telegramId &&
    input.currency === "XTR" &&
    input.totalAmount === expected.starsAmount &&
    typeof input.chargeId === "string" &&
    input.chargeId.trim().length > 0 &&
    input.chargeId.length <= 128;
}

import { parseTelegramCryptoDepositAmount } from "./telegram-crypto-deposit.ts";

const DEPOSIT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export { parseTelegramCryptoDepositAmount as parseTelegramFaucetPayDepositAmount };

export function telegramFaucetPayDepositPageUrl(
  configuredMiniAppUrl: string,
  depositId: string,
): string {
  if (!DEPOSIT_ID_PATTERN.test(depositId)) {
    throw new Error("FaucetPay deposit ID is invalid.");
  }
  const base = new URL(configuredMiniAppUrl);
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("FaucetPay Mini App URL must use HTTPS.");
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  base.pathname = `${prefix}/ad-deposit/faucetpay/${encodeURIComponent(depositId)}`;
  base.search = "";
  base.hash = "";
  return base.toString();
}

export function telegramFaucetPayAmountPrompt(minimum: number, maximum: number): string {
  return "💵 Enter the amount you want to deposit (USD):\n\n" +
    "Add funds to your FaucetX Advertising Balance.\n\n" +
    `Minimum FaucetPay deposit: <b>$${minimum.toFixed(2)}</b>\n` +
    `Maximum FaucetPay deposit: <b>$${maximum.toFixed(2)}</b>\n\n` +
    "<i>Example: 1, 5, 10, 20 or 50.</i>";
}

export function telegramFaucetPayCancelKeyboard() {
  return {
    inline_keyboard: [[{
      text: "Cancel",
      callback_data: "wallet_faucetpay_cancel",
    }]],
  };
}

export function telegramFaucetPayPendingKeyboard(
  depositId: string,
  configuredMiniAppUrl: string,
) {
  return {
    inline_keyboard: [[
      {
        text: "Continue",
        web_app: { url: telegramFaucetPayDepositPageUrl(configuredMiniAppUrl, depositId) },
      },
      { text: "Start a New", callback_data: `wallet_faucetpay_new:${depositId}` },
    ]],
  };
}

export function telegramFaucetPayConfirmKeyboard(
  configuredMiniAppUrl: string,
  depositId: string,
) {
  return {
    inline_keyboard: [[{
      text: "✅ Confirm Deposit",
      web_app: { url: telegramFaucetPayDepositPageUrl(configuredMiniAppUrl, depositId) },
    }]],
  };
}

export function telegramFaucetPayDepositMessage(
  amount: number,
  numericReference: string,
): string {
  if (!/^\d{8,10}$/.test(numericReference)) {
    throw new Error("FaucetPay numeric deposit reference is invalid.");
  }
  return "💳 <b>FaucetPay Deposit Created!</b>\n\n" +
    "Your deposit request has been created successfully.\n\n" +
    `💰 Amount: <b>$${amount.toFixed(2)} USD</b>\n` +
    `🔖 Deposit Reference: <code>${numericReference}</code>\n\n` +
    "Click the Confirm Deposit button below to continue.";
}

export function telegramFaucetPayPendingMessage(
  amount: number,
  numericReference: string,
): string {
  return "<b>You have a Pending FaucetPay Deposit</b>\n\n" +
    `💰 Amount: <b>$${amount.toFixed(2)} USD</b>\n` +
    `🔖 Deposit Reference: <code>${numericReference}</code>\n\n` +
    "Continue to review or edit the amount before confirming. " +
    "Start a New will expire this pending request locally; a valid late payment will still be reconciled.";
}

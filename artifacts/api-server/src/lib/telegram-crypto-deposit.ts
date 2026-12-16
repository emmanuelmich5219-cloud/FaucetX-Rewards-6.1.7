export function parseTelegramCryptoDepositAmount(
  input: string,
  minimum: number,
  maximum: number,
): number | null {
  const value = input.trim();
  if (!/^(?:\d{1,8})(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount < minimum ||
    amount > maximum
  ) return null;
  return amount;
}

export function telegramCryptoPendingKeyboard(depositId: string) {
  return {
    inline_keyboard: [[
      { text: "Continue", callback_data: `wallet_crypto_continue:${depositId}` },
      { text: "Start a New", callback_data: `wallet_crypto_new:${depositId}` },
    ]],
  };
}

export function telegramCryptoCancelKeyboard() {
  return {
    inline_keyboard: [[
      { text: "Cancel", callback_data: "wallet_crypto_cancel" },
    ]],
  };
}

export function telegramCryptoInvoiceKeyboard(configuredMiniAppUrl: string, depositId: string) {
  const base = new URL(configuredMiniAppUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  base.pathname = `${prefix}/ad-deposit/crypto-deposit/${encodeURIComponent(depositId)}`;
  base.search = "";
  base.hash = "";
  return {
    inline_keyboard: [[{
      text: "✅ Confirm Deposit",
      web_app: { url: base.toString() },
    }]],
  };
}

export function telegramCryptoInvoiceMessage(depositId: string): string {
  return "💳 <b>Deposit Invoice Created!</b>\n\n" +
    "<i>Please complete your payment using the Confirm Deposit button below.</i>\n\n" +
    `Order ID: <code>${depositId}</code>`;
}

export function telegramCryptoPendingMessage(depositId: string): string {
  return "<b>You have a Pending Deposit Order</b>\n\n" +
    `Order ID: <code>${depositId}</code>\n\n` +
    "<i>Click Continue to resume your saved deposit progress or Start a New to refresh.</i>";
}

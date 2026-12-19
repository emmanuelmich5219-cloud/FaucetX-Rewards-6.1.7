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

export function telegramCryptoDepositPageUrl(configuredMiniAppUrl: string, depositId: string): string {
  const base = new URL(configuredMiniAppUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  base.pathname = `${prefix}/ad-deposit/crypto-deposit/${encodeURIComponent(depositId)}`;
  base.search = "";
  base.hash = "";
  return base.toString();
}

export function telegramCryptoPendingKeyboard(depositId: string, configuredMiniAppUrl: string) {
  return {
    inline_keyboard: [[
      { text: "Continue", web_app: { url: telegramCryptoDepositPageUrl(configuredMiniAppUrl, depositId) } },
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
  return {
    inline_keyboard: [[{
      text: "✅ Confirm Deposit",
      web_app: { url: telegramCryptoDepositPageUrl(configuredMiniAppUrl, depositId) },
    }]],
  };
}

export function telegramCryptoInvoiceMessage(depositId: string, numericReference = depositId): string {
  return "💳 <b>Deposit Invoice Created!</b>\n\n" +
    "<i>Please complete your payment using the Confirm Deposit button below.</i>\n\n" +
    `Deposit Reference: <code>${numericReference}</code>`;
}

export function telegramCryptoPendingMessage(
  depositId: string,
  numericReference = depositId,
  hasInvoice = true,
): string {
  return "<b>You have a Pending Deposit Order</b>\n\n" +
    `Deposit Reference: <code>${numericReference}</code>\n\n` +
    (hasInvoice
      ? "Your previous NOWPayments deposit invoice is still available.\n\n" +
        "<i>Click Continue to resume your existing payment, or Start a New only when the previous payment attempt is no longer eligible.</i>"
      : "<i>Click Continue to resume this deposit order, or Start a New to refresh it.</i>");
}

export function telegramCryptoStaleMessage(depositId: string, numericReference = depositId): string {
  return "<b>Previous Deposit Invoice Expired for FaucetX Resumption</b>\n\n" +
    "<i>Your previous deposit attempt has reached its 72-hour payment window and can no longer be resumed through FaucetX. Do not pay through the old checkout page.</i>\n\n" +
    `Deposit Reference: <code>${numericReference}</code>\n\n` +
    "You can now start a new deposit.";
}

export function telegramCryptoStaleKeyboard(depositId: string) {
  return {
    inline_keyboard: [[{
      text: "Start a New Deposit",
      callback_data: `wallet_crypto_new:${depositId}`,
    }]],
  };
}

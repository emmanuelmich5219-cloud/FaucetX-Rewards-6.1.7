const DEPOSIT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function telegramTonConnectDepositPageUrl(
  configuredMiniAppUrl: string,
  depositId: string,
): string {
  if (!DEPOSIT_ID_PATTERN.test(depositId)) {
    throw new Error("TON Connect deposit ID is invalid.");
  }
  const base = new URL(configuredMiniAppUrl);
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("TON Connect Mini App URL must use HTTPS.");
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  base.pathname = `${prefix}/ad-deposit/ton-connect/${encodeURIComponent(depositId)}`;
  base.search = "";
  base.hash = "";
  return base.toString();
}

export function telegramTonConnectDepositMessage(
  amountUsd: number,
  reference: string,
): string {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0 || !/^\d{10}$/.test(reference)) {
    throw new Error("TON Connect deposit details are invalid.");
  }
  return "💎 <b>TON Connect Deposit</b>\n\n" +
    "Choose your preferred payment asset:\n\n" +
    "• USDT (TON Network)\n" +
    "• TON Coin\n\n" +
    "Both payment options credit your FaucetX Advertising Balance.\n\n" +
    `Deposit Reference: <code>${reference}</code>\n` +
    `Deposit Amount: <b>$${amountUsd.toFixed(2)} USD</b>\n\n` +
    "Continue to the TON Connect deposit Mini App to choose an asset and prepare a verified payment.";
}

export function telegramTonConnectDepositKeyboard(
  configuredMiniAppUrl: string,
  depositId: string,
) {
  return {
    inline_keyboard: [[{
      text: "💎 Continue to TON Deposit",
      web_app: { url: telegramTonConnectDepositPageUrl(configuredMiniAppUrl, depositId) },
    }]],
  };
}

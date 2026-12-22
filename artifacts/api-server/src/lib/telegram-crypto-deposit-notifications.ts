import { getAdminClient } from "./supabaseAdmin.js";
import { sendTelegramCampaignMessage } from "./telegram-bot.js";
import { cryptoUnitsToDecimal } from "./ton-connect-deposit.js";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function notificationMessage(payload: JsonRecord, depositId: string): string {
  const amount = Number(payload["amount_usd"]);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Deposit notification amount is invalid");
  const hash = typeof payload["payin_hash"] === "string" && payload["payin_hash"].trim()
    ? `\nPayment Hash: <code>${escapeHtml(payload["payin_hash"])}</code>`
    : "";
  const reference = typeof payload["numeric_reference"] === "string"
    ? payload["numeric_reference"]
    : depositId;
  if (payload["payment_provider"] === "ton_connect") {
    const asset = payload["asset"] === "usdt_ton" ? "USDT" : payload["asset"] === "ton" ? "TON" : null;
    const decimals = Number(payload["crypto_decimals"]);
    const cryptoAmountUnits = payload["crypto_amount_units"];
    const transactionId = typeof payload["transaction_id"] === "string"
      ? payload["transaction_id"]
      : null;
    if (
      !asset ||
      typeof cryptoAmountUnits !== "string" && typeof cryptoAmountUnits !== "number" ||
      !/^\d+$/.test(String(cryptoAmountUnits)) ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 9 ||
      !transactionId
    ) throw new Error("TON Connect notification payment details are invalid");
    const amountText = cryptoUnitsToDecimal(String(cryptoAmountUnits), decimals);
    return "✅ <b>Deposit Received!</b>\n\n" +
      "Your TON Connect deposit has been successfully verified.\n\n" +
      "Payment Method: TON Connect\n" +
      `Asset: ${asset}\n` +
      `Amount Received: <b>${amountText} ${asset}</b>\n` +
      `USD Value Credited: <b>$${amount.toFixed(2)}</b>\n` +
      `Deposit Reference: <code>${escapeHtml(reference)}</code>\n` +
      `Transaction: <code>${escapeHtml(transactionId)}</code>\n\n` +
      "Your FaucetX Advertising Balance has been credited.\n\n" +
      "You can now create and manage your advertising campaigns.";
  }
  if (payload["payment_provider"] === "faucetpay") {
    return "✅ <b>We've received your FaucetPay deposit!</b>\n\n" +
      `💰 $${amount.toFixed(2)} USD has been credited to your Advertising Balance.\n\n` +
      `🔖 Deposit Reference: <code>${escapeHtml(reference)}</code>\n\n` +
      "You can now use this balance to create your advertising campaigns.";
  }
  if (payload["payment_provider"] === "telegram_stars") {
    const starsAmount = Number(payload["stars_amount"]);
    if (!Number.isSafeInteger(starsAmount) || starsAmount < 1) {
      throw new Error("Telegram Stars notification amount is invalid");
    }
    return "✅ <b>We've received your Telegram Stars deposit!</b>\n\n" +
      `$${amount.toFixed(2)} USD has been credited to your advertising balance.\n\n` +
      `Deposit Reference: <code>${escapeHtml(reference)}</code>\n\n` +
      `Telegram Stars Paid: <b>${starsAmount}</b>\n\n` +
      "You can now use this balance to create your advertising campaigns.";
  }
  return "✅ <b>We've received your deposit.</b>\n\n" +
    `<b>$${amount.toFixed(2)} USD</b> has been credited to your advertising balance.\n\n` +
    `Deposit Reference: <code>${escapeHtml(reference)}</code>${hash}\n\n` +
    "You can now use this balance to create your advertising campaigns.";
}

export async function processTelegramCryptoDepositNotifications(): Promise<{
  claimed: number;
  delivered: number;
  retrying: number;
}> {
  const admin = getAdminClient();
  const { data, error } = await admin.rpc("claim_telegram_crypto_deposit_notifications", {
    p_limit: 10,
  });
  if (error || !Array.isArray(data)) {
    throw new Error(error?.message ?? "Could not claim Telegram deposit notifications");
  }

  let delivered = 0;
  let retrying = 0;
  for (const raw of data) {
    if (
      !isRecord(raw) ||
      typeof raw.notification_id !== "string" ||
      typeof raw.deposit_id !== "string" ||
      (typeof raw.telegram_id !== "number" && typeof raw.telegram_id !== "string") ||
      !isRecord(raw.payload)
    ) {
      throw new Error("Claimed Telegram deposit notification has an invalid shape");
    }

    let deliveryError: string | null = null;
    try {
      await sendTelegramCampaignMessage(
        raw.telegram_id,
        notificationMessage(raw.payload, raw.deposit_id),
      );
    } catch (error) {
      deliveryError = error instanceof Error ? error.message.slice(0, 1000) : "Telegram delivery failed";
    }

    const sent = deliveryError === null;
    const { error: completionError } = await admin.rpc(
      "complete_telegram_crypto_deposit_notification",
      {
        p_notification_id: raw.notification_id,
        p_delivered: sent,
        p_error: deliveryError,
      },
    );
    if (completionError) {
      throw new Error(completionError.message);
    }
    if (sent) delivered += 1;
    else retrying += 1;
  }
  return { claimed: data.length, delivered, retrying };
}

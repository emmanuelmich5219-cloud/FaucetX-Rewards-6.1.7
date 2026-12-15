import { getAdminClient } from "./supabaseAdmin.js";
import { sendTelegramCampaignMessage } from "./telegram-bot.js";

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
  const currency = typeof payload["pay_currency"] === "string"
    ? escapeHtml(payload["pay_currency"].toUpperCase())
    : "Cryptocurrency";
  const hash = typeof payload["payin_hash"] === "string" && payload["payin_hash"].trim()
    ? `\n- Payment Hash: <code>${escapeHtml(payload["payin_hash"])}</code>`
    : "";
  return "✅ <b>We've Received Your Deposit!</b>\n\n" +
    `Your advertising deposit of <b>$${amount.toFixed(2)} USD</b> has been successfully credited to your FaucetX Advertising Balance.\n\n` +
    "<b>Deposit Details</b>\n\n" +
    `- Order ID: <code>${escapeHtml(depositId)}</code>\n` +
    `- Amount Credited: <b>$${amount.toFixed(2)} USD</b>\n` +
    "- Payment Method: Crypto\n" +
    `- Payment Currency: ${currency}${hash}\n` +
    "- Status: <b>Successful</b>\n\n" +
    "You can now use this balance to fund your advertising campaigns on FaucetX Rewards.";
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

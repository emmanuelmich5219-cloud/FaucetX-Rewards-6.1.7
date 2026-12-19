import type { SupabaseClient } from "@supabase/supabase-js";
import { nowPaymentsPaymentMatchesDeposit } from "./nowpayments.js";

export const TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS = 72 * 60 * 60 * 1000;

export type TelegramCryptoDepositRecoveryState =
  | "eligible"
  | "stale"
  | "terminal"
  | "processing"
  | "status_unavailable";

export type TelegramCryptoDepositRecoveryRecord = {
  id: string;
  amount_usd: number | string;
  status: string;
  nowpayments_id: string | null;
  nowpayments_invoice_id: string | null;
  payment_url: string | null;
  numeric_order_reference: string | null;
  created_at: string;
  metadata: unknown;
};

type JsonRecord = Record<string, unknown>;
const PROCESSING_PROVIDER_STATUSES = [
  "finished",
  "sending",
  "confirmed",
  "confirming",
  "partially_paid",
];
const TERMINAL_PROVIDER_STATUSES = ["failed", "expired", "refunded"];

export function summarizeTelegramCryptoProviderStatuses(statuses: Array<string | null>): string | null {
  const processingStatus = PROCESSING_PROVIDER_STATUSES.find((status) => statuses.includes(status));
  if (processingStatus) return processingStatus;
  if (statuses.some((status) => status === null ||
    (status !== "waiting" && !TERMINAL_PROVIDER_STATUSES.includes(status)))) return null;
  if (statuses.includes("waiting")) return "waiting";
  return TERMINAL_PROVIDER_STATUSES.find((status) => statuses.includes(status)) ?? null;
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function telegramCryptoDepositInvoiceCreatedAt(
  deposit: Pick<TelegramCryptoDepositRecoveryRecord, "created_at" | "metadata">,
): number {
  const metadata = isRecord(deposit.metadata) ? deposit.metadata : {};
  const createdAt = metadata["nowpayments_invoice_created_at"] ?? deposit.created_at;
  const parsed = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Date.parse(deposit.created_at);
}

export function telegramCryptoDepositRecoveryState(input: {
  depositStatus: string;
  invoiceCreatedAt: number;
  providerStatus: string | null;
  hasInvoice?: boolean;
  hasPaymentId?: boolean;
  now?: number;
}): TelegramCryptoDepositRecoveryState {
  if (["confirming", "confirmed", "partially_paid", "sending", "finished"].includes(input.providerStatus ?? "")) {
    return "processing";
  }
  const knownProviderStatuses = [
    "waiting",
    "confirming",
    "confirmed",
    "partially_paid",
    "sending",
    "finished",
    "failed",
    "expired",
    "refunded",
  ];
  if (input.providerStatus !== null && !knownProviderStatuses.includes(input.providerStatus)) {
    return "status_unavailable";
  }
  const now = input.now ?? Date.now();
  if (
    input.depositStatus === "pending" &&
    input.providerStatus === null &&
    input.hasInvoice === true &&
    input.hasPaymentId !== true
  ) {
    return Number.isFinite(input.invoiceCreatedAt) &&
        now - input.invoiceCreatedAt >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
      ? "status_unavailable"
      : "eligible";
  }
  if (input.depositStatus !== "pending" || ["failed", "expired", "refunded"].includes(input.providerStatus ?? "")) {
    return "terminal";
  }
  if (input.providerStatus !== "waiting") {
    return "status_unavailable";
  }
  return Number.isFinite(input.invoiceCreatedAt) &&
      now - input.invoiceCreatedAt >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
    ? "stale"
    : "eligible";
}

export async function reconcileTelegramCryptoDeposit(
  admin: SupabaseClient,
  userId: string,
  deposit: TelegramCryptoDepositRecoveryRecord,
  apiKey: string,
  now = Date.now(),
): Promise<{ state: TelegramCryptoDepositRecoveryState; providerStatus: string | null }> {
  const metadata = isRecord(deposit.metadata) ? deposit.metadata : {};
  if (deposit.status !== "pending" &&
      !(["expired", "failed"].includes(deposit.status) && Boolean(deposit.nowpayments_id))) {
    return { state: "terminal", providerStatus: typeof metadata["payment_status"] === "string" ? metadata["payment_status"] : null };
  }
  if (!deposit.nowpayments_id) {
    const storedStatus = typeof metadata["payment_status"] === "string"
      ? metadata["payment_status"]
      : null;
    const state = telegramCryptoDepositRecoveryState({
      depositStatus: deposit.status,
      invoiceCreatedAt: telegramCryptoDepositInvoiceCreatedAt(deposit),
      providerStatus: storedStatus,
      hasInvoice: Boolean(deposit.payment_url && deposit.nowpayments_invoice_id),
      hasPaymentId: Boolean(deposit.nowpayments_id),
      now,
    });
    const invoiceAge = now - telegramCryptoDepositInvoiceCreatedAt(deposit);
    if (
      state === "status_unavailable" &&
      storedStatus === null &&
      deposit.payment_url &&
      deposit.nowpayments_invoice_id &&
      invoiceAge >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
    ) {
      const { data: staleResult, error: staleError } = await admin.rpc(
        "mark_telegram_crypto_deposit_stale",
        {
          p_user_id: userId,
          p_deposit_id: deposit.id,
          p_provider_status: null,
        },
      );
      if (staleError || !isRecord(staleResult)) {
        throw Object.assign(new Error("Could not safely reconcile the 72-hour payment attempt. Please retry."), { status: 503 });
      }
      return {
        state: staleResult["success"] === true && staleResult["code"] === "stale"
          ? "stale"
          : "status_unavailable",
        providerStatus: storedStatus,
      };
    }
    return {
      state: state === "stale" ? "status_unavailable" : state,
      providerStatus: storedStatus,
    };
  }

  const savedPaymentIds = Array.isArray(metadata["nowpayments_payment_ids"])
    ? metadata["nowpayments_payment_ids"].filter((id): id is string => typeof id === "string")
    : [];
  const paymentIds = [...new Set([deposit.nowpayments_id, ...savedPaymentIds])];
  if (paymentIds.length > 10) {
    return { state: "status_unavailable", providerStatus: null };
  }
  const payments = await Promise.all(paymentIds.map(async (paymentId) => {
    const response = await fetch(
      `https://api.nowpayments.io/v1/payment/${encodeURIComponent(paymentId)}`,
      {
        headers: { "x-api-key": apiKey },
        signal: AbortSignal.timeout(10_000),
      },
    );
    const providerData: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(providerData)) {
      throw Object.assign(new Error("Could not refresh NOWPayments status. Please retry without starting a new deposit."), { status: 503 });
    }
    if (!nowPaymentsPaymentMatchesDeposit(providerData, providerData, {
      paymentId,
      orderId: deposit.id,
      amountUsd: deposit.amount_usd,
      invoiceId: deposit.nowpayments_invoice_id,
    })) {
      throw Object.assign(new Error("NOWPayments status does not match this deposit. Contact support before trying again."), { status: 409 });
    }
    return {
      paymentId,
      providerData,
      status: typeof providerData["payment_status"] === "string"
        ? providerData["payment_status"]
        : null,
    };
  }));
  const statusByPaymentId = Object.fromEntries(payments.map(({ paymentId, status }) => [paymentId, status]));
  const providerStatus = summarizeTelegramCryptoProviderStatuses(
    payments.map((payment) => payment.status),
  );
  const providerData = payments[0]?.providerData ?? {};
  const checkedAt = new Date(now).toISOString();
  const preservedMetadata = Object.fromEntries(
    [
      "telegram_bot_deposit",
      "telegram_id",
      "source",
      "nowpayments_invoice_created_at",
      "nowpayments_expected_amount_usd",
      "nowpayments_expected_currency",
      "nowpayments_payment_ids",
      "nowpayments_payment_statuses",
      "faucetx_recovery_state",
      "faucetx_recovery_stale_at",
      "faucetx_recovery_reason",
      "faucetx_supersedes_deposit_id",
      "faucetx_reconciliation_required",
    ].flatMap((key) => key in metadata ? [[key, metadata[key]]] : []),
  );
  const nextMetadata = {
    ...metadata,
    ...providerData,
    ...preservedMetadata,
    payment_status: providerStatus,
    nowpayments_invoice_id: deposit.nowpayments_invoice_id,
    nowpayments_payment_ids: paymentIds,
    nowpayments_payment_statuses: statusByPaymentId,
    nowpayments_status_checked_at: checkedAt,
  };
  const nextOrderStatus = deposit.status === "pending"
    ? providerStatus === "expired" || providerStatus === "failed" || providerStatus === "refunded"
      ? providerStatus
      : "pending"
    : deposit.status;
  const { error: updateError } = await admin
    .from("advertiser_deposits")
    .update({
      status: nextOrderStatus,
      nowpayments_id: deposit.nowpayments_id,
      pay_currency: typeof providerData["pay_currency"] === "string"
        ? providerData["pay_currency"]
        : undefined,
      metadata: nextMetadata,
    })
    .eq("id", deposit.id)
    .in("status", ["pending", "expired", "failed"]);
  if (updateError) {
    throw Object.assign(new Error("Could not save NOWPayments status. Please retry."), { status: 503 });
  }

  const state = telegramCryptoDepositRecoveryState({
    depositStatus: deposit.status,
    invoiceCreatedAt: telegramCryptoDepositInvoiceCreatedAt(deposit),
    providerStatus,
    now,
  });
  if (state !== "stale") return { state, providerStatus };

  const { data: staleResult, error: staleError } = await admin.rpc(
    "mark_telegram_crypto_deposit_stale",
    {
      p_user_id: userId,
      p_deposit_id: deposit.id,
      p_provider_status: providerStatus,
    },
  );
  if (staleError || !isRecord(staleResult)) {
    throw Object.assign(new Error("Could not safely reconcile the 72-hour payment attempt. Please retry."), { status: 503 });
  }
  return {
    state: staleResult["success"] === true && staleResult["code"] === "stale"
      ? "stale"
      : "processing",
    providerStatus,
  };
}

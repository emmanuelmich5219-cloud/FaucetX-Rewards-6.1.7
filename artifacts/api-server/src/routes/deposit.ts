import { Router, type IRouter, type Request, type Response } from "express";
import { getAdminClient, verifyToken } from "../lib/supabaseAdmin.js";
import { logger } from "../lib/logger.js";
import QRCode from "qrcode";
import {
  isFinalSuccessfulNowPaymentsStatus,
  isNowPaymentsPaymentId,
  nowPaymentsPaymentMatchesDeposit,
  sameUsdAmount,
  verifyNowPaymentsIpnSignature,
} from "../lib/nowpayments.js";
import { processTelegramCryptoDepositNotifications } from "../lib/telegram-crypto-deposit-notifications.js";

const router: IRouter = Router();

const NOWPAYMENTS_API = "https://api.nowpayments.io/v1";
const DEPOSIT_ADDRESS_LOCK_MS = 15 * 60 * 1000;

function handleError(res: Response, err: unknown, status = 500) {
  const e = err as { status?: number; message?: string };
  const code = e.status ?? status;
  logger.error({ code, message: e.message }, "Deposit route error");
  res.status(code).json({ error: e.message ?? "Internal server error" });
}

async function getNowPaymentsKey(): Promise<string> {
  const key = process.env["NOWPAYMENTS_API_KEY"];
  if (!key) throw Object.assign(new Error("NOWPayments not configured"), { status: 503 });
  return key;
}

/** Fetches the minimum payable amount (in USD) for a given pay currency.
 *  Uses NOWPayments /v1/min-amount endpoint.
 *  Returns null if the check cannot be performed (non-fatal). */
async function getMinAmountUsd(payCurrency: string, apiKey: string): Promise<number | null> {
  try {
    const res = await fetch(
      `${NOWPAYMENTS_API}/min-amount?currency_from=${payCurrency.toLowerCase()}&currency_to=usd&fiat_equivalent=usd`,
      { headers: { "x-api-key": apiKey } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    // Response: { currency_from, min_amount, fiat_equivalent }
    const fiat = data.fiat_equivalent as number | null;
    if (fiat && fiat > 0) return fiat;
    return null;
  } catch {
    return null;
  }
}

async function getMinDepositUsd(): Promise<number> {
  const admin = getAdminClient();
  const { data } = await admin
    .from("platform_settings")
    .select("min_deposit_usd")
    .eq("id", 1)
    .maybeSingle();
  return Number((data as any)?.min_deposit_usd ?? 5);
}

// ─── POST /api/advertiser/deposit ────────────────────────────────────────────

router.post("/advertiser/deposit", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    const admin = getAdminClient();

    const { amount, paymentMethod = "crypto", payCurrency = "usdt" } = req.body as {
      amount: number;
      paymentMethod?: string;
      payCurrency?: string;
    };
    if (paymentMethod === "card") {
      res.status(400).json({ error: "Card payments are not available for advertising deposits." });
      return;
    }
    const normalizedPaymentMethod = "crypto";

    if (!Number.isFinite(amount) || amount < 1) {
      res.status(400).json({ error: "Minimum deposit is $1" });
      return;
    }

    const minDeposit = await getMinDepositUsd();
    if (amount < minDeposit) {
      res.status(400).json({ error: `Minimum deposit is $${minDeposit}` });
      return;
    }

    // Fetch advertiser
    const { data: advertiser, error: advErr } = await admin
      .from("advertisers")
      .select("id, status")
      .eq("user_id", user.id)
      .maybeSingle();
    if (advErr) throw advErr;
    if (!advertiser) {
      res.status(404).json({ error: "Advertiser account not found" });
      return;
    }
    if ((advertiser as any).status === "suspended") {
      res.status(403).json({ error: "Advertiser account suspended. Contact support." });
      return;
    }
    if ((advertiser as any).status !== "active") {
      res.status(403).json({ error: "Advertiser account pending approval. Contact support to activate." });
      return;
    }

    if (normalizedPaymentMethod === "crypto") {
      const { data: recentDeposit, error: recentDepositError } = await admin
        .from("advertiser_deposits")
        .select("id, amount_usd, pay_currency, pay_address, status, metadata, created_at")
        .eq("advertiser_id", (advertiser as any).id)
        .eq("payment_method", "crypto")
        .not("pay_address", "is", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (recentDepositError) throw recentDepositError;

      if (recentDeposit) {
        const recent = recentDeposit as any;
        const metadata = (recent.metadata ?? {}) as Record<string, unknown>;
        const createdAtMs = Date.parse(recent.created_at);
        const storedLockExpiry = Date.parse(String(metadata.lock_expires_at ?? ""));
        const lockExpiresAtMs = Number.isFinite(storedLockExpiry)
          ? storedLockExpiry
          : createdAtMs + DEPOSIT_ADDRESS_LOCK_MS;

        if (lockExpiresAtMs > Date.now()) {
          const retryAfterSeconds = Math.ceil((lockExpiresAtMs - Date.now()) / 1000);
          res.status(429).json({
            success: false,
            locked: true,
            error: `Your current deposit address is locked for another ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
            retry_after_seconds: retryAfterSeconds,
            lock_expires_at: new Date(lockExpiresAtMs).toISOString(),
            deposit_id: recent.id,
            amount_usd: recent.amount_usd,
            payment_method: "crypto",
            pay_address: recent.pay_address,
            pay_amount: metadata.pay_amount ?? null,
            pay_currency: recent.pay_currency,
            qr_code: metadata.qr_code ?? null,
            status: recent.status,
          });
          return;
        }
      }
    }

    // Create deposit record
    const { data: deposit, error: depErr } = await admin
      .from("advertiser_deposits")
      .insert({
        advertiser_id: (advertiser as any).id,
        amount_usd: amount,
        payment_method: normalizedPaymentMethod,
        status: "pending",
      })
      .select("*")
      .single();

    if (depErr || !deposit) {
      throw Object.assign(new Error("Failed to create deposit record"), { status: 500 });
    }

    const depositId = (deposit as any).id;
    const apiKey = await getNowPaymentsKey();
    const baseUrl =
      process.env["PUBLIC_APP_URL"] || `${req.protocol}://${req.get("host")}`;

    // Pre-check: verify amount meets NOWPayments minimum for this currency
    const minUsd = await getMinAmountUsd((payCurrency || "usdttrc20").toLowerCase(), apiKey);
    if (minUsd !== null && amount < minUsd) {
      await admin
        .from("advertiser_deposits")
        .update({ status: "failed" })
        .eq("id", depositId);
      const currencyDisplay = (payCurrency || "USDT").toUpperCase();
      res.status(400).json({
        error: `Minimum deposit for ${currencyDisplay} is $${Math.ceil(minUsd)} USD. Please increase your amount or choose a different currency.`,
      });
      return;
    }

    const npPayload: Record<string, unknown> = {
      price_amount: amount,
      price_currency: "usd",
      order_id: depositId,
      order_description: `Advertiser deposit - ${(advertiser as any).id}`,
      ipn_callback_url: `${baseUrl}/api/advertiser/deposit-ipn`,
    };

    npPayload.pay_currency = (payCurrency || "usdt").toLowerCase();

    // NOWPayments crypto payments use /payment and return `payment_id`.
    const npEndpoint = "payment";
    const npResponse = await fetch(`${NOWPAYMENTS_API}/${npEndpoint}`, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(npPayload),
    });
    const npData = (await npResponse.json()) as Record<string, unknown>;

    const npId = npData?.payment_id as string;

    if (!npResponse.ok || !npId) {
      logger.error({ npData, status: npResponse.status }, "NOWPayments API error response");
      await admin
        .from("advertiser_deposits")
        .update({ status: "failed", metadata: npData })
        .eq("id", depositId);
      throw Object.assign(
        new Error(
          (npData.message as string) ||
          (npData.error as string) ||
          `NOWPayments ${npEndpoint} failed (HTTP ${npResponse.status})`,
        ),
        { status: 502 },
      );
    }

    // Crypto only: generate address + QR code in-app (no browser redirect)
    const payAddress = (npData.pay_address as string) || null;
    const payCurrencyOut = (npData.pay_currency as string) || payCurrency;
    const payAmount = (npData.pay_amount as number) || null;

    let qrCode: string | null = null;
    if (payAddress) {
      const qrPayload = payAmount
        ? `${payAddress}?amount=${payAmount}`
        : payAddress;
      qrCode = await QRCode.toDataURL(qrPayload, { width: 256, margin: 2 });
    }
    const lockExpiresAt = new Date(Date.now() + DEPOSIT_ADDRESS_LOCK_MS).toISOString();

    await admin
      .from("advertiser_deposits")
      .update({
        nowpayments_id: npId,
        pay_currency: payCurrencyOut,
        pay_address: payAddress,
        payment_url: null,
        metadata: {
          ...npData,
          ...(lockExpiresAt ? { lock_expires_at: lockExpiresAt } : {}),
          qr_code: qrCode,
        },
      })
      .eq("id", depositId);

    const response: Record<string, unknown> = {
      success: true,
      deposit_id: depositId,
      nowpayments_id: npId,
      amount_usd: amount,
      payment_method: normalizedPaymentMethod,
      status: "pending",
      pay_address: payAddress,
      pay_amount: payAmount,
      pay_currency: payCurrencyOut,
      payment_url: null,
      qr_code: qrCode,
      ...(lockExpiresAt ? { lock_expires_at: lockExpiresAt } : {}),
    };

    res.json(response);
  } catch (err) {
    handleError(res, err);
  }
});

// ─── POST /api/advertiser/deposit-ipn ────────────────────────────────────────

router.post("/advertiser/deposit-ipn", async (req: Request, res: Response) => {
  try {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      res.status(400).json({ error: "Invalid IPN body" });
      return;
    }

    const admin = getAdminClient();
    const { data: settings, error: settingsError } = await admin
      .from("platform_settings")
      .select("nowpayments_api_key,nowpayments_ip_secret")
      .eq("id", 1)
      .maybeSingle();
    if (settingsError || !settings) {
      res.status(503).json({ error: "Payment verification configuration is unavailable" });
      return;
    }
    const ipnSecret = process.env["NOWPAYMENTS_IPN_SECRET"] || settings.nowpayments_ip_secret;
    if (typeof ipnSecret !== "string" || !ipnSecret) {
      logger.error("NOWPayments IPN secret is missing; rejecting callback");
      res.status(503).json({ error: "Payment verification is unavailable" });
      return;
    }
    const signatureHeader = req.headers["x-nowpayments-sig"];
    const signature = typeof signatureHeader === "string" ? signatureHeader : undefined;
    if (!verifyNowPaymentsIpnSignature(body, signature, ipnSecret)) {
      res.status(401).json({ error: "Invalid IPN signature" });
      return;
    }

    const orderId = typeof body["order_id"] === "string" ? body["order_id"] : "";
    const paymentStatus = typeof body["payment_status"] === "string" ? body["payment_status"] : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
      res.status(400).json({ error: "Missing order_id" });
      return;
    }
    const { data: deposit, error: depositError } = await admin
      .from("advertiser_deposits")
      .select("id,amount_usd,payment_method,status,nowpayments_id,nowpayments_invoice_id,pay_currency,numeric_order_reference,metadata")
      .eq("id", orderId)
      .maybeSingle();
    if (depositError) throw Object.assign(new Error("Could not load deposit"), { status: 503 });
    if (!deposit) {
      res.status(404).json({ error: "Deposit not found" });
      return;
    }
    if (deposit.payment_method !== "crypto") {
      res.status(409).json({ error: "Deposit payment method does not match" });
      return;
    }

    const paymentId = body["payment_id"];
    if (!isNowPaymentsPaymentId(paymentId)) {
      res.status(400).json({ error: "Invalid NOWPayments payment ID" });
      return;
    }
    const paymentIdText = String(paymentId);
    const invoiceId = body["invoice_id"];
    if (
      deposit.nowpayments_invoice_id &&
      String(invoiceId ?? "") !== deposit.nowpayments_invoice_id
    ) {
      res.status(409).json({ error: "NOWPayments invoice ID does not match this deposit" });
      return;
    }
    if (
      deposit.nowpayments_id &&
      deposit.nowpayments_id !== paymentIdText &&
      (!deposit.nowpayments_invoice_id ||
        String(invoiceId ?? "") !== deposit.nowpayments_invoice_id)
    ) {
      res.status(409).json({ error: "NOWPayments payment ID does not match this deposit invoice" });
      return;
    }
    if (
      !sameUsdAmount(body["price_amount"], deposit.amount_usd) ||
      typeof body["price_currency"] !== "string" ||
      body["price_currency"].toLowerCase() !== "usd"
    ) {
      res.status(409).json({ error: "NOWPayments amount or price currency does not match this deposit" });
      return;
    }

    const apiKey = process.env["NOWPAYMENTS_API_KEY"] || settings.nowpayments_api_key;
    if (typeof apiKey !== "string" || !apiKey) {
      res.status(503).json({ error: "Payment verification is unavailable" });
      return;
    }
    const providerResponse = await fetch(
      `${NOWPAYMENTS_API}/payment/${encodeURIComponent(paymentIdText)}`,
      {
        headers: { "x-api-key": apiKey },
        signal: AbortSignal.timeout(15_000),
      },
    );
    const providerData: unknown = await providerResponse.json().catch(() => null);
    if (
      !providerResponse.ok ||
      !providerData ||
      typeof providerData !== "object" ||
      Array.isArray(providerData)
    ) {
      logger.error({ status: providerResponse.status }, "NOWPayments authoritative status lookup failed");
      res.status(503).json({ error: "Payment status verification is temporarily unavailable" });
      return;
    }
    const provider = providerData as Record<string, unknown>;
    if (!nowPaymentsPaymentMatchesDeposit(body, provider, {
      paymentId: paymentIdText,
      orderId,
      amountUsd: deposit.amount_usd,
      invoiceId: deposit.nowpayments_invoice_id,
    })) {
      logger.error({ deposit_id: orderId, payment_id: paymentIdText }, "NOWPayments status did not match deposit");
      res.status(409).json({ error: "NOWPayments payment details do not match this deposit" });
      return;
    }
    const metadata = deposit.metadata && typeof deposit.metadata === "object" && !Array.isArray(deposit.metadata)
      ? deposit.metadata as Record<string, unknown>
      : {};
    const internalKeys = [
      "telegram_bot_deposit",
      "telegram_id",
      "source",
      "nowpayments_invoice_created_at",
      "nowpayments_expected_amount_usd",
      "nowpayments_expected_currency",
      "nowpayments_status_checked_at",
      "nowpayments_payment_statuses",
      "faucetx_recovery_state",
      "faucetx_recovery_stale_at",
      "faucetx_recovery_reason",
      "faucetx_supersedes_deposit_id",
      "faucetx_reconciliation_required",
    ];
    const savedPaymentIds = Array.isArray(metadata["nowpayments_payment_ids"])
      ? metadata["nowpayments_payment_ids"].filter((id): id is string => typeof id === "string")
      : [];
    const savedPaymentStatuses = metadata["nowpayments_payment_statuses"] &&
      typeof metadata["nowpayments_payment_statuses"] === "object" &&
      !Array.isArray(metadata["nowpayments_payment_statuses"])
      ? metadata["nowpayments_payment_statuses"] as Record<string, unknown>
      : {};
    const paymentStatuses = {
      ...savedPaymentStatuses,
      [paymentIdText]: paymentStatus,
    };
    const paymentIds = [...new Set([
      ...(deposit.nowpayments_id ? [deposit.nowpayments_id] : []),
      ...savedPaymentIds,
      paymentIdText,
    ])];
    const providerMetadata = {
      ...metadata,
      ...body,
      ...provider,
      ...Object.fromEntries(
        internalKeys.flatMap((key) =>
          key in metadata ? [[key, metadata[key]]] : [],
        ),
      ),
      payment_status: paymentStatus,
      payment_id: paymentIdText,
      nowpayments_invoice_id: deposit.nowpayments_invoice_id,
      numeric_reference: deposit.numeric_order_reference ?? deposit.id,
      nowpayments_payment_ids: paymentIds,
      nowpayments_payment_statuses: paymentStatuses,
    };

    if (isFinalSuccessfulNowPaymentsStatus(paymentStatus)) {
      if (deposit.status === "confirmed") {
        res.json({ success: true, message: "Already confirmed" });
        return;
      }
      const { data: creditResult, error: creditErr } = await admin.rpc(
        "credit_advertiser_deposit",
        {
          p_deposit_id: deposit.id,
          p_metadata: providerMetadata,
        },
      );
      if (creditErr) throw creditErr;

      const result = creditResult as {
        success?: boolean;
        already_processed?: boolean;
        error?: string;
        error_code?: string;
      } | null;

      if (!result?.success) {
        const error = Object.assign(
          new Error(result?.error ?? "Deposit could not be credited"),
          { status: result?.error_code === "deposit_not_found" ? 404 : 409 },
        );
        throw error;
      }

      const notificationResult = await processTelegramCryptoDepositNotifications();
      if (notificationResult.retrying > 0) {
        res.status(503).json({ success: true, notification: "queued_for_retry" });
        return;
      }
      res.json({ success: true, ...(result.already_processed ? { message: "Already confirmed" } : {}) });
      return;
    }

    if (["failed", "expired", "refunded"].includes(paymentStatus)) {
      const hasOtherUnresolvedPayment = paymentIds.some((id) =>
        id !== paymentIdText &&
        !["failed", "expired", "refunded"].includes(String(paymentStatuses[id] ?? "")),
      );
      if (hasOtherUnresolvedPayment) {
        const { error: updateError } = await admin
          .from("advertiser_deposits")
          .update({
            nowpayments_id: deposit.nowpayments_id ?? paymentIdText,
            pay_currency: typeof provider["pay_currency"] === "string" ? provider["pay_currency"] : deposit.pay_currency,
            metadata: providerMetadata,
          })
          .eq("id", deposit.id)
          .eq("status", "pending");
        if (updateError) throw Object.assign(new Error("Could not record provider payment status"), { status: 503 });
        res.json({ success: true, message: "This payment ended; another payment for the same invoice remains unresolved." });
        return;
      }
      const newStatus = paymentStatus === "expired" ? "expired" : paymentStatus;
      const { error: updateError } = await admin
        .from("advertiser_deposits")
        .update({
          status: newStatus,
          nowpayments_id: deposit.nowpayments_id ?? paymentIdText,
          pay_currency: typeof provider["pay_currency"] === "string" ? provider["pay_currency"] : deposit.pay_currency,
          metadata: providerMetadata,
        })
        .eq("id", deposit.id)
        .eq("status", "pending");
      if (updateError) throw Object.assign(new Error("Could not record provider payment status"), { status: 503 });
      res.json({ success: true, message: `Marked as ${newStatus}` });
      return;
    }

    const { error: metadataError } = await admin
      .from("advertiser_deposits")
      .update({
        nowpayments_id: deposit.nowpayments_id ?? paymentIdText,
        pay_currency: typeof provider["pay_currency"] === "string" ? provider["pay_currency"] : deposit.pay_currency,
        metadata: providerMetadata,
      })
      .eq("id", deposit.id)
      .eq("status", "pending");
    if (metadataError) throw Object.assign(new Error("Could not record provider payment status"), { status: 503 });
    res.json({
      success: true,
      message: paymentStatus === "partially_paid" ? "Partial payment recorded; no balance was credited" : "Payment is not final; no balance was credited",
    });
  } catch (err) {
    handleError(res, err);
  }
});

// ─── GET /api/advertiser/deposit-callback ────────────────────────────────────

router.get("/advertiser/deposit-callback", async (req: Request, res: Response) => {
  try {
    const { status, deposit_id } = req.query as { status: string; deposit_id: string };
    const admin = getAdminClient();
    const { data: deposit } = await admin
      .from("advertiser_deposits")
      .select("status")
      .eq("id", deposit_id)
      .maybeSingle();

    const depositStatus = (deposit as any)?.status ?? "pending";

    if (status === "success") {
      // Redirect back to the advertiser dashboard with a success flag
      res.redirect(`/advertiser?deposit=success&deposit_id=${deposit_id}&status=${depositStatus}`);
      return;
    }

    if (status === "cancel") {
      await admin
        .from("advertiser_deposits")
        .update({ status: "failed" })
        .eq("id", deposit_id);
      res.redirect(`/advertiser?deposit=cancel&deposit_id=${deposit_id}`);
      return;
    }

    res.redirect("/advertiser");
  } catch (err) {
    handleError(res, err);
  }
});

export default router;

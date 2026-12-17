import { Router, type Request, type Response } from "express";
import { getAdminClient, verifyToken } from "../lib/supabaseAdmin.js";
import { isSafeNowPaymentsInvoiceUrl, sameUsdAmount } from "../lib/nowpayments.js";
import {
  TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS,
  reconcileTelegramCryptoDeposit,
  telegramCryptoDepositInvoiceCreatedAt,
  type TelegramCryptoDepositRecoveryRecord,
  type TelegramCryptoDepositRecoveryState,
} from "../lib/telegram-crypto-deposit-recovery.js";
import { telegramInitDataMatchesUser } from "../lib/telegram-web-app-auth.js";
import { logger } from "../lib/logger.js";

const router = Router();
const NOWPAYMENTS_API = "https://api.nowpayments.io/v1";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function routeError(res: Response, error: unknown): void {
  const status = isRecord(error) && typeof error["status"] === "number"
    ? error["status"] as number
    : 500;
  const message = error instanceof Error ? error.message : "Internal server error";
  logger.error({ status, message }, "Telegram Crypto deposit route error");
  res.status(status).json({ error: message });
}

async function authenticateTelegramMiniApp(req: Request): Promise<{
  userId: string;
  telegramId: number;
}> {
  const user = await verifyToken(req.headers.authorization);
  const headerValue = req.headers["x-telegram-init-data"];
  const initData = typeof headerValue === "string" ? headerValue : undefined;
  const botToken = process.env["TELEGRAM_BOT_TOKEN"];
  const admin = getAdminClient();
  const { data: profile, error } = await admin
    .from("profiles")
    .select("telegram_id")
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw Object.assign(new Error("Could not verify Telegram account ownership"), { status: 503 });
  if (!profile || !telegramInitDataMatchesUser(initData, botToken, profile.telegram_id)) {
    throw Object.assign(new Error("Telegram authentication is invalid or does not match this account"), { status: 401 });
  }
  return { userId: user.id, telegramId: Number(profile.telegram_id) };
}

function configuredDepositPageUrl(miniAppUrl: string, referenceId: string, result?: string): string {
  const url = new URL(miniAppUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/ad-deposit/crypto-deposit/${encodeURIComponent(referenceId)}`;
  url.search = "";
  url.hash = "";
  if (result) url.searchParams.set("checkout", result);
  return url.toString();
}

function rpcObject(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error("Deposit operation returned an invalid response");
  return value;
}

async function ownedDeposit(userId: string, referenceId: string) {
  if (!UUID_PATTERN.test(referenceId)) {
    throw Object.assign(new Error("Deposit reference is invalid"), { status: 400 });
  }
  const admin = getAdminClient();
  const { data: advertiser, error: advertiserError } = await admin
    .from("advertisers")
    .select("id,status")
    .eq("user_id", userId)
    .maybeSingle();
  if (advertiserError) throw Object.assign(new Error("Could not load advertiser account"), { status: 503 });
  if (!advertiser || advertiser.status !== "active") {
    throw Object.assign(new Error("Active advertiser account not found"), { status: 403 });
  }
  const { data: isOwner, error: ownerError } = await admin.rpc(
    "is_telegram_crypto_deposit_order_owner",
    { p_user_id: userId, p_deposit_id: referenceId },
  );
  if (ownerError) throw Object.assign(new Error("Could not verify deposit ownership"), { status: 503 });
  if (isOwner !== true) throw Object.assign(new Error("Deposit not found"), { status: 404 });

  const { data: deposit, error } = await admin
    .from("advertiser_deposits")
    .select("id,advertiser_id,amount_usd,payment_method,status,nowpayments_id,nowpayments_invoice_id,pay_currency,payment_url,metadata,confirmed_at,created_at")
    .eq("id", referenceId)
    .eq("advertiser_id", advertiser.id)
    .eq("payment_method", "crypto")
    .maybeSingle();
  if (error) throw Object.assign(new Error("Could not load deposit"), { status: 503 });
  if (!deposit) throw Object.assign(new Error("Deposit not found"), { status: 404 });
  return { admin, deposit };
}

async function loadNowPaymentsConfiguration() {
  const admin = getAdminClient();
  const { data, error } = await admin
    .from("platform_settings")
    .select("bot_crypto_enabled,nowpayments_enabled,nowpayments_api_key,nowpayments_ip_secret,telegram_mini_app_url")
    .eq("id", 1)
    .maybeSingle();
  if (error || !data) {
    throw Object.assign(new Error("Payment configuration is unavailable"), { status: 503 });
  }
  const apiKey = process.env["NOWPAYMENTS_API_KEY"] || data.nowpayments_api_key;
  const ipnSecret = process.env["NOWPAYMENTS_IPN_SECRET"] || data.nowpayments_ip_secret;
  if (data.nowpayments_enabled !== true) {
    throw Object.assign(new Error("Crypto deposits are temporarily unavailable"), { status: 503 });
  }
  if (typeof apiKey !== "string" || !apiKey || typeof ipnSecret !== "string" || !ipnSecret) {
    throw Object.assign(new Error("NOWPayments is not fully configured"), { status: 503 });
  }
  if (typeof data.telegram_mini_app_url !== "string") {
    throw Object.assign(new Error("Telegram Mini App URL is not configured"), { status: 503 });
  }
  let miniAppUrl: URL;
  try {
    miniAppUrl = new URL(data.telegram_mini_app_url);
  } catch {
    throw Object.assign(new Error("Telegram Mini App URL is invalid"), { status: 503 });
  }
  if (miniAppUrl.protocol !== "https:" || miniAppUrl.username || miniAppUrl.password) {
    throw Object.assign(new Error("Telegram Mini App URL must use HTTPS"), { status: 503 });
  }
  return {
    admin,
    apiKey,
    ipnSecret,
    miniAppUrl: miniAppUrl.toString(),
    botCryptoEnabled: data.bot_crypto_enabled === true,
  };
}

async function loadNowPaymentsApiKey(admin: ReturnType<typeof getAdminClient>): Promise<string> {
  const { data: settings, error } = await admin
    .from("platform_settings")
    .select("nowpayments_api_key")
    .eq("id", 1)
    .maybeSingle();
  if (error || !settings) {
    throw Object.assign(new Error("Could not load payment verification settings"), { status: 503 });
  }
  const apiKey = process.env["NOWPAYMENTS_API_KEY"] || settings.nowpayments_api_key;
  if (typeof apiKey !== "string" || !apiKey) {
    throw Object.assign(new Error("NOWPayments status checking is not configured"), { status: 503 });
  }
  return apiKey;
}

function storedRecoveryState(
  deposit: TelegramCryptoDepositRecoveryRecord,
  providerStatus: string | null,
  now: number,
): TelegramCryptoDepositRecoveryState {
  const metadata = isRecord(deposit.metadata) ? deposit.metadata : {};
  if (metadata["faucetx_recovery_state"] === "stale") return "stale";
  if (
    deposit.status === "pending" &&
    deposit.payment_url &&
    now - telegramCryptoDepositInvoiceCreatedAt(deposit) >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS &&
    !deposit.nowpayments_id
  ) return "status_unavailable";
  if (deposit.status !== "pending" || ["failed", "expired", "refunded"].includes(providerStatus ?? "")) {
    return "terminal";
  }
  if (["confirming", "confirmed", "partially_paid", "sending", "finished"].includes(providerStatus ?? "")) {
    return "processing";
  }
  if (providerStatus === "waiting") {
    return now - telegramCryptoDepositInvoiceCreatedAt(deposit) >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
      ? "status_unavailable"
      : "eligible";
  }
  return "status_unavailable";
}

router.get("/ad-deposit/crypto-deposit/:referenceId", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const { admin, deposit } = await ownedDeposit(userId, String(req.params.referenceId));
    const metadata = isRecord(deposit.metadata) ? deposit.metadata : {};
    const { data: settings, error: settingsError } = await admin
      .from("platform_settings")
      .select("bot_crypto_min_deposit_usd,bot_crypto_max_deposit_usd")
      .eq("id", 1)
      .maybeSingle();
    if (settingsError || !settings) throw Object.assign(new Error("Could not load Crypto deposit limits"), { status: 503 });
    const providerStatus = typeof metadata["payment_status"] === "string"
      ? metadata["payment_status"]
      : null;
    const recoveryState = storedRecoveryState(deposit, providerStatus, Date.now());
    res.json({
      success: true,
      deposit: {
        id: deposit.id,
        amount_usd: Number(deposit.amount_usd),
        minimum_usd: Number(settings.bot_crypto_min_deposit_usd),
        maximum_usd: Number(settings.bot_crypto_max_deposit_usd),
        payment_method: "crypto",
        status: deposit.status,
        has_invoice: Boolean(deposit.payment_url && deposit.nowpayments_invoice_id),
        invoice_created_at: metadata["nowpayments_invoice_created_at"] ?? deposit.created_at,
        recovery_state: recoveryState,
        can_resume: deposit.status === "pending" &&
          recoveryState !== "stale" &&
          recoveryState !== "terminal" &&
          !(recoveryState === "status_unavailable" &&
            (Boolean(deposit.nowpayments_id) ||
              Date.now() - telegramCryptoDepositInvoiceCreatedAt(deposit) >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS)) &&
          !["failed", "expired", "refunded", "confirming", "confirmed", "sending", "finished"].includes(providerStatus ?? ""),
        can_edit_amount: deposit.status === "pending" &&
          !deposit.payment_url && !deposit.nowpayments_invoice_id && !deposit.nowpayments_id &&
          !("invoice_creation_token" in metadata),
        provider_status: providerStatus,
        pay_currency: typeof metadata["pay_currency"] === "string"
          ? metadata["pay_currency"]
          : deposit.pay_currency,
        payment_hash: deposit.status === "confirmed" &&
          typeof metadata["payin_hash"] === "string"
          ? metadata["payin_hash"]
          : null,
        confirmed_at: deposit.confirmed_at,
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.get("/ad-deposit/crypto-deposit/:referenceId/status", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const { admin, deposit } = await ownedDeposit(userId, String(req.params.referenceId));
    let currentDeposit: TelegramCryptoDepositRecoveryRecord = deposit;
    let metadata = isRecord(currentDeposit.metadata) ? currentDeposit.metadata : {};
    let providerStatus = typeof metadata["payment_status"] === "string" ? metadata["payment_status"] : null;
    const now = Date.now();
    const invoiceAge = now - telegramCryptoDepositInvoiceCreatedAt(currentDeposit);
    const lastPolledAt = Date.parse(String(metadata["nowpayments_status_checked_at"] ?? ""));
    const providerPollDue = !Number.isFinite(lastPolledAt) ||
      now - lastPolledAt >= 15_000 ||
      invoiceAge >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS;
    let recoveryState = storedRecoveryState(currentDeposit, providerStatus, now);
    if (currentDeposit.status === "pending" && providerPollDue) {
      if (currentDeposit.nowpayments_id) {
        const apiKey = await loadNowPaymentsApiKey(admin);
        const recovery = await reconcileTelegramCryptoDeposit(admin, userId, currentDeposit, apiKey, now);
        providerStatus = recovery.providerStatus;
        recoveryState = recovery.state;
        const { data: refreshed, error: refreshError } = await admin
          .from("advertiser_deposits")
          .select("id,amount_usd,status,nowpayments_id,nowpayments_invoice_id,payment_url,created_at,metadata")
          .eq("id", currentDeposit.id)
          .eq("advertiser_id", deposit.advertiser_id)
          .maybeSingle();
        if (refreshError || !refreshed) throw Object.assign(new Error("Could not refresh saved deposit status"), { status: 503 });
        currentDeposit = refreshed;
        metadata = isRecord(currentDeposit.metadata) ? currentDeposit.metadata : {};
        providerStatus = typeof metadata["payment_status"] === "string" ? metadata["payment_status"] : providerStatus;
        recoveryState = storedRecoveryState(currentDeposit, providerStatus, now);
      } else if (invoiceAge >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS) {
        const recovery = await reconcileTelegramCryptoDeposit(
          admin,
          userId,
          currentDeposit,
          "",
          now,
        );
        providerStatus = recovery.providerStatus;
        recoveryState = recovery.state;
      }
    }
    res.json({
      success: true,
      status: currentDeposit.status,
      provider_status: providerStatus,
      recovery_state: recoveryState,
      can_resume: currentDeposit.status === "pending" &&
        recoveryState !== "stale" &&
        !(recoveryState === "status_unavailable" &&
          (Boolean(currentDeposit.nowpayments_id) || invoiceAge >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS)) &&
        !["confirming", "confirmed", "sending", "finished"].includes(providerStatus ?? ""),
      amount_usd: Number(currentDeposit.amount_usd),
      pay_currency: typeof metadata["pay_currency"] === "string"
        ? metadata["pay_currency"]
        : deposit.pay_currency,
      payment_hash: currentDeposit.status === "confirmed" && typeof metadata["payin_hash"] === "string"
        ? metadata["payin_hash"]
        : null,
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/crypto-deposit/:referenceId/amount", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const referenceId = String(req.params.referenceId);
    if (!UUID_PATTERN.test(referenceId) || !isRecord(req.body) ||
      typeof req.body["amount_usd"] !== "number" ||
      !Number.isFinite(req.body["amount_usd"])) {
      res.status(400).json({ error: "A valid USD amount is required" });
      return;
    }
    const admin = getAdminClient();
    const { data, error } = await admin.rpc("update_telegram_crypto_deposit_amount", {
      p_user_id: userId,
      p_deposit_id: referenceId,
      p_amount_usd: req.body["amount_usd"],
    });
    if (error) throw Object.assign(new Error("Could not update deposit amount"), { status: 503 });
    const result = rpcObject(data);
    if (result["success"] !== true) {
      const code = result["code"];
      const status = code === "deposit_not_found" ? 404 : code === "invalid_amount" ? 400 : 409;
      res.status(status).json({
        error: code === "invalid_amount"
          ? `Amount must be between $${Number(result["minimum_usd"]).toFixed(2)} and $${Number(result["maximum_usd"]).toFixed(2)} USD, with no more than two decimal places.`
          : "This deposit can no longer be changed.",
      });
      return;
    }
    res.json({ success: true, amount_usd: result["amount_usd"] });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/crypto-deposit/:referenceId/invoice", async (req: Request, res: Response) => {
  let claimToken: string | null = null;
  let releaseClaim = true;
  let userId: string | null = null;
  let referenceId: string | null = null;
  let admin: ReturnType<typeof getAdminClient> | null = null;
  try {
    const auth = await authenticateTelegramMiniApp(req);
    userId = auth.userId;
    referenceId = String(req.params.referenceId);
    const { deposit } = await ownedDeposit(userId, referenceId);
    const hasExistingInvoice = Boolean(deposit.payment_url && deposit.nowpayments_invoice_id);
    if (hasExistingInvoice) {
      const metadata = isRecord(deposit.metadata) ? deposit.metadata : {};
      if (metadata["faucetx_recovery_state"] === "stale") {
        throw Object.assign(new Error("This invoice is no longer resumable through FaucetX. Do not pay through the old checkout page; start a new deposit in the Telegram bot."), { status: 409 });
      }
      const admin = getAdminClient();
      const apiKey = deposit.nowpayments_id ? await loadNowPaymentsApiKey(admin) : "";
      const recovery = await reconcileTelegramCryptoDeposit(
        admin,
        userId,
        deposit,
        apiKey,
      );
      if (recovery.state === "stale") {
        throw Object.assign(new Error("This invoice has reached FaucetX's 72-hour resumption limit. Do not pay through the old checkout page; start a new deposit in the Telegram bot."), { status: 409 });
      }
      if (recovery.state === "terminal") {
        throw Object.assign(new Error("This payment attempt is no longer active. Return to the Telegram bot to start a new deposit."), { status: 409 });
      }
      if (recovery.state === "status_unavailable" && deposit.nowpayments_id) {
        throw Object.assign(new Error("NOWPayments returned an unrecognized status. Your deposit is preserved; retry the status check or contact support before paying again."), { status: 503 });
      }
      if (recovery.state === "processing" && recovery.providerStatus !== "partially_paid") {
        throw Object.assign(new Error("This payment is already being processed. Do not submit another payment; refresh this page to follow its status."), { status: 409 });
      }
      if (
        recovery.state === "status_unavailable" &&
        Date.now() - telegramCryptoDepositInvoiceCreatedAt(deposit) >= TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS
      ) {
        throw Object.assign(new Error("The 72-hour payment attempt could not be safely reconciled. Please retry the status check or contact support; do not start another deposit yet."), { status: 503 });
      }
      if (!isSafeNowPaymentsInvoiceUrl(deposit.payment_url)) {
        throw Object.assign(new Error("Saved NOWPayments invoice URL is invalid"), { status: 502 });
      }
      res.json({
        success: true,
        invoice_url: deposit.payment_url,
        amount_usd: deposit.amount_usd,
      });
      return;
    }
    const configuration = await loadNowPaymentsConfiguration();
    if (!configuration.botCryptoEnabled && !hasExistingInvoice) {
      throw Object.assign(new Error("Crypto deposits are temporarily unavailable"), { status: 503 });
    }
    admin = configuration.admin;
    const { data, error } = await admin.rpc("claim_telegram_crypto_deposit_invoice", {
      p_user_id: userId,
      p_deposit_id: referenceId,
    });
    if (error) throw Object.assign(new Error("Could not prepare deposit invoice"), { status: 503 });
    const claim = rpcObject(data);
    if (claim["success"] !== true) {
      const code = claim["code"];
      if (code === "existing") {
        if (!isSafeNowPaymentsInvoiceUrl(claim["invoice_url"])) {
          throw Object.assign(new Error("Saved NOWPayments invoice URL is invalid"), { status: 502 });
        }
        res.json({
          success: true,
          invoice_url: claim["invoice_url"],
          amount_usd: claim["amount_usd"],
        });
        return;
      }
      const status = code === "deposit_not_found" ? 404 : code === "provider_disabled" ? 503 : 409;
      res.status(status).json({
        error: code === "invoice_creation_in_progress"
          ? "Your invoice is being prepared. Please wait a moment and try again."
          : "This deposit cannot create a payment invoice.",
      });
      return;
    }
    claimToken = typeof claim["claim_token"] === "string" ? claim["claim_token"] : null;
    if (!claimToken || !UUID_PATTERN.test(referenceId)) {
      throw Object.assign(new Error("Deposit invoice claim is invalid"), { status: 500 });
    }

    const apiBase = process.env["PUBLIC_API_URL"] ||
      process.env["PUBLIC_APP_URL"] ||
      configuration.miniAppUrl;
    const apiBaseUrl = new URL(apiBase);
    if (apiBaseUrl.protocol !== "https:" || apiBaseUrl.username || apiBaseUrl.password) {
      throw Object.assign(new Error("Public API URL must use HTTPS"), { status: 503 });
    }
    const callbackUrl = new URL("/api/advertiser/deposit-ipn", apiBaseUrl.origin).toString();
    const invoiceBody = {
      price_amount: Number(claim["amount_usd"]),
      price_currency: "usd",
      order_id: referenceId,
      order_description: `FaucetX Advertising Balance deposit ${referenceId}`,
      ipn_callback_url: callbackUrl,
      success_url: configuredDepositPageUrl(configuration.miniAppUrl, referenceId, "success"),
      cancel_url: configuredDepositPageUrl(configuration.miniAppUrl, referenceId, "cancel"),
      partially_paid_url: configuredDepositPageUrl(configuration.miniAppUrl, referenceId, "partial"),
    };
    releaseClaim = false;
    const providerResponse = await fetch(`${NOWPAYMENTS_API}/invoice`, {
      method: "POST",
      headers: {
        "x-api-key": configuration.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(invoiceBody),
      signal: AbortSignal.timeout(20_000),
    });
    const providerData: unknown = await providerResponse.json().catch(() => null);
    if (providerResponse.status >= 400 && providerResponse.status < 500) releaseClaim = true;
    if (
      !providerResponse.ok ||
      !isRecord(providerData) ||
      typeof providerData["id"] !== "string" ||
      providerData["id"].length < 1 ||
      providerData["id"].length > 128 ||
      !isSafeNowPaymentsInvoiceUrl(providerData["invoice_url"]) ||
      String(providerData["order_id"]) !== referenceId ||
      !sameUsdAmount(providerData["price_amount"], claim["amount_usd"]) ||
      String(providerData["price_currency"] ?? "").toLowerCase() !== "usd"
    ) {
      logger.error({
        status: providerResponse.status,
        response_has_id: isRecord(providerData) && typeof providerData["id"] === "string",
        response_has_invoice_url: isRecord(providerData) && typeof providerData["invoice_url"] === "string",
      }, "NOWPayments invoice creation failed");
      throw Object.assign(new Error("NOWPayments could not create the hosted invoice"), { status: 502 });
    }

    const { data: saved, error: saveError } = await admin.rpc("complete_telegram_crypto_deposit_invoice", {
      p_user_id: userId,
      p_deposit_id: referenceId,
      p_claim_token: claimToken,
      p_invoice_id: providerData["id"],
      p_invoice_url: providerData["invoice_url"],
    });
    if (saveError || rpcObject(saved)["success"] !== true) {
      logger.error({ reference_id: referenceId, database_error: saveError?.code ?? null }, "NOWPayments invoice could not be saved");
      throw Object.assign(new Error("Hosted invoice was created but could not be safely saved. Contact support before trying again."), { status: 503 });
    }

    res.json({
      success: true,
      invoice_url: providerData["invoice_url"],
      amount_usd: claim["amount_usd"],
    });
  } catch (error) {
    if (releaseClaim && claimToken && admin && userId && referenceId) {
      const { error: releaseError } = await admin.rpc("release_telegram_crypto_deposit_invoice_claim", {
        p_user_id: userId,
        p_deposit_id: referenceId,
        p_claim_token: claimToken,
        p_error_code: error instanceof Error ? "provider_or_validation_error" : "unknown_error",
      });
      if (releaseError) {
        logger.error({ reference_id: referenceId, code: releaseError.code }, "Could not release NOWPayments invoice claim");
      }
    }
    routeError(res, error);
  }
});

export default router;

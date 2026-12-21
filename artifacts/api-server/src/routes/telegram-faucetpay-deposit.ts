import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { getAdminClient, verifyToken } from "../lib/supabaseAdmin.js";
import {
  FAUCETPAY_PRICING_CURRENCY,
  faucetPayBaseUrl,
  faucetPayCheckoutFields,
  faucetPayMerchantUsername,
  faucetPayPaymentReference,
  renderFaucetPayCheckoutForm,
  renderFaucetPayHandoffForm,
  verifyFaucetPayPaymentResponse,
} from "../lib/faucetpay.js";
import { telegramInitDataMatchesUser } from "../lib/telegram-web-app-auth.js";
import { logger } from "../lib/logger.js";

const router = Router();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function routeError(res: Response, error: unknown): void {
  const status = isRecord(error) && typeof error["status"] === "number"
    ? error["status"] as number
    : 500;
  const message = error instanceof Error ? error.message : "Internal server error";
  logger.error({ status, message }, "FaucetPay deposit route error");
  res.status(status).json({ error: message });
}

async function authenticateTelegramMiniApp(req: Request): Promise<{ userId: string }> {
  const user = await verifyToken(req.headers.authorization);
  const header = req.headers["x-telegram-init-data"];
  const initData = typeof header === "string" ? header : undefined;
  const { data: profile, error } = await getAdminClient()
    .from("profiles")
    .select("telegram_id")
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw Object.assign(new Error("Could not verify Telegram account ownership"), { status: 503 });
  if (!profile || !telegramInitDataMatchesUser(
    initData,
    process.env["TELEGRAM_BOT_TOKEN"],
    profile.telegram_id,
  )) {
    throw Object.assign(new Error("Telegram authentication is invalid or does not match this account"), { status: 401 });
  }
  return { userId: user.id };
}

function objectResult(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error("FaucetPay operation returned an invalid response");
  return value;
}

function miniAppPageUrl(configuredUrl: unknown, depositId: string): string {
  if (typeof configuredUrl !== "string") {
    throw Object.assign(new Error("Telegram Mini App URL is not configured"), { status: 503 });
  }
  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw Object.assign(new Error("Telegram Mini App URL is invalid"), { status: 503 });
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw Object.assign(new Error("Telegram Mini App URL must use HTTPS"), { status: 503 });
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/ad-deposit/faucetpay/${encodeURIComponent(depositId)}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function publicApiOrigin(): string {
  const configured = process.env["PUBLIC_API_URL"];
  if (!configured) {
    throw Object.assign(new Error("PUBLIC_API_URL must be configured for FaucetPay callbacks"), { status: 503 });
  }
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw Object.assign(new Error("PUBLIC_API_URL is invalid"), { status: 503 });
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw Object.assign(new Error("PUBLIC_API_URL must use HTTPS"), { status: 503 });
  }
  return url.origin;
}

async function loadFaucetPaySettings(requireMerchant = true) {
  const admin = getAdminClient();
  const { data, error } = await admin
    .from("platform_settings")
    .select("faucetpay_enabled,faucetpay_merchant_username,faucetpay_pricing_currency,bot_faucetpay_min_deposit_usd,bot_faucetpay_max_deposit_usd,telegram_mini_app_url")
    .eq("id", 1)
    .maybeSingle();
  if (error || !data) throw Object.assign(new Error("FaucetPay deposit settings are unavailable"), { status: 503 });
  const merchantUsername = faucetPayMerchantUsername(
    process.env["FAUCETPAY_MERCHANT_USERNAME"] || data.faucetpay_merchant_username,
  );
  if (requireMerchant && !merchantUsername) {
    throw Object.assign(new Error("FaucetPay merchant username is not configured"), { status: 503 });
  }
  if (data.faucetpay_pricing_currency !== FAUCETPAY_PRICING_CURRENCY) {
    throw Object.assign(new Error("FaucetPay pricing currency must be USDT"), { status: 503 });
  }
  const minimum = Number(data.bot_faucetpay_min_deposit_usd);
  const maximum = Number(data.bot_faucetpay_max_deposit_usd);
  if (!Number.isFinite(minimum) || minimum <= 0 ||
      !Number.isFinite(maximum) || maximum < minimum) {
    throw Object.assign(new Error("FaucetPay deposit limits are invalid"), { status: 503 });
  }
  return { admin, data, merchantUsername, minimum, maximum };
}

async function ownedFaucetPayDeposit(userId: string, depositId: string) {
  if (!UUID_PATTERN.test(depositId)) {
    throw Object.assign(new Error("Deposit reference is invalid"), { status: 400 });
  }
  const admin = getAdminClient();
  const { data: owner, error: ownerError } = await admin.rpc(
    "is_telegram_faucetpay_deposit_order_owner",
    { p_user_id: userId, p_deposit_id: depositId },
  );
  if (ownerError) throw Object.assign(new Error("Could not verify deposit ownership"), { status: 503 });
  if (owner !== true) throw Object.assign(new Error("Deposit not found"), { status: 404 });
  const { data: deposit, error } = await admin
    .from("advertiser_deposits")
    .select("id,advertiser_id,amount_usd,payment_method,status,numeric_order_reference,metadata,created_at,confirmed_at,faucetpay_transaction_id,faucetpay_payment_currency,faucetpay_amount_paid,faucetpay_verified_amount_usd,faucetpay_payer_username")
    .eq("id", depositId)
    .eq("payment_method", "faucetpay")
    .maybeSingle();
  if (error) throw Object.assign(new Error("Could not load deposit"), { status: 503 });
  if (!deposit) throw Object.assign(new Error("Deposit not found"), { status: 404 });
  return { admin, deposit };
}

function checkoutHandoffPageUrl(token: string): string {
  const origin = publicApiOrigin();
  const url = new URL("/api/ad-deposit/faucetpay/checkout/handoff", origin);
  url.searchParams.set("token", token);
  return url.toString();
}

router.get("/ad-deposit/faucetpay/:depositId", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const depositId = String(req.params.depositId);
    const { deposit } = await ownedFaucetPayDeposit(userId, depositId);
    const settings = await loadFaucetPaySettings(false);
    const metadata = isRecord(deposit.metadata) ? deposit.metadata : {};
    const checkoutSubmitted = typeof metadata["faucetpay_checkout_submitted_at"] === "string";
    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      deposit: {
        id: deposit.id,
        amount_usd: Number(deposit.amount_usd),
        minimum_usd: settings.minimum,
        maximum_usd: settings.maximum,
        numeric_reference: deposit.numeric_order_reference ?? deposit.id,
        status: deposit.status,
        payment_method: "faucetpay",
        pricing_currency: FAUCETPAY_PRICING_CURRENCY,
        provider_enabled: settings.data.faucetpay_enabled === true,
        checkout_submitted: checkoutSubmitted,
        can_edit_amount: deposit.status === "pending" && !checkoutSubmitted,
        transaction_id: deposit.faucetpay_transaction_id,
        payment_currency: deposit.faucetpay_payment_currency,
        amount_paid: deposit.faucetpay_amount_paid === null
          ? null
          : Number(deposit.faucetpay_amount_paid),
        verified_amount_usd: deposit.faucetpay_verified_amount_usd === null
          ? null
          : Number(deposit.faucetpay_verified_amount_usd),
        payer_username: deposit.faucetpay_payer_username,
        created_at: deposit.created_at,
        confirmed_at: deposit.confirmed_at,
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/faucetpay/:depositId/checkout", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const depositId = String(req.params.depositId);
    await ownedFaucetPayDeposit(userId, depositId);
    const amount = isRecord(req.body) ? req.body["amount_usd"] : undefined;
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      res.status(400).json({ error: "A valid USD amount is required" });
      return;
    }
    const settings = await loadFaucetPaySettings();
    if (settings.data.faucetpay_enabled !== true) {
      res.status(503).json({ error: "FaucetPay deposits are disabled" });
      return;
    }
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const { data, error } = await settings.admin.rpc("prepare_telegram_faucetpay_checkout", {
      p_user_id: userId,
      p_deposit_id: depositId,
      p_amount_usd: amount,
      p_token_hash: tokenHash,
    });
    if (error) throw Object.assign(new Error("Could not prepare FaucetPay checkout"), { status: 503 });
    const result = objectResult(data);
    if (result["success"] !== true) {
      const code = result["code"];
      const status = code === "invalid_amount" ? 400 :
        code === "deposit_not_found" ? 404 :
          code === "provider_disabled" ? 503 : 409;
      const message = code === "invalid_amount"
        ? `Amount must be between $${Number(result["minimum_usd"]).toFixed(2)} and $${Number(result["maximum_usd"]).toFixed(2)} USD, with no more than two decimal places.`
        : code === "checkout_in_progress"
          ? "A FaucetPay checkout is already being prepared. Please wait and try again."
          : code === "checkout_already_submitted"
            ? "A FaucetPay checkout was already submitted for this deposit. Return to the Telegram bot and choose Start a New if you did not complete that payment."
          : code === "deposit_not_pending"
            ? "This FaucetPay deposit is no longer pending."
            : "This FaucetPay deposit cannot be prepared for checkout.";
      res.status(status).json({ error: message });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, checkout_url: checkoutHandoffPageUrl(rawToken) });
  } catch (error) {
    routeError(res, error);
  }
});

router.get("/ad-deposit/faucetpay/checkout/handoff", (req: Request, res: Response) => {
  const tokenValue = req.query["token"];
  const token = typeof tokenValue === "string" ? tokenValue : "";
  if (!TOKEN_PATTERN.test(token)) {
    res.status(400).type("text/plain").send("Invalid checkout link.");
    return;
  }
  try {
    const postUrl = `${publicApiOrigin()}/api/ad-deposit/faucetpay/checkout`;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    res.type("html").send(renderFaucetPayHandoffForm(postUrl, token));
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/faucetpay/checkout", async (req: Request, res: Response) => {
  const formToken = isRecord(req.body) ? req.body["token"] : undefined;
  const pathToken = typeof formToken === "string" ? formToken : "";
  if (!TOKEN_PATTERN.test(pathToken)) {
    res.status(400).type("text/plain").send("Invalid checkout handoff.");
    return;
  }
  try {
    const tokenHash = createHash("sha256").update(pathToken).digest("hex");
    const admin = getAdminClient();
    const { data, error } = await admin.rpc("consume_faucetpay_checkout_session", {
      p_token_hash: tokenHash,
    });
    if (error) throw Object.assign(new Error("Could not retrieve FaucetPay checkout details"), { status: 503 });
    const result = objectResult(data);
    if (result["success"] !== true) {
      res.status(409).type("text/plain").send("This checkout link is expired or has already been used. Return to FaucetX and try again.");
      return;
    }
    const settings = await loadFaucetPaySettings();
    const merchantUsername = faucetPayMerchantUsername(
      process.env["FAUCETPAY_MERCHANT_USERNAME"] || result["merchant_username"] || settings.merchantUsername,
    );
    if (!merchantUsername || result["pricing_currency"] !== FAUCETPAY_PRICING_CURRENCY) {
      throw Object.assign(new Error("FaucetPay merchant checkout is not configured"), { status: 503 });
    }
    const depositId = String(result["deposit_id"]);
    const reference = String(result["numeric_reference"]);
    const amount = Number(result["amount_usd"]);
    const callbackUrl = `${publicApiOrigin()}/api/advertiser/faucetpay-ipn`;
    const depositPageUrl = miniAppPageUrl(settings.data.telegram_mini_app_url, depositId);
    const fields = faucetPayCheckoutFields({
      merchantUsername,
      itemDescription: `FaucetX Advertising Balance deposit ${reference}`,
      amount,
      currency: FAUCETPAY_PRICING_CURRENCY,
      reference,
      callbackUrl,
      successUrl: `${depositPageUrl}?checkout=success`,
      cancelUrl: `${depositPageUrl}?checkout=cancelled`,
    });
    const officialBaseUrl = faucetPayBaseUrl(process.env["FAUCETPAY_BASE_URL"]);
    if (officialBaseUrl.origin !== "https://faucetpay.io") {
      throw Object.assign(new Error("FaucetPay checkout must use the official merchant host"), { status: 503 });
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; form-action https://faucetpay.io; base-uri 'none'; frame-ancestors 'none'",
    );
    res.type("html").send(renderFaucetPayCheckoutForm(fields));
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/advertiser/faucetpay-ipn", async (req: Request, res: Response) => {
  try {
    const body = isRecord(req.body) ? req.body : {};
    const tokenValue = body["token"] ?? body["verification_token"] ??
      req.query["token"] ?? req.query["verification_token"];
    const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
    if (!token || token.length > 512) {
      res.status(400).json({ error: "FaucetPay verification token is missing" });
      return;
    }
    const baseUrl = faucetPayBaseUrl(process.env["FAUCETPAY_BASE_URL"]);
    const verificationUrl = new URL(
      `/merchant/get-payment/${encodeURIComponent(token)}`,
      baseUrl,
    );
    const response = await fetch(verificationUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const verifiedResponse: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 400 || response.status === 404) {
        res.status(400).json({ error: "FaucetPay rejected the verification token" });
        return;
      }
      logger.error({ status: response.status }, "FaucetPay payment verification request failed");
      res.status(503).json({ error: "Payment verification is temporarily unavailable" });
      return;
    }
    const reference = faucetPayPaymentReference(verifiedResponse);
    if (!reference || !/^\d{8,10}$/.test(reference)) {
      res.status(400).json({ error: "Verified FaucetPay payment has no valid Deposit Reference" });
      return;
    }
    const admin = getAdminClient();
    const { data: deposit, error: depositError } = await admin
      .from("advertiser_deposits")
      .select("id,amount_usd,payment_method,status,numeric_order_reference")
      .eq("payment_method", "faucetpay")
      .eq("numeric_order_reference", reference)
      .maybeSingle();
    if (depositError) throw Object.assign(new Error("Could not locate FaucetPay deposit"), { status: 503 });
    if (!deposit) {
      res.status(404).json({ error: "FaucetPay Deposit Reference was not found" });
      return;
    }
    const settings = await loadFaucetPaySettings();
    const expectedMerchantUsername = faucetPayMerchantUsername(
      process.env["FAUCETPAY_MERCHANT_USERNAME"] || settings.merchantUsername,
    );
    if (!expectedMerchantUsername) {
      throw Object.assign(new Error("FaucetPay merchant username is not configured"), { status: 503 });
    }
    const payment = verifyFaucetPayPaymentResponse(verifiedResponse, {
      merchantUsername: expectedMerchantUsername,
      depositReference: reference,
      amount: Number(deposit.amount_usd),
      currency: FAUCETPAY_PRICING_CURRENCY,
    });
    if (!payment) {
      res.status(409).json({ error: "Verified FaucetPay payment does not match the deposit" });
      return;
    }
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const metadata = {
      verification_result: "verified",
      merchant_username: payment.merchantUsername,
      transaction_id: payment.transactionId,
      numeric_reference: payment.depositReference,
      pricing_currency: payment.currency,
      verified_amount_usd: payment.amount,
      amount_paid: payment.amountPaid,
      payment_currency: payment.paymentCurrency,
      payer_username: payment.payerUsername,
    };
    const { data: settlement, error: settlementError } = await admin.rpc(
      "settle_faucetpay_advertiser_deposit",
      {
        p_deposit_id: deposit.id,
        p_transaction_id: payment.transactionId,
        p_verification_token_hash: tokenHash,
        p_metadata: metadata,
      },
    );
    if (settlementError) {
      logger.error(
        { deposit_id: deposit.id, code: settlementError.code },
        "FaucetPay deposit settlement failed",
      );
      res.status(503).json({ error: "Payment settlement is temporarily unavailable" });
      return;
    }
    const result = objectResult(settlement);
    if (result["success"] !== true) {
      logger.warn(
        { deposit_id: deposit.id, error_code: result["error_code"] },
        "FaucetPay verified payment was not settled",
      );
      res.status(409).json({ error: "FaucetPay payment could not be matched to the pending deposit" });
      return;
    }
    res.status(200).type("text/plain").send("OK");
  } catch (error) {
    routeError(res, error);
  }
});

export default router;

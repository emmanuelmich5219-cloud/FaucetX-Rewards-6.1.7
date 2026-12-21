import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { getAdminClient, verifyToken } from "../lib/supabaseAdmin.js";
import {
  telegramStarsInvoiceRequest,
} from "../lib/telegram-stars-deposit.js";
import { createTelegramStarsInvoiceLink } from "../lib/telegram-bot.js";
import { telegramInitDataMatchesUser } from "../lib/telegram-web-app-auth.js";
import { logger } from "../lib/logger.js";

const router = Router();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function operationResult(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error("Telegram Stars operation returned an invalid response.");
  return value;
}

function routeError(res: Response, error: unknown): void {
  const status = isRecord(error) && typeof error["status"] === "number"
    ? error["status"] as number
    : 500;
  const message = error instanceof Error ? error.message : "Internal server error";
  logger.error({ status, message }, "Telegram Stars deposit route error");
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

async function ownedDepositDetails(userId: string, depositId: string) {
  if (!UUID_PATTERN.test(depositId)) {
    throw Object.assign(new Error("Deposit reference is invalid"), { status: 400 });
  }
  const admin = getAdminClient();
  const { data, error } = await admin.rpc("get_telegram_stars_deposit_details", {
    p_user_id: userId,
    p_deposit_id: depositId,
  });
  if (error) throw Object.assign(new Error("Could not load Telegram Stars deposit"), { status: 503 });
  const result = operationResult(data);
  if (result["success"] !== true) {
    throw Object.assign(new Error("Telegram Stars deposit not found"), { status: 404 });
  }
  return { admin, result };
}

function resultError(result: JsonRecord, res: Response): void {
  const code = result["code"];
  const status = code === "invalid_amount" ? 400 :
    code === "deposit_not_found" ? 404 :
      code === "provider_disabled" ? 503 :
        code === "advertiser_unavailable" ? 403 : 409;
  const message = code === "invalid_amount"
    ? `Amount must be between $${Number(result["minimum_usd"]).toFixed(2)} and $${Number(result["maximum_usd"]).toFixed(2)} USD, with no more than two decimal places.`
    : code === "invoice_already_created"
      ? "A Telegram Stars invoice already exists for this deposit. Its amount and conversion rate are fixed."
      : code === "invoice_in_progress"
        ? "Your Telegram Stars invoice is being prepared. Wait a moment and try again."
        : code === "stars_amount_out_of_range"
          ? "The calculated Telegram Stars amount exceeds Telegram's supported payment limit."
          : "This Telegram Stars deposit is not available for that operation.";
  res.status(status).json({ error: message });
}

router.get("/ad-deposit/telegram-stars/:depositId", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const { result } = await ownedDepositDetails(userId, String(req.params.depositId));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      deposit: {
        id: result["deposit_id"],
        amount_usd: Number(result["amount_usd"]),
        numeric_reference: result["numeric_reference"],
        status: result["status"],
        minimum_usd: Number(result["minimum_usd"]),
        maximum_usd: Number(result["maximum_usd"]),
        current_stars_per_usd: result["current_stars_per_usd"] === null
          ? null
          : Number(result["current_stars_per_usd"]),
        provider_enabled: result["provider_enabled"] === true,
        invoice_ready: result["invoice_ready"] === true,
        invoice_url: typeof result["invoice_url"] === "string" ? result["invoice_url"] : null,
        invoice_amount_usd: result["invoice_amount_usd"] === null
          ? null
          : Number(result["invoice_amount_usd"]),
        invoice_stars_per_usd: result["invoice_stars_per_usd"] === null
          ? null
          : Number(result["invoice_stars_per_usd"]),
        invoice_stars_amount: result["invoice_stars_amount"] === null
          ? null
          : Number(result["invoice_stars_amount"]),
        invoice_state: result["invoice_state"],
        created_at: result["created_at"],
        confirmed_at: result["confirmed_at"],
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/telegram-stars/:depositId/amount", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const depositId = String(req.params.depositId);
    await ownedDepositDetails(userId, depositId);
    const amount = isRecord(req.body) ? req.body["amount_usd"] : undefined;
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      res.status(400).json({ error: "A valid USD amount is required." });
      return;
    }
    const { data, error } = await getAdminClient().rpc("update_telegram_stars_deposit_amount", {
      p_user_id: userId,
      p_deposit_id: depositId,
      p_amount_usd: amount,
    });
    if (error) throw Object.assign(new Error("Could not update Telegram Stars deposit amount"), { status: 503 });
    const result = operationResult(data);
    if (result["success"] !== true) {
      resultError(result, res);
      return;
    }
    res.json({ success: true, amount_usd: Number(result["amount_usd"]) });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/telegram-stars/:depositId/invoice", async (req: Request, res: Response) => {
  let payload: string | null = null;
  let userId: string | null = null;
  try {
    userId = (await authenticateTelegramMiniApp(req)).userId;
    const depositId = String(req.params.depositId);
    await ownedDepositDetails(userId, depositId);
    const requestedAmount = isRecord(req.body) ? req.body["amount_usd"] : undefined;
    if (typeof requestedAmount !== "number" || !Number.isFinite(requestedAmount)) {
      res.status(400).json({ error: "A valid USD amount is required." });
      return;
    }
    const admin = getAdminClient();
    payload = `fxstars_${randomBytes(32).toString("hex")}`;
    const { data, error } = await admin.rpc("claim_telegram_stars_invoice", {
      p_user_id: userId,
      p_deposit_id: depositId,
      p_amount_usd: requestedAmount,
      p_payload: payload,
    });
    if (error) throw Object.assign(new Error("Could not prepare Telegram Stars invoice"), { status: 503 });
    const result = operationResult(data);
    if (result["success"] !== true) {
      resultError(result, res);
      return;
    }
    if (result["code"] === "existing") {
      if (typeof result["invoice_url"] !== "string") {
        throw Object.assign(new Error("Saved Telegram Stars invoice URL is unavailable"), { status: 503 });
      }
      res.json({
        success: true,
        invoice_url: result["invoice_url"],
        amount_usd: Number(result["amount_usd"]),
        stars_per_usd: Number(result["stars_per_usd"]),
        stars_amount: Number(result["stars_amount"]),
        reused: true,
      });
      return;
    }
    if (
      result["code"] !== "create" ||
      typeof result["payload"] !== "string" ||
      typeof result["numeric_reference"] !== "string"
    ) {
      throw Object.assign(new Error("Telegram Stars invoice reservation is invalid"), { status: 503 });
    }
    payload = result["payload"];
    const invoiceRequest = telegramStarsInvoiceRequest({
      title: "Telegram Stars Deposit",
      description:
        `FaucetX Advertising Balance · ${result["numeric_reference"]} · $${Number(result["amount_usd"]).toFixed(2)} USD · ${Number(result["stars_per_usd"])} Stars/USD · ${Number(result["stars_amount"])} XTR`,
      payload,
      starsAmount: Number(result["stars_amount"]),
    });
    const invoiceUrl = await createTelegramStarsInvoiceLink(invoiceRequest);
    const parsedUrl = new URL(invoiceUrl);
    if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "t.me") {
      throw new Error("Telegram returned an invalid Stars invoice URL.");
    }
    const { data: saved, error: saveError } = await admin.rpc("complete_telegram_stars_invoice_creation", {
      p_user_id: userId,
      p_deposit_id: depositId,
      p_payload: payload,
      p_invoice_url: invoiceUrl,
    });
    if (saveError) throw Object.assign(new Error("Could not save Telegram Stars invoice"), { status: 503 });
    const savedResult = operationResult(saved);
    if (savedResult["success"] !== true || typeof savedResult["invoice_url"] !== "string") {
      throw new Error("Telegram Stars invoice was created but could not be saved.");
    }
    res.json({
      success: true,
      invoice_url: savedResult["invoice_url"],
      amount_usd: Number(savedResult["amount_usd"]),
      stars_per_usd: Number(savedResult["stars_per_usd"]),
      stars_amount: Number(savedResult["stars_amount"]),
      reused: false,
    });
  } catch (error) {
    if (payload && userId) {
        const { error: releaseError } = await getAdminClient().rpc(
          "release_telegram_stars_invoice_creation",
          {
            p_user_id: userId,
            p_deposit_id: String(req.params.depositId),
            p_payload: payload,
          },
        );
        if (releaseError) logger.error({ code: releaseError.code }, "Could not release Telegram Stars invoice creation lease");
    }
    routeError(res, error);
  }
});

export default router;

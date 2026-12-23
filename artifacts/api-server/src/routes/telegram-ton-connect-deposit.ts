import { Router, type Request, type Response } from "express";
import { getAdminClient, verifyToken } from "../lib/supabaseAdmin.js";
import {
  calculateTonCryptoUnits,
  cryptoUnitsToDecimal,
  createTonCenterClient,
  findTonPaymentCandidate,
  friendlyTonAddress,
  normalizeTonAddress,
  resolveUsdtJettonWallet,
  TON_FINALITY_DELAY_SECONDS,
  TON_NATIVE_DECIMALS,
  TON_USDT_DECIMALS,
  TON_USDT_JETTON_MASTER,
  type TonDepositAsset,
  fetchTonUsdPrice,
  tonJettonConnectMessage,
  tonNativeConnectMessage,
} from "../lib/ton-connect-deposit.js";
import { Address, type Transaction } from "@ton/core";
import { telegramInitDataMatchesUser } from "../lib/telegram-web-app-auth.js";
import { tonConnectDepositDetailsForMiniApp } from "../lib/telegram-ton-connect-deposit.js";
import { logger } from "../lib/logger.js";
import { hasValidCronAuthorization } from "../lib/cron-authorization.js";

const router = Router();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function operationResult(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error("TON Connect operation returned an invalid response.");
  return value;
}

function routeError(res: Response, error: unknown): void {
  const status = isRecord(error) && typeof error["status"] === "number"
    ? error["status"] as number
    : 500;
  const message = error instanceof Error ? error.message : "Internal server error";
  logger.error({ status, message }, "TON Connect deposit route error");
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

async function ownedDepositDetails(userId: string, depositId: string): Promise<JsonRecord> {
  if (!UUID_PATTERN.test(depositId)) {
    throw Object.assign(new Error("Deposit reference is invalid"), { status: 400 });
  }
  const { data, error } = await getAdminClient().rpc("get_telegram_ton_connect_deposit", {
    p_user_id: userId,
    p_deposit_id: depositId,
  });
  if (error) throw Object.assign(new Error("Could not load TON Connect deposit"), { status: 503 });
  const result = operationResult(data);
  if (result["success"] !== true) {
    throw Object.assign(new Error("TON Connect deposit not found"), { status: 404 });
  }
  return result;
}

function rpcError(result: JsonRecord, res: Response): void {
  const code = result["code"];
  const status = code === "invalid_amount" ? 400 :
    code === "deposit_not_found" ? 404 :
      code === "provider_disabled" || code === "asset_disabled" ? 503 :
        code === "advertiser_unavailable" ? 403 : 409;
  const message = code === "invalid_amount"
    ? `Amount must be between $${Number(result["minimum_usd"]).toFixed(2)} and $${Number(result["maximum_usd"]).toFixed(2)} USD.`
    : code === "quote_expired"
      ? "This payment quote expired. Refresh the quote before paying."
      : code === "payment_attempt_active"
        ? "A payment attempt is still being verified. Do not send another payment."
        : code === "rate_changed"
          ? "The USDT/USD rate changed. Refresh the quote."
          : code === "crypto_amount_mismatch"
            ? "The payment amount did not pass server verification. Refresh the quote."
            : "This TON Connect deposit is not available for that operation.";
  res.status(status).json({ error: message });
}

function amountString(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw Object.assign(new Error("A USD amount is required."), { status: 400 });
  }
  const amount = String(value).trim();
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) {
    throw Object.assign(new Error("Enter a USD amount with at most two decimal places."), { status: 400 });
  }
  return amount;
}

async function readAccountTransactions(
  accountAddress: string,
  earliestAttemptSeconds: number,
  client: ReturnType<typeof createTonCenterClient>,
): Promise<Transaction[]> {
  const account = Address.parse(accountAddress);
  const allTransactions: Transaction[] = [];
  let cursor: { lt: string; hash: string } | null = null;
  let paginationComplete = false;
  const deadline = Date.now() + 45_000;
  for (let page = 0; page < 100; page += 1) {
    if (Date.now() >= deadline) {
      throw Object.assign(new Error("TON Mainnet indexer verification timed out."), { status: 503 });
    }
    let transactions: Transaction[];
    try {
      transactions = await client.getTransactions(account, {
        limit: 100,
        archival: true,
        ...(cursor ? { lt: cursor.lt, hash: cursor.hash } : {}),
      });
    } catch {
      throw Object.assign(new Error("TON Mainnet transaction provider is temporarily unavailable."), { status: 503 });
    }
    allTransactions.push(...transactions);
    if (transactions.length < 100) {
      paginationComplete = true;
      break;
    }
    const oldest = transactions[transactions.length - 1];
    if (!oldest) {
      throw Object.assign(new Error("TON Mainnet transaction pagination metadata is invalid."), { status: 503 });
    }
    if (oldest.now <= earliestAttemptSeconds - 30) {
      paginationComplete = true;
      break;
    }
    const nextCursor = {
      lt: oldest.lt.toString(),
      hash: oldest.hash().toString("base64"),
    };
    if (cursor?.lt === nextCursor.lt && cursor.hash === nextCursor.hash) {
      throw Object.assign(new Error("TON Mainnet transaction pagination did not advance."), { status: 503 });
    }
    cursor = nextCursor;
  }
  if (!paginationComplete) {
    throw Object.assign(new Error("TON Mainnet verification window exceeded the transaction scan limit."), { status: 503 });
  }
  return allTransactions;
}

function parseTargets(value: unknown): JsonRecord[] {
  if (!Array.isArray(value)) throw new Error("TON verification targets are invalid.");
  return value.filter(isRecord);
}

async function verifyTargets(targets: JsonRecord[]): Promise<{
  checked: number;
  settled: number;
  underpaid: number;
  excessReview: number;
}> {
  if (!targets.length) return { checked: 0, settled: 0, underpaid: 0, excessReview: 0 };
  const totals = { checked: 0, settled: 0, underpaid: 0, excessReview: 0 };
  const targetsByTreasury = new Map<string, JsonRecord[]>();
  for (const target of targets) {
    if (
      typeof target["attempt_id"] !== "string" ||
      (target["asset"] !== "ton" && target["asset"] !== "usdt_ton") ||
      (typeof target["crypto_amount_units"] !== "string" &&
        typeof target["crypto_amount_units"] !== "number") ||
      typeof target["crypto_decimals"] !== "number" ||
      typeof target["treasury_address"] !== "string" ||
      (target["asset"] === "usdt_ton" &&
        (typeof target["jetton_master"] !== "string" ||
          typeof target["sender_jetton_wallet"] !== "string")) ||
      (target["asset"] === "usdt_ton" &&
        target["jetton_master"] !== TON_USDT_JETTON_MASTER) ||
      typeof target["sender_wallet"] !== "string" ||
      typeof target["memo"] !== "string" ||
      typeof target["attempt_created_at"] !== "string" ||
      typeof target["expires_at"] !== "string" ||
      !/^\d+$/.test(String(target["crypto_amount_units"])) ||
      target["crypto_decimals"] !== (target["asset"] === "usdt_ton" ? 6 : 9)
    ) throw new Error("TON payment verification target is invalid.");
    const group = targetsByTreasury.get(target["treasury_address"]) ?? [];
    group.push(target);
    targetsByTreasury.set(target["treasury_address"], group);
  }

  let client: ReturnType<typeof createTonCenterClient>;
  try {
    client = createTonCenterClient();
  } catch {
    throw Object.assign(new Error("TON Mainnet transaction monitoring is not configured."), { status: 503 });
  }
  const tonCenterKey = process.env["TONCENTER_API_KEY"];
  if (!tonCenterKey) {
    throw Object.assign(new Error("TON Mainnet transaction monitoring is not configured."), { status: 503 });
  }

  for (const [treasury, treasuryTargets] of targetsByTreasury) {
    const attemptTimes = treasuryTargets.map((target) => Date.parse(String(target["attempt_created_at"])));
    if (attemptTimes.some((timestamp) => !Number.isFinite(timestamp))) {
      throw new Error("TON payment attempt timestamp is invalid.");
    }
    const earliestAttempt = Math.floor(Math.min(...attemptTimes) / 1000);
    let treasuryJettonWallet: string | undefined;
    if (treasuryTargets.some((target) => target["asset"] === "usdt_ton")) {
      treasuryJettonWallet = normalizeTonAddress(
        await resolveUsdtJettonWallet(treasury, tonCenterKey),
      );
    }

    const accountTargets = new Map<string, JsonRecord[]>();
    for (const target of treasuryTargets) {
      if (target["asset"] === "usdt_ton") {
        const senderJettonWallet = normalizeTonAddress(
          await resolveUsdtJettonWallet(String(target["sender_wallet"]), tonCenterKey),
        );
        if (senderJettonWallet !== normalizeTonAddress(String(target["sender_jetton_wallet"]))) {
          logger.warn(
            { attempt_id: target["attempt_id"] },
            "TON Connect sender Jetton wallet no longer matches the official master",
          );
          continue;
        }
        target["_verified_sender_jetton_wallet"] = senderJettonWallet;
        target["_verified_treasury_jetton_wallet"] = treasuryJettonWallet;
      }
      const accountAddress = target["asset"] === "ton"
        ? treasury
        : String(treasuryJettonWallet);
      const accountGroup = accountTargets.get(accountAddress) ?? [];
      accountGroup.push(target);
      accountTargets.set(accountAddress, accountGroup);
    }

    for (const [accountAddress, paymentTargets] of accountTargets) {
      const paymentAttemptTimes = paymentTargets.map((target) =>
        Date.parse(String(target["attempt_created_at"])),
      );
      const transactions = await readAccountTransactions(
        accountAddress,
        Math.floor(Math.min(...paymentAttemptTimes) / 1000),
        client,
      );
      for (const target of paymentTargets) {
        totals.checked += 1;
        const attemptCreatedAt = Date.parse(String(target["attempt_created_at"]));
        const quoteExpiresAt = Date.parse(String(target["expires_at"]));
        const candidate = findTonPaymentCandidate(transactions, {
          asset: target["asset"] as TonDepositAsset,
          amountUnits: String(target["crypto_amount_units"]),
          treasuryAddress: treasury,
          treasuryJettonWallet: typeof target["_verified_treasury_jetton_wallet"] === "string"
            ? target["_verified_treasury_jetton_wallet"]
            : undefined,
          senderJettonWallet: typeof target["_verified_sender_jetton_wallet"] === "string"
            ? target["_verified_sender_jetton_wallet"]
            : undefined,
          memo: String(target["memo"]),
          notBefore: Math.floor(attemptCreatedAt / 1000) - 30,
          notAfter: Math.floor(quoteExpiresAt / 1000),
        });
        if (!candidate) continue;

        const { data, error } = await getAdminClient().rpc(
          "settle_telegram_ton_connect_payment",
          {
            p_attempt_id: target["attempt_id"],
            p_chain_transaction_id: `${candidate.eventId}:${candidate.actionIndex}`,
            p_action_index: candidate.actionIndex,
            p_asset: candidate.asset,
            p_amount_units: candidate.amountUnits,
            p_sender_wallet: candidate.sender,
            p_recipient_wallet: candidate.recipient,
            p_comment: candidate.comment,
            p_event_timestamp: new Date(candidate.timestamp * 1000).toISOString(),
          },
        );
        if (error) {
          logger.error(
            { code: error.code, attempt_id: target["attempt_id"] },
            "TON Connect payment settlement RPC failed",
          );
          continue;
        }
        if (!isRecord(data) || data["success"] !== true) {
          logger.warn(
            {
              result_code: isRecord(data) ? data["code"] : "invalid_result",
              attempt_id: target["attempt_id"],
            },
            "TON Connect raw transaction did not pass settlement checks",
          );
          continue;
        }
        if (data["code"] === "settled" || data["code"] === "already_processed") totals.settled += 1;
        else if (data["code"] === "underpaid") totals.underpaid += 1;
        else if (data["code"] === "excess_review") totals.excessReview += 1;
      }
    }
  }
  return totals;
}

router.get("/ad-deposit/ton-connect/:depositId", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const deposit = await ownedDepositDetails(userId, String(req.params.depositId));
    let tonPrice: { usd_per_ton: string; provider: string; quoted_at: string } | null = null;
    let priceUnavailable = false;
    if (deposit["ton_enabled"] === true && deposit["status"] === "pending") {
      try {
        const quote = await fetchTonUsdPrice();
        tonPrice = {
          usd_per_ton: quote.usdPerTon,
          provider: quote.provider,
          quoted_at: quote.quotedAt,
        };
      } catch {
        priceUnavailable = true;
      }
    }
    const treasuryAddress = typeof deposit["treasury_address"] === "string"
      ? friendlyTonAddress(deposit["treasury_address"])
      : null;
    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      deposit: {
        ...tonConnectDepositDetailsForMiniApp(deposit),
        treasury_address: treasuryAddress,
        usdt_jetton_master: TON_USDT_JETTON_MASTER,
        ton_price: tonPrice,
        ton_price_unavailable: priceUnavailable,
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/ton-connect/:depositId/quote", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const depositId = String(req.params.depositId);
    const current = await ownedDepositDetails(userId, depositId);
    const body = isRecord(req.body) ? req.body : {};
    const asset = body["asset"];
    if (asset !== "usdt_ton" && asset !== "ton") {
      res.status(400).json({ error: "Select USDT on TON or native TON." });
      return;
    }
    const amountUsd = amountString(body["amount_usd"]);
    let usdPerCoin: string;
    let priceProvider: string;
    if (asset === "usdt_ton") {
      if (typeof current["usdt_usd_rate"] !== "number" &&
          typeof current["usdt_usd_rate"] !== "string") {
        throw Object.assign(new Error("The USDT accounting rate is unavailable."), { status: 503 });
      }
      usdPerCoin = String(current["usdt_usd_rate"]);
      priceProvider = "admin_configured";
    } else {
      let quote;
      try {
        quote = await fetchTonUsdPrice();
      } catch (error) {
        const message = error instanceof Error
          ? error.message
          : "TON/USD price providers could not return a valid current quote.";
        throw Object.assign(new Error(message), { status: 503 });
      }
      usdPerCoin = quote.usdPerTon;
      priceProvider = quote.provider;
    }
    const decimals = asset === "usdt_ton" ? TON_USDT_DECIMALS : TON_NATIVE_DECIMALS;
    const cryptoAmountUnits = calculateTonCryptoUnits(amountUsd, usdPerCoin, decimals);
    const { data, error } = await getAdminClient().rpc("create_telegram_ton_connect_quote", {
      p_user_id: userId,
      p_deposit_id: depositId,
      p_asset: asset,
      p_amount_usd: amountUsd,
      p_usd_per_coin: usdPerCoin,
      p_crypto_amount_units: cryptoAmountUnits.toString(),
      p_price_provider: priceProvider,
    });
    if (error) throw Object.assign(new Error("Could not create TON payment quote"), { status: 503 });
    const result = operationResult(data);
    if (result["success"] !== true) {
      rpcError(result, res);
      return;
    }
    res.json({
      success: true,
      quote: {
        ...result,
        crypto_amount: cryptoUnitsToDecimal(
          String(result["crypto_amount_units"]),
          Number(result["crypto_decimals"]),
        ),
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/ton-connect/:depositId/attempt", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const depositId = String(req.params.depositId);
    const body = isRecord(req.body) ? req.body : {};
    if (typeof body["quote_id"] !== "string" || !UUID_PATTERN.test(body["quote_id"])) {
      res.status(400).json({ error: "A valid TON payment quote is required." });
      return;
    }
    if (typeof body["wallet_address"] !== "string") {
      res.status(400).json({ error: "Connect a TON Mainnet wallet before continuing." });
      return;
    }
    const walletAddress = normalizeTonAddress(body["wallet_address"]);
    const quoteDetails = await ownedDepositDetails(userId, depositId);
    const asset = quoteDetails["quote_id"] === body["quote_id"]
      ? quoteDetails["quote_asset"]
      : null;
    let senderJettonWallet: string | null = null;
    if (asset === "usdt_ton") {
      const tonCenterKey = process.env["TONCENTER_API_KEY"];
      if (!tonCenterKey) throw Object.assign(new Error("USDT wallet resolution is not configured."), { status: 503 });
      senderJettonWallet = normalizeTonAddress(
        await resolveUsdtJettonWallet(walletAddress, tonCenterKey),
      );
    } else if (asset !== "ton") {
      res.status(409).json({ error: "Refresh the payment quote before continuing." });
      return;
    }
    const { data, error } = await getAdminClient().rpc("begin_telegram_ton_connect_attempt", {
      p_user_id: userId,
      p_deposit_id: depositId,
      p_quote_id: body["quote_id"],
      p_sender_wallet: walletAddress,
      p_sender_jetton_wallet: senderJettonWallet,
    });
    if (error) throw Object.assign(new Error("Could not start TON payment attempt"), { status: 503 });
    const result = operationResult(data);
    if (result["success"] !== true) {
      rpcError(result, res);
      return;
    }
    const quoteTreasury = quoteDetails["quote_treasury_address"];
    if (
      typeof result["attempt_id"] !== "string" ||
      typeof result["memo"] !== "string" ||
      typeof quoteTreasury !== "string"
    ) throw Object.assign(new Error("TON payment attempt details are invalid."), { status: 503 });
    const quoteExpiresAt = Date.parse(String(quoteDetails["quote_expires_at"]));
    const nowSeconds = Math.floor(Date.now() / 1000);
    const validUntil = Math.min(
      nowSeconds + 600,
      Math.floor(quoteExpiresAt / 1000),
    );
    if (!Number.isFinite(quoteExpiresAt) || validUntil <= nowSeconds) {
      const { error: updateError } = await getAdminClient().rpc(
        "update_telegram_ton_connect_attempt",
        {
          p_user_id: userId,
          p_attempt_id: result["attempt_id"],
          p_status: "failed",
        },
      );
      if (updateError) {
        throw Object.assign(new Error("Expired payment attempt could not be closed."), { status: 503 });
      }
      throw Object.assign(new Error("This payment quote expired. Refresh the quote before paying."), { status: 409 });
    }

    const message = result["asset"] === "ton"
      ? tonNativeConnectMessage({
          recipient: quoteTreasury,
          amountNano: String(result["amount_units"]),
          memo: result["memo"],
        })
      : tonJettonConnectMessage({
          jettonWallet: String(result["sender_jetton_wallet"]),
          amountNano: "50000000",
          amountUnits: String(result["amount_units"]),
          treasury: quoteTreasury,
          sender: walletAddress,
          memo: result["memo"],
        });
    res.json({
      success: true,
      attempt: {
        id: result["attempt_id"],
        asset: result["asset"],
        memo: result["memo"],
        message,
        network: "-239",
        valid_until: validUntil,
        network_fee_notice: result["asset"] === "ton"
          ? "TON network fees are paid separately."
          : "TON network fees are paid separately. Keep at least 0.05 TON in the connected wallet for the Jetton transfer.",
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/ton-connect/:depositId/attempt/:attemptId/status", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const attemptId = String(req.params.attemptId);
    if (!UUID_PATTERN.test(attemptId)) {
      res.status(400).json({ error: "Payment attempt reference is invalid." });
      return;
    }
    const body = isRecord(req.body) ? req.body : {};
    const status = body["status"];
    if (status !== "submitted" && status !== "cancelled" && status !== "failed") {
      res.status(400).json({ error: "Payment attempt status is invalid." });
      return;
    }
    const { data, error } = await getAdminClient().rpc("update_telegram_ton_connect_attempt", {
      p_user_id: userId,
      p_attempt_id: attemptId,
      p_status: status,
    });
    if (error) throw Object.assign(new Error("Could not update TON payment attempt"), { status: 503 });
    const result = operationResult(data);
    if (result["success"] !== true) {
      rpcError(result, res);
      return;
    }
    res.json({ success: true, status: result["status"] });
  } catch (error) {
    routeError(res, error);
  }
});

router.post("/ad-deposit/ton-connect/:depositId/verify", async (req: Request, res: Response) => {
  try {
    const { userId } = await authenticateTelegramMiniApp(req);
    const depositId = String(req.params.depositId);
    const { data, error } = await getAdminClient().rpc(
      "get_telegram_ton_connect_verification_targets",
      { p_user_id: userId, p_deposit_id: depositId },
    );
    if (error) throw Object.assign(new Error("Could not load TON payment verification state"), { status: 503 });
    const result = operationResult(data);
    if (result["success"] !== true) {
      rpcError(result, res);
      return;
    }
    const targets = parseTargets(result["targets"]);
    // The RPC returns the target array directly for authorized owned deposits.
    const verification = await verifyTargets(targets);
    const deposit = await ownedDepositDetails(userId, depositId);
    res.json({
      success: true,
      verification,
      deposit: {
        status: deposit["status"],
        amount_usd: deposit["amount_usd"],
        payment_status: deposit["payment_status"],
        payment_transaction_id: deposit["payment_transaction_id"],
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

router.get("/internal/ton-connect/verify", async (req: Request, res: Response) => {
  const cronSecret = process.env["CRON_SECRET"];
  if (!cronSecret) {
    logger.error("TON Connect verification worker is not configured: CRON_SECRET is missing");
    res.status(503).json({ error: "TON Connect verification worker is not configured" });
    return;
  }
  if (!hasValidCronAuthorization(req.headers.authorization, cronSecret)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const admin = getAdminClient();
    const { data, error } = await admin.rpc("list_telegram_ton_connect_verification_targets", {
      p_limit: 50,
    });
    if (error) throw new Error("Could not claim TON Connect verification targets");
    const targets = parseTargets(data);
    const verification = await verifyTargets(targets);
    const { error: expiryError } = await admin.rpc("expire_telegram_ton_connect_deposits");
    if (expiryError) throw new Error("Could not expire old TON Connect deposits");
    res.json({ success: true, verification });
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : "Unknown TON verification error" },
      "TON Connect verification worker failed",
    );
    res.status(503).json({ error: "TON Connect verification is temporarily unavailable" });
  }
});

export default router;

import { Router, type IRouter, type Request, type Response } from "express";
import { getAdminClient, verifyToken, requireAdmin } from "../lib/supabaseAdmin.js";
import { logger } from "../lib/logger.js";
import { sendTelegramMessage } from "../lib/telegram-bot.js";
import { notifyWithdrawalApproved } from "../lib/withdrawal-notifications.js";
import { validateTelegramChannelCampaignSettings } from "../lib/telegram-channel-campaign-settings.js";
import { sanitizeAdminPlatformSettings } from "../lib/admin-platform-settings.js";
import {
  telegramBotDepositSettingKeys,
  validateTelegramBotDepositSettings,
} from "../lib/telegram-bot-deposit-settings.js";
import { faucetPayMerchantUsername } from "../lib/faucetpay.js";
import {
  tonConnectDepositSettingKeys,
  validateTonConnectDepositSettings,
} from "../lib/ton-connect-deposit-settings.js";
import { normalizeTonAddress } from "../lib/ton-connect-deposit.js";

const router: IRouter = Router();

// ─── Helpers ────────────────────────────────────────────────────────────────

function handleError(res: Response, err: unknown) {
  const e = err as { status?: number; message?: string };
  const status = e.status ?? 500;
  const message =
    typeof e.message === "string" && e.message.trim()
      ? e.message.trim()
      : "Internal server error";
  logger.error({ status, message }, "Admin route error");
  res.status(status).json({ error: message });
}

// Fields that are managed by the DB and must not be in the update payload
const READONLY_FIELDS = new Set([
  "id",
  "created_at",
  "updated_at",
  "telegram_channel_min_budget_usd",
  "faucetpay_configuration_ready",
  "faucetpay_callback_url",
  "ton_connect_configuration_ready",
  "ton_connect_monitoring_status",
  "ton_connect_usdt_jetton_master",
]);

function adminPlatformSettings(settings: Record<string, unknown>): Record<string, unknown> {
  let callbackUrl: string | null = null;
  const apiUrl = process.env["PUBLIC_API_URL"];
  if (apiUrl) {
    try {
      const parsed = new URL(apiUrl);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        callbackUrl = `${parsed.origin}/api/advertiser/faucetpay-ipn`;
      }
    } catch {
      callbackUrl = null;
    }
  }
  const merchant = faucetPayMerchantUsername(
    process.env["FAUCETPAY_MERCHANT_USERNAME"] || settings["faucetpay_merchant_username"],
  );
  const tonConnectConfigured = Boolean(
    typeof settings["ton_connect_treasury_address"] === "string" &&
    settings["ton_connect_treasury_address"] &&
    process.env["TONCENTER_API_KEY"],
  );
  return {
    ...sanitizeAdminPlatformSettings(settings),
    faucetpay_configuration_ready: Boolean(
      settings["faucetpay_enabled"] === true &&
      merchant &&
      callbackUrl &&
      settings["faucetpay_pricing_currency"] === "USDT",
    ),
    faucetpay_callback_url: callbackUrl,
    ton_connect_configuration_ready: tonConnectConfigured,
    ton_connect_monitoring_status: process.env["TONCENTER_API_KEY"] ? "configured" : "not_configured",
    ton_connect_usdt_jetton_master: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs",
  };
}
const DAILY_MISSION_BOOLEAN_SETTINGS = new Set([
  "daily_missions_enabled",
  "daily_channel_visit_enabled",
  "daily_follow_enabled",
  "daily_reaction_enabled",
  "daily_reaction_webhook_ready",
  "daily_mining_boost_enabled",
  "daily_adsgram_task_enabled",
  "daily_monetag_task_enabled",
  "daily_referral_enabled",
  "daily_referral_repeat",
]);
const DAILY_MISSION_REWARD_SETTINGS = new Set([
  "daily_channel_visit_reward",
  "daily_follow_reward",
  "daily_reaction_reward",
  "daily_mining_boost_reward",
  "daily_adsgram_task_reward",
  "daily_monetag_task_reward",
  "daily_referral_reward",
]);
const DAILY_MISSION_COUNT_SETTINGS = new Set([
  "daily_adsgram_task_daily_limit",
  "daily_monetag_task_daily_limit",
]);
const MINING_BOOLEAN_SETTINGS = new Set(["mining_boost_enabled"]);

const USER_LIST_FIELDS = [
  "id", "telegram_id", "username", "first_name", "last_name", "photo_url",
  "language_code", "wallet_balance", "earned_balance", "promotional_balance",
  "total_earned", "withdrawal_level", "successful_withdrawals_total",
  "last_successful_withdrawal_at", "next_withdrawal_available_at", "upgrade_required",
  "referral_count", "total_mines", "total_ads_watched", "total_tasks_done", "streak_days",
  "is_banned", "is_verified", "faucetx_handle", "wallet_status", "created_at", "updated_at",
  "last_active_at", "risk_score", "risk_level", "risk_reasons",
].join(", ");

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
}

function escapeSearch(value: string): string {
  return value.replace(/[%,_\\]/g, (character) => `\\${character}`);
}

function escapeTelegramHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

async function notifyWithdrawalRejected(
  userId: string,
  withdrawalId: string,
  adminNote: string | null,
): Promise<{ notificationSent: boolean; telegramSent: boolean }> {
  const body = adminNote
    ? `Your withdrawal request has been rejected.\n\nMessage from the admin:\n${adminNote}`
    : "Your withdrawal request has been rejected. Please contact support if you need more information.";

  let notificationSent = false;
  try {
    const { error } = await getAdminClient().from("notifications").insert({
      user_id: userId,
      title: "Withdrawal Rejected",
      body,
      type: "error",
    });
    if (error) {
      logger.error(
        { error: error.message, withdrawal_id: withdrawalId, user_id: userId },
        "Withdrawal rejection notification failed",
      );
    } else {
      notificationSent = true;
    }
  } catch (error) {
    logger.error(
      { error, withdrawal_id: withdrawalId, user_id: userId },
      "Withdrawal rejection notification failed",
    );
  }

  let telegramSent = false;
  try {
    const { data: profile, error } = await getAdminClient()
      .from("profiles")
      .select("telegram_id")
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      logger.error(
        { error: error.message, withdrawal_id: withdrawalId, user_id: userId },
        "Withdrawal rejection Telegram recipient lookup failed",
      );
    } else if (profile?.telegram_id) {
      const telegramBody = adminNote
        ? `Your withdrawal request has been rejected.\n\n<b>Message from the admin:</b>\n${escapeTelegramHtml(adminNote)}`
        : "Your withdrawal request has been rejected. Please contact support if you need more information.";
      telegramSent = await sendTelegramMessage(profile.telegram_id, telegramBody);
      if (!telegramSent) {
        logger.warn(
          { withdrawal_id: withdrawalId, user_id: userId },
          "Withdrawal rejection Telegram message was not delivered",
        );
      }
    } else {
      logger.warn(
        { withdrawal_id: withdrawalId, user_id: userId },
        "Withdrawal rejection Telegram recipient has no Telegram ID",
      );
    }
  } catch (error) {
    logger.error(
      { error, withdrawal_id: withdrawalId, user_id: userId },
      "Withdrawal rejection Telegram delivery failed",
    );
  }

  return { notificationSent, telegramSent };
}

// ─── GET /api/admin/users ─────────────────────────────────────────────────────

router.get("/admin/users", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);

    const admin = getAdminClient();
    const page = parsePositiveInt(req.query.page, 1, 1000000);
    const limit = parsePositiveInt(req.query.limit, 50, 100);
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const filter = typeof req.query.filter === "string" ? req.query.filter : "all";
    const sort = typeof req.query.sort === "string" ? req.query.sort : "newest";
    const sortFields: Record<string, string> = {
      newest: "created_at", oldest: "created_at", last_active: "last_active_at",
      earned: "earned_balance", promotional: "promotional_balance", total_balance: "wallet_balance",
      referrals: "referral_count", earned_total: "total_earned", withdrawals: "successful_withdrawals_total",
    };
    const sortField = sortFields[sort] ?? "created_at";
    const ascending = sort === "oldest";
    const now = Date.now();
    const monthlySince = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
    const weeklySince = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
    const dailySince = new Date(now - 24 * 60 * 60 * 1000).toISOString();

    let query = admin.from("profiles").select(USER_LIST_FIELDS, { count: "exact" });
    if (search) {
      const escaped = escapeSearch(search);
      const telegramId = /^\\d+$/.test(search) ? search : "-1";
      query = query.or(`username.ilike.%${escaped}%,first_name.ilike.%${escaped}%,last_name.ilike.%${escaped}%,faucetx_handle.ilike.%${escaped}%,telegram_id.eq.${telegramId}`);
    }

    switch (filter) {
      case "active": query = query.gte("last_active_at", monthlySince).eq("is_banned", false); break;
      case "inactive": query = query.or(`last_active_at.is.null,last_active_at.lt.${monthlySince}`); break;
      case "suspended": query = query.eq("is_banned", true); break;
      case "suspicious": query = query.in("risk_level", ["restricted", "manual_review"]); break;
      case "verified": query = query.eq("is_verified", true); break;
      case "unverified": query = query.eq("is_verified", false); break;
      case "has_earned": query = query.gt("earned_balance", 0); break;
      case "has_promotional": query = query.gt("promotional_balance", 0); break;
      case "zero_balance": query = query.eq("wallet_balance", 0); break;
      case "has_referrals": query = query.gt("referral_count", 0); break;
      case "level_0": case "level_1": case "level_2": case "level_3": case "level_4": case "level_5":
        query = query.eq("withdrawal_level", Number(filter.slice(-1))); break;
      case "withdrawal_cooldown": query = query.gt("next_withdrawal_available_at", new Date().toISOString()); break;
      case "new_today": query = query.gte("created_at", new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString()); break;
    }

    const from = (page - 1) * limit;
    const { data, error, count } = await query
      .order(sortField, { ascending, nullsFirst: false })
      .range(from, from + limit - 1);
    if (error) throw Object.assign(new Error(error.message), { status: 500 });

    const { data: stats, error: statsError } = await admin.rpc("get_admin_user_statistics", {
      p_admin_id: user.id,
      p_weekly_since: weeklySince,
      p_daily_since: dailySince,
    });
    if (statsError) throw Object.assign(new Error(statsError.message), { status: 500 });

    res.json({ users: data ?? [], page, limit, total: count ?? 0, has_more: (count ?? 0) > from + limit, stats: stats ?? null });
  } catch (err) {
    handleError(res, err);
  }
});

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

router.get("/admin/users/:userId/activity", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);
    const userId = String(req.params.userId ?? "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }

    const page = parsePositiveInt(req.query.page, 1, 1000000);
    const limit = parsePositiveInt(req.query.limit, 50, 50);
    const params = {
      p_admin_id: user.id,
      p_user_id: userId,
      p_page: page,
      p_limit: limit,
      p_activity_type: typeof req.query.activity_type === "string" ? req.query.activity_type : "all",
      p_balance_type: typeof req.query.balance_type === "string" ? req.query.balance_type : "all",
      p_status: typeof req.query.status === "string" ? req.query.status : "all",
      p_since: typeof req.query.since === "string" ? req.query.since : null,
      p_until: typeof req.query.until === "string" ? req.query.until : null,
      p_search: typeof req.query.search === "string" ? req.query.search.slice(0, 100) : null,
      p_amount_sort: typeof req.query.amount_sort === "string" ? req.query.amount_sort : "newest",
    };
    const admin = getAdminClient();
    const { error: auditError } = await admin.from("audit_logs").insert({
      actor_id: user.id,
      action: "admin_view_user_history",
      target_type: "profile",
      target_id: userId,
      details: {
        page,
        activity_type: params.p_activity_type,
        balance_type: params.p_balance_type,
        status: params.p_status,
        format: req.query.format === "csv" ? "csv" : "json",
      },
      ip_address: req.ip ?? null,
      user_agent: req.get("user-agent") ?? null,
    });
    if (auditError) throw Object.assign(new Error("Unable to record admin history access"), { status: 500 });

    const fetchPage = async (requestedPage: number) => {
      if (params.p_activity_type === "account_activity" || params.p_activity_type === "faucetx_pay") {
        const { data: summaryData, error: summaryError } = await admin.rpc("get_admin_user_activity", {
          ...params,
          p_page: 1,
          p_limit: 1,
          p_activity_type: "all",
          p_balance_type: "all",
          p_status: "all",
          p_since: null,
          p_until: null,
          p_search: null,
          p_amount_sort: "newest",
        });
        if (summaryError) {
          const status = summaryError.code === "42501" ? 403 : summaryError.code === "P0002" ? 404 : 500;
          throw Object.assign(new Error(summaryError.message), { status });
        }

        if (params.p_activity_type === "account_activity") {
          let query = admin.from("account_risk_contexts")
            .select("id,user_id,event_type,created_at", { count: "exact" })
            .eq("user_id", userId);
          if (params.p_since) query = query.gte("created_at", params.p_since);
          if (params.p_until) query = query.lt("created_at", params.p_until);
          if (params.p_search) {
            const term = escapeSearch(params.p_search).replace(/[(),]/g, " ");
            const uuidSearch = /^[0-9a-f-]{36}$/i.test(params.p_search) ? `id.eq.${params.p_search},` : "";
            query = query.or(`${uuidSearch}event_type.ilike.%${term}%`);
          }
          const offset = (requestedPage - 1) * limit;
          const { data, error, count } = await query.order("created_at", { ascending: false }).range(offset, offset + limit - 1);
          if (error) throw Object.assign(new Error(error.message), { status: 500 });
          const rows = (data ?? []).map((row) => ({
            id: row.id,
            user_id: row.user_id,
            type: "account_activity",
            description: row.event_type,
            amount: 0,
            balance_type: null,
            ledger_status: "recorded",
            reference_id: null,
            created_at: row.created_at,
            metadata: { event_type: row.event_type },
            reversals: [],
            related_original: null,
          }));
          const total = count ?? 0;
          return { page: requestedPage, limit, total, pages: Math.ceil(total / limit), rows, summary: (summaryData as any)?.summary ?? {} };
        }

        if (params.p_balance_type !== "all" || !["all", "completed", "pending", "failed", "rejected"].includes(params.p_status)) {
          return { page: requestedPage, limit, total: 0, pages: 0, rows: [], summary: (summaryData as any)?.summary ?? {} };
        }

        let query = admin.from("fcx_transactions")
          .select("id,user_id,type,amount,description,reference_id,counterparty_id,counterparty_handle,counterparty_name,status,note,created_at", { count: "exact" })
          .eq("user_id", userId)
          .in("type", ["transfer_in", "transfer_out"]);
        if (params.p_since) query = query.gte("created_at", params.p_since);
        if (params.p_until) query = query.lt("created_at", params.p_until);
        if (params.p_status !== "all") query = query.eq("status", params.p_status === "rejected" ? "failed" : params.p_status);
        if (params.p_search) {
          const term = escapeSearch(params.p_search).replace(/[(),]/g, " ");
          const uuidSearch = /^[0-9a-f-]{36}$/i.test(params.p_search) ? `id.eq.${params.p_search},` : "";
          query = query.or(`${uuidSearch}description.ilike.%${term}%,reference_id.ilike.%${term}%,counterparty_handle.ilike.%${term}%,counterparty_name.ilike.%${term}%,note.ilike.%${term}%`);
        }
        const ascending = params.p_amount_sort === "lowest";
        const offset = (requestedPage - 1) * limit;
        const { data, error, count } = await query
          .order(params.p_amount_sort === "newest" ? "created_at" : "amount", { ascending: params.p_amount_sort === "newest" ? false : ascending })
          .order("created_at", { ascending: false })
          .range(offset, offset + limit - 1);
        if (error) throw Object.assign(new Error(error.message), { status: 500 });
        const rows = (data ?? []).map((row) => ({
          id: row.id,
          user_id: row.user_id,
          type: "faucetx_pay",
          description: row.description,
          amount: row.amount,
          balance_type: null,
          ledger_status: row.status,
          reference_id: row.reference_id,
          created_at: row.created_at,
          updated_at: null,
          metadata: {
            provider: "FaucetX Pay",
            counterparty_id: row.counterparty_id,
            counterparty_handle: row.counterparty_handle,
            counterparty_name: row.counterparty_name,
            note: row.note,
          },
          reversals: [],
          related_original: null,
        }));
        const total = count ?? 0;
        return { page: requestedPage, limit, total, pages: Math.ceil(total / limit), rows, summary: (summaryData as any)?.summary ?? {} };
      }

      const { data, error } = await admin.rpc("get_admin_user_activity", { ...params, p_page: requestedPage });
      if (error) {
        const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 500;
        throw Object.assign(new Error(error.message), { status });
      }
      return data as { page: number; limit: number; total: number; pages: number; rows: Array<Record<string, unknown>>; summary: Record<string, unknown> };
    };

    if (req.query.format === "csv") {
      res.status(200);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="user-${userId}-history.csv"`);
      res.write("Transaction ID,Date,Source,Description,Amount,Balance Type,Status,Reference,Provider,Provider Transaction ID,Related Activity ID\r\n");
      let exportPage = 1;
      let pageCount = 1;
      while (exportPage <= pageCount) {
        const result = await fetchPage(exportPage);
        pageCount = Number(result.pages ?? 0);
        for (const row of result.rows ?? []) {
          const metadata = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
          const source = String(row.type ?? "other");
          res.write([
            row.id, row.created_at, source, row.description, row.amount,
            row.balance_type, row.ledger_status, row.reference_id,
            metadata.provider, metadata.provider_transaction_id,
            metadata.task_id ?? metadata.survey_id ?? metadata.session_id,
          ].map(csvCell).join(",") + "\r\n");
        }
        exportPage += 1;
      }
      res.end();
      return;
    }

    const result = await fetchPage(page);
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/users/:userId/crypto-ledger", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);
    const userId = String(req.params.userId ?? "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }

    const admin = getAdminClient();
    const { error: auditError } = await admin.from("audit_logs").insert({
      actor_id: user.id,
      action: "admin_view_user_crypto_ledger",
      target_type: "profile",
      target_id: userId,
      details: { limit: 500 },
      ip_address: req.ip ?? null,
      user_agent: req.get("user-agent") ?? null,
    });
    if (auditError) throw Object.assign(new Error("Unable to record admin crypto history access"), { status: 500 });

    const { data, error } = await admin.rpc("get_user_balance_ledger_history", {
      p_user_id: userId,
      p_limit: 500,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 500;
      throw Object.assign(new Error(error.message), { status });
    }

    const ledger = data as { balances?: { crypto?: Record<string, number> }; history?: Array<Record<string, unknown>> } | null;
    const balances = ledger?.balances?.crypto ?? {};
    const { data: deductionAudits, error: deductionError } = await admin
      .from("wallet_audit_logs")
      .select("id, details, created_at")
      .eq("user_id", userId)
      .eq("action", "admin_crypto_balance_deduction")
      .order("created_at", { ascending: false })
      .limit(500);
    if (deductionError) throw Object.assign(new Error(deductionError.message), { status: 500 });

    const deductionHistory = (deductionAudits ?? []).map((entry) => {
      const details = entry.details && typeof entry.details === "object"
        ? entry.details as Record<string, unknown>
        : {};
      return {
        entry_id: entry.id,
        created_at: entry.created_at,
        asset: String(details.currency ?? ""),
        entry_type: "admin_deduction",
        amount: Number(details.amount ?? 0),
        status: "completed",
        reference_id: entry.id,
        description: String(details.reason ?? "Admin balance deduction"),
      };
    });
    const history = [
      ...(ledger?.history ?? []).filter((entry) => entry.asset !== "FCX"),
      ...deductionHistory,
    ].sort((left, right) => String(right.created_at).localeCompare(String(left.created_at))).slice(0, 500);

    res.json({
      balances: {
        USDT: Number(balances.USDT ?? 0),
        USDC: Number(balances.USDC ?? 0),
        TON: Number(balances.TON ?? 0),
      },
      history,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/withdrawal-levels", async (_req: Request, res: Response) => {
  try {
    const admin = getAdminClient();
    const { data, error } = await admin
      .from("withdrawal_level_settings")
      .select("*")
      .order("level", { ascending: true });

    if (error) throw Object.assign(new Error(error.message), { status: 500 });
    res.json({ levels: data ?? [] });
  } catch (err) {
    handleError(res, err);
  }
});

router.put("/admin/withdrawal-levels", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);

    const admin = getAdminClient();
    const incoming = Array.isArray(req.body) ? req.body : [req.body];

    if (!incoming.length) {
      res.status(400).json({ error: "No withdrawal level settings to save" });
      return;
    }

    const normalized = incoming.map((level: any) => {
      const lvl = Number(level.level ?? level.id ?? 0);
      const min = Number(level.minimum_withdrawal ?? 0);
      const max = Number(level.maximum_withdrawal ?? min);
      const cooldownHours = Number(level.cooldown_hours ?? 24);
      const quota = Number(level.withdrawals_before_upgrade ?? 5);
      const required = Number(level.required_active_referrals ?? 0);

      if (!Number.isFinite(lvl) || lvl < 0 || lvl > 5) {
        throw Object.assign(new Error("Invalid withdrawal level"), { status: 400 });
      }
      if (!Number.isFinite(min) || min <= 0) {
        throw Object.assign(new Error("Minimum withdrawal must be greater than 0"), { status: 400 });
      }
      if (!Number.isFinite(max) || max < min) {
        throw Object.assign(new Error("Maximum withdrawal must be greater than or equal to the minimum"), { status: 400 });
      }
      if (!Number.isFinite(cooldownHours) || cooldownHours <= 0) {
        throw Object.assign(new Error("Cooldown must be greater than 0 hours"), { status: 400 });
      }
      if (!Number.isFinite(quota) || quota < 1) {
        throw Object.assign(new Error("Withdrawals before upgrade must be at least 1"), { status: 400 });
      }
      if (!Number.isFinite(required) || required < 0) {
        throw Object.assign(new Error("Required active referrals must be at least 0"), { status: 400 });
      }

      return {
        level: lvl,
        minimum_withdrawal: min,
        maximum_withdrawal: max,
        cooldown_hours: cooldownHours,
        withdrawals_before_upgrade: lvl === 5 ? 999999 : quota,
        required_active_referrals: lvl === 5 ? 0 : required,
        active: true,
      };
    });

    for (const row of normalized) {
      const { error } = await admin
        .from("withdrawal_level_settings")
        .upsert({ ...row }, { onConflict: "level" });

      if (error) throw Object.assign(new Error(error.message), { status: 500 });
    }

    const { data: fresh, error: fetchErr } = await admin
      .from("withdrawal_level_settings")
      .select("*")
      .order("level", { ascending: true });

    if (fetchErr) throw Object.assign(new Error(fetchErr.message), { status: 500 });
    res.json({ success: true, levels: fresh ?? [] });
  } catch (err) {
    handleError(res, err);
  }
});

// ─── PUT /api/admin/settings ─────────────────────────────────────────────────

router.put("/admin/settings", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);

    const admin = getAdminClient();
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "Settings payload must be a JSON object" });
      return;
    }

    // Strip server-managed columns
    const payload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
      if (!READONLY_FIELDS.has(k)) payload[k] = v;
    }

    if (telegramBotDepositSettingKeys.some((key) => key in payload)) {
      const { data: current, error: settingsError } = await admin
        .from("platform_settings")
        .select("bot_crypto_enabled,bot_crypto_min_deposit_usd,bot_crypto_max_deposit_usd,faucetpay_enabled,faucetpay_merchant_username,faucetpay_pricing_currency,bot_faucetpay_min_deposit_usd,bot_faucetpay_max_deposit_usd,bot_card_min_deposit_usd,telegram_stars_enabled,telegram_stars_per_usd,bot_telegram_stars_min_deposit_usd,bot_telegram_stars_max_deposit_usd,bot_ton_connect_min_deposit_usd")
        .eq("id", 1)
        .single();
      if (settingsError || !current) {
        throw Object.assign(new Error("Could not load current Bot Deposit Methods settings"), { status: 500 });
      }
      const validationError = validateTelegramBotDepositSettings(payload, current);
      if (validationError) {
        throw Object.assign(new Error(validationError), { status: 400 });
      }
      const nextFaucetPayEnabled = typeof payload["faucetpay_enabled"] === "boolean"
        ? payload["faucetpay_enabled"]
        : current.faucetpay_enabled;
      const nextFaucetPayMerchant = faucetPayMerchantUsername(
        process.env["FAUCETPAY_MERCHANT_USERNAME"] ||
          payload["faucetpay_merchant_username"] ||
          current.faucetpay_merchant_username,
      );
      if (nextFaucetPayEnabled && !nextFaucetPayMerchant) {
        throw Object.assign(new Error("Configure a valid FaucetPay merchant username before enabling deposits"), { status: 400 });
      }
    }
    if (tonConnectDepositSettingKeys.some((key) => key in payload)) {
      const { data: current, error: settingsError } = await admin
        .from("platform_settings")
        .select("*")
        .eq("id", 1)
        .single();
      if (settingsError || !current) {
        throw Object.assign(new Error("Could not load current TON Connect settings"), { status: 500 });
      }
      const currentSettings: Record<string, unknown> = Object.assign({}, current);
      const validationError = validateTonConnectDepositSettings(payload, currentSettings, {
        tonCenterApiKeyPresent: Boolean(process.env["TONCENTER_API_KEY"]),
      });
      if (validationError) {
        throw Object.assign(new Error(validationError), { status: 400 });
      }
      const treasury = payload["ton_connect_treasury_address"] ??
        currentSettings["ton_connect_treasury_address"];
      if (typeof treasury === "string" && treasury.trim()) {
        payload["ton_connect_treasury_address"] = normalizeTonAddress(treasury.trim());
      }
    }

    const channelCampaignSettingKeys = [
      "telegram_channel_global_cpc_usd",
      "telegram_channel_user_reward_usd",
      "telegram_channel_base_commission_usd",
      "telegram_channel_geography_surcharge_usd",
      "telegram_chat_minimum_cpc_usd",
      "telegram_chat_platform_charge_usd",
      "telegram_bot_minimum_cpc_usd",
      "telegram_bot_platform_charge_usd",
      "telegram_channel_default_retention_hours",
      "minimum_campaign_budget_usd",
      "telegram_channel_max_budget_usd",
      "telegram_channel_min_participants",
      "telegram_channel_max_participants",
      "telegram_channel_min_retention_hours",
      "telegram_channel_max_retention_hours",
    ];
    if (channelCampaignSettingKeys.some((key) => key in payload)) {
      if (
        "minimum_campaign_budget_usd" in payload &&
        (typeof payload["minimum_campaign_budget_usd"] !== "number" ||
          !Number.isFinite(payload["minimum_campaign_budget_usd"]))
      ) {
        throw Object.assign(new Error("Minimum campaign budget must be a positive USD amount"), { status: 400 });
      }
      const { data: current, error: settingsError } = await admin
        .from("platform_settings")
        .select(channelCampaignSettingKeys.join(","))
        .eq("id", 1)
        .single();
      if (settingsError || !current) {
        throw Object.assign(new Error("Could not load current Telegram Channel campaign settings"), { status: 500 });
      }
      const validationError = validateTelegramChannelCampaignSettings(
        Object.assign({}, current, payload),
      );
      if (validationError) {
        throw Object.assign(new Error(validationError), { status: 400 });
      }
    }

    for (const key of DAILY_MISSION_BOOLEAN_SETTINGS) {
      if (key in payload && typeof payload[key] !== "boolean") {
        throw Object.assign(new Error(`${key} must be a boolean`), { status: 400 });
      }
    }
    if ("nowpayments_enabled" in payload && typeof payload["nowpayments_enabled"] !== "boolean") {
      throw Object.assign(new Error("nowpayments_enabled must be a boolean"), { status: 400 });
    }
    for (const key of MINING_BOOLEAN_SETTINGS) {
      if (key in payload && typeof payload[key] !== "boolean") {
        throw Object.assign(new Error(`${key} must be a boolean`), { status: 400 });
      }
    }
    for (const key of DAILY_MISSION_REWARD_SETTINGS) {
      if (key in payload) {
        const value = payload[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
          throw Object.assign(new Error(`${key} must be a valid non-negative FCX amount`), { status: 400 });
        }
      }
    }
    for (const key of DAILY_MISSION_COUNT_SETTINGS) {
      if (
        key in payload &&
        (typeof payload[key] !== "number" ||
          !Number.isInteger(payload[key]) ||
          Number(payload[key]) < 1 ||
          Number(payload[key]) > 10)
      ) {
        throw Object.assign(
          new Error(`${key} must be a whole number between 1 and 10`),
          { status: 400 },
        );
      }
    }
    if ("bot_admin_mode" in payload && typeof payload["bot_admin_mode"] !== "boolean") {
      throw Object.assign(new Error("bot_admin_mode must be a boolean"), { status: 400 });
    }
    if ("bot_test_mode" in payload && typeof payload["bot_test_mode"] !== "boolean") {
      throw Object.assign(new Error("bot_test_mode must be a boolean"), { status: 400 });
    }
    if ("bot_test_mode" in payload || payload["bot_admin_mode"] === false) {
      const { data: current, error: modeError } = await admin
        .from("platform_settings")
        .select("bot_admin_mode,bot_test_mode")
        .eq("id", 1)
        .single();
      if (modeError || !current) {
        throw Object.assign(new Error("Could not verify Telegram Bot Admin Mode settings"), { status: 500 });
      }
      const nextAdminMode = typeof payload["bot_admin_mode"] === "boolean"
        ? payload["bot_admin_mode"]
        : current.bot_admin_mode;
      const nextTestMode = typeof payload["bot_test_mode"] === "boolean"
        ? payload["bot_test_mode"]
        : current.bot_test_mode;
      if (nextTestMode && !nextAdminMode) {
        throw Object.assign(new Error("Test Mode requires Bot Admin Mode to be ON"), { status: 400 });
      }
    }
    if ("daily_follow_signup_window_days" in payload) {
      const value = payload["daily_follow_signup_window_days"];
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 30) {
        throw Object.assign(new Error("New-user eligibility window must be between 1 and 30 days"), { status: 400 });
      }
    }
    if ("daily_channel_visit_duration_seconds" in payload) {
      const value = payload["daily_channel_visit_duration_seconds"];
      if (typeof value !== "number" || !Number.isInteger(value) || value < 5 || value > 300) {
        throw Object.assign(new Error("Channel visit countdown must be between 5 and 300 seconds"), { status: 400 });
      }
    }
    if ("daily_channel_visit_url" in payload) {
      const value = payload["daily_channel_visit_url"];
      if (typeof value !== "string") {
        throw Object.assign(new Error("Channel visit URL must be text"), { status: 400 });
      }
      const visitUrl = value.trim();
      if (visitUrl) {
        let parsed: URL;
        try {
          parsed = new URL(visitUrl);
        } catch {
          throw Object.assign(new Error("Channel visit URL must be an HTTPS FaucetX Telegram channel link"), { status: 400 });
        }
        if (
          parsed.protocol !== "https:" ||
          parsed.hostname.toLowerCase() !== "t.me" ||
          parsed.username ||
          parsed.password ||
          parsed.search ||
          parsed.hash ||
          !/^\/faucetx_officials(?:\/\d{1,20})?\/?$/i.test(parsed.pathname)
        ) {
          throw Object.assign(new Error("Channel visit URL must match https://t.me/FaucetX_officials or a post in that channel"), { status: 400 });
        }
      }
      payload["daily_channel_visit_url"] = visitUrl;
    }
    if (
      "earning_ads_maintenance_mode" in payload &&
      typeof payload["earning_ads_maintenance_mode"] !== "boolean"
    ) {
      throw Object.assign(new Error("Earnings & Ads maintenance mode must be a boolean"), { status: 400 });
    }
    if ("daily_follow_chat_id" in payload) {
      const value = payload["daily_follow_chat_id"];
      if (typeof value !== "string" || (value.trim() && !/^(?:-?\d+|@[A-Za-z0-9_]{5,})$/.test(value.trim()))) {
        throw Object.assign(new Error("Channel target must be a numeric Telegram chat ID or @username"), { status: 400 });
      }
      payload["daily_follow_chat_id"] = value.trim();
    }
    if ("daily_reaction_post_id" in payload) {
      const value = payload["daily_reaction_post_id"];
      if (typeof value !== "string" || (value.trim() && !/^\d{1,20}$/.test(value.trim()))) {
        throw Object.assign(new Error("Target channel post ID must be a numeric Telegram message ID"), { status: 400 });
      }
      payload["daily_reaction_post_id"] = value.trim();
    }
    if ("daily_reaction_chat_id" in payload) {
      const value = payload["daily_reaction_chat_id"];
      if (typeof value !== "string" || (value.trim() && !/^-100\d{6,}$/.test(value.trim()))) {
        throw Object.assign(new Error("Reaction channel ID must be a numeric Telegram channel ID beginning with -100"), { status: 400 });
      }
      payload["daily_reaction_chat_id"] = value.trim();
    }
    if ("daily_reaction_post_url" in payload) {
      const value = payload["daily_reaction_post_url"];
      if (typeof value !== "string") {
        throw Object.assign(new Error("Reaction post URL must be text"), { status: 400 });
      }
      const postUrl = value.trim();
      if (postUrl) {
        let parsed: URL;
        try {
          parsed = new URL(postUrl);
        } catch {
          throw Object.assign(new Error("Reaction post URL must be an HTTPS t.me link"), { status: 400 });
        }
        const path = parsed.pathname.split("/").filter(Boolean);
        const expectedPostId = typeof payload["daily_reaction_post_id"] === "string"
          ? payload["daily_reaction_post_id"]
          : undefined;
        if (
          parsed.protocol !== "https:" ||
          parsed.hostname.toLowerCase() !== "t.me" ||
          parsed.username ||
          parsed.password ||
          parsed.search ||
          parsed.hash ||
          path.length !== 2 ||
          path[0]?.toLowerCase() !== "faucetx_officials" ||
          !/^\d{1,20}$/.test(path[1] ?? "") ||
          (expectedPostId !== undefined && path[1] !== expectedPostId)
        ) {
          throw Object.assign(new Error("Reaction post URL must match https://t.me/FaucetX_officials/<configured post ID>"), { status: 400 });
        }
      }
      payload["daily_reaction_post_url"] = postUrl;
    }
    if ("daily_reaction_required_emoji" in payload) {
      const value = payload["daily_reaction_required_emoji"];
      if (typeof value !== "string" || value.trim().length < 1 || value.trim().length > 64) {
        throw Object.assign(new Error("Required Telegram reaction must be 1–64 characters"), { status: 400 });
      }
      payload["daily_reaction_required_emoji"] = value.trim();
    }

    if ("adsgram_task_block_id" in payload) {
      const value = payload["adsgram_task_block_id"];
      if (typeof value !== "string") {
        throw Object.assign(new Error("Adsgram Task Block ID must be text"), { status: 400 });
      }
      const blockId = value.trim();
      if (blockId && !/^task-\d+$/.test(blockId)) {
        throw Object.assign(new Error("Adsgram Task Block ID must use the format task-123"), { status: 400 });
      }
      payload["adsgram_task_block_id"] = blockId;
    }

    if ("telegram_mini_app_url" in payload) {
      const value = payload["telegram_mini_app_url"];
      let parsed: URL;
      try {
        parsed = new URL(typeof value === "string" ? value : "");
      } catch {
        throw Object.assign(new Error("Telegram Mini App URL must be a valid HTTPS URL"), { status: 400 });
      }
      if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
        throw Object.assign(new Error("Telegram Mini App URL must be a valid HTTPS URL"), { status: 400 });
      }
      payload["telegram_mini_app_url"] = parsed.toString();
    }

    if (Object.keys(payload).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const { error } = await admin
      .from("platform_settings")
      .update(payload)
      .eq("id", 1);

    if (error) {
      throw Object.assign(new Error(error.message), { status: 500 });
    }

    // Return the fresh row
    const { data: fresh, error: fetchErr } = await admin
      .from("platform_settings")
      .select("*")
      .eq("id", 1)
      .single();

    if (fetchErr || !fresh) {
      throw Object.assign(new Error("Saved but failed to fetch updated row"), {
        status: 500,
      });
    }

    res.json({ success: true, settings: adminPlatformSettings(fresh) });
  } catch (err) {
    handleError(res, err);
  }
});

// ─── GET /api/admin/withdrawals ────────────────────────────────────────────────

router.get("/admin/payout-totals", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);

    const admin = getAdminClient();
    const pageSize = 1000;
    const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    let offset = 0;
    let fcxCount = 0;
    let totalUsd = 0;
    let weeklyUsd = 0;

    while (true) {
      const { data, count, error } = await admin
        .from("withdrawal_requests")
        .select("amount_usd, processed_at", { count: "exact" })
        .in("status", ["approved", "paid", "completed"])
        .order("id")
        .range(offset, offset + pageSize - 1);
      if (error) throw Object.assign(new Error(error.message), { status: 500 });

      const payouts = data ?? [];
      for (const payout of payouts) {
        const amountUsd = Number(payout.amount_usd ?? 0);
        totalUsd += amountUsd;
        if (payout.processed_at && new Date(payout.processed_at) >= weekStart) weeklyUsd += amountUsd;
      }
      fcxCount = count ?? fcxCount;
      if (payouts.length < pageSize) break;
      offset += pageSize;
    }

    offset = 0;
    let cryptoCount = 0;
    while (true) {
      const { data, count, error } = await admin
        .from("crypto_withdrawal_requests")
        .select("amount, currency, processed_at", { count: "exact" })
        .eq("status", "completed")
        .order("id")
        .range(offset, offset + pageSize - 1);
      if (error) throw Object.assign(new Error(error.message), { status: 500 });

      const payouts = data ?? [];
      totalUsd += payouts.reduce((sum, payout) => {
        const currency = String(payout.currency).toUpperCase();
        return sum + (currency === "USDT" || currency === "USDC" ? Number(payout.amount ?? 0) : 0);
      }, 0);
      weeklyUsd += payouts.reduce((sum, payout) => {
        const currency = String(payout.currency).toUpperCase();
        if ((currency !== "USDT" && currency !== "USDC") || !payout.processed_at || new Date(payout.processed_at) < weekStart) return sum;
        return sum + Number(payout.amount ?? 0);
      }, 0);
      cryptoCount = count ?? cryptoCount;
      if (payouts.length < pageSize) break;
      offset += pageSize;
    }

    res.json({ total_payouts: fcxCount + cryptoCount, total_payout_usd: totalUsd, weekly_payout_usd: weeklyUsd });
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/withdrawals", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);

    const requestedStatus = typeof req.query.status === "string" ? req.query.status : "pending";
    const allowedStatuses = new Set(["pending", "completed", "paid", "rejected", "all"]);
    if (!allowedStatuses.has(requestedStatus)) {
      res.status(400).json({ error: "Invalid withdrawal status filter" });
      return;
    }

    const admin = getAdminClient();
    const [legacyResult, cryptoResult] = await Promise.all([
      admin
        .from("withdrawal_requests")
        .select("*, profiles!withdrawal_requests_user_id_fkey(first_name, username)")
        .order("created_at", { ascending: false })
        .limit(100),
      admin
        .from("crypto_withdrawal_requests")
        .select("*, profiles!crypto_withdrawal_requests_user_id_fkey(first_name, username)")
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

    if (legacyResult.error) {
      throw Object.assign(new Error(legacyResult.error.message), { status: 500 });
    }
    if (cryptoResult.error) {
      throw Object.assign(new Error(cryptoResult.error.message), { status: 500 });
    }

    const legacyWithdrawals = (legacyResult.data ?? []).map((withdrawal) => ({
      ...withdrawal,
      record_type: "fcx" as const,
      source_status: withdrawal.status,
      status: withdrawal.status === "approved" ? "paid" : withdrawal.status,
      amount_fcx: Number(withdrawal.amount_fcx),
      amount_usd: Number(withdrawal.amount_usd),
      amount: null,
      network: null,
    }));

    const cryptoWithdrawals = (cryptoResult.data ?? []).map((withdrawal) => ({
      ...withdrawal,
      record_type: "crypto" as const,
      source_status: withdrawal.status,
      status:
        withdrawal.status === "completed"
          ? "paid"
          : withdrawal.status,
      amount: Number(withdrawal.amount),
      amount_fcx: null,
      amount_usd: null,
    }));

    const withdrawals = [...legacyWithdrawals, ...cryptoWithdrawals]
      .filter((withdrawal) => {
        if (requestedStatus === "all") return true;
        if (requestedStatus === "completed" || requestedStatus === "paid") {
          return withdrawal.status === "paid";
        }
        return withdrawal.status === requestedStatus;
      })
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 100);

    res.json({ withdrawals });
  } catch (err) {
    handleError(res, err);
  }
});

// ─── PUT /api/admin/withdrawals/:id ──────────────────────────────────────────

router.put(
  "/admin/withdrawals/:id",
  async (req: Request, res: Response) => {
    try {
      const user = await verifyToken(req.headers.authorization);
      await requireAdmin(user.id);

      const { status, tx_hash, admin_note, record_type } = req.body as {
        status?: unknown;
        tx_hash?: unknown;
        admin_note?: unknown;
        record_type?: unknown;
      };

      if (status !== "paid" && status !== "rejected") {
        res.status(400).json({ error: "Status must be paid or rejected" });
        return;
      }

      const txHash =
        typeof tx_hash === "string" && tx_hash.trim()
          ? tx_hash.trim()
          : null;
      const adminNote =
        typeof admin_note === "string" && admin_note.trim()
          ? admin_note.trim()
          : null;

      if (txHash && txHash.length > 256) {
        res.status(400).json({ error: "Transaction hash is too long" });
        return;
      }
      if (adminNote && adminNote.length > 1000) {
        res.status(400).json({ error: "Admin note is too long" });
        return;
      }

      const admin = getAdminClient();
      if (record_type === "crypto") {
        const { data: cryptoWithdrawal, error: withdrawalLookupError } = await admin
          .from("crypto_withdrawal_requests")
          .select("user_id")
          .eq("id", req.params.id)
          .maybeSingle();
        if (withdrawalLookupError) {
          throw Object.assign(new Error(withdrawalLookupError.message), { status: 500 });
        }
        if (!cryptoWithdrawal) {
          res.status(404).json({ error: "Crypto withdrawal not found" });
          return;
        }

        const { data: result, error } = await admin.rpc("process_crypto_withdrawal", {
          p_request_id: req.params.id,
          p_status: status === "paid" ? "completed" : "rejected",
          p_admin_id: user.id,
          p_tx_hash: txHash,
          p_admin_note: adminNote,
        });

        if (error) {
          throw Object.assign(new Error(error.message), { status: 500 });
        }

        const outcome = result as {
          success?: boolean;
          error_code?: string;
          error?: string;
        } | null;
        if (!outcome?.success) {
          const statusCode = outcome?.error_code === "not_found" ? 404 : 409;
          res.status(statusCode).json({ error: outcome?.error ?? "Withdrawal could not be processed" });
          return;
        }

        const rejectionNotifications = status === "rejected"
          ? await notifyWithdrawalRejected(
            cryptoWithdrawal.user_id,
            String(req.params.id),
            adminNote,
          )
          : null;
        const approvalNotifications = status === "paid"
          ? await notifyWithdrawalApproved("crypto", String(req.params.id))
          : null;
        const notificationSent = approvalNotifications?.channelSent
          ?? rejectionNotifications?.notificationSent
          ?? false;
        const telegramSent = approvalNotifications?.telegramSent
          ?? rejectionNotifications?.telegramSent;
        res.json({
          success: true,
          withdrawal: result,
          notification_sent: notificationSent,
          ...(telegramSent !== undefined ? { telegram_sent: telegramSent } : {}),
        });
        return;
      }

      if (record_type !== "fcx") {
        res.status(400).json({ error: "record_type must be fcx or crypto" });
        return;
      }

      const { data: withdrawal, error } = await admin
        .from("withdrawal_requests")
        .update({
          status,
          tx_hash: status === "paid" ? txHash : null,
          admin_note: adminNote,
          processed_by: user.id,
          processed_at: new Date().toISOString(),
        })
        .eq("id", req.params.id)
        .eq("status", "pending")
        .select("*")
        .maybeSingle();

      if (error) {
        throw Object.assign(new Error(error.message), { status: 500 });
      }
      if (!withdrawal) {
        res
          .status(409)
          .json({ error: "Withdrawal was already processed or not found" });
        return;
      }

      const rejectionNotifications = status === "rejected"
        ? await notifyWithdrawalRejected(
          withdrawal.user_id,
          String(req.params.id),
          adminNote,
        )
        : null;
      const approvalNotifications = status === "paid"
        ? await notifyWithdrawalApproved("fcx", String(req.params.id))
        : null;
      const notificationSent = approvalNotifications?.channelSent
        ?? rejectionNotifications?.notificationSent
        ?? false;
      const telegramSent = approvalNotifications?.telegramSent
        ?? rejectionNotifications?.telegramSent;
      res.json({
        success: true,
        withdrawal,
        notification_sent: notificationSent,
        ...(telegramSent !== undefined ? { telegram_sent: telegramSent } : {}),
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// ─── POST /api/admin/notifications/broadcast ─────────────────────────────────

router.post(
  "/admin/notifications/broadcast",
  async (req: Request, res: Response) => {
    try {
      const user = await verifyToken(req.headers.authorization);
      await requireAdmin(user.id);

      const {
        title,
        body,
        type = "info",
        action_url,
        target_user_id,
      } = req.body as {
        title: string;
        body?: string;
        type?: string;
        action_url?: string;
        target_user_id?: string; // if omitted → all users
      };

      if (!title?.trim()) {
        res.status(400).json({ error: "title is required" });
        return;
      }

      const VALID_TYPES = ["info", "success", "warning", "error", "reward", "system"];
      const notifType = VALID_TYPES.includes(type) ? type : "info";

      const admin = getAdminClient();

      let userIds: string[] = [];

      if (target_user_id) {
        userIds = [target_user_id];
      } else {
        // Fetch all non-banned user IDs (in batches of 1000)
        let from = 0;
        const PAGE = 1000;
        while (true) {
          const { data, error } = await admin
            .from("profiles")
            .select("id")
            .eq("is_banned", false)
            .range(from, from + PAGE - 1);

          if (error) throw Object.assign(new Error(error.message), { status: 500 });
          if (!data || data.length === 0) break;
          userIds.push(...(data as { id: string }[]).map((r) => r.id));
          if (data.length < PAGE) break;
          from += PAGE;
        }
      }

      if (userIds.length === 0) {
        res.json({ success: true, sent: 0 });
        return;
      }

      // Insert in chunks of 500 to stay under Supabase limits
      const CHUNK = 500;
      let sent = 0;
      for (let i = 0; i < userIds.length; i += CHUNK) {
        const chunk = userIds.slice(i, i + CHUNK);
        const rows = chunk.map((uid) => ({
          user_id: uid,
          title: title.trim(),
          body: body?.trim() || null,
          type: notifType,
          action_url: action_url?.trim() || null,
        }));
        const { error } = await admin.from("notifications").insert(rows);
        if (error) {
          logger.error({ error, chunk_index: i }, "Notification insert failed");
          throw Object.assign(new Error(error.message), { status: 500 });
        }
        sent += chunk.length;
      }

      res.json({ success: true, sent });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// ─── GET /api/admin/settings ─────────────────────────────────────────────────

router.get("/admin/settings", async (req: Request, res: Response) => {
  try {
    const user = await verifyToken(req.headers.authorization);
    await requireAdmin(user.id);

    const admin = getAdminClient();
    const { data, error } = await admin
      .from("platform_settings")
      .select("*")
      .eq("id", 1)
      .single();

    if (error || !data) {
      throw Object.assign(new Error("Settings not found"), { status: 404 });
    }

    res.json({ settings: adminPlatformSettings(data) });
  } catch (err) {
    handleError(res, err);
  }
});

export default router;

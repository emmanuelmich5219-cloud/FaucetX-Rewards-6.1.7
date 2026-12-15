import { Router } from "express";
import { logger } from "../lib/logger.js";
import { hasValidCronAuthorization } from "../lib/cron-authorization.js";
import { processTelegramCryptoDepositNotifications } from "../lib/telegram-crypto-deposit-notifications.js";

const router = Router();

router.get("/internal/telegram-crypto-deposit-notifications", async (req, res) => {
  const cronSecret = process.env["CRON_SECRET"];
  if (!cronSecret) {
    logger.error("Crypto deposit notification worker is not configured: CRON_SECRET is missing");
    res.status(503).json({ error: "Notification worker is not configured" });
    return;
  }
  if (!hasValidCronAuthorization(req.headers.authorization, cronSecret)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    res.json(await processTelegramCryptoDepositNotifications());
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : "Unknown worker error" },
      "Telegram Crypto deposit notification worker failed",
    );
    res.status(500).json({ error: "Unable to process deposit notifications" });
  }
});

export default router;

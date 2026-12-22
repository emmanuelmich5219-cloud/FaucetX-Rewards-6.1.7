import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import telegramRouter from "./telegram.js";
import adminRouter from "./admin.js";
import depositRouter from "./deposit.js";
import telegramCryptoDepositRouter from "./telegram-crypto-deposit.js";
import telegramWebhookRouter from "./telegram-webhook.js";
import monetagRouter from "./monetag.js";
import offerwallmeRouter from "./offerwallme.js";
import tasksRouter from "./tasks.js";
import completeTaskRouter from "./complete-task.js";
import adsgramCallbackRouter from "./adsgram-callback.js";
import telegramCampaignNotificationsRouter from "./telegram-campaign-notifications.js";
import telegramCryptoDepositNotificationsRouter from "./telegram-crypto-deposit-notifications.js";
import telegramFaucetPayDepositRouter from "./telegram-faucetpay-deposit.js";
import telegramStarsDepositRouter from "./telegram-stars-deposit.js";
import telegramTonConnectDepositRouter from "./telegram-ton-connect-deposit.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use(telegramRouter);
router.use(adminRouter);
router.use(depositRouter);
router.use(telegramCryptoDepositRouter);
router.use(telegramWebhookRouter);
router.use(monetagRouter);
router.use(offerwallmeRouter);
router.use(tasksRouter);
router.use(completeTaskRouter);
router.use(adsgramCallbackRouter);
router.use(telegramCampaignNotificationsRouter);
router.use(telegramCryptoDepositNotificationsRouter);
router.use(telegramFaucetPayDepositRouter);
router.use(telegramStarsDepositRouter);
router.use(telegramTonConnectDepositRouter);

export default router;

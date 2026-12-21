import assert from "node:assert/strict";
import test from "node:test";
import {
  loadTelegramWalletOverview,
  parseTelegramWalletDepositCallback,
  telegramDepositInlineKeyboard,
  telegramDepositPrompt,
  telegramWalletDepositCallbackReply,
  telegramWalletOverviewText,
  type TelegramWalletProfile,
  type TelegramWalletReader,
} from "../src/lib/telegram-wallet.ts";
import {
  telegramBotEarningReplyKeyboard,
  telegramBotUserReplyKeyboard,
} from "../src/lib/telegram-bot-admin-mode.ts";

const walletReader = (
  profile: TelegramWalletProfile | null = {
    id: "profile-1",
    earned_balance: 120,
    promotional_balance: 25,
  },
): TelegramWalletReader => ({
  async findProfileByTelegramId() {
    return profile;
  },
  async readFcxUsdRate() {
    return 0.002;
  },
  async readAdvertisingBalance(profileId) {
    assert.equal(profileId, "profile-1");
    return 7.5;
  },
});

test("loads wallet balances by Telegram identity and converts separate FCX balances to USD", async () => {
  const queriedTelegramIds: number[] = [];
  const reader: TelegramWalletReader = {
    ...walletReader(),
    async findProfileByTelegramId(telegramId) {
      queriedTelegramIds.push(telegramId);
      return { id: "profile-1", earned_balance: 120, promotional_balance: 25 };
    },
  };

  const overview = await loadTelegramWalletOverview(7654321, reader);
  assert.deepEqual(queriedTelegramIds, [7654321]);
  assert.deepEqual(overview, {
    earnedBalance: 120,
    promotionalBalance: 25,
    advertisingBalanceUsd: 7.5,
    fcxUsdRate: 0.002,
    totalAssetsUsd: 7.79,
  });
  const rendered = telegramWalletOverviewText(overview);
  assert.match(rendered, /TOTAL ASSETS: <b>\$7\.79 USD<\/b>/);
  assert.match(rendered, /Earned Balance: 120 FCX/);
  assert.match(rendered, /Promotional Balance: 25 FCX/);
  assert.match(rendered, /Available Advertising Funds: \$7\.50 USD/);
});

test("does not expose balances when no profile matches the Telegram identity", async () => {
  let balanceQueries = 0;
  const reader: TelegramWalletReader = {
    async findProfileByTelegramId() {
      return null;
    },
    async readFcxUsdRate() {
      balanceQueries += 1;
      return 0.002;
    },
    async readAdvertisingBalance() {
      balanceQueries += 1;
      return 99;
    },
  };

  assert.equal(await loadTelegramWalletOverview(7654321, reader), null);
  assert.equal(balanceQueries, 0);
  assert.match(telegramWalletOverviewText(null), /account is not registered/i);
});

test("fails visibly instead of assuming a missing or invalid FCX conversion rate", async () => {
  for (const rate of [null, 0, -0.1, "invalid"] as const) {
    await assert.rejects(
      loadTelegramWalletOverview(7654321, {
        ...walletReader(),
        async readFcxUsdRate() {
          return rate;
        },
      }),
    );
  }
});

test("keeps a confirmed zero advertising balance distinct from a missing account", async () => {
  const overview = await loadTelegramWalletOverview(7654321, {
    ...walletReader(),
    async readAdvertisingBalance() {
      return 0;
    },
  });
  assert.equal(overview?.advertisingBalanceUsd, 0);
  assert.equal(overview?.totalAssetsUsd, 0.29);
  assert.match(telegramWalletOverviewText(overview), /Available Advertising Funds: \$0\.00 USD/);
});

test("does not report zero assets when the advertiser account is missing", async () => {
  const overview = await loadTelegramWalletOverview(7654321, {
    ...walletReader(),
    async readAdvertisingBalance() {
      return null;
    },
  });
  assert.equal(overview?.advertisingBalanceUsd, null);
  assert.equal(overview?.totalAssetsUsd, null);
  const rendered = telegramWalletOverviewText(overview);
  assert.match(rendered, /TOTAL ASSETS: <b>Unavailable<\/b>/);
  assert.match(rendered, /Available Advertising Funds: No advertiser account/);
  assert.doesNotMatch(rendered, /Available Advertising Funds: \$0\.00/);
});

test("does not report zero assets when the advertiser balance query fails", async () => {
  await assert.rejects(
    loadTelegramWalletOverview(7654321, {
      ...walletReader(),
      async readAdvertisingBalance() {
        throw new Error("query failed");
      },
    }),
    /query failed/,
  );
});

test("deposit prompt has exactly five vertically stacked methods with unique callback identifiers", () => {
  assert.match(telegramDepositPrompt, /cannot be withdrawn as personal funds/);
  const keyboard = telegramDepositInlineKeyboard();
  assert.deepEqual(
    keyboard.inline_keyboard.map((row) => row.length),
    [1, 1, 1, 1, 1],
  );
  assert.deepEqual(
    keyboard.inline_keyboard.flat().map((button) => button.text),
    ["Crypto", "FaucetPay", "💳 Card", "⭐ Telegram Star", "💎 TON Connect"],
  );
  const callbackIds = keyboard.inline_keyboard.flat().map((button) => button.callback_data);
  assert.equal(new Set(callbackIds).size, 5);
  assert.deepEqual(
    callbackIds.map((id) => parseTelegramWalletDepositCallback(id)),
    [
      "wallet_deposit_crypto",
      "wallet_deposit_faucetpay",
      "wallet_deposit_card",
      "wallet_deposit_telegram_star",
      "wallet_deposit_ton_connect",
    ],
  );
});

test("FaucetPay starts its deposit flow while unsupported non-Crypto methods remain informational", async () => {
  const expectedMethods = [
    ["wallet_deposit_card", "💳 Card"],
    ["wallet_deposit_ton_connect", "💎 TON Connect"],
  ] as const;
  let profileLookups = 0;
  const reader: TelegramWalletReader = {
    ...walletReader(),
    async findProfileByTelegramId(telegramId) {
      profileLookups += 1;
      assert.equal(telegramId, 7654321);
      return { id: "profile-1", earned_balance: 0, promotional_balance: 0 };
    },
    async readFcxUsdRate() {
      throw new Error("Deposit callbacks must not read or alter financial state.");
    },
    async readAdvertisingBalance() {
      throw new Error("Deposit callbacks must not read or alter financial state.");
    },
  };

  const faucetPay = await telegramWalletDepositCallbackReply(
    7654321,
    "wallet_deposit_faucetpay",
    reader,
  );
  assert.deepEqual(faucetPay, { handled: true, action: "start_faucetpay_deposit" });
  const stars = await telegramWalletDepositCallbackReply(
    7654321,
    "wallet_deposit_telegram_star",
    reader,
  );
  assert.deepEqual(stars, { handled: true, action: "start_telegram_stars_deposit" });
  for (const [callback, label] of expectedMethods.slice(1)) {
    const result = await telegramWalletDepositCallbackReply(7654321, callback, reader);
    assert.equal(result.handled, true);
    if (result.handled) {
      assert.ok(result.text.includes(label));
      assert.match(result.text, /being prepared and will be configured soon/);
    }
  }
  assert.equal(profileLookups, 3);
});

test("Crypto deposit callback is explicitly delegated to the complete bot deposit flow", async () => {
  assert.deepEqual(
    await telegramWalletDepositCallbackReply(
      7654321,
      "wallet_deposit_crypto",
      walletReader(),
    ),
    { handled: true, action: "start_crypto_deposit" },
  );
});

test("rejects unlinked users and unknown deposit callbacks without payment actions", async () => {
  const reader: TelegramWalletReader = {
    ...walletReader(),
    async findProfileByTelegramId() {
      return null;
    },
  };
  const unauthorized = await telegramWalletDepositCallbackReply(
    7654321,
    "wallet_deposit_card",
    reader,
  );
  assert.deepEqual(unauthorized, {
    handled: true,
    text: "Link your Telegram account to FaucetX before using deposit options.",
  });
  assert.deepEqual(
    await telegramWalletDepositCallbackReply(7654321, "wallet_deposit_forged", reader),
    {
      handled: true,
      text: "This deposit option is unavailable. Please open Deposit again.",
    },
  );
  assert.deepEqual(
    await telegramWalletDepositCallbackReply(7654321, "other_callback", reader),
    { handled: false },
  );
});

test("primary keyboard includes Wallet and removes Home without changing earning navigation", () => {
  const primaryButtons = telegramBotUserReplyKeyboard.keyboard.flat();
  assert.ok(primaryButtons.includes("🏦 Wallet"));
  assert.ok(!primaryButtons.includes("🏠 Home"));
  assert.ok(primaryButtons.includes("💰 Balance"));
  assert.ok(primaryButtons.includes("👥 Referral"));
  assert.ok(primaryButtons.includes("💸 Start Earning"));
  assert.ok(primaryButtons.includes("📊 Ads"));
  assert.ok(telegramBotEarningReplyKeyboard.keyboard.flat().includes("🏠 Home"));
});

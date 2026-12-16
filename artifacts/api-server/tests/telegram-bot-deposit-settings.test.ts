import assert from "node:assert/strict";
import test from "node:test";
import { validateTelegramBotDepositSettings } from "../src/lib/telegram-bot-deposit-settings.ts";

const defaults = {
  bot_crypto_enabled: true,
  bot_crypto_min_deposit_usd: 1,
  bot_crypto_max_deposit_usd: 10_000,
  bot_faucetpay_min_deposit_usd: 1,
  bot_card_min_deposit_usd: 1,
  bot_telegram_stars_min_deposit_usd: 1,
  bot_ton_connect_min_deposit_usd: 1,
};

test("Bot Deposit Methods accepts independent valid monetary minima", () => {
  assert.equal(validateTelegramBotDepositSettings({
    bot_crypto_min_deposit_usd: 2.5,
    bot_faucetpay_min_deposit_usd: 3,
  }, defaults), null);
});

test("Bot Deposit Methods validates the independent Crypto enable switch", () => {
  assert.equal(validateTelegramBotDepositSettings({
    bot_crypto_enabled: false,
  }, defaults), null);
  assert.match(validateTelegramBotDepositSettings({
    bot_crypto_enabled: "false",
  }, defaults) ?? "", /must be a boolean/);
});

test("Bot Deposit Methods rejects invalid precision and a crypto cap below its minimum", () => {
  assert.match(
    validateTelegramBotDepositSettings({ bot_crypto_min_deposit_usd: 1.001 }, defaults) ?? "",
    /at most two decimal places/,
  );
  assert.match(
    validateTelegramBotDepositSettings({ bot_crypto_max_deposit_usd: 0.99 }, defaults) ?? "",
    /greater than or equal/,
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import { validateTelegramBotDepositSettings } from "../src/lib/telegram-bot-deposit-settings.ts";

const defaults = {
  bot_crypto_enabled: true,
  bot_crypto_min_deposit_usd: 1,
  bot_crypto_max_deposit_usd: 10_000,
  faucetpay_enabled: false,
  faucetpay_merchant_username: null,
  faucetpay_pricing_currency: "USDT",
  bot_faucetpay_min_deposit_usd: 1,
  bot_faucetpay_max_deposit_usd: 10_000,
  bot_card_min_deposit_usd: 1,
  telegram_stars_enabled: false,
  telegram_stars_per_usd: null,
  bot_telegram_stars_min_deposit_usd: 1,
  bot_telegram_stars_max_deposit_usd: 10_000,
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

test("FaucetPay settings validate enablement, merchant username, currency, and deposit bounds", () => {
  assert.equal(validateTelegramBotDepositSettings({
    faucetpay_enabled: true,
    faucetpay_merchant_username: "merchant_123",
    faucetpay_pricing_currency: "USDT",
    bot_faucetpay_min_deposit_usd: 2,
    bot_faucetpay_max_deposit_usd: 25,
  }, defaults), null);
  assert.match(validateTelegramBotDepositSettings({
    faucetpay_enabled: "true",
  }, defaults) ?? "", /must be a boolean/);
  assert.match(validateTelegramBotDepositSettings({
    faucetpay_merchant_username: "https://bad.example",
  }, defaults) ?? "", /merchant username/);
  assert.match(validateTelegramBotDepositSettings({
    faucetpay_pricing_currency: "USD",
  }, defaults) ?? "", /must be USDT/);
  assert.match(validateTelegramBotDepositSettings({
    bot_faucetpay_max_deposit_usd: 0.99,
  }, defaults) ?? "", /greater than or equal/);
});

test("Telegram Stars settings require a bounded conversion rate and valid limits before enablement", () => {
  assert.equal(validateTelegramBotDepositSettings({
    telegram_stars_enabled: true,
    telegram_stars_per_usd: 100,
    bot_telegram_stars_min_deposit_usd: 1,
    bot_telegram_stars_max_deposit_usd: 1_000,
  }, defaults), null);
  assert.match(validateTelegramBotDepositSettings({
    telegram_stars_enabled: true,
    telegram_stars_per_usd: null,
  }, defaults) ?? "", /conversion rate/);
  assert.match(validateTelegramBotDepositSettings({
    telegram_stars_per_usd: 1_000_001,
  }, defaults) ?? "", /telegram_stars_per_usd/);
  assert.match(validateTelegramBotDepositSettings({
    bot_telegram_stars_max_deposit_usd: 0.99,
  }, defaults) ?? "", /greater than or equal/);
});

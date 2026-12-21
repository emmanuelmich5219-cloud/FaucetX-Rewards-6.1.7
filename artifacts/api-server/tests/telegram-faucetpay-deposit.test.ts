import assert from "node:assert/strict";
import test from "node:test";
import {
  parseTelegramFaucetPayDepositAmount,
  telegramFaucetPayAmountPrompt,
  telegramFaucetPayConfirmKeyboard,
  telegramFaucetPayDepositMessage,
  telegramFaucetPayDepositPageUrl,
  telegramFaucetPayPendingKeyboard,
  telegramFaucetPayPendingMessage,
} from "../src/lib/telegram-faucetpay-deposit.ts";

test("FaucetPay amount input enforces configured limits and two-decimal precision", () => {
  assert.equal(parseTelegramFaucetPayDepositAmount("1", 1, 100), 1);
  assert.equal(parseTelegramFaucetPayDepositAmount("50.25", 1, 100), 50.25);
  assert.equal(parseTelegramFaucetPayDepositAmount("0.99", 1, 100), null);
  assert.equal(parseTelegramFaucetPayDepositAmount("100.01", 1, 100), null);
  assert.equal(parseTelegramFaucetPayDepositAmount("1.001", 1, 100), null);
  assert.equal(parseTelegramFaucetPayDepositAmount("-1", 1, 100), null);
});

test("FaucetPay bot prompts and recovery buttons preserve the deposit reference", () => {
  const depositId = "16d52e4b-431f-421b-9a4c-a2e4ad55bd04";
  const appUrl = "https://faucetx.example/app/";
  assert.match(telegramFaucetPayAmountPrompt(1, 100), /Minimum FaucetPay deposit: <b>\$1\.00<\/b>/);
  assert.equal(
    telegramFaucetPayDepositPageUrl(appUrl, depositId),
    `https://faucetx.example/app/ad-deposit/faucetpay/${depositId}`,
  );
  const confirm = telegramFaucetPayConfirmKeyboard(appUrl, depositId);
  assert.equal(confirm.inline_keyboard[0][0].text, "✅ Confirm Deposit");
  assert.equal(
    confirm.inline_keyboard[0][0].web_app.url,
    `https://faucetx.example/app/ad-deposit/faucetpay/${depositId}`,
  );
  const pending = telegramFaucetPayPendingKeyboard(depositId, appUrl);
  assert.deepEqual(pending.inline_keyboard[0].map((button) => button.text), ["Continue", "Start a New"]);
  assert.equal(pending.inline_keyboard[0][1].callback_data, `wallet_faucetpay_new:${depositId}`);
  assert.match(telegramFaucetPayDepositMessage(5, "583104729"), /Deposit Reference: <code>583104729<\/code>/);
  assert.match(telegramFaucetPayPendingMessage(5, "583104729"), /late payment will still be reconciled/);
  assert.throws(() => telegramFaucetPayDepositPageUrl(appUrl, "not-a-uuid"));
  assert.throws(() => telegramFaucetPayDepositMessage(5, "1234"));
});

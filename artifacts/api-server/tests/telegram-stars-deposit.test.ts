import assert from "node:assert/strict";
import test from "node:test";
import {
  parseTelegramStarsDepositAmount,
  telegramStarsConfirmKeyboard,
  telegramStarsCreatedMessage,
  telegramStarsDepositPageUrl,
  telegramStarsInvoiceRequest,
  telegramStarsPaymentMatches,
  telegramStarsPendingKeyboard,
  telegramStarsRequired,
} from "../src/lib/telegram-stars-deposit.ts";

const depositId = "9a7f2c31-5df3-4f61-ae21-8604ed2ab0ef";
const miniAppUrl = "https://faucet-x-rewards-nine.vercel.app/";
const previousBotToken = process.env["TELEGRAM_BOT_TOKEN"];
process.env["TELEGRAM_BOT_TOKEN"] = "test-telegram-token";
const telegramBot = await import("../src/lib/telegram-bot.ts");
if (previousBotToken === undefined) delete process.env["TELEGRAM_BOT_TOKEN"];
else process.env["TELEGRAM_BOT_TOKEN"] = previousBotToken;

test("Telegram Stars conversion uses exact decimal arithmetic and rounds up", () => {
  assert.equal(telegramStarsRequired("1", "100"), 100);
  assert.equal(telegramStarsRequired("5", "100"), 500);
  assert.equal(telegramStarsRequired("15.50", "100"), 1_550);
  assert.equal(telegramStarsRequired("0.01", "0.0001"), 1);
  assert.equal(telegramStarsRequired("0.29", "3.3333"), 1);
});

test("Telegram Stars conversion rejects non-positive values and out-of-range invoices", () => {
  assert.throws(() => telegramStarsRequired("0", "100"), /must be positive/);
  assert.throws(() => telegramStarsRequired("1", "0"), /must be positive/);
  assert.throws(
    () => telegramStarsRequired("10000000001", "100"),
    /supported payment range/,
  );
});

test("Telegram Stars amount entry enforces two decimal places and inclusive limits", () => {
  assert.equal(parseTelegramStarsDepositAmount("1", 1, 1_000), 1);
  assert.equal(parseTelegramStarsDepositAmount("1000.00", 1, 1_000), 1_000);
  for (const invalid of ["0.99", "1000.01", "1.001", "-1", "1e2", "0"]) {
    assert.equal(parseTelegramStarsDepositAmount(invalid, 1, 1_000), null);
  }
  assert.equal(parseTelegramStarsDepositAmount("5", Number.NaN, 10), null);
  assert.equal(parseTelegramStarsDepositAmount("5", 10, 1), null);
});

test("Telegram Stars deposit page URL opens the dedicated route, not the home page", () => {
  const keyboard = telegramStarsConfirmKeyboard(miniAppUrl, depositId);
  const url = new URL(keyboard.inline_keyboard[0]![0]!.web_app.url);
  assert.equal(url.origin, "https://faucet-x-rewards-nine.vercel.app");
  assert.equal(url.pathname, `/ad-deposit/telegram-stars/${depositId}`);
  assert.equal(
    telegramStarsPendingKeyboard(depositId, miniAppUrl).inline_keyboard[0]![0]!.web_app.url,
    url.toString(),
  );
  assert.throws(() => telegramStarsDepositPageUrl("http://insecure.example", depositId), /HTTPS/);
});

test("Telegram Stars deposit references are exactly ten digits", () => {
  assert.match(telegramStarsCreatedMessage(5, "0123456789"), /0123456789/);
  assert.throws(() => telegramStarsCreatedMessage(5, "123456789"), /exactly 10 digits/);
  assert.throws(() => telegramStarsCreatedMessage(5, "12345678901"), /exactly 10 digits/);
});

test("Telegram Stars invoice requests use native XTR whole-star checkout", () => {
  assert.deepEqual(
    telegramStarsInvoiceRequest({
      title: "Telegram Stars Deposit",
      description: "Advertising balance deposit",
      payload: "fxstars_example",
      starsAmount: 1550,
    }),
    {
      title: "Telegram Stars Deposit",
      description: "Advertising balance deposit",
      payload: "fxstars_example",
      provider_token: "",
      currency: "XTR",
      prices: [{ label: "FaucetX Advertising Balance", amount: 1550 }],
    },
  );
  assert.throws(
    () => telegramStarsInvoiceRequest({
      title: "Deposit",
      description: "Deposit",
      payload: "fxstars",
      starsAmount: 1.5,
    }),
    /invoice details are invalid/,
  );
});

test("Telegram Stars payment details require the exact invoice owner and charge", () => {
  const expected = { payload: "fxstars_example", telegramId: 7654321, starsAmount: 500 };
  const valid = {
    payload: expected.payload,
    telegramId: expected.telegramId,
    currency: "XTR",
    totalAmount: expected.starsAmount,
    chargeId: "telegram-charge-1",
  };
  assert.equal(telegramStarsPaymentMatches(valid, expected), true);
  assert.equal(telegramStarsPaymentMatches({ ...valid, telegramId: 7654322 }, expected), false);
  assert.equal(telegramStarsPaymentMatches({ ...valid, currency: "USD" }, expected), false);
  assert.equal(telegramStarsPaymentMatches({ ...valid, totalAmount: 501 }, expected), false);
  assert.equal(telegramStarsPaymentMatches({ ...valid, chargeId: "" }, expected), false);
});

test("Telegram Bot API creates a native Stars invoice and answers pre-checkout", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const result = requests.length === 1
      ? "https://t.me/$stars-invoice"
      : true;
    return new Response(JSON.stringify({ ok: true, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const invoice = telegramStarsInvoiceRequest({
      title: "Telegram Stars Deposit",
      description: "FaucetX Advertising Balance",
      payload: "fxstars_mock",
      starsAmount: 500,
    });
    assert.equal(
      await telegramBot.createTelegramStarsInvoiceLink(invoice),
      "https://t.me/$stars-invoice",
    );
    assert.equal(await telegramBot.answerTelegramPreCheckoutQuery("query-1", true), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.match(requests[0]!.url, /\/createInvoiceLink$/);
  assert.deepEqual(requests[0]!.body, {
    ...telegramStarsInvoiceRequest({
      title: "Telegram Stars Deposit",
      description: "FaucetX Advertising Balance",
      payload: "fxstars_mock",
      starsAmount: 500,
    }),
  });
  assert.match(requests[1]!.url, /\/answerPreCheckoutQuery$/);
  assert.equal(requests[1]!.body["pre_checkout_query_id"], "query-1");
  assert.equal(requests[1]!.body["ok"], true);
});

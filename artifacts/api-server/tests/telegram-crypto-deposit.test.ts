import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  parseTelegramCryptoDepositAmount,
  telegramCryptoInvoiceKeyboard,
  telegramCryptoPendingKeyboard,
  telegramCryptoPendingMessage,
  telegramCryptoStaleMessage,
  telegramCryptoInvoiceMessage,
} from "../src/lib/telegram-crypto-deposit.ts";
import {
  TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS,
  summarizeTelegramCryptoProviderStatuses,
  telegramCryptoDepositRecoveryState,
} from "../src/lib/telegram-crypto-deposit-recovery.ts";
import { verifyTelegramWebAppInitData } from "../src/lib/telegram-web-app-auth.ts";
import {
  isFinalSuccessfulNowPaymentsStatus,
  isSafeNowPaymentsInvoiceUrl,
  nowPaymentsPaymentMatchesDeposit,
  sameUsdAmount,
  verifyNowPaymentsIpnSignature,
} from "../src/lib/nowpayments.ts";

test("Telegram crypto amount validation enforces format, minimum, maximum, and precision", () => {
  assert.equal(parseTelegramCryptoDepositAmount("1", 1, 10_000), 1);
  assert.equal(parseTelegramCryptoDepositAmount("10000.00", 1, 10_000), 10_000);
  assert.equal(parseTelegramCryptoDepositAmount("0.99", 1, 10_000), null);
  assert.equal(parseTelegramCryptoDepositAmount("0", 1, 10_000), null);
  assert.equal(parseTelegramCryptoDepositAmount("not-a-number", 1, 10_000), null);
  assert.equal(parseTelegramCryptoDepositAmount("", 1, 10_000), null);
  assert.equal(parseTelegramCryptoDepositAmount("10000.01", 1, 10_000), null);
  assert.equal(parseTelegramCryptoDepositAmount("1.001", 1, 10_000), null);
  assert.equal(parseTelegramCryptoDepositAmount("-1", 1, 10_000), null);
});

test("72-hour recovery expires only a waiting unpaid provider payment", () => {
  const now = Date.parse("2026-12-17T12:00:00.000Z");
  const invoiceCreatedAt = now - TELEGRAM_CRYPTO_PAYMENT_LIFETIME_MS;
  assert.equal(telegramCryptoDepositRecoveryState({
    depositStatus: "pending",
    invoiceCreatedAt: invoiceCreatedAt + 1,
    providerStatus: "waiting",
    now,
  }), "eligible");
  assert.equal(telegramCryptoDepositRecoveryState({
    depositStatus: "pending",
    invoiceCreatedAt,
    providerStatus: "waiting",
    now,
  }), "stale");
  assert.equal(telegramCryptoDepositRecoveryState({
    depositStatus: "pending",
    invoiceCreatedAt: invoiceCreatedAt + 1,
    providerStatus: null,
    hasInvoice: true,
    hasPaymentId: false,
    now,
  }), "eligible");
  assert.equal(telegramCryptoDepositRecoveryState({
    depositStatus: "pending",
    invoiceCreatedAt,
    providerStatus: null,
    hasInvoice: true,
    hasPaymentId: false,
    now,
  }), "status_unavailable");
  for (const providerStatus of ["confirming", "confirmed", "partially_paid", "sending", "finished"]) {
    assert.equal(telegramCryptoDepositRecoveryState({
      depositStatus: "pending",
      invoiceCreatedAt: invoiceCreatedAt - 1,
      providerStatus,
      now,
    }), "processing");
  }
  assert.equal(telegramCryptoDepositRecoveryState({
    depositStatus: "pending",
    invoiceCreatedAt: invoiceCreatedAt - 1,
    providerStatus: "expired",
    now,
  }), "terminal");
  assert.equal(telegramCryptoDepositRecoveryState({
    depositStatus: "pending",
    invoiceCreatedAt: invoiceCreatedAt - 1,
    providerStatus: "unrecognized",
    now,
  }), "status_unavailable");
});

test("multiple NOWPayments statuses cannot hide a submitted or unknown payment", () => {
  assert.equal(summarizeTelegramCryptoProviderStatuses(["expired", "waiting"]), "waiting");
  assert.equal(summarizeTelegramCryptoProviderStatuses(["waiting", "partially_paid"]), "partially_paid");
  assert.equal(summarizeTelegramCryptoProviderStatuses(["waiting", "unknown"]), null);
  assert.equal(summarizeTelegramCryptoProviderStatuses(["expired", "failed"]), "failed");
});

test("Telegram crypto keyboards preserve order references and use the configured Mini App domain", () => {
  const reference = "ref /?x";
  const pending = telegramCryptoPendingKeyboard(reference, "https://faucetx.example/app/");
  assert.equal(pending.inline_keyboard[0][0].text, "Continue");
  assert.equal(pending.inline_keyboard[0][0].web_app.url,
    "https://faucetx.example/app/ad-deposit/crypto-deposit/ref%20%2F%3Fx");
  assert.equal(pending.inline_keyboard[0][1].callback_data, `wallet_crypto_new:${reference}`);
  assert.match(telegramCryptoPendingMessage(reference), /Pending Deposit Order/);
  assert.match(telegramCryptoPendingMessage(reference), /previous NOWPayments deposit invoice is still available/);
  assert.match(telegramCryptoPendingMessage("internal-id", "583104729"), /Deposit Reference: <code>583104729<\/code>/);
  assert.match(telegramCryptoInvoiceMessage("internal-id", "583104729"), /Deposit Reference: <code>583104729<\/code>/);
  assert.match(telegramCryptoStaleMessage(reference), /72-hour payment window/);
  const invoice = telegramCryptoInvoiceKeyboard("https://faucetx.example/app/", reference);
  const url = invoice.inline_keyboard[0][0].web_app.url;
  assert.equal(new URL(url).origin, "https://faucetx.example");
  assert.equal(new URL(url).pathname, "/app/ad-deposit/crypto-deposit/ref%20%2F%3Fx");
  assert.equal(new URL(url).search, "");
});

test("Telegram Mini App initData requires a valid HMAC, user, and recent auth_date", () => {
  const botToken = "123456:example-token";
  const authDate = 1_700_000_000;
  const pairs = [
    ["auth_date", String(authDate)],
    ["query_id", "AAEAA"],
    ["user", JSON.stringify({ id: 7654321 })],
  ];
  const dataCheckString = pairs
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const initData = `${pairs.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}&hash=${hash}`;
  assert.deepEqual(verifyTelegramWebAppInitData(initData, botToken, authDate), { id: 7654321 });
  assert.equal(verifyTelegramWebAppInitData(`${initData}x`, botToken, authDate), null);
  assert.equal(verifyTelegramWebAppInitData(initData, botToken, authDate + 86401), null);
});

test("NOWPayments signature verification uses recursively key-sorted JSON and fails closed", () => {
  const payload = { z: 1, nested: { z: true, a: "value" }, a: [2, { z: 3, a: 4 }] };
  const canonical = JSON.stringify({ a: [2, { a: 4, z: 3 }], nested: { a: "value", z: true }, z: 1 });
  const signature = createHmac("sha512", "ipn-secret").update(canonical).digest("hex");
  assert.equal(verifyNowPaymentsIpnSignature(payload, signature, "ipn-secret"), true);
  assert.equal(verifyNowPaymentsIpnSignature(payload, signature, undefined), false);
  assert.equal(verifyNowPaymentsIpnSignature(payload, "bad", "ipn-secret"), false);
});

test("NOWPayments invoice URLs are HTTPS provider URLs and USD matching keeps four-decimal precision", () => {
  assert.equal(isSafeNowPaymentsInvoiceUrl("https://nowpayments.io/payment/?iid=123"), true);
  assert.equal(isSafeNowPaymentsInvoiceUrl("https://evil.example/payment"), false);
  assert.equal(isSafeNowPaymentsInvoiceUrl("https://nowpayments.io.evil.example/payment"), false);
  assert.equal(sameUsdAmount("1.2345", 1.2345), true);
  assert.equal(sameUsdAmount("1.2344", 1.2345), false);
  assert.equal(sameUsdAmount("1.00001", 1), false);
});

test("NOWPayments only accepts fully matching finished payments for settlement", () => {
  const event = {
    payment_id: 123,
    order_id: "deposit-1",
    invoice_id: "invoice-1",
    price_amount: "5.00",
    price_currency: "usd",
    pay_currency: "btc",
    payment_status: "finished",
  };
  assert.equal(nowPaymentsPaymentMatchesDeposit(event, event, {
    paymentId: "123",
    orderId: "deposit-1",
    amountUsd: 5,
    invoiceId: "invoice-1",
  }), true);
  assert.equal(isFinalSuccessfulNowPaymentsStatus("finished"), true);
  assert.equal(isFinalSuccessfulNowPaymentsStatus("confirmed"), false);
  assert.equal(nowPaymentsPaymentMatchesDeposit(event, { ...event, price_amount: 4 }, {
    paymentId: "123",
    orderId: "deposit-1",
    amountUsd: 5,
    invoiceId: "invoice-1",
  }), false);
  assert.equal(nowPaymentsPaymentMatchesDeposit(event, { ...event, invoice_id: "other" }, {
    paymentId: "123",
    orderId: "deposit-1",
    amountUsd: 5,
    invoiceId: "invoice-1",
  }), false);
});

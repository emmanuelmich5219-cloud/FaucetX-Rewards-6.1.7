import assert from "node:assert/strict";
import test from "node:test";
import {
  faucetPayBaseUrl,
  faucetPayCheckoutFields,
  faucetPayMerchantUsername,
  faucetPayPaymentReference,
  renderFaucetPayCheckoutForm,
  renderFaucetPayHandoffForm,
  verifyFaucetPayPaymentResponse,
} from "../src/lib/faucetpay.ts";

test("FaucetPay accepts only official HTTPS base URLs and valid merchant usernames", () => {
  assert.equal(faucetPayBaseUrl(undefined).origin, "https://faucetpay.io");
  assert.equal(faucetPayMerchantUsername("merchant_123"), "merchant_123");
  assert.equal(faucetPayMerchantUsername("https://attacker.example"), null);
  assert.throws(() => faucetPayBaseUrl("http://faucetpay.io"));
  assert.throws(() => faucetPayBaseUrl("https://faucetpay.io.attacker.example"));
  assert.throws(() => faucetPayBaseUrl("https://faucetpay.io:8443"));
  assert.throws(() => faucetPayBaseUrl("https://faucetpay.io/custom"));
});

test("checkout fields use a numeric reference, USD-equivalent USDT, and no fixed pay coin", () => {
  const fields = faucetPayCheckoutFields({
    merchantUsername: "merchant_123",
    itemDescription: "FaucetX Advertising Balance deposit",
    amount: 25.5,
    currency: "USDT",
    reference: "583104729",
    callbackUrl: "https://api.faucetx.example/api/advertiser/faucetpay-ipn",
    successUrl: "https://faucetx.example/ad-deposit/faucetpay/deposit-id",
    cancelUrl: "https://faucetx.example/ad-deposit/faucetpay/deposit-id",
  });
  assert.equal(fields["amount1"], "25.50");
  assert.equal(fields["currency1"], "USDT");
  assert.equal(fields["currency2"], "");
  assert.equal(fields["custom"], "583104729");
  const html = renderFaucetPayCheckoutForm(fields);
  assert.match(html, /method="post"/);
  assert.match(html, /action="https:\/\/faucetpay\.io\/merchant\/webscr"/);
  assert.match(html, /name="custom" value="583104729"/);
  assert.doesNotMatch(html, /api_key|secret/i);
  const handoff = renderFaucetPayHandoffForm(
    "https://api.faucetx.example/api/ad-deposit/faucetpay/checkout/123",
    "a".repeat(64),
  );
  assert.match(handoff, /method="post"/);
  assert.match(handoff, /name="token" value="a{64}"/);
  assert.throws(() => renderFaucetPayHandoffForm("http://evil.example/checkout", "a".repeat(64)));
});

test("verified FaucetPay responses must match the merchant, reference, currency, and amount", () => {
  const verified = {
    valid: true,
    payment: {
      merchant_username: "merchant_123",
      transaction_id: "fp-tx-1",
      custom: "583104729",
      amount1: "25.50",
      currency1: "USDT",
      amount2: "25.50",
      currency2: "USDT",
      payer_username: "payer",
    },
  };
  const expected = {
    merchantUsername: "merchant_123",
    depositReference: "583104729",
    amount: 25.5,
    currency: "USDT",
  };
  assert.equal(verifyFaucetPayPaymentResponse(verified, expected)?.transactionId, "fp-tx-1");
  assert.equal(verifyFaucetPayPaymentResponse(verified, expected)?.amountPaid, 25.5);
  assert.equal(faucetPayPaymentReference(verified), "583104729");
  assert.equal(verifyFaucetPayPaymentResponse({ ...verified, valid: false }, expected), null);
  assert.equal(verifyFaucetPayPaymentResponse({
    ...verified,
    payment: { ...verified.payment, custom: "123456789" },
  }, expected), null);
  assert.equal(verifyFaucetPayPaymentResponse({
    ...verified,
    payment: { ...verified.payment, amount1: "25.49" },
  }, expected), null);
  assert.equal(verifyFaucetPayPaymentResponse({
    ...verified,
    payment: { ...verified.payment, currency1: "BTC" },
  }, expected), null);
  assert.equal(faucetPayPaymentReference({ valid: false, payment: verified.payment }), null);
});

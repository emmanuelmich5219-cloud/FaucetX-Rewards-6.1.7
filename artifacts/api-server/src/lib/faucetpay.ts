export const FAUCETPAY_DEFAULT_BASE_URL = "https://faucetpay.io";
export const FAUCETPAY_CHECKOUT_PATH = "/merchant/webscr";
export const FAUCETPAY_PRICING_CURRENCY = "USDT";

export type FaucetPayVerifiedPayment = {
  merchantUsername: string;
  transactionId: string;
  depositReference: string;
  amount: number;
  currency: string;
  amountPaid: number | null;
  paymentCurrency: string | null;
  payerUsername: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numericAmount(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function paymentRecord(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || value["valid"] !== true) return null;
  if (isRecord(value["payment"])) return value["payment"];
  if (isRecord(value["data"])) return value["data"];
  return value;
}

export function faucetPayPaymentReference(value: unknown): string | null {
  return text(paymentRecord(value)?.["custom"]);
}

export function faucetPayBaseUrl(value: string | undefined): URL {
  const configured = new URL(value || FAUCETPAY_DEFAULT_BASE_URL);
  if (
    configured.protocol !== "https:" ||
    configured.username ||
    configured.password ||
    configured.port ||
    configured.pathname !== "/" ||
    configured.search ||
    configured.hash ||
    !["faucetpay.io", "www.faucetpay.io"].includes(configured.hostname.toLowerCase())
  ) {
    throw new Error("FaucetPay base URL must be the official HTTPS FaucetPay host.");
  }
  return configured;
}

export function faucetPayMerchantUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(username)
    ? username
    : null;
}

export function verifyFaucetPayPaymentResponse(
  value: unknown,
  expected: {
    merchantUsername: string;
    depositReference: string;
    amount: number;
    currency: string;
  },
): FaucetPayVerifiedPayment | null {
  const payment = paymentRecord(value);
  if (!payment) return null;
  const merchantUsername = text(payment["merchant_username"]);
  const transactionId = text(payment["transaction_id"]) ?? text(payment["payment_id"]);
  const depositReference = text(payment["custom"]);
  const amount = numericAmount(payment["amount1"]);
  const currency = text(payment["currency1"])?.toUpperCase() ?? null;
  const amountPaid = numericAmount(payment["amount2"]);
  const paymentCurrency = text(payment["currency2"])?.toUpperCase() ?? null;
  const payerUsername = text(payment["payer_username"]) ?? text(payment["username"]);
  if (
    merchantUsername !== expected.merchantUsername ||
    !transactionId ||
    transactionId.length > 128 ||
    depositReference !== expected.depositReference ||
    amount === null ||
    Math.round(amount * 100) !== Math.round(expected.amount * 100) ||
    currency !== expected.currency.toUpperCase()
  ) return null;
  return {
    merchantUsername,
    transactionId,
    depositReference,
    amount,
    currency,
    amountPaid,
    paymentCurrency,
    payerUsername: payerUsername?.slice(0, 128) ?? null,
  };
}

export function faucetPayCheckoutFields(input: {
  merchantUsername: string;
  itemDescription: string;
  amount: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  successUrl: string;
  cancelUrl: string;
}): Record<string, string> {
  for (const value of [input.callbackUrl, input.successUrl, input.cancelUrl]) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("FaucetPay callback and return URLs must use HTTPS.");
    }
  }
  if (
    !faucetPayMerchantUsername(input.merchantUsername) ||
    !/^\d{8,10}$/.test(input.reference) ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0 ||
    input.currency.toUpperCase() !== FAUCETPAY_PRICING_CURRENCY
  ) throw new Error("FaucetPay checkout configuration is invalid.");
  return {
    merchant_username: input.merchantUsername,
    item_description: input.itemDescription.slice(0, 120),
    amount1: input.amount.toFixed(2),
    currency1: FAUCETPAY_PRICING_CURRENCY,
    currency2: "",
    custom: input.reference,
    callback_url: input.callbackUrl,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  };
}

export function renderFaucetPayCheckoutForm(fields: Record<string, string>): string {
  const escape = (value: string) => value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const inputs = Object.entries(fields)
    .map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`)
    .join("");
  return "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"referrer\" content=\"no-referrer\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<title>Opening FaucetPay</title></head><body>" +
    "<p>Redirecting securely to FaucetPay…</p>" +
    `<form id="faucetpay" method="post" action="${FAUCETPAY_DEFAULT_BASE_URL}${FAUCETPAY_CHECKOUT_PATH}">${inputs}</form>` +
    "<script>document.getElementById('faucetpay').submit()</script></body></html>";
}

export function renderFaucetPayHandoffForm(postUrl: string, token: string): string {
  const url = new URL(postUrl);
  if (url.protocol !== "https:" || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error("FaucetPay checkout handoff is invalid.");
  }
  const escape = (value: string) => value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"referrer\" content=\"no-referrer\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<title>Opening secure checkout</title></head><body>" +
    "<p>Preparing your secure FaucetPay checkout…</p>" +
    `<form id="handoff" method="post" action="${escape(url.toString())}">` +
    `<input type="hidden" name="token" value="${escape(token)}"></form>` +
    "<script>document.getElementById('handoff').submit()</script></body></html>";
}

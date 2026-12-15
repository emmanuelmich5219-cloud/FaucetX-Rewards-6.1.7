import { createHmac, timingSafeEqual } from "node:crypto";

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, child]) => [key, sortJsonValue(child)]),
    );
  }
  return value;
}

export function verifyNowPaymentsIpnSignature(
  body: Record<string, unknown>,
  signature: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !signature || !/^[\da-f]{128}$/i.test(signature)) return false;
  const expected = createHmac("sha512", secret)
    .update(JSON.stringify(sortJsonValue(body)), "utf8")
    .digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function isSafeNowPaymentsInvoiceUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "nowpayments.io" || url.hostname.endsWith(".nowpayments.io")) &&
      !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

export function isNowPaymentsPaymentId(value: unknown): value is string | number {
  return (
    (typeof value === "string" && /^\d{1,32}$/.test(value)) ||
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  );
}

export function sameUsdAmount(left: unknown, right: unknown): boolean {
  const toFourDecimalNumber = (value: unknown) => {
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric)) return null;
    const scaled = numeric * 10_000;
    const rounded = Math.round(scaled);
    return Math.abs(scaled - rounded) < 1e-8 ? rounded : null;
  };
  const first = toFourDecimalNumber(left);
  const second = toFourDecimalNumber(right);
  return first !== null && second !== null && first === second;
}

export function nowPaymentsPaymentMatchesDeposit(
  callback: Record<string, unknown>,
  provider: Record<string, unknown>,
  expected: {
    paymentId: string;
    orderId: string;
    amountUsd: number | string;
    invoiceId: string | null;
  },
): boolean {
  return isNowPaymentsPaymentId(provider["payment_id"]) &&
    String(provider["payment_id"]) === expected.paymentId &&
    String(callback["payment_id"] ?? "") === expected.paymentId &&
    String(provider["order_id"] ?? "") === expected.orderId &&
    String(callback["order_id"] ?? "") === expected.orderId &&
    sameUsdAmount(provider["price_amount"], expected.amountUsd) &&
    sameUsdAmount(callback["price_amount"], expected.amountUsd) &&
    typeof provider["price_currency"] === "string" &&
    provider["price_currency"].toLowerCase() === "usd" &&
    typeof callback["price_currency"] === "string" &&
    callback["price_currency"].toLowerCase() === "usd" &&
    (!expected.invoiceId ||
      (String(provider["invoice_id"] ?? "") === expected.invoiceId &&
        String(callback["invoice_id"] ?? "") === expected.invoiceId)) &&
    (typeof callback["pay_currency"] !== "string" ||
      typeof provider["pay_currency"] !== "string" ||
      callback["pay_currency"].toLowerCase() === provider["pay_currency"].toLowerCase()) &&
    typeof provider["payment_status"] === "string" &&
    provider["payment_status"] === callback["payment_status"];
}

export function isFinalSuccessfulNowPaymentsStatus(status: unknown): status is "finished" {
  return status === "finished";
}

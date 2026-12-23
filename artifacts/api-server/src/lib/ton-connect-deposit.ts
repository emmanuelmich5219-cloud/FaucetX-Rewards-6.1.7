import { Address, beginCell, toNano, type Cell, type Transaction } from "@ton/core";
import { TonClient } from "@ton/ton";

export const TON_USDT_JETTON_MASTER =
  "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
export const TON_USDT_DECIMALS = 6;
export const TON_NATIVE_DECIMALS = 9;
export const TON_MAINNET_CHAIN = "-239";
export const TON_FINALITY_DELAY_SECONDS = 15;
const USD_AMOUNT_PATTERN = /^\d{1,8}(?:\.\d{1,2})?$/;
const RATE_PATTERN = /^\d{1,12}(?:\.\d{1,12})?$/;
const MAX_CRYPTO_UNITS = 10n ** 30n;

export type TonDepositAsset = "usdt_ton" | "ton";

export type TonPaymentCandidate = {
  eventId: string;
  actionIndex: number;
  asset: TonDepositAsset;
  amountUnits: string;
  sender: string;
  recipient: string;
  comment: string;
  timestamp: number;
};

export function createTonCenterClient(apiKey = process.env["TONCENTER_API_KEY"]): TonClient {
  if (!apiKey) throw new Error("TONCENTER_API_KEY is not configured.");
  const endpoint = process.env["TONCENTER_API_URL"] ??
    "https://toncenter.com/api/v2/jsonRPC";
  const parsedEndpoint = new URL(endpoint);
  if (parsedEndpoint.protocol !== "https:" || parsedEndpoint.username || parsedEndpoint.password) {
    throw new Error("TONCENTER_API_URL must be an HTTPS URL without embedded credentials.");
  }
  return new TonClient({
    endpoint: parsedEndpoint.toString(),
    apiKey,
    timeout: 8_000,
  });
}

function decimalParts(value: number | string, pattern: RegExp): {
  units: bigint;
  scale: bigint;
} {
  let text = typeof value === "number" && Number.isFinite(value)
    ? value.toString()
    : typeof value === "string" ? value.trim() : "";
  const exponent = /^(\d+)(?:\.(\d*))?e([+-]?\d+)$/i.exec(text);
  if (exponent) {
    const digits = `${exponent[1]}${exponent[2] ?? ""}`;
    const point = exponent[1]!.length + Number(exponent[3]);
    text = point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${"0".repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  if (!pattern.test(text)) throw new Error("TON deposit decimal is invalid.");
  const [whole = "", fraction = ""] = text.split(".");
  return {
    units: BigInt(`${whole}${fraction}`),
    scale: 10n ** BigInt(fraction.length),
  };
}

export function normalizeTonAddress(value: string): string {
  let address: Address;
  try {
    address = Address.parse(value);
  } catch {
    throw new Error("TON address is invalid.");
  }
  if (address.workChain !== 0) throw new Error("TON deposits support Mainnet workchain 0 only.");
  return address.toRawString();
}

export function friendlyTonAddress(value: string): string {
  return Address.parse(value).toString({ urlSafe: true, bounceable: true });
}

export function calculateTonCryptoUnits(
  amountUsd: number | string,
  usdPerCoin: number | string,
  decimals: number,
): bigint {
  const amount = decimalParts(amountUsd, USD_AMOUNT_PATTERN);
  const rate = decimalParts(usdPerCoin, RATE_PATTERN);
  if (amount.units <= 0n || rate.units <= 0n || !Number.isInteger(decimals) ||
      decimals < 0 || decimals > 18) {
    throw new Error("TON quote amount or exchange rate is invalid.");
  }
  const numerator = amount.units * rate.scale * 10n ** BigInt(decimals);
  const denominator = amount.scale * rate.units;
  const units = (numerator + denominator - 1n) / denominator;
  if (units <= 0n || units > MAX_CRYPTO_UNITS) {
    throw new Error("TON quote amount exceeds supported limits.");
  }
  return units;
}

export function cryptoUnitsToDecimal(units: bigint | string, decimals: number): string {
  const value = typeof units === "bigint" ? units : BigInt(units);
  if (value < 0n || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error("TON crypto amount is invalid.");
  }
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function tonDepositMemo(reference: string, quoteId: string): string {
  if (!/^\d{10}$/.test(reference) || !/^[0-9a-f]{8}-/i.test(quoteId)) {
    throw new Error("TON deposit reference or quote ID is invalid.");
  }
  return `FX-${reference}-${quoteId.slice(0, 8).toLowerCase()}`;
}

export function tonNativeCommentPayload(memo: string): string {
  if (!/^FX-\d{10}-[0-9a-f]{8}$/.test(memo)) throw new Error("TON payment memo is invalid.");
  return beginCell().storeUint(0, 32).storeStringTail(memo).endCell().toBoc().toString("base64");
}

export function tonJettonTransferPayload(input: {
  amountUnits: string;
  recipientOwner: string;
  responseDestination: string;
  memo: string;
}): string {
  const amount = BigInt(input.amountUnits);
  if (amount <= 0n || amount > MAX_CRYPTO_UNITS) throw new Error("USDT amount is invalid.");
  if (!/^FX-\d{10}-[0-9a-f]{8}$/.test(input.memo)) throw new Error("USDT payment memo is invalid.");
  const forwardComment = beginCell()
    .storeUint(0, 32)
    .storeStringTail(input.memo)
    .endCell();
  return beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(0, 64)
    .storeCoins(amount)
    .storeAddress(Address.parse(input.recipientOwner))
    .storeAddress(Address.parse(input.responseDestination))
    .storeBit(0)
    .storeCoins(1n)
    .storeBit(1)
    .storeRef(forwardComment)
    .endCell()
    .toBoc()
    .toString("base64");
}

export function tonNativeConnectMessage(input: {
  recipient: string;
  amountNano: string;
  memo: string;
}): { address: string; amount: string; payload: string } {
  const amount = BigInt(input.amountNano);
  if (amount <= 0n || amount > MAX_CRYPTO_UNITS) throw new Error("TON payment amount is invalid.");
  return {
    address: friendlyTonAddress(input.recipient),
    amount: amount.toString(),
    payload: tonNativeCommentPayload(input.memo),
  };
}

export function tonJettonConnectMessage(input: {
  jettonWallet: string;
  amountNano: string;
  amountUnits: string;
  treasury: string;
  sender: string;
  memo: string;
}): { address: string; amount: string; payload: string } {
  return {
    address: friendlyTonAddress(input.jettonWallet),
    amount: toNano("0.05").toString(),
    payload: tonJettonTransferPayload({
      amountUnits: input.amountUnits,
      recipientOwner: input.treasury,
      responseDestination: input.sender,
      memo: input.memo,
    }),
  };
}

export async function resolveUsdtJettonWallet(
  ownerAddress: string,
  apiKey: string,
): Promise<string> {
  const client = createTonCenterClient(apiKey);
  const result = await client.runMethod(
    Address.parse(TON_USDT_JETTON_MASTER),
    "get_wallet_address",
    [{
      type: "slice",
      cell: beginCell().storeAddress(Address.parse(ownerAddress)).endCell(),
    }],
  );
  const wallet = result.stack.readAddress();
  return wallet.toString({ urlSafe: true, bounceable: true });
}

export type TonPriceQuote = {
  usdPerTon: string;
  provider: "coingecko" | "coinpaprika";
  quotedAt: string;
};

type TonPriceFetcherOptions = {
  fetcher?: typeof fetch;
  now?: () => number;
  apiKey?: string;
  apiKeyType?: "demo" | "pro";
  cacheTtlMs?: number;
};

const TON_PRICE_MAX_AGE_MS = 120_000;
const TON_PRICE_CACHE_TTL_MS = 30_000;

async function fetchJson(
  fetcher: typeof fetch,
  url: string,
  signal: AbortSignal,
  headers: Record<string, string> = { Accept: "application/json" },
): Promise<unknown> {
  const response = await fetcher(url, {
    headers,
    signal,
  });
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error(`Price provider rate limit exceeded (HTTP ${response.status}).`);
    }
    throw new Error(`Price provider returned HTTP ${response.status}.`);
  }
  return response.json();
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validatedPrice(value: unknown): string {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error("Price provider returned an invalid TON/USD rate.");
  }
  const text = String(value);
  const parts = decimalParts(text, RATE_PATTERN);
  if (parts.units <= 0n || Number(text) < 0.01 || Number(text) > 1_000_000) {
    throw new Error("Price provider returned an out-of-range TON/USD rate.");
  }
  return text;
}

export function createTonUsdPriceFetcher(
  options: TonPriceFetcherOptions = {},
): () => Promise<TonPriceQuote> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const cacheTtlMs = options.cacheTtlMs ?? TON_PRICE_CACHE_TTL_MS;
  let cachedQuote: TonPriceQuote | null = null;
  let cacheExpiresAt = 0;

  return async () => {
    const currentTime = now();
    if (
      cachedQuote &&
      cacheExpiresAt > currentTime &&
      currentTime - Date.parse(cachedQuote.quotedAt) <= TON_PRICE_MAX_AGE_MS
    ) return cachedQuote;

    const apiKey = options.apiKey ?? process.env["COINGECKO_API_KEY"]?.trim();
    const configuredKeyType = options.apiKeyType ??
      process.env["COINGECKO_API_KEY_TYPE"]?.trim().toLowerCase();
    const keyType = configuredKeyType ?? "demo";
    if (keyType !== "demo" && keyType !== "pro") {
      throw new Error("COINGECKO_API_KEY_TYPE must be either 'demo' or 'pro'.");
    }
    const endpoint = keyType === "pro"
      ? "https://pro-api.coingecko.com/api/v3/simple/price"
      : "https://api.coingecko.com/api/v3/simple/price";
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) headers[keyType === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = apiKey;

    const makeQuote = (value: unknown, updatedAt: number, provider: TonPriceQuote["provider"]) => {
      if (
        !Number.isFinite(updatedAt) ||
        updatedAt > now() + 30_000 ||
        now() - updatedAt > TON_PRICE_MAX_AGE_MS
      ) throw new Error("Price quote is stale or has an invalid timestamp.");
      const quote: TonPriceQuote = {
        usdPerTon: validatedPrice(value),
        provider,
        quotedAt: new Date(updatedAt).toISOString(),
      };
      cachedQuote = quote;
      cacheExpiresAt = Math.min(now() + cacheTtlMs, updatedAt + TON_PRICE_MAX_AGE_MS);
      return quote;
    };

    let primaryError: unknown;
    try {
      const url = `${endpoint}?ids=the-open-network&vs_currencies=usd&include_last_updated_at=true`;
      const data = record(await fetchJson(
        fetcher,
        url,
        AbortSignal.timeout(5_000),
        headers,
      ));
      const ton = record(data?.["the-open-network"]);
      const updatedAt = typeof ton?.["last_updated_at"] === "number"
        ? ton["last_updated_at"] * 1000
        : Number.NaN;
      return makeQuote(ton?.["usd"], updatedAt, "coingecko");
    } catch (error) {
      primaryError = error;
    }

    try {
      const data = record(await fetchJson(
        fetcher,
        "https://api.coinpaprika.com/v1/tickers/ton-toncoin?quotes=USD",
        AbortSignal.timeout(5_000),
      ));
      const quotes = record(data?.["quotes"]);
      const usd = record(quotes?.["USD"]);
      const updatedAt = typeof data?.["last_updated"] === "string"
        ? Date.parse(data["last_updated"])
        : Number.NaN;
      return makeQuote(usd?.["price"], updatedAt, "coinpaprika");
    } catch (fallbackError) {
      throw new Error(
        `TON/USD price is unavailable: CoinGecko ${primaryError instanceof Error ? primaryError.message : "request failed"}; CoinPaprika ${fallbackError instanceof Error ? fallbackError.message : "request failed"}`,
      );
    }
  };
}

export const fetchTonUsdPrice = createTonUsdPriceFetcher();

function parseTonComment(body: Cell): string | null {
  try {
    const slice = body.beginParse();
    if (slice.loadUint(32) !== 0) return null;
    const comment = slice.loadStringTail();
    return comment.length <= 128 ? comment : null;
  } catch {
    return null;
  }
}

function parseJettonNotification(body: Cell): {
  amountUnits: string;
  sender: string;
  comment: string;
} | null {
  try {
    const slice = body.beginParse();
    if (slice.loadUint(32) !== 0x7362d09c) return null;
    slice.loadUintBig(64);
    const amountUnits = slice.loadCoins().toString();
    const sender = slice.loadAddress();
    if (!sender) return null;
    const payload = slice.loadBit() ? slice.loadRef().beginParse() : slice;
    const comment = parseTonComment(payload.asCell());
    if (!comment) return null;
    return { amountUnits, sender: sender.toRawString(), comment };
  } catch {
    return null;
  }
}

function isSuccessfulTonTransaction(transaction: Transaction): boolean {
  const description = transaction.description;
  return description.type === "generic" &&
    !description.aborted &&
    description.computePhase.type === "vm" &&
    description.computePhase.success &&
    description.computePhase.exitCode === 0 &&
    (description.actionPhase == null || description.actionPhase.success);
}

export function findTonPaymentCandidate(
  transactions: readonly Transaction[],
  expected: {
    asset: TonDepositAsset;
    amountUnits: string;
    treasuryAddress: string;
    treasuryJettonWallet?: string;
    senderJettonWallet?: string;
    memo: string;
    notBefore: number;
    notAfter: number;
    nowSeconds?: number;
    finalityDelaySeconds?: number;
  },
): TonPaymentCandidate | null {
  const treasury = normalizeTonAddress(expected.treasuryAddress);
  const finalityDelay = expected.finalityDelaySeconds ?? TON_FINALITY_DELAY_SECONDS;
  const nowSeconds = expected.nowSeconds ?? Math.floor(Date.now() / 1000);

  for (const transaction of transactions) {
    if (
      transaction.now < expected.notBefore ||
      transaction.now > expected.notAfter ||
      transaction.now > nowSeconds - finalityDelay ||
      !isSuccessfulTonTransaction(transaction)
    ) continue;
    const message = transaction.inMessage;
    if (!message || message.info.type !== "internal" || message.info.bounced) continue;
    const recipient = message.info.dest.toRawString();
    if (expected.asset === "ton") {
      if (recipient !== treasury) continue;
      const comment = parseTonComment(message.body);
      const amountUnits = message.info.value.coins.toString();
      if (!comment || comment !== expected.memo || BigInt(amountUnits) <= 0n) continue;
      return {
        eventId: transaction.hash().toString("hex"),
        actionIndex: 0,
        asset: "ton",
        amountUnits,
        sender: message.info.src.toRawString(),
        recipient,
        comment,
        timestamp: transaction.now,
      };
    }

    if (
      !expected.treasuryJettonWallet ||
      !expected.senderJettonWallet ||
      recipient !== normalizeTonAddress(expected.treasuryJettonWallet) ||
      message.info.src.toRawString() !== normalizeTonAddress(expected.senderJettonWallet)
    ) continue;
    const notification = parseJettonNotification(message.body);
    if (
      !notification ||
      notification.comment !== expected.memo ||
      BigInt(notification.amountUnits) <= 0n
    ) continue;
    return {
      eventId: transaction.hash().toString("hex"),
      actionIndex: 0,
      asset: "usdt_ton",
      amountUnits: notification.amountUnits,
      sender: notification.sender,
      recipient: treasury,
      comment: notification.comment,
      timestamp: transaction.now,
    };
  }
  return null;
}

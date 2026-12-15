import { createHmac, timingSafeEqual } from "node:crypto";

type TelegramWebAppUser = { id: number };

function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, child]) => [key, sortedJson(child)]),
    );
  }
  return value;
}

export function verifyTelegramWebAppInitData(
  initData: string | undefined,
  botToken: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): TelegramWebAppUser | null {
  if (!initData || !botToken || initData.length > 8192) return null;
  const params = new URLSearchParams(initData);
  if ([...params.keys()].some((key) => params.getAll(key).length !== 1)) return null;
  const receivedHash = params.get("hash");
  const authDateText = params.get("auth_date");
  const userText = params.get("user");
  if (
    !receivedHash ||
    !/^[\da-f]{64}$/i.test(receivedHash) ||
    !authDateText ||
    !/^\d{1,12}$/.test(authDateText) ||
    !userText
  ) return null;

  const authDate = Number(authDateText);
  if (!Number.isSafeInteger(authDate) || authDate > nowSeconds + 30 || nowSeconds - authDate > 86400) {
    return null;
  }

  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expectedHash = createHmac("sha256", secretKey).update(dataCheckString).digest();
  const received = Buffer.from(receivedHash, "hex");
  if (received.length !== expectedHash.length || !timingSafeEqual(received, expectedHash)) {
    return null;
  }

  try {
    const user = JSON.parse(userText) as { id?: unknown };
    if (typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
    return { id: user.id };
  } catch {
    return null;
  }
}

export function telegramInitDataMatchesUser(
  initData: string | undefined,
  botToken: string | undefined,
  expectedTelegramId: number | null | undefined,
): boolean {
  const authenticated = verifyTelegramWebAppInitData(initData, botToken);
  return authenticated !== null && authenticated.id === expectedTelegramId;
}

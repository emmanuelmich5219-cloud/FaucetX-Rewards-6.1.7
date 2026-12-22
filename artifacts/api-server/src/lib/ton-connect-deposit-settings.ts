import { normalizeTonAddress } from "./ton-connect-deposit.js";

export const tonConnectDepositSettingKeys = [
  "ton_connect_enabled",
  "ton_usdt_enabled",
  "ton_native_enabled",
  "ton_connect_min_deposit_usd",
  "ton_connect_max_deposit_usd",
  "ton_connect_pending_expiry_minutes",
  "ton_connect_quote_validity_minutes",
  "ton_connect_usdt_usd_rate",
  "ton_connect_treasury_address",
] as const;

type Settings = Partial<Record<typeof tonConnectDepositSettingKeys[number], unknown>>;

export function validateTonConnectDepositSettings(
  payload: Record<string, unknown>,
  current: object,
  environment: {
    tonCenterApiKeyPresent: boolean;
  },
): string | null {
  const merged: Settings = { ...current, ...payload };
  for (const key of ["ton_connect_enabled", "ton_usdt_enabled", "ton_native_enabled"] as const) {
    if (key in payload && typeof payload[key] !== "boolean") {
      return `${key} must be a boolean`;
    }
  }
  for (const key of [
    "ton_connect_min_deposit_usd",
    "ton_connect_max_deposit_usd",
  ] as const) {
    const value = merged[key];
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 1_000_000 ||
      Number(value.toFixed(2)) !== value
    ) return `${key} must be a positive USD amount with at most two decimal places`;
  }
  if (
    Number(merged.ton_connect_max_deposit_usd) <
    Number(merged.ton_connect_min_deposit_usd)
  ) return "TON Connect maximum deposit must be greater than or equal to its minimum deposit";

  for (const [key, minimum, maximum] of [
    ["ton_connect_pending_expiry_minutes", 15, 10_080],
    ["ton_connect_quote_validity_minutes", 1, 30],
  ] as const) {
    const value = merged[key];
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < minimum ||
      value > maximum
    ) return `${key} must be an integer between ${minimum} and ${maximum}`;
  }
  const rate = merged.ton_connect_usdt_usd_rate;
  if (
    typeof rate !== "number" ||
    !Number.isFinite(rate) ||
    rate <= 0 ||
    rate > 10 ||
    Number(rate.toFixed(8)) !== rate
  ) return "USDT/USD rate must be greater than zero and at most 10 with no more than eight decimal places";

  if ("ton_connect_treasury_address" in payload) {
    const address = payload["ton_connect_treasury_address"];
    if (typeof address !== "string" || !address.trim()) {
      return "Configure a TON Mainnet treasury wallet address";
    }
    try {
      normalizeTonAddress(address.trim());
    } catch {
      return "Treasury wallet must be a valid TON Mainnet workchain 0 address";
    }
  }
  const treasury = merged.ton_connect_treasury_address;
  if (typeof treasury !== "string" || !treasury.trim()) {
    if (merged.ton_connect_enabled === true) {
      return "Configure a TON Mainnet treasury wallet before enabling TON Connect deposits";
    }
  } else {
    try {
      normalizeTonAddress(treasury);
    } catch {
      return "Treasury wallet must be a valid TON Mainnet workchain 0 address";
    }
  }

  if (
    merged.ton_connect_enabled === true &&
    merged.ton_usdt_enabled !== true &&
    merged.ton_native_enabled !== true
  ) return "Enable at least one TON payment asset before enabling TON Connect deposits";
  if (merged.ton_connect_enabled === true && !environment.tonCenterApiKeyPresent) {
    return "Configure the server-side TONCENTER_API_KEY before enabling TON Connect deposits";
  }
  return null;
}

type JsonRecord = Record<string, unknown>;

export type TelegramCryptoDepositConfigurationDiagnostics = {
  supabase_client_available: boolean;
  supabase_url_present: boolean;
  supabase_service_role_key_present: boolean;
  platform_settings_query_successful: boolean;
  platform_settings_found: boolean;
  bot_crypto_enabled: boolean | null;
  nowpayments_enabled: boolean | null;
  api_key_present: boolean;
  ipn_secret_present: boolean;
  mini_app_url_present: boolean;
  mini_app_url_valid: boolean;
};

export type TelegramCryptoDepositConfigurationCheck = {
  diagnostics: TelegramCryptoDepositConfigurationDiagnostics;
  failure_reason:
    | "supabase_unavailable"
    | "platform_settings_query_failed"
    | "platform_settings_missing"
    | "crypto_deposits_disabled"
    | "nowpayments_disabled"
    | "api_key_missing"
    | "ipn_secret_missing"
    | "mini_app_url_missing"
    | "mini_app_url_invalid"
    | null;
  mini_app_url: string | null;
};

export type TelegramCryptoDepositConfigurationFailure =
  Exclude<TelegramCryptoDepositConfigurationCheck["failure_reason"], null>;

export function telegramCryptoDepositConfigurationMessage(
  reason: TelegramCryptoDepositConfigurationFailure,
): string {
  switch (reason) {
    case "crypto_deposits_disabled":
      return "Crypto deposits are currently disabled. Please contact FaucetX support.";
    case "nowpayments_disabled":
      return "Crypto deposits are unavailable because NOWPayments is disabled in platform settings. Please contact FaucetX support.";
    case "api_key_missing":
    case "ipn_secret_missing":
      return "Crypto deposits are unavailable because payment configuration is incomplete. Please contact FaucetX support.";
    case "mini_app_url_missing":
    case "mini_app_url_invalid":
      return "Crypto deposits are unavailable because the deposit page is not configured correctly. Please contact FaucetX support.";
    case "supabase_unavailable":
    case "platform_settings_query_failed":
    case "platform_settings_missing":
      return "Crypto deposits are temporarily unavailable because the deposit service could not load its configuration. Please try again later.";
  }
}

export class TelegramCryptoDepositConfigurationError extends Error {
  readonly failureReason: TelegramCryptoDepositConfigurationFailure;

  constructor(failureReason: TelegramCryptoDepositConfigurationFailure) {
    super(telegramCryptoDepositConfigurationMessage(failureReason));
    this.name = "TelegramCryptoDepositConfigurationError";
    this.failureReason = failureReason;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasValue(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function checkTelegramCryptoDepositConfiguration(input: {
  supabaseClientAvailable: boolean;
  supabaseUrlPresent: boolean;
  supabaseServiceRoleKeyPresent: boolean;
  settingsQuerySuccessful: boolean;
  settings: unknown;
  apiKeyOverride: string | undefined;
  ipnSecretOverride: string | undefined;
  requireCryptoEnabled?: boolean;
}): TelegramCryptoDepositConfigurationCheck {
  const settings = isRecord(input.settings) ? input.settings : null;
  const configuredUrl = settings?.["telegram_mini_app_url"];
  let validUrl: string | null = null;
  if (typeof configuredUrl === "string") {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        validUrl = parsed.toString();
      }
    } catch {
      validUrl = null;
    }
  }

  const diagnostics: TelegramCryptoDepositConfigurationDiagnostics = {
    supabase_client_available: input.supabaseClientAvailable,
    supabase_url_present: input.supabaseUrlPresent,
    supabase_service_role_key_present: input.supabaseServiceRoleKeyPresent,
    platform_settings_query_successful: input.settingsQuerySuccessful,
    platform_settings_found: settings !== null,
    bot_crypto_enabled: typeof settings?.["bot_crypto_enabled"] === "boolean"
      ? settings["bot_crypto_enabled"]
      : null,
    nowpayments_enabled: typeof settings?.["nowpayments_enabled"] === "boolean"
      ? settings["nowpayments_enabled"]
      : null,
    api_key_present: hasValue(input.apiKeyOverride) || hasValue(settings?.["nowpayments_api_key"]),
    ipn_secret_present: hasValue(input.ipnSecretOverride) || hasValue(settings?.["nowpayments_ip_secret"]),
    mini_app_url_present: hasValue(configuredUrl),
    mini_app_url_valid: validUrl !== null,
  };

  let failure_reason: TelegramCryptoDepositConfigurationCheck["failure_reason"] = null;
  if (!input.supabaseClientAvailable) failure_reason = "supabase_unavailable";
  else if (!input.settingsQuerySuccessful) failure_reason = "platform_settings_query_failed";
  else if (!settings) failure_reason = "platform_settings_missing";
  else if (input.requireCryptoEnabled !== false && diagnostics.bot_crypto_enabled !== true) {
    failure_reason = "crypto_deposits_disabled";
  } else if (diagnostics.nowpayments_enabled !== true) failure_reason = "nowpayments_disabled";
  else if (!diagnostics.api_key_present) failure_reason = "api_key_missing";
  else if (!diagnostics.ipn_secret_present) failure_reason = "ipn_secret_missing";
  else if (!diagnostics.mini_app_url_present) failure_reason = "mini_app_url_missing";
  else if (!diagnostics.mini_app_url_valid) failure_reason = "mini_app_url_invalid";

  return { diagnostics, failure_reason, mini_app_url: validUrl };
}

export function safeTelegramCryptoDiagnosticMessage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value
    .replace(/\b(api[_-]?key|ipn[_-]?secret|bot[_-]?token|service[_-]?role[_-]?key)\s*[:=]\s*["']?[^,\s;"']+/gi, "$1=[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, "[redacted-bot-token]")
    .replace(/\beyJ[A-Za-z0-9_-]{20,}\b/g, "[redacted-token]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted-url]")
    .slice(0, 300);
}

export function telegramCryptoDepositRpcDiagnostics(
  data: unknown,
  error?: { code?: string; message?: string } | null,
): {
  rpc_success: boolean;
  rpc_code: string;
  profile_lookup: "not_found" | "found" | "unknown";
  advertiser_account: "inactive_or_missing" | "active" | "unknown";
  error_code: string | null;
  error_message: string | null;
} {
  const result = isRecord(data) ? data : null;
  const code = typeof result?.["code"] === "string" ? result["code"] : "invalid_response";
  const failed = Boolean(error) || result?.["success"] !== true;
  return {
    rpc_success: !failed,
    rpc_code: code,
    profile_lookup: code === "profile_not_found" ? "not_found"
      : code === "invalid_response" && error ? "unknown"
      : "found",
    advertiser_account: code === "advertiser_unavailable" ? "inactive_or_missing"
      : code === "profile_not_found" || (code === "invalid_response" && error) ? "unknown"
      : "active",
    error_code: typeof error?.code === "string" ? error.code : null,
    error_message: safeTelegramCryptoDiagnosticMessage(error?.message),
  };
}

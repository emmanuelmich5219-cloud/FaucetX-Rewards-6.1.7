import assert from "node:assert/strict";
import test from "node:test";
import {
  checkTelegramCryptoDepositConfiguration,
  safeTelegramCryptoDiagnosticMessage,
  telegramCryptoDepositConfigurationMessage,
  telegramCryptoDepositRpcDiagnostics,
} from "../src/lib/telegram-crypto-deposit-diagnostics.ts";

const configuredSettings = {
  bot_crypto_enabled: true,
  nowpayments_enabled: true,
  telegram_mini_app_url: "https://faucetx.example/app",
};

function check(overrides: Record<string, unknown> = {}) {
  return checkTelegramCryptoDepositConfiguration({
    supabaseClientAvailable: true,
    supabaseUrlPresent: true,
    supabaseServiceRoleKeyPresent: true,
    settingsQuerySuccessful: true,
    settings: configuredSettings,
    apiKeyOverride: "api-key",
    ipnSecretOverride: "ipn-secret",
    ...overrides,
  });
}

test("Crypto diagnostics distinguish Supabase client and settings-query failures", () => {
  assert.equal(check({ supabaseClientAvailable: false }).failure_reason, "supabase_unavailable");
  assert.equal(check({ settingsQuerySuccessful: false }).failure_reason, "platform_settings_query_failed");
  assert.equal(check({ settings: null }).failure_reason, "platform_settings_missing");
});

test("Crypto diagnostics identify disabled switches, absent credentials, and invalid Mini App URLs", () => {
  assert.equal(check({ settings: { ...configuredSettings, bot_crypto_enabled: false } }).failure_reason, "crypto_deposits_disabled");
  assert.equal(check({ settings: { ...configuredSettings, nowpayments_enabled: false } }).failure_reason, "nowpayments_disabled");
  assert.equal(check({ apiKeyOverride: undefined }).failure_reason, "api_key_missing");
  assert.equal(check({ ipnSecretOverride: undefined }).failure_reason, "ipn_secret_missing");
  assert.equal(check({ settings: { ...configuredSettings, telegram_mini_app_url: null } }).failure_reason, "mini_app_url_missing");
  assert.equal(check({ settings: { ...configuredSettings, telegram_mini_app_url: "http://insecure.example" } }).failure_reason, "mini_app_url_invalid");
});

test("Telegram receives a specific safe explanation for disabled or incomplete configuration", () => {
  assert.match(
    telegramCryptoDepositConfigurationMessage("nowpayments_disabled"),
    /NOWPayments is disabled in platform settings/,
  );
  assert.match(
    telegramCryptoDepositConfigurationMessage("api_key_missing"),
    /payment configuration is incomplete/,
  );
  assert.match(
    telegramCryptoDepositConfigurationMessage("ipn_secret_missing"),
    /payment configuration is incomplete/,
  );
});

test("valid Crypto configuration exposes status flags but never credential values", () => {
  assert.deepEqual(check(), {
    diagnostics: {
      supabase_client_available: true,
      supabase_url_present: true,
      supabase_service_role_key_present: true,
      platform_settings_query_successful: true,
      platform_settings_found: true,
      bot_crypto_enabled: true,
      nowpayments_enabled: true,
      api_key_present: true,
      ipn_secret_present: true,
      mini_app_url_present: true,
      mini_app_url_valid: true,
    },
    failure_reason: null,
    mini_app_url: "https://faucetx.example/app",
  });
});

test("diagnostic messages redact credentials, JWTs, and URLs", () => {
  const message = safeTelegramCryptoDiagnosticMessage(
    "api_key=secret123 token eyJabcdefghijklmnopqrstuvwxyz12345 https://private.example/path",
  );
  assert.equal(message?.includes("secret123"), false);
  assert.equal(message?.includes("eyJabcdefghijklmnopqrstuvwxyz12345"), false);
  assert.equal(message?.includes("private.example"), false);
});

test("RPC diagnostics identify missing profiles, inactive advertisers, provider config, and pending orders", () => {
  assert.equal(telegramCryptoDepositRpcDiagnostics({ success: false, code: "profile_not_found" }).profile_lookup, "not_found");
  assert.equal(telegramCryptoDepositRpcDiagnostics({ success: false, code: "advertiser_unavailable" }).advertiser_account, "inactive_or_missing");
  assert.equal(telegramCryptoDepositRpcDiagnostics({ success: false, code: "provider_disabled" }).rpc_code, "provider_disabled");

  const started = telegramCryptoDepositRpcDiagnostics({ success: true, code: "amount_session_started" });
  assert.equal(started.profile_lookup, "found");
  assert.equal(started.advertiser_account, "active");
  assert.equal(started.rpc_success, true);

  const pending = telegramCryptoDepositRpcDiagnostics({ success: true, code: "pending_exists" });
  assert.equal(pending.rpc_success, true);
  assert.equal(pending.rpc_code, "pending_exists");
});

test("RPC diagnostics retain safe database error codes and redact sensitive message fields", () => {
  const details = telegramCryptoDepositRpcDiagnostics(null, {
    code: "PGRST202",
    message: "api_key=secret123 https://private.example",
  });
  assert.equal(details.error_code, "PGRST202");
  assert.doesNotMatch(details.error_message ?? "", /secret123|private\.example/);
  assert.equal(details.profile_lookup, "unknown");
});

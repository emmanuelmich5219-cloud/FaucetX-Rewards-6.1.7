export function sanitizeAdminPlatformSettings(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const safeSettings = { ...settings };
  delete safeSettings.nowpayments_api_key;
  delete safeSettings.nowpayments_ip_secret;
  return safeSettings;
}

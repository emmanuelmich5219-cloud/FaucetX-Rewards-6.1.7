import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeAdminPlatformSettings } from "../src/lib/admin-platform-settings.js";

test("admin settings responses omit payment provider credentials", () => {
  const settings = sanitizeAdminPlatformSettings({
    id: 1,
    exchange_rate_fcx_usd: 0.001,
    nowpayments_api_key: "must-not-be-returned",
    nowpayments_ip_secret: "must-not-be-returned",
  });

  assert.deepEqual(settings, {
    id: 1,
    exchange_rate_fcx_usd: 0.001,
  });
});

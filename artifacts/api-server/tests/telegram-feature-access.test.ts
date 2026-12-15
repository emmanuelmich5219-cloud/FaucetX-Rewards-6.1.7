import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessTelegramEarningAds,
  shouldRestrictTelegramEarningAdsUpdate,
  telegramMaintenanceCallbackExempt,
  telegramMaintenanceMessageExempt,
} from "../src/lib/telegram-feature-access.ts";

const dependencies = (isAdministrator: boolean, maintenanceSetting: boolean | null) => ({
  async isAdministrator() {
    return isAdministrator;
  },
  async readMaintenanceSetting() {
    return maintenanceSetting;
  },
});

test("maintenance mode restricts ordinary users and allows verified administrators", async () => {
  assert.equal(await canAccessTelegramEarningAds(10, dependencies(false, true)), false);
  assert.equal(await canAccessTelegramEarningAds(11, dependencies(true, true)), true);
});

test("maintenance off allows ordinary users and administrators", async () => {
  assert.equal(await canAccessTelegramEarningAds(10, dependencies(false, false)), true);
  assert.equal(await canAccessTelegramEarningAds(11, dependencies(true, false)), true);
});

test("maintenance-setting read failure fails closed only for ordinary users", async () => {
  assert.equal(await canAccessTelegramEarningAds(10, dependencies(false, null)), false);
  assert.equal(await canAccessTelegramEarningAds(11, dependencies(true, null)), true);
});

test("campaign ownership alone does not grant administrator access", async () => {
  const campaignOwner = { isCampaignOwner: true, isAdministrator: false };
  assert.equal(
    await canAccessTelegramEarningAds(10, dependencies(campaignOwner.isAdministrator, true)),
    false,
  );
});

test("ordinary messages cannot bypass maintenance through advertiser or task entry points", () => {
  for (const text of [
    "💸 Start Earning",
    "📊 Ads",
    "📢 Join chats",
    "🤖 Message Bot",
    "📣 New Chats Ad",
    "🤖 New Bot Ad",
    "📢 Channel",
    "/ads",
    "/join",
    "/campaign",
  ]) {
    assert.equal(telegramMaintenanceMessageExempt(text), false, text);
  }
});

test("ordinary users remain blocked when restricted commands or callbacks are sent directly", async () => {
  const restricted = dependencies(false, true);
  assert.equal(
    await shouldRestrictTelegramEarningAdsUpdate(10, { messageText: "/campaign" }, restricted),
    true,
  );
  assert.equal(
    await shouldRestrictTelegramEarningAdsUpdate(10, {
      callbackData: "adw:01234567-89ab-cdef-0123-456789abcdef:1:submit",
    }, restricted),
    true,
  );
  assert.equal(
    await shouldRestrictTelegramEarningAdsUpdate(10, {
      callbackData: "t:01234567-89ab-cdef-0123-456789abcdef:1:joined",
    }, restricted),
    true,
  );
});

test("Balance, Referral, Wallet, Deposit, Withdraw, Home and safe start commands remain available", () => {
  for (const text of [
    "💰 Balance",
    "👥 Referral",
    "🏦 Wallet",
    "📥 Deposit",
    "📤 Withdraw",
    "🏠 Home",
    "/start",
    "/balance",
    "/referral",
  ]) {
    assert.equal(telegramMaintenanceMessageExempt(text), true, text);
  }
});

test("ordinary Balance and Referral callback actions remain available in maintenance", async () => {
  const maintenance = dependencies(false, true);
  assert.equal(
    await shouldRestrictTelegramEarningAdsUpdate(10, { callbackData: "balance_refresh" }, maintenance),
    false,
  );
  assert.equal(
    await shouldRestrictTelegramEarningAdsUpdate(10, { callbackData: "referral_earnings" }, maintenance),
    false,
  );
});

test("maintenance callbacks exempt only Balance, Referral, Deposit and task Home actions", () => {
  for (const callback of [
    "balance_refresh",
    "referral_refresh",
    "referral_dashboard",
    "referral_my",
    "referral_earnings",
    "wallet_deposit_crypto",
    "wallet_deposit_faucetpay",
    "wallet_deposit_card",
    "wallet_deposit_telegram_star",
    "wallet_deposit_ton_connect",
    "wallet_crypto_cancel",
    "wallet_crypto_continue:01234567-89ab-cdef-0123-456789abcdef",
    "wallet_crypto_new:01234567-89ab-cdef-0123-456789abcdef",
    "t:01234567-89ab-cdef-0123-456789abcdef:1:home",
  ]) {
    assert.equal(telegramMaintenanceCallbackExempt(callback), true, callback);
  }
  for (const callback of [
    "t:01234567-89ab-cdef-0123-456789abcdef:1:joined",
    "t:01234567-89ab-cdef-0123-456789abcdef:1:started",
    "adw:01234567-89ab-cdef-0123-456789abcdef:1:verify",
    "adw:01234567-89ab-cdef-0123-456789abcdef:1:submit",
    "forged-admin",
    "wallet_deposit_forged",
  ]) {
    assert.equal(telegramMaintenanceCallbackExempt(callback), false, callback);
  }
});

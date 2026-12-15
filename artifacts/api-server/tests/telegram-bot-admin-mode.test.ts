import assert from "node:assert/strict";
import test from "node:test";
import {
  telegramBotAdminModeEnabled,
  telegramBotAdminState,
} from "../src/lib/telegram-bot-admin-mode.ts";

type AdminModeClient = NonNullable<Parameters<typeof telegramBotAdminState>[1]>;

function rpcClient(data: unknown, error: unknown = null): AdminModeClient {
  return {
    rpc: async () => ({ data, error }),
  } as unknown as AdminModeClient;
}

test("Bot Admin Mode distinguishes primary identity from the immediate ON/OFF setting", async () => {
  assert.deepEqual(
    await telegramBotAdminState(8307302561, rpcClient({
      is_primary: true,
      mode_enabled: true,
      test_mode_enabled: true,
    })),
    { isPrimary: true, modeEnabled: true, testModeEnabled: true },
  );
  assert.deepEqual(
    await telegramBotAdminState(8307302561, rpcClient({
      is_primary: true,
      mode_enabled: false,
      test_mode_enabled: false,
    })),
    { isPrimary: true, modeEnabled: false, testModeEnabled: false },
  );
  assert.deepEqual(
    await telegramBotAdminState(123456, rpcClient({
      is_primary: false,
      mode_enabled: false,
      test_mode_enabled: false,
    })),
    { isPrimary: false, modeEnabled: false, testModeEnabled: false },
  );
});

test("Bot Admin Mode fails closed for invalid identities and RPC failures", async () => {
  assert.equal(await telegramBotAdminModeEnabled(0, rpcClient(null)), false);
  await assert.rejects(
    telegramBotAdminState(8307302561, rpcClient(null)),
    /invalid authorization result/,
  );
  await assert.rejects(
    telegramBotAdminState(8307302561, rpcClient(null, new Error("database unavailable"))),
    /Unable to verify Telegram Bot Admin Mode/,
  );
  await assert.rejects(
    telegramBotAdminState(123456, rpcClient({
      is_primary: false,
      mode_enabled: true,
      test_mode_enabled: true,
    })),
    /invalid authorization result/,
  );
  await assert.rejects(
    telegramBotAdminState(8307302561, rpcClient({
      is_primary: true,
      mode_enabled: false,
      test_mode_enabled: true,
    })),
    /invalid authorization result/,
  );
});

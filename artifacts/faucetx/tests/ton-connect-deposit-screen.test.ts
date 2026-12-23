import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const screenSource = await readFile(
  new URL("../src/screens/TonConnectDepositScreen.tsx", import.meta.url),
  "utf8",
);

test("TON deposit details keeps the reference copy action without the explanatory paragraph", () => {
  assert.doesNotMatch(
    screenSource,
    /Send only the selected asset to the FaucetX Mainnet treasury/,
  );
  assert.match(screenSource, /onClick=\{\(\) => void copyReference\(\)\}/);
  assert.match(screenSource, /aria-label="Copy deposit reference"/);
  assert.match(screenSource, /Payment instructions · TON Mainnet/);
  assert.match(screenSource, /Memo: \{quote\.memo\}/);
});

test("connected wallet displays and copies the friendly address while retaining the raw wallet address", () => {
  assert.match(screenSource, /formatTonWalletAddress\(walletAddress\)/);
  assert.match(screenSource, /writeText\(friendlyWalletAddress\)/);
  assert.match(screenSource, /aria-label="Copy connected wallet address"/);
  assert.match(screenSource, /wallet_address: walletAddress/);
});

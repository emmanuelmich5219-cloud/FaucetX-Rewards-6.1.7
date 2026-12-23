import assert from "node:assert/strict";
import test from "node:test";
import { Address, beginCell, Cell, type Transaction } from "@ton/core";
import {
  calculateTonCryptoUnits,
  cryptoUnitsToDecimal,
  findTonPaymentCandidate,
  normalizeTonAddress,
  TON_USDT_JETTON_MASTER,
  tonJettonTransferPayload,
  tonNativeCommentPayload,
} from "../src/lib/ton-connect-deposit.ts";
import {
  parseTelegramTonConnectDepositAmount,
  telegramTonConnectDepositAmountPrompt,
  telegramTonConnectDepositCancelKeyboard,
  telegramTonConnectDepositKeyboard,
  telegramTonConnectDepositMessage,
  telegramTonConnectDepositPageUrl,
  tonConnectDepositDetailsForMiniApp,
} from "../src/lib/telegram-ton-connect-deposit.ts";

const treasury = new Address(0, Buffer.alloc(32, 1));
const sender = new Address(0, Buffer.alloc(32, 2));
const treasuryJettonWallet = new Address(0, Buffer.alloc(32, 3));
const senderJettonWallet = new Address(0, Buffer.alloc(32, 4));
const memo = "FX-0123456789-abcdef12";
const quoteTime = 1_800_000_000;

test("TON crypto conversions use ceiling-rounded integer base units", () => {
  assert.equal(calculateTonCryptoUnits("12.34", "1", 6), 12_340_000n);
  assert.equal(calculateTonCryptoUnits("12.34", "2.5", 9), 4_936_000_000n);
  assert.equal(calculateTonCryptoUnits("1", 1e-8, 6), 100_000_000_000_000n);
  assert.equal(cryptoUnitsToDecimal("4936000000", 9), "4.936");
  assert.throws(() => calculateTonCryptoUnits("1.001", "1", 6), /invalid/);
});

test("native TON comments and USDT Jetton transfer payload encode their exact payment data", () => {
  const native = Cell.fromBoc(Buffer.from(tonNativeCommentPayload(memo), "base64"))[0]!;
  const nativeSlice = native.beginParse();
  assert.equal(nativeSlice.loadUint(32), 0);
  assert.equal(nativeSlice.loadStringTail(), memo);

  const jettonPayload = tonJettonTransferPayload({
    amountUnits: "1234567",
    recipientOwner: treasury.toRawString(),
    responseDestination: sender.toRawString(),
    memo,
  });
  const jetton = Cell.fromBoc(Buffer.from(jettonPayload, "base64"))[0]!.beginParse();
  assert.equal(jetton.loadUint(32), 0x0f8a7ea5);
  jetton.loadUintBig(64);
  assert.equal(jetton.loadCoins(), 1_234_567n);
  assert.equal(jetton.loadAddress()?.toRawString(), treasury.toRawString());
  assert.equal(jetton.loadAddress()?.toRawString(), sender.toRawString());
  jetton.loadBit();
  jetton.loadCoins();
  assert.equal(jetton.loadBit(), true);
  const forwardPayload = jetton.loadRef().beginParse();
  assert.equal(forwardPayload.loadUint(32), 0);
  assert.equal(forwardPayload.loadStringTail(), memo);
});

function rawTransaction(input: {
  timestamp: number;
  source: Address;
  destination: Address;
  coins: bigint;
  body: Cell;
  hash: string;
  aborted?: boolean;
}): Transaction {
  return {
    now: input.timestamp,
    description: {
      type: "generic",
      aborted: input.aborted ?? false,
      computePhase: {
        type: "vm",
        success: true,
        exitCode: 0,
      },
      actionPhase: { success: true },
    },
    inMessage: {
      info: {
        type: "internal",
        src: input.source,
        dest: input.destination,
        bounced: false,
        value: { coins: input.coins },
      },
      body: input.body,
    },
    hash: () => Buffer.from(input.hash, "hex"),
  } as Transaction;
}

test("native payment verification parses finalized raw TON transactions", () => {
  const expected = {
    asset: "ton" as const,
    amountUnits: "1000000000",
    treasuryAddress: treasury.toRawString(),
    memo,
    notBefore: quoteTime - 100,
    notAfter: quoteTime + 300,
    nowSeconds: quoteTime + 60,
  };
  const body = beginCell().storeUint(0, 32).storeStringTail(memo).endCell();
  const tx = rawTransaction({
    timestamp: quoteTime,
    source: sender,
    destination: treasury,
    coins: 1_000_000_000n,
    body,
    hash: "a1".repeat(32),
  });
  assert.equal(findTonPaymentCandidate([tx], expected)?.asset, "ton");
  assert.equal(findTonPaymentCandidate(
    [tx],
    { ...expected, memo: "FX-9999999999-abcdef12" },
  ), null);
  assert.equal(findTonPaymentCandidate(
    [{ ...tx, description: { ...tx.description, aborted: true } } as Transaction],
    expected,
  ), null);
  assert.equal(findTonPaymentCandidate(
    [{ ...tx, now: quoteTime + 46 }],
    expected,
  ), null);
});

test("USDT verification parses TEP-74 notifications to the resolved official Jetton wallets", () => {
  const expected = {
    asset: "usdt_ton" as const,
    amountUnits: "1000000",
    treasuryAddress: treasury.toRawString(),
    treasuryJettonWallet: treasuryJettonWallet.toRawString(),
    senderJettonWallet: senderJettonWallet.toRawString(),
    memo,
    notBefore: quoteTime - 100,
    notAfter: quoteTime + 300,
    nowSeconds: quoteTime + 60,
  };
  const forwardPayload = beginCell().storeUint(0, 32).storeStringTail(memo).endCell();
  const notification = beginCell()
    .storeUint(0x7362d09c, 32)
    .storeUint(0, 64)
    .storeCoins(1_000_000n)
    .storeAddress(sender)
    .storeBit(1)
    .storeRef(forwardPayload)
    .endCell();
  const tx = rawTransaction({
    timestamp: quoteTime,
    source: senderJettonWallet,
    destination: treasuryJettonWallet,
    coins: 1n,
    body: notification,
    hash: "b2".repeat(32),
  });
  assert.equal(findTonPaymentCandidate([tx], expected)?.amountUnits, "1000000");
  assert.equal(findTonPaymentCandidate(
    [{ ...tx, inMessage: { ...tx.inMessage!, info: { ...tx.inMessage!.info, src: sender } } }],
    expected,
  ), null);
  assert.equal(findTonPaymentCandidate(
    [{ ...tx, inMessage: { ...tx.inMessage!, info: { ...tx.inMessage!.info, dest: senderJettonWallet } } }],
    expected,
  ), null);
});

test("TON deposit Telegram deep link and prompt preserve the 10-digit reference", () => {
  const url = telegramTonConnectDepositPageUrl(
    "https://faucet-x-rewards-nine.vercel.app/",
    "00000000-0000-4000-8000-000000000001",
  );
  assert.equal(
    url,
    "https://faucet-x-rewards-nine.vercel.app/ad-deposit/ton-connect/00000000-0000-4000-8000-000000000001",
  );
  const message = telegramTonConnectDepositMessage(1, "0123456789");
  assert.match(message, /USDT \(TON Network\)/);
  assert.match(message, /TON Coin/);
  assert.match(message, /0123456789/);
  assert.equal(
    telegramTonConnectDepositKeyboard(
      "https://faucet-x-rewards-nine.vercel.app",
      "00000000-0000-4000-8000-000000000001",
    ).inline_keyboard[0]?.[0]?.text,
    "💎 Continue to TON Deposit",
  );
  assert.throws(() => normalizeTonAddress("invalid"));
});

test("TON Connect amount entry accepts only positive USD amounts within configured limits", () => {
  assert.equal(parseTelegramTonConnectDepositAmount(" 12.34 ", 1, 100), 12.34);
  for (const invalid of ["", "abc", "-1", "0", "1.001", ".5", "1.", "101"]) {
    assert.equal(parseTelegramTonConnectDepositAmount(invalid, 1, 100), null);
  }
  assert.match(telegramTonConnectDepositAmountPrompt(2, 500), /\$2\.00 USD/);
  assert.match(telegramTonConnectDepositAmountPrompt(2, 500), /\$500\.00 USD/);
  assert.equal(
    telegramTonConnectDepositCancelKeyboard().inline_keyboard[0]?.[0]?.callback_data,
    "wallet_ton_connect_cancel",
  );
});

test("Mini App deposit details use the internal UUID, not numeric payment reference", () => {
  const internalId = "00000000-0000-4000-8000-000000000001";
  const details = tonConnectDepositDetailsForMiniApp({
    deposit_id: internalId,
    numeric_reference: "0123456789",
    amount_usd: 1,
  });
  assert.equal(details["id"], internalId);
  assert.equal(details["numeric_reference"], "0123456789");
  assert.throws(
    () => tonConnectDepositDetailsForMiniApp({
      deposit_id: "0123456789",
      numeric_reference: "0123456789",
    }),
    /invalid/,
  );
});


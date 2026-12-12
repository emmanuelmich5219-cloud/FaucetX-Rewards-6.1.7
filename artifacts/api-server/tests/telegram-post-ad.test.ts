import assert from "node:assert/strict";
import test from "node:test";
import { telegramBotUserReplyKeyboard } from "../src/lib/telegram-bot-admin-mode.ts";
import { telegramBotEarningReplyKeyboard } from "../src/lib/telegram-task-bot.ts";
import {
  telegramPostAdCallbackData,
  telegramPostAdCampaignCardText,
  telegramPostAdEntryAction,
  telegramPostAdPhotoCaption,
} from "../src/lib/telegram-post-ad.ts";
import {
  detectTelegramPostAdImageFormat,
  parseTelegramPostAdWizardInput,
  telegramPostAdWizardSummary,
} from "../src/lib/telegram-post-ad-wizard.ts";

const campaign = {
  campaign_id: "00000000-0000-4000-8000-000000000101",
  task_id: "00000000-0000-4000-8000-000000000102",
  title: "<Sponsored post>",
  description: "Read this post about a new product.",
  original_post_url: "https://example.com/public-post",
  post_image_url: "https://example.com/post.jpg",
  reward_fcx: 25,
  reward_usd: 0.025,
  view_seconds: 30,
};

test("View Post is only on the Start Earning keyboard", () => {
  const mainButtons = telegramBotUserReplyKeyboard.keyboard.flat();
  const earningButtons = telegramBotEarningReplyKeyboard.keyboard.flat();
  assert.equal(mainButtons.includes("📃 View Post"), false);
  assert.equal(earningButtons.includes("📃 View Post"), true);
  assert.equal(earningButtons.includes("📢 Join chats"), true);
  assert.equal(earningButtons.includes("🤖 Message Bot"), true);
  assert.equal(earningButtons.includes("🏠 Home"), true);
});

test("View Post routes to browsing and New Post Ad starts the in-chat wizard", () => {
  assert.equal(telegramPostAdEntryAction("📃 View Post"), "browse");
  assert.equal(telegramPostAdEntryAction("📄 New Post Ad"), "wizard");
  assert.equal(telegramPostAdEntryAction("💸 Start Earning"), null);
});

test("Post Ad wizard validates every text field and rejects invalid values", () => {
  assert.deepEqual(parseTelegramPostAdWizardInput("title", "A product launch"), {
    key: "title",
    value: "A product launch",
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("description", "A public product announcement."), {
    key: "description",
    value: "A public product announcement.",
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("original_post_url", "https://example.com/post"), {
    key: "original_post_url",
    value: "https://example.com/post",
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("post_image", "⏭️ Skip Image"), {
    key: "post_image_url",
    value: null,
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("reward_fcx", "2.5"), {
    key: "reward_fcx",
    value: 2.5,
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("view_seconds", "45"), {
    key: "view_seconds",
    value: 45,
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("budget_usd", "12.50"), {
    key: "budget_usd",
    value: 12.5,
  });
  assert.deepEqual(parseTelegramPostAdWizardInput("duration_days", "30"), {
    key: "duration_days",
    value: 30,
  });

  assert.match(String(parseTelegramPostAdWizardInput("title", "no")), /3 and 100/);
  assert.match(String(parseTelegramPostAdWizardInput("description", "short")), /10 and 2,000/);
  assert.match(String(parseTelegramPostAdWizardInput("original_post_url", "http://example.com/post")), /HTTPS/);
  assert.match(String(parseTelegramPostAdWizardInput("original_post_url", "https://127.0.0.1/post")), /public HTTPS/);
  assert.match(String(parseTelegramPostAdWizardInput("reward_fcx", "-1")), /positive FCX/);
  assert.match(String(parseTelegramPostAdWizardInput("reward_fcx", "1.12345")), /4 decimal/);
  assert.match(String(parseTelegramPostAdWizardInput("view_seconds", "4")), /5 to 3,600/);
  assert.match(String(parseTelegramPostAdWizardInput("budget_usd", "0")), /positive USD/);
  assert.match(String(parseTelegramPostAdWizardInput("duration_days", "91")), /1 to 90/);
});

test("Post Ad review summary includes escaped campaign details and all spending terms", () => {
  const summary = telegramPostAdWizardSummary({
    title: "<My Post>",
    description: "Sponsored announcement",
    original_post_url: "https://example.com/post",
    post_image_url: "https://example.com/image.jpg",
    reward_fcx: 2.5,
    view_seconds: 45,
    budget_usd: 12.5,
    duration_days: 30,
  });
  assert.match(summary, /&lt;My Post&gt;/);
  assert.match(summary, /https:\/\/example\.com\/post/);
  assert.match(summary, /Post image:<\/b> Uploaded/);
  assert.match(summary, /2\.5 FCX/);
  assert.match(summary, /45 seconds/);
  assert.match(summary, /\$12\.5 USD/);
  assert.match(summary, /30 days/);
  assert.doesNotMatch(summary, /web_app|view=post-ad|Open Post Ad Setup/i);
});

test("Post Ad image validation accepts only supported image signatures", () => {
  assert.deepEqual(
    detectTelegramPostAdImageFormat(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ),
    { type: "image/png", ext: "png" },
  );
  assert.deepEqual(
    detectTelegramPostAdImageFormat(new Uint8Array([0xff, 0xd8, 0xff])),
    { type: "image/jpeg", ext: "jpg" },
  );
  assert.deepEqual(
    detectTelegramPostAdImageFormat(
      new TextEncoder().encode("RIFFxxxxWEBP"),
    ),
    { type: "image/webp", ext: "webp" },
  );
  assert.equal(detectTelegramPostAdImageFormat(new TextEncoder().encode("not an image")), null);
});

test("Post Ad cards include the disclaimer, escaped campaign data, reward, USD and duration", () => {
  const text = telegramPostAdCampaignCardText(campaign);
  assert.match(text, /third-party advertisement/i);
  assert.match(text, /&lt;Sponsored post&gt;/);
  assert.match(text, /25 FCX \(≈ \$0\.0250 USD\)/);
  assert.match(text, /30 seconds/);
  assert.match(text, /Press 👁 View Post/);
  assert.match(text, /Press ✅ Viewed/);
  assert.doesNotMatch(text, /<Sponsored post>/);

  const photoCaption = telegramPostAdPhotoCaption(campaign);
  assert.match(photoCaption, /third-party advertisement/i);
  assert.match(photoCaption, /25 FCX/);
  assert.match(photoCaption, /30 seconds/);
  assert.ok(photoCaption.length <= 1024);
  const longTitle = telegramPostAdPhotoCaption({
    ...campaign,
    title: "Long title ".repeat(9).trim(),
  });
  assert.match(longTitle, new RegExp("Long title ".repeat(8).trim()));
  assert.ok(longTitle.length <= 1024);
});

test("Post Ad callback payloads stay within Telegram's callback data limit", () => {
  const id = "00000000-0000-4000-8000-000000000102";
  for (const action of ["view", "claim", "skip", "report", "again"]) {
    assert.ok(telegramPostAdCallbackData(action, id, 123456).length <= 64);
  }
  assert.ok(
    telegramPostAdCallbackData("reason", id, 123456, "inappropriate").length <= 64,
  );
});

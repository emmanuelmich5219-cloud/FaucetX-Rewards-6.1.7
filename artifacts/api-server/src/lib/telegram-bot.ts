const BOT_TOKEN = process.env["TELEGRAM_BOT_TOKEN"];
const BASE_URL = `https://api.telegram.org/bot${BOT_TOKEN}`;

type InlineKeyboardMarkup = { inline_keyboard: Array<Array<Record<string, unknown>>> };
type ReplyKeyboardMarkup = { keyboard: string[][]; resize_keyboard: true; is_persistent: true };

export async function createTelegramStarsInvoiceLink(
  body: Record<string, unknown>,
): Promise<string> {
  if (!BOT_TOKEN) throw new Error("Telegram bot is not configured.");
  const response = await fetch(`${BASE_URL}/createInvoiceLink`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  const payload = await response.json().catch(() => null) as {
    ok?: boolean;
    result?: unknown;
    description?: string;
  } | null;
  if (!response.ok || payload?.ok !== true || typeof payload.result !== "string") {
    throw new Error(
      typeof payload?.description === "string"
        ? payload.description.slice(0, 300)
        : "Telegram could not create the Stars invoice link.",
    );
  }
  return payload.result;
}

export async function answerTelegramPreCheckoutQuery(
  queryId: string,
  ok: boolean,
  errorMessage?: string,
): Promise<boolean> {
  if (!BOT_TOKEN) return false;
  try {
    const response = await fetch(`${BASE_URL}/answerPreCheckoutQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pre_checkout_query_id: queryId,
        ok,
        ...(ok || !errorMessage ? {} : { error_message: errorMessage.slice(0, 200) }),
      }),
      signal: AbortSignal.timeout(3_000),
    });
    const payload = await response.json().catch(() => null) as { ok?: boolean } | null;
    return response.ok && payload?.ok === true;
  } catch {
    return false;
  }
}

async function telegramRequest<T>(method: string, body: Record<string, unknown>): Promise<T | null> {
  if (!BOT_TOKEN) {
    console.warn("TELEGRAM_BOT_TOKEN is not set — skipping Telegram request");
    return null;
  }
  try {
    const res = await fetch(`${BASE_URL}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!json.ok) {
      console.warn(`Telegram ${method} failed: ${json.description}`);
      return null;
    }
    return json.result ?? null;
  } catch (err) {
    console.error(`Telegram ${method} error:`, err);
    return null;
  }
}

export async function sendTelegramMessage(
  chatId: number | string,
  text: string,
  options: { replyMarkup?: InlineKeyboardMarkup | ReplyKeyboardMarkup } = {},
): Promise<boolean> {
  return (await telegramRequest("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
  })) !== null;
}

export async function sendTelegramCampaignMessage(
  chatId: number | string,
  text: string,
  options: { replyMarkup?: InlineKeyboardMarkup | ReplyKeyboardMarkup } = {},
): Promise<void> {
  const action = "sendMessage";
  if (!BOT_TOKEN) {
    throw Object.assign(new Error("Telegram bot is not configured."), {
      stage: "telegram_message_delivery",
      action,
    });
  }

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
      }),
    });
  } catch {
    throw Object.assign(new Error("Telegram API request failed."), {
      stage: "telegram_message_delivery",
      action,
    });
  }

  const payload = await response.json().catch(() => null) as {
    ok?: boolean;
    description?: string;
  } | null;
  if (!response.ok || payload?.ok !== true) {
    const description = typeof payload?.description === "string"
      ? payload.description.slice(0, 500)
      : undefined;
    throw Object.assign(
      new Error(description ?? `Telegram API request failed (${response.status}).`),
      {
        status: response.status,
        stage: "telegram_message_delivery",
        action,
        ...(description ? { telegram_description: description } : {}),
      },
    );
  }
}

export async function sendTelegramMessageWithId(
  chatId: number | string,
  text: string,
  options: { replyMarkup?: InlineKeyboardMarkup | ReplyKeyboardMarkup } = {},
): Promise<{ message_id: number } | null> {
  return await telegramRequest<{ message_id: number }>("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
  });
}

export async function sendTelegramPhoto(
  chatId: number | string,
  photo: string,
  caption: string,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<boolean> {
  return (await telegramRequest("sendPhoto", {
    chat_id: chatId,
    photo,
    caption,
    parse_mode: "HTML",
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  })) !== null;
}

export async function editTelegramMessage(
  chatId: number | string,
  messageId: number,
  text: string,
  replyMarkup: InlineKeyboardMarkup,
): Promise<boolean> {
  return (await telegramRequest("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: replyMarkup,
  })) !== null;
}

export async function answerTelegramCallback(callbackQueryId: string, text?: string): Promise<void> {
  await telegramRequest("answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    ...(text ? { text: text.slice(0, 200) } : {}),
  });
}

export async function getTelegramChatMember(
  chatId: string,
  userId: number,
): Promise<{ status: string; is_member: boolean } | null> {
  const member = await telegramRequest<{ status?: string; is_member?: boolean }>("getChatMember", {
    chat_id: chatId,
    user_id: userId,
  });
  if (!member || typeof member.status !== "string") return null;
  return { status: member.status, is_member: member.is_member === true };
}

export async function downloadTelegramFile(fileId: string): Promise<Uint8Array | null> {
  if (!BOT_TOKEN) return null;
  const file = await telegramRequest<{ file_path?: string }>("getFile", { file_id: fileId });
  if (!file?.file_path) return null;
  const response = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`);
  if (!response.ok) throw new Error(`Telegram file download failed (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function registerTelegramCommands(): Promise<void> {
  await telegramRequest("setMyCommands", {
    commands: [
      { command: "start", description: "Open FaucetX" },
      { command: "balance", description: "Check your FCX balance" },
    ],
  });
}

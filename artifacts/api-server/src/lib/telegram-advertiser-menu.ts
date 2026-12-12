type ReplyKeyboard = {
  keyboard: string[][];
  resize_keyboard: true;
  is_persistent: true;
};

export type TelegramAdvertiserMenu = {
  text: string;
  replyMarkup: ReplyKeyboard;
};

const HOME_BUTTON = "🏠 Home";
const BACK_TO_ADS_BUTTON = "🔙 Back to Ads";
const BACK_TO_NEW_AD_BUTTON = "🔙 Back to New Ad";
const BACK_TO_CHATS_BUTTON = "🔙 Back to New Chats Ad";

function menu(text: string, keyboard: string[][]): TelegramAdvertiserMenu {
  return {
    text,
    replyMarkup: {
      keyboard,
      resize_keyboard: true,
      is_persistent: true,
    },
  };
}

const NEW_AD_KEYBOARD = [
  ["📣 New Chats Ad", "🤖 New Bot Ad"],
  ["📄 New Post Ad", "💻 New Surf Ad"],
  ["🎥 New Video Ad", "👨‍💻 New Micro Ad"],
  ["🖼️ New Banner Ad"],
  [BACK_TO_ADS_BUTTON],
  [HOME_BUTTON],
];

const NEW_CHATS_KEYBOARD = [
  ["📢 Channel", "👥 Group"],
  [BACK_TO_NEW_AD_BUTTON],
  [HOME_BUTTON],
];

const COMING_SOON_KEYBOARD = [[BACK_TO_NEW_AD_BUTTON], [HOME_BUTTON]];
const MY_ADS_KEYBOARD = [
  ["📣 My Chat Ads", "🤖 My Bot Ads"],
  ["📄 My Post Ads", "🖥️ My Surf Ads"],
  ["🎥 My Video Ads", "👨‍💻 My Micro Ads"],
  ["🖼️ My Banner Ads"],
  [HOME_BUTTON],
];

export function telegramMyAdsMenu(): TelegramAdvertiserMenu {
  return menu(
    "<b>📊 My Advertising Campaigns</b>\n\n" +
      "<i>Manage your advertising campaigns, review saved drafts and track their progress.</i>\n\n" +
      "Choose the campaign category you want to manage below.",
    MY_ADS_KEYBOARD,
  );
}

export function telegramMyAdsComingSoon(category: string): TelegramAdvertiserMenu {
  return menu(
    `<b>🚧 My ${category} Ads — Coming Soon</b>\n\n` +
      "<i>This campaign category is not available yet.</i>\n\n" +
      "Your other campaign categories remain available from My Ads.",
    MY_ADS_KEYBOARD,
  );
}

export function telegramAdvertiserMenu(
  message: string,
): TelegramAdvertiserMenu | null {
  switch (message) {
    case "📊 Ads":
    case BACK_TO_ADS_BUTTON:
      return menu(
        "<b>📊 FaucetX Advertising</b>\n\n" +
          "<i>Reach a wider audience, grow your community and promote your business to FaucetX users.</i>\n\n" +
          "Choose an option below to manage your advertising.",
        [["➕ New Ad", "📁 My Ads"], [HOME_BUTTON]],
      );
    case "➕ New Ad":
    case BACK_TO_NEW_AD_BUTTON:
      return menu(
        "<b>📢 Create an Advertisement</b>\n\n" +
          "<i>Select the advertising format that best fits your goal.</i>\n\n" +
          "Choose an option below to continue.",
        NEW_AD_KEYBOARD,
      );
    case "📣 New Chats Ad":
    case "📢 New Chats Ad":
    case BACK_TO_CHATS_BUTTON:
      return menu(
        "<b>📣 Telegram Chats Advertising</b>\n\n" +
          "<i>Promote a Telegram community to FaucetX users.</i>\n\n" +
          "Choose whether you want to advertise a channel or a group.",
        NEW_CHATS_KEYBOARD,
      );
    case "📢 Channel":
      return menu(
        "<b>📢 Channel Advertising</b>\n\n" +
          "<i>Create a campaign to reach eligible Telegram channel members.</i>\n\n" +
          "Select this option to begin setting up your channel campaign.",
        [[BACK_TO_CHATS_BUTTON], [BACK_TO_NEW_AD_BUTTON], [HOME_BUTTON]],
      );
    case "👥 Group":
      return menu(
        "<b>👥 Group Advertising</b>\n\n" +
          "<i>Create a campaign to reach eligible members of your Telegram group.</i>\n\n" +
          "Select this option to begin setting up your group campaign.",
        [[BACK_TO_CHATS_BUTTON], [BACK_TO_NEW_AD_BUTTON], [HOME_BUTTON]],
      );
    case "🤖 New Bot Ad":
      return menu(
        "<b>🤖 Telegram Bot Advertising</b>\n\n" +
          "<i>Promote your Telegram bot to FaucetX users and grow your audience.</i>\n\n" +
          "Bot campaigns require only your public Telegram Bot link. Never provide a bot token or integration secret.",
        COMING_SOON_KEYBOARD,
      );
    case "📄 New Post Ad":
      return menu(
        "<b>📄 Post Ad Advertising</b>\n\n" +
          "<i>Promote an original public post and reward users for verified views.</i>\n\n" +
          "Create and submit your campaign here in Telegram. It remains pending review and hidden from users until an administrator approves it.",
        [[BACK_TO_NEW_AD_BUTTON], [HOME_BUTTON]],
      );
    case "💻 New Surf Ad":
      return comingSoon("Surf");
    case "🎥 New Video Ad":
      return comingSoon("Video");
    case "👨‍💻 New Micro Ad":
      return comingSoon("Micro");
    case "🖼️ New Banner Ad":
      return comingSoon("Banner");
    default:
      return null;
  }
}

function comingSoon(category: string): TelegramAdvertiserMenu {
  return menu(
    `<b>🚧 ${category} Advertising — Coming Soon</b>\n\n` +
      "<i>We're working to bring this advertising option to FaucetX Rewards.</i>\n\n" +
      "This feature is not available yet. We'll announce its availability when development is complete.\n\n" +
      "<b>Thank you for your interest in advertising with FaucetX!</b>",
    COMING_SOON_KEYBOARD,
  );
}

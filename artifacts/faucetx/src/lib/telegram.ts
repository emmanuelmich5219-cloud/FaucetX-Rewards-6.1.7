declare global {
  interface Window {
    Telegram?: {
      WebApp: {
        initData: string;
        initDataUnsafe: {
          user?: {
            id: number;
            first_name: string;
            last_name?: string;
            username?: string;
            language_code?: string;
            photo_url?: string;
          };
          start_param?: string;
          auth_date?: number;
          hash?: string;
        };
        version: string;
        platform: string;
        colorScheme: 'light' | 'dark';
        themeParams: Record<string, string>;
        isExpanded: boolean;
        viewportHeight: number;
        viewportStableHeight: number;
        headerColor: string;
        backgroundColor: string;
        ready: () => void;
        expand: () => void;
        close: () => void;
        enableClosingConfirmation: () => void;
        disableVerticalSwipes: () => void;
        setHeaderColor: (color: string) => void;
        setBackgroundColor: (color: string) => void;
        onEvent: (event: string, handler: () => void) => void;
        offEvent: (event: string, handler: () => void) => void;
        HapticFeedback?: {
          impactOccurred: (style: string) => void;
          notificationOccurred: (type: string) => void;
          selectionChanged: () => void;
        };
        MainButton?: {
          text: string;
          show: () => void;
          hide: () => void;
          setText: (text: string) => void;
          onClick: (handler: () => void) => void;
          offClick: (handler: () => void) => void;
          enable: () => void;
          disable: () => void;
        };
        BackButton?: {
          show: () => void;
          hide: () => void;
          onClick: (handler: () => void) => void;
          offClick: (handler: () => void) => void;
        };
        showAlert?: (message: string) => void;
        showConfirm?: (message: string, callback: (ok: boolean) => void) => void;
        showPopup?: (params: Record<string, unknown>, callback: (id: string) => void) => void;
        openLink?: (url: string) => void;
        openTelegramLink?: (url: string) => void;
        openInvoice?: (
          url: string,
          callback?: (status: 'paid' | 'cancelled' | 'failed') => void,
        ) => void;
        setBottomBarColor?: (color: string) => void;
      };
    };
  }
}

export const tg = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;

export function initTelegram() {
  if (!tg) return;
  tg.ready();
  tg.expand();
  tg.disableVerticalSwipes?.();
  const surfaceColor = getComputedStyle(document.documentElement)
    .getPropertyValue('--color-ink')
    .trim();
  if (surfaceColor) {
    tg.setHeaderColor?.(surfaceColor);
    tg.setBackgroundColor?.(surfaceColor);
    tg.setBottomBarColor?.(surfaceColor);
  }
}

export function haptic(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft' = 'light') {
  tg?.HapticFeedback?.impactOccurred(style);
}

export function hapticNotify(type: 'success' | 'warning' | 'error') {
  tg?.HapticFeedback?.notificationOccurred(type);
}

export function getTelegramUser() {
  return tg?.initDataUnsafe?.user ?? null;
}

export function getStartParam() {
  return tg?.initDataUnsafe?.start_param ?? null;
}

export function getInitData() {
  return tg?.initData ?? '';
}

export function isDarkMode() {
  return tg?.colorScheme === 'dark' || !tg?.colorScheme;
}

export function openExternalLink(url: string) {
  tg?.openLink?.(url) ?? window.open(url, '_blank');
}

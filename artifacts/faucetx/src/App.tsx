import { useState, useEffect } from 'react';
import { AuthProvider, useAuth } from './lib/auth';
import { initTelegram } from './lib/telegram';
import { ToastContainer } from './components/ui/Toast';
import { BottomNav } from './components/BottomNav';
import { HomeScreen } from './screens/HomeScreen';
import { MiningScreen } from './screens/MiningScreen';
import { EarnHomeScreen } from './screens/EarnHomeScreen';
import { TasksScreen } from './screens/TasksScreen';
import { ViewPostScreen } from './screens/ViewPostScreen';
import { SurveysScreen } from './screens/SurveysScreen';
import { OfferwallMeScreen } from './screens/OfferwallMeScreen';
import { OfferwallMeNativeScreen } from './screens/OfferwallMeApiFeed';
import { ComingSoonScreen } from './screens/ComingSoonScreen';
import { BarChart2, Gamepad2, Gift, MousePointerClick, Crown, History } from 'lucide-react';
import { FaucetXPayScreen } from './screens/FaucetXPayScreen';
import { ReferralsScreen } from './screens/ReferralsScreen';
import { LeaderboardScreen } from './screens/LeaderboardScreen';
import { BonusScreen } from './screens/BonusScreen';
import { BonusCodeScreen } from './screens/BonusCodeScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { AdvertiserScreen } from './screens/AdvertiserScreen';
import { RewardedPopupScreen } from './screens/RewardedPopupScreen';
import { AdminScreen } from './screens/AdminScreen';
import { Coins, ShieldAlert } from 'lucide-react';
import type { AppView } from './lib/types';
import { AnimatePresence, motion } from 'framer-motion';
import { CryptoDepositScreen } from './screens/CryptoDepositScreen';
import { FaucetPayDepositScreen } from './screens/FaucetPayDepositScreen';
import { TelegramStarsDepositScreen } from './screens/TelegramStarsDepositScreen';
import { TonConnectDepositScreen } from './screens/TonConnectDepositScreen';

function AppContent() {
  const { profile, loading, settings, authError, isInTelegram } = useAuth();
  const [view, setView] = useState<AppView>(() => {
    const requestedView = new URLSearchParams(window.location.search).get('view');
    if (requestedView === 'post-ad') return 'advertiser';
    if (requestedView === 'view-post') return 'view-post';
    return 'home';
  });

  useEffect(() => {
    if (view === 'advertiser' && settings && !settings.advertising_enabled) {
      setView('home');
    }
  }, [view, settings]);

  useEffect(() => {
    initTelegram();
  }, []);

  const cryptoDepositPathMarker = '/ad-deposit/crypto-deposit/';
  const cryptoDepositPathIndex = window.location.pathname.lastIndexOf(cryptoDepositPathMarker);
  const isCryptoDepositPath = cryptoDepositPathIndex >= 0;
  const faucetPayDepositPathMarker = '/ad-deposit/faucetpay/';
  const faucetPayDepositPathIndex = window.location.pathname.lastIndexOf(faucetPayDepositPathMarker);
  const isFaucetPayDepositPath = faucetPayDepositPathIndex >= 0;
  const telegramStarsDepositPathMarker = '/ad-deposit/telegram-stars/';
  const telegramStarsDepositPathIndex = window.location.pathname.lastIndexOf(telegramStarsDepositPathMarker);
  const isTelegramStarsDepositPath = telegramStarsDepositPathIndex >= 0;
  const tonConnectDepositPathMarker = '/ad-deposit/ton-connect/';
  const tonConnectDepositPathIndex = window.location.pathname.lastIndexOf(tonConnectDepositPathMarker);
  const isTonConnectDepositPath = tonConnectDepositPathIndex >= 0;

  if (loading) {
    return (
      <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-ink">
        <motion.div
          animate={{ scale: [0.9, 1.1, 0.9] }}
          transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
          className="h-64 w-64 max-h-[70vw] max-w-[70vw] overflow-hidden rounded-full bg-ink"
        >
          <img
            src="/FaucetX_Logo_Transparent%20(1).png"
            alt="FCX Logo"
            className="h-full w-full rounded-full object-cover"
          />
        </motion.div>
      </div>
    );
  }

  if (isCryptoDepositPath) {
    const rawReferenceId = window.location.pathname
      .slice(cryptoDepositPathIndex + cryptoDepositPathMarker.length)
      .replace(/\/+$/, '');
    let referenceId = rawReferenceId;
    try {
      referenceId = decodeURIComponent(rawReferenceId);
    } catch {
      referenceId = '';
    }
    return <CryptoDepositScreen referenceId={referenceId} />;
  }
  if (isFaucetPayDepositPath) {
    const rawReferenceId = window.location.pathname
      .slice(faucetPayDepositPathIndex + faucetPayDepositPathMarker.length)
      .replace(/\/+$/, '');
    let referenceId = rawReferenceId;
    try {
      referenceId = decodeURIComponent(rawReferenceId);
    } catch {
      referenceId = '';
    }
    return <FaucetPayDepositScreen referenceId={referenceId} />;
  }
  if (isTelegramStarsDepositPath) {
    const rawReferenceId = window.location.pathname
      .slice(telegramStarsDepositPathIndex + telegramStarsDepositPathMarker.length)
      .replace(/\/+$/, '');
    let referenceId = rawReferenceId;
    try {
      referenceId = decodeURIComponent(rawReferenceId);
    } catch {
      referenceId = '';
    }
    return <TelegramStarsDepositScreen referenceId={referenceId} />;
  }
  if (isTonConnectDepositPath) {
    const rawReferenceId = window.location.pathname
      .slice(tonConnectDepositPathIndex + tonConnectDepositPathMarker.length)
      .replace(/\/+$/, '');
    let referenceId = rawReferenceId;
    try {
      referenceId = decodeURIComponent(rawReferenceId);
    } catch {
      referenceId = '';
    }
    return <TonConnectDepositScreen referenceId={referenceId} />;
  }

  if (!profile) {
    const headline = isInTelegram && authError
      ? 'Authentication Failed'
      : 'Open in Telegram';

    const body = isInTelegram && authError
      ? authError
      : 'Please open this app through Telegram to start earning FCX coins.';

    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-6 px-4 bg-app">
        <div className="flex h-24 w-24 items-center justify-center rounded-3xl border border-violetLine bg-violetCard">
          <ShieldAlert className="w-12 h-12 text-brand-violet" />
        </div>
        <div className="text-center">
          <h1 className="text-2xl font-bold text-white mb-2 tracking-tight">{headline}</h1>
          <p className="text-sm text-muted max-w-xs">{body}</p>
        </div>
        {isInTelegram && authError && (
          <button
            onClick={() => window.location.reload()}
            className="mt-4 rounded-xl bg-btn px-8 py-3 font-bold text-white transition-all active:scale-95"
          >
            Retry Connection
          </button>
        )}
      </div>
    );
  }

  // Maintenance mode check
  if (settings?.maintenance_mode && !view.startsWith('admin')) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-6 px-4 bg-app">
        <div className="w-24 h-24 rounded-3xl bg-brand-violet/20 flex items-center justify-center border border-violetLine/30">
          <Coins className="w-12 h-12 text-brand-violet" />
        </div>
        <div className="text-center">
          <h1 className="text-2xl font-bold text-white mb-2 tracking-tight">System Upgrade</h1>
          <p className="text-sm text-muted max-w-xs">
            FaucetX is currently undergoing scheduled maintenance to improve your experience. Please check back shortly.
          </p>
        </div>
      </div>
    );
  }

  // Show bottom nav for main app views
  const isFullScreenSurvey = view === 'surveys';
  const isFullScreenOfferwall = view === 'offerwalls' || view === 'offerwallme-hosted';
  const isFullScreenEarningProvider = isFullScreenSurvey || isFullScreenOfferwall || view === 'shortlinks' || view === 'view-post';
  const showNav = ['home', 'mining', 'tasks', 'earn-tasks', 'surveys', 'games', 'offerwalls', 'shortlinks', 'paid-clicks', 'hourly-crown', 'rewards-history', 'wallet', 'profile', 'settings', 'notifications', 'leaderboard'].includes(view);

  return (
    <div className={`min-h-screen min-h-[100dvh] bg-ink bg-app-bg text-white ${isFullScreenEarningProvider ? '' : 'pb-28'}`}>
      <div className={isFullScreenEarningProvider ? 'w-full' : `mx-auto ${view === 'mining' ? 'max-w-[500px]' : 'max-w-[430px]'} px-4 pt-4 safe-top`}>
        <AnimatePresence mode="wait">
          <motion.div
            key={view}
            initial={isFullScreenEarningProvider ? { opacity: 1 } : { opacity: 0, y: 16 }}
            animate={isFullScreenEarningProvider ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={isFullScreenEarningProvider ? { opacity: 0 } : { opacity: 0, y: -16 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
          >
            {view === 'home' && <HomeScreen onNavigate={setView} />}
            {view === 'mining' && <MiningScreen onNavigate={setView} />}
            {view === 'tasks' && <EarnHomeScreen onNavigate={setView} />}
            {view === 'earn-tasks' && <TasksScreen onNavigate={setView} />}
            {view === 'view-post' && <ViewPostScreen onNavigate={setView} />}
            {view === 'surveys' && <SurveysScreen onNavigate={setView} />}
            {view === 'games' && <ComingSoonScreen onNavigate={setView} title="Games" description="Play games and compete for FCX prizes across our gaming partners." icon={Gamepad2} iconColor="var(--color-brand-cyan)" />}
            {view === 'offerwalls' && <OfferwallMeNativeScreen category="offers" onNavigate={setView} />}
            {view === 'offerwallme-hosted' && <OfferwallMeScreen onNavigate={setView} />}
            {view === 'shortlinks' && <OfferwallMeNativeScreen category="shortlinks" onNavigate={setView} />}
            {view === 'paid-clicks' && <RewardedPopupScreen onNavigate={setView} />}
            {view === 'hourly-crown' && <ComingSoonScreen onNavigate={setView} title="Hourly Crown" description="Claim an FCX reward every hour. Be quick — the crown moves on!" icon={Crown} iconColor="var(--color-brand-violet)" />}
            {view === 'rewards-history' && <ComingSoonScreen onNavigate={setView} title="Rewards History" description="A full log of every FCX reward you've ever earned." icon={History} iconColor="var(--color-brand-cyan)" />}
            {view === 'wallet' && <FaucetXPayScreen onNavigate={setView} />}
            {view === 'referrals' && <ReferralsScreen onNavigate={setView} />}
            {view === 'leaderboard' && <LeaderboardScreen onNavigate={setView} />}
            {view === 'bonus' && <BonusScreen onNavigate={setView} />}
             {view === 'bonus-code' && <BonusCodeScreen onNavigate={setView} />}
            {view === 'notifications' && <NotificationsScreen onNavigate={setView} />}
            {view === 'profile' && <ProfileScreen onNavigate={setView} />}
            {view === 'settings' && <SettingsScreen onNavigate={setView} />}
            {view === 'advertiser' && settings?.advertising_enabled !== false && <AdvertiserScreen onNavigate={setView} />}
            {view === 'admin' && <AdminScreen onNavigate={setView} />}
          </motion.div>
        </AnimatePresence>
      </div>

      {showNav && !isFullScreenEarningProvider && <BottomNav current={view} onNavigate={setView} />}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
      <ToastContainer />
    </AuthProvider>
  );
}
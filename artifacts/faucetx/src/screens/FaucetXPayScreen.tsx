import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  ArrowLeft, ArrowUpRight, ArrowDownLeft, Send, QrCode, Repeat, Users, Clock,
  Wallet, TrendingUp, ArrowDownToLine, ArrowUpFromLine,
  Copy, Check, Search, X, ChevronRight, Star,
  PhoneCall, UserPlus, CreditCard, Globe, Shield,
  MoreHorizontal, RefreshCw, ExternalLink, Sparkles, Menu,
  Bitcoin, DollarSign, HistoryIcon, Plus, ChevronDown,
  ChevronUp, AlertCircle, CheckCircle2, Clock as ClockIcon,
  Bell, BadgeCheck, Zap, ClipboardList, Pickaxe, Activity,
  ListChecks, Gift, type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { formatFCX, formatUSD, fcxToUsd, timeAgo, getDisplayName, shortAddress, formatDate } from '../lib/format';
import { FCXAmount } from '../components/FCXAmount';
import { haptic, hapticNotify } from '../lib/telegram';
import { GlassCard, StatCard, Badge, EmptyState } from '../components/ui';
import { SkeletonList } from '../components/ui/Skeleton';
import { Modal, showToast } from '../components/ui/Toast';
import { motion, AnimatePresence } from 'framer-motion';
import { QRScannerModal } from '../components/QRScannerModal';
import type {
  AppView, Profile, WalletTab, FCXTransaction, SwapRequest,
  WalletContact, PaymentRequest, CryptoWallet, WalletEarnings,
  SwapSettings, CryptoWithdrawalRequest, WithdrawalEligibility,
} from '../lib/types';
import { usePrices, type LivePrices } from '../lib/priceService';

// ─── Icon Mapping ───────────────────────────────────────────────────────────

const TX_ICONS: Record<string, LucideIcon> = {
  transfer_in: ArrowDownLeft,
  transfer_out: Send,
  swap_out: Repeat,
  mining: Pickaxe,
  ad: Activity,
  task: ListChecks,
  bonus: Gift,
  referral: Users,
  withdrawal: ArrowUpFromLine,
  deposit: Wallet,
  adjustment: Zap,
  penalty: AlertCircle,
  payment_request: ClipboardList,
};

// ─── Main Screen ────────────────────────────────────────────────────────────

export function FaucetXPayScreen({ onNavigate }: { onNavigate: (v: AppView) => void }) {
  const { profile, settings, refreshProfile } = useAuth();
  const livePrices = usePrices();
  const [tab, setTab] = useState<WalletTab>('home');
  const [loading, setLoading] = useState(true);

  // Data
  const [transactions, setTransactions] = useState<FCXTransaction[]>([]);
  const [swapRequests, setSwapRequests] = useState<SwapRequest[]>([]);
  const [contacts, setContacts] = useState<WalletContact[]>([]);
  const [cryptoWallets, setCryptoWallets] = useState<CryptoWallet[]>([]);
  const [earnings, setEarnings] = useState<WalletEarnings | null>(null);
  const [swapSettings, setSwapSettings] = useState<SwapSettings | null>(null);
  const [paymentRequests, setPaymentRequests] = useState<PaymentRequest[]>([]);

  // Send state
  const [amount, setAmount] = useState('');
  const [recipientQuery, setRecipientQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [selectedRecipient, setSelectedRecipient] = useState<any | null>(null);
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState('');
  const [sendBalanceType, setSendBalanceType] = useState<'earned' | 'promotional'>('earned');

  // Swap state
  const [swapAmount, setSwapAmount] = useState('');
  const [swapTarget, setSwapTarget] = useState<'usdt' | 'usdc' | 'ton'>('usdt');
  const [swapResult, setSwapResult] = useState<any>(null);
  const [swapSubmitting, setSwapSubmitting] = useState(false);

  // Polling
  const [pollKey, setPollKey] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const refresh = useCallback(() => setPollKey(k => k + 1), []);

  const load = useCallback(async () => {
    if (!profile) return;
    try {
      const [txRes, swapRes, contactRes, cryptoRes, reqRes] = await Promise.all([
        supabase.from('fcx_transactions').select('*').eq('user_id', profile.id).order('created_at', { ascending: false }).limit(30),
        supabase.from('swap_requests').select('*').eq('user_id', profile.id).order('created_at', { ascending: false }).limit(10),
        supabase.from('wallet_contacts').select('*').eq('user_id', profile.id).order('last_interacted', { ascending: false }).limit(50),
        supabase.from('crypto_wallets').select('*').eq('user_id', profile.id),
        supabase.from('payment_requests').select('*').or(`requester_id.eq.${profile.id},sender_id.eq.${profile.id}`).order('created_at', { ascending: false }).limit(20),
      ]);

      setTransactions((txRes.data as FCXTransaction[]) ?? []);
      setSwapRequests((swapRes.data as SwapRequest[]) ?? []);
      setContacts((contactRes.data as WalletContact[]) ?? []);
      setCryptoWallets((cryptoRes.data as CryptoWallet[]) ?? []);
      setPaymentRequests((reqRes.data as PaymentRequest[]) ?? []);

      // Calculate earnings
      const now = new Date();
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()).toISOString();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const todayTxs = (txRes.data as FCXTransaction[] || []).filter(t => t.amount > 0 && t.created_at >= todayStart);
      const weekTxs = (txRes.data as FCXTransaction[] || []).filter(t => t.amount > 0 && t.created_at >= weekStart);
      const monthTxs = (txRes.data as FCXTransaction[] || []).filter(t => t.amount > 0 && t.created_at >= monthStart);

      setEarnings({
        today: todayTxs.reduce((s: number, t: FCXTransaction) => s + t.amount, 0),
        weekly: weekTxs.reduce((s: number, t: FCXTransaction) => s + t.amount, 0),
        monthly: monthTxs.reduce((s: number, t: FCXTransaction) => s + t.amount, 0),
        mining: monthTxs.filter(t => t.type === 'mining').reduce((s, t) => s + t.amount, 0),
        referral: monthTxs.filter(t => t.type === 'referral').reduce((s, t) => s + t.amount, 0),
        task: monthTxs.filter(t => t.type === 'task').reduce((s, t) => s + t.amount, 0),
      });

      // Swap settings
      if (settings) {
        setSwapSettings({
          exchange_rate_fcx_usd: settings.exchange_rate_fcx_usd,
          min_swap_fcx: (settings as any).min_swap_fcx ?? 100,
          max_daily_swap_fcx: (settings as any).max_daily_swap_fcx ?? 10000,
          swap_fee_percent: (settings as any).swap_fee_percent ?? 5,
        });
      }
    } catch (e) {
      console.error('FaucetX Pay load error:', e);
    }
    setLoading(false);
  }, [profile, settings]);

  useEffect(() => { load(); }, [load, pollKey]);

  // Realtime subscription
  useEffect(() => {
    if (!profile) return;
    const channel = supabase.channel(`fcx-pay-${profile.id}`);
    channel
      .on('broadcast', { event: 'payment_sent' }, (payload) => {
        if (payload.payload.user_id === profile.id) {
          refresh();
        }
      })
      .on('broadcast', { event: 'payment_received' }, (payload) => {
        if (payload.payload.user_id === profile.id) {
          showToast('success', 'Payment Received!', `${formatFCX(payload.payload.amount)} FCX received`);
          refresh();
        }
      })
      .on('broadcast', { event: 'swap_approved' }, (payload) => {
        if (payload.payload.user_id === profile.id) {
          showToast('success', 'Swap Approved!', `Your swap has been approved`);
          refresh();
        }
      })
      .on('broadcast', { event: 'swap_rejected' }, (payload) => {
        if (payload.payload.user_id === profile.id) {
          showToast('warning', 'Swap Rejected', 'Your swap request was declined');
          refresh();
        }
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [profile, refresh]);

  // Search users
  const searchUsers = useCallback(async (query: string) => {
    if (!query || query.length < 2) { setSearchResults([]); return; }
    try {
      const session = (await supabase.auth.getSession()).data.session;
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/search-user`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token}`,
          },
          body: JSON.stringify({ query, exact: false }),
        }
      );
      const data = await res.json();
      setSearchResults(data.results || []);
    } catch { setSearchResults([]); }
  }, []);

  // Send FCX
  const handleSend = useCallback(async () => {
    if (!profile || !selectedRecipient) return;
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) { showToast('warning', 'Invalid Amount', 'Enter a valid amount'); return; }
    const available = sendBalanceType === 'earned' ? profile.earned_balance : profile.promotional_balance;
    if (amt > available) { showToast('error', 'Insufficient Balance', `Not enough ${sendBalanceType === 'earned' ? 'Earned' : 'Promotional'} FCX`); return; }
    if (selectedRecipient.id === profile.id) { showToast('error', 'Invalid Recipient', 'Cannot send to yourself'); return; }

    setSending(true);
    try {
      const session = (await supabase.auth.getSession()).data.session;
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/fcx-transfer`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token}`,
          },
          body: JSON.stringify({
            sender_id: profile.id,
            recipient_handle: selectedRecipient.faucetx_handle || selectedRecipient.telegram_id.toString(),
            amount: amt,
            balance_type: sendBalanceType,
            note: sendNote || undefined,
            request_id: crypto.randomUUID(),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Transfer failed');

      hapticNotify('success');
      showToast('success', 'Sent!', `${formatFCX(amt)} FCX sent to ${data.recipient_name}`);

      // Save to contacts
      await supabase.from('wallet_contacts').upsert({
        user_id: profile.id,
        contact_user_id: selectedRecipient.id,
        contact_handle: selectedRecipient.faucetx_handle,
        contact_display_name: selectedRecipient.display_name,
        contact_photo_url: selectedRecipient.photo_url,
        last_interacted: new Date().toISOString(),
      }, { onConflict: 'user_id,contact_user_id' });

      await refreshProfile();
      refresh();
      setAmount('');
      setSelectedRecipient(null);
      setRecipientQuery('');
      setSendNote('');
      setSendBalanceType('earned');
      setTab('home');
    } catch (err) {
      hapticNotify('error');
      showToast('error', 'Send Failed', err instanceof Error ? err.message : 'Please try again');
    }
    setSending(false);
  }, [profile, selectedRecipient, amount, sendBalanceType, sendNote, refreshProfile, refresh]);

  // Create swap — auto-approved (manual mode, no external API)
  const handleCreateSwap = useCallback(async () => {
    if (!profile) return;
    const fcxAmt = parseFloat(swapAmount);
    if (!fcxAmt || fcxAmt <= 0) { showToast('warning', 'Invalid Amount', 'Enter a valid FCX amount'); return; }
    if (fcxAmt > profile.earned_balance) { showToast('error', 'Insufficient Earned Balance', 'Promotional FCX cannot currently be swapped.'); return; }
    const minSwap = swapSettings?.min_swap_fcx ?? 100;
    if (fcxAmt < minSwap) { showToast('warning', 'Below Minimum', `Minimum swap is ${minSwap} FCX`); return; }

    setSwapSubmitting(true);
    try {
      const targetCurrency = swapTarget.toUpperCase() as 'USDT' | 'USDC' | 'TON';
      const { data, error } = await supabase.functions.invoke('create-swap', {
        body: {
          fcx_amount: fcxAmt,
          target_currency: swapTarget,
        },
      });
      if (error) {
        let message = error.message;
        try {
          const details = await (error as { context?: Response }).context?.json();
          if (details?.error) message = details.error;
        } catch {
          // Keep the function client's message when no JSON body is available.
        }
        throw new Error(message);
      }
      if (!data?.success || !data?.swap) throw new Error(data?.error ?? 'Swap failed');

      const swapRec = data.swap;
      const tokenAmount = Number(swapRec.token_amount);
      const fmt = tokenAmount < 0.001 ? tokenAmount.toFixed(6) : tokenAmount.toFixed(4);
      hapticNotify('success');
      showToast('success', 'Swap Approved!', `${fmt} ${targetCurrency} added to your wallet`);
      setSwapResult(swapRec);
      setSwapAmount('');
      await refreshProfile();
      refresh();
    } catch (err) {
      hapticNotify('error');
      showToast('error', 'Swap Failed', err instanceof Error ? err.message : 'Please try again');
    }
    setSwapSubmitting(false);
  }, [profile, swapAmount, swapTarget, swapSettings, refreshProfile, refresh]);

  // Tabs
  const tabs: { key: WalletTab; label: string; icon: any }[] = [
    { key: 'home', label: 'Wallet', icon: Wallet },
    { key: 'send', label: 'Send', icon: Send },
    { key: 'request', label: 'Request', icon: ArrowDownToLine },
    { key: 'swap', label: 'Swap', icon: Repeat },
    { key: 'crypto', label: 'Crypto', icon: Globe },
    { key: 'withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
    { key: 'contacts', label: 'Contacts', icon: Users },
    { key: 'history', label: 'History', icon: HistoryIcon },
  ];

  const selectTab = (nextTab: WalletTab) => {
    haptic('light');
    setTab(nextTab);
    setSwapResult(null);
    setSidebarOpen(false);
  };

  if (loading) return <SkeletonList count={5} />;
  if (!profile || !settings) return null;

  const usdValue = fcxToUsd(profile.earned_balance + profile.promotional_balance, settings.exchange_rate_fcx_usd);

  return (
    <div className="min-w-0 max-w-full space-y-5 overflow-x-hidden pb-28">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => onNavigate('home')} className="flex h-11 w-11 items-center justify-center rounded-full border border-cardLine bg-card text-white transition-all active:scale-95">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-lg font-bold text-white tracking-tight">FaucetX Pay</h1>
            <p className="text-[10px] text-muted font-medium">Premium Wallet</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setSidebarOpen(true)} className="flex h-11 w-11 items-center justify-center rounded-full border border-cardLine bg-card text-muted transition-all active:scale-95 md:hidden" aria-label="Open wallet menu">
            <Menu className="w-5 h-5" />
          </button>
          <button onClick={refresh} className="flex h-11 w-11 items-center justify-center rounded-full border border-cardLine bg-card text-muted transition-all active:scale-95">
            <RefreshCw className={`w-4 h-4 ${pollKey ? 'animate-spin-once' : ''}`} />
          </button>
        </div>
      </div>

      <div className="flex min-w-0 items-start gap-4">
        <aside className="hidden w-44 shrink-0 space-y-1 rounded-2xl border border-cardLine bg-card p-2 md:block">
          <p className="px-3 pb-2 pt-1 text-[10px] font-extrabold uppercase tracking-[0.16em] text-muted">Wallet menu</p>
          {tabs.map(t => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                onClick={() => selectTab(t.key)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-xs font-bold transition-all ${active ? 'bg-brand-violet/15 text-brand-violet ' : 'text-muted hover:bg-cardRaised hover:text-white'}`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </aside>

        <main className="min-w-0 flex-1">
          <AnimatePresence mode="wait">
            <motion.div
              key={tab}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
            >
          {tab === 'home' && <WalletHomeView
            profile={profile}
            settings={settings}
            transactions={transactions}
            earnings={earnings}
            swapRequests={swapRequests}
            cryptoWallets={cryptoWallets}
            usdValue={usdValue}
            livePrices={livePrices}
            onSetTab={setTab}
          />}
          {tab === 'send' && <SendView
            profile={profile}
            amount={amount}
            setAmount={setAmount}
            recipientQuery={recipientQuery}
            setRecipientQuery={(q) => { setRecipientQuery(q); searchUsers(q); }}
            searchResults={searchResults}
            selectedRecipient={selectedRecipient}
            setSelectedRecipient={(r) => { setSelectedRecipient(r); setRecipientQuery(''); setSearchResults([]); }}
            sendNote={sendNote}
            sendBalanceType={sendBalanceType}
            setSendBalanceType={setSendBalanceType}
            setSendNote={setSendNote}
            sending={sending}
            onSend={handleSend}
            onSearch={searchUsers}
          />}
          {tab === 'request' && <RequestView
            profile={profile}
            paymentRequests={paymentRequests}
            onRefresh={refresh}
          />}
          {tab === 'swap' && <SwapView
            profile={profile}
            swapAmount={swapAmount}
            setSwapAmount={setSwapAmount}
            swapTarget={swapTarget}
            setSwapTarget={setSwapTarget}
            swapResult={swapResult}
            setSwapResult={setSwapResult}
            swapSubmitting={swapSubmitting}
            swapSettings={swapSettings}
            onCreateSwap={handleCreateSwap}
            swapRequests={swapRequests}
            livePrices={livePrices}
          />}
          {tab === 'crypto' && <CryptoView
            profile={profile}
            cryptoWallets={cryptoWallets}
            settings={settings}
            livePrices={livePrices}
            onSetTab={setTab}
          />}
          {tab === 'withdraw' && <WithdrawView
            profile={profile}
            cryptoWallets={cryptoWallets}
            onRefresh={refresh}
            onNavigate={onNavigate}
          />}
          {tab === 'contacts' && <ContactsView
            profile={profile}
            contacts={contacts}
            onSelect={(c) => { setSelectedRecipient(c); setTab('send'); }}
            onRefresh={refresh}
          />}
          {tab === 'history' && <HistoryView
            profile={profile}
            transactions={transactions}
            swapRequests={swapRequests}
            settings={settings}
          />}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <AnimatePresence>
        {sidebarOpen && (
          <motion.div className="fixed inset-0 z-[80] bg-black/60 md:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setSidebarOpen(false)}>
            <motion.aside className="safe-bottom h-full w-[min(82vw,300px)] border-r border-cardLine bg-card p-4 pt-[calc(env(safe-area-inset-top,0px)+1rem)] " initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }} transition={{ type: 'spring', damping: 28, stiffness: 260 }} onClick={event => event.stopPropagation()}>
              <div className="mb-5 flex items-center justify-between">
                <div><p className="text-sm font-extrabold text-white">FaucetX Pay</p><p className="mt-0.5 text-[10px] text-muted">Wallet menu</p></div>
                <button onClick={() => setSidebarOpen(false)} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 text-muted" aria-label="Close wallet menu"><X className="h-4 w-4" /></button>
              </div>
              <nav className="space-y-1">
                {tabs.map(t => {
                  const Icon = t.icon;
                  const active = tab === t.key;
                  return <button key={t.key} onClick={() => selectTab(t.key)} className={`flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-bold ${active ? 'bg-brand-violet/15 text-brand-violet' : 'text-muted hover:bg-cardRaised hover:text-white'}`}><Icon className="h-5 w-5 shrink-0" /><span>{t.label}</span></button>;
                })}
              </nav>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      {/* QR Receive Modal */}
      <QRReceiveModal profile={profile} />
    </div>
  );
}

// ─── Wallet Home ─────────────────────────────────────────────────────────────

function WalletHomeView({
  profile, settings, transactions, earnings, swapRequests, cryptoWallets, usdValue, livePrices, onSetTab,
}: {
  profile: Profile; settings: any; transactions: FCXTransaction[];
  earnings: WalletEarnings | null;
  swapRequests: SwapRequest[]; cryptoWallets: CryptoWallet[]; usdValue: number;
  livePrices: LivePrices; onSetTab: (t: WalletTab) => void;
}) {
  const [showQR, setShowQR] = useState(false);
  const pendingSwaps = swapRequests.filter(s => s.status === 'pending').length;
  const displayName = getDisplayName(profile.first_name, profile.last_name, profile.username);
  const fcxRate = settings?.exchange_rate_fcx_usd ?? 0.001;

  const tonBal = cryptoWallets.find(w => w.currency === 'TON')?.balance ?? 0;
  const usdtBal = cryptoWallets.find(w => w.currency === 'USDT')?.balance ?? 0;
  const usdcBal = cryptoWallets.find(w => w.currency === 'USDC')?.balance ?? 0;
  const allCoins = [
    { symbol: 'FCX',  livePrice: fcxRate,         label: 'In-app token', icon: '/coin-fcx.jpg',  color: 'var(--color-brand-cyan)', balance: profile.wallet_balance, usd: profile.wallet_balance * fcxRate },
    { symbol: 'USDT', livePrice: livePrices.USDT,  label: 'Tether USD',  icon: '/coin-usdt.png', color: 'var(--color-brand-cyan)', balance: usdtBal, usd: usdtBal * livePrices.USDT },
    { symbol: 'USDC', livePrice: livePrices.USDC,  label: 'USD Coin',    icon: '/coin-usdc.png', color: 'var(--color-brand-cyan)', balance: usdcBal, usd: usdcBal * livePrices.USDC },
    { symbol: 'TON',  livePrice: livePrices.TON,   label: 'Toncoin',     icon: '/coin-ton.png',  color: 'var(--color-brand-cyan)', balance: tonBal,  usd: tonBal  * livePrices.TON  },
  ];
  const totalUsd = allCoins.reduce((sum, c) => sum + c.usd, 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="relative">
            <div className="w-12 h-12 rounded-full border-2 border-white/10 bg-card flex items-center justify-center text-lg font-bold text-brand-cyan overflow-hidden">
              {profile.photo_url ? (
                <img src={profile.photo_url} alt="" className="w-full h-full object-cover" />
              ) : (
                <span>{displayName?.[0] || 'U'}</span>
              )}
            </div>
            {(profile as any).is_verified && (
              <div className="absolute -bottom-1 -right-1 rounded-full border-2 border-ink bg-brand-success p-[2px]">
                <BadgeCheck size={12} className="text-white fill-white" />
              </div>
            )}
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight leading-tight text-white">{displayName}</h1>
            <p className="text-brand-cyan text-sm font-medium">
              {(profile as any).faucetx_handle ? `$${(profile as any).faucetx_handle}` : `@${profile.username || 'user'}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {/* Search icon */}
          <button
            onClick={() => { haptic('light'); onSetTab('send'); }}
            className="w-10 h-10 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center active:scale-90 transition-transform"
          >
            <Search size={18} className="text-muted" />
          </button>
          <button className="w-10 h-10 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center relative active:scale-90 transition-transform">
            <Bell size={20} className="text-muted" />
            {pendingSwaps > 0 && <span className="absolute top-2.5 right-2.5 h-2 w-2 rounded-full border border-card bg-brand-violet" />}
          </button>
        </div>
      </div>

      {/* Balance Card — no coin strip */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="relative overflow-hidden rounded-card border border-cardLine bg-card p-6"
      >
        <div className="absolute top-0 left-0 right-0 h-full w-full  from-white/[0.04] to-transparent pointer-events-none" />
        <div className="relative z-10 flex flex-col gap-1">
          <p className="text-muted text-sm font-medium">Total Assets</p>
          <div className="flex items-baseline gap-1 mt-1">
            <span className="text-brand-cyan text-2xl font-semibold">$</span>
            <span className="text-[36px] font-bold tracking-tight text-white leading-none">
              {totalUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="flex items-center gap-3 mt-2">
            <span className="text-muted text-xs">Earned Balance</span>
            <FCXAmount amount={profile.earned_balance} size={12} className="text-muted text-xs" />
            {(usdtBal > 0 || usdcBal > 0 || tonBal > 0) && (
              <span className="text-white/20 text-xs">·</span>
            )}
            {usdtBal > 0 && <span className="text-muted text-xs">{usdtBal.toFixed(2)} USDT</span>}
            {usdcBal > 0 && <span className="text-muted text-xs">{usdcBal.toFixed(2)} USDC</span>}
            {tonBal  > 0 && <span className="text-muted text-xs">{tonBal.toFixed(4)} TON</span>}
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs">
            <span className="text-muted">Promotional Balance</span>
            <FCXAmount amount={profile.promotional_balance} size={12} className="font-semibold text-muted" />
          </div>
        </div>
      </motion.div>

      {/* Quick Actions */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="flex justify-between items-center px-2"
      >
        {[
          { id: 'withdraw', icon: ArrowUpFromLine, label: 'Withdraw', color: 'var(--color-brand-cyan)', tab: 'withdraw' as WalletTab },
          { id: 'receive',  icon: ArrowDownLeft,   label: 'Receive',  color: 'var(--color-brand-cyan)', tab: null },
          { id: 'send',     icon: Send,            label: 'Send',     color: 'var(--color-brand-cyan)', tab: 'send' as WalletTab },
          { id: 'swap',     icon: Repeat,          label: 'Swap',     color: 'var(--color-brand-cyan)', tab: 'swap' as WalletTab },
        ].map((action) => (
          <div key={action.id} className="flex flex-col items-center gap-3">
            <button
              onClick={() => {
                haptic('light');
                if (action.id === 'receive') setShowQR(true);
                else if (action.tab) onSetTab(action.tab);
              }}
              className="w-14 h-14 rounded-full bg-white/[0.04] border border-white/[0.06] flex items-center justify-center relative overflow-hidden active:scale-90 transition-transform group"
            >
              <div className="absolute inset-0 opacity-0 group-hover:opacity-10 transition-opacity" style={{ backgroundColor: action.color }} />
              <action.icon size={22} className="text-white" />
              <div className="absolute bottom-2.5 right-3 w-1.5 h-1.5 rounded-full" style={{ backgroundColor: action.color }} />
            </button>
            <span className="text-xs font-medium text-muted">{action.label}</span>
          </div>
        ))}
      </motion.div>

      {/* Today's Earnings */}
      {earnings && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="bg-white/[0.03] border border-white/[0.06] rounded-[20px] p-5 flex justify-between items-center"
        >
          <div className="flex flex-col">
            <span className="text-xs text-muted mb-1">Total Earned</span>
            <FCXAmount amount={earnings.monthly} size={16} prefix="+ " className="text-lg font-bold text-white" symbolClassName="text-xs text-brand-cyan font-semibold" />
          </div>
          <div className="h-8 w-px bg-white/10" />
          <div className="flex flex-col">
            <span className="text-xs text-muted mb-1">Today</span>
            <FCXAmount amount={earnings.today} size={16} prefix="+ " className="text-lg font-bold text-brand-cyan" symbolClassName="text-xs text-brand-cyan font-semibold opacity-80" />
          </div>
          <button onClick={() => { haptic('light'); onSetTab('history'); }} className="w-8 h-8 rounded-full bg-white/[0.05] flex items-center justify-center active:scale-90 transition-transform">
            <ChevronRight size={16} className="text-muted" />
          </button>
        </motion.div>
      )}

      {/* Coin List — Trust Wallet style */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3 }}
        className="bg-card rounded-[20px] border border-white/[0.04] overflow-hidden"
      >
        {allCoins.map((coin, idx) => {
          const fmtBal = coin.balance > 0
            ? coin.balance < 0.001
              ? coin.balance.toFixed(6)
              : coin.balance.toLocaleString('en-US', { maximumFractionDigits: coin.balance < 1 ? 6 : 4 })
            : '0';
          return (
            <button
              key={coin.symbol}
              onClick={() => { haptic('light'); onSetTab(coin.symbol === 'FCX' ? 'swap' : 'withdraw'); }}
              className={`w-full flex items-center gap-4 px-5 py-4 active:bg-white/5 transition-colors ${idx < allCoins.length - 1 ? 'border-b border-white/[0.04]' : ''}`}
            >
              {/* Big coin icon */}
              <div className="relative shrink-0">
                <img
                  src={coin.icon}
                  alt={coin.symbol}
                  className="w-12 h-12 rounded-full object-cover"
                  style={{ boxShadow: `0 0 0 2px ${coin.color}30` }}
                />
              </div>
              {/* Name + symbol */}
              <div className="flex-1 text-left min-w-0">
                <p className="text-sm font-bold text-white leading-tight">{coin.symbol}</p>
                <p className="text-xs text-muted mt-0.5 truncate">
                  {coin.symbol === 'FCX'
                    ? coin.label
                    : livePrices.loading
                      ? coin.label
                      : `$${coin.livePrice.toFixed(coin.symbol === 'TON' ? 4 : 6)}`}
                </p>
              </div>
              {/* Balance */}
              <div className="text-right shrink-0">
                <p className="text-sm font-bold text-white">{fmtBal}</p>
                <p className="text-xs text-muted mt-0.5">≈ {formatUSD(coin.usd)}</p>
              </div>
            </button>
          );
        })}
      </motion.div>

      {/* Pending Swaps Alert */}
      {pendingSwaps > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-brand-violet/15 border border-violetLine rounded-[16px] p-4 flex items-center gap-3"
        >
          <ClockIcon className="w-5 h-5 text-muted shrink-0" />
          <div>
            <p className="text-sm font-bold text-white">{pendingSwaps} Pending Swap{pendingSwaps > 1 ? 's' : ''}</p>
            <p className="text-xs text-muted">Waiting for admin approval</p>
          </div>
        </motion.div>
      )}

      {/* Recent Activity */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
        className="pb-4"
      >
        <div className="flex justify-between items-end mb-4">
          <h3 className="text-base font-semibold text-white">Recent Activity</h3>
          {transactions.length > 5 && (
            <button onClick={() => {
              haptic('light');
              onSetTab('history');
            }} className="text-sm font-medium text-muted hover:text-white transition-colors active:scale-90">See all</button>
          )}
        </div>

        <div className="flex flex-col gap-3">
          {transactions.length === 0 ? (
            <div className="p-8 text-center rounded-[20px] bg-white/[0.02] border border-white/[0.04]">
              <p className="text-sm text-muted font-medium">No transactions yet</p>
              <p className="text-xs text-muted mt-1">Start earning FCX through mining or tasks</p>
            </div>
          ) : (
            transactions.slice(0, 5).map((tx) => {
              const isInflow = tx.amount > 0 || ['transfer_in', 'mining', 'referral', 'task', 'ad', 'bonus', 'deposit'].includes(tx.type);
              const TxIcon = tx.type === 'transfer_in' || tx.type === 'transfer_out' ? (isInflow ? ArrowDownLeft : ArrowUpRight) :
                tx.type === 'mining' ? TrendingUp :
                tx.type === 'swap_out' ? Repeat :
                tx.type === 'task' || tx.type === 'ad' ? BadgeCheck :
                tx.type === 'referral' ? Users : Send;
              return (
                <div
                  key={tx.id}
                  className="flex items-center justify-between p-3 rounded-[16px] bg-white/[0.02] hover:bg-white/[0.04] transition-colors border border-transparent hover:border-white/[0.04]"
                >
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-full bg-white/[0.05] flex items-center justify-center">
                      <TxIcon size={18} className="text-muted" />
                    </div>
                    <div className="flex flex-col">
                      <span className="text-sm font-medium text-white capitalize">{tx.description || tx.type?.replace(/_/g, ' ')}</span>
                      <span className="text-xs text-muted">{timeAgo(tx.created_at)}</span>
                    </div>
                  </div>
                  <FCXAmount
                    amount={tx.amount}
                    size={14}
                    prefix={isInflow ? '+' : ''}
                    className={`text-sm font-semibold ${isInflow ? 'text-brand-cyan' : 'text-white'}`}
                  />
                </div>
              );
            })
          )}
        </div>
      </motion.div>

      {/* QR Modal */}
      <Modal open={showQR} onClose={() => setShowQR(false)} title="Receive FCX">
        <QRReceiveContent profile={profile} />
      </Modal>
    </div>
  );
}

// ─── Send View ──────────────────────────────────────────────────────────────

function SendView({
  profile, amount, setAmount, recipientQuery, setRecipientQuery,
  searchResults, selectedRecipient, setSelectedRecipient,
  sendNote, setSendNote, sendBalanceType, setSendBalanceType, sending, onSend, onSearch,
}: {
  profile: Profile; amount: string; setAmount: (v: string) => void;
  recipientQuery: string; setRecipientQuery: (v: string) => void;
  searchResults: any[]; selectedRecipient: any | null; setSelectedRecipient: (v: any) => void;
  sendNote: string; setSendNote: (v: string) => void;
  sendBalanceType: 'earned' | 'promotional';
  setSendBalanceType: (v: 'earned' | 'promotional') => void;
  sending: boolean; onSend: () => void; onSearch: (q: string) => void;
}) {
  const [showScanner, setShowScanner] = useState(false);

  const handleQueryChange = (v: string) => {
    setRecipientQuery(v);
    if (v.length >= 2) onSearch(v);
  };

  const handleQRScan = useCallback((text: string) => {
    setShowScanner(false);
    haptic('medium');
    try {
      const parsed = JSON.parse(text);
      const query = parsed.handle || String(parsed.telegram_id || '');
      if (query) {
        setRecipientQuery(query);
        onSearch(query);
      }
    } catch {
      // Not JSON — treat raw text as a handle/ID query
      if (text.trim()) {
        setRecipientQuery(text.trim());
        onSearch(text.trim());
      }
    }
  }, [onSearch, setRecipientQuery]);

  return (
    <div className="space-y-4">
      <QRScannerModal open={showScanner} onClose={() => setShowScanner(false)} onScan={handleQRScan} />
      <GlassCard className="p-5 space-y-4">
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Choose balance</label>
          <div className="grid grid-cols-2 gap-2">
            {(['earned', 'promotional'] as const).map((type) => {
              const available = type === 'earned' ? profile.earned_balance : profile.promotional_balance;
              return <button key={type} type="button" onClick={() => setSendBalanceType(type)} className={`rounded-xl border p-3 text-left ${sendBalanceType === type ? 'border-violetLine bg-brand-violet/15' : 'border-cardLine bg-card'}`}>
                <p className="text-sm font-bold text-white">{type === 'earned' ? 'Earned Balance' : 'Promotional Balance'}</p>
                <p className="mt-1 text-xs text-muted">Available: {formatFCX(available)} FCX</p>
              </button>;
            })}
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">
            Send to
          </label>
          {selectedRecipient ? (
            <div className="flex items-center gap-3 rounded-xl border border-cardLine bg-cardRaised p-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-violet/15 text-sm font-bold text-brand-violet">
                {(selectedRecipient.display_name || 'U')[0]}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-white text-sm truncate">{selectedRecipient.display_name}</p>
                <p className="text-xs text-muted">
                  {selectedRecipient.faucetx_handle ? `$${selectedRecipient.faucetx_handle}` : `ID: ${selectedRecipient.telegram_id}`}
                </p>
              </div>
              <button onClick={() => setSelectedRecipient(null)} className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center">
                <X className="w-4 h-4 text-muted" />
              </button>
            </div>
          ) : (
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                value={recipientQuery}
                onChange={e => handleQueryChange(e.target.value)}
                placeholder="Search by $handle, Telegram ID..."
                className="w-full pl-10 pr-20 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm font-medium placeholder:text-muted"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {recipientQuery ? (
                  <button onClick={() => { setRecipientQuery(''); }} className="w-7 h-7 flex items-center justify-center">
                    <X className="w-4 h-4 text-muted" />
                  </button>
                ) : null}
                <button
                  onClick={() => { haptic('light'); setShowScanner(true); }}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-cardLine bg-cardRaised transition-transform active:scale-90"
                  title="Scan QR code"
                >
                  <QrCode className="w-4 h-4 text-brand-violet" />
                </button>
              </div>
            </div>
          )}

          {/* Search Results */}
          <AnimatePresence>
            {searchResults.length > 0 && !selectedRecipient && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                className="mt-2 p-2 rounded-xl bg-cardRaised border border-white/10 max-h-48 overflow-y-auto"
              >
                {searchResults.map((r: any) => (
                  <button
                    key={r.id}
                    onClick={() => setSelectedRecipient(r)}
                    className="w-full flex items-center gap-3 p-2.5 rounded-lg hover:bg-white/5 transition-colors"
                  >
                    <div className="w-9 h-9 rounded-full bg-btn flex items-center justify-center text-white font-bold text-xs">
                      {(r.display_name || 'U')[0]}
                    </div>
                    <div className="flex-1 text-left min-w-0">
                      <p className="text-sm font-bold text-white truncate">{r.display_name}</p>
                      <p className="text-xs text-muted">
                        {r.faucetx_handle ? `$${r.faucetx_handle}` : `@${r.username || ''}`}
                      </p>
                    </div>
                    {r.is_verified && <Shield className="w-4 h-4 text-brand-cyan" />}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Amount</label>
          <div className="relative">
            <input
              type="number"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              placeholder="0.00"
              className="w-full pr-16 py-4 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white font-bold text-2xl text-right placeholder:text-muted"
            />
            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-brand-cyan">FCX</span>
          </div>
          <div className="mt-1 flex justify-end">
            <FCXAmount amount={sendBalanceType === 'earned' ? profile.earned_balance : profile.promotional_balance} size={12} className="text-xs text-muted font-medium" />
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">
            Note <span className="text-muted font-normal normal-case">(optional)</span>
          </label>
          <input
            value={sendNote}
            onChange={e => setSendNote(e.target.value)}
            placeholder="What's this for?"
            maxLength={100}
            className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm font-medium placeholder:text-muted"
          />
        </div>

        <button
          onClick={onSend}
          disabled={sending || !selectedRecipient || !amount || parseFloat(amount) <= 0}
          className="w-full py-4 rounded-xl bg-btn text-white font-bold text-lg active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed "
        >
          {sending ? 'Sending...' : selectedRecipient ? `Send to ${selectedRecipient.display_name?.split(' ')[0] || 'User'}` : 'Select Recipient'}
        </button>
      </GlassCard>
    </div>
  );
}

// ─── Request View ───────────────────────────────────────────────────────────

function RequestView({ profile, paymentRequests, onRefresh }: { profile: Profile; paymentRequests: PaymentRequest[]; onRefresh: () => void }) {
  const [reqAmount, setReqAmount] = useState('');
  const [reqNote, setReqNote] = useState('');
  const [reqRecipient, setReqRecipient] = useState('');
  const [reqSearchResults, setReqSearchResults] = useState<any[]>([]);
  const [reqSelected, setReqSelected] = useState<any | null>(null);
  const [reqSubmitting, setReqSubmitting] = useState(false);

  const searchForRequest = useCallback(async (query: string) => {
    if (!query || query.length < 2) { setReqSearchResults([]); return; }
    try {
      const session = (await supabase.auth.getSession()).data.session;
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/search-user`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
          body: JSON.stringify({ query, exact: false }),
        }
      );
      const data = await res.json();
      setReqSearchResults(data.results || []);
    } catch { setReqSearchResults([]); }
  }, []);

  const handleCreateRequest = useCallback(async () => {
    if (!profile || !reqSelected) return;
    const amt = parseFloat(reqAmount);
    if (!amt || amt <= 0) { showToast('warning', 'Invalid Amount', 'Enter a valid amount'); return; }
    setReqSubmitting(true);
    try {
      const { error } = await supabase.from('payment_requests').insert({
        requester_id: profile.id,
        requester_handle: profile.faucetx_handle || profile.telegram_id.toString(),
        requester_name: getDisplayName(profile.first_name, profile.last_name, profile.username),
        sender_id: reqSelected.id,
        amount: amt,
        note: reqNote || null,
        status: 'pending',
      });
      if (error) throw error;
      hapticNotify('success');
      showToast('success', 'Request Sent', `${formatFCX(amt)} FCX requested`);
      setReqAmount('');
      setReqNote('');
      setReqSelected(null);
      setReqRecipient('');
      onRefresh();
    } catch { hapticNotify('error'); showToast('error', 'Failed', 'Could not create request'); }
    setReqSubmitting(false);
  }, [profile, reqSelected, reqAmount, reqNote, onRefresh]);

  const handlePayRequest = useCallback(async (req: PaymentRequest) => {
    if (!profile) return;
    if (req.amount > profile.wallet_balance) { showToast('error', 'Insufficient Balance', 'Not enough FCX'); return; }
    try {
      const session = (await supabase.auth.getSession()).data.session;
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/fcx-transfer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
          body: JSON.stringify({
            sender_id: profile.id,
            recipient_handle: req.requester_handle,
            amount: req.amount,
            balance_type: 'earned',
            note: `Payment request: ${req.note || 'No note'}`,
            request_id: req.id,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error);
      hapticNotify('success');
      showToast('success', 'Paid!', `${formatFCX(req.amount)} FCX sent`);
      onRefresh();
    } catch { hapticNotify('error'); showToast('error', 'Payment Failed', 'Could not complete request'); }
  }, [profile, onRefresh]);

  return (
    <div className="space-y-4">
      <GlassCard className="p-5 space-y-4">
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Request from</label>
          {reqSelected ? (
            <div className="flex items-center gap-3 rounded-xl border border-cardLine bg-cardRaised p-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-violet/15 text-sm font-bold text-brand-violet">
                {(reqSelected.display_name || 'U')[0]}
              </div>
              <div className="flex-1 min-w-0"><p className="font-bold text-white text-sm truncate">{reqSelected.display_name}</p></div>
              <button onClick={() => setReqSelected(null)} className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center"><X className="w-4 h-4 text-muted" /></button>
            </div>
          ) : (
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input value={reqRecipient} onChange={e => { setReqRecipient(e.target.value); searchForRequest(e.target.value); }} placeholder="Search user..." className="w-full pl-10 pr-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm placeholder:text-muted" />
            </div>
          )}
          {reqSearchResults.length > 0 && !reqSelected && (
            <div className="mt-2 p-2 rounded-xl bg-cardRaised border border-white/10 max-h-40 overflow-y-auto">
              {reqSearchResults.map(r => (
                <button key={r.id} onClick={() => { setReqSelected(r); setReqRecipient(''); setReqSearchResults([]); }} className="w-full flex items-center gap-3 p-2.5 rounded-lg hover:bg-white/5">
                  <div className="w-9 h-9 rounded-full bg-brand-violet/15 flex items-center justify-center text-white font-bold text-xs">{(r.display_name || 'U')[0]}</div>
                  <div className="flex-1 text-left min-w-0"><p className="text-sm font-bold text-white truncate">{r.display_name}</p></div>
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Amount (FCX)</label>
          <input type="number" value={reqAmount} onChange={e => setReqAmount(e.target.value)} placeholder="0.00" className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white font-bold text-xl placeholder:text-muted" />
        </div>
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Note</label>
          <input value={reqNote} onChange={e => setReqNote(e.target.value)} placeholder="What's this for?" className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm placeholder:text-muted" />
        </div>
        <button onClick={handleCreateRequest} disabled={reqSubmitting || !reqSelected || !reqAmount} className="w-full py-4 rounded-xl bg-btn text-white font-bold text-lg disabled:opacity-50 ">
          {reqSubmitting ? 'Requesting...' : 'Request Payment'}
        </button>
      </GlassCard>

      {/* Incoming Requests */}
      {paymentRequests.filter(r => r.sender_id === profile.id && r.status === 'pending').length > 0 && (
        <div>
          <h3 className="text-xs font-bold text-muted uppercase tracking-widest mb-3">Incoming Requests</h3>
          <div className="space-y-2">
            {paymentRequests.filter(r => r.sender_id === profile.id && r.status === 'pending').map(r => (
              <GlassCard key={r.id} className="p-4 flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-brand-violet/15 flex items-center justify-center"><ArrowDownToLine className="w-5 h-5 text-brand-cyan" /></div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white truncate">{r.requester_name}</p>
                  <div className="flex items-center gap-1 text-xs text-muted">
                    <FCXAmount amount={r.amount} size={12} />
                    {r.note && <span>- {r.note}</span>}
                  </div>
                </div>
                <button onClick={() => handlePayRequest(r)} className="rounded-lg bg-btn px-4 py-2 text-xs font-bold text-white">Pay</button>
              </GlassCard>
            ))}
          </div>
        </div>
      )}

      {/* My Requests */}
      {paymentRequests.filter(r => r.requester_id === profile.id).length > 0 && (
        <div>
          <h3 className="text-xs font-bold text-muted uppercase tracking-widest mb-3">My Requests</h3>
          <div className="space-y-2">
            {paymentRequests.filter(r => r.requester_id === profile.id).slice(0, 5).map(r => (
              <GlassCard key={r.id} className="p-4 flex items-center gap-3">
                <div className={`w-10 h-10 rounded-full flex items-center justify-center ${r.status === 'paid' ? 'bg-brand-violet/15' : 'bg-brand-violet/10'}`}>
                  {r.status === 'paid' ? <CheckCircle2 className="w-5 h-5 text-brand-cyan" /> : <ClockIcon className="w-5 h-5 text-brand-violet" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white truncate">{r.requester_name}</p>
                  <div className="flex items-center gap-1 text-xs text-muted">
                    <FCXAmount amount={r.amount} size={12} />
                    <span>- {r.status}</span>
                  </div>
                </div>
                <Badge color={r.status === 'paid' ? 'success' : 'warning'}>{r.status}</Badge>
              </GlassCard>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Swap View ──────────────────────────────────────────────────────────────

function SwapView({
  profile, swapAmount, setSwapAmount, swapTarget, setSwapTarget,
  swapResult, setSwapResult, swapSubmitting, swapSettings, onCreateSwap, swapRequests,
  livePrices,
}: {
  profile: Profile; swapAmount: string; setSwapAmount: (v: string) => void;
  swapTarget: 'usdt' | 'usdc' | 'ton'; setSwapTarget: (v: 'usdt' | 'usdc' | 'ton') => void;
  swapResult: any; setSwapResult: (v: any) => void; swapSubmitting: boolean;
  swapSettings: SwapSettings | null; onCreateSwap: () => void;
  swapRequests: SwapRequest[];
  livePrices: LivePrices;
}) {
  const [showCurrencySheet, setShowCurrencySheet] = useState(false);
  const [showConfirmSheet, setShowConfirmSheet] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<SwapRequest | null>(null);
  const fcxAmount = parseFloat(swapAmount) || 0;
  const rate = swapSettings?.exchange_rate_fcx_usd ?? 0.001;
  const feePercent = swapSettings?.swap_fee_percent;
  const minSwap = swapSettings?.min_swap_fcx ?? 100;
  const fee = feePercent != null ? fcxAmount * (feePercent / 100) : null;
  const afterFee = fcxAmount - (fee ?? 0);
  const fcxInUsd = afterFee * rate;

  // Live price of the selected target coin
  const targetLivePrice = swapTarget === 'usdt' ? livePrices.USDT
                        : swapTarget === 'usdc' ? livePrices.USDC
                        : livePrices.TON;
  const estimatedTokens = targetLivePrice > 0 ? fcxInUsd / targetLivePrice : 0;
  const hasAmount = Boolean(swapAmount) && fcxAmount > 0;
  const hasEnough = fcxAmount <= profile.earned_balance;
  const isValid = hasAmount && hasEnough && fcxAmount >= minSwap;
  const targetLabel = swapTarget.toUpperCase();
  const currencyMeta = {
    usdt: { name: 'Tether USD', icon: '/coin-usdt.png', color: 'var(--color-brand-cyan)' },
    usdc: { name: 'USD Coin', icon: '/coin-usdc.png', color: 'var(--color-brand-cyan)' },
    ton: { name: 'Toncoin', icon: '/coin-ton.png', color: 'var(--color-brand-cyan)' },
  }[swapTarget];
  const formattedReceive = estimatedTokens < 0.001 ? estimatedTokens.toFixed(6) : estimatedTokens.toFixed(4);
  const statusLabel = (status: SwapRequest['status']) => status === 'approved' ? 'Completed' : status[0].toUpperCase() + status.slice(1);
  const statusColor = (status: SwapRequest['status']): 'success' | 'error' | 'warning' => status === 'approved' || status === 'completed' ? 'success' : status === 'rejected' ? 'error' : 'warning';

  return (
    <div className="space-y-4">
      {swapResult ? (
        <Modal open={true} onClose={() => setSwapResult(null)} title="Swap Successful" maxWidth="max-w-md">
          <div className="text-center space-y-5">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border border-brand-success/35 bg-brand-success/15">
            <CheckCircle2 className="h-8 w-8 text-brand-success" />
          </div>
          <div>
            <h3 className="text-xl font-bold text-white">✓ Swap Successful</h3>
            <p className="text-sm text-muted mt-1">Transaction completed successfully</p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-center">
            <p className="text-lg font-bold text-white"><span className="text-brand-cyan">{formatFCX(swapResult.fcx_amount)} FCX</span> <span className="text-muted">→</span> {swapResult.token_amount != null ? (swapResult.token_amount < 0.001 ? swapResult.token_amount.toFixed(6) : swapResult.token_amount.toFixed(4)) : formatUSD(swapResult.estimated_usd)} {swapResult.target_currency.toUpperCase()}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => { setSwapAmount(''); setSwapResult(null); }} className="min-h-11 rounded-xl bg-white/10 text-white font-bold text-sm">Done</button>
            <button onClick={() => swapResult.tx_hash && window.open(`https://tonscan.org/tx/${swapResult.tx_hash}`, '_blank')} disabled={!swapResult.tx_hash} className="min-h-11 rounded-xl bg-btn text-sm font-bold text-white disabled:opacity-50">View Transaction</button>
          </div>
          </div>
        </Modal>
      ) : (
        <GlassCard className="p-4 sm:p-5 space-y-4 overflow-hidden">
          <div>
            <div className="mb-4">
              <h2 className="text-xl font-bold text-white">Swap FCX</h2>
              <p className="text-xs text-muted mt-1">Convert your FCX into supported currencies</p>
            </div>
            <label className="text-xs font-bold text-muted block mb-2">You Send</label>
            <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-card px-3 py-3 focus-within:border-cardLine">
              <img src="/coin-fcx.jpg" alt="FCX" className="w-8 h-8 rounded-full object-cover shrink-0" />
              <input type="number" value={swapAmount} onChange={e => setSwapAmount(e.target.value)} placeholder="0.00" className="min-w-0 flex-1 bg-transparent text-xl font-bold text-white outline-none placeholder:text-muted" />
              <span className="shrink-0 text-sm font-bold text-brand-cyan">FCX</span>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted">
              <span>Earned Balance: <span className="text-brand-cyan font-bold">{formatFCX(profile.earned_balance)} FCX</span></span>
              <button type="button" onClick={() => setSwapAmount(String(profile.earned_balance))} className="rounded-lg border border-tealLine/30 px-2.5 py-1 text-[10px] font-extrabold text-brand-cyan">MAX</button>
            </div>
            <p className="mt-2 text-[11px] text-muted">Minimum swap: {formatFCX(minSwap)} FCX</p>
          </div>

          <div className="flex justify-center -my-2">
            <div className="w-10 h-10 rounded-full bg-cardRaised flex items-center justify-center border border-cardLine ">
              <Repeat className="w-4 h-4 text-muted" />
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-muted block mb-2">You Receive</label>
            <div className="flex min-w-0 items-center gap-2 rounded-2xl border border-white/10 bg-card px-3 py-3">
              <img src={currencyMeta.icon} alt={targetLabel} className="w-8 h-8 rounded-full object-cover shrink-0" />
              <span className="min-w-0 flex-1 truncate text-xl font-bold text-white">{hasAmount ? formattedReceive : '0.00'}</span>
              <button type="button" onClick={() => setShowCurrencySheet(true)} className="flex min-w-0 max-w-[42%] shrink items-center gap-1.5 rounded-lg px-1.5 py-2 text-sm font-bold text-white" aria-label="Select receive currency">
                <span className="truncate">{targetLabel}</span><ChevronDown className="h-4 w-4 shrink-0 text-muted" />
              </button>
            </div>
          </div>

          <div className="space-y-3 rounded-2xl border border-white/5 bg-white/[0.025] p-4">
            <div className="flex justify-between gap-3 text-xs"><span className="text-muted">Exchange Rate</span><span className="text-right font-bold text-white">1 FCX = ${rate}</span></div>
            <div className="flex justify-between gap-3 text-xs"><span className="text-muted">You Receive</span><span className="text-right font-bold text-brand-cyan">≈ {formattedReceive} {targetLabel}</span></div>
            {feePercent != null && <div className="flex justify-between gap-3 text-xs"><span className="text-muted">Network Fee</span><span className="text-right font-bold text-white">{hasAmount ? `${fee?.toFixed(2)} FCX` : '—'}</span></div>}
            {livePrices.error && <p className="text-[10px] text-muted">Using cached market prices</p>}
          </div>

          <button
            onClick={() => setShowConfirmSheet(true)}
            disabled={swapSubmitting || !isValid}
            className="w-full min-h-12 rounded-xl bg-btn px-4 text-sm font-extrabold text-white  transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
          >
            {swapSubmitting ? 'Swapping...' : !hasAmount ? 'Enter Amount' : !hasEnough ? 'Insufficient FCX Balance' : fcxAmount < minSwap ? `Minimum ${formatFCX(minSwap)} FCX` : 'Review Swap'}
          </button>

          <Modal open={showCurrencySheet} onClose={() => setShowCurrencySheet(false)} title="Receive currency" maxWidth="max-w-md">
            <div className="space-y-2">
              {(['usdt', 'usdc', 'ton'] as const).map(currency => {
                const meta = { usdt: { name: 'Tether USD', icon: '/coin-usdt.png', color: 'var(--color-brand-cyan)' }, usdc: { name: 'USD Coin', icon: '/coin-usdc.png', color: 'var(--color-brand-cyan)' }, ton: { name: 'Toncoin', icon: '/coin-ton.png', color: 'var(--color-brand-cyan)' } }[currency];
                return <button key={currency} type="button" onClick={() => { setSwapTarget(currency); setShowCurrencySheet(false); }} className={`flex min-h-14 w-full items-center gap-3 rounded-xl border px-3 text-left ${swapTarget === currency ? 'border-cardLine bg-brand-violet/15' : 'border-white/10 bg-white/[0.03]'}`}>
                  <img src={meta.icon} alt={currency.toUpperCase()} className="h-9 w-9 rounded-full" /><span className="flex-1 text-sm font-bold text-white">{meta.name}</span><span className="text-xs font-bold" style={{ color: meta.color }}>{currency.toUpperCase()}</span>{swapTarget === currency && <Check className="h-4 w-4 text-muted" />}
                </button>;
              })}
            </div>
          </Modal>

          <Modal open={showConfirmSheet} onClose={() => setShowConfirmSheet(false)} title="Confirm Swap" maxWidth="max-w-md">
            <div className="space-y-5">
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-center"><p className="text-xl font-extrabold text-brand-cyan">{formatFCX(fcxAmount)} FCX</p><div className="my-2 text-muted">↓</div><p className="text-xl font-extrabold text-white">{formattedReceive} {targetLabel}</p></div>
              <div className="space-y-3 text-xs"><div className="flex justify-between"><span className="text-muted">Exchange Rate</span><span className="font-bold text-white">1 FCX = ${rate}</span></div><div className="flex justify-between"><span className="text-muted">Fee</span><span className="font-bold text-white">{fee != null ? `${fee.toFixed(2)} FCX` : '—'}</span></div></div>
              <div className="grid grid-cols-2 gap-3"><button type="button" onClick={() => setShowConfirmSheet(false)} className="min-h-11 rounded-xl bg-white/10 text-sm font-bold text-white">Cancel</button><button type="button" onClick={() => { setShowConfirmSheet(false); onCreateSwap(); }} disabled={!isValid || swapSubmitting} className="min-h-11 rounded-xl bg-btn text-sm font-bold text-white disabled:opacity-50">Confirm Swap</button></div>
            </div>
          </Modal>
        </GlassCard>
      )}

      {/* Swap History */}
      <div>
          <h3 className="text-base font-bold text-white mb-3">Recent Swaps</h3>
          {swapRequests.length === 0 ? <GlassCard className="p-6 text-center"><Repeat className="mx-auto h-8 w-8 text-muted" /><p className="mt-3 text-sm font-bold text-white">No swaps yet</p><p className="mt-1 text-xs text-muted">Your completed swaps will appear here.</p></GlassCard> : <div className="space-y-2">
            {swapRequests.slice(0, 3).map(s => (
              <GlassCard key={s.id} onClick={() => setSelectedRequest(s)} className="p-4 flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-brand-violet/15 flex items-center justify-center shrink-0">
                  <Repeat className="w-5 h-5 text-muted" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="truncate text-sm font-bold text-white">
                    ↔ {formatFCX(s.fcx_amount)} FCX → {s.target_currency.toUpperCase()}
                  </div>
                  <p className="text-xs text-muted mt-1">{formatDate(s.created_at)}</p>
                </div>
                <Badge size="sm" color={statusColor(s.status)}>{statusLabel(s.status)}</Badge>
              </GlassCard>
            ))}
          </div>}
        </div>
      {selectedRequest && <Modal open={true} onClose={() => setSelectedRequest(null)} title="Swap details" maxWidth="max-w-md"><div className="space-y-4"><div className="rounded-2xl bg-white/[0.04] p-4"><p className="text-lg font-bold text-white">{formatFCX(selectedRequest.fcx_amount)} FCX → {selectedRequest.target_currency.toUpperCase()}</p><p className="mt-1 text-xs text-muted">{formatDate(selectedRequest.created_at)}</p></div><div className="space-y-3 text-xs"><div className="flex justify-between"><span className="text-muted">Status</span><Badge size="sm" color={statusColor(selectedRequest.status)}>{statusLabel(selectedRequest.status)}</Badge></div><div className="flex justify-between"><span className="text-muted">Exchange Rate</span><span className="font-bold text-white">1 FCX = ${selectedRequest.exchange_rate}</span></div><div className="flex justify-between"><span className="text-muted">Fee</span><span className="font-bold text-white">{selectedRequest.fee} FCX</span></div>{selectedRequest.tx_hash && <div className="flex justify-between gap-4"><span className="text-muted">Reference</span><span className="max-w-[65%] break-all text-right font-bold text-white">{selectedRequest.tx_hash}</span></div>}</div></div></Modal>}
    </div>
  );
}

// ─── Crypto View ────────────────────────────────────────────────────────────

const CRYPTO_META: Record<string, { color: string; bg: string; label: string; icon: string }> = {
  FCX:  { color: 'var(--color-brand-cyan)', bg: 'bg-brand-violet/15', label: 'FaucetX Token', icon: '/coin-fcx.jpg'  },
  USDT: { color: 'var(--color-brand-cyan)', bg: 'bg-brand-violet/15', label: 'Tether USD',    icon: '/coin-usdt.png' },
  USDC: { color: 'var(--color-brand-cyan)', bg: 'bg-brand-violet/15', label: 'USD Coin',      icon: '/coin-usdc.png' },
  TON:  { color: 'var(--color-brand-cyan)', bg: 'bg-brand-violet/15', label: 'Toncoin',       icon: '/coin-ton.png'  },
};

function CryptoView({
  profile, cryptoWallets, settings, livePrices, onSetTab,
}: {
  profile: Profile; cryptoWallets: CryptoWallet[];
  settings: any; livePrices: LivePrices; onSetTab: (t: WalletTab) => void;
}) {
  const fcxRate = settings?.exchange_rate_fcx_usd ?? 0.001;

  const allAssets = [
    { currency: 'FCX', balance: profile.wallet_balance, usd: profile.wallet_balance * fcxRate, isFCX: true },
    ...(['USDT', 'USDC', 'TON'] as const).map(c => {
      const w = cryptoWallets.find(x => x.currency === c);
      const bal = w?.balance ?? 0;
      const price = c === 'USDT' ? livePrices.USDT : c === 'USDC' ? livePrices.USDC : livePrices.TON;
      return { currency: c, balance: bal, usd: bal * price, isFCX: false };
    }),
  ];

  const totalUsd = allAssets.reduce((s, a) => s + a.usd, 0);

  return (
    <div className="space-y-4">
      {/* Portfolio summary */}
      <GlassCard className="p-4 flex items-center justify-between" glow={false}>
        <div>
          <p className="text-xs text-muted font-medium mb-0.5">Portfolio Value</p>
          <p className="text-xl font-bold text-white">{formatUSD(totalUsd)}</p>
        </div>
        <div className="text-right">
          <p className="text-xs text-muted font-medium mb-0.5">Assets</p>
          <p className="text-sm font-bold text-white">{allAssets.length}</p>
        </div>
      </GlassCard>

      {/* Asset cards */}
      <div className="space-y-3">
        {allAssets.map(asset => {
          const meta = CRYPTO_META[asset.currency];
          const fmtBal = asset.balance < 0.001 && asset.balance > 0
            ? asset.balance.toFixed(8)
            : asset.balance.toLocaleString('en-US', { maximumFractionDigits: asset.balance < 1 ? 6 : 4 });

          return (
            <GlassCard key={asset.currency} className="p-5 relative overflow-hidden" glow={false}>
              {/* Tinted glow circle */}
              <div
                className="absolute top-0 right-0 w-28 h-28 rounded-full opacity-[0.04] translate-x-4 -translate-y-4"
                style={{ backgroundColor: meta.color }}
              />
              <div className="relative z-10">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className={`w-11 h-11 rounded-xl flex items-center justify-center overflow-hidden ${meta.bg}`}>
                      <img src={meta.icon} alt={asset.currency} className="w-full h-full object-cover" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-white">{asset.currency}</p>
                      <p className="text-[10px] text-muted">{meta.label}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-base font-extrabold text-white">{fmtBal}</p>
                    <p className="text-[10px] text-muted">≈ {formatUSD(asset.usd)}</p>
                  </div>
                </div>

                {/* Action row — FCX gets Swap, crypto gets Withdraw */}
                {asset.isFCX ? (
                  <button
                    onClick={() => { haptic('light'); onSetTab('swap'); }}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-cardLine bg-card px-3 py-2.5 text-sm font-bold text-muted transition-all active:scale-[0.98] hover:bg-cardRaised"
                  >
                    <Repeat className="w-4 h-4" /> Swap FCX
                  </button>
                ) : (
                  <div className="flex gap-2">
                    <button
                      onClick={() => { haptic('light'); onSetTab('swap'); }}
                      className="flex-1 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs font-bold text-muted hover:bg-white/10 transition-all active:scale-[0.98] flex items-center justify-center gap-1.5"
                    >
                      <Repeat className="w-3.5 h-3.5" /> Get More
                    </button>
                    <button
                      onClick={() => { haptic('light'); onSetTab('withdraw'); }}
                      className="flex-1 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs font-bold text-muted hover:bg-white/10 transition-all active:scale-[0.98] flex items-center justify-center gap-1.5"
                    >
                      <ArrowUpFromLine className="w-3.5 h-3.5" /> Withdraw
                    </button>
                  </div>
                )}
              </div>
            </GlassCard>
          );
        })}
      </div>

      <p className="text-[10px] text-center text-muted">
        Crypto balances are credited when your FCX swap is approved
      </p>
    </div>
  );
}

// ─── Withdraw View ───────────────────────────────────────────────────────────

const NETWORK_OPTIONS: Record<'USDT' | 'USDC' | 'TON', { value: string; label: string; placeholder: string }[]> = {
  USDT: [
    { value: 'bep20',   label: 'BEP20 — Binance Smart Chain', placeholder: '0x...' },
    { value: 'trc20',   label: 'TRC20 — TRON',                placeholder: 'T...' },
    { value: 'polygon', label: 'Polygon',                      placeholder: '0x...' },
  ],
  USDC: [
    { value: 'bep20',   label: 'BEP20 — Binance Smart Chain', placeholder: '0x...' },
    { value: 'trc20',   label: 'TRC20 — TRON',                placeholder: 'T...' },
    { value: 'polygon', label: 'Polygon',                      placeholder: '0x...' },
  ],
  TON: [
    { value: 'ton', label: 'TON Network', placeholder: 'UQ... or EQ...' },
  ],
};

function formatWithdrawalCountdown(milliseconds: number): string {
  const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes.toString().padStart(2, '0')}m`;
}

function WithdrawView({
  profile, cryptoWallets, onRefresh, onNavigate,
}: {
  profile: Profile; cryptoWallets: CryptoWallet[]; onRefresh: () => void; onNavigate: (v: AppView) => void;
}) {
  const [coin, setCoin] = useState<'USDT' | 'USDC' | 'TON'>('USDT');
  const [network, setNetwork] = useState('bep20');
  const [amount, setAmount] = useState('');
  const [address, setAddress] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [withdrawals, setWithdrawals] = useState<CryptoWithdrawalRequest[]>([]);
  const [eligibility, setEligibility] = useState<WithdrawalEligibility | null>(null);
  const [levelError, setLevelError] = useState<string | null>(null);
  const [levelLoading, setLevelLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [step, setStep] = useState<'form' | 'review' | 'done'>('form');
  const [showMiningBoostModal, setShowMiningBoostModal] = useState(false);
  const [checkingMiningBoost, setCheckingMiningBoost] = useState(false);
  const [miningBoostProgress, setMiningBoostProgress] = useState({ completed: 0, required: 0 });

  const networks = NETWORK_OPTIONS[coin];
  const selectedNetwork = networks.find(n => n.value === network) ?? networks[0];

  // Reset network when coin changes
  useEffect(() => {
    setNetwork(NETWORK_OPTIONS[coin][0].value);
    setAddress('');
  }, [coin]);

  const balance = cryptoWallets.find(w => w.currency === coin)?.balance ?? 0;
  const fmtBal = balance.toLocaleString('en-US', { maximumFractionDigits: balance < 1 ? 6 : 4 });
  const numAmt = parseFloat(amount) || 0;

  // Load withdrawal history
  const loadHistory = useCallback(async () => {
    const { data } = await supabase
      .from('crypto_withdrawal_requests')
      .select('*')
      .eq('user_id', profile.id)
      .order('created_at', { ascending: false })
      .limit(10);
    setWithdrawals((data as CryptoWithdrawalRequest[]) ?? []);
  }, [profile.id]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  const loadEligibility = useCallback(async () => {
    const { data, error } = await supabase.rpc('get_withdrawal_eligibility', {
      p_user_id: profile.id,
      p_currency: coin,
      p_amount: null,
    });
    if (error) {
      setLevelError(error.message);
      setLevelLoading(false);
      return;
    }
    setLevelError(null);
    setEligibility((data as WithdrawalEligibility | null) ?? null);
    setLevelLoading(false);
  }, [profile.id, coin]);

  useEffect(() => {
    void loadEligibility();
    const timer = window.setInterval(() => void loadEligibility(), 30000);
    return () => window.clearInterval(timer);
  }, [loadEligibility]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const cooldownUntil = eligibility?.nextWithdrawalAt ? new Date(eligibility.nextWithdrawalAt) : null;
  const cooldownActive = Boolean(eligibility?.cooldownActive && cooldownUntil && cooldownUntil.getTime() > now);
  const levelBlocked = Boolean(
    eligibility
      && eligibility.nextLevel !== null
      && eligibility.successfulWithdrawalsAtLevel >= eligibility.withdrawalsRequiredAtLevel
      && eligibility.activeReferrals < eligibility.activeReferralsRequiredForNextLevel,
  );
  const levelReady = Boolean(eligibility && !levelError && !levelLoading);
  const lockMessage = cooldownActive
    ? `Next withdrawal available in ${formatWithdrawalCountdown(cooldownUntil!.getTime() - now)}`
    : levelBlocked
      ? eligibility?.reason ?? 'Active referral requirement not met'
      : null;
  const amountTooLow = Boolean(eligibility && numAmt > 0 && numAmt < eligibility.minimumWithdrawal);
  const amountTooHigh = Boolean(eligibility && numAmt > eligibility.maximumWithdrawal);
  const canSubmit = levelReady && numAmt >= (eligibility?.minimumWithdrawal ?? Number.POSITIVE_INFINITY) && numAmt <= (eligibility?.maximumWithdrawal ?? 0) && numAmt <= balance && address.trim().length > 5 && !cooldownActive && !levelBlocked;

  const handleReviewWithdrawal = async () => {
    if (!canSubmit || checkingMiningBoost) return;
    setCheckingMiningBoost(true);
    try {
      const { data, error } = await supabase.rpc('get_mining_boost_status', { p_user_id: profile.id });
      if (error) throw error;
      const status = data as { completed?: boolean; completedAds?: number; requiredAds?: number } | null;
      if (!status?.completed) {
        setMiningBoostProgress({ completed: status?.completedAds ?? 0, required: status?.requiredAds ?? 0 });
        setShowMiningBoostModal(true);
        return;
      }
      haptic('medium');
      setStep('review');
    } catch {
      showToast('error', 'Unable to check mining boosts', 'Please try again before reviewing your withdrawal.');
    } finally {
      setCheckingMiningBoost(false);
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const { data, error } = await supabase.rpc('submit_withdrawal', {
        p_user_id: profile.id,
        p_currency: coin,
        p_network: network,
        p_amount: numAmt,
        p_address: address.trim(),
      });

      if (error) throw new Error(error.message);
      if (data && !data.success) throw new Error(data.error || 'Withdrawal failed');

      hapticNotify('success');
      showToast('success', 'Withdrawal Submitted', `Your ${coin} withdrawal is being processed`);
      setAmount('');
      setAddress('');
      onRefresh();
      await loadHistory();
      await loadEligibility();
      setStep('done');
    } catch (err) {
      hapticNotify('error');
      showToast('error', 'Withdrawal Failed', err instanceof Error ? err.message : 'Please try again');
    }
    setSubmitting(false);
  };

  if (step === 'done') {
    return (
      <div className="space-y-4">
        <GlassCard className="p-8 flex flex-col items-center gap-4 text-center">
          <div className="w-16 h-16 rounded-full bg-brand-violet/15 border-2 border-cardLine flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8 text-brand-cyan" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">Withdrawal Submitted</h3>
            <p className="text-sm text-muted mt-1">
              Your {coin} withdrawal is being processed. You'll be notified once it's complete.
            </p>
          </div>
          <button
            onClick={() => setStep('form')}
            disabled={cooldownActive}
            className="w-full py-3 rounded-xl bg-white/10 text-white font-bold text-sm disabled:opacity-50"
          >
            {cooldownActive ? `Next withdrawal available in ${formatWithdrawalCountdown(cooldownUntil!.getTime() - now)}` : 'New Withdrawal'}
          </button>
        </GlassCard>
        <WithdrawHistory withdrawals={withdrawals} />
      </div>
    );
  }

  if (step === 'review') {
    return (
      <div className="space-y-4">
        <GlassCard className="p-5 space-y-5">
          <div className="text-center">
            <p className="text-xs text-muted font-medium uppercase tracking-widest mb-1">Review Withdrawal</p>
            <p className="text-3xl font-bold text-white">{numAmt.toLocaleString('en-US', { maximumFractionDigits: 6 })} <span className="text-brand-cyan text-xl">{coin}</span></p>
          </div>

          <div className="space-y-3 p-4 rounded-xl bg-white/5">
            <div className="flex justify-between text-sm">
              <span className="text-muted">Network</span>
              <span className="text-white font-bold">{selectedNetwork.label.split(' — ')[0]}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted">To Address</span>
              <span className="text-white font-mono text-xs">{shortAddress(address.trim())}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted">Available After</span>
              <span className="text-white font-bold">{(balance - numAmt).toLocaleString('en-US', { maximumFractionDigits: 6 })} {coin}</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-brand-violet/15 border border-violetLine flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-muted shrink-0 mt-0.5" />
            <p className="text-xs text-muted">
              Double-check the address and network. Crypto sent to the wrong address cannot be recovered.
            </p>
          </div>

          <div className="flex gap-3">
            <button
              onClick={() => setStep('form')}
              className="flex-1 py-3 rounded-xl bg-white/10 text-white font-bold text-sm"
            >
              Back
            </button>
            <button
              onClick={handleSubmit}
              disabled={submitting || !canSubmit}
              className="flex-1 py-3 rounded-xl bg-btn text-white font-bold text-sm disabled:opacity-50  active:scale-[0.98] transition-all"
            >
              {submitting ? 'Processing...' : 'Confirm Withdraw'}
            </button>
          </div>
        </GlassCard>
      </div>
    );
  }

  // ── Form ──────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <Modal open={showMiningBoostModal} onClose={() => setShowMiningBoostModal(false)} title="Mining Boost Required">
        <div className="space-y-4 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted">
            <Zap className="h-7 w-7" />
          </div>
          <div>
            <p className="text-base font-bold text-white">Complete today&apos;s mining ad boosts</p>
            <p className="mt-2 text-sm text-muted">You have watched {miningBoostProgress.completed} of {miningBoostProgress.required} configured boosts. Finish the session before withdrawing.</p>
          </div>
          <button
            onClick={() => { setShowMiningBoostModal(false); onNavigate('mining'); }}
            className="w-full rounded-xl bg-btn py-3 font-bold text-white"
          >
            Go to Mining
          </button>
        </div>
      </Modal>
      {cooldownActive && cooldownUntil && (
        <div className="rounded-xl border border-muted bg-muted px-4 py-3">
          <p className="text-sm font-bold text-muted">Withdrawal cooldown active</p>
          <p className="mt-1 text-xs text-muted">Next withdrawal available in {formatWithdrawalCountdown(cooldownUntil.getTime() - now)}</p>
        </div>
      )}
      <GlassCard className="p-5 space-y-5">

        {/* Coin selector */}
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Select Coin</label>
          <div className="flex gap-2">
            {(['USDT', 'USDC', 'TON'] as const).map(c => {
              const meta = CRYPTO_META[c];
              return (
                <button
                  key={c}
                  onClick={() => { haptic('light'); setCoin(c); }}
                  className={`flex-1 py-3 rounded-xl text-sm font-bold transition-all border flex items-center justify-center gap-1.5 ${
                    coin === c
                      ? 'border-cardLine text-white'
                      : 'bg-white/5 border-white/10 text-muted hover:bg-white/10'
                  }`}
                  style={coin === c ? { background: `${meta.color}20`, borderColor: `${meta.color}60`, color: meta.color } : {}}
                >
                  <img src={meta.icon} alt={c} className="w-5 h-5 rounded-full object-cover" /> {c}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted mt-2">
            Available: <span className="text-white font-bold">{fmtBal} {coin}</span>
            {balance === 0 && <span className="text-muted ml-2">(swap FCX first)</span>}
          </p>
          {amountTooLow && <p className="mt-2 text-xs font-bold text-muted">Minimum withdrawal for Lv.{eligibility?.level} is ${eligibility?.minimumWithdrawal.toFixed(2)}.</p>}
          {amountTooHigh && <p className="mt-2 text-xs font-bold text-muted">Maximum withdrawal for Lv.{eligibility?.level} is ${eligibility?.maximumWithdrawal.toFixed(2)}.</p>}
          <p className="text-[11px] text-muted mt-1">FCX is earned only. Swap FCX into USDT, USDC, or TON before withdrawing.</p>
        </div>

        {/* Network selector */}
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Network</label>
          <div className="space-y-2">
            {networks.map(n => (
              <button
                key={n.value}
                onClick={() => { haptic('light'); setNetwork(n.value); setAddress(''); }}
                disabled={!levelReady || Boolean(lockMessage)}
                className={`w-full flex items-center gap-3 p-3.5 rounded-xl text-sm font-medium transition-all border ${
                  network === n.value
                    ? 'bg-brand-violet/15 border-violetLine text-white'
                    : 'bg-white/5 border-white/10 text-muted hover:bg-white/8'
                }`}
              >
                <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                  network === n.value ? 'border-cardLine' : 'border-muted'
                }`}>
                  {network === n.value && (
                    <div className="w-2.5 h-2.5 rounded-full bg-brand-violet/15" />
                  )}
                </div>
                {n.label}
              </button>
            ))}
          </div>
        </div>

        {/* Amount */}
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">Amount</label>
          <div className="relative">
            <input
              type="number"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              placeholder="0.00"
              className="w-full pr-20 py-4 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white font-bold text-2xl text-right placeholder:text-muted"
            />
            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-brand-cyan">{coin}</span>
          </div>
          <div className="flex justify-between mt-1.5">
            <span className="text-xs text-muted">
              {numAmt > balance && <span className="text-brand-cyan">Exceeds balance</span>}
            </span>
            <button
              onClick={() => setAmount(balance > 0 ? balance.toFixed(6) : '')}
              disabled={!levelReady || Boolean(lockMessage)}
              className="text-xs text-brand-cyan font-bold"
            >
              Max
            </button>
          </div>
        </div>

        {/* Destination address */}
        <div>
          <label className="text-xs font-bold text-muted uppercase tracking-widest block mb-2">
            Destination Address
          </label>
          <input
            value={address}
            onChange={e => setAddress(e.target.value)}
            placeholder={selectedNetwork.placeholder}
            className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm font-mono placeholder:text-muted"
          />
        </div>

        <button
          onClick={handleReviewWithdrawal}
          disabled={!canSubmit || checkingMiningBoost}
          className="w-full py-4 rounded-xl bg-btn text-white font-bold text-lg disabled:opacity-40  active:scale-[0.98] transition-all"
        >
          {checkingMiningBoost ? 'Checking mining boosts...' : levelLoading ? 'Checking withdrawal level…' : levelError ? 'Level status unavailable' : lockMessage ?? (balance === 0 ? `No ${coin} Balance` : !canSubmit ? 'Fill All Fields' : 'Review Withdrawal')}
        </button>
      </GlassCard>

      <WithdrawHistory withdrawals={withdrawals} />
    </div>
  );
}

function WithdrawHistory({ withdrawals }: { withdrawals: CryptoWithdrawalRequest[] }) {
  if (withdrawals.length === 0) return null;
  return (
    <div>
      <h3 className="text-xs font-bold text-muted uppercase tracking-widest mb-3">Withdrawal History</h3>
      <div className="space-y-2">
        {withdrawals.map(w => (
          <GlassCard key={w.id} className="p-4 flex items-center gap-3">
            <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
              w.status === 'completed'  ? 'bg-brand-violet/15' :
              w.status === 'rejected'   ? 'bg-brand-violet/15' :
              w.status === 'processing' ? 'bg-brand-violet/15' :
                                          'bg-muted'
            }`}>
              <ArrowUpFromLine className={`w-5 h-5 ${
                w.status === 'completed'  ? 'text-brand-cyan' :
                w.status === 'rejected'   ? 'text-brand-cyan' :
                w.status === 'processing' ? 'text-brand-cyan' :
                                            'text-muted'
              }`} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-white">
                {w.amount.toLocaleString('en-US', { maximumFractionDigits: 6 })} {w.currency}
              </p>
              <p className="text-xs text-muted">
                {w.network.toUpperCase()} · {shortAddress(w.wallet_address)} · {timeAgo(w.created_at)}
              </p>
              {w.tx_hash && (
                <p className="text-[10px] font-mono text-brand-cyan mt-0.5">{shortAddress(w.tx_hash)}</p>
              )}
            </div>
            <Badge color={
              w.status === 'completed'  ? 'success' :
              w.status === 'rejected'   ? 'error'   :
              w.status === 'processing' ? 'warning' : 'warning'
            }>
              {w.risk_review_required ? 'Pending review' : w.status}
            </Badge>
          </GlassCard>
        ))}
      </div>
    </div>
  );
}

// ─── Contacts View ──────────────────────────────────────────────────────────

function ContactsView({
  profile, contacts, onSelect, onRefresh,
}: {
  profile: Profile; contacts: WalletContact[]; onSelect: (c: any) => void; onRefresh: () => void;
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const favorites = contacts.filter(c => c.is_favorite);
  const recent = contacts.filter(c => !c.is_favorite && c.last_interacted);

  const filtered = searchQuery
    ? contacts.filter(c => c.contact_display_name?.toLowerCase().includes(searchQuery.toLowerCase()) || c.contact_handle?.toLowerCase().includes(searchQuery.toLowerCase()))
    : [];

  const displayContacts = searchQuery ? filtered : [...favorites, ...recent];

  const handleToggleFavorite = async (contact: WalletContact) => {
    await supabase.from('wallet_contacts').update({ is_favorite: !contact.is_favorite }).eq('id', contact.id);
    onRefresh();
    haptic('light');
  };

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <input value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Search contacts..." className="w-full pl-10 pr-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm placeholder:text-muted" />
      </div>

      {contacts.length === 0 ? (
        <div className="text-center py-10">
          <Users className="w-12 h-12 mx-auto text-muted mb-3" />
          <p className="text-sm font-bold text-white">No contacts yet</p>
          <p className="text-xs text-muted mt-1">Send a payment to add contacts automatically</p>
        </div>
      ) : (
        <div className="space-y-1">
          {favorites.length > 0 && !searchQuery && (
            <p className="text-[10px] font-bold text-muted uppercase tracking-widest px-1 mb-1">Favorites</p>
          )}
          {(searchQuery ? filtered : displayContacts).map(c => (
            <div key={c.id} className="flex items-center gap-3 p-3 rounded-xl hover:bg-white/5 transition-colors">
              <div className="w-10 h-10 rounded-full bg-btn flex items-center justify-center text-white font-bold text-sm">
                {(c.contact_display_name || 'U')[0]}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-white truncate">{c.contact_display_name}</p>
                <p className="text-xs text-muted">{c.contact_handle ? `$${c.contact_handle}` : 'No handle'}</p>
              </div>
              <div className="flex gap-1">
                <button onClick={() => handleToggleFavorite(c)} className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/10">
                  <Star className={`w-4 h-4 ${c.is_favorite ? 'fill-brand-lilac text-brand-violet' : 'text-muted'}`} />
                </button>
                <button onClick={() => onSelect(c)} className="w-8 h-8 rounded-full bg-brand-violet/15 flex items-center justify-center">
                  <Send className="w-4 h-4 text-brand-cyan" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── History View ──────────────────────────────────────────────────────────

function HistoryView({
  profile, transactions, swapRequests, settings,
}: {
  profile: Profile; transactions: FCXTransaction[]; swapRequests: SwapRequest[]; settings: any;
}) {
  const [filter, setFilter] = useState<string>('all');

  const allTxns = useMemo(() => [
    ...transactions.map(t => ({ ...t, _type: 'fcx' as const })),
    ...swapRequests.map(s => ({
      id: s.id,
      user_id: s.user_id,
      type: 'swap_out' as const,
      amount: -s.fcx_amount,
      balance_after: 0,
      description: `Swap ${formatFCX(s.fcx_amount)} FCX → ${s.target_currency.toUpperCase()}`,
      reference_id: s.id,
      counterparty_id: null,
      counterparty_handle: null,
      counterparty_name: null,
      status: s.status === 'approved' ? 'completed' : s.status === 'rejected' ? 'failed' : 'pending' as any,
      note: null,
      metadata: null,
      created_at: s.created_at,
      _type: 'swap' as const,
    })),
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()), [transactions, swapRequests]);

  const filtered = filter === 'all' ? allTxns : allTxns.filter(t => t.type === filter);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filters = ['all', 'transfer_in', 'transfer_out', 'swap_out', 'mining', 'task', 'referral', 'deposit', 'withdrawal'];

  return (
    <div className="space-y-4">
      {/* Filter Chips */}
      <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-hide -mx-4 px-4">
        {filters.map(f => (
          <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-lg text-[10px] font-bold whitespace-nowrap transition-all border ${
            filter === f ? 'bg-brand-violet/15 border-violetLine text-brand-violet' : 'bg-card border-cardLine text-muted'
          }`}>
            {f === 'all' ? 'All' : f.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-10">
          <HistoryIcon className="w-12 h-12 mx-auto text-muted mb-3" />
          <p className="text-sm font-bold text-white">No transactions</p>
          <p className="text-xs text-muted mt-1">Your activity will appear here</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(t => {
            const TxIcon = TX_ICONS[t.type] || Wallet;
            return (
            <motion.div key={t.id} layout>
              <button
                onClick={() => setExpandedId(expandedId === t.id ? null : t.id)}
                className="w-full flex items-center gap-3 p-4 rounded-xl bg-white/5 hover:bg-white/10 transition-all text-left"
              >
                <div className={`w-10 h-10 rounded-full flex items-center justify-center text-lg ${
                  t.amount > 0 ? 'bg-brand-violet/15' : 'bg-brand-violet/10'
                }`}>
                  <TxIcon className={`h-5 w-5 ${t.amount > 0 ? 'text-brand-cyan' : 'text-brand-violet'}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white truncate">{t.description || t.type}</p>
                  <p className="text-xs text-muted">{timeAgo(t.created_at)}</p>
                </div>
                <div className="text-right">
                  <FCXAmount
                    amount={t.amount}
                    size={14}
                    prefix={t.amount > 0 ? '+' : ''}
                    className={`justify-end text-sm font-extrabold ${t.amount > 0 ? 'text-brand-cyan' : 'text-brand-violet'}`}
                  />
                  {t.status && t.status !== 'completed' && (
                    <Badge color={t.status === 'pending' ? 'warning' : 'error'} size="sm">{t.status}</Badge>
                  )}
                </div>
              </button>

              <AnimatePresence>
                {expandedId === t.id && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="p-4 rounded-b-xl bg-white/[0.02] border-t border-white/5 space-y-2 text-xs">
                      {t.reference_id && <div className="flex justify-between"><span className="text-muted">Reference</span><span className="text-white font-mono">{shortAddress(t.reference_id)}</span></div>}
                      {(t as any).counterparty_name && <div className="flex justify-between"><span className="text-muted">Counterparty</span><span className="text-white">{(t as any).counterparty_name}</span></div>}
                      {t.note && <div className="flex justify-between"><span className="text-muted">Note</span><span className="text-white">{t.note}</span></div>}
                      <div className="flex justify-between"><span className="text-muted">Date</span><span className="text-white">{formatDate(t.created_at)}</span></div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          navigator.clipboard.writeText(t.id);
                          showToast('success', 'Copied', 'Transaction ID copied');
                        }}
                        className="flex items-center gap-1.5 text-brand-cyan font-bold mt-1"
                      >
                        <Copy className="w-3 h-3" /> Copy TX ID
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Transaction Row ──────────────────────────────────────────────────────

function TransactionRow({ tx, rate }: { tx: FCXTransaction; rate: number }) {
  const isPositive = tx.amount > 0;
  const TxIcon = TX_ICONS[tx.type] || Wallet;
  return (
    <div className="flex items-center gap-3 rounded-3xl border border-cardLine bg-card px-4 py-3">
      <div className={`flex h-10 w-10 items-center justify-center rounded-full ${
        isPositive ? 'bg-brand-success/15' : 'bg-brand-violet/15'
      }`}>
        <TxIcon className={`h-5 w-5 ${isPositive ? 'text-brand-cyan' : 'text-brand-violet'}`} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold text-white truncate">{tx.description || tx.type.replace('_', ' ')}</p>
        <p className="text-xs text-muted">{timeAgo(tx.created_at)}</p>
      </div>
      <div className="text-right">
        <FCXAmount
          amount={tx.amount}
          size={14}
          prefix={isPositive ? '+' : ''}
          className={`justify-end text-sm font-extrabold ${isPositive ? 'text-brand-cyan' : 'text-brand-violet'}`}
        />
      </div>
    </div>
  );
}

// ─── QR Receive ───────────────────────────────────────────────────────────

function QRReceiveModal({ profile }: { profile: Profile }) {
  const [show, setShow] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!show) return;
    const data = JSON.stringify({
      handle: profile.faucetx_handle,
      telegram_id: profile.telegram_id,
      uuid: profile.id,
    });
    // Inline SVG QR generation via QR Server API
    setQrDataUrl(`https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(data)}`);
  }, [show, profile]);

  return (
    <>
      <button onClick={() => { haptic('light'); setShow(true); }} className="fixed bottom-28 right-4 z-40 w-12 h-12 rounded-full bg-btn flex items-center justify-center  active:scale-90 transition-transform">
        <QrCode className="w-5 h-5 text-white" />
      </button>
      <Modal open={show} onClose={() => setShow(false)} title="Your FaucetX Pay QR">
        <div className="flex flex-col items-center gap-4 p-4">
          <div className="w-64 h-64 rounded-2xl bg-white p-4 flex items-center justify-center">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="FaucetX Pay QR" className="w-full h-full" />
            ) : (
              <div className="w-16 h-16 border-4 border-cardLine border-t-transparent rounded-full animate-spin" />
            )}
          </div>
          <div className="text-center">
            <p className="text-sm font-bold text-white">{getDisplayName(profile.first_name, profile.last_name, profile.username)}</p>
            {profile.faucetx_handle && <p className="text-lg font-extrabold text-brand-cyan">${profile.faucetx_handle}</p>}
          </div>
          <p className="text-xs text-muted text-center">Scan to send FCX via FaucetX Pay</p>
        </div>
      </Modal>
    </>
  );
}

function QRReceiveContent({ profile }: { profile: Profile }) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  useEffect(() => {
    const data = JSON.stringify({
      handle: profile.faucetx_handle,
      telegram_id: profile.telegram_id,
      uuid: profile.id,
    });
    setQrDataUrl(`https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(data)}`);
  }, [profile]);

  return (
    <div className="flex flex-col items-center gap-4 p-4">
      <div className="w-56 h-56 rounded-2xl bg-white p-4 flex items-center justify-center">
        {qrDataUrl ? <img src={qrDataUrl} alt="QR" className="w-full h-full" /> : <div className="w-12 h-12 border-4 border-cardLine border-t-transparent rounded-full animate-spin" />}
      </div>
      <p className="text-center text-sm text-muted">
        Share this QR code to receive FCX payments
      </p>
      {profile.faucetx_handle && (
        <div className="flex items-center gap-2 p-3 rounded-xl bg-white/5">
          <span className="text-lg font-bold text-white">${profile.faucetx_handle}</span>
          <button onClick={() => { navigator.clipboard.writeText(`$${profile.faucetx_handle}`); showToast('success', 'Copied', 'Handle copied'); }} className="text-brand-cyan"><Copy className="w-4 h-4" /></button>
        </div>
      )}
    </div>
  );
}

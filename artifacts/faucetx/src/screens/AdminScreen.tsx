import { lazy, Suspense, useEffect, useState, useCallback } from 'react';
import {
  ArrowLeft, Users, Coins, Wallet, Megaphone, Shield,
  BarChart3, Search, RefreshCw, Building2, CheckCircle,
  XCircle, X, Clock, ChevronDown, ChevronUp, Save, Ban,
  DollarSign, Zap, Star, Gift, MinusCircle,
  PlusCircle, AlertTriangle, Pause, Play, Plus, Bell, Send, Trash2,
  Repeat, TrendingUp, Copy, Scale, FileWarning, MousePointerClick, Trophy
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { formatFCX, formatUSD, formatUSDPricing, timeAgo } from '../lib/format';
import { haptic, hapticNotify } from '../lib/telegram';
import { FCXCoin } from '../components/FCXCoin';
import { FCXAmount } from '../components/FCXAmount';
import { apiUrl } from '../lib/apiBase';
import { GlassCard, StatCard, Badge, EmptyState } from '../components/ui';
import { SkeletonList } from '../components/ui/Skeleton';
import { Modal, showToast } from '../components/ui/Toast';
import { TaskEditorScreen } from './TaskEditorScreen';
import { TelegramChannelCampaignEditor } from './TelegramChannelCampaignEditor';
import { BonusCodesTab } from './admin/BonusCodesTab';
import { AdminUsersPanel } from '../components/admin/AdminUsersPanel';
import type { AppView, AdminTab, Profile, AdminWithdrawal, SponsoredTask, PlatformSettings, SwapRequest, TaskSession, TaskDispute, RewardedPopupAd, RewardedPopupSession } from '../lib/types';
import { motion, AnimatePresence } from 'framer-motion';

const AdminTelegramBroadcast = lazy(() => import('./admin/AdminTelegramBroadcast').then((module) => ({
  default: module.AdminTelegramBroadcast,
})));

async function readApiResponse(response: Response): Promise<Record<string, unknown>> {
  const body = await response.text();
  const responseLabel = `HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ''}`;
  if (!body.trim()) {
    return { error: `API returned an empty response (${responseLabel})` };
  }

  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === 'object'
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {
      error: `API returned an invalid response (${responseLabel})`,
    };
  }
}

function apiErrorMessage(
  data: Record<string, unknown>,
  response: Response,
  fallback: string,
): string {
  const error = data.error;
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error != null) return String(error);

  const statusText = response.statusText.trim();
  return statusText || `${fallback} (HTTP ${response.status})`;
}

export function AdminScreen({ onNavigate }: { onNavigate: (v: AppView) => void }) {
  const { isAdmin, adminRole } = useAuth();
  const [tab, setTab] = useState<AdminTab>('overview');

  if (!isAdmin) {
    return (
      <div className="space-y-4 pb-4">
        <button onClick={() => onNavigate('profile')} className="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center active:scale-95 transition-all text-white">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="text-center py-16 px-4">
          <div className="w-24 h-24 mx-auto mb-6 rounded-full bg-brand-violet/10 flex items-center justify-center border-2 border-violetLine/20">
            <Shield className="w-10 h-10 text-brand-violet" />
          </div>
          <h1 className="text-2xl font-extrabold text-white mb-2 tracking-tight">Access Denied</h1>
          <p className="text-sm font-medium text-muted max-w-xs mx-auto">
            This area requires administrative privileges.
          </p>
        </div>
      </div>
    );
  }

  const tabs: { key: AdminTab; label: string; icon: typeof Users }[] = [
    { key: 'overview', label: 'Overview', icon: BarChart3 },
    { key: 'users', label: 'Users', icon: Users },
    { key: 'economy', label: 'Economy', icon: Coins },
    { key: 'bonus-codes', label: 'Bonus Codes', icon: Gift },
    { key: 'withdrawals', label: 'Withdraw', icon: Wallet },
    { key: 'swaps', label: 'Swaps', icon: Repeat },
    { key: 'tasks', label: 'Tasks', icon: Megaphone },
    { key: 'rewarded-popup', label: 'Visit & Earn', icon: MousePointerClick },
    { key: 'notifications', label: 'Notify', icon: Bell },
  ];

  return (
    <div className="space-y-5 pb-4">
      <div className="flex items-center gap-4">
        <button onClick={() => onNavigate('profile')} className="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center active:scale-95 transition-all text-white">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
            Admin Panel
            <Badge color="accent" size="sm">{adminRole}</Badge>
          </h1>
        </div>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide -mx-4 px-4">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => { haptic('light'); setTab(t.key); }}
              className={`px-4 py-2.5 rounded-full text-xs font-bold flex items-center gap-2 transition-all whitespace-nowrap border ${
                active ? 'bg-btn border-cardLine text-white ' : 'bg-white/5 border-white/10 text-muted hover:bg-white/10'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
        {tab === 'overview' && <OverviewTab />}
        {tab === 'users' && <AdminUsersPanel />}
        {tab === 'economy' && <EconomyTab />}
        {tab === 'bonus-codes' && <BonusCodesTab />}
        {tab === 'withdrawals' && <WithdrawalsTab />}
        {tab === 'swaps' && <SwapsTab />}
        {tab === 'tasks' && <AdminTasksTab adminRole={adminRole} />}
        {tab === 'rewarded-popup' && <RewardedPopupAdminTab />}
        {tab === 'notifications' && <NotificationsTab />}
      </motion.div>
    </div>
  );
}

// ─── Overview ───────────────────────────────────────────────────────────────

async function getPaidWithdrawalTotals() {
  const session = (await supabase.auth.getSession()).data.session;
  if (!session) throw new Error('Not authenticated');

  const response = await fetch(apiUrl('/api/admin/payout-totals'), {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  const data = await readApiResponse(response);
  if (!response.ok) throw new Error(apiErrorMessage(data, response, 'Could not load payout totals'));

  return {
    count: Number(data.total_payouts ?? 0),
    totalUsd: Number(data.total_payout_usd ?? 0),
    weeklyTotalUsd: Number(data.weekly_payout_usd ?? 0),
  };
}

function OverviewTab() {
  const [stats, setStats] = useState({ users: 0, totalFcx: 0, pendingWd: 0, totalPayouts: 0, totalPayoutUsd: 0, weeklyPayoutUsd: 0, activeCampaigns: 0, advertisers: 0, tasks: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const [usersRes, wdRes, cryptoWdRes, paidWdTotals, campRes, advRes, taskRes] = await Promise.all([
        supabase.from('profiles').select('wallet_balance, total_earned', { count: 'exact' }),
        supabase.from('withdrawal_requests').select('amount_fcx', { count: 'exact' }).eq('status', 'pending'),
        supabase.from('crypto_withdrawal_requests').select('id', { count: 'exact' }).in('status', ['pending', 'processing']),
        getPaidWithdrawalTotals(),
        supabase.from('campaigns').select('id', { count: 'exact' }).eq('status', 'active'),
        supabase.from('advertisers').select('id', { count: 'exact' }),
        supabase.from('sponsored_tasks').select('id', { count: 'exact' }).eq('status', 'active'),
      ]);
      const profiles = (usersRes.data as Profile[]) ?? [];
      const totalFcx = profiles.reduce((s, p) => s + (p.wallet_balance || 0), 0);
      setStats({
        users: usersRes.count ?? 0,
        totalFcx,
        pendingWd: (wdRes.count ?? 0) + (cryptoWdRes.count ?? 0),
        totalPayouts: paidWdTotals.count,
        totalPayoutUsd: paidWdTotals.totalUsd,
        weeklyPayoutUsd: paidWdTotals.weeklyTotalUsd,
        activeCampaigns: campRes.count ?? 0,
        advertisers: advRes.count ?? 0,
        tasks: taskRes.count ?? 0,
      });
      setLoading(false);
    })();
  }, []);

  if (loading) return <SkeletonList count={3} />;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <StatCard icon={<Users className="w-5 h-5" />} label="Total Users" value={stats.users.toString()} color="fcx" />
        <StatCard icon={<FCXCoin size={20} />} label="FCX Total" value={<FCXAmount amount={stats.totalFcx} size={18} />} color="accent" />
        <StatCard icon={<Wallet className="w-5 h-5" />} label="Pending WD" value={stats.pendingWd.toString()} color="warning" />
        <StatCard icon={<DollarSign className="w-5 h-5" />} label="Weekly ($) Payments" value={formatUSD(stats.weeklyPayoutUsd)} color="accent" />
        <StatCard icon={<CheckCircle className="w-5 h-5" />} label="Total Payouts" value={stats.totalPayouts.toString()} color="success" />
        <StatCard icon={<DollarSign className="w-5 h-5" />} label="Total ($) Payments" value={formatUSD(stats.totalPayoutUsd)} color="success" />
        <StatCard icon={<Building2 className="w-5 h-5" />} label="Advertisers" value={stats.advertisers.toString()} color="success" />
      </div>

      <GlassCard className="p-6">
        <h3 className="text-sm font-bold text-muted uppercase tracking-widest mb-4">Platform Health</h3>
        <div className="space-y-3">
          <div className="flex justify-between items-center bg-card rounded-xl p-3 border border-white/5">
            <span className="text-muted font-medium text-sm">FCX Circulation</span>
            <FCXAmount amount={stats.totalFcx} size={14} className="text-white font-bold" />
          </div>
          <div className="flex justify-between items-center bg-card rounded-xl p-3 border border-white/5">
            <span className="text-muted font-medium text-sm">Est. USD Value</span>
            <span className="text-brand-success font-bold">{formatUSD(stats.totalFcx * 0.001)}</span>
          </div>
          <div className="flex justify-between items-center bg-card rounded-xl p-3 border border-white/5">
            <span className="text-muted font-medium text-sm">Active Tasks</span>
            <span className="text-white font-bold">{stats.tasks}</span>
          </div>
          <div className="flex justify-between items-center bg-card rounded-xl p-3 border border-white/5">
            <span className="text-muted font-medium text-sm">Active Campaigns</span>
            <span className="text-white font-bold">{stats.activeCampaigns}</span>
          </div>
        </div>
      </GlassCard>
    </div>
  );
}

// ─── Users ───────────────────────────────────────────────────────────────────

function UsersTab() {
  const [users, setUsers] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Profile | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    let query = supabase.from('profiles').select('*').order('created_at', { ascending: false }).limit(50);
    if (search) {
      query = query.or(`username.ilike.%${search}%,first_name.ilike.%${search}%`);
    }
    const { data } = await query;
    setUsers((data as Profile[]) ?? []);
    setLoading(false);
  }, [search]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <div className="flex-1 relative">
          <Search className="w-5 h-5 text-muted absolute left-4 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or username…"
            className="w-full pl-12 pr-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white font-bold"
          />
        </div>
        <button onClick={load} className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center active:scale-95 text-white">
          <RefreshCw className="w-5 h-5" />
        </button>
      </div>

      {loading ? (
        <SkeletonList count={5} />
      ) : users.length === 0 ? (
        <EmptyState icon={<Users className="w-8 h-8" />} title="No Users Found" />
      ) : (
        <div className="space-y-3">
          {users.map((user) => (
            <GlassCard key={user.id} className="flex items-center gap-4 py-3 px-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-cardRaised text-lg font-bold text-white">
                {(user.first_name?.[0] || user.username?.[0] || '?').toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-base font-bold text-white truncate">{user.first_name || user.username || 'Unknown'}</p>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <FCXAmount amount={user.wallet_balance} size={12} className="text-xs font-bold text-muted" />
                  {user.is_banned && <Badge color="error" size="sm">Banned</Badge>}
                  <span className="text-xs text-muted">Lv.{user.mining_level}</span>
                </div>
              </div>
              <button
                onClick={() => { haptic('light'); setSelected(user); }}
                className="px-4 py-2 rounded-lg bg-white/10 text-xs font-bold text-white active:scale-95 hover:bg-white/20 transition-colors shrink-0"
              >
                Manage
              </button>
            </GlassCard>
          ))}
        </div>
      )}

      {selected && (
        <UserManageModal
          user={selected}
          onClose={() => setSelected(null)}
          onUpdated={(updated) => {
            setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
            setSelected(updated);
          }}
        />
      )}
    </div>
  );
}

function UserManageModal({
  user,
  onClose,
  onUpdated,
}: {
  user: Profile;
  onClose: () => void;
  onUpdated: (u: Profile) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [adjustDir, setAdjustDir] = useState<'add' | 'subtract'>('add');

  async function toggleBan() {
    setSaving(true);
    haptic('medium');
    const { error } = await supabase.rpc('admin_set_user_status', {
      p_user_id: user.id,
      p_suspended: !user.is_banned,
    });
    if (error) {
      showToast('error', 'Failed to update ban status');
    } else {
      const updated = { ...user, is_banned: !user.is_banned };
      onUpdated(updated);
      showToast(updated.is_banned ? 'error' : 'success', updated.is_banned ? 'User banned' : 'User unbanned');
      hapticNotify(updated.is_banned ? 'error' : 'success');
    }
    setSaving(false);
  }

  async function adjustBalance() {
    const amount = parseFloat(adjustAmount);
    if (!amount || amount <= 0) { showToast('error', 'Enter a valid amount'); return; }
    const reason = adjustNote.trim();
    if (!reason) { showToast('error', 'Enter an adjustment reason'); return; }
    setSaving(true);
    haptic('medium');
    const delta = adjustDir === 'add' ? amount : -amount;
    const { data, error } = await supabase.rpc('admin_adjust_user_balance', {
      p_user_id: user.id,
      p_amount: delta,
      p_reason: reason,
      p_balance_type: 'earned',
    });
    if (error) {
      showToast('error', error.message || 'Balance update failed');
    } else {
      const result = data as { balance_after: number; wallet_balance_after: number };
      const updated = {
        ...user,
        earned_balance: result.balance_after,
        wallet_balance: result.wallet_balance_after,
      };
      onUpdated(updated);
      setAdjustAmount('');
      setAdjustNote('');
      showToast('success', `Balance ${adjustDir === 'add' ? 'credited' : 'debited'}: ${formatFCX(amount)} FCX`);
      hapticNotify('success');
    }
    setSaving(false);
  }

  return (
    <Modal open onClose={onClose} title="Manage User">
      <div className="space-y-5 p-1">
        {/* Profile */}
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-cardRaised text-2xl font-bold text-white">
            {(user.first_name?.[0] || user.username?.[0] || '?').toUpperCase()}
          </div>
          <div>
            <p className="text-lg font-bold text-white">{user.first_name || user.username || 'Unknown'}</p>
            {user.username && <p className="text-sm text-muted">@{user.username}</p>}
            {user.is_banned && <Badge color="error" size="sm">Banned</Badge>}
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 gap-2">
          {[
            { label: 'Balance', value: <FCXAmount amount={user.wallet_balance} size={13} /> },
            { label: 'Total Earned', value: <FCXAmount amount={user.total_earned} size={13} /> },
            { label: 'Mining Level', value: `Lv. ${user.mining_level}` },
            { label: 'Referrals', value: user.referral_count.toString() },
            { label: 'Tasks Done', value: user.total_tasks_done.toString() },
            { label: 'Streak', value: `${user.streak_days}d` },
          ].map(({ label, value }) => (
            <div key={label} className="bg-card rounded-xl p-3 border border-white/5">
              <p className="text-xs text-muted font-medium">{label}</p>
              <p className="text-sm font-bold text-white mt-0.5">{value}</p>
            </div>
          ))}
        </div>

        {/* Balance Adjustment */}
        <div className="space-y-3">
          <p className="text-sm font-bold text-muted uppercase tracking-widest">Adjust Balance</p>
          <div className="flex gap-2">
            <button
              onClick={() => setAdjustDir('add')}
              className={`flex-1 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-all ${adjustDir === 'add' ? 'bg-brand-success/20 border-brand-success/35 text-brand-success' : 'bg-white/5 border-white/10 text-muted'}`}
            >
              <PlusCircle className="w-4 h-4" /> Credit
            </button>
            <button
              onClick={() => setAdjustDir('subtract')}
              className={`flex-1 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-all ${adjustDir === 'subtract' ? 'bg-brand-violet/20 border-violetLine text-brand-violet' : 'bg-white/5 border-white/10 text-muted'}`}
            >
              <MinusCircle className="w-4 h-4" /> Debit
            </button>
          </div>
          <input
            type="number"
            min="0"
            value={adjustAmount}
            onChange={(e) => setAdjustAmount(e.target.value)}
            placeholder="Amount (FCX)"
            className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white font-bold"
          />
          <input
            type="text"
            value={adjustNote}
            onChange={(e) => setAdjustNote(e.target.value)}
            placeholder="Note (optional)"
            className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white"
          />
          <button
            onClick={adjustBalance}
            disabled={saving || !adjustAmount}
            className="w-full py-3 rounded-xl bg-btn text-white font-bold text-sm disabled:opacity-50 active:scale-95 transition-all"
          >
            {saving ? 'Saving…' : `Apply ${adjustDir === 'add' ? 'Credit' : 'Debit'}`}
          </button>
        </div>

        {/* Ban */}
        <button
          onClick={toggleBan}
          disabled={saving}
          className={`w-full py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 border transition-all active:scale-95 disabled:opacity-50 ${
            user.is_banned
              ? 'bg-brand-success/10 border-brand-success/35 text-brand-success hover:bg-brand-success/20'
              : 'bg-brand-violet/10 border-violetLine/30 text-brand-violet hover:bg-brand-violet/20'
          }`}
        >
          <Ban className="w-4 h-4" />
          {user.is_banned ? 'Unban User' : 'Ban User'}
        </button>
      </div>
    </Modal>
  );
}

// ─── Economy ──────────────────────────────────────────────────────────────────

function EconomyTab() {
  const { refreshSettings } = useAuth();
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [draft, setDraft] = useState<PlatformSettings | null>(null);
  const [offerwallStatus, setOfferwallStatus] = useState<{
    enabled: boolean;
    credentialsConfigured: boolean;
    apiConfigured: boolean;
    callbackVerificationConfigured: boolean;
    databaseConfigured: boolean;
    integrationReady: boolean;
    providerRewardValue: number;
    userRewardShare: number;
    fcxUsdValue: number;
    callbackUrl: string;
    pendingReversals: number;
  } | null>(null);
  const [offerwallStatusError, setOfferwallStatusError] = useState<string | null>(null);
  const [withdrawalLevels, setWithdrawalLevels] = useState<Array<{
    level: number;
    minimum_withdrawal: number;
    maximum_withdrawal: number;
    cooldown_hours: number;
    withdrawals_before_upgrade: number;
    required_active_referrals: number;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [levelSaving, setLevelSaving] = useState(false);
  const [expanded, setExpanded] = useState<string | null>('rates');

  useEffect(() => {
    (async () => {
      try {
        const session = (await supabase.auth.getSession()).data.session;
        if (!session) throw new Error('Not authenticated');
        const [{ settings }, levelResp] = await Promise.all([
          fetch(apiUrl('/api/admin/settings'), {
            headers: { Authorization: `Bearer ${session.access_token}` },
          }).then(async (response) => {
            const data = await readApiResponse(response);
            if (!response.ok || !data.settings || typeof data.settings !== 'object') {
              throw new Error(apiErrorMessage(data, response, 'Could not load platform settings'));
            }
            return data as { settings: PlatformSettings };
          }),
          fetch(apiUrl('/api/admin/withdrawal-levels')),
        ]);
        setSettings(settings);
        setDraft(settings);

        if (levelResp.ok) {
          const levelData = await readApiResponse(levelResp);
          if (Array.isArray(levelData.levels)) {
            setWithdrawalLevels(levelData.levels as typeof withdrawalLevels);
          }
        }
      } catch (error) {
        showToast('error', 'Settings unavailable', error instanceof Error ? error.message : 'Could not load platform settings');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) throw new Error('Not authenticated');
      const response = await fetch(apiUrl('/api/offerwallme/admin-status'), {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const data = await readApiResponse(response);
      if (!response.ok) throw new Error(apiErrorMessage(data, response, 'Could not load Offerwall.me status'));
      if (active) setOfferwallStatus(data as typeof offerwallStatus);
    })().catch((error: unknown) => {
      if (active) setOfferwallStatusError(error instanceof Error ? error.message : 'Could not load Offerwall.me status');
    });
    return () => { active = false; };
  }, []);

  async function saveWithdrawalLevelsSection() {
    if (!withdrawalLevels.length) return;
    setLevelSaving(true);
    try {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) { showToast('error', 'Not authenticated'); return; }

      const response = await fetch(apiUrl('/api/admin/withdrawal-levels'), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(withdrawalLevels),
      });

      const data = await readApiResponse(response);
      if (!response.ok) {
        showToast('error', 'Withdrawal levels failed: ' + apiErrorMessage(data, response, 'The server could not save withdrawal levels'));
        return;
      }

      if (Array.isArray(data.levels)) {
        setWithdrawalLevels(data.levels as typeof withdrawalLevels);
      }

      showToast('success', 'Withdrawal levels updated');
      hapticNotify('success');
    } catch (err) {
      const message = err instanceof Error ? err.message.trim() : '';
      showToast('error', 'Withdrawal levels failed: ' + (message || 'Could not reach the API'));
    } finally {
      setLevelSaving(false);
    }
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    haptic('medium');

    try {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) { showToast('error', 'Not authenticated'); return; }

      const response = await fetch(apiUrl('/api/admin/settings'), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(draft),
      });

      const data = await readApiResponse(response);
      if (!response.ok) {
        showToast('error', 'Save failed: ' + apiErrorMessage(data, response, 'The server could not save the settings'));
        return;
      }

      if (!data.settings) {
        showToast('error', 'Save failed: ' + apiErrorMessage(data, response, 'The API returned no saved settings'));
        return;
      }

      setSettings(data.settings as PlatformSettings);
      setDraft(data.settings as PlatformSettings);
      await refreshSettings();
      showToast('success', 'Economy settings saved');
      hapticNotify('success');
    } catch (err) {
      const message = err instanceof Error ? err.message.trim() : '';
      showToast('error', 'Save failed: ' + (message || 'Could not reach the API'));
    } finally {
      setSaving(false);
    }
  }

  function field(
    key: keyof PlatformSettings,
    label: string,
    opts?: { step?: number; min?: number; max?: number; type?: 'toggle' | 'text' | 'url'; placeholder?: string; disabled?: boolean }
  ) {
    if (!draft) return null;
    const val = draft[key];
    if (opts?.type === 'toggle') {
      return (
        <div className="flex items-center justify-between py-2">
          <span className="text-sm font-medium text-white">{label}</span>
          <button
            type="button"
            disabled={opts.disabled}
            onClick={() => setDraft((d) => {
              if (!d) return d;
              if (key === 'bot_admin_mode' && d.bot_admin_mode) {
                return { ...d, bot_admin_mode: false, bot_test_mode: false };
              }
              return { ...d, [key]: !val };
            })}
            className={`w-12 h-6 rounded-full transition-all relative disabled:cursor-not-allowed disabled:opacity-40 ${val ? 'bg-btn' : 'bg-white/10'}`}
          >
            <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${val ? 'left-6' : 'left-0.5'}`} />
          </button>
        </div>
      );
    }
    if (opts?.type === 'text' || opts?.type === 'url') {
      return (
        <div className="space-y-1">
          <label className="text-xs font-bold text-muted">{label}</label>
          <input
            type={opts.type === 'url' ? 'url' : 'text'}
            value={(val as string) ?? ''}
            placeholder={opts.placeholder ?? ''}
            onChange={(e) => setDraft((d) => d ? { ...d, [key]: e.target.value } : d)}
            className="w-full px-4 py-2.5 rounded-xl bg-card border border-white/10 focus:border-cardLine outline-none text-white font-bold text-sm font-mono"
          />
        </div>
      );
    }
    return (
      <div className="space-y-1">
        <label className="text-xs font-bold text-muted">{label}</label>
        <input
          type="number"
          step={opts?.step ?? 0.001}
          min={opts?.min ?? 0}
          max={opts?.max}
          value={val as number}
          onChange={(e) => setDraft((d) => d ? { ...d, [key]: parseFloat(e.target.value) || 0 } : d)}
          className="w-full px-4 py-2.5 rounded-xl bg-card border border-white/10 focus:border-cardLine outline-none text-white font-bold text-sm"
        />
      </div>
    );
  }

  function Section({ id, title, icon: Icon, children }: { id: string; title: string; icon: React.ElementType; children: React.ReactNode }) {
    const open = expanded === id;
    return (
      <GlassCard className="overflow-hidden">
        <button
          className="w-full flex items-center justify-between p-4"
          onClick={() => { haptic('light'); setExpanded(open ? null : id); }}
        >
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-brand-violet/15 flex items-center justify-center">
              <Icon className="w-4 h-4 text-brand-violet" />
            </div>
            <span className="font-bold text-white">{title}</span>
          </div>
          {open ? <ChevronUp className="w-4 h-4 text-muted" /> : <ChevronDown className="w-4 h-4 text-muted" />}
        </button>
        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <div className="px-4 pb-4 space-y-3 border-t border-white/5 pt-3">
                {children}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </GlassCard>
    );
  }

  if (loading) return <SkeletonList count={4} />;
  if (!draft) return (
    <div className="text-center p-8 border border-white/10 rounded-2xl">
      <p className="text-muted font-bold">No settings found in <code>platform_settings</code> table.</p>
    </div>
  );

  return (
    <div className="space-y-3">
      <Section id="rates" title="Exchange Rates" icon={DollarSign}>
        {field('exchange_rate_fcx_usd', 'FCX → USD Rate', { step: 0.0001 })}
      </Section>

      <Section id="telegram-chat-pricing" title="Telegram Chat Campaigns" icon={Send}>
        <p className="text-xs leading-5 text-muted">
          Channel and Group campaigns share this pricing. Advertisers choose their CPC at or above the minimum. The platform charge is deducted from the CPC; targeted campaigns also pay the geography surcharge.
        </p>
        {field('telegram_chat_minimum_cpc_usd', 'Minimum advertiser CPC (USD)', { step: 0.00001, min: 0.005 })}
        {field('telegram_chat_platform_charge_usd', 'Platform charge / verified completion (USD)', { step: 0.00001, min: 0 })}
        {field('telegram_channel_geography_surcharge_usd', 'Geography Surcharge / Subscriber (USD)', { step: 0.00001, min: 0 })}
        <p className="text-xs text-muted">Participant reward = advertiser CPC − platform charge. Targeted campaign cost = advertiser CPC + geography surcharge.</p>
        {field('telegram_channel_default_retention_hours', 'Default Member Retention (hours)', { step: 1, min: 1 })}
        {field('minimum_campaign_budget_usd', 'Minimum Campaign Budget (USD)', { step: 0.00000001, min: 0.00000001 })}
        {field('telegram_channel_max_budget_usd', 'Maximum Campaign Budget (USD)', { step: 0.01, min: 0.01 })}
        {field('telegram_channel_min_participants', 'Minimum Participants', { step: 1, min: 1 })}
        {field('telegram_channel_max_participants', 'Maximum Participants', { step: 1, min: 1 })}
        {field('telegram_channel_min_retention_hours', 'Minimum Selected Retention (hours)', { step: 1, min: 1 })}
        {field('telegram_channel_max_retention_hours', 'Maximum Selected Retention (hours)', { step: 1, min: 1 })}
      </Section>

      <Section id="telegram-bot-admin-mode" title="Telegram Bot Administration" icon={Send}>
        <p className="text-xs leading-5 text-muted">
          Bot Admin Mode gives the verified primary Telegram administrator bot privileges. Test Mode separately routes campaign setup into isolated test records; it never creates live campaigns or changes balances.
        </p>
        {field('bot_admin_mode', 'Bot Admin Mode', { type: 'toggle' })}
        {field('bot_test_mode', 'Test Mode', {
          type: 'toggle',
          disabled: !draft.bot_admin_mode,
        })}
        <p className="text-xs text-muted">
          Bot Admin Mode: <strong className="text-white">{draft.bot_admin_mode ? 'ON' : 'OFF'}</strong>
          {' · '}
          Test Mode: <strong className="text-white">{draft.bot_test_mode ? 'ON' : 'OFF'}</strong>
        </p>
      </Section>

      <Section id="telegram-bot-pricing" title="Telegram Bot Campaigns" icon={Send}>
        <p className="text-xs leading-5 text-muted">
          Bot campaign pricing is independent from Channel and Group pricing. The platform charge must be less than the minimum CPC so each verified participant receives a positive reward.
        </p>
        {field('telegram_bot_minimum_cpc_usd', 'Minimum advertiser CPC (USD)', { step: 0.00001, min: 0.005 })}
        {field('telegram_bot_platform_charge_usd', 'Platform charge / verified completion (USD)', { step: 0.00001, min: 0 })}
      </Section>

      <Section id="cpx" title="CPX Research Surveys" icon={BarChart3}>
        {field('cpx_enabled', 'CPX Surveys Enabled', { type: 'toggle' })}
        {field('cpx_reward_share', 'User Reward Share', { step: 0.01, min: 0, max: 1 })}
        {field('cpx_min_reward', 'Minimum Reward (FCX)', { step: 0.01, min: 0 })}
        {field('cpx_max_reward', 'Maximum Reward (FCX, 0 = unlimited)', { step: 0.01, min: 0 })}
        {field('cpx_daily_reward_limit', 'Daily Reward Limit (FCX, 0 = unlimited)', { step: 0.01, min: 0 })}
        {field('cpx_cache_seconds', 'Survey Cache (seconds, max 120)', { step: 1, min: 0, max: 120 })}
        <p className="text-xs text-muted">CPX credentials and callback secrets remain server environment variables.</p>
      </Section>

      <Section id="offerwallme" title="Offerwall.me" icon={Gift}>
        {field('offerwallme_enabled', 'Offerwall.me Enabled', { type: 'toggle' })}
        {field('offerwallme_reward_share', 'User Reward Share', { step: 0.01, min: 0, max: 1 })}
        {field('offerwallme_reward_value', 'Provider Currency Units per USD', { step: 0.0001, min: 0.00000001 })}
        <p className="text-xs text-muted">
          FCX conversion uses the existing FCX → USD rate above. Provider rewards are converted from reward ÷ reward_value; publisher payout is not credited.
        </p>
        <div className="space-y-2 rounded-xl border border-white/5 bg-card p-3 text-xs">
          {offerwallStatusError ? (
            <p className="text-brand-violet">{offerwallStatusError}</p>
          ) : offerwallStatus ? (
            <>
              <p className="text-white">
                Integration: <span className={offerwallStatus.integrationReady ? 'text-brand-success' : 'text-muted'}>
                  {offerwallStatus.integrationReady ? 'Configured' : 'Needs configuration'}
                </span>
              </p>
              <p className="text-muted">
                Placement credentials: {offerwallStatus.credentialsConfigured ? 'configured' : 'missing'} ·
                API token: {offerwallStatus.apiConfigured ? 'configured' : 'missing'} ·
                Callback verification: {offerwallStatus.callbackVerificationConfigured ? 'ready' : 'missing'} ·
                Database: {offerwallStatus.databaseConfigured ? 'connected' : 'unavailable'}
              </p>
              <p className="text-muted">
                {offerwallStatus.pendingReversals} chargeback{offerwallStatus.pendingReversals === 1 ? '' : 's'} pending balance review
              </p>
              <p className="break-all text-muted">
                Callback URL: <code className="text-brand-cyan">{offerwallStatus.callbackUrl}</code>
              </p>
            </>
          ) : <p className="text-muted">Checking integration status…</p>}
        </div>
        <p className="text-xs text-muted">
          Public placement key and private placement secret are server-side Vercel variables; secret values are never shown here.
        </p>
      </Section>

      <Section id="mining" title="Mining" icon={Zap}>
        {field('mining_boost_enabled', 'Mining Boost Feature Enabled', { type: 'toggle' })}
        {field('mining_duration_hours', 'Mining Duration (hours)', { step: 1, min: 1 })}
        {field('base_mining_reward', 'Base Mining Reward (FCX)', { step: 1 })}
        {field('ad_boost_multiplier', 'Ad Boost Multiplier', { step: 0.1, min: 1 })}
        {field('max_mining_level', 'Max Mining Level', { step: 1, min: 1 })}
        {field('max_ads_per_session', 'Max Ads Per Session', { step: 1, min: 0 })}
      </Section>

      <Section id="bonuses" title="Bonuses & Referrals" icon={Gift}>
        {field('signup_bonus', 'Signup Bonus (FCX)', { step: 1 })}
        {field('daily_bonus_base', 'Daily Bonus Base (FCX)', { step: 1 })}
        {field('daily_bonus_max', 'Daily Bonus Max (FCX)', { step: 1 })}
        {field('referral_reward_referrer', 'Referrer Reward (FCX)', { step: 1 })}
        {field('referral_reward_referred', 'Referred Reward (FCX)', { step: 1 })}
        {field('referral_enabled', 'Referral Program Enabled', { type: 'toggle' })}
        {field('referral_reward_type', 'Reward Type', { type: 'text', placeholder: 'fixed or percentage' })}
        {field('referral_reward_amount', 'Reward Amount / Percent', { step: 0.1 })}
        {field('referral_qualification_requirement', 'Qualification Requirement', { type: 'text', placeholder: 'first_earning, full_mining_ads, or manual' })}
        {field('referral_max_reward', 'Maximum Reward Per Referral (FCX)', { step: 1 })}
        {field('referral_multi_level_enabled', 'Multi-Level Referrals Enabled', { type: 'toggle' })}
        {field('referral_level_2_reward', 'Level 2 Reward (FCX)', { step: 1 })}
      </Section>

      <Section id="weekly-leaderboard" title="Weekly Leaderboard League" icon={Trophy}>
        {field('weekly_leaderboard_enabled', 'Leaderboard Enabled', { type: 'toggle' })}
        {field('weekly_leaderboard_reward_pool', 'Weekly Reward Pool (FCX)', { step: 1 })}
        {field('weekly_leaderboard_first_reward', '1st Place Reward (FCX)', { step: 1 })}
        {field('weekly_leaderboard_second_reward', '2nd Place Reward (FCX)', { step: 1 })}
        {field('weekly_leaderboard_third_reward', '3rd Place Reward (FCX)', { step: 1 })}
        {field('weekly_leaderboard_4_10_reward', '4th-10th Reward (FCX)', { step: 1 })}
        {field('weekly_leaderboard_participation_reward', 'Participation Reward (FCX)', { step: 1 })}
        <p className="text-xs text-muted">Rewards are configured here for the weekly settlement flow and are paid from Promotional Balance.</p>
      </Section>

      <Section id="withdrawals" title="Withdrawals" icon={Wallet}>
        {field('min_swap_fcx', 'Min Swap (FCX)', { step: 100 })}
        {field('withdrawal_fee_percent', 'Withdrawal Fee (%)', { step: 0.1, min: 0, max: 100 })}
      </Section>

      <Section id="withdrawal-levels" title="Withdrawal Levels" icon={TrendingUp}>
        {withdrawalLevels.length === 0 ? (
          <p className="text-sm text-muted">No withdrawal level settings loaded.</p>
        ) : (
          <div className="space-y-3">
            {withdrawalLevels.map((level) => (
              <div key={level.level} className="rounded-xl border border-white/10 bg-card p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-bold text-white">Lv.{level.level}</span>
                  <span className="text-[10px] uppercase tracking-[0.18em] text-muted">Eligible after {level.withdrawals_before_upgrade} successful withdrawals</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted">Minimum withdrawal</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={level.minimum_withdrawal}
                      onChange={(e) => setWithdrawalLevels((prev) => prev.map((row) => row.level === level.level ? { ...row, minimum_withdrawal: Number(e.target.value) || 0 } : row))}
                      className="w-full px-3 py-2 rounded-xl bg-card border border-white/10 text-white font-bold text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted">Required active referrals</label>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      value={level.required_active_referrals}
                      onChange={(e) => setWithdrawalLevels((prev) => prev.map((row) => row.level === level.level ? { ...row, required_active_referrals: Number(e.target.value) || 0 } : row))}
                      className="w-full px-3 py-2 rounded-xl bg-card border border-white/10 text-white font-bold text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted">Maximum withdrawal</label>
                    <input
                      type="number"
                      step="0.01"
                      min={level.minimum_withdrawal}
                      value={level.maximum_withdrawal}
                      onChange={(e) => setWithdrawalLevels((prev) => prev.map((row) => row.level === level.level ? { ...row, maximum_withdrawal: Number(e.target.value) || row.minimum_withdrawal } : row))}
                      className="w-full px-3 py-2 rounded-xl bg-card border border-white/10 text-white font-bold text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted">Successful withdrawals before upgrade</label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={level.withdrawals_before_upgrade}
                      disabled={level.level === 5}
                      onChange={(e) => setWithdrawalLevels((prev) => prev.map((row) => row.level === level.level ? { ...row, withdrawals_before_upgrade: Number(e.target.value) || 1 } : row))}
                      className="w-full px-3 py-2 rounded-xl bg-card border border-white/10 text-white font-bold text-sm disabled:opacity-50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted">Cooldown (hours)</label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={level.cooldown_hours}
                      onChange={(e) => setWithdrawalLevels((prev) => prev.map((row) => row.level === level.level ? { ...row, cooldown_hours: Number(e.target.value) || 24 } : row))}
                      className="w-full px-3 py-2 rounded-xl bg-card border border-white/10 text-white font-bold text-sm"
                    />
                  </div>
                </div>
              </div>
            ))}
            <button
              onClick={saveWithdrawalLevelsSection}
              disabled={levelSaving}
              className="w-full rounded-2xl bg-btn py-3 text-sm font-bold text-white disabled:opacity-50"
            >
              {levelSaving ? 'Saving Levels…' : 'Save Withdrawal Levels'}
            </button>
          </div>
        )}
      </Section>

      <Section id="ads" title="Ad Networks" icon={Star}>
        {field('adsgram_enabled', 'Adsgram Enabled', { type: 'toggle' })}
        {field('adsgram_block_id', 'Adsgram Block ID', { type: 'text', placeholder: 'e.g. 1234' })}
        {field('adsgram_task_block_id', 'Adsgram Task Block ID', { type: 'text', placeholder: 'task-123' })}
        <p className="text-xs text-muted">Telegram Tasks use a separate Adsgram Task block ID in the format task-123. This does not change the mining Adsgram block above.</p>
        {field('monetag_enabled', 'Monetag Enabled', { type: 'toggle' })}
        {field('monetag_zone_id', 'Monetag Zone ID', { type: 'text', placeholder: 'e.g. 9876543' })}
        {field('daily_monetag_task_sub_zone_id', 'Monetag Sponsored Task Sub-zone ID', { type: 'text', placeholder: 'Configured Monetag sub-zone ID, or leave empty if none' })}
      </Section>

      <Section id="daily-missions" title="Daily Missions" icon={Gift}>
        {field('daily_missions_enabled', 'Daily Missions Enabled', { type: 'toggle' })}
        <p className="text-xs leading-5 text-muted">
          Missions and payouts default to disabled. Daily missions reset at 00:00 UTC; channel follow and the default referral milestone are lifetime-only.
          The Mining Boost amount is a separate daily mission bonus on top of the existing boost settlement.
        </p>
        {field('daily_channel_visit_enabled', 'Channel Visit Mission Enabled', { type: 'toggle' })}
        {field('daily_channel_visit_url', 'Visit Task URL', { type: 'url', placeholder: 'https://t.me/FaucetX_officials/123' })}
        {field('daily_channel_visit_reward', 'Visit Task Reward (FCX)', { step: 0.1, min: 0 })}
        {field('daily_channel_visit_duration_seconds', 'Visit Countdown (seconds)', { step: 1, min: 5, max: 300 })}
        <p className="text-xs leading-5 text-muted">
          The visit task uses server elapsed time (15 seconds by default) and resets daily at 00:00 UTC. Elapsed time cannot prove the user actually viewed or reacted to the Telegram post.
        </p>
        {field('daily_follow_enabled', 'Telegram Channel Follow Enabled', { type: 'toggle' })}
        {field('daily_follow_chat_id', 'Channel Chat ID / Username', { type: 'text', placeholder: '@FaucetX_officials or numeric chat ID' })}
        {field('daily_follow_signup_window_days', 'New User Eligibility Window (days)', { step: 1, min: 1, max: 30 })}
        {field('daily_follow_reward', 'Channel Follow Reward (FCX)', { step: 0.1, min: 0 })}
        {field('daily_reaction_enabled', 'Channel Reaction Enabled', { type: 'toggle' })}
        {field('daily_reaction_chat_id', 'Reaction Channel Numeric ID', { type: 'text', placeholder: '-1001234567890' })}
        {field('daily_reaction_post_id', 'Target Channel Post ID', { type: 'text', placeholder: 'Numeric Telegram message ID' })}
        {field('daily_reaction_post_url', 'Target Channel Post URL', { type: 'url', placeholder: 'https://t.me/FaucetX_officials/123' })}
        {field('daily_reaction_required_emoji', 'Required Telegram Reaction', { type: 'text', placeholder: '👍' })}
        {field('daily_reaction_reward', 'Channel Reaction Reward (FCX)', { step: 0.1, min: 0 })}
        {field('daily_reaction_webhook_ready', 'Reaction Webhook Configured', { type: 'toggle' })}
        <p className="text-xs leading-5 text-muted">
          Use the official channel numeric ID, matching post URL/message ID, and exact required emoji. Mark the webhook configured only after preserving its current URL and secret and explicitly adding message_reaction to its allowed updates. This toggle does not change the Telegram webhook.
        </p>
        {field('daily_mining_boost_enabled', 'Mining Boost Mission Enabled', { type: 'toggle' })}
        {field('daily_mining_boost_reward', 'Mining Boost Mission Reward (FCX)', { step: 0.1, min: 0 })}
        <p className="text-xs leading-5 text-muted">
          This reward is separate from the Mining Boost multiplier reward. It requires both the Daily Task and Mining Boost feature to be enabled, and a provider-verified Adsgram → Monetag pair.
        </p>
        {field('daily_adsgram_task_enabled', 'Adsgram Sponsored Mission Enabled', { type: 'toggle' })}
        {field('daily_adsgram_task_reward', 'Adsgram Mission Reward (FCX)', { step: 0.1, min: 0 })}
        {field('daily_adsgram_task_daily_limit', 'Adsgram Task Completions per Day', { step: 1, min: 1, max: 10 })}
        <p className="text-xs leading-5 text-muted">
          Set the daily completion target (for example, 5). Each session is counted only after the Adsgram server callback; the combined reward becomes claimable when the target is reached. The limit is enforced server-side.
        </p>
        {field('daily_monetag_task_enabled', 'Monetag Rewarded Popup Daily Task Enabled', { type: 'toggle' })}
        {field('daily_monetag_task_reward', 'Monetag Rewarded Popup Reward (FCX)', { step: 0.1, min: 0 })}
        {field('daily_monetag_task_daily_limit', 'Monetag Sponsored Task Completions per Day', { step: 1, min: 1, max: 10 })}
        <p className="text-xs leading-5 text-muted">
          Monetag uses its own enable switch, reward, and daily limit. It does not depend on Adsgram Sponsored Mission or the Mining Boost feature. Configure a reward above zero, Monetag zone and SDK URL, and the expected Popup sub-zone. A valued server postback is required before claiming; completed claims have a three-minute cooldown.
        </p>
        {field('daily_referral_enabled', 'Referral Milestone Enabled', { type: 'toggle' })}
        {field('daily_referral_reward', 'Two-Referral Milestone Reward (FCX)', { step: 0.1, min: 0 })}
        {field('daily_referral_repeat', 'Repeat Referral Milestone Daily', { type: 'toggle' })}
      </Section>

      <Section id="platform" title="Platform" icon={AlertTriangle}>
        {field('telegram_mini_app_url', 'Telegram Mini App URL', { type: 'url', placeholder: 'https://your-app.example.com' })}
        {field('platform_fee_percent', 'Platform Fee (%)', { step: 0.1, min: 0, max: 100 })}
        {field('min_deposit_usd', 'Min Deposit (USD)', { step: 1 })}
        {field('nowpayments_enabled', 'NOWPayments Enabled', { type: 'toggle' })}
        <p className="text-xs leading-5 text-muted">
          Enable only after NOWPAYMENTS_API_KEY and NOWPAYMENTS_IPN_SECRET are configured in the production API environment. These credentials are never displayed in Admin Settings.
        </p>
        {field('maintenance_mode', 'Maintenance Mode', { type: 'toggle' })}
        {field('earning_ads_maintenance_mode', 'Earnings & Ads Maintenance Mode', { type: 'toggle' })}
        {field('advertising_enabled', 'Advertising Page Enabled', { type: 'toggle' })}
      </Section>

      <Section id="bot-deposit-methods" title="Bot Deposit Methods" icon={Coins}>
        <p className="text-xs leading-5 text-muted">
          Crypto settings apply only to deposits started in the Telegram Bot Wallet. The existing Mini App deposit minimum is unchanged. Crypto also requires the platform NOWPayments integration to be enabled and configured.
        </p>
        {field('bot_crypto_enabled', 'Crypto Deposits Enabled', { type: 'toggle' })}
        {field('bot_crypto_min_deposit_usd', 'Crypto Minimum (USD)', { step: 0.01, min: 0.01 })}
        {field('bot_crypto_max_deposit_usd', 'Crypto Maximum (USD)', { step: 0.01, min: 0.01 })}
        <p className="text-xs leading-5 text-muted">
          FaucetPay is settled only after server-side verification with FaucetPay. Pricing uses USDT as a USD equivalent (1 USDT ≈ 1 USD); confirm that pricing basis with your approved FaucetPay merchant account before enabling deposits.
        </p>
        {field('faucetpay_enabled', 'FaucetPay Deposits Enabled', { type: 'toggle' })}
        {field('faucetpay_merchant_username', 'FaucetPay Merchant Username', { type: 'text', placeholder: 'Approved merchant username' })}
        {field('bot_faucetpay_min_deposit_usd', 'FaucetPay Minimum (USD)', { step: 0.01, min: 0.01 })}
        {field('bot_faucetpay_max_deposit_usd', 'FaucetPay Maximum (USD)', { step: 0.01, min: 0.01 })}
        {field('faucetpay_pricing_currency', 'FaucetPay Pricing Currency', { type: 'text', placeholder: 'USDT' })}
        <p className="text-xs leading-5 text-muted">
          Configuration status: {draft.faucetpay_configuration_ready ? 'Ready' : 'Not ready'}.
          {' '}Callback URL: {draft.faucetpay_callback_url || 'Set PUBLIC_API_URL in the API environment to display this URL.'}
          {' '}The merchant username environment variable overrides this setting.
        </p>
        <p className="text-xs leading-5 text-muted">
          Telegram Stars use Telegram-native XTR checkout. Set and verify the conversion rate before enabling; changing it affects only invoices not yet created.
        </p>
        {field('telegram_stars_enabled', 'Telegram Stars Deposits Enabled', { type: 'toggle' })}
        {field('telegram_stars_per_usd', 'Telegram Stars per USD', { step: 0.0001, min: 0.0001, max: 1000000 })}
        {field('bot_telegram_stars_min_deposit_usd', 'Telegram Stars Minimum (USD)', { step: 0.01, min: 0.01 })}
        {field('bot_telegram_stars_max_deposit_usd', 'Telegram Stars Maximum (USD)', { step: 0.01, min: 0.01 })}
        <p className="text-xs leading-5 text-muted">
          TON Connect supports separate Mainnet USDT Jetton and native TON deposits. Both assets default to disabled.
        </p>
        {field('ton_connect_enabled', 'TON Connect Deposits Enabled', { type: 'toggle' })}
        {field('ton_usdt_enabled', 'USDT on TON Enabled', { type: 'toggle' })}
        {field('ton_native_enabled', 'Native TON Enabled', { type: 'toggle' })}
        {field('ton_connect_treasury_address', 'TON Mainnet Treasury Wallet', { type: 'text', placeholder: 'Configure the FaucetX treasury wallet' })}
        <div className="space-y-1">
          <label className="text-xs font-bold text-muted">Official USDT Jetton Master (read-only)</label>
          <div className="break-all rounded-xl border border-white/10 bg-card px-4 py-2.5 font-mono text-xs font-bold text-white">
            {draft.ton_connect_usdt_jetton_master ?? 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'}
          </div>
        </div>
        {field('ton_connect_usdt_usd_rate', 'USDT Accounting Rate (USD per USDT)', { step: 0.0001, min: 0.00000001, max: 10 })}
        {field('ton_connect_min_deposit_usd', 'TON Connect Minimum Deposit (USD)', { step: 0.01, min: 0.01 })}
        {field('ton_connect_max_deposit_usd', 'TON Connect Maximum Deposit (USD)', { step: 0.01, min: 0.01 })}
        {field('ton_connect_pending_expiry_minutes', 'Pending Order Expiry (minutes)', { step: 1, min: 15, max: 10080 })}
        {field('ton_connect_quote_validity_minutes', 'Payment Quote Validity (minutes)', { step: 1, min: 1, max: 30 })}
        <p className="text-xs leading-5 text-muted">
          Configuration: {draft.ton_connect_configuration_ready ? 'Ready' : 'Not ready'}.
          {' '}TON/USD price comes from CoinGecko with CoinPaprika fallback. Blockchain monitoring: {draft.ton_connect_monitoring_status ?? 'not configured'}.
          {' '}Raw Mainnet transaction monitoring and Jetton wallet resolution use the server-only TONCENTER_API_KEY. Credentials are not stored in these settings.
        </p>
        <p className="text-xs leading-5 text-muted">
          Keep both asset switches disabled until the treasury, official Jetton master, price APIs, verification providers, and production payment tests are confirmed. Network fees are paid separately by the wallet.
        </p>
      </Section>

      <button
        onClick={save}
        disabled={saving}
        className="w-full py-4 rounded-2xl bg-btn text-white font-bold text-base flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition-all "
      >
        <Save className="w-5 h-5" />
        {saving ? 'Saving…' : 'Save Economy Settings'}
      </button>
    </div>
  );
}

// ─── Withdrawals ──────────────────────────────────────────────────────────────

interface WithdrawalWithUser extends AdminWithdrawal {
  profiles?: { first_name: string | null; username: string | null } | null;
}

function WithdrawalsTab() {
  const [items, setItems] = useState<WithdrawalWithUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'pending' | 'completed' | 'rejected' | 'all'>('pending');
  const [selected, setSelected] = useState<WithdrawalWithUser | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<WithdrawalWithUser | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) throw new Error('Not authenticated');
      const response = await fetch(apiUrl(`/api/admin/withdrawals?status=${filter}`), {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const data = await readApiResponse(response);
      if (!response.ok) throw new Error(apiErrorMessage(data, response, 'Could not load withdrawals'));
      if (!Array.isArray(data.withdrawals)) throw new Error('Invalid withdrawals response');
      setItems(data.withdrawals as WithdrawalWithUser[]);
    } catch (err) {
      setItems([]);
      setError(err instanceof Error ? err.message : 'Could not load withdrawals');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const filters: typeof filter[] = ['pending', 'completed', 'rejected', 'all'];

  const reject = async (wd: WithdrawalWithUser, adminNote: string) => {
    setProcessingId(wd.id);
    haptic('medium');
    try {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) {
        showToast('error', 'Not authenticated');
        return;
      }
      const response = await fetch(apiUrl(`/api/admin/withdrawals/${wd.id}`), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ record_type: wd.record_type, status: 'rejected', admin_note: adminNote || null }),
      });
      const data = await readApiResponse(response);
      if (!response.ok) {
        showToast(
          response.status === 409 ? 'warning' : 'error',
          response.status === 409 ? 'Withdrawal already processed' : 'Rejection failed',
          apiErrorMessage(data, response, 'The server could not reject this withdrawal'),
        );
        if (response.status === 409) setRejecting(null);
        await load();
        return;
      }
      const inAppSent = data.notification_sent === true;
      const telegramSent = data.telegram_sent === true;
      if (inAppSent && telegramSent) {
        showToast('success', 'Withdrawal rejected', 'The message was sent in-app and through the Telegram bot.');
        hapticNotify('success');
      } else {
        showToast(
          'warning',
          'Withdrawal rejected',
          `Message delivery: in-app ${inAppSent ? 'sent' : 'failed'}; Telegram ${telegramSent ? 'sent' : 'failed'}.`,
        );
        hapticNotify('warning');
      }
      setRejecting(null);
      await load();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Rejection failed');
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2 overflow-x-auto scrollbar-hide">
        {filters.map((f) => (
          <button
            key={f}
            onClick={() => { haptic('light'); setFilter(f); }}
            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border transition-all capitalize ${
              filter === f ? 'bg-btn border-cardLine text-white' : 'bg-white/5 border-white/10 text-muted'
            }`}
          >
            {f}
          </button>
        ))}
        <button onClick={load} className="ml-auto px-3 py-1.5 rounded-full bg-white/5 border border-white/10 flex items-center gap-1 text-muted">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {loading ? <SkeletonList count={4} /> : error ? (
        <div role="alert">
          <GlassCard className="p-5 border-violetLine/30">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-brand-violet shrink-0" />
              <div className="flex-1">
                <p className="font-bold text-white">Could not load withdrawals</p>
                <p className="text-sm text-muted mt-1">{error}</p>
                <button onClick={load} className="mt-3 text-sm font-bold text-brand-violet">Try again</button>
              </div>
            </div>
          </GlassCard>
        </div>
      ) : items.length === 0 ? (
        <EmptyState icon={<Wallet className="w-8 h-8" />} title={`No ${filter} withdrawals`} />
      ) : (
        <div className="space-y-3">
          {items.map((wd) => (
            <GlassCard key={wd.id} className="p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-bold text-white text-sm">
                    {wd.profiles?.first_name || wd.profiles?.username || 'User'}
                  </p>
                  <p className="text-xs text-muted mt-0.5">
                    {wd.record_type === 'crypto' ? 'Crypto withdrawal' : 'FCX withdrawal'} · {new Date(wd.created_at).toLocaleString()} ({timeAgo(wd.created_at)})
                  </p>
                </div>
                <WithdrawalStatusBadge status={wd.status} />
              </div>
              <div className="flex items-center justify-between bg-card rounded-xl p-3 border border-white/5">
                <div>
                  <p className="text-xs text-muted">Amount</p>
                  {wd.record_type === 'crypto' ? (
                    <p className="font-bold text-white">
                      {Number(wd.amount ?? 0).toLocaleString('en-US', { maximumFractionDigits: 8 })} {wd.currency}
                    </p>
                  ) : (
                    <>
                      <p className="font-bold text-white">{formatFCX(wd.amount_fcx ?? 0)} FCX</p>
                      <p className="text-xs text-brand-success">{formatUSD(wd.amount_usd ?? 0)}</p>
                    </>
                  )}
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted">{wd.record_type === 'crypto' ? 'Network' : 'Currency'}</p>
                  <p className="font-bold text-white">{wd.record_type === 'crypto' ? wd.network?.toUpperCase() : wd.currency}</p>
                </div>
              </div>
              <div className="bg-card rounded-xl p-3 border border-white/5">
                <div className="flex items-center justify-between gap-3 mb-1">
                  <p className="text-xs text-muted">Wallet address</p>
                  <CopyAddressButton address={wd.wallet_address} />
                </div>
                <p className="text-xs font-mono text-white break-all">{wd.wallet_address}</p>
              </div>
              {wd.status === 'pending' && (
                <div className="flex gap-2">
                  <button
                    onClick={() => { haptic('medium'); setSelected(wd); }}
                    disabled={processingId === wd.id}
                    className="flex-1 py-2.5 rounded-xl bg-brand-success/10 border border-brand-success/35 text-brand-success font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                  >
                    <CheckCircle className="w-4 h-4" /> Approve
                  </button>
                  <button
                    onClick={() => { haptic('medium'); setRejecting(wd); }}
                    disabled={processingId === wd.id}
                    className="flex-1 py-2.5 rounded-xl bg-brand-violet/10 border border-violetLine/30 text-brand-violet font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                  >
                    <XCircle className="w-4 h-4" /> Reject
                  </button>
                </div>
              )}
            </GlassCard>
          ))}
        </div>
      )}

      {selected && (
        <ApproveWithdrawalModal
          wd={selected}
          onClose={() => setSelected(null)}
          onDone={() => { setSelected(null); load(); }}
          onStale={() => { setSelected(null); load(); }}
        />
      )}
      {rejecting && (
        <RejectWithdrawalModal
          wd={rejecting}
          saving={processingId === rejecting.id}
          onClose={() => setRejecting(null)}
          onReject={reject}
        />
      )}
    </div>
  );
}

function WithdrawalStatusBadge({ status }: { status: AdminWithdrawal['status'] }) {
  const map: Record<string, { color: 'warning' | 'success' | 'error' | 'neutral' | 'accent'; label: string }> = {
    pending: { color: 'warning', label: 'Pending' },
    processing: { color: 'accent', label: 'Processing' },
    paid: { color: 'success', label: 'Completed / Paid' },
    rejected: { color: 'error', label: 'Rejected' },
    cancelled: { color: 'neutral', label: 'Cancelled' },
  };
  const { color, label } = map[status] ?? { color: 'info', label: status };
  return <Badge color={color} size="sm">{label}</Badge>;
}

function RejectWithdrawalModal({
  wd,
  saving,
  onClose,
  onReject,
}: {
  wd: WithdrawalWithUser;
  saving: boolean;
  onClose: () => void;
  onReject: (wd: WithdrawalWithUser, message: string) => Promise<void>;
}) {
  const [message, setMessage] = useState('');

  return (
    <Modal open onClose={onClose} title="Reject Withdrawal">
      <div className="space-y-4 p-1">
        <div className="bg-card rounded-xl p-4 border border-white/5 space-y-2">
          <div className="flex justify-between">
            <span className="text-muted text-sm">User</span>
            <span className="text-white font-bold text-sm">{wd.profiles?.first_name || wd.profiles?.username || 'Unknown'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted text-sm">Amount</span>
            <span className="text-white font-bold text-sm">
              {wd.record_type === 'crypto'
                ? `${Number(wd.amount ?? 0).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${wd.currency}`
                : `${formatFCX(wd.amount_fcx ?? 0)} FCX (${formatUSD(wd.amount_usd ?? 0)})`}
            </span>
          </div>
        </div>
        <label className="block">
          <span className="block text-xs font-bold uppercase tracking-wider text-muted mb-2">Message to user (optional)</span>
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            maxLength={1000}
            rows={4}
            placeholder="Explain why this withdrawal was rejected"
            className="w-full resize-y px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm placeholder:text-muted"
          />
          <span className="block mt-1 text-right text-xs text-muted">{message.length}/1000</span>
        </label>
        <button
          onClick={() => onReject(wd, message.trim())}
          disabled={saving}
          className="w-full py-3.5 rounded-xl bg-brand-violet/15 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition-all"
        >
          <XCircle className="w-5 h-5" />
          {saving ? 'Processing…' : 'Confirm Rejection'}
        </button>
      </div>
    </Modal>
  );
}

async function copyAddress(address: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(address);
      return true;
    }
  } catch {
    // Fall through to the older document command where clipboard permissions
    // are unavailable in an embedded preview or older browser.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = address;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}

function CopyAddressButton({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const didCopy = await copyAddress(address);
    setCopied(didCopy);
    showToast(
      didCopy ? 'success' : 'error',
      didCopy ? 'Wallet address copied' : 'Copy unavailable',
      didCopy ? undefined : 'Select the full address manually to copy it.',
    );
    if (didCopy) window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? 'Wallet address copied' : 'Copy wallet address'}
      title={copied ? 'Copied' : 'Copy wallet address'}
      className="shrink-0 inline-flex items-center gap-1 text-xs font-bold text-brand-violet hover:text-brand-violet"
    >
      <Copy className="w-3.5 h-3.5" />
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function ApproveWithdrawalModal({
  wd,
  onClose,
  onDone,
  onStale,
}: {
  wd: WithdrawalWithUser;
  onClose: () => void;
  onDone: () => void;
  onStale: () => void;
}) {
  const [txHash, setTxHash] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  async function approve() {
    setSaving(true);
    haptic('medium');
    try {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) {
        showToast('error', 'Not authenticated');
        return;
      }

      const response = await fetch(apiUrl(`/api/admin/withdrawals/${wd.id}`), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          record_type: wd.record_type,
          status: 'paid',
          tx_hash: txHash || null,
          admin_note: note || null,
        }),
      });
      const data = await readApiResponse(response);
      if (!response.ok) {
        if (response.status === 409) {
          showToast('warning', 'Withdrawal already processed', String(data.error ?? 'The list was refreshed'));
          onStale();
        } else {
          showToast('error', 'Approval failed', apiErrorMessage(data, response, 'The server could not approve this withdrawal'));
        }
        return;
    }

      const channelSent = data.notification_sent === true;
      const telegramSent = data.telegram_sent === true;
      if (channelSent && telegramSent) {
        showToast('success', 'Withdrawal marked as paid', 'The approval message was sent to the payment channel and user through Telegram.');
        hapticNotify('success');
      } else {
        showToast(
          'warning',
          'Withdrawal marked as paid',
          `Message delivery: payment channel ${channelSent ? 'sent' : 'failed'}; user Telegram ${telegramSent ? 'sent' : 'failed'}.`,
        );
        hapticNotify('warning');
      }
      onDone();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Approve Withdrawal">
      <div className="space-y-4 p-1">
        <div className="bg-card rounded-xl p-4 border border-white/5 space-y-2">
          <div className="flex justify-between">
            <span className="text-muted text-sm">User</span>
            <span className="text-white font-bold text-sm">{wd.profiles?.first_name || wd.profiles?.username || 'Unknown'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted text-sm">Amount</span>
            <span className="text-white font-bold text-sm">
              {wd.record_type === 'crypto'
                ? `${Number(wd.amount ?? 0).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${wd.currency}`
                : `${formatFCX(wd.amount_fcx ?? 0)} FCX (${formatUSD(wd.amount_usd ?? 0)})`}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted text-sm">{wd.record_type === 'crypto' ? 'Network' : 'Currency'}</span>
            <span className="text-white font-bold text-sm">{wd.record_type === 'crypto' ? wd.network?.toUpperCase() : wd.currency}</span>
          </div>
        </div>
        <div className="bg-card rounded-xl p-3 border border-white/5">
          <div className="flex items-center justify-between gap-3 mb-1">
            <p className="text-xs text-muted">Wallet Address</p>
            <CopyAddressButton address={wd.wallet_address} />
          </div>
          <p className="text-xs font-mono text-white break-all">{wd.wallet_address}</p>
        </div>
        <input
          type="text"
          value={txHash}
          onChange={(e) => setTxHash(e.target.value)}
          placeholder="Full transaction URL (optional)"
          className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white font-mono text-sm"
        />
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Admin note (optional)"
          className="w-full px-4 py-3 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm"
        />
        <button
          onClick={approve}
          disabled={saving}
          className="w-full py-3.5 rounded-xl bg-brand-success/15 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition-all"
        >
          <CheckCircle className="w-5 h-5" />
          {saving ? 'Processing…' : 'Confirm Payment'}
        </button>
      </div>
    </Modal>
  );
}

// ─── Tasks ────────────────────────────────────────────────────────────────────

interface AdminChannelCampaignInfo {
  campaign_type: 'channel' | 'group' | 'bot';
  funding_source: 'advertiser' | 'platform_sponsored';
  created_by_admin_user_id?: string | null;
  budget_usd: number;
  reserved_budget_usd: number;
  spent_usd: number;
  released_usd: number;
  retention_hours: number;
  retention_required?: boolean;
  channel_url: string;
  channel_chat_id: string | null;
  rejection_reason: string | null;
  bot_access_verified_at: string | null;
  pricing_snapshot: Record<string, unknown> | null;
  bot_integration_id?: string | null;
  verification_method?: string | null;
  bot_telegram_id?: number | null;
  bot_username?: string | null;
  bot_objective?: string | null;
  bot_action_description?: string | null;
  affiliate_tracking_status?: string | null;
  integration_status?: string | null;
  integration_last_tested_at?: string | null;
  participants: Array<{
    id: string;
    user_id: string;
    status: TaskSession['status'];
    membership_verified_at: string | null;
    retention_deadline: string | null;
    retention_last_checked_at: string | null;
    rewarded_at: string | null;
    created_at: string;
    code_verified?: boolean;
    callback_verified?: boolean;
    callback_event_type?: string | null;
    expires_at?: string | null;
    code_attempts?: number;
    profiles?: { first_name: string | null; username: string | null } | null;
  }>;
}

type AdminPostAdDetails = {
  campaign: {
    campaign_id: string;
    original_post_url: string;
    post_image_url: string | null;
    budget_usd: number;
    spent_usd: number;
    refunded_usd: number;
    reward_fcx: number;
    view_seconds: number;
    duration_days: number;
    max_views: number;
    completed_views: number;
    ends_at: string | null;
  };
  claim_count: number;
  claims: Array<{
    user_id: string;
    reward_fcx: number;
    settlement_reference: string;
    settled_at: string;
  }>;
};

function AdminPostAdDetailsCard({ details }: { details: AdminPostAdDetails }) {
  const campaign = details.campaign;
  return (
    <div className="space-y-3 rounded-xl border border-brand-violet/20 bg-brand-violet/5 p-3">
      <div className="grid grid-cols-2 gap-2 text-xs">
        <p className="text-muted">Post Ad budget <span className="font-bold text-white">{formatUSD(campaign.budget_usd)}</span></p>
        <p className="text-muted">Spent <span className="font-bold text-white">{formatUSD(campaign.spent_usd)}</span></p>
        <p className="text-muted">Refunded <span className="font-bold text-white">{formatUSD(campaign.refunded_usd)}</span></p>
        <p className="text-muted">View reward <span className="font-bold text-white">{formatFCX(campaign.reward_fcx)} FCX</span></p>
        <p className="text-muted">Views <span className="font-bold text-white">{campaign.completed_views}/{campaign.max_views}</span></p>
        <p className="text-muted">Required view <span className="font-bold text-white">{campaign.view_seconds}s</span></p>
      </div>
      <a href={campaign.original_post_url} target="_blank" rel="noopener noreferrer" className="block truncate text-xs text-brand-cyan underline">
        {campaign.original_post_url}
      </a>
      {campaign.post_image_url && <img src={campaign.post_image_url} alt="Post Ad creative preview" className="max-h-40 w-full rounded-lg object-cover" />}
      <p className="text-xs text-muted">
        Duration: {campaign.duration_days} days{campaign.ends_at ? ` · Ends ${new Date(campaign.ends_at).toLocaleString()}` : ' after approval'}
      </p>
      <div className="border-t border-white/10 pt-2">
        <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted">Completed claims and settlements ({details.claim_count})</p>
        {details.claims.length === 0 ? <p className="text-xs text-muted">No completed claims yet.</p> : (
          <div className="max-h-36 space-y-1 overflow-y-auto">
            {details.claims.slice(0, 25).map((claim) => (
              <div key={claim.settlement_reference} className="flex items-center justify-between gap-2 text-[10px] text-muted">
                <span className="truncate">User {claim.user_id.slice(0, 8)} · {new Date(claim.settled_at).toLocaleString()}</span>
                <span className="shrink-0 font-semibold text-white">{formatFCX(claim.reward_fcx)} FCX</span>
                <span className="shrink-0 text-brand-success" title={claim.settlement_reference}>Settled {claim.settlement_reference.slice(0, 8)}</span>
              </div>
            ))}
          </div>
        )}
        {details.claim_count > details.claims.length && <p className="mt-1 text-[10px] text-muted">Showing the latest {details.claims.length} settlements.</p>}
      </div>
    </div>
  );
}

function AdminTasksTab({ adminRole }: { adminRole: string | null }) {
  const isSuperAdmin = adminRole === 'super_admin';
  const canApprovePostAds = ['admin', 'super_admin', 'moderator', 'advertiser_reviewer'].includes(adminRole ?? '');
  const canPauseResumePostAds = ['admin', 'super_admin', 'moderator'].includes(adminRole ?? '');
  const canRejectPostAds = ['admin', 'super_admin', 'moderator'].includes(adminRole ?? '');
  const canRefundPostAds = ['admin', 'super_admin', 'finance', 'finance_admin'].includes(adminRole ?? '');
  const canInspectPostAdSettlements = ['admin', 'super_admin', 'finance', 'finance_admin'].includes(adminRole ?? '');
  const [tasks, setTasks] = useState<SponsoredTask[]>([]);
  const [channelCampaigns, setChannelCampaigns] = useState<Record<string, AdminChannelCampaignInfo>>({});
  const [postAdDetails, setPostAdDetails] = useState<Record<string, AdminPostAdDetails>>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<SponsoredTask['status'] | 'all'>('pending_approval');
  const [campaignTypeFilter, setCampaignTypeFilter] = useState<'all' | 'channel' | 'group' | 'bot' | 'post_ad'>('all');
  const [showEditor, setShowEditor] = useState(false);
  const [editingTask, setEditingTask] = useState<SponsoredTask | null>(null);
  const [proofs, setProofs] = useState<TaskSession[]>([]);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [signedProofUrls, setSignedProofUrls] = useState<Record<string, string>>({});
  const [disputes, setDisputes] = useState<TaskDispute[]>([]);
  const [selectedDispute, setSelectedDispute] = useState<TaskDispute | null>(null);
  const [telegramCampaignType, setTelegramCampaignType] = useState<'channel' | 'group' | 'bot' | null>(null);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings | null>(null);
  const [sponsorFund, setSponsorFund] = useState<{
    advertiser_id: string;
    available_usd: number;
    reserved_usd: number;
    spent_usd: number;
  } | null>(null);
  const [fundAmount, setFundAmount] = useState('');
  const [fundReference, setFundReference] = useState('');
  const [fundReason, setFundReason] = useState('');
  const [fundingAction, setFundingAction] = useState<'allocate' | 'withdraw'>('allocate');
  const [adjustingFund, setAdjustingFund] = useState(false);

  const refreshSponsorContext = useCallback(async () => {
    if (!isSuperAdmin) return;
    const { data, error } = await supabase.functions.invoke('telegram-channel-campaign', {
      body: { action: 'admin_sponsor_context' },
    });
    if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).success !== true) {
      const message = data && typeof data === 'object' && typeof (data as Record<string, unknown>).error === 'string'
        ? String((data as Record<string, unknown>).error)
        : error?.message ?? 'Platform sponsor pool is unavailable.';
      setSponsorFund(null);
      showToast('error', 'Sponsor pool unavailable', message);
      return;
    }
    const result = data as Record<string, unknown>;
    if (typeof result.advertiser_id !== 'string') {
      setSponsorFund(null);
      showToast('error', 'Sponsor pool unavailable', 'Sponsored campaign owner is not configured.');
      return;
    }
    setSponsorFund({
      advertiser_id: result.advertiser_id,
      available_usd: Number(result.available_usd ?? 0),
      reserved_usd: Number(result.reserved_usd ?? 0),
      spent_usd: Number(result.spent_usd ?? 0),
    });
  }, [isSuperAdmin]);

  useEffect(() => {
    void refreshSponsorContext();
    void (async () => {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) throw new Error('Not authenticated');
      const response = await fetch(apiUrl('/api/admin/settings'), {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const data = await readApiResponse(response);
      if (!response.ok || !data.settings || typeof data.settings !== 'object') {
        throw new Error(apiErrorMessage(data, response, 'Campaign pricing unavailable'));
      }
      setPlatformSettings(data.settings as PlatformSettings);
    })().catch((error: unknown) => {
      showToast('error', 'Campaign pricing unavailable', error instanceof Error ? error.message : 'Could not load platform settings');
    });
  }, [refreshSponsorContext]);

  async function adjustSponsorFund() {
    const amount = Number(fundAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !fundReference.trim() || !fundReason.trim()) {
      showToast('error', 'Fund adjustment incomplete', 'Enter a positive amount, treasury reference, and reason.');
      return;
    }
    setAdjustingFund(true);
    const { data, error } = await supabase.functions.invoke('telegram-channel-campaign', {
      body: {
        action: 'admin_sponsor_fund_adjust',
        fund_action: fundingAction,
        amount_usd: amount,
        reference: fundReference.trim(),
        reason: fundReason.trim(),
      },
    });
    if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).success !== true) {
      const detail = data && typeof data === 'object' && typeof (data as Record<string, unknown>).error === 'string'
        ? String((data as Record<string, unknown>).error)
        : error?.message ?? 'Fund adjustment failed.';
      showToast('error', 'Sponsor pool unchanged', detail);
    } else {
      setFundAmount('');
      setFundReference('');
      setFundReason('');
      showToast('success', `Sponsor funds ${fundingAction === 'allocate' ? 'allocated' : 'withdrawn'}.`);
      await refreshSponsorContext();
    }
    setAdjustingFund(false);
  }

  const load = useCallback(async () => {
    setLoading(true);
    let query = supabase
      .from('sponsored_tasks')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);
    if (filter !== 'all') query = query.eq('status', filter);
    const [{ data }, { data: pendingProofs }, { data: filedDisputes, error: disputesError }] = await Promise.all([
      query,
      supabase.from('task_sessions').select('*, sponsored_tasks(*), profiles(first_name,last_name,username,photo_url)').eq('status', 'pending_review').order('created_at', { ascending: false }).limit(50),
      supabase.from('task_disputes').select('*, sponsored_tasks(id,title,reward_amount), profiles(first_name,last_name,username,photo_url)').order('created_at', { ascending: false }).limit(50),
    ]);
    if (disputesError) showToast('error', `Could not load task disputes: ${disputesError.message}`);
    const loadedTasks = ((data as SponsoredTask[]) ?? []).filter((task) => {
      if (campaignTypeFilter === 'all') return true;
      if (campaignTypeFilter === 'post_ad') return task.task_config?.post_ad?.version === 1;
      if (task.task_config?.post_ad?.version === 1) return false;
      return task.task_config?.channel_campaign?.campaign_type === campaignTypeFilter;
    });
    setTasks(loadedTasks);
    if (canInspectPostAdSettlements) {
      const postAdTasks = loadedTasks.filter((task) => task.task_config?.post_ad?.version === 1);
      const postAdResults = await Promise.all(postAdTasks.map(async (task) => {
        const { data: details, error } = await supabase.rpc('get_post_ad_admin_details', { p_task_id: task.id });
        if (error || !details || typeof details !== 'object') {
          showToast('error', 'Post Ad details unavailable', error?.message ?? `Details for ${task.title} could not be loaded.`);
          return null;
        }
        return [task.id, details as AdminPostAdDetails] as const;
      }));
      setPostAdDetails(Object.fromEntries(postAdResults.filter((entry): entry is readonly [string, AdminPostAdDetails] => entry !== null)));
    } else {
      setPostAdDetails({});
    }
    const channelTaskIds = loadedTasks
      .filter((task) => task.task_config?.channel_campaign?.version === 1)
      .map((task) => task.id);
    if (channelTaskIds.length) {
      const [campaignResult, participantResult] = await Promise.all([
        supabase.from('telegram_channel_campaigns')
          .select('task_id,campaign_type,funding_source,created_by_admin_user_id,channel_url,channel_chat_id,rejection_reason,budget_usd,reserved_budget_usd,spent_usd,released_usd,retention_hours,retention_required,bot_access_verified_at,pricing_snapshot,bot_integration_id,verification_method,bot_telegram_id,bot_username,bot_objective,bot_action_description,affiliate_tracking_status')
          .in('task_id', channelTaskIds),
        supabase.from('task_sessions')
          .select('id,task_id,user_id,status,membership_verified_at,retention_deadline,retention_last_checked_at,rewarded_at,created_at,profiles(first_name,username)')
          .in('task_id', channelTaskIds)
          .order('created_at', { ascending: false })
          .limit(200),
      ]);
      if (campaignResult.error) showToast('error', `Could not load Channel campaign details: ${campaignResult.error.message}`);
      if (participantResult.error) showToast('error', `Could not load Channel campaign participants: ${participantResult.error.message}`);
      const participants = (participantResult.data ?? []).map((participant) => ({
        ...participant,
        profiles: Array.isArray(participant.profiles)
          ? participant.profiles[0] ?? null
          : participant.profiles,
      }));
      const botCampaigns = (campaignResult.data ?? []).filter((campaign) => campaign.campaign_type === 'bot');
      const integrationIds = [...new Set(botCampaigns
        .map((campaign) => campaign.bot_integration_id)
        .filter((id): id is string => Boolean(id)))];
      const [integrationsResult, botParticipantResults] = await Promise.all([
        integrationIds.length
          ? supabase.from('telegram_bot_integrations').select('id,status,last_tested_at').in('id', integrationIds)
          : Promise.resolve({ data: [], error: null }),
        Promise.all(botCampaigns.map(async (campaign) => {
          const response = await supabase.functions.invoke('telegram-bot-campaign', {
            body: { action: 'bot_participants', task_id: campaign.task_id },
          });
          if (response.error) {
            showToast('error', 'Bot participant status unavailable', response.error.message);
            return [campaign.task_id, []] as const;
          }
          const result = response.data as { participants?: AdminChannelCampaignInfo['participants'] } | null;
          return [campaign.task_id, result?.participants ?? []] as const;
        })),
      ]);
      if (integrationsResult.error) showToast('error', 'Bot integration status unavailable', integrationsResult.error.message);
      const integrationById = Object.fromEntries((integrationsResult.data ?? []).map((integration) => [integration.id, integration]));
      const botParticipantsByTask = Object.fromEntries(botParticipantResults);
      setChannelCampaigns(Object.fromEntries((campaignResult.data ?? []).map((campaign) => [
        campaign.task_id,
        {
          ...campaign,
          budget_usd: Number(campaign.budget_usd),
          reserved_budget_usd: Number(campaign.reserved_budget_usd),
          spent_usd: Number(campaign.spent_usd),
          released_usd: Number(campaign.released_usd),
          integration_status: campaign.bot_integration_id ? integrationById[campaign.bot_integration_id]?.status ?? null : null,
          integration_last_tested_at: campaign.bot_integration_id ? integrationById[campaign.bot_integration_id]?.last_tested_at ?? null : null,
          participants: campaign.campaign_type === 'bot'
            ? botParticipantsByTask[campaign.task_id] ?? []
            : participants.filter((participant) => participant.task_id === campaign.task_id),
        } as AdminChannelCampaignInfo,
      ])));
    } else {
      setChannelCampaigns({});
    }
    const sessions = (pendingProofs as TaskSession[]) ?? [];
    setProofs(sessions);
    setDisputes((filedDisputes as TaskDispute[]) ?? []);
    const signedEntries = await Promise.all(sessions.map(async (session) => {
      if (!session.proof_url) return null;
      const { data: signed, error } = await supabase.storage.from('task-proofs').createSignedUrl(session.proof_url, 60 * 30);
      return !error && signed?.signedUrl ? [session.id, signed.signedUrl] as const : null;
    }));
    setSignedProofUrls(Object.fromEntries(signedEntries.filter((entry): entry is readonly [string, string] => entry !== null)));
    setLoading(false);
  }, [campaignTypeFilter, canInspectPostAdSettlements, filter]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const channel = supabase
      .channel('admin-task-disputes')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'task_disputes' }, () => {
        showToast('warning', 'New task dispute filed', 'Review it in the Tasks page dispute inbox.');
        load();
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [load]);

  async function updateStatus(id: string, status: SponsoredTask['status']) {
    haptic('medium');
    const task = tasks.find((item) => item.id === id);
    if (task?.task_config?.post_ad?.version === 1) {
      let action: 'approve' | 'reject' | 'pause' | 'resume' | null = null;
      let reason: string | null = null;
      if (status === 'active' && task.status === 'pending_approval') action = 'approve';
      else if (status === 'active' && task.status === 'paused') action = 'resume';
      else if (status === 'paused' && task.status === 'active') action = 'pause';
      else if (status === 'rejected' && task.status === 'pending_approval') {
        reason = window.prompt('Reason for rejecting this Post Ad?')?.trim() ?? null;
        if (!reason) return;
        action = 'reject';
      }
      if (!action) return;
      const { data, error } = await supabase.rpc('manage_post_ad_campaign', {
        p_task_id: id,
        p_action: action,
        p_reason: reason,
      });
      if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).success !== true) {
        const detail = data && typeof data === 'object' && typeof (data as Record<string, unknown>).error === 'string'
          ? String((data as Record<string, unknown>).error)
          : error?.message ?? 'Post Ad campaign could not be updated.';
        showToast('error', 'Post Ad update failed', detail);
        return;
      }
      showToast('success', `Post Ad ${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : action === 'pause' ? 'paused' : 'resumed'}.`);
      hapticNotify('success');
      await load();
      return;
    }
    if (task?.task_config?.channel_campaign?.version === 1) {
      let action: string | null = null;
      let reason: string | null = null;
      if (status === 'active' && task.status === 'pending_approval') action = 'approve';
      else if (status === 'active' && task.status === 'paused') action = 'resume';
      else if (status === 'paused' && task.status === 'active') action = 'pause';
      else if (status === 'rejected' && task.status === 'pending_approval') {
        reason = window.prompt('Reason for rejecting this campaign?')?.trim() ?? null;
        if (!reason) return;
        action = 'reject';
      } else if (status === 'cancelled' && ['active', 'paused', 'pending_approval'].includes(task.status)) {
        if (!window.confirm(`Cancel "${task.title}" and release unused reserved funds?`)) return;
        action = 'cancel';
      }
      if (!action) return;
      const { data, error } = await supabase.functions.invoke('telegram-channel-campaign', {
        body: { action: 'manage', task_id: id, management_action: action, reason },
      });
      if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).success !== true) {
        const detail = data && typeof data === 'object' && typeof (data as Record<string, unknown>).error === 'string'
          ? String((data as Record<string, unknown>).error)
          : error?.message ?? 'Campaign could not be updated.';
        showToast('error', 'Campaign update failed', detail);
        return;
      }
      const label = action === 'approve' ? 'approved and funded'
        : action === 'cancel' ? 'cancelled'
        : action === 'reject' ? 'rejected'
        : action === 'pause' ? 'paused'
        : 'resumed';
      showToast('success', `Campaign ${label}`);
      hapticNotify('success');
      await load();
      return;
    }
    const { error } = await supabase.from('sponsored_tasks').update({ status }).eq('id', id);
    if (error) {
      showToast('error', 'Update failed: ' + error.message);
    } else {
      showToast('success', `Task ${status.replace('_', ' ')}`);
      hapticNotify('success');
      load();
    }
  }

  async function deleteTask(task: SponsoredTask) {
    if (!window.confirm(`Delete "${task.title}"?\n\nThis permanently removes the task and any completion records.`)) return;
    haptic('medium');
    const { error } = await supabase.from('sponsored_tasks').delete().eq('id', task.id);
    if (error) {
      hapticNotify('error');
      showToast('error', 'Delete failed: ' + error.message);
      return;
    }
    setTasks((current) => current.filter((item) => item.id !== task.id));
    hapticNotify('success');
    showToast('success', 'Task deleted');
  }

  async function reviewProof(session: TaskSession, approved: boolean) {
    setReviewing(session.id);
    const { error } = await supabase.rpc('review_task_session', {
      p_session_id: session.id,
      p_approved: approved,
      p_note: reviewNotes[session.id]?.trim() || null,
    });
    if (error) {
      showToast('error', `Review failed: ${error.message}`);
    } else {
      showToast('success', approved ? 'Proof approved and reward released' : 'Proof rejected');
      hapticNotify('success');
      await load();
    }
    setReviewing(null);
  }

  async function manageBotIntegration(integrationId: string, action: 'suspend' | 'resume' | 'revoke') {
    if (action === 'revoke' && !window.confirm('Revoke this advertiser bot integration? Active Bot campaigns will no longer verify.')) return;
    const { data, error } = await supabase.functions.invoke('telegram-bot-campaign', {
      body: { action: 'manage_integration', integration_id: integrationId, integration_action: action },
    });
    if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).success !== true) {
      const message = data && typeof data === 'object' && typeof (data as Record<string, unknown>).error === 'string'
        ? String((data as Record<string, unknown>).error)
        : error?.message ?? 'Integration could not be updated.';
      showToast('error', 'Integration update failed', message);
      return;
    }
    showToast('success', `Advertiser bot integration ${action === 'resume' ? 'resumed' : action + 'd'}.`);
    await load();
  }

  async function refundPostAdCampaign(taskId: string) {
    const campaign = postAdDetails[taskId]?.campaign;
    if (!campaign) return;
    const expectedRefund = campaign.budget_usd - campaign.spent_usd - campaign.refunded_usd;
    if (expectedRefund <= 0 || !window.confirm(`Return ${formatUSD(expectedRefund)} to the advertiser?`)) return;
    const { data, error } = await supabase.rpc('refund_post_ad_campaign', { p_task_id: taskId });
    if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).success !== true) {
      const detail = data && typeof data === 'object' && typeof (data as Record<string, unknown>).error === 'string'
        ? String((data as Record<string, unknown>).error)
        : error?.message ?? 'Post Ad refund failed.';
      showToast('error', 'Advertiser refund failed', detail);
      return;
    }
    const refundAmount = Number((data as Record<string, unknown>).refund_usd ?? 0);
    showToast('success', `Advertiser balance refunded: ${formatUSD(refundAmount)}.`);
    await load();
  }

  const filters: (SponsoredTask['status'] | 'all')[] = ['pending_approval', 'active', 'paused', 'rejected', 'cancelled', 'all'];
  const filterLabels: Record<string, string> = {
    pending_approval: 'Pending Review',
    active: 'Active',
    paused: 'Paused',
    rejected: 'Rejected',
    cancelled: 'Cancelled',
    all: 'All',
  };

  return (
    <div className="space-y-4">
      {telegramCampaignType ? (
        <TelegramChannelCampaignEditor
          settings={platformSettings}
          campaignType={telegramCampaignType}
          sponsoredMode
          sponsorAvailableUsd={sponsorFund?.available_usd ?? 0}
          onBack={() => setTelegramCampaignType(null)}
          onSaved={() => { setTelegramCampaignType(null); void refreshSponsorContext(); void load(); }}
        />
      ) : showEditor ? (
        <div className="fixed inset-0 z-[60] bg-app overflow-y-auto p-4 animate-fade-in">
          <TaskEditorScreen
            adminMode
            task={editingTask ?? undefined}
            onBack={() => { setShowEditor(false); setEditingTask(null); }}
            onSaved={() => { setShowEditor(false); setEditingTask(null); load(); }}
          />
        </div>
      ) : (
        <>
          {isSuperAdmin && sponsorFund && (
            <GlassCard className="space-y-4 border-brand-success/20 p-4">
              <div>
                <p className="font-bold text-white">FaucetX Sponsored campaigns</p>
                <p className="mt-1 text-xs leading-5 text-muted">
                  Sponsored campaign budgets do not debit advertiser wallets. The separate platform pool starts at $0; only allocate verified treasury funds. Every adjustment and campaign reservation is audited.
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-white/[0.04] p-2"><p className="text-[10px] text-muted">Available</p><p className="mt-1 text-sm font-bold text-white">{formatUSD(sponsorFund.available_usd)}</p></div>
                <div className="rounded-xl bg-white/[0.04] p-2"><p className="text-[10px] text-muted">Reserved</p><p className="mt-1 text-sm font-bold text-white">{formatUSD(sponsorFund.reserved_usd)}</p></div>
                <div className="rounded-xl bg-white/[0.04] p-2"><p className="text-[10px] text-muted">Spent</p><p className="mt-1 text-sm font-bold text-white">{formatUSD(sponsorFund.spent_usd)}</p></div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(['channel', 'group', 'bot'] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    disabled={!platformSettings}
                    onClick={() => setTelegramCampaignType(type)}
                    className="rounded-xl border border-brand-success/20 bg-brand-success/10 px-3 py-2.5 text-xs font-bold capitalize text-white disabled:opacity-40"
                  >
                    Create sponsored {type}
                  </button>
                ))}
              </div>
              <div className="space-y-2 border-t border-white/10 pt-3">
                <p className="text-xs font-bold text-white">Audited treasury adjustment</p>
                <div className="grid grid-cols-2 gap-2">
                  <select value={fundingAction} onChange={(event) => setFundingAction(event.target.value as typeof fundingAction)} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white">
                    <option value="allocate">Allocate verified funds</option>
                    <option value="withdraw">Withdraw available funds</option>
                  </select>
                  <input value={fundAmount} onChange={(event) => setFundAmount(event.target.value)} type="number" min="0.00000001" step="0.00000001" placeholder="Amount USD" className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-muted" />
                </div>
                <input value={fundReference} onChange={(event) => setFundReference(event.target.value)} maxLength={128} placeholder="Treasury transaction reference" className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-muted" />
                <input value={fundReason} onChange={(event) => setFundReason(event.target.value)} maxLength={500} placeholder="Reason" className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-muted" />
                <button type="button" disabled={adjustingFund} onClick={() => void adjustSponsorFund()} className="w-full rounded-lg bg-white/10 py-2.5 text-xs font-bold text-white disabled:opacity-40">
                  {adjustingFund ? 'Processing…' : fundingAction === 'allocate' ? 'Record allocation' : 'Withdraw available funds'}
                </button>
              </div>
            </GlassCard>
          )}
          <button
            onClick={() => { haptic('medium'); setEditingTask(null); setShowEditor(true); }}
            className="w-full py-3 rounded-xl bg-btn text-white font-bold text-sm flex items-center justify-center gap-2 active:scale-95 transition-all "
          >
            <Plus className="w-4 h-4" /> Create Sponsored Task
          </button>

          <GlassCard className="p-4 space-y-3 border-violetLine/20">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileWarning className="w-4 h-4 text-brand-violet" />
                <div><p className="font-bold text-white">Task disputes</p><p className="text-xs text-muted">Participant complaints requiring review.</p></div>
              </div>
              <Badge color={disputes.some(dispute => dispute.status === 'under_investigation' || dispute.status === 'escalated') ? 'error' : 'neutral'} size="sm">{disputes.length}</Badge>
            </div>
            {disputes.length === 0 ? <p className="text-sm text-muted">No task disputes have been filed.</p> : (
              <div className="space-y-2">
                {disputes.slice(0, 5).map(dispute => {
                  const name = [dispute.profiles?.first_name, dispute.profiles?.last_name].filter(Boolean).join(' ') || dispute.profiles?.username || 'Participant';
                  return <button key={dispute.id} onClick={() => setSelectedDispute(dispute)} className="w-full rounded-xl border border-white/10 bg-card p-3 text-left transition-colors hover:bg-white/5">
                    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate text-sm font-bold text-white">{dispute.sponsored_tasks?.title || 'Task dispute'}</p><p className="mt-1 text-xs text-muted">{name} · {timeAgo(dispute.created_at)}</p></div><AdminDisputeStatusBadge status={dispute.status} /></div>
                    <p className="mt-2 truncate text-xs text-brand-violet">{dispute.reason}</p>
                  </button>;
                })}
                {disputes.length > 5 && <p className="text-center text-[11px] text-brand-violet">Showing 5 of {disputes.length} filed disputes</p>}
              </div>
            )}
          </GlassCard>

          <GlassCard className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div><p className="font-bold text-white">Pending proof reviews</p><p className="text-xs text-muted">Approve only valid task completion evidence.</p></div>
              <Badge color="warning" size="sm">{proofs.length}</Badge>
            </div>
            {proofs.length === 0 ? <p className="text-sm text-muted">No proofs are waiting for review.</p> : proofs.map((session) => (
              <div key={session.id} className="rounded-xl border border-white/10 bg-card p-3 space-y-3">
                <div className="flex justify-between gap-2"><div><p className="font-bold text-sm text-white">{session.sponsored_tasks?.title ?? 'Task'}</p><p className="text-xs text-muted">{session.profiles?.first_name || session.profiles?.username || 'Participant'} · {timeAgo(session.created_at)}</p></div><Badge color="warning" size="sm">Pending</Badge></div>
                {signedProofUrls[session.id] && <a href={signedProofUrls[session.id]} target="_blank" rel="noreferrer" className="block"><img src={signedProofUrls[session.id]} alt="Task completion proof" className="max-h-48 rounded-lg border border-white/10 object-cover" /></a>}
                {Boolean(session.verification_data?.notes) && <p className="text-xs text-muted">{String(session.verification_data?.notes)}</p>}
                <input data-testid={`input-review-note-${session.id}`} value={reviewNotes[session.id] ?? ''} onChange={(event) => setReviewNotes((notes) => ({ ...notes, [session.id]: event.target.value }))} placeholder="Review note (optional)" className="w-full px-3 py-2 rounded-lg bg-white/5 border border-white/10 text-sm text-white" />
                <div className="flex gap-2"><button data-testid={`button-approve-proof-${session.id}`} disabled={reviewing === session.id} onClick={() => reviewProof(session, true)} className="flex-1 py-2 rounded-lg bg-brand-success/15 text-brand-success font-bold text-xs disabled:opacity-50">Approve</button><button data-testid={`button-reject-proof-${session.id}`} disabled={reviewing === session.id} onClick={() => reviewProof(session, false)} className="flex-1 py-2 rounded-lg bg-brand-violet/15 text-brand-violet font-bold text-xs disabled:opacity-50">Reject</button></div>
              </div>
            ))}
          </GlassCard>

          <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-1">
            {(['all', 'channel', 'group', 'bot', 'post_ad'] as const).map((campaignType) => (
              <button
                key={campaignType}
                onClick={() => { haptic('light'); setCampaignTypeFilter(campaignType); }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border transition-all ${
                  campaignTypeFilter === campaignType
                    ? 'bg-brand-success/15 border-brand-success/35 text-white'
                    : 'bg-white/5 border-white/10 text-muted'
                }`}
              >
                {campaignType === 'all' ? 'All campaign types' : campaignType === 'post_ad' ? 'Post Ads' : `Telegram ${campaignType}`}
              </button>
            ))}
          </div>

          <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-1">
            {filters.map((f) => (
              <button
                key={f}
                onClick={() => { haptic('light'); setFilter(f); }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border transition-all ${
                  filter === f ? 'bg-btn border-cardLine text-white' : 'bg-white/5 border-white/10 text-muted'
                }`}
              >
                {filterLabels[f]}
              </button>
            ))}
            <button onClick={load} className="ml-auto px-3 py-1.5 rounded-full bg-white/5 border border-white/10 flex items-center gap-1 text-muted">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {loading ? <SkeletonList count={4} /> : tasks.length === 0 ? (
            <EmptyState icon={<Megaphone className="w-8 h-8" />} title={`No ${filterLabels[filter]} tasks`} />
          ) : (
            <div className="space-y-3">
              {tasks.map((task) => (
                <GlassCard key={task.id} className="p-4 space-y-3">
                  {task.task_config?.channel_campaign?.version === 1 && channelCampaigns[task.id] && (
                    <ChannelCampaignAdminDetails
                      task={task}
                      campaign={channelCampaigns[task.id]}
                      onManageIntegration={manageBotIntegration}
                    />
                  )}
                  {task.task_config?.post_ad?.version === 1 && postAdDetails[task.id] && (
                    <AdminPostAdDetailsCard details={postAdDetails[task.id]} />
                  )}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-white truncate">{task.title}</p>
                      {task.description && <p className="text-xs text-muted mt-0.5 line-clamp-2">{task.description}</p>}
                    </div>
                    <TaskStatusBadge status={task.status} />
                  </div>

                  <div className={`grid ${task.task_config?.post_ad?.version === 1 && !postAdDetails[task.id] ? 'grid-cols-2' : 'grid-cols-3'} gap-2`}>
                    <div className="bg-card rounded-xl p-2.5 border border-white/5 text-center">
                      <p className="text-xs text-muted">Reward</p>
                      <p className="text-sm font-bold text-brand-violet">{formatFCX(task.reward_amount)}</p>
                    </div>
                    <div className="bg-card rounded-xl p-2.5 border border-white/5 text-center">
                      <p className="text-xs text-muted">Done</p>
                      <p className="text-sm font-bold text-white">{task.completed_count}/{task.max_participants}</p>
                    </div>
                    {(task.task_config?.post_ad?.version !== 1 || postAdDetails[task.id]) && <div className="bg-card rounded-xl p-2.5 border border-white/5 text-center">
                      <p className="text-xs text-muted">Budget</p>
                      <p className="text-sm font-bold text-white">{channelCampaigns[task.id] ? formatUSD(channelCampaigns[task.id].budget_usd) : postAdDetails[task.id] ? formatUSD(postAdDetails[task.id].campaign.budget_usd) : formatFCX(task.budget)}</p>
                    </div>}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-muted">
                    <span className="capitalize bg-white/5 rounded-full px-2 py-0.5">{task.task_type}</span>
                    <span className="capitalize bg-white/5 rounded-full px-2 py-0.5">{task.category.replace('_', ' ')}</span>
                    <span className="ml-auto">{timeAgo(task.created_at)}</span>
                  </div>

                  {task.url && (
                    <a href={task.url} target="_blank" rel="noopener noreferrer" className="text-xs text-brand-cyan underline truncate block">
                      {task.url}
                    </a>
                  )}

                  <div className="flex gap-2 flex-wrap">
                    {task.status === 'pending_approval' && (
                      <>
                        {(task.task_config?.post_ad?.version !== 1 || canApprovePostAds) && <button
                          onClick={() => updateStatus(task.id, 'active')}
                          className="flex-1 py-2 rounded-xl bg-brand-success/10 border border-brand-success/35 text-brand-success font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                        >
                          <CheckCircle className="w-3.5 h-3.5" /> Approve
                        </button>}
                        {(task.task_config?.post_ad?.version !== 1 || canRejectPostAds) && <button
                          onClick={() => updateStatus(task.id, 'rejected')}
                          className="flex-1 py-2 rounded-xl bg-brand-violet/10 border border-violetLine/30 text-brand-violet font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                        >
                          <XCircle className="w-3.5 h-3.5" /> Reject
                        </button>}
                      </>
                    )}
                    {task.task_config?.channel_campaign?.version !== 1 && task.task_config?.post_ad?.version !== 1 && <button
                      onClick={() => { setEditingTask(task); setShowEditor(true); }}
                      className="flex-1 py-2 rounded-xl bg-white/5 border border-white/10 text-white/80 font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                    >
                      <X className="w-3.5 h-3.5" /> Edit
                    </button>}
                    {task.task_config?.channel_campaign?.version !== 1 && task.task_config?.post_ad?.version !== 1 && <button
                      onClick={() => deleteTask(task)}
                      className="flex-1 py-2 rounded-xl bg-brand-violet/10 border border-violetLine/30 text-brand-violet font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>}
                    {task.status === 'active' && (task.task_config?.post_ad?.version !== 1 || canPauseResumePostAds) && (
                      <button
                        onClick={() => updateStatus(task.id, 'paused')}
                        className="flex-1 py-2 rounded-xl bg-brand-violet/10 border border-violetLine/30 text-brand-violet font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                      >
                        <Pause className="w-3.5 h-3.5" /> Pause
                      </button>
                    )}
                    {task.status === 'paused' && (task.task_config?.post_ad?.version !== 1 || canPauseResumePostAds) && (
                      <button
                        onClick={() => updateStatus(task.id, 'active')}
                        className="flex-1 py-2 rounded-xl bg-brand-success/10 border border-brand-success/35 text-brand-success font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                      >
                        <Play className="w-3.5 h-3.5" /> Resume
                      </button>
                    )}
                    {task.task_config?.channel_campaign?.version === 1 && ['active', 'paused', 'pending_approval'].includes(task.status) && (
                      <button
                        onClick={() => updateStatus(task.id, 'cancelled')}
                        className="flex-1 py-2 rounded-xl bg-brand-violet/10 border border-violetLine/30 text-brand-violet font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                      >
                        <XCircle className="w-3.5 h-3.5" /> Cancel &amp; Release
                      </button>
                    )}
                    {task.status === 'rejected' && task.task_config?.channel_campaign?.version !== 1 && task.task_config?.post_ad?.version !== 1 && (
                      <button
                        onClick={() => updateStatus(task.id, 'active')}
                        className="flex-1 py-2 rounded-xl bg-white/5 border border-white/10 text-muted font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                      >
                        <CheckCircle className="w-3.5 h-3.5" /> Re-approve
                      </button>
                    )}
                    {task.status === 'rejected'
                      && task.task_config?.post_ad?.version === 1
                      && canRefundPostAds
                      && postAdDetails[task.id]
                      && postAdDetails[task.id].campaign.budget_usd
                        - postAdDetails[task.id].campaign.spent_usd
                        - postAdDetails[task.id].campaign.refunded_usd > 0
                      && (
                        <button
                          onClick={() => refundPostAdCampaign(task.id)}
                          className="flex-1 py-2 rounded-xl bg-brand-success/10 border border-brand-success/35 text-brand-success font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                        >
                          <DollarSign className="w-3.5 h-3.5" /> Refund remaining balance
                        </button>
                      )}
                  </div>
                </GlassCard>
              ))}
            </div>
          )}

          {selectedDispute && (
            <Modal open onClose={() => setSelectedDispute(null)} title="Task dispute">
              <div className="space-y-4">
                <div className="rounded-xl border border-white/10 bg-card p-4">
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate font-bold text-white">{selectedDispute.sponsored_tasks?.title || 'Task dispute'}</p><p className="mt-1 text-xs text-muted">{[selectedDispute.profiles?.first_name, selectedDispute.profiles?.last_name].filter(Boolean).join(' ') || selectedDispute.profiles?.username || 'Participant'}</p></div><AdminDisputeStatusBadge status={selectedDispute.status} /></div>
                  <p className="mt-2 text-xs text-brand-violet">Filed {new Date(selectedDispute.created_at).toLocaleString()} · ID {selectedDispute.id.slice(0, 8).toUpperCase()}</p>
                </div>
                <div><p className="text-[10px] font-bold uppercase tracking-wider text-muted">Complaint</p><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-white">{selectedDispute.reason}</p></div>
                {selectedDispute.evidence && <div className="rounded-xl border border-cardLine bg-brand-violet/15 p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-brand-violet">Additional evidence</p><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-white">{selectedDispute.evidence}</p></div>}
                <div className="grid grid-cols-2 gap-3 text-xs"><div className="rounded-xl border border-white/10 bg-white/5 p-3"><p className="text-muted">Reward</p><p className="mt-1 font-bold text-brand-violet">{formatFCX(selectedDispute.reward_amount)} FCX</p></div><div className="rounded-xl border border-white/10 bg-white/5 p-3"><p className="text-muted">Session</p><p className="mt-1 break-all font-mono text-[10px] text-white">{selectedDispute.session_id}</p></div></div>
                <p className="text-xs text-muted">Resolution actions are intentionally kept in the existing server-side review workflow. This inbox records and surfaces every filed dispute for admin investigation.</p>
              </div>
            </Modal>
          )}
        </>
      )}
    </div>
  );
}

function AdminDisputeStatusBadge({ status }: { status: TaskDispute['status'] }) {
  const map: Record<TaskDispute['status'], { color: 'accent' | 'warning' | 'error' | 'success' | 'neutral'; label: string }> = {
    under_investigation: { color: 'accent', label: 'Investigating' },
    waiting_for_advertiser: { color: 'warning', label: 'Waiting' },
    escalated: { color: 'error', label: 'Escalated' },
    resolved_approved: { color: 'success', label: 'Approved' },
    resolved_rejected: { color: 'error', label: 'Rejected' },
    closed: { color: 'neutral', label: 'Closed' },
  };
  const item = map[status] ?? map.under_investigation;
  return <Badge color={item.color} size="sm">{item.label}</Badge>;
}

function ChannelCampaignAdminDetails({
  task,
  campaign,
  onManageIntegration,
}: {
  task: SponsoredTask;
  campaign: AdminChannelCampaignInfo;
  onManageIntegration: (integrationId: string, action: 'suspend' | 'resume' | 'revoke') => void;
}) {
  const snapshot = campaign.pricing_snapshot;
  return (
    <div className="space-y-3 rounded-xl border border-brand-success/20 bg-brand-success/5 p-3">
      <div className="flex items-center gap-2 text-sm font-bold text-white">
      <Send className="h-4 w-4 text-brand-success" /> Telegram {campaign.campaign_type} campaign
      </div>
      <div className="grid gap-1 text-xs text-muted">
        {campaign.funding_source === 'platform_sponsored' && (
          <p>Funding: FaucetX Sponsored · Creator: {campaign.created_by_admin_user_id?.slice(0, 8) ?? 'unknown'}</p>
        )}
        <p>{campaign.campaign_type === 'bot' ? 'Bot campaign URL' : campaign.campaign_type === 'group' ? 'Group / invite' : 'Channel'}: <a className="text-brand-cyan underline" href={campaign.channel_url} target="_blank" rel="noreferrer">{campaign.channel_url}</a>{campaign.campaign_type !== 'bot' && ` · Chat ID ${campaign.channel_chat_id}`}</p>
        {campaign.campaign_type === 'bot' ? (
          <>
            <p>Advertiser bot: @{campaign.bot_username} · Objective: {campaign.bot_objective?.replaceAll('_', ' ') ?? 'unknown'}</p>
            {campaign.bot_action_description && <p>Required action: {campaign.bot_action_description}</p>}
            <p>Verification: {campaign.verification_method === 'forwarded_message' ? 'Forward an actual message from the advertiser bot' : 'Legacy integration, code, and callback'}{campaign.verification_method === 'forwarded_message' ? ` · Pinned Bot ID: ${campaign.bot_telegram_id ?? 'first valid proof'}` : ` · Integration: ${campaign.integration_status ?? 'unknown'} · Last tested: ${campaign.integration_last_tested_at ? new Date(campaign.integration_last_tested_at).toLocaleString() : 'never'} · Affiliate tracking: ${campaign.affiliate_tracking_status ?? 'not configured'}`}</p>
          </>
        ) : (
          <p>Retention: {campaign.retention_required === false ? 'None — instant after membership verification' : `${campaign.retention_hours} hours`} · Countries: {task.country_targeting?.join(', ') || 'Worldwide'} · Devices: {task.device_targeting?.join(', ') || 'All supported'}</p>
        )}
        {campaign.campaign_type === 'bot' && campaign.bot_integration_id && (
          <div className="flex flex-wrap gap-2 pt-1">
            {campaign.integration_status === 'active' ? (
              <button onClick={() => onManageIntegration(campaign.bot_integration_id!, 'suspend')} className="rounded-lg border border-amber-300/25 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200">Suspend integration</button>
            ) : campaign.integration_status === 'suspended' && (
              <button onClick={() => onManageIntegration(campaign.bot_integration_id!, 'resume')} className="rounded-lg border border-brand-success/25 px-2.5 py-1.5 text-[11px] font-semibold text-brand-success">Resume integration</button>
            )}
            {campaign.integration_status !== 'revoked' && <button onClick={() => onManageIntegration(campaign.bot_integration_id!, 'revoke')} className="rounded-lg border border-red-300/25 px-2.5 py-1.5 text-[11px] font-semibold text-red-200">Revoke integration</button>}
          </div>
        )}
        <p>Budget: {formatUSD(campaign.budget_usd)} · Reserved: {formatUSD(campaign.reserved_budget_usd)} · Spent: {formatUSD(campaign.spent_usd)} · Released: {formatUSD(campaign.released_usd)}</p>
        {snapshot ? (
          <p>Approved CPC: {formatUSDPricing(Number(snapshot.targeted_cpc_usd ?? 0))} · User reward: {formatUSDPricing(Number(snapshot.user_reward_usd ?? 0))} · Commission: {formatUSDPricing(Number(snapshot.base_commission_usd ?? 0) + Number(snapshot.geography_surcharge_usd ?? 0))}</p>
        ) : (
          <p>Pricing snapshot and full budget reservation are created only after approval.</p>
        )}
        {campaign.verification_method !== 'forwarded_message' && <p>Bot administrator check: {campaign.bot_access_verified_at ? `verified ${new Date(campaign.bot_access_verified_at).toLocaleString()}` : 'will be rechecked before approval'}</p>}
        {campaign.rejection_reason && <p className="text-red-300">Rejection reason: {campaign.rejection_reason}</p>}
      </div>
      <div className="border-t border-white/10 pt-2">
        <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-muted">Recent participants · {campaign.participants.length}</p>
        {campaign.participants.length === 0 ? <p className="text-xs text-muted">No participants yet.</p> : (
          <div className="space-y-1.5">
            {campaign.participants.slice(0, 5).map((participant) => (
              <div key={participant.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-white">{participant.profiles?.first_name || participant.profiles?.username || participant.user_id.slice(0, 8)}</span>
                <span className="capitalize text-brand-cyan">{participant.status.replaceAll('_', ' ')}</span>
                {campaign.campaign_type === 'bot' ? (
                  <span className="text-muted">
                    Code {participant.code_verified ? 'verified' : 'pending'} · Callback {participant.callback_verified ? 'verified' : 'pending'} · Expires {participant.expires_at ? new Date(participant.expires_at).toLocaleString() : 'unknown'}
                  </span>
                ) : <span className="text-muted">
                  {participant.retention_deadline
                    ? `Retention until ${new Date(participant.retention_deadline).toLocaleString()}`
                    : participant.membership_verified_at
                      ? `Joined verified ${new Date(participant.membership_verified_at).toLocaleString()}`
                      : 'Membership not verified'}
                </span>}
                {participant.rewarded_at && <span className="text-brand-success">Rewarded {new Date(participant.rewarded_at).toLocaleString()}</span>}
                {participant.retention_last_checked_at && <span className="text-muted">Last check {new Date(participant.retention_last_checked_at).toLocaleString()}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TaskStatusBadge({ status }: { status: SponsoredTask['status'] }) {
  const map: Record<string, { color: 'warning' | 'success' | 'error' | 'neutral' | 'accent'; label: string }> = {
    draft: { color: 'neutral', label: 'Draft' },
    pending_approval: { color: 'warning', label: 'Pending Review' },
    active: { color: 'success', label: 'Active' },
    paused: { color: 'warning', label: 'Paused' },
    completed: { color: 'neutral', label: 'Done' },
    rejected: { color: 'error', label: 'Rejected' },
    cancelled: { color: 'neutral', label: 'Cancelled' },
  };
  const { color, label } = map[status] ?? { color: 'info', label: status };
  return <Badge color={color} size="sm">{label}</Badge>;
}

function RewardedPopupAdminTab() {
  const [settings, setSettings] = useState<Pick<PlatformSettings, 'rewarded_popup_enabled' | 'rewarded_popup_global_cooldown_seconds' | 'rewarded_popup_individual_cooldown_seconds' | 'rewarded_popup_default_reward'> | null>(null);
  const [ads, setAds] = useState<RewardedPopupAd[]>([]);
  const [sessions, setSessions] = useState<RewardedPopupSession[]>([]);
  const [monitoring, setMonitoring] = useState<Record<string, unknown> | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [{ data: settingData }, { data: adData }, { data: sessionData }, { data: monitoringData }] = await Promise.all([
      supabase.from('platform_settings').select('rewarded_popup_enabled, rewarded_popup_global_cooldown_seconds, rewarded_popup_individual_cooldown_seconds, rewarded_popup_default_reward').eq('id', 1).maybeSingle(),
      supabase.from('rewarded_popup_ads').select('*').order('sort_order'),
      supabase.from('rewarded_popup_sessions').select('*').order('created_at', { ascending: false }).limit(100),
      supabase.rpc('admin_rewarded_popup_monitoring'),
    ]);
    setSettings(settingData as typeof settings);
    setAds((adData as RewardedPopupAd[]) ?? []);
    setSessions((sessionData as RewardedPopupSession[]) ?? []);
    setMonitoring((monitoringData as Record<string, unknown>) ?? null);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function saveSettings() {
    if (!settings) return;
    setSaving(true);
    try {
      const { error } = await supabase.rpc('admin_update_rewarded_popup_settings', { p_settings: {
        enabled: settings.rewarded_popup_enabled,
        global_cooldown_seconds: settings.rewarded_popup_global_cooldown_seconds,
        individual_cooldown_seconds: settings.rewarded_popup_individual_cooldown_seconds,
        default_reward: settings.rewarded_popup_default_reward,
      } });
      if (error) throw error;
      showToast('success', 'Visit & Earn settings saved');
      await load();
    } catch (error) { showToast('error', 'Save failed', error instanceof Error ? error.message : 'Please try again.'); }
    finally { setSaving(false); }
  }

  async function saveSlot(ad: RewardedPopupAd) {
    const { error } = await supabase.rpc('admin_update_rewarded_popup_slot', {
      p_slot_id: ad.id, p_name: ad.name, p_description: ad.description, p_reward: ad.reward_amount,
      p_active: ad.active, p_sort_order: ad.sort_order, p_placement: ad.monetag_placement_id,
    });
    if (error) showToast('error', 'Slot save failed', error.message);
    else { showToast('success', `${ad.name} saved`); await load(); }
  }

  const successful = sessions.filter((s) => s.status === 'COMPLETED');
  const totalRewarded = successful.reduce((sum, session) => sum + Number(session.reward_amount), 0);
  const stats: Array<[string, string | number]> = [
    ['Sessions', Number(monitoring?.total_sessions ?? sessions.length)], ['Successful', Number(monitoring?.successful_rewards ?? successful.length)],
    ['Pending', Number(monitoring?.pending_sessions ?? sessions.filter((s) => s.status === 'PENDING').length)],
    ['Rejected', Number(monitoring?.rejected_sessions ?? sessions.filter((s) => s.status === 'REJECTED').length)],
    ['Expired', Number(monitoring?.expired_sessions ?? sessions.filter((s) => s.status === 'EXPIRED').length)],
    ['FCX rewarded', formatFCX(Number(monitoring?.total_fcx_rewarded ?? totalRewarded))],
    ['Rewards today', formatFCX(Number(monitoring?.rewards_today ?? 0))],
    ['Rewards this week', formatFCX(Number(monitoring?.rewards_this_week ?? 0))],
    ['Rewards this month', formatFCX(Number(monitoring?.rewards_this_month ?? 0))],
    ['Unique users', Number(monitoring?.unique_users ?? 0)],
  ];

  return <div className="space-y-4">
    <GlassCard className="p-5 space-y-4">
      <div><h3 className="text-sm font-bold text-white">Monetag Rewarded Popup</h3><p className="text-xs text-muted mt-1">Client callbacks remain pending until a trusted Monetag completion callback is available.</p></div>
      {settings && <>
        <label className="flex items-center justify-between text-sm text-white"><span>Enabled</span><input type="checkbox" checked={settings.rewarded_popup_enabled} onChange={(e) => setSettings({ ...settings, rewarded_popup_enabled: e.target.checked })} /></label>
        <div className="grid grid-cols-3 gap-2">
          <label className="text-xs text-muted">Global seconds<input type="number" min="1" value={settings.rewarded_popup_global_cooldown_seconds} onChange={(e) => setSettings({ ...settings, rewarded_popup_global_cooldown_seconds: Number(e.target.value) })} className="input-field mt-1" /></label>
          <label className="text-xs text-muted">Individual seconds<input type="number" min="60" value={settings.rewarded_popup_individual_cooldown_seconds} onChange={(e) => setSettings({ ...settings, rewarded_popup_individual_cooldown_seconds: Number(e.target.value) })} className="input-field mt-1" /></label>
          <label className="text-xs text-muted">Default FCX<input type="number" min="0" step="0.01" value={settings.rewarded_popup_default_reward} onChange={(e) => setSettings({ ...settings, rewarded_popup_default_reward: Number(e.target.value) })} className="input-field mt-1" /></label>
        </div>
        <button onClick={saveSettings} disabled={saving} className="btn-primary w-full">{saving ? 'Saving...' : 'Save Popup Settings'}</button>
      </>}
    </GlassCard>

    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">{stats.map(([label, value]) => <div key={label} className="rounded-xl border border-white/10 bg-white/5 p-3"><p className="text-[10px] uppercase tracking-wider text-muted">{label}</p><p className="mt-1 text-lg font-bold text-white">{value}</p></div>)}</div>

    <GlassCard className="p-4 space-y-3"><h3 className="text-sm font-bold text-white">Ad Slots</h3>{ads.map((ad) => <div key={ad.id} className="rounded-xl border border-white/10 bg-card p-3 space-y-2">
      <div className="flex items-center justify-between"><span className="text-xs font-bold text-muted">Slot {ad.slot_number}</span><label className="flex items-center gap-2 text-xs text-white"><span>Active</span><input type="checkbox" checked={ad.active} onChange={(e) => setAds(ads.map((item) => item.id === ad.id ? { ...item, active: e.target.checked } : item))} /></label></div>
      <input value={ad.name} onChange={(e) => setAds(ads.map((item) => item.id === ad.id ? { ...item, name: e.target.value } : item))} className="input-field" />
      <div className="grid grid-cols-2 gap-2"><input type="number" min="0" step="0.01" value={ad.reward_amount} onChange={(e) => setAds(ads.map((item) => item.id === ad.id ? { ...item, reward_amount: Number(e.target.value) } : item))} className="input-field" /><input placeholder="Monetag placement ID" value={ad.monetag_placement_id ?? ''} onChange={(e) => setAds(ads.map((item) => item.id === ad.id ? { ...item, monetag_placement_id: e.target.value } : item))} className="input-field" /></div>
      <button onClick={() => saveSlot(ad)} className="w-full rounded-xl bg-white/5 border border-white/10 py-2 text-xs font-bold text-white">Save Slot</button>
    </div>)}</GlassCard>

    <GlassCard className="p-4"><h3 className="text-sm font-bold text-white mb-3">Recent Sessions</h3><div className="space-y-2">{sessions.slice(0, 20).map((session) => <div key={session.id} className="flex items-center justify-between gap-3 border-b border-white/5 pb-2 text-xs"><div className="min-w-0"><p className="font-mono text-white truncate">{session.id}</p><p className="text-muted">{new Date(session.started_at).toLocaleString()}</p></div><span className="shrink-0 text-muted">{session.status} · {formatFCX(session.reward_amount)} FCX</span></div>)}</div></GlassCard>
  </div>;
}

// ─── Notifications ────────────────────────────────────────────────────────────

type NotifType = 'info' | 'success' | 'warning' | 'error' | 'reward' | 'system';

const NOTIF_TYPE_OPTIONS: { value: NotifType; label: string; color: string }[] = [
  { value: 'info',    label: 'Info',    color: 'text-brand-cyan' },
  { value: 'success', label: 'Success', color: 'text-brand-success' },
  { value: 'warning', label: 'Warning', color: 'text-brand-violet' },
  { value: 'error',   label: 'Error',   color: 'text-brand-violet' },
  { value: 'reward',  label: 'Reward',  color: 'text-brand-violet' },
  { value: 'system',  label: 'System',  color: 'text-muted' },
];

interface SentRecord {
  id: string;
  title: string;
  body?: string;
  type: NotifType;
  target: string;
  sent: number;
  at: string;
}

function NotificationsTab() {
  const [title, setTitle]       = useState('');
  const [body, setBody]         = useState('');
  const [type, setType]         = useState<NotifType>('info');
  const [actionUrl, setActionUrl] = useState('');
  const [targetMode, setTargetMode] = useState<'all' | 'user'>('all');
  const [targetUserId, setTargetUserId] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [searchResults, setSearchResults] = useState<Profile[]>([]);
  const [selectedUser, setSelectedUser] = useState<Profile | null>(null);
  const [sending, setSending]   = useState(false);
  const [history, setHistory]   = useState<SentRecord[]>([]);

  // Live user search
  useEffect(() => {
    if (targetMode !== 'user' || !userSearch.trim()) { setSearchResults([]); return; }
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('profiles')
        .select('id, first_name, username, wallet_balance, mining_level, is_banned, total_earned, referral_count, total_tasks_done, streak_days')
        .or(`username.ilike.%${userSearch}%,first_name.ilike.%${userSearch}%`)
        .limit(8);
      setSearchResults((data as Profile[]) ?? []);
    }, 300);
    return () => clearTimeout(t);
  }, [userSearch, targetMode]);

  async function send() {
    if (!title.trim()) { showToast('error', 'Title is required'); return; }
    if (targetMode === 'user' && !selectedUser) { showToast('error', 'Select a user first'); return; }

    setSending(true);
    haptic('medium');
    try {
      const session = (await supabase.auth.getSession()).data.session;
      if (!session) { showToast('error', 'Not authenticated'); return; }

      const payload: Record<string, unknown> = { title, body, type, action_url: actionUrl };
      if (targetMode === 'user' && selectedUser) {
        payload.target_user_id = selectedUser.id;
      }

      const res = await fetch(apiUrl('/api/admin/notifications/broadcast'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) { showToast('error', data.error ?? 'Send failed'); return; }

      hapticNotify('success');
      const record: SentRecord = {
        id: crypto.randomUUID(),
        title,
        body,
        type,
        target: targetMode === 'all' ? 'All Users' : (selectedUser?.first_name || selectedUser?.username || 'User'),
        sent: data.sent as number,
        at: new Date().toISOString(),
      };
      setHistory((h) => [record, ...h].slice(0, 20));
      showToast('success', `Sent to ${data.sent} user${data.sent !== 1 ? 's' : ''}`);

      // Reset form
      setTitle('');
      setBody('');
      setType('info');
      setActionUrl('');
      setSelectedUser(null);
      setUserSearch('');
      setTargetMode('all');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Send failed');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <Suspense fallback={<div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-xs text-muted">Loading Telegram broadcast tools…</div>}>
        <AdminTelegramBroadcast />
      </Suspense>

      {/* Compose */}
      <GlassCard className="p-5 space-y-4">
        <h3 className="text-sm font-bold text-muted uppercase tracking-widest flex items-center gap-2">
          <Bell className="w-4 h-4" /> In-App Notifications
        </h3>

        {/* Target */}
        <div className="space-y-2">
          <p className="text-xs font-bold text-muted">Send To</p>
          <div className="flex gap-2">
            {(['all', 'user'] as const).map((m) => (
              <button
                key={m}
                onClick={() => { haptic('light'); setTargetMode(m); setSelectedUser(null); setUserSearch(''); }}
                className={`flex-1 py-2.5 rounded-xl text-xs font-bold border transition-all ${
                  targetMode === m
                    ? 'bg-btn border-cardLine text-white '
                    : 'bg-white/5 border-white/10 text-muted'
                }`}
              >
                {m === 'all' ? '🌐 All Users' : '👤 Specific User'}
              </button>
            ))}
          </div>

          {targetMode === 'user' && (
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={userSearch}
                  onChange={(e) => { setUserSearch(e.target.value); setSelectedUser(null); }}
                  placeholder="Search by name or username…"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/5 border border-white/10 focus:border-cardLine outline-none text-white text-sm"
                />
              </div>
              {searchResults.length > 0 && !selectedUser && (
                <div className="space-y-1 max-h-40 overflow-y-auto rounded-xl border border-white/10 bg-card">
                  {searchResults.map((u) => (
                    <button
                      key={u.id}
                      onClick={() => { haptic('light'); setSelectedUser(u); setUserSearch(u.first_name || u.username || ''); setSearchResults([]); }}
                      className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-white/5 transition-colors text-left"
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cardRaised text-sm font-bold text-white">
                        {(u.first_name?.[0] || u.username?.[0] || '?').toUpperCase()}
                      </div>
                      <div>
                        <p className="text-sm font-bold text-white">{u.first_name || u.username || 'Unknown'}</p>

                        {u.username && <p className="text-xs text-muted">@{u.username}</p>}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {selectedUser && (
                <div className="flex items-center gap-3 bg-brand-violet/15 border border-cardLine rounded-xl px-3 py-2">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cardRaised text-sm font-bold text-white">
                    {(selectedUser.first_name?.[0] || selectedUser.username?.[0] || '?').toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-white truncate">{selectedUser.first_name || selectedUser.username}</p>
                    {selectedUser.username && <p className="text-xs text-muted">@{selectedUser.username}</p>}
                  </div>
                  <button onClick={() => { setSelectedUser(null); setUserSearch(''); }} className="text-muted hover:text-white transition-colors">
                    <XCircle className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Type */}
        <div className="space-y-2">
          <p className="text-xs font-bold text-muted">Type</p>
          <div className="flex gap-2 flex-wrap">
            {NOTIF_TYPE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                onClick={() => { haptic('light'); setType(opt.value); }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-all ${
                  type === opt.value
                    ? `bg-white/10 border-white/30 ${opt.color}`
                    : 'bg-white/5 border-white/10 text-muted'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Title */}
        <div className="space-y-1">
          <label className="text-xs font-bold text-muted">Title <span className="text-brand-violet">*</span></label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Notification title…"
            maxLength={120}
            className="w-full px-4 py-3 rounded-xl bg-card border border-white/10 focus:border-cardLine outline-none text-white font-bold text-sm"
          />
        </div>

        {/* Body */}
        <div className="space-y-1">
          <label className="text-xs font-bold text-muted">Message (optional)</label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Notification body text…"
            rows={3}
            maxLength={500}
            className="w-full px-4 py-3 rounded-xl bg-card border border-white/10 focus:border-cardLine outline-none text-white text-sm resize-none"
          />
        </div>

        {/* Action URL */}
        <div className="space-y-1">
          <label className="text-xs font-bold text-muted">Action URL (optional)</label>
          <input
            value={actionUrl}
            onChange={(e) => setActionUrl(e.target.value)}
            placeholder="https://…"
            className="w-full px-4 py-3 rounded-xl bg-card border border-white/10 focus:border-cardLine outline-none text-white text-sm"
          />
        </div>

        {/* Preview */}
        {title && (
          <div className="bg-card rounded-xl p-4 border border-white/5 space-y-1">
            <p className="text-xs text-muted font-bold uppercase tracking-widest mb-2">Preview</p>
            <div className="flex items-start gap-3">
              <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                type === 'success' ? 'bg-brand-success/20' :
                type === 'error'   ? 'bg-brand-violet/20' :
                type === 'warning' ? 'bg-brand-violet/20' :
                type === 'reward'  ? 'bg-brand-violet/15' :
                type === 'system'  ? 'bg-white/10' :
                'bg-brand-violet/15'
              }`}>
                <Bell className={`w-4 h-4 ${NOTIF_TYPE_OPTIONS.find(o => o.value === type)?.color ?? 'text-brand-cyan'}`} />
              </div>
              <div>
                <p className="text-sm font-bold text-white">{title}</p>
                {body && <p className="text-xs text-muted mt-0.5">{body}</p>}
              </div>
            </div>
          </div>
        )}

        <button
          onClick={send}
          disabled={sending || !title.trim() || (targetMode === 'user' && !selectedUser)}
          className="w-full py-4 rounded-2xl bg-btn text-white font-bold text-base flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition-all "
        >
          <Send className="w-5 h-5" />
          {sending ? 'Sending…' : targetMode === 'all' ? 'Broadcast to All Users' : 'Send to User'}
        </button>
      </GlassCard>

      {/* History */}
      {history.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-xs font-bold text-muted uppercase tracking-widest">Sent This Session</h3>
          {history.map((rec) => (
            <GlassCard key={rec.id} className="p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-white text-sm truncate">{rec.title}</p>
                  {rec.body && <p className="text-xs text-muted mt-0.5 line-clamp-2">{rec.body}</p>}
                </div>
                <Badge
                  color={rec.type === 'success' ? 'success' : rec.type === 'error' ? 'error' : rec.type === 'warning' ? 'warning' : rec.type === 'reward' ? 'accent' : 'neutral'}
                  size="sm"
                >
                  {rec.type}
                </Badge>
              </div>
              <div className="flex items-center gap-3 text-xs text-muted">
                <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {rec.target}</span>
                <span className="flex items-center gap-1"><CheckCircle className="w-3 h-3 text-brand-success" /> {rec.sent} sent</span>
                <span className="ml-auto">{timeAgo(rec.at)}</span>
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Swaps Tab ──────────────────────────────────────────────────────────────

function SwapsTab() {
  const [swaps, setSwaps] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('pending');

  const load = useCallback(async () => {
    setLoading(true);
    let query = supabase.from('swap_requests').select('*, profiles:user_id(first_name, username, photo_url)');
    if (filter !== 'all') query = query.eq('status', filter);
    const { data } = await query.order('created_at', { ascending: false }).limit(50);
    setSwaps((data as any[] ?? []));
    setLoading(false);
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const handleAction = useCallback(async (swapId: string, action: 'approve' | 'reject') => {
    try {
      const session = (await supabase.auth.getSession()).data.session;
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-process-swap`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
          body: JSON.stringify({ swap_id: swapId, action }),
        }
      );
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Action failed');
      hapticNotify('success');
      showToast('success', `Swap ${action === 'approve' ? 'Approved' : 'Rejected'}`, '');
      load();
    } catch (err) {
      hapticNotify('error');
      showToast('error', 'Failed', err instanceof Error ? err.message : 'Action failed');
    }
  }, [load]);

  if (loading) return <SkeletonList count={4} />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-white">Swap Requests</h2>
        <div className="flex gap-1.5">
          {['pending', 'approved', 'rejected', 'all'].map(f => (
            <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-lg text-[10px] font-bold border ${filter === f ? 'bg-brand-violet/15 border-cardLine text-brand-violet' : 'bg-white/5 border-white/10 text-muted'}`}>{f}</button>
          ))}
        </div>
      </div>

      {swaps.length === 0 ? (
        <GlassCard className="p-8 text-center">
          <Repeat className="w-10 h-10 mx-auto text-muted mb-3" />
          <p className="text-sm font-bold text-white">No swap requests</p>
        </GlassCard>
      ) : (
        <div className="space-y-3">
          {swaps.map((s: any) => (
            <GlassCard key={s.id} className="p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`flex h-10 w-10 items-center justify-center rounded-full ${s.status === 'approved' ? 'bg-brand-success/15' : 'bg-brand-violet/15'}`}>
                    <Repeat className={`h-5 w-5 ${s.status === 'approved' ? 'text-brand-success' : 'text-brand-violet'}`} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">{s.profiles?.first_name || s.profiles?.username || 'Unknown'}</p>
                    <p className="text-xs text-muted">{formatFCX(s.fcx_amount)} FCX → {s.target_currency.toUpperCase()}</p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <Badge color={s.status === 'approved' ? 'success' : s.status === 'rejected' ? 'error' : 'warning'}>{s.status}</Badge>
                  <p className="text-xs text-muted mt-1">{timeAgo(s.created_at)}</p>
                </div>
              </div>

              {s.status === 'pending' && (
                <div className="flex gap-2 mt-4 pt-3 border-t border-white/10">
                  <button onClick={() => handleAction(s.id, 'approve')} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-btn py-2.5 text-xs font-bold text-white"><CheckCircle className="w-4 h-4" /> Approve</button>
                  <button onClick={() => handleAction(s.id, 'reject')} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-cardLine bg-cardRaised py-2.5 text-xs font-bold text-white"><XCircle className="w-4 h-4" /> Reject</button>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 mt-3 text-[10px]">
                <div className="p-2 rounded-lg bg-white/5"><span className="text-muted block">Rate</span><span className="text-white font-bold">1 FCX = ${s.exchange_rate}</span></div>
                <div className="p-2 rounded-lg bg-white/5"><span className="text-muted block">Fee</span><span className="text-white font-bold">{formatFCX(s.fee)} FCX</span></div>
                <div className="p-2 rounded-lg bg-white/5"><span className="text-muted block">Receive</span><span className="text-white font-bold">≈ {formatUSD(s.estimated_usd)}</span></div>
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}

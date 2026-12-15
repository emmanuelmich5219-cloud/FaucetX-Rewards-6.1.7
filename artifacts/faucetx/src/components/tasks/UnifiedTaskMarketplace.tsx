import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CircleCheck as CheckCircle2, Clock3, ExternalLink, FileText, Image as ImageIcon, ListChecks, LockKeyhole, RefreshCw, Search, ShieldCheck, Upload } from 'lucide-react';
import { FCXAmount } from '../FCXAmount';
import { Badge, EmptyState } from '../ui';
import { showToast } from '../ui/Toast';
import { useAuth } from '../../lib/auth';
import { formatFCX, formatUSD } from '../../lib/format';
import { haptic, openExternalLink } from '../../lib/telegram';
import { apiUrl } from '../../lib/apiBase';
import { supabase } from '../../lib/supabase';
import {
  detectCountryCode,
  detectDeviceType,
  markTaskActionOpened,
  startTaskSession,
  submitTaskProof,
  verifyTaskSession,
} from '../../lib/tasks';
import type { SponsoredTask, TaskCompletion, TaskSession } from '../../lib/types';
import {
  getOfferwallMeLaunchTicket,
  OfferwallMeReward,
  OfferwallMeTask,
  OfferwallMeTaskRequestError,
  OfferwallMeTaskSession,
  startOfferwallMeTask,
  submitOfferwallMeTaskProof,
} from '../../lib/offerwallMeTasks';

type MarketplaceView = 'available' | 'submissions' | 'approved';

interface Props {
  view: MarketplaceView;
  tasks: SponsoredTask[];
  sessions: TaskSession[];
  completions: TaskCompletion[];
  offerwallTasks: OfferwallMeTask[];
  offerwallSessions: OfferwallMeTaskSession[];
  offerwallRewards: OfferwallMeReward[];
  offerwallError: string | null;
  offerwallLoading: boolean;
  serverNow: string;
  token: string | null;
  onRefresh: () => Promise<void>;
}

type SelectedTask =
  | { source: 'faucetx'; task: SponsoredTask }
  | { source: 'offerwallme'; task: OfferwallMeTask };

interface CardTask {
  key: string;
  source: 'faucetx' | 'offerwallme';
  title: string;
  image: string | null;
  provider: string;
  rewardFcx: number | null;
  rewardUsd: number | null;
  estimated: boolean;
  availability: string[];
  description?: string | null;
  retentionHours?: number;
  retentionText?: string;
  onOpen: () => void;
}

interface TaskStartFailure {
  message: string;
  retryable: boolean;
}

interface TelegramBotSession {
  sessionId: string;
  botUrl: string;
  botUsername: string;
  expiresAt: string;
  objective: string;
  actionDescription: string | null;
  status: string;
  attemptsRemaining: number | null;
}

function offerwallMeStartFailure(error: unknown): TaskStartFailure {
  const code = error instanceof OfferwallMeTaskRequestError
    ? error.code
    : error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      ? 'network_timeout'
      : error instanceof TypeError
        ? 'network_error'
        : 'provider_api_failure';
  const messages: Record<string, string> = {
    country_not_supported: "Offerwall.me doesn't currently offer this task in your country.",
    country_unavailable: "We couldn't verify your country. Please try again.",
    device_not_supported: "This task isn't available on your device.",
    task_unavailable: 'This task has expired or is no longer available.',
    invalid_task_configuration: "This task's provider configuration is invalid. Please choose another task.",
    provider_timeout: 'Offerwall.me took too long to respond. Please try again.',
    network_timeout: 'The request timed out. Please try again.',
    network_error: 'A network error prevented the request. Please try again.',
    provider_api_failure: "Offerwall.me is temporarily unavailable. Please try again.",
  };
  return {
    message: messages[code] ?? "Offerwall.me couldn't start this task. Please try again.",
    retryable: [
      'country_unavailable',
      'provider_timeout',
      'network_timeout',
      'network_error',
      'provider_api_failure',
    ].includes(code),
  };
}

function customProofMode(task: SponsoredTask): 'text' | 'image' | 'both' | null {
  const method = task.task_config?.verification.method ?? task.verification_method;
  if (method === 'manual') return task.task_config?.verification.proof_mode ?? 'image';
  if (method === 'screenshot_proof') return 'image';
  return null;
}

function latestSessions(sessions: TaskSession[]) {
  const latest: Record<string, TaskSession> = {};
  for (const session of sessions) {
    if (!latest[session.task_id]) latest[session.task_id] = session;
  }
  return latest;
}

function resultSession(data: unknown, fallback?: TaskSession): TaskSession | null {
  if (data && typeof data === 'object') {
    const value = data as Record<string, unknown>;
    const session = value.session ?? value;
    if (session && typeof session === 'object' && 'id' in session && typeof session.id === 'string') {
      return session as TaskSession;
    }
  }
  return fallback ?? null;
}

function makeProviderTask(session: OfferwallMeTaskSession): OfferwallMeTask {
  return {
    id: session.provider_task_id,
    title: session.title,
    provider: session.provider,
    image: session.image_url,
    description: session.instructions,
    instructions: session.instructions,
    rewardUnits: null,
    rewardAmount: session.provider_reward,
    estimatedFcx: session.estimated_fcx,
    duration: null,
    status: session.provider_status,
    devices: session.devices,
    countries: session.countries,
    launchTicket: null,
  };
}

function providerStatus(session: OfferwallMeTaskSession): string {
  if (session.status === 'expired') return 'Expired';
  if (session.status === 'submitting') return 'Submitting';
  if (session.status === 'submitted') return 'Submitted';
  return 'In progress';
}

function useTaskCountdown(expiresAt: string | null, serverNow: string) {
  const [remaining, setRemaining] = useState(0);
  const clock = useRef({ serverMs: Date.parse(serverNow), performanceMs: performance.now() });
  useEffect(() => {
    clock.current = { serverMs: Date.parse(serverNow), performanceMs: performance.now() };
  }, [serverNow]);
  useEffect(() => {
    if (!expiresAt) {
      setRemaining(0);
      return;
    }
    const deadline = Date.parse(expiresAt);
    const update = () => {
      const serverNowMs = clock.current.serverMs + performance.now() - clock.current.performanceMs;
      setRemaining(Math.max(0, deadline - serverNowMs));
    };
    update();
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [expiresAt, serverNow]);
  const totalSeconds = Math.ceil(remaining / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return {
    expired: Boolean(expiresAt) && remaining <= 0,
    label: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
  };
}

export function UnifiedTaskMarketplace({
  view,
  tasks,
  sessions,
  completions,
  offerwallTasks,
  offerwallSessions,
  offerwallRewards,
  offerwallError,
  offerwallLoading,
  serverNow,
  token,
  onRefresh,
}: Props) {
  const { profile, settings } = useAuth();
  const fcxUsdRate = settings?.exchange_rate_fcx_usd;
  const [selected, setSelected] = useState<SelectedTask | null>(null);
  const [localCustomSessions, setLocalCustomSessions] = useState<Record<string, TaskSession>>({});
  const [telegramBotSessions, setTelegramBotSessions] = useState<Record<string, TelegramBotSession>>({});
  const [botVerificationCode, setBotVerificationCode] = useState('');
  const [localOfferwallSessions, setLocalOfferwallSessions] = useState<Record<string, OfferwallMeTaskSession>>({});
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [startFailure, setStartFailure] = useState<TaskStartFailure | null>(null);
  const [proofText, setProofText] = useState('');
  const [proofImage, setProofImage] = useState<File | null>(null);
  const [proofFallback, setProofFallback] = useState(false);
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const [localServerNow, setLocalServerNow] = useState(serverNow);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dbSessions = useMemo(() => latestSessions(sessions), [sessions]);
  const effectiveSessions = { ...dbSessions, ...localCustomSessions };
  const partnerSessionsByTask = useMemo(() => {
    const byTask: Record<string, OfferwallMeTaskSession> = {};
    for (const session of offerwallSessions) byTask[session.provider_task_id] = session;
    return { ...byTask, ...localOfferwallSessions };
  }, [offerwallSessions, localOfferwallSessions]);
  const selectedCustomSession = selected?.source === 'faucetx'
    ? effectiveSessions[selected.task.id]
    : undefined;
  const selectedOfferwallSession = selected?.source === 'offerwallme'
    ? partnerSessionsByTask[selected.task.id]
    : undefined;
  const mode = selected?.source === 'faucetx' ? customProofMode(selected.task) : null;
  const automaticFallback = selected?.source === 'faucetx'
    && (selected.task.task_config?.verification.method ?? selected.task.verification_method) === 'automatic'
    && (proofFallback || Boolean(selectedCustomSession?.verification_data?.can_submit_proof));
  const proofConfiguration = automaticFallback ? 'image' : mode;
  const needsText = proofConfiguration === 'text' || proofConfiguration === 'both';
  const needsImage = proofConfiguration === 'image' || proofConfiguration === 'both';
  const isChannelCampaign = selected?.source === 'faucetx'
    && selected.task.task_config?.channel_campaign?.version === 1
    && selected.task.task_config.channel_campaign.campaign_type !== 'bot';
  const isBotCampaign = selected?.source === 'faucetx'
    && selected.task.task_config?.channel_campaign?.campaign_type === 'bot';
  const isGroupCampaign = isChannelCampaign
    && selected?.source === 'faucetx'
    && selected.task.task_config?.channel_campaign?.campaign_type === 'group';
  const retentionPending = isChannelCampaign && selectedCustomSession?.status === 'retention_pending';
  const countdown = useTaskCountdown(
    retentionPending
      ? selectedCustomSession?.retention_deadline ?? null
      : selectedCustomSession?.expires_at ?? selectedOfferwallSession?.expires_at ?? null,
    localServerNow,
  );
  const sessionExpired = !retentionPending && countdown.expired;
  const retentionReady = Boolean(retentionPending && countdown.expired);

  useEffect(() => setLocalServerNow(serverNow), [serverNow]);
  useEffect(() => {
    setProofText('');
    setProofImage(null);
    setBotVerificationCode('');
    setProofFallback(false);
    setPreviewUrl(null);
    setStartFailure(null);
  }, [selected]);

  useEffect(() => {
    if (!selectedCustomSession?.proof_url || !profile) {
      setPreviewUrl(null);
      return;
    }
    let active = true;
    void supabase.storage.from('task-proofs')
      .createSignedUrl(selectedCustomSession.proof_url, 5 * 60)
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          console.error('Unable to create task proof preview URL', error);
          setPreviewUrl(null);
          return;
        }
        setPreviewUrl(data.signedUrl);
      });
    return () => { active = false; };
  }, [profile, selectedCustomSession?.proof_url]);

  const completionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const completion of completions) {
      counts[completion.task_id] = (counts[completion.task_id] ?? 0) + 1;
    }
    return counts;
  }, [completions]);

  const availableCustomTasks = useMemo(() => tasks.filter((task) => {
    const completionCount = completionCounts[task.id] ?? 0;
    const maxRepeats = task.task_config?.reward.allow_repeats
      ? Math.max(1, task.task_config.reward.max_repeats ?? 1)
      : 1;
    if (completionCount >= maxRepeats) return false;
    const session = effectiveSessions[task.id];
    if (!session) return true;
    return session.status === 'rewarded' && completionCount < maxRepeats;
  }), [completionCounts, effectiveSessions, tasks]);

  const customItems: CardTask[] = view === 'available'
    ? availableCustomTasks.map((task) => ({
      key: `faucetx:${task.id}`,
      source: 'faucetx',
      title: task.title,
      image: task.banner_image,
      provider: task.task_config?.channel_campaign?.version === 1
        ? `Telegram ${task.task_config.channel_campaign.campaign_type ?? 'channel'} Campaign`
        : 'FaucetX',
      rewardFcx: task.reward_amount,
      rewardUsd: fcxUsdRate && fcxUsdRate > 0 ? task.reward_amount * fcxUsdRate : null,
      estimated: false,
      description: task.description,
      retentionHours: task.task_config?.channel_campaign?.version === 1
        && task.task_config.channel_campaign.retention_required !== false
        ? Number(task.task_config.channel_campaign.retention_hours ?? 48)
        : undefined,
      retentionText: task.task_config?.channel_campaign?.version === 1
        && task.task_config.channel_campaign.retention_required === false
        ? 'No wait — reward after membership verification'
        : undefined,
      availability: [
        ...(task.country_targeting?.length ? [task.country_targeting.join(', ')] : []),
        ...(task.device_targeting?.length ? [task.device_targeting.join(', ')] : []),
      ],
      onOpen: () => { setSelected({ source: 'faucetx', task }); },
    }))
    : [];
  const partnerItems: CardTask[] = view === 'available'
    ? offerwallTasks
      .filter((task) => !partnerSessionsByTask[task.id])
      .map((task) => ({
        key: `offerwallme:${task.id}`,
        source: 'offerwallme',
        title: task.title,
        image: task.image,
        provider: task.provider ?? 'Offerwall.me',
        rewardFcx: task.estimatedFcx,
        rewardUsd: task.estimatedFcx !== null && fcxUsdRate && fcxUsdRate > 0
          ? task.estimatedFcx * fcxUsdRate
          : null,
        estimated: true,
        availability: [...task.devices, ...task.countries],
        onOpen: () => { setSelected({ source: 'offerwallme', task }); },
      }))
    : [];

  const availableCards = [...customItems, ...partnerItems]
    .filter((item) => {
      if (!search.trim()) return true;
      const query = search.trim().toLowerCase();
      return item.title.toLowerCase().includes(query)
        || item.description?.toLowerCase().includes(query)
        || item.provider.toLowerCase().includes(query);
    });

  const customSubmissionCards = sessions
    .filter((session) => session.status !== 'rewarded')
    .map((session) => {
      const task = session.sponsored_tasks ?? tasks.find((candidate) => candidate.id === session.task_id) ?? null;
      if (!task) return null;
      return {
        key: `faucetx-session:${session.id}`,
        title: task.title,
        image: task.banner_image,
        provider: 'FaucetX',
        status: session.status.replaceAll('_', ' '),
        date: session.verification_started_at ?? session.created_at,
        reward: session.reward_amount ?? task.reward_amount,
        onOpen: () => setSelected({ source: 'faucetx', task }),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const partnerSubmissionCards = offerwallSessions.map((session) => {
    const task = offerwallTasks.find((item) => item.id === session.provider_task_id) ?? makeProviderTask(session);
    return {
      key: `offerwallme-session:${session.id}`,
      title: session.title,
      image: session.image_url,
      provider: session.provider ?? 'Offerwall.me',
      status: providerStatus(session),
      date: session.submitted_at ?? session.started_at,
      reward: session.estimated_fcx,
      onOpen: () => setSelected({ source: 'offerwallme', task }),
    };
  });
  const submissions = [...customSubmissionCards, ...partnerSubmissionCards]
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

  const customApprovedCards = completions
    .filter((completion) => completion.verified)
    .map((completion) => ({
      key: `faucetx-completion:${completion.id}`,
      title: completion.sponsored_tasks?.title ?? 'FaucetX task',
      image: completion.sponsored_tasks?.banner_image ?? null,
      provider: 'FaucetX',
      date: completion.created_at,
      reward: completion.reward_amount,
      status: 'Approved',
    }));
  const partnerApprovedCards = offerwallRewards
    .filter((reward) => reward.status === 'completed')
    .map((reward) => ({
      key: `offerwallme-reward:${reward.id}`,
      title: reward.offer_name ?? 'Offerwall.me reward',
      image: null,
      provider: `Offerwall.me${reward.offer_type ? ` · ${reward.offer_type}` : ''}`,
      date: reward.completed_at ?? reward.created_at,
      reward: reward.fcx_reward,
      status: 'Credited',
    }));
  const approvedItems = [...customApprovedCards, ...partnerApprovedCards]
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

  const detailTitle = selected?.task.title ?? '';
  const detailImage = selected?.source === 'faucetx'
    ? selected.task.banner_image
    : selected?.task.image;
  const detailProvider = selected?.source === 'faucetx'
    ? selected.task.task_config?.channel_campaign?.version === 1
      ? `Telegram ${selected.task.task_config.channel_campaign.campaign_type ?? 'channel'} Campaign`
      : 'FaucetX'
    : selected?.task.provider ?? 'Offerwall.me';
  const detailReward = selected?.source === 'faucetx'
    ? selected.task.reward_amount
    : selected?.task.estimatedFcx ?? null;
  const detailUsd = detailReward !== null && detailReward !== undefined && fcxUsdRate && fcxUsdRate > 0
    ? detailReward * fcxUsdRate
    : null;
  const instructions = selected?.source === 'faucetx'
    ? selected.task.instructions || selected.task.description
    : selected?.task.instructions;

  async function startSelectedTask() {
    if (!selected) return;
    setBusy(true);
    setStartFailure(null);
    haptic('medium');
    try {
      if (selected.source === 'faucetx') {
        const groupCampaign = selected.task.task_config?.channel_campaign?.campaign_type === 'group';
        const botCampaign = selected.task.task_config?.channel_campaign?.campaign_type === 'bot';
        const response = botCampaign
          ? await supabase.functions.invoke('telegram-bot-campaign', {
            body: {
              action: 'start',
              task_id: selected.task.id,
              country_code: detectCountryCode() ?? null,
              device_type: detectDeviceType() ?? null,
            },
          })
          : groupCampaign
          ? await supabase.functions.invoke('telegram-channel-campaign', {
            body: {
              action: 'start_group',
              task_id: selected.task.id,
              country_code: detectCountryCode() ?? null,
              device_type: detectDeviceType() ?? null,
            },
          })
          : await startTaskSession(
            selected.task.id,
            detectCountryCode(),
            detectDeviceType(),
          );
        const { data, error } = response;
        if (error) throw error;
        const result = data && typeof data === 'object' ? data as Record<string, unknown> : null;
        if (!result?.success) {
          throw new Error(typeof result?.error === 'string' ? result.error : 'Task could not be started.');
        }
        const taskSession = resultSession(data);
        if (botCampaign) {
          if (
            typeof result.session_id !== 'string' ||
            typeof result.bot_url !== 'string' ||
            typeof result.bot_username !== 'string' ||
            typeof result.expires_at !== 'string'
          ) throw new Error('Secure advertiser bot start information was not returned.');
          const botSession: TelegramBotSession = {
            sessionId: result.session_id,
            botUrl: result.bot_url,
            botUsername: result.bot_username,
            expiresAt: result.expires_at,
            objective: typeof result.objective === 'string' ? result.objective : 'start_bot',
            actionDescription: typeof result.action_description === 'string' ? result.action_description : null,
            status: 'pending',
            attemptsRemaining: 5,
          };
          setTelegramBotSessions((previous) => ({ ...previous, [selected.task.id]: botSession }));
          const botTaskSession = {
            id: botSession.sessionId,
            task_id: selected.task.id,
            user_id: profile?.id ?? '',
            status: 'in_progress',
            verification_data: null,
            proof_url: null,
            started_at: new Date().toISOString(),
            action_opened_at: null,
            verification_started_at: null,
            verified_at: null,
            rewarded_at: null,
            expires_at: botSession.expiresAt,
            attempt_count: 0,
            last_error: null,
            last_error_code: null,
            review_note: null,
            repeat_number: 1,
            completion_id: null,
            created_at: new Date().toISOString(),
          } as TaskSession;
          setLocalCustomSessions((previous) => ({ ...previous, [selected.task.id]: botTaskSession }));
          openExternalLink(botSession.botUrl);
          showToast('success', 'Bot campaign started', 'Open the advertiser bot, complete the requested action, then return here and enter its FaucetX code.');
        } else {
          if (!taskSession) throw new Error('Task session was not returned by the server.');
        setLocalCustomSessions((previous) => ({ ...previous, [selected.task.id]: taskSession }));
        if (typeof result.serverNow === 'string') setLocalServerNow(result.serverNow);
        showToast(
          'success',
          'Task started',
          groupCampaign
            ? 'Membership was checked before starting. Join the group, then verify your membership.'
            : 'Your 24-hour task deadline has started. You can submit proof as soon as it is ready.',
        );
        }
      } else {
        if (!token) throw new Error('Sign in again to start this Offerwall.me task.');
        const result = await startOfferwallMeTask(token, selected.task.id);
        setLocalOfferwallSessions((previous) => ({
          ...previous,
          [selected.task.id]: result.session,
        }));
        setLocalServerNow(result.serverNow);
        showToast('success', 'Task started', 'Your 24-hour task deadline has started.');
      }
      await onRefresh();
    } catch (error) {
      if (selected.source === 'offerwallme') {
        const failure = offerwallMeStartFailure(error);
        setStartFailure(failure);
        showToast('error', 'Unable to start task', failure.message);
      } else {
        showToast('error', 'Unable to start task', error instanceof Error ? error.message : 'Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function openSelectedTask() {
    if (!selected) return;
    setBusy(true);
    try {
      if (selected.source === 'faucetx') {
        if (isBotCampaign) {
          const botSession = telegramBotSessions[selected.task.id];
          if (!botSession) throw new Error('Advertiser bot session is unavailable.');
          openExternalLink(botSession.botUrl);
          return;
        }
        if (!selectedCustomSession || !selected.task.url) return;
        const { data, error } = await markTaskActionOpened(selectedCustomSession.id);
        if (error) throw error;
        const openedSession = resultSession(data, selectedCustomSession);
        if (openedSession) {
          setLocalCustomSessions((previous) => ({ ...previous, [selected.task.id]: openedSession }));
        }
        openExternalLink(selected.task.url);
      } else if (selected.source === 'offerwallme') {
        if (!token || !selectedOfferwallSession) throw new Error('Offerwall.me task session is unavailable.');
        const ticket = selected.task.launchTicket
          ?? await getOfferwallMeLaunchTicket(token, selectedOfferwallSession.id);
        openExternalLink(apiUrl(`/api/offerwallme/api/launch?ticket=${encodeURIComponent(ticket)}`));
      }
    } catch (error) {
      showToast('error', 'Unable to open task', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resumeTelegramBotTask() {
    if (!selected || selected.source !== 'faucetx' || !isBotCampaign || !selectedCustomSession) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('telegram-bot-campaign', {
        body: { action: 'resume', session_id: selectedCustomSession.id },
      });
      if (error) throw new Error(error.message || 'Could not resume the Bot campaign session.');
      const result = data as Record<string, unknown> | null;
      if (result?.success !== true || typeof result.bot_url !== 'string' ||
        typeof result.expires_at !== 'string' || typeof result.bot_username !== 'string') {
        throw new Error(typeof result?.error === 'string' ? result.error : 'Bot campaign session is unavailable.');
      }
      setTelegramBotSessions((previous) => ({
        ...previous,
        [selected.task.id]: {
          sessionId: selectedCustomSession.id,
          botUrl: result.bot_url as string,
          botUsername: result.bot_username as string,
          expiresAt: result.expires_at as string,
          objective: typeof result.objective === 'string' ? result.objective : 'start_bot',
          actionDescription: typeof result.action_description === 'string' ? result.action_description : null,
          status: typeof result.status === 'string' ? result.status : 'pending',
          attemptsRemaining: typeof result.attempts_remaining === 'number' ? result.attempts_remaining : null,
        },
      }));
      if (result.task_session_status === 'rewarded' || result.task_session_status === 'rejected' || result.task_session_status === 'expired') {
        setLocalCustomSessions((previous) => ({
          ...previous,
          [selected.task.id]: {
            ...selectedCustomSession,
            status: result.task_session_status as TaskSession['status'],
          },
        }));
      }
      showToast('success', 'Bot session ready', 'The secure start link has been restored.');
    } catch (error) {
      showToast('error', 'Unable to resume task', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function uploadImageProof(sessionId: string) {
    if (!proofImage || !profile) throw new Error('Choose a screenshot before submitting.');
    const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowedTypes.has(proofImage.type)) {
      throw new Error('Choose a JPEG, PNG, or WebP screenshot.');
    }
    if (proofImage.size > 5 * 1024 * 1024) {
      throw new Error('Screenshots must be 5 MB or smaller.');
    }
    const extension = proofImage.type === 'image/jpeg' ? 'jpg' : proofImage.type.split('/')[1];
    const path = `${profile.id}/${sessionId}/${crypto.randomUUID()}.${extension}`;
    const { error } = await supabase.storage.from('task-proofs').upload(path, proofImage, {
      contentType: proofImage.type,
      upsert: false,
    });
    if (error) throw error;
    return path;
  }

  async function submitCustomProof() {
    if (!selected || selected.source !== 'faucetx' || !selectedCustomSession) return;
    setBusy(true);
    try {
      let data: unknown;
      if (isChannelCampaign) {
        const action = selectedCustomSession.status === 'retention_pending' ? 'verify_retention' : 'verify_initial';
        const response = await supabase.functions.invoke('telegram-channel-campaign', {
          body: { action, session_id: selectedCustomSession.id },
        });
        const result = response.data && typeof response.data === 'object'
          ? response.data as Record<string, unknown>
          : {};
        const persistedRejection = result.status === 'rejected';
        if (response.error || (result.success !== true && !persistedRejection)) {
          throw new Error(typeof result.error === 'string'
            ? result.error
            : response.error?.message ?? 'Telegram membership could not be verified.');
        }

        data = {
          ...result,
          session: {
            ...selectedCustomSession,
            status: result.status,
            membership_verified_at: result.membership_verified_at ?? selectedCustomSession.membership_verified_at,
            retention_deadline: result.retention_deadline ?? selectedCustomSession.retention_deadline,
            retention_last_checked_at: result.retention_last_checked_at ?? selectedCustomSession.retention_last_checked_at,
            rewarded_at: result.status === 'rewarded' ? new Date().toISOString() : selectedCustomSession.rewarded_at,
            reward_amount: result.reward ?? selectedCustomSession.reward_amount,
            last_error: typeof result.error === 'string' ? result.error : null,
          },
        };
      } else if (proofConfiguration) {
        const path = needsImage ? await uploadImageProof(selectedCustomSession.id) : null;
        const response = await submitTaskProof(
          selectedCustomSession.id,
          needsText ? proofText : null,
          path,
        );
        if (response.error) throw response.error;
        data = response.data;
      } else {
        const method = selected.task.task_config?.verification.method ?? selected.task.verification_method;
        const verificationData: Record<string, unknown> = {};
        if (method === 'secret_code') {
          if (!proofText.trim()) throw new Error('Enter the secret code before verifying.');
          verificationData.secret_code = proofText.trim();
        }
        if (method === 'automatic' && selected.task.category === 'telegram_join') {
          const response = await supabase.functions.invoke('verify-task', {
            body: { action: 'verify', session_id: selectedCustomSession.id },
          });
          if (response.error) throw response.error;
          data = response.data;
        } else {
          const response = await verifyTaskSession(selectedCustomSession.id, verificationData);
          if (response.error) throw response.error;
          data = response.data;
        }
      }

      const updated = resultSession(data, selectedCustomSession);
      if (!updated) throw new Error('The task verification response was invalid.');
      const responseObject = data && typeof data === 'object' ? data as Record<string, unknown> : {};
      const canSubmitProof = responseObject.can_submit_proof === true
        || updated.verification_data?.can_submit_proof === true;
      if (canSubmitProof && selected.task.task_config?.verification.method === 'automatic') {
        updated.verification_data = { ...updated.verification_data, can_submit_proof: true };
        setProofFallback(true);
      }
      setLocalCustomSessions((previous) => ({ ...previous, [selected.task.id]: updated }));
      if (updated.status === 'pending_review') {
        showToast('success', 'Proof submitted', 'Your proof is pending FaucetX admin review.');
      } else if (updated.status === 'retention_pending') {
        const hours = Number(selected.task.task_config?.channel_campaign?.retention_hours ?? 48);
        showToast('success', 'Membership verified', `Stay in the channel for ${hours} hours, then recheck membership to claim your reward.`);
      } else if (updated.status === 'rewarded' || updated.status === 'verified') {
        showToast('success', 'Task approved', 'The authoritative FaucetX workflow confirmed your reward.');
      } else if (canSubmitProof) {
        showToast('info', 'Proof needed', 'Automatic verification is unavailable. Submit a screenshot for review.');
      } else if (updated.last_error) {
        showToast('warning', 'Verification incomplete', updated.last_error);
      }
      await onRefresh();
    } catch (error) {
      showToast('error', 'Unable to submit proof', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submitTelegramBotCode() {
    if (!selected || selected.source !== 'faucetx' || !isBotCampaign) return;
    const task = selected.task;
    const botSession = telegramBotSessions[task.id];
    if (!botSession) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('telegram-bot-campaign', {
        body: {
          action: 'submit_code',
          session_id: botSession.sessionId,
          code: botVerificationCode,
        },
      });
      if (error) throw new Error(error.message || 'Code verification failed.');
      const result = data as {
        success?: boolean;
        status?: string;
        attempts_remaining?: number;
        verification_status?: string;
        error_code?: string;
        error?: string;
        reward?: number;
      } | null;
      if (result?.status === 'rewarded') {
        setTelegramBotSessions((previous) => ({
          ...previous,
          [task.id]: { ...botSession, status: 'rewarded' },
        }));
        setLocalCustomSessions((previous) => {
          const current = previous[task.id];
          return current ? {
            ...previous,
            [task.id]: {
              ...current,
              status: 'rewarded',
              rewarded_at: new Date().toISOString(),
              reward_amount: typeof result.reward === 'number' ? result.reward : task.reward_amount,
            },
          } : previous;
        });
        setBotVerificationCode('');
        showToast('success', 'Bot campaign verified', 'Both verification checks passed. Your reward was credited.');
        await onRefresh();
        return;
      }
      if (result?.success !== true && result?.error_code !== 'incorrect_code' && result?.error_code !== 'attempt_limit') {
        throw new Error(typeof result?.error === 'string' ? result.error : 'Verification could not be completed.');
      }
      const attemptsRemaining = typeof result.attempts_remaining === 'number'
        ? result.attempts_remaining
        : result.error_code === 'attempt_limit' ? 0 : botSession.attemptsRemaining;
      const state = result.error_code === 'incorrect_code'
        ? result.verification_status ?? botSession.status
        : result.status ?? botSession.status;
      setTelegramBotSessions((previous) => ({
        ...previous,
        [task.id]: { ...botSession, attemptsRemaining, status: attemptsRemaining === 0 ? 'rejected' : state },
      }));
      if (result.error_code === 'incorrect_code') {
        showToast('error', 'Incorrect code', `${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} remaining.`);
      } else {
        showToast('info', 'Code accepted', 'Waiting for the advertiser bot’s authenticated callback.');
      }
      await onRefresh();
    } catch (error) {
      showToast('error', 'Bot verification failed', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submitOfferwallProof() {
    if (!selected || selected.source !== 'offerwallme' || !selectedOfferwallSession || !token) return;
    if (!proofText.trim()) {
      showToast('error', 'Proof required', 'Enter the text proof requested by Offerwall.me.');
      return;
    }
    setBusy(true);
    try {
      const response = await submitOfferwallMeTaskProof(token, selectedOfferwallSession.id, proofText);
      setLocalOfferwallSessions((previous) => ({
        ...previous,
        [selected.task.id]: {
          ...selectedOfferwallSession,
          status: 'submitted',
          proof_text: proofText.trim(),
          provider_status: response.status,
          provider_message: response.message,
          submitted_at: new Date().toISOString(),
        },
      }));
      showToast('success', 'Proof sent to Offerwall.me', 'FCX is credited only after the provider sends a verified postback.');
      await onRefresh();
    } catch (error) {
      showToast('error', 'Unable to submit proof', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (selected) {
    const sessionStatus = selected.source === 'faucetx'
      ? selectedCustomSession?.status
      : selectedOfferwallSession?.status;
    const detailSession = selected.source === 'faucetx'
      ? selectedCustomSession
      : selectedOfferwallSession;
    const botSession = isBotCampaign && selected.source === 'faucetx'
      ? telegramBotSessions[selected.task.id]
      : undefined;
    const canStart = !detailSession;
    const hasManualForm = selected.source === 'offerwallme'
      ? selectedOfferwallSession?.status === 'started'
      : Boolean(selectedCustomSession && (proofConfiguration || sessionStatus === 'in_progress' || sessionStatus === 'verification_failed'));
    const canSubmit = !sessionExpired
      && (selected.source === 'offerwallme'
        ? selectedOfferwallSession?.status === 'started'
        : Boolean(selectedCustomSession && (proofConfiguration || sessionStatus === 'in_progress' || sessionStatus === 'verification_failed')));
    const taskUrl = selected.source === 'faucetx' && !isBotCampaign ? selected.task.url : null;
    const sourceInstructions = instructions?.trim() ?? '';

    return (
      <div className="space-y-4 animate-in slide-in-from-right-4 duration-300">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => { haptic('light'); setSelected(null); }}
            aria-label={`Back to ${view} tasks`}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.04] text-white"
          ><ArrowLeft className="h-5 w-5" /></button>
          <div className="min-w-0 flex-1">
            <p className="text-xs uppercase tracking-[.18em] text-muted">Task details</p>
            <h1 className="truncate text-lg font-bold text-white">{detailTitle}</h1>
          </div>
        </div>

        <article className="overflow-hidden rounded-2xl border border-white/[0.08] bg-card">
          <div className="aspect-[16/8] w-full overflow-hidden bg-cardRaised">
            {detailImage && !failedImages.has(`${selected.source}:${selected.task.id}`)
              ? <img
                src={detailImage}
                alt={`${detailTitle} task image`}
                onError={() => setFailedImages((previous) => new Set(previous).add(`${selected.source}:${selected.task.id}`))}
                className="h-full w-full object-cover"
              />
              : <div className="flex h-full items-center justify-center bg-card text-sm font-semibold text-muted">{detailProvider}</div>}
          </div>
          <div className="space-y-4 p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-brand-cyan">{detailProvider}</p>
                <h2 className="mt-1 text-xl font-bold leading-snug text-white">{detailTitle}</h2>
              </div>
              {sessionStatus && <Badge color={sessionStatus === 'rewarded' || sessionStatus === 'submitted' ? 'success' : 'warning'} size="sm">{sessionStatus.replaceAll('_', ' ')}</Badge>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-tealLine/15 bg-brand-cyan/[0.05] p-3">
                <p className="text-xs text-muted">{selected.source === 'offerwallme' ? 'Estimated reward' : 'Reward'}</p>
                {detailReward !== null && detailReward !== undefined
                  ? <FCXAmount amount={detailReward} size={17} prefix={selected.source === 'offerwallme' ? '~' : '+'} className="mt-1 text-base font-bold text-brand-cyan" />
                  : <p className="mt-1 text-sm font-semibold text-muted">Provider estimate unavailable</p>}
                {detailUsd !== null && <p className="mt-1 text-xs text-muted">~{formatUSD(detailUsd)}</p>}
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
                <p className="text-xs text-muted">Provider</p>
                <p className="mt-1 text-sm font-semibold text-white">{detailProvider}</p>
              </div>
            </div>
            {selected.source === 'offerwallme' && selected.task.rewardAmount && (
              <p className="text-xs leading-5 text-muted">
                Provider amount: {selected.task.rewardAmount}. FCX is an estimate based on current reward settings; the final amount is calculated by the verified postback.
              </p>
            )}
            {isChannelCampaign && (
              <div className="rounded-xl border border-brand-success/20 bg-brand-success/5 p-3 text-sm text-muted">
                {selected.task.task_config?.channel_campaign?.retention_required === false
                  ? `There is no waiting period. The reward is credited only after the server successfully verifies your ${isGroupCampaign ? 'group' : 'channel'} membership.`
                  : `Remain a ${isGroupCampaign ? 'group' : 'channel'} member for ${Number(selected.task.task_config?.channel_campaign?.retention_hours ?? 48)} hours after the server confirms your initial membership. The reward is credited only after a successful membership recheck.`}
              </div>
            )}
            {selected.source === 'offerwallme' && (selected.task.devices.length > 0 || selected.task.countries.length > 0) && (
              <div className="flex flex-wrap gap-1.5">
                {selected.task.devices.map((device) => <span key={device} className="rounded-full border border-white/[0.08] px-2.5 py-1 text-[11px] text-muted">{device}</span>)}
                {selected.task.countries.map((country) => <span key={country} className="rounded-full border border-white/[0.08] px-2.5 py-1 text-[11px] text-muted">{country}</span>)}
              </div>
            )}
          </div>
        </article>

        <section className="rounded-2xl border border-white/[0.07] bg-card p-4 sm:p-5">
          <div className="flex items-center gap-2">
            <ListChecks className="h-4 w-4 text-brand-cyan" />
            <h3 className="font-semibold text-white">Task instructions</h3>
          </div>
          {sourceInstructions
            ? <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-muted">{sourceInstructions}</p>
            : <p className="mt-3 text-sm leading-6 text-muted">
              {selected.source === 'offerwallme'
                ? 'Offerwall.me did not provide detailed task instructions in its API response.'
                : 'No task instructions were provided. Review the task details and destination before starting.'}
            </p>}
          {taskUrl && <button
            type="button"
            onClick={openSelectedTask}
            disabled={busy}
            className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-sm font-semibold text-white disabled:opacity-50"
          ><ExternalLink className="h-4 w-4" /> {isChannelCampaign ? 'Join Telegram Channel' : 'Open task destination'}</button>}
        </section>

        {isBotCampaign && detailSession && (
          <section className="space-y-3 rounded-2xl border border-brand-success/20 bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-white">Advertiser bot verification</h3>
                <p className="mt-1 text-xs text-muted">
                  The bot sends a unique FaucetX code. Enter it here; reward requires both the code and the bot’s authenticated callback.
                </p>
              </div>
              {botSession && <Badge color={botSession.status === 'rewarded' ? 'success' : 'warning'} size="sm">{botSession.status.replaceAll('_', ' ')}</Badge>}
            </div>
            {botSession?.actionDescription && (
              <p className="rounded-lg border border-white/[0.08] bg-white/[0.025] p-3 text-sm text-muted">
                Required action: {botSession.actionDescription}
              </p>
            )}
            {!botSession ? (
              <button type="button" onClick={() => void resumeTelegramBotTask()} disabled={busy || sessionExpired} className="min-h-11 w-full rounded-lg border border-white/[0.1] bg-white/[0.04] text-sm font-semibold text-white disabled:opacity-50">
                {busy ? 'Restoring session…' : 'Resume advertiser bot session'}
              </button>
            ) : (
              <>
                <button type="button" onClick={() => openExternalLink(botSession.botUrl)} disabled={sessionExpired} className="min-h-11 w-full rounded-lg border border-white/[0.1] bg-white/[0.04] text-sm font-semibold text-white disabled:opacity-50">
                  <ExternalLink className="mr-2 inline h-4 w-4" />Open @{botSession.botUsername}
                </button>
                {sessionStatus !== 'rewarded' && sessionStatus !== 'rejected' && sessionStatus !== 'expired' && botSession.attemptsRemaining !== 0 && (
                  <>
                    <label className="block space-y-1.5 text-xs font-semibold text-muted">
                      FaucetX verification code
                      <input
                        value={botVerificationCode}
                        onChange={(event) => setBotVerificationCode(event.target.value.toUpperCase())}
                        maxLength={9}
                        autoComplete="one-time-code"
                        className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 font-mono text-lg tracking-[.15em] text-white outline-none focus:border-brand-success/40"
                        placeholder="FX-7K92P"
                      />
                    </label>
                    <button type="button" onClick={() => void submitTelegramBotCode()} disabled={busy || sessionExpired || !botVerificationCode.trim()} className="min-h-11 w-full rounded-lg bg-btn text-sm font-bold text-white disabled:opacity-50">
                      {busy ? 'Checking both verifications…' : 'Submit Verification Code'}
                    </button>
                    {botSession.attemptsRemaining !== null && <p className="text-right text-xs text-muted">{botSession.attemptsRemaining} incorrect-code attempts remaining.</p>}
                    {botSession.status === 'code_submitted' && <p className="text-sm text-amber-200">Code accepted. Waiting for the advertiser bot’s signed callback; the reward is not yet available.</p>}
                    {botSession.status === 'bot_started' && <p className="text-sm text-amber-200">Bot interaction confirmed. Enter the code sent by the bot to complete verification.</p>}
                  </>
                )}
              </>
            )}
          </section>
        )}

        {(selected.source === 'offerwallme' || needsText || needsImage) && (
          <section className="rounded-2xl border border-white/[0.07] bg-card p-4 sm:p-5">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-brand-cyan" />
              <h3 className="font-semibold text-white">Proof requirements</h3>
            </div>
            {selected.source === 'offerwallme'
              ? <p className="mt-2 text-sm leading-5 text-muted">Offerwall.me’s task submission endpoint accepts text proof. The provider evaluates it; uploading proof does not approve or credit the task.</p>
              : <p className="mt-2 text-sm leading-5 text-muted">
                {proofConfiguration === 'both' ? 'Submit both the requested text and a screenshot.' : needsText ? 'Submit the requested text proof.' : 'Submit a screenshot as proof.'}
              </p>}
            {hasManualForm && (selected.source === 'offerwallme' || needsText) && (
              <label className="mt-4 block">
                <span className="mb-1.5 block text-sm font-medium text-white">Text proof <span className="text-brand-cyan">*</span></span>
                <textarea
                  value={selected.source === 'offerwallme' && selectedOfferwallSession?.status === 'submitted'
                    ? selectedOfferwallSession.proof_text ?? ''
                    : proofText}
                  onChange={(event) => setProofText(event.target.value)}
                  readOnly={selected.source === 'offerwallme' && selectedOfferwallSession?.status === 'submitted'}
                  maxLength={4000}
                  rows={4}
                  aria-required="true"
                  className="w-full rounded-xl border border-white/[0.1] bg-card p-3 text-sm text-white outline-none focus:border-tealLine/40"
                  placeholder="Enter the proof requested by the task"
                />
                <span className="mt-1 block text-right text-[11px] text-muted">{proofText.length}/4000</span>
              </label>
            )}
            {selected.source === 'offerwallme' && selectedOfferwallSession?.status === 'submitted' && selectedOfferwallSession.provider_status && (
              <p className="mt-3 rounded-lg border border-white/[0.08] bg-white/[0.025] p-3 text-xs text-muted">
                Provider response: {selectedOfferwallSession.provider_status}
                {selectedOfferwallSession.provider_message ? ` · ${selectedOfferwallSession.provider_message}` : ''}
              </p>
            )}
            {hasManualForm && selected.source === 'faucetx' && needsImage && (
              <div className="mt-4">
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(event) => setProofImage(event.target.files?.[0] ?? null)}
                  aria-label="Choose screenshot proof"
                />
                {proofImage && <div className="mb-2 flex items-center justify-between gap-3 rounded-lg bg-white/[0.04] p-2 text-xs text-muted">
                  <span className="truncate">{proofImage.name}</span>
                  <button type="button" onClick={() => setProofImage(null)} className="shrink-0 text-brand-cyan">Remove</button>
                </div>}
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-sm font-semibold text-white"
                ><Upload className="h-4 w-4" />{proofImage ? 'Choose a different screenshot' : 'Choose screenshot · max 5 MB'}</button>
                {proofImage && <p className="mt-1 text-xs text-muted">{proofImage.type} · {(proofImage.size / (1024 * 1024)).toFixed(2)} MB</p>}
              </div>
            )}
            {selected.source === 'faucetx' && typeof selectedCustomSession?.verification_data?.proof_text === 'string' && selectedCustomSession.verification_data.proof_text && (
              <div className="mt-4 rounded-xl border border-white/[0.07] bg-card p-3">
                <p className="text-xs font-semibold text-muted">Submitted text proof</p>
                <p className="mt-2 whitespace-pre-wrap text-sm text-white">{String(selectedCustomSession.verification_data.proof_text)}</p>
              </div>
            )}
            {previewUrl && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-semibold text-muted">Private screenshot proof</p>
                <img src={previewUrl} alt="Your submitted task proof" className="max-h-64 rounded-xl border border-white/[0.08] object-contain" />
              </div>
            )}
          </section>
        )}

        {detailSession && (
          <section className="flex items-center gap-3 rounded-xl border border-cardLine bg-cardRaised p-3">
            <Clock3 className={`h-5 w-5 ${sessionExpired || retentionReady ? 'text-brand-violet' : 'text-muted'}`} />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-muted">
                {retentionPending
                  ? retentionReady ? 'Retention complete · membership check available' : 'Time remaining in channel retention'
                  : sessionExpired ? 'Task session expired' : isBotCampaign ? 'Time remaining to verify with advertiser bot' : 'Time remaining to complete task'}
              </p>
              <p className={`font-mono text-lg font-bold tabular-nums ${sessionExpired || retentionReady ? 'text-brand-violet' : 'text-white'}`}>{countdown.label}</p>
            </div>
          </section>
        )}

        {sessionExpired && detailSession && (
          <p role="alert" className="rounded-xl border border-violetLine bg-violetCard p-3 text-sm leading-5 text-brand-violet">
            This session can no longer accept proof. Refresh the task list to see whether the provider or task configuration allows another attempt.
          </p>
        )}

        {sessionStatus === 'pending_review' && (
          <p className="rounded-xl border border-cardLine bg-cardRaised p-3 text-sm text-muted">
            Submitted to FaucetX. An administrator must approve the proof before any reward is credited.
          </p>
        )}
        {selected.source === 'offerwallme' && selectedOfferwallSession?.status === 'submitted' && (
          <p className="rounded-xl border border-cardLine bg-cardRaised p-3 text-sm leading-5 text-muted">
            Offerwall.me accepted the proof request. This is not an approval: FCX is credited only after the provider’s verified postback.
          </p>
        )}
        {sessionStatus === 'rejected' && selected.source === 'faucetx' && (
          <p className="rounded-xl border border-violetLine bg-violetCard p-3 text-sm text-brand-violet">{selectedCustomSession?.last_error || selectedCustomSession?.review_note || 'This submission was rejected.'} Use the existing dispute process if the review can be challenged.</p>
        )}
        {(sessionStatus === 'rewarded' || sessionStatus === 'verified') && selected.source === 'faucetx' && (
          <p className="rounded-xl border border-brand-success/35 bg-brand-success/15 p-3 text-sm text-brand-success">FaucetX verified and credited this task.</p>
        )}

        {canStart && (
          <>
            {selected.source === 'offerwallme' && startFailure && (
              <div role="alert" className="space-y-2 rounded-xl border border-brand-violet/35 bg-violetCard p-3 text-sm text-brand-violet">
                <p>{startFailure.message}</p>
                {startFailure.retryable && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void startSelectedTask()}
                    className="inline-flex min-h-9 items-center rounded-lg border border-brand-violet/40 px-3 font-semibold disabled:opacity-50"
                  >Try again</button>
                )}
              </div>
            )}
          <button
            type="button"
            data-testid="button-start-unified-task"
            disabled={busy}
            onClick={() => void startSelectedTask()}
            className="min-h-12 w-full rounded-xl bg-btn px-4 text-base font-bold text-white transition disabled:opacity-50"
          >{busy ? 'Starting task…' : 'Start Task'}</button>
          </>
        )}
        {detailSession && selected.source === 'offerwallme' && selectedOfferwallSession?.status === 'started' && (
          <button
            type="button"
            onClick={() => void openSelectedTask()}
            disabled={busy || countdown.expired}
            className="min-h-11 w-full rounded-xl border border-white/[0.1] bg-white/[0.04] px-4 text-sm font-semibold text-white disabled:opacity-50"
          ><ExternalLink className="mr-2 inline h-4 w-4" />Open Offerwall.me task</button>
        )}
        {hasManualForm && (
          <button
            type="button"
            data-testid="button-submit-unified-task-proof"
            disabled={busy || !canSubmit || (needsText && !proofText.trim()) || (needsImage && !proofImage && !(selected?.source === 'faucetx' && selectedCustomSession?.proof_url))}
            onClick={() => void (selected?.source === 'offerwallme' ? submitOfferwallProof() : submitCustomProof())}
            className="min-h-12 w-full rounded-xl bg-btn px-4 text-base font-bold text-white disabled:opacity-50"
          >{busy ? 'Submitting proof…' : selected.source === 'offerwallme' ? 'Submit Proof to Offerwall.me' : 'Submit Proof'}</button>
        )}
        {selected.source === 'faucetx' && detailSession && !isChannelCampaign && !isBotCampaign && !proofConfiguration && !automaticFallback && sessionStatus !== 'pending_review' && sessionStatus !== 'rewarded' && sessionStatus !== 'verified' && sessionStatus !== 'rejected' && sessionStatus !== 'expired' && (
          <button
            type="button"
            data-testid="button-verify-unified-task"
            disabled={busy || countdown.expired}
            onClick={() => void submitCustomProof()}
            className="min-h-12 w-full rounded-xl bg-btn px-4 text-base font-bold text-white disabled:opacity-50"
          >{busy ? 'Checking task…' : 'Verify Task'}</button>
        )}
        {isChannelCampaign && selectedCustomSession && ['in_progress', 'verification_failed'].includes(selectedCustomSession.status) && (
          <button
            type="button"
            disabled={busy || sessionExpired}
            onClick={() => void submitCustomProof()}
            className="min-h-12 w-full rounded-xl bg-btn px-4 text-base font-bold text-white disabled:opacity-50"
          >{busy ? 'Checking membership…' : `Verify ${isGroupCampaign ? 'group' : 'channel'} membership`}</button>
        )}
        {isChannelCampaign && retentionPending && (
          <button
            type="button"
            disabled={busy || !retentionReady}
            onClick={() => void submitCustomProof()}
            className="min-h-12 w-full rounded-xl bg-btn px-4 text-base font-bold text-white disabled:opacity-50"
          >{busy ? 'Rechecking membership…' : retentionReady ? 'Recheck membership & claim reward' : 'Reward locked until retention ends'}</button>
        )}
        <p className="flex items-start gap-2 px-1 text-xs leading-5 text-muted">
          <LockKeyhole className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {selected.source === 'faucetx'
          ? isChannelCampaign
            ? 'Telegram membership and retention are checked by FaucetX servers. A client-side status or clock cannot release the reward.'
            : 'Proof is stored privately and follows FaucetX’s existing verification and administrator review workflow.'
            : 'Offerwall.me evaluates task proof. Rewards and reversals are settled only by authenticated provider postbacks.'}
        </p>
      </div>
    );
  }

  if (view === 'available') {
    const loading = offerwallLoading;
    if (loading && availableCards.length === 0) {
      return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" role="status" aria-label="Loading available tasks">
        {[0, 1, 2, 3, 4, 5].map((index) => <div key={index} className="animate-pulse overflow-hidden rounded-xl border border-white/[0.07] bg-card">
          <div className="aspect-[16/9] bg-white/[0.06]" />
          <div className="space-y-2 p-3"><div className="h-3 w-4/5 rounded bg-white/[0.07]" /><div className="h-4 w-2/3 rounded bg-white/[0.08]" /><div className="h-3 w-1/2 rounded bg-white/[0.05]" /></div>
        </div>)}
      </div>;
    }
    return <div className="space-y-4">
      <label className="relative block">
        <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-violet" />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label="Search available tasks"
          placeholder="Search all tasks"
          className="h-11 w-full rounded-xl border border-white/[0.08] bg-card pl-10 pr-3 text-sm text-white outline-none placeholder:text-brand-violet focus:border-tealLine/30"
        />
      </label>
      {offerwallError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-violetLine bg-violetCard p-3 text-sm text-muted">
          <span>Offerwall.me tasks could not load: {offerwallError}</span>
          <button type="button" onClick={() => void onRefresh()} className="shrink-0 text-brand-cyan">Retry</button>
        </div>
      )}
      {availableCards.length === 0
        ? <EmptyState
          icon={<CheckCircle2 className="h-8 w-8" />}
          title={search.trim() ? 'No matching tasks' : 'No tasks available right now'}
          message={search.trim() ? 'Try a different task title.' : 'Check back later or refresh the marketplace.'}
        />
        : <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {availableCards.map((item) => {
            const imageKey = `${item.source}:${item.key}`;
            const image = item.image && !failedImages.has(imageKey) ? item.image : null;
            return <button
              key={item.key}
              type="button"
              onClick={item.onOpen}
              className="min-w-0 overflow-hidden rounded-xl border border-white/[0.075] bg-card text-left transition hover:border-tealLine/20 hover:bg-card active:scale-[0.99]"
            >
              <div className="aspect-[16/9] overflow-hidden bg-cardRaised">
                {image
                  ? <img src={image} alt={`${item.title} task image`} loading="lazy" onError={() => setFailedImages((previous) => new Set(previous).add(imageKey))} className="h-full w-full object-cover" />
                  : <div className="flex h-full items-center justify-center px-2 text-center text-xs font-semibold text-muted">{item.provider}</div>}
              </div>
              <div className="flex min-h-[140px] flex-col p-3">
                <p className="line-clamp-2 min-h-10 text-sm font-semibold leading-5 text-white">{item.title}</p>
                <p className="mt-1 truncate text-[11px] text-muted">{item.provider}</p>
                {item.description && <p className="mt-1 line-clamp-2 text-[10px] leading-4 text-muted">{item.description}</p>}
                {item.retentionText && <p className="mt-1 text-[10px] text-muted">{item.retentionText}</p>}
                {item.retentionHours !== undefined && <p className="mt-1 text-[10px] text-muted">Retention · {item.retentionHours}h</p>}
                <div className="mt-auto pt-3">
                  {item.rewardFcx !== null
                    ? <FCXAmount amount={item.rewardFcx} size={16} prefix={item.estimated ? '~' : '+'} className="font-bold text-brand-cyan" />
                    : <span className="text-xs font-semibold text-muted">Reward estimate unavailable</span>}
                  {item.rewardUsd !== null && <p className="mt-0.5 text-[11px] text-muted">{item.estimated ? '~' : ''}{formatUSD(item.rewardUsd)}</p>}
                </div>
                {item.availability.length > 0 && <p className="mt-2 line-clamp-1 text-[10px] text-brand-cyan">{item.availability.join(' · ')}</p>}
              </div>
            </button>;
          })}
        </div>}
    </div>;
  }

  if (view === 'submissions') {
    if (submissions.length === 0) {
      return <EmptyState icon={<FileText className="h-8 w-8" />} title="No submissions yet" message="Started tasks and submitted proof will appear here." />;
    }
    return <div className="space-y-2.5">
      {submissions.map((submission) => <button
        key={submission.key}
        type="button"
        onClick={submission.onOpen}
        className="flex min-h-[78px] w-full items-center gap-3 rounded-xl border border-white/[0.07] bg-card p-3 text-left"
      >
        {submission.image
          ? <img src={submission.image} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
          : <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-white/[0.04] text-muted"><ImageIcon className="h-5 w-5" /></div>}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-white">{submission.title}</span>
          <span className="mt-1 block truncate text-[11px] text-muted">{submission.provider} · {new Date(submission.date).toLocaleDateString()}</span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-xs font-semibold capitalize text-brand-cyan">{submission.status}</span>
          {submission.reward !== null && submission.reward !== undefined && <span className="mt-1 block text-[11px] text-muted">+{formatFCX(submission.reward)} FCX</span>}
        </span>
      </button>)}
      {offerwallRewards.filter((reward) => reward.status !== 'completed').map((reward) => <div
        key={`offerwall-reversal:${reward.id}`}
        className="rounded-xl border border-white/[0.07] bg-card p-3"
      >
        <p className="text-sm font-semibold text-white">{reward.offer_name ?? 'Offerwall.me reward adjustment'}</p>
        <p className="mt-1 text-xs text-muted">Offerwall.me · {new Date(reward.created_at).toLocaleDateString()} · {reward.status.replaceAll('_', ' ')}</p>
      </div>)}
    </div>;
  }

  if (approvedItems.length === 0) {
    return <EmptyState icon={<ShieldCheck className="h-8 w-8" />} title="No approved tasks yet" message="Tasks appear here only after the authoritative FaucetX or Offerwall.me reward workflow confirms completion." />;
  }
  return <div className="space-y-2.5">
    {approvedItems.map((item) => {
      const usd = fcxUsdRate && fcxUsdRate > 0 ? item.reward * fcxUsdRate : null;
      return <article key={item.key} className="flex min-h-[78px] items-center gap-3 rounded-xl border border-white/[0.07] bg-card p-3">
        {item.image
          ? <img src={item.image} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
          : <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-brand-success/15 text-brand-success"><CheckCircle2 className="h-5 w-5" /></div>}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">{item.title}</p>
          <p className="mt-1 truncate text-[11px] text-muted">{item.provider} · {new Date(item.date).toLocaleDateString()}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-xs font-bold text-brand-success">{item.status}</p>
          <p className="mt-1 text-sm font-bold text-brand-cyan">+{formatFCX(item.reward)} FCX</p>
          {usd !== null && <p className="text-[11px] text-muted">{formatUSD(usd)}</p>}
        </div>
      </article>;
    })}
  </div>;
}

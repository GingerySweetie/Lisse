import CloudWorkshop from '../components/CloudWorkshop';
import BackgroundWorkshop from '../components/BackgroundWorkshop';
import { runBridge, type RelayLine } from '../lib/workshop/bridge';
import { useState, useRef, useEffect, useCallback } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { GithubIcon } from '../components/icons/GithubIcon';
import {
  ChevronLeft,
  FlaskConical,
  Play,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Loader2,
  Sparkles,
  FileCode2,
  GitCommitHorizontal,
  Eye,
  DollarSign,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Cloud,
  ExternalLink,
  KeyRound,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { db, getSettings } from '../db';
import type { Endpoint } from '../types';
import {
  parseRepoInput,
  getRepo,
  getFileTree,
  verifyToken,
  batchCommit,
  type GitHubConfig,
  type RepoFile,
} from '../lib/workshop/github';
import { runBeautyReview, type BeautyReport } from '../lib/workshop/beauty';
import { runWorkshopAgent } from '../lib/workshop/run-agent';
import {
  loadStagedForJob,
  resumeWaitingJobs,
} from '../lib/workshop/handoff-runner';
import { requeueJob } from '../lib/workshop/handoff-store';
import type { HandoffJob } from '../lib/workshop/handoff-protocol';
import {
  cancelCursorRun,
  getCursorAgent,
  getCursorRun,
  getStoredCursorApiBase,
  getStoredCursorApiKey,
  isTerminalRunStatus,
  listCursorAgents,
  listCursorModels,
  normalizeCursorApiKey,
  PROXY_BASE,
  resolveCursorApiBase,
  setStoredCursorApiBase,
  setStoredCursorApiKey,
  toGithubRepoUrl,
  verifyCursorApiKey,
  type CursorAgent,
  type CursorGitBranch,
  type CursorMe,
  type CursorModel,
  type CursorRun,
} from '../lib/workshop/cursor-api';
import {
  runCursorCloudAgent,
  watchCursorCloudRun,
} from '../lib/workshop/run-cursor-agent';
import {
  isXaiApiKey,
  listXaiModels,
  pickXaiModel,
  xaiWorkshopEndpoint,
} from '../lib/workshop/xai-api';

// ─── Types ──────────────────────────────────────────────────────────

interface LogEntry {
  id: string;
  type: 'info' | 'success' | 'error' | 'tool' | 'system';
  message: string;
  time: number;
}

interface StagedChange {
  path: string;
  content: string;
  reason: string;
}

type ActiveTab = 'changes' | 'beauty' | 'cost';
type RunState = 'idle' | 'running' | 'done' | 'error';
type Engine = 'local' | 'cursor';
type Mode = 'duo' | Engine | 'relay' | 'grok';
const MODE_KEY = 'workshop_mode_v2';
const GROK_OFF = 'workshop_grok_disconnected';
const GROK_MODEL = 'workshop_grok_model';
const RELAY_MODEL = 'workshop_relay_model';
const GROK_KEY = 'workshop_grok_api_key';
function initialMode(): Mode {
  const mode = localStorage.getItem(MODE_KEY);
  if (mode === 'duo' || mode === 'grok' || mode === 'cursor' || mode === 'relay' || mode === 'local') return mode;
  return localStorage.getItem(ENGINE_KEY) === 'local' ? 'local' : 'relay';
}
function keyFor(mode: Mode) {
  const legacy = normalizeCursorApiKey(getStoredCursorApiKey());
  if (mode === 'duo' || mode === 'grok') return localStorage.getItem(GROK_KEY) || (isXaiApiKey(legacy) ? legacy : '');
  return isXaiApiKey(legacy) ? '' : legacy;
}

// ─── Constants ──────────────────────────────────────────────────────

const GH_TOKEN_KEY = 'workshop_gh_token';
const GH_REPO_KEY = 'workshop_gh_repo';
const ENGINE_KEY = 'workshop_engine';

const CHEAP_MODEL_HINTS = [
  'haiku',
  'gpt-4o-mini',
  'gpt-4.1-mini',
  'deepseek',
  'qwen',
];

function isCheapModel(model: string): boolean {
  return CHEAP_MODEL_HINTS.some((h) => model.toLowerCase().includes(h));
}

// ─── Main Page ──────────────────────────────────────────────────────

export default function WorkshopPage({notificationRoom}: {notificationRoom?:string} = {}) {
  const endpoints = useLiveQuery(() => db.endpoints.toArray(), [], []);
  const handoffJobs = useLiveQuery(
    () => db.handoffJobs.orderBy('created_at').reverse().limit(20).toArray(),
    [],
    [],
  );
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof getSettings>> | null>(null);
  useEffect(() => {
    getSettings().then(setSettings);
  }, []);

  const [cloud,setCloud] = useState(() => !notificationRoom && localStorage.getItem('workshop_cloud_tab') === '1');
  const [mode, setMode] = useState<Mode>(() => notificationRoom ? "duo" : initialMode());
  const engine: Engine = mode === 'local' ? 'local' : 'cursor';
  const relay = mode === 'relay';
  const duo = mode === 'duo';
  const directGrok = duo || mode === 'grok';

  // GitHub 配置
  const [ghToken, setGhToken] = useState(() => localStorage.getItem(GH_TOKEN_KEY) ?? '');
  const [repoInput, setRepoInput] = useState(() => localStorage.getItem(GH_REPO_KEY) ?? '');
  const [ghConfig, setGhConfig] = useState<GitHubConfig | null>(null);
  const [repoInfo, setRepoInfo] = useState<{ fullName: string; defaultBranch: string } | null>(null);
  const [fileTree, setFileTree] = useState<RepoFile[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');

  // Cursor Cloud 配置
  const [cursorKey, setCursorKey] = useState(() => keyFor(mode));
  const [cursorBase, setCursorBase] = useState(() => getStoredCursorApiBase());
  const [cursorMe, setCursorMe] = useState<CursorMe | null>(null);
  const [cursorModels, setCursorModels] = useState<CursorModel[]>([]);
  const [cursorModelId, setCursorModelId] = useState('');
  const [cursorConnecting, setCursorConnecting] = useState(false);
  const [cursorError, setCursorError] = useState('');
  const [autoCreatePR, setAutoCreatePR] = useState(true);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [lines, setLines] = useState<RelayLine[]>([]);

  const [live, setLive] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(0);
  const extras = useRef<string[]>([]);
  const sentCount = useRef(0);
  const [session, setSession] = useState<{agentId: string; pr: string; repo: string; task: string} | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [lines]);
  function say(who: RelayLine['who'], text: string) {
    setLines(old => [...old, {who, text}]);
  }
  const [relayModel, setRelayModel] = useState(() => localStorage.getItem(RELAY_MODEL) ?? '');
  const relayController = useRef<AbortController | null>(null);
  useEffect(() => () => relayController.current?.abort(), []);
  const [agentMode, setAgentMode] = useState<'agent' | 'plan'>('agent');
  const [cursorAgent, setCursorAgent] = useState<CursorAgent | null>(null);
  const [cursorBranches, setCursorBranches] = useState<CursorGitBranch[]>([]);
  const [followUpText, setFollowUpText] = useState('');
  const [cursorAgentList, setCursorAgentList] = useState<CursorAgent[]>([]);
  const [cursorAgentsLoading, setCursorAgentsLoading] = useState(false);
  const [cursorRunByAgent, setCursorRunByAgent] = useState<
    Record<string, CursorRun | undefined>
  >({});

  // 任务
  const [taskText, setTaskText] = useState('');
  const [selectedEndpointId, setSelectedEndpointId] = useState('');
  const [selectedModel, setSelectedModel] = useState('');

  // 运行状态
  const [runState, setRunState] = useState<RunState>('idle');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stagedChanges, setStagedChanges] = useState<StagedChange[]>([]);
  const [agentSummary, setAgentSummary] = useState('');
  const [usage, setUsage] = useState<{ inputTokens: number; outputTokens: number; cost: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // 面板
  const [activeTab, setActiveTab] = useState<ActiveTab>('changes');
  const [beautyReport, setBeautyReport] = useState<BeautyReport | null>(null);
  const [beautyRunning, setBeautyRunning] = useState(false);
  const [committingBranch, setCommittingBranch] = useState('');
  const [commitDone, setCommitDone] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);

  // Misc
  const logEndRef = useRef<HTMLDivElement>(null);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  // ── Derived ────────────────────────────────────────────────────────

  const activeEndpoint = endpoints?.find((e) => e.id === selectedEndpointId) ?? endpoints?.[0] ?? null;

  useEffect(() => {
    if (!selectedEndpointId && endpoints && endpoints.length > 0) {
      const def = settings?.defaultEndpointId
        ? endpoints.find((e) => e.id === settings.defaultEndpointId)
        : null;
      const ep = def ?? endpoints[0];
      setSelectedEndpointId(ep.id);
      const cheapModel = ep.chatModels.find(isCheapModel) ?? ep.chatModels[0] ?? '';
      setSelectedModel(cheapModel);
    }
  }, [endpoints, settings, selectedEndpointId]);

  useEffect(() => {
    if (!relay && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, relay]);

  // ── Log helper ─────────────────────────────────────────────────────

  const addLog = useCallback((message: string, type: LogEntry['type'] = 'info') => {
    setLogs((prev) => [
      ...prev,
      { id: crypto.randomUUID(), type, message, time: Date.now() },
    ]);
  }, []);

  const cursorRepoUrl =
    toGithubRepoUrl(repoInfo?.fullName ?? '') ?? toGithubRepoUrl(repoInput);

  function switchEngine(next: Mode) {
    if (next === mode || runState === 'running' || cursorConnecting || live) return;
    if (directGrok !== (next === 'grok' || next === 'duo')) {
      setRunState('idle');
      handleCursorDisconnect();
      setCursorModelId('');
      setCursorKey(keyFor(next));
      setRepoInfo(null);
      setGhConfig(null);
      setFileTree([]);
    }
    setCursorError('');
    if (next === 'relay') setLogs([]);
    setMode(next);
    localStorage.setItem(MODE_KEY, next);
  }

  // ── Cursor API 连接 ────────────────────────────────────────────────

  const refreshCursorAgents = useCallback(async () => {
    if (!cursorKey.trim()) return;
    setCursorAgentsLoading(true);
    try {
      const items = await listCursorAgents(cursorKey.trim(), {
        limit: 20,
        includeArchived: false,
        baseUrl: cursorBase.trim() || undefined,
      });
      setCursorAgentList(items);
      // Best-effort: hydrate latest run status for the first few (active) agents
      const slice = items.slice(0, 8);
      const entries = await Promise.all(
        slice.map(async (a) => {
          if (!a.latestRunId) return [a.id, undefined] as const;
          try {
            const run = await getCursorRun(
              cursorKey.trim(),
              a.id,
              a.latestRunId,
              cursorBase.trim() || undefined,
            );
            return [a.id, run] as const;
          } catch {
            return [a.id, undefined] as const;
          }
        }),
      );
      setCursorRunByAgent((prev) => {
        const next = { ...prev };
        for (const [id, run] of entries) next[id] = run;
        return next;
      });
    } catch {
      // list is best-effort; don't surface as connect error
    } finally {
      setCursorAgentsLoading(false);
    }
  }, [cursorKey, cursorBase]);

  // Revalidate saved credentials once per entry, never start a paid task on mount.
  const [settingsOpen,setSettingsOpen] = useState(false);
  const savedDuo = duo && !localStorage.getItem(GROK_OFF) && !!ghToken.trim()
    && !!parseRepoInput(repoInput) && isXaiApiKey(normalizeCursorApiKey(cursorKey))
    && cursorKey === keyFor(mode) && ghToken === localStorage.getItem(GH_TOKEN_KEY)
    && repoInput === localStorage.getItem(GH_REPO_KEY);
  const duoModel = cursorModelId || (savedDuo ? localStorage.getItem(GROK_MODEL) || pickXaiModel([]) : '');
  const restoredGrok = useRef(false);
  useEffect(() => {
    if (!directGrok || duo) { restoredGrok.current = false; return; }
    if (restoredGrok.current || cursorMe || cursorConnecting) return;
    restoredGrok.current = true;
    if (localStorage.getItem(GROK_OFF) || !ghToken.trim() || !parseRepoInput(repoInput)
      || !isXaiApiKey(normalizeCursorApiKey(cursorKey))
      || cursorKey !== keyFor(mode) || ghToken !== localStorage.getItem(GH_TOKEN_KEY)
      || repoInput !== localStorage.getItem(GH_REPO_KEY)) return;
    void handleCursorConnect();
  }, [directGrok,duo]);

  async function handleCursorConnect() {
    setCursorError('');
    setCursorConnecting(true);
    const key = normalizeCursorApiKey(cursorKey);
    try {
      if (key !== cursorKey) setCursorKey(key);
      if (directGrok !== isXaiApiKey(key)) {
        throw new Error(directGrok ? 'Grok 直连需要 xAI Key' : '这里需要 Cursor Cloud 的 Key。xAI Key 只能用于 Grok 直连。');
      }
      if (directGrok) localStorage.setItem(GROK_KEY, key);
      else {
        if (isXaiApiKey(normalizeCursorApiKey(getStoredCursorApiKey())) && !localStorage.getItem(GROK_KEY)) {
          localStorage.setItem(GROK_KEY, normalizeCursorApiKey(getStoredCursorApiKey()));
        }
        setStoredCursorApiKey(key);
      }
      setStoredCursorApiBase(cursorBase.trim());
      if (directGrok) {
        await connectXaiKey(key);
        return;
      }
      const me = await verifyCursorApiKey(key, cursorBase.trim() || undefined);
      setCursorMe(me);
      try {
        const models = await listCursorModels(key, cursorBase.trim() || undefined);
        setCursorModels(models);
        if (!cursorModelId && models.length > 0) {
          const def =
            models.find((m) => m.variants?.some((v) => v.isDefault)) ?? models[0];
          setCursorModelId(def.id);
        }
      } catch {
        // /v1/me succeeded. Model list is optional; omit model to use the account default.
        setCursorModels([]);
      }
      localStorage.setItem(GH_REPO_KEY, repoInput);
      void refreshCursorAgents();
    } catch (e) {
      setCursorMe(null);
      setCursorError(e instanceof Error ? e.message : String(e));
    } finally {
      setCursorConnecting(false);
    }
  }

  /** xai- keys never hit Cloud Agents. Verify Grok, then load the repo. */
  async function connectXaiKey(key: string) {
    const parsed = parseRepoInput(repoInput);
    if (!parsed) {
      throw new Error('请输入有效的仓库地址，例：owner/repo 或 https://github.com/owner/repo');
    }
    if (!ghToken.trim()) {
      throw new Error('Grok Key 可以直接炼制。写仓库还要一把 GitHub Token，填在 Key 下面即可。');
    }
    const ids = await listXaiModels(key);
    const cfg: GitHubConfig = { token: ghToken.trim(), ...parsed };
    await verifyToken(cfg.token);
    const info = await getRepo(cfg);
    const tree = await getFileTree(cfg, info.defaultBranch);
    setGhConfig(cfg);
    setRepoInfo(info);
    setFileTree(tree);
    setCommittingBranch(`workshop/${Date.now().toString(36)}`);
    localStorage.setItem(GH_TOKEN_KEY, cfg.token);
    localStorage.setItem(GH_REPO_KEY, repoInput);
    const models = ids.map((id) => ({ id, displayName: id }));
    setCursorModels(models);
    const preferred = localStorage.getItem(GROK_MODEL);
    const chosen = preferred && ids.includes(preferred) ? preferred : pickXaiModel(ids);
    setCursorModelId(chosen);
    localStorage.setItem(GROK_MODEL,chosen);
    setSettingsOpen(false);
    localStorage.removeItem(GROK_OFF);
    setCursorMe({
      apiKeyName: 'Grok API',
      createdAt: new Date().toISOString(),
      userEmail: 'api.x.ai',
    });
    setCursorAgent(null);
    setCursorAgentList([]);
  }

  function handleCursorDisconnect() {
    abortRef.current?.abort();
    setCursorMe(null);
    setCursorModels([]);
    setCursorAgent(null);
    setCursorBranches([]);
    setCursorAgentList([]);
    setCursorRunByAgent({});
  }

  // Periodically refresh agent list while Cursor Cloud is connected
  useEffect(() => {
    if (engine !== 'cursor' || !cursorMe || isXaiApiKey(cursorKey)) return;
    void refreshCursorAgents();
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshCursorAgents();
    }, 8000);
    return () => window.clearInterval(t);
  }, [engine, cursorMe, cursorKey, refreshCursorAgents]);

  // ── GitHub 连接 ────────────────────────────────────────────────────

  async function handleConnect() {
    setConnectError('');
    setConnecting(true);
    try {
      const parsed = parseRepoInput(repoInput);
      if (!parsed) {
        setConnectError('请输入有效的仓库地址，例：owner/repo 或 https://github.com/owner/repo');
        return;
      }
      const cfg: GitHubConfig = { token: ghToken, ...parsed };
      await verifyToken(ghToken);
      const info = await getRepo(cfg);
      const tree = await getFileTree(cfg, info.defaultBranch);
      setGhConfig(cfg);
      setRepoInfo(info);
      setFileTree(tree);
      setCommittingBranch(`workshop/${Date.now().toString(36)}`);
      localStorage.setItem(GH_TOKEN_KEY, ghToken);
      localStorage.setItem(GH_REPO_KEY, repoInput);
      // Resume any CLWD jobs waiting on GitHub connectivity.
      void resumeWaitingJobs();
    } catch (e) {
      setConnectError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  }

  function handleDisconnect() {
    setGhConfig(null);
    setRepoInfo(null);
    setFileTree([]);
    setLogs([]);
    setStagedChanges([]);
    setRunState('idle');
    setBeautyReport(null);
    setCommitDone(null);
  }

  // ── 运行 Agent ─────────────────────────────────────────────────────

  async function handleRun(followUp = false) {
    if (directGrok && isXaiApiKey(cursorKey)) {
      await handleRunXai();
      return;
    }
    if (engine === 'cursor') {
      await handleRunCursor(followUp);
      return;
    }
    if (!ghConfig || !repoInfo || !activeEndpoint || !taskText.trim()) return;
    setRunState('running');
    setLogs([]);
    setStagedChanges([]);
    setAgentSummary('');
    setUsage(null);
    setBeautyReport(null);
    setCommitDone(null);
    setCursorAgent(null);
    setCursorBranches([]);
    setActiveTab('changes');

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    addLog(`开始炼制: ${taskText.trim().slice(0, 60)}${taskText.length > 60 ? '…' : ''}`, 'system');
    addLog(`模型: ${selectedModel} (${isCheapModel(selectedModel) ? '省钱模式 ✓' : '标准模式'})`, 'info');

    try {
      const result = await runWorkshopAgent({
        endpoint: activeEndpoint,
        model: selectedModel,
        taskText: taskText.trim(),
        cfg: ghConfig,
        fileTree,
        defaultBranch: repoInfo.defaultBranch,
        repoFullName: repoInfo.fullName,
        signal: ctrl.signal,
        onLog: addLog,
      });

      if (result.errored && result.stagedChanges.length === 0) {
        addLog(`Agent 出错: ${result.errorMessage}`, 'error');
        setRunState('error');
      } else {
        setStagedChanges(result.stagedChanges);
        setAgentSummary(result.summary);

        const inp = result.usage?.inputTokens ?? 0;
        const out = result.usage?.outputTokens ?? 0;
        setUsage({ inputTokens: inp, outputTokens: out, cost: estimateCost(selectedModel, inp, out) });

        addLog(
          `炼制完成！修改了 ${result.stagedChanges.length} 个文件，Token 用量: ${inp + out}`,
          'success',
        );
        setRunState('done');
      }
    } catch (e) {
      if ((e as { name?: string }).name !== 'AbortError') {
        addLog(`发生错误: ${e instanceof Error ? e.message : String(e)}`, 'error');
        setRunState('error');
      } else {
        addLog('已停止', 'info');
        setRunState('idle');
      }
    }
  }

  async function handleRunXai() {
    const prompt = taskText.trim();
    const model = cursorModelId || pickXaiModel(cursorModels.map((m) => m.id));
    if (!cursorMe || !ghConfig || !repoInfo || !prompt) return;

    abortRef.current?.abort();
    setRunState('running');
    setLogs([]);
    setStagedChanges([]);
    setAgentSummary('');
    setUsage(null);
    setBeautyReport(null);
    setCommitDone(null);
    setCursorAgent(null);
    setCursorBranches([]);
    setActiveTab('changes');

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const endpoint = xaiWorkshopEndpoint(cursorKey, cursorModels.map((m) => m.id));

    addLog(`Grok 炼制: ${prompt.slice(0, 60)}${prompt.length > 60 ? '…' : ''}`, 'system');
    addLog(`模型: ${model} · api.x.ai`, 'info');
    addLog(`仓库: ${repoInfo.fullName}`, 'info');

    try {
      const result = await runWorkshopAgent({
        endpoint,
        model,
        taskText: prompt,
        cfg: ghConfig,
        fileTree,
        defaultBranch: repoInfo.defaultBranch,
        repoFullName: repoInfo.fullName,
        signal: ctrl.signal,
        onLog: addLog,
      });

      if (result.errored && result.stagedChanges.length === 0) {
        addLog(`Agent 出错: ${result.errorMessage}`, 'error');
        setRunState('error');
      } else {
        setStagedChanges(result.stagedChanges);
        setAgentSummary(result.summary);
        const inp = result.usage?.inputTokens ?? 0;
        const out = result.usage?.outputTokens ?? 0;
        setUsage({ inputTokens: inp, outputTokens: out, cost: estimateCost(model, inp, out) });
        addLog(`炼制完成！修改了 ${result.stagedChanges.length} 个文件`, 'success');
        setRunState('done');
      }
    } catch (e) {
      if ((e as { name?: string }).name !== 'AbortError') {
        addLog(`发生错误: ${e instanceof Error ? e.message : String(e)}`, 'error');
        setRunState('error');
      } else {
        addLog('已停止', 'info');
        setRunState('idle');
      }
    }
  }

  async function handleRunCursor(followUp: boolean) {
    if (directGrok || isXaiApiKey(normalizeCursorApiKey(cursorKey))) return;
    const paired = relay && !followUp;
    if (relayController.current) return;
    const prompt = paired ? (session?.task || draft.trim()) : followUp ? followUpText.trim() : taskText.trim();
    const model = relayModel.trim() || (settings?.workshopEndpointId === 'chatgpt-subscription' ? settings.workshopModel : '') || '';
    if (!cursorMe || !cursorKey.trim() || !cursorRepoUrl || !prompt) return;
    if (followUp && !cursorAgent) return;

    if (paired) {
      if (session && session.repo !== cursorRepoUrl) {
        say('工房', '仓库已更换，请先点新任务');
        return;
      }
      if (!ghToken.trim() || !model || toGithubRepoUrl(repoInput) !== cursorRepoUrl) {
        say('工房', '请检查仓库、GitHub Token 和订阅模型 ID');
        return;
      }
      if (!session) {
        setLines([]);
        extras.current = [];
        sentCount.current = 0;
        setPending(0);
        setCursorAgent(null);
      } else if (draft.trim()) {
        extras.current.push(draft.trim());
        setPending(extras.current.length - sentCount.current);
      }
      if (draft.trim()) say('我', draft.trim());
      setDraft('');
      setLive(true);
    }
    // Detach previous local watch first — cloud agents keep running.
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setRunState('running');
    if (!followUp) {
      setLogs([]);
      setStagedChanges([]);
      setAgentSummary('');
      setUsage(null);
      setBeautyReport(null);
      setCommitDone(null);
      setCursorBranches([]);
      // Keep prior agents in the list; just clear the focused result until launch.
    }
    setActiveTab('changes');
    localStorage.setItem(GH_REPO_KEY, repoInput);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    addLog(
      `${followUp ? '跟进' : 'Cursor Cloud'}炼制: ${prompt.slice(0, 60)}${prompt.length > 60 ? '…' : ''}`,
      'system',
    );
    addLog(`仓库: ${cursorRepoUrl}`, 'info');
    if (cursorModelId) addLog(`模型: ${cursorModelId}`, 'info');
    addLog(`额度走 Cursor 账号 · API Base: ${resolveCursorApiBase(cursorBase)}`, 'info');

    try {
      if (paired) relayController.current = ctrl;
      const dispatch = (task: string, id?: string) => runCursorCloudAgent({
        apiKey: cursorKey.trim(),
        baseUrl: cursorBase.trim() || undefined,
        taskText: task,
        repoUrl: cursorRepoUrl,
        startingRef: repoInfo?.defaultBranch,
        modelId: cursorModelId || undefined,
        autoCreatePR: paired || autoCreatePR,
        mode: paired ? 'agent' : agentMode,
        agentId: id,
        signal: ctrl.signal,
        cancelOnAbort: false,
        onLog: addLog,
        onAgent: (agent, run) => {
          setCursorAgent(agent);
          setCursorRunByAgent((prev) => ({ ...prev, [agent.id]: run }));
          setCursorAgentList((prev) => {
            const rest = prev.filter((a) => a.id !== agent.id);
            return [agent, ...rest];
          });
          if (!paired && !followUp && !id) setTaskText('');
        },
      });

      const result = paired
        ? await runBridge({
            task: prompt, repoUrl: cursorRepoUrl, token: ghToken.trim(),
            resume: session ?? undefined,
            checkpoint: (agentId, pr) => {
              if (!ctrl.signal.aborted) setSession({agentId, pr, repo: cursorRepoUrl, task: prompt});
            },
            say: (who, message) => { if (!ctrl.signal.aborted) say(who, message); },
            additions: () => extras.current,
            delivered: count => {
              sentCount.current = count;
              setPending(extras.current.length - count);
            },
            model, signal: ctrl.signal, log: addLog, dispatch,
          })
        : await dispatch(prompt, followUp ? cursorAgent?.id : undefined);
      if (abortRef.current !== ctrl) return;

      if (paired && !ctrl.signal.aborted) say('工房', result.errored ? '施工失败，接力停止' : '复核完成，等待手动验收');
      setCursorAgent(result.agent);
      setCursorBranches(result.branches);
      setAgentSummary(result.summary);
      setFollowUpText('');
      setCursorRunByAgent((prev) => ({ ...prev, [result.agent.id]: result.run }));
      void refreshCursorAgents();

      if (result.usage) {
        setUsage({
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          cost: 0,
        });
      }

      if (result.errored && result.errorMessage === 'cancelled') {
        setRunState('idle');
      } else if (result.errored) {
        setRunState('error');
      } else {
        setRunState('done');
      }
    } catch (e) {
      if (abortRef.current !== ctrl) return;
      if (paired && !ctrl.signal.aborted) {
        say('工房', e instanceof Error ? e.message : String(e));
        if (!session) setDraft(old => old || [prompt, ...extras.current].join('\n'));
      }
      if ((e as { name?: string }).name !== 'AbortError') {
        addLog(`发生错误: ${e instanceof Error ? e.message : String(e)}`, 'error');
        setRunState('error');
      } else {
        setRunState('idle');
      }
    } finally {
      if (relayController.current === ctrl) {
        relayController.current = null;
        setLive(false);
        if (ctrl.signal.aborted) say('工房', '接力已停止，云端任务可能仍在执行');
      }
      if (abortRef.current === ctrl) abortRef.current = null;
    }
  }

  async function handleWatchCursorAgent(agent: CursorAgent) {
    if (!cursorKey.trim()) return;
    const runId = agent.latestRunId ?? cursorRunByAgent[agent.id]?.id;
    if (!runId) {
      addLog('这个 Agent 还没有可盯梢的 run', 'info');
      return;
    }

    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setCursorAgent(agent);
    setRunState('running');
    setLogs([]);
    setAgentSummary('');
    setCursorBranches([]);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    addLog(`盯梢已有 Agent：${agent.name || agent.id}`, 'system');

    try {
      const detailed = await getCursorAgent(
        cursorKey.trim(),
        agent.id,
        cursorBase.trim() || undefined,
      ).catch(() => agent);

      const result = await watchCursorCloudRun({
        apiKey: cursorKey.trim(),
        baseUrl: cursorBase.trim() || undefined,
        agent: detailed,
        runId,
        signal: ctrl.signal,
        cancelOnAbort: false,
        onLog: addLog,
      });

      if (abortRef.current !== ctrl) return;

      setCursorAgent(result.agent);
      setCursorBranches(result.branches);
      setAgentSummary(result.summary);
      setCursorRunByAgent((prev) => ({ ...prev, [result.agent.id]: result.run }));
      void refreshCursorAgents();

      if (result.usage) {
        setUsage({
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          cost: 0,
        });
      }

      if (result.errored && result.errorMessage === 'cancelled') setRunState('idle');
      else if (result.errored) setRunState('error');
      else setRunState('done');
    } catch (e) {
      if (abortRef.current !== ctrl) return;
      if ((e as { name?: string }).name !== 'AbortError') {
        addLog(`发生错误: ${e instanceof Error ? e.message : String(e)}`, 'error');
        setRunState('error');
      } else {
        setRunState('idle');
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
    }
  }

  async function handleCancelCursorAgent(agent: CursorAgent) {
    const run = cursorRunByAgent[agent.id];
    const runId = run?.id ?? agent.latestRunId;
    if (!runId || !cursorKey.trim()) return;
    try {
      await cancelCursorRun(
        cursorKey.trim(),
        agent.id,
        runId,
        cursorBase.trim() || undefined,
      );
      addLog(`已请求取消云端 run：${runId.slice(0, 12)}…`, 'info');
      void refreshCursorAgents();
    } catch (e) {
      addLog(`取消失败: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  async function loadHandoffStaged(job: HandoffJob) {
    const staged = await loadStagedForJob(job.id);
    if (!staged || staged.length === 0) {
      addLog(`任务「${job.title}」没有可加载的暂存文件`, 'info');
      return;
    }
    setStagedChanges(staged);
    setAgentSummary(job.result?.content?.slice(0, 400) || job.title);
    setActiveTab('changes');
    setRunState('done');
    addLog(`已从返回架加载 ${staged.length} 个暂存文件：${job.title}`, 'success');
  }

  function handleStop() {
    // Local engine: aborts the in-browser agent.
    // Cursor Cloud: only detaches the watcher — cloud keeps running unless
    // the user explicitly cancels from the agent list.
    abortRef.current?.abort();
    if (engine === 'cursor' && !isXaiApiKey(cursorKey)) {
      setRunState('idle');
    }
  }

  // ── 提交到 GitHub ──────────────────────────────────────────────────

  async function handleCommit() {
    if (!ghConfig || !repoInfo || stagedChanges.length === 0) return;
    setCommitting(true);
    try {
      const result = await batchCommit(
        ghConfig,
        stagedChanges.map((c) => ({ path: c.path, content: c.content })),
        `feat: ${agentSummary || taskText.slice(0, 72)} [炼金工房]`,
        committingBranch || repoInfo.defaultBranch,
      );
      setCommitDone(result.url);
      addLog(`已提交到 GitHub: ${result.sha.slice(0, 7)}`, 'success');
    } catch (e) {
      addLog(`提交失败: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setCommitting(false);
    }
  }

  // ── 美化审查 ────────────────────────────────────────────────────────

  async function handleBeautyReview() {
    const directGrok = mode === 'grok';
    const endpoint = directGrok
      ? xaiWorkshopEndpoint(cursorKey, cursorModels.map((m) => m.id))
      : activeEndpoint;
    const model = directGrok ? cursorModelId || pickXaiModel(cursorModels.map((m) => m.id)) : selectedModel;
    if (!endpoint) return;
    setBeautyRunning(true);
    setBeautyReport(null);
    setActiveTab('beauty');

    const fileCache = new Map<string, string>();
    // 把 stagedChanges 作为文件传入
    const staged = new Map(
      stagedChanges.map((c) => [c.path, { content: c.content, reason: c.reason }]),
    );

    try {
      const report = await runBeautyReview({
        endpoint,
        model,
        files: fileCache,
        stagedChanges: staged,
        onDelta: () => {},
      });
      setBeautyReport(report);
    } catch (e) {
      addLog(`美化审查失败: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBeautyRunning(false);
    }
  }

  // ── Copy helper ────────────────────────────────────────────────────

  async function copyPath(path: string) {
    await navigator.clipboard.writeText(path).catch(() => {});
    setCopiedPath(path);
    setTimeout(() => setCopiedPath(null), 2000);
  }

  // ── Render ─────────────────────────────────────────────────────────

  const isConnected = !!ghConfig && !!repoInfo;
  const cursorReady = !!cursorMe && !!cursorRepoUrl && directGrok === isXaiApiKey(normalizeCursorApiKey(cursorKey));

  // Cursor Cloud: allow dispatching another agent while one is being watched.
  // Grok keys run in the browser, one task at a time, same as the local engine.
  const canRun =
    !!taskText.trim() &&
    (engine === 'cursor'
      ? directGrok
        ? cursorReady && isConnected && runState !== 'running'
        : cursorReady
      : runState !== 'running' && isConnected && !!activeEndpoint);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Header */}
      <header className="topbar flex shrink-0 items-center gap-3 px-3 py-3 md:px-6">
        <Link
          to="/home"
          className="hidden items-center gap-1 rounded-lg px-2 py-1 text-sm text-ink-500 transition hover:bg-lavender-50 md:inline-flex"
        >
          <ChevronLeft size={16} />
          返回
        </Link>
        <FlaskConical size={18} className="text-amber-600" />
        <h2 className="serif-title text-lg text-ink-700">炼金工房</h2>
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-200">
          Beta
        </span>
        <div className="flex-1" />
        <button type="button" className="btn-secondary text-xs" disabled={live || runState === 'running'} onClick={() => {
          localStorage.setItem('workshop_cloud_tab',cloud ? '0' : '1');
          setCloud(!cloud);
        }}>{cloud ? '返回本机' : '云端协作'}</button>
        {(isConnected || cursorRepoUrl) && (
          <span className="hidden items-center gap-1.5 text-xs text-ink-500 md:flex">
            <div className={`h-1.5 w-1.5 rounded-full ${engine === 'cursor' ? 'bg-sky-500' : 'bg-emerald-500'}`} />
            {repoInfo?.fullName ?? cursorRepoUrl?.replace('https://github.com/', '')}
          </span>
        )}
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 md:px-6">
          {cloud && <CloudWorkshop token={ghToken.trim()} repository={repoInput} />}
          <div hidden={cloud} className="space-y-4">
          {duo && <button type="button" className="text-xs text-ink-500" aria-expanded={settingsOpen || !savedDuo}
            onClick={() => setSettingsOpen(v => !v)}>⚙ 引擎、密钥与仓库 · {savedDuo ? settingsOpen ? '收起' : '已配置' : '首次设置'}</button>}
          <div hidden={duo && savedDuo && !settingsOpen} className="space-y-3">
          {!live && <fieldset disabled={cursorConnecting || runState === 'running'}>
            <EngineSwitch mode={mode} onChange={switchEngine} />
          </fieldset>}
          {duo && !savedDuo && !cursorMe && <p className="text-sm">{cursorConnecting ? '正在验证 Grok 和 GitHub…' : '连接一次 Grok 和 GitHub，之后打开工房自动恢复。'}</p>}
          {relay && <div className="rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">
            <strong>Codex ↔ Cursor · 自动对话</strong>
            <p>你给一次目标，Codex 直接向 Cursor 派工。Cursor 回报修改与测试，Codex 看实际代码并回复，直到通过或达到轮数上限。</p>
            {!cursorMe && <p className="mt-2 text-xs">请连接 Cursor Cloud。Grok 直连的 Key 不能启动 Cursor，工房不会自动换引擎。</p>}
          </div>}

          {engine === 'cursor' ? (
            <fieldset disabled={cursorConnecting} className="min-w-0"><CursorSetupCard
              grokKey={directGrok}
              key={mode + (cursorMe ? '-on' : '-off')}
              apiKey={cursorKey}
              onApiKeyChange={setCursorKey}
              apiBase={cursorBase}
              onApiBaseChange={setCursorBase}
              repoInput={repoInput}
              onRepoInputChange={setRepoInput}
              ghToken={ghToken}
              onGhTokenChange={setGhToken}
              me={cursorMe}
              connecting={cursorConnecting}
              error={cursorError}
              resolvedBase={resolveCursorApiBase(cursorBase)}
              onConnect={handleCursorConnect}
              onDisconnect={() => {
                if (directGrok) localStorage.setItem(GROK_OFF, '1');
                handleCursorDisconnect();
              }}
            /></fieldset>
          ) : (
            <GitHubSetupCard
              token={ghToken}
              onTokenChange={setGhToken}
              repoInput={repoInput}
              onRepoInputChange={setRepoInput}
              isConnected={isConnected}
              connecting={connecting}
              error={connectError}
              repoInfo={repoInfo}
              fileTree={fileTree}
              onConnect={handleConnect}
              onDisconnect={handleDisconnect}
            />
          )}

          {savedDuo && !cursorMe && <button type="button" className="text-xs" onClick={() => {
            localStorage.setItem(GROK_OFF,'1'); setCursorModelId(''); setSettingsOpen(true);
          }}>断开自动连接</button>}
          </div>
          {(relay || duo) && (
            <div className="space-y-2 rounded-xl border border-ink-200 p-3 text-sm text-ink-700">
                {duo ? <p className="text-sm"><strong>Codex ↔ Grok · 项目群聊</strong><br/>默认 Grok 施工，Codex 复核。源码与修改发给模型，按账户计费。</p> : <p className="text-xs">Android 订阅 · 自动创建 PR，手动合并。任务、补充与代码差异会交给 Codex，计划和修复意见交给 Cursor。双方均可能消耗额度。</p>}
                <details className="space-y-2" open={!duo || !(relayModel.trim() || (settings?.workshopEndpointId === 'chatgpt-subscription' && settings.workshopModel))}>
                <summary className="cursor-pointer py-1 text-xs">模型与接力设置 · {duo ? duoModel || 'Grok' : cursorModelId || 'Cursor'}</summary>
                <input className="w-full rounded border p-2" value={relayModel}
                  aria-label="订阅模型 ID" placeholder={settings?.workshopEndpointId === 'chatgpt-subscription' && settings.workshopModel ? '沿用 Worker · ' + settings.workshopModel : '聊天中可用的订阅模型 ID'}
                  onChange={e => { setRelayModel(e.target.value); localStorage.setItem(RELAY_MODEL,e.target.value); }} />
                {!duo && <input className="w-full rounded border p-2" type="password" autoComplete="off"
                  aria-label="接力 GitHub Token" placeholder="GitHub Token（需读取 PR）"
                  value={ghToken} onChange={e => setGhToken(e.target.value)} />}
                <select className="w-full rounded border p-2" aria-label={duo ? "Grok 模型" : "Cursor 模型"}
                  value={duo ? duoModel : cursorModelId} disabled={runState === 'running'} onChange={e => { setCursorModelId(e.target.value); if (duo) localStorage.setItem(GROK_MODEL,e.target.value); }}>
                  <option value="">{duo ? '请选择 Grok 模型' : 'Cursor 默认模型'}</option>
                  {duo && duoModel && !cursorModels.some(m => m.id === duoModel) && <option value={duoModel}>{duoModel}</option>}
                  {cursorModels.map(m => <option key={m.id} value={m.id}>{m.displayName || m.id}</option>)}
                </select>
                </details>
                <BackgroundWorkshop key={mode} notificationRoom={notificationRoom} config={{
                  grok: duo,
                  repo: toGithubRepoUrl(repoInput)?.replace('https://github.com/', '') ?? '',
                  token: ghToken.trim(), key: normalizeCursorApiKey(cursorKey),
                  model: relayModel.trim() || (settings?.workshopEndpointId === 'chatgpt-subscription' ? settings.workshopModel : '') || '',
                  cursorModel: duo ? duoModel : cursorModelId,
                }} ready={duo ? savedDuo && duoModel.startsWith('grok-') : cursorReady && resolveCursorApiBase(cursorBase) === 'https://api.cursor.com'}
                  foreground={live || runState === 'running'} onBusy={setBackgroundBusy} />
                {!duo && <><strong className="block text-xs">前台接力 · 请保持工房打开</strong>
                <div ref={feed} role="log" aria-label="工房对话"
                  className="max-h-[42dvh] min-h-24 space-y-3 overflow-y-auto rounded-xl bg-white/60 p-2">
                  {!lines.length && <p className="p-3 text-xs text-ink-500">说说想改什么。Codex 拆解任务，Cursor 动手，Codex 复核。随时可以插话。</p>}
                  {lines.map(({who, text}, i) => who === '工房'
                    ? <p key={i} className="break-words text-center text-xs text-ink-500">{text}</p>
                    : <div key={i} className={'max-w-[94%] rounded-xl px-3 py-2 ' +
                       (who === '我' ? 'ml-auto bg-emerald-50' : who === 'Cursor' ? 'bg-sky-50' : 'bg-violet-50')}>
                        <strong className="text-xs">{who === 'Codex' ? 'Codex → Cursor' : who === 'Cursor' ? 'Cursor → Codex' : who}</strong>
                        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
                      </div>)}
                </div>
                {session && <a className="block text-xs underline" target="_blank" rel="noopener noreferrer" href={session.pr}>查看 PR #{session.pr.split('/').pop()}</a>}
                {pending > 0 && <p className="text-xs">还有 {pending} 条补充等待 Cursor 完成本轮交接</p>}
                <textarea className="w-full rounded-xl border p-2" rows={2} value={draft}
                  onChange={e => setDraft(e.target.value)} aria-label="工房消息"
                  placeholder={live ? '插一句，下一次交接生效…' : session ? '继续这个 PR…' : '交给他们的任务…'} />
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn-primary" disabled={live ? !draft.trim() : backgroundBusy || !cursorReady || runState === 'running' || (!draft.trim() && !(session && pending))}
                    onClick={() => {
                      if (!live) { void handleRunCursor(false); return; }
                      if (!relayController.current || relayController.current.signal.aborted || !draft.trim()) return;
                      extras.current.push(draft.trim());
                      setPending(extras.current.length - sentCount.current);
                      say('我', draft.trim());
                      setDraft('');
                    }}>{live ? '插一句' : session ? '继续本任务' : '开始对话'}</button>
                  {live && <button type="button" className="btn-secondary" onClick={handleStop}>停止接力</button>}
                  {!live && lines.length > 0 && <button type="button" className="btn-secondary"
                    onClick={() => { setLines([]); setSession(null); setPending(0); extras.current = []; }}>新任务</button>}
                </div>
                {!cursorReady && <p className="text-xs">请先连接 Cursor Cloud 并填写仓库。</p>}
                <p className="text-xs">每次启动最多 3 轮，保持工房打开。停止只中断本机接力，云端任务需单独取消。</p></>}
            </div>
          )}

          {/* CLWD 派发任务队列（本地 worker） */}
          {engine === 'local' && (handoffJobs?.length ?? 0) > 0 && (
            <HandoffJobsCard
              jobs={handoffJobs ?? []}
              onLoadStaged={loadHandoffStaged}
              onRetry={async (job) => {
                await requeueJob(job.id);
                void resumeWaitingJobs();
              }}
            />
          )}

          {/* Cursor Cloud Agents 列表（可多开，云端后台跑） */}
          {engine === 'cursor' && cursorMe && !directGrok && !live && (
            <CursorAgentsCard
              agents={cursorAgentList}
              runs={cursorRunByAgent}
              loading={cursorAgentsLoading}
              selectedId={cursorAgent?.id}
              watching={runState === 'running'}
              onRefresh={() => void refreshCursorAgents()}
              onSelect={(a) => {
                setCursorAgent(a);
                const run = cursorRunByAgent[a.id];
                if (run?.git?.branches) setCursorBranches(run.git.branches);
                if (run?.result) setAgentSummary(run.result);
              }}
              onWatch={(a) => void handleWatchCursorAgent(a)}
              onCancel={(a) => void handleCancelCursorAgent(a)}
            />
          )}

          {/* 任务输入卡片 */}
          {((engine === 'local' && isConnected) || (engine === 'cursor' && cursorReady && !relay && !duo)) && (
            <TaskCard
              task={taskText}
              onTaskChange={setTaskText}
              engine={engine}
              endpoints={endpoints ?? []}
              selectedEndpointId={selectedEndpointId}
              onEndpointChange={(id) => {
                setSelectedEndpointId(id);
                const ep = endpoints?.find((e) => e.id === id);
                if (ep) {
                  const cheap = ep.chatModels.find(isCheapModel) ?? ep.chatModels[0] ?? '';
                  setSelectedModel(cheap);
                }
              }}
              selectedModel={selectedModel}
              onModelChange={setSelectedModel}
              cursorModels={cursorModels}
              cursorModelId={cursorModelId}
              onCursorModelChange={setCursorModelId}
              directGrok={directGrok}
              autoCreatePR={autoCreatePR}
              onAutoCreatePRChange={setAutoCreatePR}
              agentMode={agentMode}
              onAgentModeChange={setAgentMode}
              runState={runState}
              onRun={() => void handleRun(false)}
              onStop={handleStop}
              canRun={canRun}
            />
          )}

          {/* 执行日志 */}
          {logs.length > 0 && (
            <ExecutionLog logs={logs} logEndRef={logEndRef} />
          )}

          {/* Cursor 结果 */}
          {engine === 'cursor' && !directGrok && !relay && cursorAgent && runState !== 'running' && (
            <CursorResultCard
              agent={cursorAgent}
              summary={agentSummary}
              branches={cursorBranches}
              usage={usage}
              followUp={followUpText}
              onFollowUpChange={setFollowUpText}
              onFollowUp={() => void handleRun(true)}
              runState={runState}
            />
          )}

          {/* 本地结果面板 */}
          {!duo && (engine === 'local' || directGrok) && runState === 'done' && (
            <ResultPanel
              stagedChanges={stagedChanges}
              agentSummary={agentSummary}
              usage={usage}
              model={directGrok ? cursorModelId || selectedModel : selectedModel}
              beautyReport={beautyReport}
              beautyRunning={beautyRunning}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              expandedFile={expandedFile}
              onExpandFile={setExpandedFile}
              copiedPath={copiedPath}
              onCopyPath={copyPath}
              onBeautyReview={handleBeautyReview}
              onCommit={handleCommit}
              committing={committing}
              commitDone={commitDone}
              repoInfo={repoInfo}
            />
          )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Sub-components ─────────────────────────────────────────────────

function HandoffJobsCard({
  jobs,
  onLoadStaged,
  onRetry,
}: {
  jobs: HandoffJob[];
  onLoadStaged: (job: HandoffJob) => void;
  onRetry: (job: HandoffJob) => void;
}) {
  return (
    <div className="workshop-card space-y-3">
      <div className="flex items-center gap-2">
        <FlaskConical size={16} className="text-amber-700" />
        <span className="font-medium text-ink-700">CLWD 派发队列</span>
        <span className="text-[11px] text-ink-500">来自聊天的施工任务</span>
      </div>
      <ul className="space-y-2">
        {jobs.map((job) => (
          <li
            key={job.id}
            className="rounded-xl border border-amber-100 bg-amber-50/40 px-3 py-2.5"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-ink-800">
                    {job.title}
                  </span>
                  <span className="shrink-0 text-[10px] text-ink-500">
                    {job.status}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-500">
                  {job.status === 'completed'
                    ? (job.result?.content || '').slice(0, 140)
                    : job.progress?.detail || job.error?.message || job.request.slice(0, 100)}
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-1">
                {job.status === 'completed' && (
                  <button
                    type="button"
                    onClick={() => onLoadStaged(job)}
                    className="rounded-lg bg-white px-2 py-1 text-[11px] text-amber-800 ring-1 ring-amber-200 hover:bg-amber-50"
                  >
                    加载暂存
                  </button>
                )}
                {job.status === 'failed' && (
                  <button
                    type="button"
                    onClick={() => onRetry(job)}
                    className="rounded-lg bg-white px-2 py-1 text-[11px] text-ink-600 ring-1 ring-lavender-200 hover:bg-lavender-50"
                  >
                    重试
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GitHubSetupCard({
  token,
  onTokenChange,
  repoInput,
  onRepoInputChange,
  isConnected,
  connecting,
  error,
  repoInfo,
  fileTree,
  onConnect,
  onDisconnect,
}: {
  token: string;
  onTokenChange: (v: string) => void;
  repoInput: string;
  onRepoInputChange: (v: string) => void;
  isConnected: boolean;
  connecting: boolean;
  error: string;
  repoInfo: { fullName: string; defaultBranch: string } | null;
  fileTree: RepoFile[];
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const [showToken, setShowToken] = useState(false);
  const [collapsed, setCollapsed] = useState(isConnected);

  useEffect(() => {
    if (isConnected) setCollapsed(true);
  }, [isConnected]);

  return (
    <div className="workshop-card">
      <button
        type="button"
        className="flex w-full items-center gap-2.5 text-left"
        onClick={() => setCollapsed((c) => !c)}
      >
        <GithubIcon size={16} className={isConnected ? 'text-emerald-500' : 'text-ink-400'} />
        <span className="font-medium text-ink-700">GitHub 连接</span>
        {isConnected && repoInfo && (
          <span className="ml-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700 ring-1 ring-emerald-200">
            {repoInfo.fullName} · {fileTree.length} 文件
          </span>
        )}
        <div className="flex-1" />
        <ChevronDown
          size={14}
          className={`text-ink-400 transition-transform ${collapsed ? '' : 'rotate-180'}`}
        />
      </button>

      {!collapsed && (
        <div className="mt-3 space-y-3">
          {!isConnected ? (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-500">
                  GitHub Token (Fine-grained 或 Classic)
                </label>
                <div className="flex gap-2">
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={token}
                    onChange={(e) => onTokenChange(e.target.value)}
                    placeholder="ghp_xxxxxxxxxxxx"
                    className="workshop-input flex-1"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((s) => !s)}
                    className="rounded-lg border border-lavender-100 px-3 py-2 text-xs text-ink-500 hover:bg-lavender-50"
                  >
                    {showToken ? '隐藏' : '显示'}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-ink-400">
                  需要 Contents: Read & Write 权限。Token 只存在浏览器本地。
                  <a
                    href="https://github.com/settings/tokens/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-1 text-lavender-500 underline"
                  >
                    创建 Token →
                  </a>
                </p>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-ink-500">仓库地址</label>
                <input
                  type="text"
                  value={repoInput}
                  onChange={(e) => onRepoInputChange(e.target.value)}
                  placeholder="owner/repo 或 https://github.com/owner/repo"
                  className="workshop-input w-full"
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 ring-1 ring-red-200">
                  <XCircle size={14} className="mt-0.5 shrink-0" />
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={onConnect}
                disabled={connecting || !token || !repoInput}
                className="workshop-btn-primary w-full"
              >
                {connecting ? (
                  <><Loader2 size={14} className="animate-spin" /> 连接中…</>
                ) : (
                  <><GithubIcon size={14} /> 连接仓库</>
                )}
              </button>
            </>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 ring-1 ring-emerald-200">
                <CheckCircle2 size={15} />
                <div>
                  <div className="font-medium">{repoInfo?.fullName}</div>
                  <div className="text-[11px] text-emerald-600">
                    默认分支: {repoInfo?.defaultBranch} · {fileTree.length} 个文件
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onDisconnect}
                className="w-full rounded-lg border border-lavender-100 py-1.5 text-xs text-ink-500 transition hover:bg-lavender-50"
              >
                断开连接
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function EngineSwitch({mode, onChange}: {mode: Mode; onChange: (mode: Mode) => void}) {
  const modes: [Mode, string, string][] = [
    ['duo', 'Codex ↔ Grok', '项目群聊 · 双向协作'],
    ['relay', 'Codex ↔ Cursor', '自动对话 · 派工、复核、返工'],
    ['cursor', 'Cursor Cloud', '单独派给 Cursor'],
    ['local', '本地 Agent', '用已配置的 API'],
    ['grok', 'Grok 直连', '单独使用 xAI Key'],
  ];
  return <div className="workshop-card">
    <div className="mb-2 flex items-center gap-2"><Sparkles size={14} />炼制引擎</div>
    <div className="grid grid-cols-2 gap-2">
      {modes.map(([id,title,detail]) => <button key={id} type="button" aria-pressed={mode === id}
        onClick={() => onChange(id)} className={'rounded-xl px-3 py-2.5 text-left text-sm ring-1 ' +
          (mode === id ? 'bg-sky-50 text-sky-900 ring-sky-300' : 'text-ink-600 ring-lavender-100')}>
        <div className="font-medium">{title}</div>
        <div className="mt-1 text-[11px] opacity-80">{detail}</div>
      </button>)}
    </div>
  </div>;
}

function CursorSetupCard({
  grokKey,
  apiKey,
  onApiKeyChange,
  apiBase,
  onApiBaseChange,
  repoInput,
  onRepoInputChange,
  ghToken,
  onGhTokenChange,
  me,
  connecting,
  error,
  resolvedBase,
  onConnect,
  onDisconnect,
}: {
  grokKey: boolean;
  apiKey: string;
  onApiKeyChange: (v: string) => void;
  apiBase: string;
  onApiBaseChange: (v: string) => void;
  repoInput: string;
  onRepoInputChange: (v: string) => void;
  ghToken: string;
  onGhTokenChange: (v: string) => void;
  me: CursorMe | null;
  connecting: boolean;
  error: string;
  resolvedBase: string;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [collapsed, setCollapsed] = useState(!!me);

  const needsProxyHint =
    !grokKey &&
    !!error &&
    (error.includes('CORS') ||
      error.includes('反代') ||
      error.includes('无法连接 Cursor API'));

  return (
    <div className="workshop-card">
      <button
        type="button"
        className="flex w-full items-center gap-2.5 text-left"
        onClick={() => setCollapsed((c) => !c)}
      >
        <Cloud size={16} className={me ? 'text-sky-500' : 'text-ink-400'} />
        <span className="font-medium text-ink-700">{grokKey ? 'Grok' : 'Cursor Cloud'}</span>
        {me && (
          <span className="ml-1 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] text-sky-700 ring-1 ring-sky-200">
            {grokKey ? '直接炼制' : me.userEmail || me.apiKeyName}
          </span>
        )}
        <div className="flex-1" />
        <ChevronDown
          size={14}
          className={`text-ink-400 transition-transform ${collapsed ? '' : 'rotate-180'}`}
        />
      </button>

      {!collapsed && (
        <div className="mt-3 space-y-3">
          {!me ? (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-500">
                  {grokKey ? 'Grok API Key' : 'API Key'}
                </label>
                <div className="flex gap-2">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => onApiKeyChange(e.target.value)}
                    placeholder={grokKey ? 'xai-…' : 'Cursor Cloud API Key'}
                    className="workshop-input flex-1"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="rounded-lg border border-lavender-100 px-3 py-2 text-xs text-ink-500 hover:bg-lavender-50"
                  >
                    {showKey ? '隐藏' : '显示'}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-ink-400">
                  {grokKey ? (
                    <>
                      这是 console.x.ai 的 Key，粘贴就能炼制，不用勾权限。用量走 Grok。Key 只存在浏览器本地。
                    </>
                  ) : (
                    <>
                      请使用有权启动 Cloud Agents 的 Cursor Key。仅保存在本机。
                    </>
                  )}
                </p>
              </div>

              {grokKey && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-500">
                    GitHub Token（读写这个仓库）
                  </label>
                  <input
                    type="password"
                    value={ghToken}
                    onChange={(e) => onGhTokenChange(e.target.value)}
                    placeholder="ghp_… 或 github_pat_…"
                    className="workshop-input w-full"
                    autoComplete="off"
                  />
                  <p className="mt-1 text-[11px] text-ink-400">
                    Grok 在浏览器里改文件，提交前会先给你看 diff。Token 只存在这台设备。
                  </p>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-ink-500">
                  {grokKey ? '仓库' : '仓库（Cursor GitHub App 已授权的）'}
                </label>
                <input
                  type="text"
                  value={repoInput}
                  onChange={(e) => onRepoInputChange(e.target.value)}
                  placeholder="owner/repo 或 https://github.com/owner/repo"
                  className="workshop-input w-full"
                />
              </div>

              {!grokKey && (
              <div className={needsProxyHint ? 'rounded-lg ring-1 ring-amber-300 bg-amber-50/50 p-2.5' : ''}>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-ink-500">
                    API Base / 反代（空 = 自动）
                  </label>
                  <button
                    type="button"
                    onClick={() => onApiBaseChange(PROXY_BASE)}
                    className="shrink-0 text-[11px] text-sky-700 underline decoration-sky-300 underline-offset-2"
                  >
                    填入 {PROXY_BASE}
                  </button>
                </div>
                <input
                  type="text"
                  value={apiBase}
                  onChange={(e) => onApiBaseChange(e.target.value)}
                  placeholder={resolvedBase}
                  className="workshop-input w-full font-mono text-xs"
                />
                <p className="mt-1 text-[11px] text-ink-400">
                  当前解析：
                  <code className="mx-1 rounded bg-ink-50 px-1">{resolvedBase}</code>
                  · 部署站 / 自定义域名请用同源反代
                  <code className="mx-1 rounded bg-ink-50 px-1">{PROXY_BASE}</code>
                </p>
              </div>
              )}

              {error && (
                <div className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 ring-1 ring-red-200">
                  <XCircle size={14} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 space-y-1.5">
                    <div>{error}</div>
                    {needsProxyHint && apiBase.trim() !== PROXY_BASE && (
                      <button
                        type="button"
                        onClick={() => onApiBaseChange(PROXY_BASE)}
                        className="rounded-md bg-white px-2 py-1 text-[11px] font-medium text-sky-800 ring-1 ring-sky-200"
                      >
                        一键改用同源反代 {PROXY_BASE}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={onConnect}
                disabled={connecting || !apiKey.trim() || !repoInput.trim() || (grokKey && !ghToken.trim())}
                className="workshop-btn-primary w-full"
              >
                {connecting ? (
                  <><Loader2 size={14} className="animate-spin" /> 验证中…</>
                ) : (
                  <><KeyRound size={14} /> {grokKey ? '连接 Grok' : '连接 Cursor'}</>
                )}
              </button>
            </>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-800 ring-1 ring-sky-200">
                <CheckCircle2 size={15} />
                <div>
                  <div className="font-medium">{me.apiKeyName}</div>
                  <div className="text-[11px] text-sky-700">
                    {grokKey ? 'api.x.ai · 改完确认再提交' : me.userEmail || 'service account'} · {repoInput}
                  </div>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-500">仓库</label>
                <input
                  type="text"
                  value={repoInput}
                  onChange={(e) => onRepoInputChange(e.target.value)}
                  className="workshop-input w-full"
                />
              </div>
              <button
                type="button"
                onClick={onDisconnect}
                className="w-full rounded-lg border border-lavender-100 py-1.5 text-xs text-ink-500 transition hover:bg-lavender-50"
              >
                {grokKey ? '断开 Grok' : '断开 Cursor'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CursorAgentsCard({
  agents,
  runs,
  loading,
  selectedId,
  watching,
  onRefresh,
  onSelect,
  onWatch,
  onCancel,
}: {
  agents: CursorAgent[];
  runs: Record<string, CursorRun | undefined>;
  loading: boolean;
  selectedId?: string;
  watching: boolean;
  onRefresh: () => void;
  onSelect: (a: CursorAgent) => void;
  onWatch: (a: CursorAgent) => void;
  onCancel: (a: CursorAgent) => void;
}) {
  return (
    <div className="workshop-card space-y-3">
      <div className="flex items-center gap-2">
        <Cloud size={15} className="text-sky-600" />
        <span className="font-medium text-ink-700">我的 Agents</span>
        <span className="text-[11px] text-ink-400">云端后台 · 可多开</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="rounded-lg border border-lavender-100 px-2 py-1 text-[11px] text-ink-500 hover:bg-lavender-50 disabled:opacity-50"
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {agents.length === 0 ? (
        <p className="text-[12px] text-ink-400">
          还没有 Agent。下面写任务点「派给 Cursor」，会在云端自己跑完。
        </p>
      ) : (
        <ul className="space-y-2">
          {agents.map((a) => {
            const run = runs[a.id];
            const runStatus = run?.status ?? (a.latestRunId ? '…' : '—');
            const active =
              !!run && !isTerminalRunStatus(run.status);
            const selected = a.id === selectedId;
            return (
              <li
                key={a.id}
                className={`rounded-xl px-3 py-2.5 ring-1 ${
                  selected
                    ? 'bg-sky-50/80 ring-sky-200'
                    : 'bg-ink-50/40 ring-lavender-100'
                }`}
              >
                <button
                  type="button"
                  className="w-full text-left"
                  onClick={() => onSelect(a)}
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-ink-700">
                        {a.name || a.id}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-400">
                        <span
                          className={
                            active
                              ? 'font-medium text-amber-700'
                              : runStatus === 'FINISHED'
                                ? 'text-emerald-700'
                                : ''
                          }
                        >
                          {String(runStatus)}
                        </span>
                        <span className="opacity-50">·</span>
                        <span className="font-mono">{a.id.slice(0, 14)}…</span>
                      </div>
                    </div>
                  </div>
                </button>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <a
                    href={a.url || `https://cursor.com/agents/${a.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] text-sky-700 ring-1 ring-sky-200"
                  >
                    <ExternalLink size={11} />
                    Cursor
                  </a>
                  {active && (
                    <>
                      <button
                        type="button"
                        onClick={() => onWatch(a)}
                        disabled={watching && selected}
                        className="rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800 ring-1 ring-amber-200 disabled:opacity-50"
                      >
                        盯梢日志
                      </button>
                      <button
                        type="button"
                        onClick={() => onCancel(a)}
                        className="rounded-lg bg-red-50 px-2 py-1 text-[11px] text-red-700 ring-1 ring-red-200"
                      >
                        取消云端
                      </button>
                    </>
                  )}
                  {!active && runStatus === 'FINISHED' && (
                    <button
                      type="button"
                      onClick={() => onSelect(a)}
                      className="rounded-lg bg-white px-2 py-1 text-[11px] text-ink-600 ring-1 ring-lavender-100"
                    >
                      选中跟进
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CursorResultCard({
  agent,
  summary,
  branches,
  usage,
  followUp,
  onFollowUpChange,
  onFollowUp,
  runState,
}: {
  agent: CursorAgent;
  summary: string;
  branches: CursorGitBranch[];
  usage: { inputTokens: number; outputTokens: number; cost: number } | null;
  followUp: string;
  onFollowUpChange: (v: string) => void;
  onFollowUp: () => void;
  runState: RunState;
}) {
  const pr = branches.find((b) => b.prUrl);
  const branch = branches.find((b) => b.branch);

  return (
    <div className="workshop-card space-y-3">
      <div className="flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2.5 text-sm text-sky-900 ring-1 ring-sky-200">
        <Cloud size={15} className="mt-0.5 shrink-0 text-sky-600" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">{agent.name || agent.id}</div>
          {summary && <p className="mt-1 text-[12px] text-sky-800/90 whitespace-pre-wrap">{summary}</p>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <a
          href={agent.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-700"
        >
          <ExternalLink size={12} />
          在 Cursor 打开
        </a>
        {pr?.prUrl && (
          <a
            href={pr.prUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
          >
            <GithubIcon size={12} />
            查看 PR
          </a>
        )}
        {branch?.branch && (
          <span className="inline-flex items-center rounded-xl bg-ink-50 px-3 py-2 font-mono text-[11px] text-ink-600 ring-1 ring-lavender-100">
            {branch.branch}
          </span>
        )}
      </div>

      {usage && (
        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            ['输入', usage.inputTokens],
            ['输出', usage.outputTokens],
            ['合计', usage.inputTokens + usage.outputTokens],
          ].map(([label, val]) => (
            <div key={String(label)} className="rounded-lg bg-ink-50/60 px-2 py-1.5">
              <div className="text-[10px] text-ink-400">{label}</div>
              <div className="font-mono text-xs font-semibold text-ink-700">
                {Number(val).toLocaleString()}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2 border-t border-lavender-100 pt-3">
        <div className="text-xs font-medium text-ink-500">继续跟进（同一 Agent）</div>
        <textarea
          value={followUp}
          onChange={(e) => onFollowUpChange(e.target.value)}
          placeholder="例如：再补上单元测试 / 修一下 lint…"
          rows={2}
          className="workshop-input w-full resize-none"
          disabled={runState === 'running'}
        />
        <button
          type="button"
          onClick={onFollowUp}
          disabled={runState === 'running' || !followUp.trim()}
          className="workshop-btn-primary w-full"
        >
          <Play size={14} />
          发送跟进
        </button>
      </div>
    </div>
  );
}

function TaskCard({
  task,
  onTaskChange,
  engine,
  endpoints,
  selectedEndpointId,
  onEndpointChange,
  selectedModel,
  onModelChange,
  cursorModels,
  cursorModelId,
  onCursorModelChange,
  directGrok,
  autoCreatePR,
  onAutoCreatePRChange,
  agentMode,
  onAgentModeChange,
  runState,
  onRun,
  onStop,
  canRun,
}: {
  task: string;
  onTaskChange: (v: string) => void;
  engine: Engine;
  endpoints: Endpoint[];
  selectedEndpointId: string;
  onEndpointChange: (id: string) => void;
  selectedModel: string;
  onModelChange: (m: string) => void;
  cursorModels: CursorModel[];
  cursorModelId: string;
  onCursorModelChange: (id: string) => void;
  directGrok: boolean;
  autoCreatePR: boolean;
  onAutoCreatePRChange: (v: boolean) => void;
  agentMode: 'agent' | 'plan';
  onAgentModeChange: (m: 'agent' | 'plan') => void;
  runState: RunState;
  onRun: () => void;
  onStop: () => void;
  canRun: boolean;
}) {
  const activeEndpoint = endpoints.find((e) => e.id === selectedEndpointId);
  const models = activeEndpoint?.chatModels ?? [];
  const cheap = engine === 'local' && isCheapModel(selectedModel);

  return (
    <div className="workshop-card space-y-3">
      <div className="flex items-center gap-2">
        <FlaskConical size={15} className="text-amber-600" />
        <span className="font-medium text-ink-700">炼制任务</span>
        {engine === 'cursor' ? (
          <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700 ring-1 ring-sky-200">
            {directGrok ? 'Grok 额度' : 'Cursor 额度'}
          </span>
        ) : cheap ? (
          <span className="rounded-full bg-green-50 px-2 py-0.5 text-[10px] font-medium text-green-700 ring-1 ring-green-200">
            💰 省钱模式
          </span>
        ) : null}
      </div>

      <textarea
        value={task}
        onChange={(e) => onTaskChange(e.target.value)}
        placeholder="用一句话描述要做什么…&#10;例：给所有按钮添加 loading 状态&#10;例：把 fetch 调用统一改成 axios&#10;例：给项目添加深色模式支持"
        rows={4}
        className="workshop-input w-full resize-none"
        disabled={(engine === 'local' || directGrok) && runState === 'running'}
      />

      {engine === 'local' ? (
        <div className="flex flex-wrap gap-2">
          {endpoints.length > 1 && (
            <select
              value={selectedEndpointId}
              onChange={(e) => onEndpointChange(e.target.value)}
              className="workshop-select"
            >
              {endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name}
                </option>
              ))}
            </select>
          )}

          <select
            value={selectedModel}
            onChange={(e) => onModelChange(e.target.value)}
            className="workshop-select flex-1"
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m} {isCheapModel(m) ? '💰' : ''}
              </option>
            ))}
          </select>
        </div>
      ) : directGrok ? (
        <select
          value={cursorModelId}
          onChange={(e) => onCursorModelChange(e.target.value)}
          className="workshop-select w-full"
        >
          {cursorModels.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName || m.id}
            </option>
          ))}
        </select>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <select
              value={cursorModelId}
              onChange={(e) => onCursorModelChange(e.target.value)}
              className="workshop-select flex-1"
            >
              <option value="">默认模型</option>
              {cursorModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName || m.id}
                </option>
              ))}
            </select>
            <select
              value={agentMode}
              onChange={(e) => onAgentModeChange(e.target.value as 'agent' | 'plan')}
              className="workshop-select"
            >
              <option value="agent">Agent（直接改）</option>
              <option value="plan">Plan（先规划）</option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-600">
            <input
              type="checkbox"
              checked={autoCreatePR}
              onChange={(e) => onAutoCreatePRChange(e.target.checked)}
              className="rounded border-lavender-200"
            />
            完成后自动开 PR
          </label>
        </div>
      )}

      {engine === 'cursor' && !directGrok ? (
        <div className="space-y-2">
          <button
            type="button"
            onClick={onRun}
            disabled={!canRun}
            className="workshop-btn-primary w-full"
          >
            <Play size={14} />
            {runState === 'running' ? '再派一个 Agent' : '派给 Cursor'}
          </button>
          {runState === 'running' && (
            <button
              type="button"
              onClick={onStop}
              className="w-full rounded-xl border border-sky-200 bg-sky-50 py-2.5 text-sm font-medium text-sky-800 transition hover:bg-sky-100"
            >
              <div className="flex items-center justify-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                停止盯梢（云端继续跑）
              </div>
            </button>
          )}
          <p className="text-[11px] text-ink-400">
            派发后由 Cursor 云端后台施工，可关页面；可同时开多个 Agent。
          </p>
        </div>
      ) : directGrok && runState === 'running' ? (
        <button
          type="button"
          onClick={onStop}
          className="w-full rounded-xl border border-amber-200 bg-amber-50 py-2.5 text-sm font-medium text-amber-800 transition hover:bg-amber-100"
        >
          <div className="flex items-center justify-center gap-2">
            <Loader2 size={14} className="animate-spin" />
            停止炼制
          </div>
        </button>
      ) : runState !== 'running' ? (
        <div className="space-y-2">
          <button
            type="button"
            onClick={onRun}
            disabled={!canRun}
            className="workshop-btn-primary w-full"
          >
            <Play size={14} />
            {directGrok ? '用 Grok 炼制' : '开始炼制'}
          </button>
          {directGrok && (
            <p className="text-[11px] text-ink-400">
              用这把 Grok Key 直接改仓库。改完先看 diff，确认后再提交。
            </p>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={onStop}
          className="w-full rounded-xl border border-red-200 bg-red-50 py-2.5 text-sm font-medium text-red-600 transition hover:bg-red-100"
        >
          <div className="flex items-center justify-center gap-2">
            <Loader2 size={14} className="animate-spin" />
            炼制中… 点击停止
          </div>
        </button>
      )}
    </div>
  );
}

function ExecutionLog({
  logs,
  logEndRef,
}: {
  logs: LogEntry[];
  logEndRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [collapsed, setCollapsed] = useState(false);

  const iconMap: Record<LogEntry['type'], React.ReactNode> = {
    info: <div className="h-1.5 w-1.5 rounded-full bg-ink-300 mt-1.5 shrink-0" />,
    success: <CheckCircle2 size={13} className="text-emerald-500 mt-0.5 shrink-0" />,
    error: <XCircle size={13} className="text-red-500 mt-0.5 shrink-0" />,
    tool: <Sparkles size={13} className="text-amber-500 mt-0.5 shrink-0" />,
    system: <FlaskConical size={13} className="text-lavender-500 mt-0.5 shrink-0" />,
  };

  return (
    <div className="workshop-card">
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left"
        onClick={() => setCollapsed((c) => !c)}
      >
        <Sparkles size={14} className="text-amber-500" />
        <span className="text-sm font-medium text-ink-700">执行日志</span>
        <span className="ml-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-600">
          {logs.length}
        </span>
        <div className="flex-1" />
        <ChevronDown
          size={14}
          className={`text-ink-400 transition-transform ${collapsed ? '' : 'rotate-180'}`}
        />
      </button>

      {!collapsed && (
        <div className="mt-3 max-h-64 overflow-y-auto rounded-lg bg-ink-50/60 p-3">
          <div className="space-y-1.5">
            {logs.map((log) => (
              <div key={log.id} className="flex items-start gap-2 text-[12px]">
                {iconMap[log.type]}
                <span
                  className={
                    log.type === 'error'
                      ? 'text-red-600'
                      : log.type === 'success'
                      ? 'text-emerald-700'
                      : log.type === 'tool'
                      ? 'text-amber-700'
                      : log.type === 'system'
                      ? 'text-lavender-600'
                      : 'text-ink-600'
                  }
                >
                  {log.message}
                </span>
              </div>
            ))}
          </div>
          <div ref={logEndRef} />
        </div>
      )}
    </div>
  );
}

function ResultPanel({
  stagedChanges,
  agentSummary,
  usage,
  model,
  beautyReport,
  beautyRunning,
  activeTab,
  onTabChange,
  expandedFile,
  onExpandFile,
  copiedPath,
  onCopyPath,
  onBeautyReview,
  onCommit,
  committing,
  commitDone,
  repoInfo,
}: {
  stagedChanges: StagedChange[];
  agentSummary: string;
  usage: { inputTokens: number; outputTokens: number; cost: number } | null;
  model: string;
  beautyReport: BeautyReport | null;
  beautyRunning: boolean;
  activeTab: ActiveTab;
  onTabChange: (t: ActiveTab) => void;
  expandedFile: string | null;
  onExpandFile: (p: string | null) => void;
  copiedPath: string | null;
  onCopyPath: (p: string) => void;
  onBeautyReview: () => void;
  onCommit: () => void;
  committing: boolean;
  commitDone: string | null;
  repoInfo: { fullName: string; defaultBranch: string } | null;
}) {
  return (
    <div className="workshop-card space-y-3">
      {/* Agent 摘要 */}
      {agentSummary && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-800 ring-1 ring-amber-200">
          <FlaskConical size={15} className="mt-0.5 shrink-0 text-amber-600" />
          <p>{agentSummary}</p>
        </div>
      )}

      {/* 提交区域 */}
      {stagedChanges.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          {!commitDone ? (
            <>
              <button
                type="button"
                onClick={onCommit}
                disabled={committing}
                className="workshop-btn-primary"
              >
                {committing ? (
                  <><Loader2 size={13} className="animate-spin" /> 提交中…</>
                ) : (
                  <><GitCommitHorizontal size={13} /> 提交 {stagedChanges.length} 个文件到 GitHub</>
                )}
              </button>
              <button
                type="button"
                onClick={onBeautyReview}
                disabled={beautyRunning}
                className="flex items-center gap-1.5 rounded-xl border border-lavender-200 bg-lavender-50 px-4 py-2 text-sm font-medium text-lavender-700 transition hover:bg-lavender-100"
              >
                {beautyRunning ? (
                  <><Loader2 size={13} className="animate-spin" /> 审查中…</>
                ) : (
                  <><Eye size={13} /> 美化审查</>
                )}
              </button>
            </>
          ) : (
            <a
              href={commitDone}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
            >
              <CheckCircle2 size={14} />
              已提交到 GitHub · 点击查看 →
            </a>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 border-b border-lavender-100">
        {([
          ['changes', <FileCode2 size={13} />, `文件变更 (${stagedChanges.length})`],
          ['beauty', <Eye size={13} />, '美化审查'],
          ['cost', <DollarSign size={13} />, '用量'],
        ] as [ActiveTab, React.ReactNode, string][]).map(([tab, icon, label]) => (
          <button
            key={tab}
            type="button"
            onClick={() => onTabChange(tab)}
            className={`flex items-center gap-1.5 rounded-t-lg px-3 py-2 text-xs font-medium transition ${
              activeTab === tab
                ? 'border-b-2 border-amber-500 text-amber-700'
                : 'text-ink-500 hover:text-ink-700'
            }`}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>

      {/* Tab 内容 */}
      {activeTab === 'changes' && (
        <FileChangesTab
          changes={stagedChanges}
          expandedFile={expandedFile}
          onExpandFile={onExpandFile}
          copiedPath={copiedPath}
          onCopyPath={onCopyPath}
        />
      )}
      {activeTab === 'beauty' && (
        <BeautyTab
          report={beautyReport}
          running={beautyRunning}
          onRunReview={onBeautyReview}
          hasChanges={stagedChanges.length > 0}
        />
      )}
      {activeTab === 'cost' && (
        <CostTab usage={usage} model={model} repoInfo={repoInfo} />
      )}
    </div>
  );
}

function FileChangesTab({
  changes,
  expandedFile,
  onExpandFile,
  copiedPath,
  onCopyPath,
}: {
  changes: StagedChange[];
  expandedFile: string | null;
  onExpandFile: (p: string | null) => void;
  copiedPath: string | null;
  onCopyPath: (p: string) => void;
}) {
  if (changes.length === 0) {
    return (
      <div className="py-8 text-center text-sm text-ink-400">
        暂无文件变更
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {changes.map((c) => {
        const isExpanded = expandedFile === c.path;
        const ext = c.path.split('.').pop() ?? '';
        return (
          <div
            key={c.path}
            className="overflow-hidden rounded-lg border border-lavender-100"
          >
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-lavender-50"
              onClick={() => onExpandFile(isExpanded ? null : c.path)}
            >
              <FileCode2 size={13} className="shrink-0 text-amber-500" />
              <span className="flex-1 truncate font-mono text-[12px] text-ink-700">
                {c.path}
              </span>
              <span className="shrink-0 text-[10px] text-ink-400">{ext}</span>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onCopyPath(c.path); }}
                className="shrink-0 rounded p-1 text-ink-400 hover:bg-lavender-100"
              >
                {copiedPath === c.path ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
              </button>
              {isExpanded ? <ChevronUp size={13} className="text-ink-400" /> : <ChevronDown size={13} className="text-ink-400" />}
            </button>

            {isExpanded && (
              <div className="border-t border-lavender-100">
                {c.reason && (
                  <div className="border-b border-lavender-50 bg-amber-50/40 px-3 py-1.5 text-[11px] text-amber-700">
                    {c.reason}
                  </div>
                )}
                <pre className="max-h-80 overflow-auto bg-ink-50/40 p-3 font-mono text-[11px] text-ink-700 leading-relaxed">
                  {c.content}
                </pre>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function BeautyTab({
  report,
  running,
  onRunReview,
  hasChanges,
}: {
  report: BeautyReport | null;
  running: boolean;
  onRunReview: () => void;
  hasChanges: boolean;
}) {
  if (running) {
    return (
      <div className="flex flex-col items-center gap-3 py-10">
        <Loader2 size={24} className="animate-spin text-lavender-400" />
        <p className="text-sm text-ink-500">美化炼金师正在审查…</p>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-center">
        <Eye size={28} className="text-lavender-300" />
        <p className="text-sm text-ink-500">
          {hasChanges
            ? '点击「美化审查」让 AI 分析 UI 文件并给出改进建议'
            : '先完成炼制任务，再运行美化审查'}
        </p>
        {hasChanges && (
          <button
            type="button"
            onClick={onRunReview}
            className="flex items-center gap-2 rounded-xl bg-lavender-100 px-4 py-2 text-sm font-medium text-lavender-700 hover:bg-lavender-200"
          >
            <Eye size={14} />
            运行美化审查
          </button>
        )}
      </div>
    );
  }

  const scoreColor = (s: number) =>
    s >= 8 ? 'text-emerald-600' : s >= 6 ? 'text-amber-600' : 'text-red-500';
  const scoreBar = (s: number) =>
    `${(s / 10) * 100}%`;
  const barColor = (s: number) =>
    s >= 8 ? 'bg-emerald-400' : s >= 6 ? 'bg-amber-400' : 'bg-red-400';

  const severityIcon = {
    critical: <XCircle size={12} className="text-red-500 shrink-0 mt-0.5" />,
    warning: <AlertCircle size={12} className="text-amber-500 shrink-0 mt-0.5" />,
    suggestion: <Sparkles size={12} className="text-lavender-500 shrink-0 mt-0.5" />,
  };

  return (
    <div className="space-y-4">
      {/* 总分 */}
      <div className="flex items-center gap-4 rounded-xl bg-lavender-50 px-4 py-3 ring-1 ring-lavender-100">
        <div className="text-center">
          <div className={`text-3xl font-bold ${scoreColor(report.score.overall)}`}>
            {report.score.overall}
          </div>
          <div className="text-[10px] text-ink-400">/ 10</div>
        </div>
        <div className="flex-1">
          <div className="text-sm font-medium text-ink-700">美化综合评分</div>
          <div className="text-[11px] text-ink-400">{report.model}</div>
        </div>
      </div>

      {/* 各维度评分 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {(
          [
            ['色彩', report.score.colors],
            ['排版', report.score.typography],
            ['间距', report.score.spacing],
            ['一致性', report.score.consistency],
            ['可访问性', report.score.accessibility],
          ] as [string, number][]
        ).map(([label, score]) => (
          <div key={label} className="rounded-lg bg-ink-50/60 px-3 py-2">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] text-ink-500">{label}</span>
              <span className={`text-xs font-semibold ${scoreColor(score)}`}>{score}</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-ink-200">
              <div
                className={`h-full rounded-full transition-all ${barColor(score)}`}
                style={{ width: scoreBar(score) }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* 摘要 */}
      {report.summary && (
        <p className="rounded-lg bg-ink-50/60 px-3 py-2 text-[12px] text-ink-600 leading-relaxed">
          {report.summary}
        </p>
      )}

      {/* 亮点 */}
      {report.highlights.length > 0 && (
        <ul className="space-y-1">
          {report.highlights.map((h, i) => (
            <li key={i} className="flex items-start gap-2 text-[12px] text-ink-600">
              <span className="mt-0.5 shrink-0 opacity-70">•</span>
              {h}
            </li>
          ))}
        </ul>
      )}

      {/* 问题列表 */}
      {report.issues.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-ink-500">发现的问题</div>
          {report.issues.map((issue, i) => (
            <div
              key={i}
              className="rounded-lg border border-lavender-100 bg-lavender-50/40 px-3 py-2"
            >
              <div className="flex items-start gap-2">
                {severityIcon[issue.severity]}
                <div className="flex-1 min-w-0">
                  {issue.file && (
                    <div className="font-mono text-[10px] text-ink-400 mb-0.5 truncate">{issue.file}</div>
                  )}
                  <div className="text-[12px] text-ink-700">{issue.message}</div>
                  {issue.fix && (
                    <div className="mt-1 text-[11px] text-lavender-600">
                      💡 {issue.fix}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CostTab({
  usage,
  model,
}: {
  usage: { inputTokens: number; outputTokens: number; cost: number } | null;
  model: string;
  repoInfo?: { fullName: string; defaultBranch: string } | null;
}) {
  if (!usage) {
    return (
      <div className="py-8 text-center text-sm text-ink-400">
        炼制完成后显示用量统计
      </div>
    );
  }

  const total = usage.inputTokens + usage.outputTokens;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {[
          ['输入 Token', usage.inputTokens.toLocaleString()],
          ['输出 Token', usage.outputTokens.toLocaleString()],
          ['总计', total.toLocaleString()],
        ].map(([label, val]) => (
          <div key={label} className="rounded-lg bg-ink-50/60 px-3 py-2 text-center">
            <div className="text-[11px] text-ink-400">{label}</div>
            <div className="mt-0.5 font-mono text-sm font-semibold text-ink-700">{val}</div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between rounded-xl bg-amber-50 px-4 py-3 ring-1 ring-amber-100">
        <div>
          <div className="text-xs text-amber-700 font-medium">预估费用</div>
          <div className="text-[11px] text-amber-600">模型: {model}</div>
        </div>
        <div className="text-right">
          <div className="text-lg font-bold text-amber-700">
            ${usage.cost.toFixed(4)}
          </div>
          <div className="text-[10px] text-amber-500">USD (估算)</div>
        </div>
      </div>

      {isCheapModel(model) && (
        <div className="flex items-start gap-2 rounded-lg bg-green-50 px-3 py-2 text-[11px] text-green-700 ring-1 ring-green-200">
          <CheckCircle2 size={12} className="mt-0.5 shrink-0" />
          已启用省钱模式：使用低价模型，通常比 Sonnet/GPT-4 便宜 10–20 倍。
        </div>
      )}
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────

// 简单的费用估算（从 pricing.ts 逻辑简化而来）
const PRICING_MAP: Record<string, { input: number; output: number }> = {
  haiku: { input: 0.8, output: 4 },
  'claude-3-5-haiku': { input: 0.8, output: 4 },
  'claude-3-5-sonnet': { input: 3, output: 15 },
  'claude-sonnet-4': { input: 3, output: 15 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'deepseek-v3': { input: 0.27, output: 1.1 },
};

function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  let price = { input: 3, output: 15 };
  for (const [key, p] of Object.entries(PRICING_MAP)) {
    if (model.toLowerCase().includes(key)) {
      price = p;
      break;
    }
  }
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

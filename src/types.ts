export type MemoryScope = 'global' | 'project';

export interface MemoryItem {
  id: string;
  category: 'rule' | 'fact' | 'log';
  scope?: MemoryScope;
  workdir?: string | null;
  threadId?: string | null;
  text: string;
  createdAt: string;
}

export type EffortTier = 'low' | 'medium' | 'high' | 'xhigh';

export interface GroupMemberModelOverride {
  model?: string | null;
  effort?: EffortTier;
}

export type GroupPresetMode = 'default' | 'speed' | 'balanced' | 'deep' | 'custom';

export interface ProjectThread {
  id: string;
  title: string;
  workdir?: string | null;
  model?: string | null;
  effort?: EffortTier;
  claudeSessionId?: string | null;
  conversationId?: string | null;
  consultConversationId?: string | null;
  agDispatchConversationId?: string | null;
  agChildConversationIds?: string[];
  agPendingCreate?: boolean;
  groupSessions?: Record<string, string>;
  groupModelOverrides?: Record<string, GroupMemberModelOverride>;
  groupPresetMode?: GroupPresetMode;
  dispatchSessions?: Record<string, { claudeSessionId?: string | null; conversationId?: string | null }>;
  consultSessions?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface EngineModelTier {
  id: EffortTier;
  label: string;
  shortLabel: string;
  rawModelId?: string;
}

export interface EngineModelItem {
  id: string;
  label: string;
  group: string;
  description?: string;
  badge?: string;
  tiers?: EngineModelTier[];
  defaultTier?: EffortTier;
  rawIds?: string[];
  source?: string;
}

export interface EngineModelCatalog {
  engine: string;
  defaultLabel: string;
  items: EngineModelItem[];
  source: string;
  updatedAt: number;
  error?: string;
}

export interface GitCheckpoint {
  cwd: string;
  head: string;
  stashHash?: string | null;
  createdAt: string;
}

export interface GitDiffInfo {
  cwd: string;
  baseRef: string;
  checkpoint?: GitCheckpoint | null;
  files: { file: string; insertions: number; deletions: number; untracked?: boolean }[];
  fileCount: number;
  insertions: number;
  deletions: number;
  patch: string;
  rolledBack?: boolean;
}

export interface GitRepoStatus {
  isRepo: boolean;
  cwd: string;
  branch?: string;
  head?: string;
  dirtyCount?: number;
  files?: { status: string; file: string }[];
  error?: string;
}

export type PlanetPresetId =
  | 'earth'
  | 'saturn'
  | 'mars'
  | 'emerald'
  | 'amethyst'
  | 'obsidian_lava'
  | 'ice'
  | 'solar';

export interface Bot {
  id: string;
  kind?: 'bot' | 'group';
  name: string;
  role: string;
  color: string;
  blob: number;
  planetPreset?: PlanetPresetId;
  planetRing?: boolean;
  engine?: 'claude' | 'antigravity' | 'codex' | `custom:${string}`;
  providerId?: string | null;
  model?: string | null;
  effort?: EffortTier;
  groupSessions?: Record<string, string>;
  groupModelOverrides?: Record<string, GroupMemberModelOverride>;
  groupPresetMode?: GroupPresetMode;
  memberIds?: string[];
  hostBotId?: string | null;
  conversationId?: string | null;
  consultConversationId?: string | null;
  claudeSessionId?: string | null;
  pinned?: boolean;
  hidden?: boolean;
  workdir?: string | null;
  activeThreadId?: string;
  threads?: ProjectThread[];
  memory: string;
  memoryItems?: MemoryItem[];
  createdAt: string;
}

export interface RoundtableSeat {
  botId: string;
  name: string;
  role: string;
  engine: string;
  color: string;
  blob: number;
  round: number;
  status: 'running' | 'done' | 'error' | 'cancelled';
  content: string;
  stance?: 'approve' | 'conditional' | 'oppose' | null;
  stanceLabel?: string;
  effort?: string;
  model?: string;
  durationMs?: number;
  taskId?: string;
}

export interface RoundtableData {
  id: string;
  topic: string;
  question: string;
  context?: string;
  mode: 'review' | 'compare' | 'debate';
  totalRounds: number;
  currentRound: number;
  intro?: string;
  focusNotes?: Record<string, string>;
  contextMeta?: {
    projectDir?: string | null;
    fileCount?: number;
    historyCount?: number;
  };
  participants: {
    botId: string;
    name: string;
    role: string;
    color: string;
    blob: number;
    engine: string;
  }[];
  seats: RoundtableSeat[];
  verdict?: {
    status: 'running' | 'done' | 'error';
    content: string;
    model?: string;
    durationMs?: number;
    tokens?: number;
  } | null;
}

export interface MessageSegment {
  id: string;
  kind: 'thinking' | 'text' | 'tool';
  text?: string;
  name?: string;
  summary?: string;
  toolId?: string;
  startedAt: number;
  endedAt?: number;
  done?: boolean;
}

export interface Message {
  id: string;
  botId: string;
  threadId?: string;
  role: 'user' | 'bot' | 'system';
  kind: 'text' | 'approval' | 'routine' | 'choices' | 'dispatch' | 'discuss' | 'roundtable';
  content: string;
  status?: 'queued' | 'running' | 'done' | 'error' | 'pending' | 'approved' | 'cancelled';
  taskId?: string;
  taskPrompt?: string;
  deletePreview?: {
    existing: string[];
    skipped: string[];
    blocked?: string[];
  };
  model?: string;
  toolCount?: number;
  durationMs?: number;
  tokens?: number;
  liveLine?: string;
  thinking?: string;
  trace?: string[];
  segments?: MessageSegment[];
  gitDiff?: GitDiffInfo | null;
  senderBotId?: string;
  senderName?: string;
  senderRole?: string;
  senderColor?: string;
  senderBlob?: number;
  replyTo?: {
    messageId?: string;
    author: string;
    snippet: string;
  };
  routineId?: string | null;
  routineLabel?: string | null;
  choice?: { question: string; options: { label: string; description?: string }[] };
  answered?: string;
  dispatch?: {
    to: string;
    name: string;
    task: string;
    why?: string;
    handoffFrom?: string;
    childTaskId?: string;
    targetBotId?: string;
    targetColor?: string;
    targetBlob?: number;
    targetRole?: string;
    fromBotId?: string;
    fromName?: string;
    fromColor?: string;
    fromBlob?: number;
  };
  discuss?: {
    phase: 'opinion' | 'summary';
    topic: string;
    question?: string;
    round?: number;
    name?: string;
    role?: string;
    color?: string;
    blob?: number;
    participants?: string[];
  };
  roundtable?: RoundtableData;
  summaryMeta?: {
    participants: string[];
    totalTurns: number;
  };
  deliverable?: string;
  createdAt: string;
}

export interface Task {
  id: string;
  botId: string;
  hostBotId?: string;
  threadId?: string;
  type: 'chat' | 'computer' | 'dispatch' | 'discuss';
  status: 'queued' | 'running' | 'needs_approval' | 'done' | 'error' | 'cancelled';
  prompt: string;
  output?: string;
  error?: string;
  model?: string;
  durationMs?: number;
  tokens?: number;
  label?: string;
  log?: string[];
  live?: string;
  parentId?: string;
  autoDispatch?: boolean;
  depth?: number;
  destructive?: boolean;
  resumable?: boolean;
  runState?: 'running' | 'idle';
  attemptId?: string;
  heartbeatAt?: string;
  preflightAt?: string;
  checkedPaths?: string[];
  skippedPaths?: string[];
  approval?: {
    state: 'pending' | 'approved' | 'interrupted' | 'invalid' | 'cancelled' | 'error' | 'done';
    kind?: 'normal' | 'destructive';
    prompt?: string;
    requestedAt?: string;
    approvedAt?: string;
    updatedAt?: string;
    invalidReason?: string;
    autoApproved?: boolean;
  };
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  messageId?: string;
}

export interface RoutineRunRecord {
  at: string;
  status: 'done' | 'error' | 'cancelled';
  durationMs?: number;
  snippet?: string;
}

export interface Routine {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  trigger?: 'schedule' | 'file';
  watchPath?: string;
  schedule: 'hourly' | 'interval' | 'daily' | 'weekdays' | 'weekly';
  time: string;
  weekday: number;
  intervalMin: number;
  enabled: boolean;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastRuns?: RoutineRunRecord[];
  scheduleLabel?: string;
}

export interface CustomEngineFallback {
  label?: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
}

export interface CustomEngine {
  id: string;
  name: string;
  type: 'cli' | 'openai-http';
  enabled: boolean;
  description: string;
  createdAt: string;
  command?: string;
  argsTemplate?: string;
  workdir?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  systemPrompt?: string;
  localOptions?: { temperature?: number; num_ctx?: number; top_p?: number };
  fallbacks?: CustomEngineFallback[];
}

export interface PromptPreset {
  id: string;
  name: string;
  description: string;
  content: string;
  source?: string;
}

export interface Provider {
  id: string;
  name: string;
  kind: 'claude' | 'codex' | 'antigravity' | 'openai-http' | 'anthropic-http' | 'custom-cli';
  engineId?: string;
  baseUrl?: string;
  model?: string;
  models?: string[];
  keyRef?: string;
  env?: Record<string, string>;
  systemPrompt?: string;
  modelMap?: { sonnet?: string; opus?: string; haiku?: string };
  websiteUrl?: string;
  notes?: string;
  modelEntries?: { label: string; model: string; effort: string }[];
  source?: string;
  priority: number;
  failover: boolean;
  enabled: boolean;
  costMultiplier?: number;
  limits?: { dailyUsd?: number | null; monthlyUsd?: number | null };
  createdAt?: string;
  updatedAt?: string;
}

export interface ProviderPublic extends Provider {
  hasKey?: boolean;
  keyPreview?: string;
}

export interface ProviderHealth {
  state: 'unknown' | 'healthy' | 'degraded' | 'open';
  failures: number;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
  lastError?: string | null;
  openUntil?: number;
}

export interface LedgerBucket {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  errors?: number;
  avgLatencyMs: number;
}

export interface LedgerSummary {
  total: LedgerBucket;
  today: LedgerBucket;
  week: LedgerBucket;
  byProvider: ({ providerId: string; name: string } & LedgerBucket)[];
  byModel: ({ model: string } & LedgerBucket)[];
  byDay: { date: string; requests: number; costUsd: number }[];
  firstDate: string | null;
  eventCount: number;
}

export interface GatewayLogEntry {
  ts: string;
  kind: string;
  providerName: string;
  model: string;
  status: number;
  latencyMs: number;
  attempt: number;
  error?: string;
}

export interface GatewayStatus {
  running: boolean;
  port: number;
  url: string;
  enabled: boolean;
  syncCli: boolean;
  modes: { claude: 'direct' | 'route' | 'aggregate'; codex: 'direct' | 'route' | 'aggregate'; http: 'direct' | 'route' | 'aggregate' };
  activeProviders: { claude: string; codex: string; http: string };
  followGlobal?: { claude: boolean; codex: boolean; http: boolean };
  globalApi?: { enabled: boolean; providerId: string };
  reqCount: number;
  lastError?: string;
}

export interface McpServerItem {
  id: string;
  name: string;
  description: string;
  command?: string;
  args?: string[];
  url?: string;
  enabledClaude: boolean;
  enabledCodex: boolean;
  source?: string;
}

export interface ProviderBalance {
  supported: boolean;
  ok?: boolean;
  available?: boolean;
  currency?: string;
  totalBalance?: string;
}

export interface UpdateState {
  phase: 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'downloaded' | 'error';
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  downloadUrl: string;
  sha512?: string;
  fileName?: string;
  totalBytes: number;
  downloadedBytes: number;
  percent: number;
  installerPath?: string;
  checkedAt?: string;
  error?: string;
}

export interface VoiceSettings {
  enabled: boolean;
  engine?: 'faster-whisper';
  pythonPath?: string;
  model: 'tiny' | 'base' | 'small' | 'medium' | 'large-v3-turbo' | string;
  language: 'zh' | 'en' | 'auto' | string;
  device: 'auto' | 'cuda' | 'cpu' | string;
  hotkey?: string;
  initialPrompt?: string;
}

export interface VoiceModelOption {
  id: string;
  label: string;
  desc: string;
}

export interface VoiceStatus {
  pythonPath: string;
  pythonVersion: string;
  fasterWhisperInstalled: boolean;
  fasterWhisperVersion: string;
  cudaDevices: number;
  downloadedModels: string[];
  modelsDir: string;
  availableModels: VoiceModelOption[];
  workerState: 'idle' | 'loading' | 'ready' | 'error';
  workerModel: string;
  workerDevice: string;
  workerComputeType: string;
  lastError: string;
  installing: boolean;
  config: VoiceSettings;
}

export interface Settings {
  theme: 'bento' | 'soot' | 'ivory' | 'ios' | 'ios-dark' | 'light' | 'dark' | 'system';
  language: string;
  autonomyMode?: 'plan' | 'safe' | 'auto';
  tutorialCompleted?: boolean;
  globalWorkdir?: string;
  autoApprove: boolean;
  autoDispatch?: boolean;
  autoDiscuss?: boolean;
  notify: boolean;
  runInTray?: boolean;
  executionOnThisComputer: boolean;
  engineTimeoutMs: number;
  models: string[];
  voice?: VoiceSettings;
  codex: { enabled: boolean; path: string; sandbox: string; workspace: string };
  antigravity: { enabled: boolean; transport?: 'cli' | 'desktop'; cliPath?: string; dataDir: string };
  claude: { enabled: boolean; mode?: 'cc-switch' | 'custom'; nativeMode?: boolean; path?: string; baseUrl: string; authToken: string; model: string };
  customEngines: CustomEngine[];
  providers?: Provider[];
  providerHealth?: Record<string, ProviderHealth>;
  ledger?: { retentionDays: number };
  update?: { autoCheck?: boolean; feedUrl?: string };
  gateway?: { enabled: boolean; port: number; tokenRef: string; mode: string };
}

export interface EngineStatus {
  antigravity: { available: boolean; mode?: string; cliPath?: string; detail?: string; httpPort?: number; version?: string; error?: string };
  claude: {
    available: boolean;
    mode?: 'cc-switch' | 'custom';
    nativeMode?: boolean;
    path?: string | null;
    baseUrl?: string;
    hasToken?: boolean;
    model?: string;
    ccSwitch?: {
      installed: boolean;
      exePath?: string | null;
      proxyManaged: boolean;
      proxyListening: boolean;
      proxyAddress: string;
      mappedModel?: string;
      routeDesc?: string;
    };
  };
  codex: { enabled: boolean; available: boolean; path: string; sandbox: string };
  custom: {
    id: string;
    name: string;
    type: string;
    enabled: boolean;
    available: boolean;
    model?: string;
    baseUrl?: string;
    isLocal?: boolean;
    error?: string;
  }[];
}

export interface UsageSummary {
  local: {
    totalTasks: number;
    doneCount: number;
    errorCount: number;
    successRate: number;
    totalTokens: number;
    todayTokens: number;
    avgDurationMs: number;
    byBot: { botId: string; name: string; color: string; count: number; tokens: number; errors: number }[];
  };
  ccSwitch: {
    available: boolean;
    today?: {
      requests: number;
      success: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      costUsd: number;
      avgLatencyMs: number;
    };
    week?: {
      requests: number;
      success: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      costUsd: number;
      avgLatencyMs: number;
    };
    byModel?: { model: string; requests: number; tokens: number; costUsd: number }[];
  };
}

export type Panel = 'details' | 'library' | 'computer' | 'usage' | null;

export interface LocalOllamaModel {
  name: string;
  model: string;
  size: number;
  modifiedAt?: string;
  digest?: string;
  family?: string;
  families?: string[];
  parameterSize?: string;
  quantization?: string;
  format?: string;
  isRunning?: boolean;
  sizeVram?: number;
  expiresAt?: string;
}

export interface LocalOllamaStatus {
  running: boolean;
  baseUrl: string;
  openAIBaseUrl: string;
  version: string;
  exePath: string;
  cliInstalled: boolean;
  latencyMs: number;
  models: LocalOllamaModel[];
  runningModels: LocalOllamaModel[];
  error?: string;
}

export interface LocalOpenAIEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  kind: string;
  online: boolean;
  latencyMs: number;
  models: string[];
}

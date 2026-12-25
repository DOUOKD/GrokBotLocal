const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let dbPath = null;
let db = null;

const SCHEMA_VERSION = 5;
const DEFAULT_MODELS = ['gemini-4-hydrogen-xhigh'];

function normalizeModelsSetting(raw) {
  const arr = Array.isArray(raw)
    ? raw
        .map((x) => {
          const s = String(x || '').trim();
          if (s === 'gemini-4-hydrogen-tiered-xhigh') return 'gemini-4-hydrogen-xhigh';
          return s;
        })
        .filter(Boolean)
    : [];
  const deduped = Array.from(new Set(arr));
  return deduped.length ? deduped : DEFAULT_MODELS.slice();
}

const DESTRUCTIVE_CMD_RE =
  /(Remove-Item|rmdir\b|rd\s+\/[sq]|del\s+\/[fqs]|unlinkSync|rmSync|rimraf|diskpart|format\s+[a-z]:|reg\s+delete|vssadmin|cipher\s+\/w)/i;
// 裸动词即视为破坏性意图：不再要求「动词 + 32 字窗口 + 名词」，
// 避免「删除 <超长路径> 这个会话目录」这类长路径句式漏判。
const DESTRUCTIVE_INTENT_RE =
  /(删除|删掉|删|清理|清空|彻底清理|批量清理|批量删除|物理删除)/i;

function isDestructivePrompt(text) {
  const s = String(text || '');
  return DESTRUCTIVE_CMD_RE.test(s) || DESTRUCTIVE_INTENT_RE.test(s);
}

// ---------- 删除/破坏性任务：系统与核心数据保护黑名单 + 路径存在性预检 ----------
const PROTECTED_PATH_PREFIXES = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData\\Microsoft',
  'C:\\Recovery',
  'C:\\System Volume Information',
  'C:\\Boot',
  'C:\\EFI'
];

function userHome() {
  return process.env.USERPROFILE || process.env.HOME || '';
}

const PROTECTED_EXACT_DIRS = Array.from(
  new Set(
    [
      'C:\\Users',
      'D:\\Users',
      userHome(),
      process.env.APPDATA || '',
      process.env.LOCALAPPDATA || '',
      userHome() ? path.join(userHome(), 'AppData') : ''
    ].filter(Boolean)
  )
);

// 删除/清理任务的待删路径必须命中以下白名单根目录，未命中一律 blocked。
// 原 PROTECTED_PATH_PREFIXES 黑名单保留为二次保护，先行校验。
const ALLOWED_DELETE_ROOTS = [
  path.join(userHome(), '.gemini', 'antigravity', 'brain') + path.sep,
  path.join(process.cwd(), '.tmp') + path.sep,
  path.join(__dirname, '..', '.tmp') + path.sep
];

function isRiskyTask(text) {
  return /(diskpart|format\s+[a-z]:|del\s+\/s|rmdir\s+\/s|Remove-Item[^\n]*-Recurse|shutdown\s|bcdedit|reg\s+delete|vssadmin|cipher\s+\/w)/i.test(
    String(text || '')
  );
}

function cleanExtractedPath(raw) {
  let p = String(raw || '').trim();
  p = p.replace(/^["'`]+|["'`]+$/g, '');
  p = p.replace(/[，。；;、）)\]】}>]+$/g, '');
  p = p.replace(/\//g, '\\');
  return p;
}

// UNC 路径（\\server\share 或 //server/share）一律视为高危目标，必须进入 blocked。
function isUncPath(value) {
  return /^[\\/]{2}/.test(String(value || '').trim());
}

function extractDeletePaths(text) {
  const raw = String(text || '');
  const found = [];
  const push = (value) => {
    const p = cleanExtractedPath(value);
    // 同时识别盘符路径与 UNC 路径，UNC 不再被静默忽略。
    if (!/^[A-Za-z]:\\/.test(p) && !/^\\\\/.test(p)) return;
    if (found.some((x) => x.toLowerCase() === p.toLowerCase())) return;
    found.push(p);
  };
  let m;
  const quoted = /["'`]((?:[A-Za-z]:[\\/]|\\\\|\/\/)[^"'`\r\n]+)["'`]/g;
  while ((m = quoted.exec(raw))) push(m[1]);
  const bare = /(?:^|[\s（(，,、=:：>])((?:[A-Za-z]:[\\/]|\\\\|\/\/)[^\s"'`<>|，。；！？、）)\]}]+)/g;
  while ((m = bare.exec(raw))) push(m[1]);
  return found;
}

function wildcardBase(p) {
  const parts = String(p || '').split(/[\\/]+/);
  const idx = parts.findIndex((s) => /[*?]/.test(s));
  if (idx < 0) return p;
  return parts.slice(0, idx).join('\\') || p;
}

// 先 path.resolve 归一（展开 . / .. / 冗余分隔符）再比较前缀，避免归一化绕过。
function normalizeForCompare(p) {
  const base = wildcardBase(p);
  let resolved;
  try {
    resolved = path.resolve(base);
  } catch (e) {
    resolved = path.normalize(base);
  }
  return resolved.replace(/\\+$/, '').toLowerCase();
}

function isAllowedDeletePath(p) {
  if (isUncPath(p)) return false;
  const target = normalizeForCompare(p);
  if (!target) return false;
  return ALLOWED_DELETE_ROOTS.some((root) => {
    const base = normalizeForCompare(root);
    return Boolean(base) && (target === base || target.startsWith(base + '\\'));
  });
}

function isProtectedDeletePath(p) {
  if (isUncPath(p)) return true;
  // 1) 拦截盘符根目录（如 C:* 或 D:\）
  if (/^[a-z]:\\?\*$/.test(String(p || '').trim().toLowerCase())) return true;
  const target = normalizeForCompare(p);
  if (!target) return true;
  if (/^[a-z]:$/.test(target)) return true;

  // 2) 拦截核心用户数据库文件（grokbot.json 及备份）
  if (
    target.includes('\\grokbot-local\\data\\grokbot.json') ||
    target.includes('\\grokbot-local\\data\\grokbot.backup') ||
    target.endsWith('\\grokbot-local\\data') ||
    target.endsWith('\\grokbot-local')
  ) {
    return true;
  }

  // 3) 拦截系统关键目录前缀（含 C:\Recovery\usmt.ppkg、C:\Windows 等）
  if (
    PROTECTED_PATH_PREFIXES.some((prefix) => {
      const base = normalizeForCompare(prefix);
      return target === base || target.startsWith(base + '\\');
    })
  ) {
    return true;
  }

  // 4) 拦截直接删除整个用户主目录本身（允许操作其下具体子目录/文件）
  if (PROTECTED_EXACT_DIRS.some((dir) => target === normalizeForCompare(dir))) {
    return true;
  }

  return false;
}

function inspectDeleteTargets(prompt) {
  if (!isDestructivePrompt(prompt) && !isRiskyTask(prompt)) return null;
  const paths = extractDeletePaths(prompt);
  const existing = [];
  const skipped = [];
  const blocked = [];
  const blockedReasons = [];
  const block = (value, reason) => {
    const key = String(value);
    if (!blocked.some((x) => x.toLowerCase() === key.toLowerCase())) blocked.push(key);
    if (!blockedReasons.some((x) => x.path.toLowerCase() === key.toLowerCase())) {
      blockedReasons.push({ path: key, reason });
    }
  };
  for (const p of paths) {
    // 1) UNC 网络共享路径：白名单与本地黑名单都不适用，直接拦截。
    if (isUncPath(p)) {
      block(p, 'UNC 网络共享路径不允许作为删除目标');
      continue;
    }
    // 2) 黑名单二次保护：系统/核心数据禁区一律拦截。
    if (isProtectedDeletePath(p)) {
      block(p, '命中系统或核心数据保护黑名单');
      continue;
    }
    // 3) 白名单硬约束：未命中允许根目录的路径同样拦截并记录。
    if (!isAllowedDeletePath(p)) {
      block(p, '未命中删除白名单根目录');
      continue;
    }
    const probe = /[*?]/.test(p) ? wildcardBase(p) : p;
    let stat;
    try {
      stat = fs.lstatSync(probe);
    } catch (e) {
      skipped.push(p);
      continue;
    }
    // 4) 符号链接/目录联接：即使位于白名单内也禁止删除，避免穿透到真实目标。
    if (stat.isSymbolicLink()) {
      block(p, '目标是符号链接或目录联接，禁止删除');
      continue;
    }
    existing.push(p);
  }
  return { paths, existing, skipped, blocked, blockedReasons };
}

function preflightDeleteTask(task, prompt) {
  const info = inspectDeleteTargets(prompt);
  if (!info) return null;
  if (info.blocked.length) {
    const detail = info.blocked
      .map((p) => {
        const hit = (info.blockedReasons || []).find((x) => x.path.toLowerCase() === String(p).toLowerCase());
        return hit ? `${p}（${hit.reason}）` : p;
      })
      .join('、');
    throw new Error(
      `目标未命中删除白名单或命中系统保护禁区，已硬性拦截：${detail}。允许的根目录：${ALLOWED_DELETE_ROOTS.join('、')}`
    );
  }
  if (task) {
    updateTask(task.id, {
      checkedPaths: info.existing,
      skippedPaths: info.skipped,
      blockedPaths: info.blocked,
      blockedDetails: info.blockedReasons,
      preflightAt: nowIso()
    });
  }
  return info;
}

const DEFAULT_SETTINGS = {
  theme: 'bento',
  language: 'zh-CN',
  autonomyMode: 'safe',
  tutorialCompleted: false,
  globalWorkdir: '',
  autoApprove: false,
  autoDispatch: true,
  autoDiscuss: true,
  collabMaxParallel: 4,
  groupAllMode: 'parallel',
  collabSkipSummaryForSingle: true,
  notify: true,
  executionOnThisComputer: true,
  engineTimeoutMs: 0,
  models: DEFAULT_MODELS,
  voice: {
    enabled: true,
    engine: 'faster-whisper',
    pythonPath: '',
    model: 'small',
    language: 'zh',
    device: 'auto',
    hotkey: 'Alt+V',
    initialPrompt: '以下是普通话与英文技术词汇混合的语音，包含：GrokBot, Claude, Codex, Antigravity, DeepSeek, Ollama, GitHub, API, JSON, TypeScript, React, Electron, CSS, HTML, Token, 402。'
  },
  codex: {
    enabled: true,
    path: '',
    sandbox: 'danger-full-access',
    workspace: ''
  },
  antigravity: {
    enabled: true,
    transport: 'cli',
    cliPath: '',
    dataDir: ''
  },
  claude: {
    enabled: true,
    mode: 'cc-switch',
    nativeMode: true,
    effort: 'high',
    path: '',
    baseUrl: 'https://api.deepseek.com/anthropic',
    authToken: '',
    model: '',
    workspace: path.join(userHome(), 'GrokBotLocal', 'claude-workspace')
  },
  customEngines: [],
  promptPresets: [
    {
      id: 'preset:architect',
      name: '资深架构师',
      description: '先给结论与方案权衡，覆盖上下游影响、并发与回滚边界',
      content: '你担任资深系统架构师：先给明确结论与路线对比，动手前必须梳理上下游依赖、状态机边界、并发/异常分支与可回滚方案。'
    },
    {
      id: 'preset:reviewer',
      name: '苛刻代码审查',
      description: '专注找 Bug、安全漏洞、竞态与性能瓶颈，不客套',
      content: '你担任严格的代码审查席：直接指出具体文件与行号中的真实 Bug、安全隐患、竞态或冗余逻辑，给出可落地的最小修复补丁。'
    },
    {
      id: 'preset:concise',
      name: '极简直答',
      description: '只输出最核心结论与可直接执行的命令，零废话',
      content: '回答极度精简：第一句直接给结论，紧跟完整可粘贴命令或代码，不做无谓铺垫和复述。'
    },
    {
      id: 'preset:pm',
      name: '产品拆解师',
      description: '把模糊想法拆解成 MVP 范围、用户路径与验收标准',
      content: '你负责需求拆解与产品设计：先反推用户真实痛点，明确 MVP 边界、交互流程与可验证的验收标准，有分叉时给 2~3 个带推荐标记的选项。'
    }
  ],
  providers: [],
  providerHealth: {},
  mcpServers: [],
  ledger: { retentionDays: 30 },
  update: {
    autoCheck: true,
    feedUrl: ''
  },
  gateway: {
    enabled: true,
    port: 15722,
    tokenRef: '',
    mode: 'route',
    syncCli: false,
    modes: { claude: 'route', codex: 'direct', http: 'direct' },
    activeProviders: { claude: '', codex: '', http: '' },
    followGlobal: { claude: true, codex: true, http: true },
    globalApi: { enabled: false, providerId: '' }
  }
};

function defaultDataDir() {
  return path.join(userHome(), '.gemini', 'antigravity');
}

function nowIso() {
  return new Date().toISOString();
}

function makeBot(overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const createdAt = overrides.createdAt || nowIso();
  const initialThread = {
    id,
    title: overrides.workdir ? path.basename(String(overrides.workdir)) || '主会话' : '主会话',
    workdir: overrides.workdir ?? null,
    claudeSessionId: overrides.claudeSessionId ?? null,
    conversationId: overrides.conversationId ?? null,
    consultConversationId: overrides.consultConversationId ?? null,
    groupSessions: overrides.groupSessions ? { ...overrides.groupSessions } : {},
    createdAt,
    updatedAt: createdAt
  };
  return {
    id,
    kind: 'bot',
    name: 'Claude',
    role: '思考与代码',
    color: '#00b3a4',
    blob: 0,
    engine: 'claude',
    providerId: null,
    model: null,
    effort: 'high',
    conversationId: null,
    consultConversationId: null,
    claudeSessionId: null,
    activeThreadId: id,
    threads: [initialThread],
    pinned: false,
    hidden: false,
    memory: '',
    memoryItems: [],
    createdAt,
    ...overrides
  };
}

function makeGroup(overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const createdAt = overrides.createdAt || nowIso();
  const memberIds = Array.isArray(overrides.memberIds) ? overrides.memberIds.filter(Boolean) : [];
  const initialThread = {
    id,
    title: overrides.workdir ? path.basename(String(overrides.workdir)) || '主协作' : '主协作',
    workdir: overrides.workdir ?? null,
    claudeSessionId: overrides.claudeSessionId ?? null,
    conversationId: overrides.conversationId ?? null,
    consultConversationId: overrides.consultConversationId ?? null,
    groupSessions: overrides.groupSessions ? { ...overrides.groupSessions } : {},
    createdAt,
    updatedAt: createdAt
  };
  return {
    id,
    kind: 'group',
    name: '核心协作群',
    role: '多 Bot 协作与圆桌讨论',
    color: '#6366f1',
    blob: 1,
    engine: 'claude',
    providerId: null,
    model: null,
    effort: 'high',
    memberIds,
    hostBotId: overrides.hostBotId || memberIds[0] || null,
    groupModelOverrides: overrides.groupModelOverrides ? { ...overrides.groupModelOverrides } : {},
    groupPresetMode: overrides.groupPresetMode || 'default',
    conversationId: null,
    consultConversationId: null,
    claudeSessionId: null,
    groupSessions: {},
    activeThreadId: id,
    threads: [initialThread],
    pinned: true,
    hidden: false,
    memory: '',
    memoryItems: [],
    createdAt,
    ...overrides
  };
}

function makeDefaultBots() {
  return [
    makeBot({ name: 'Claude', role: '思考与代码', color: '#00b3a4', blob: 0, engine: 'claude', pinned: true }),
    makeBot({ name: 'Antigravity', role: '重活与调研', color: '#8b5cf6', blob: 2, engine: 'antigravity', effort: 'xhigh', pinned: false }),
    makeBot({ name: 'Codex', role: '终端与实操', color: '#ff7a00', blob: 3, engine: 'codex', pinned: false })
  ];
}

function makeDb() {
  const bots = makeDefaultBots();
  const messages = {};
  for (const bot of bots) messages[bot.id] = [];
  return {
    version: 2,
    schemaVersion: SCHEMA_VERSION,
    bots,
    messages,
    tasks: [],
    routines: [],
    agSync: { pendingDeletes: [], pendingRenames: [] },
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
  };
}

function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch;
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    const out = { ...base };
    for (const k of Object.keys(patch)) {
      out[k] = deepMerge(base && base[k] !== undefined ? base[k] : undefined, patch[k]);
    }
    return out;
  }
  return patch === undefined ? base : patch;
}

function init() {
  if (db) return db;
  const { app } = require('electron');
  const dir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dir, { recursive: true });
  dbPath = path.join(dir, 'grokbot.json');
  if (fs.existsSync(dbPath)) {
    try {
      const raw = fs.readFileSync(dbPath, 'utf8').replace(/^﻿/, '');
      db = JSON.parse(raw);
    } catch (e) {
      try {
        const corruptBackup = `${dbPath}.corrupt-${Date.now()}`;
        fs.copyFileSync(dbPath, corruptBackup);
        console.error('[GrokBot store] grokbot.json 解析失败，已备份至:', corruptBackup);
      } catch (copyErr) {}
      db = makeDb();
    }
  } else {
    db = makeDb();
  }
  const prevSchema = Number(db.schemaVersion) || 0;
  db.schemaVersion = SCHEMA_VERSION;
  const hadTutorialFlag = db.settings && typeof db.settings.tutorialCompleted === 'boolean';
  db.settings = deepMerge(DEFAULT_SETTINGS, db.settings || {});
  if (!hadTutorialFlag && db.messages && Object.values(db.messages).some((list) => Array.isArray(list) && list.length > 0)) {
    db.settings.tutorialCompleted = true;
  }
  // schema v5：把旧的单引擎配置/自定义引擎迁移成供应商（不删除旧字段，失败不阻塞启动）
  if (prevSchema < 5 && !db.settings.migratedProvidersV1) {
    try {
      if (!Array.isArray(db.settings.providers) || db.settings.providers.length === 0) {
        const providerRegistry = require('./providers.cjs');
        const migrated = providerRegistry.migrateLegacy(db.settings);
        db.settings.providers = migrated.providers;
      }
      db.settings.migratedProvidersV1 = true;
    } catch (e) {
      console.error('[GrokBot store] 供应商迁移失败（将使用旧配置继续）:', (e && e.message) || e);
    }
  }
  if (prevSchema < 4 && db.settings.engineTimeoutMs === 240000) {
    db.settings.engineTimeoutMs = 0;
  }
  db.bots = Array.isArray(db.bots) && db.bots.length ? db.bots : makeDefaultBots();
  db.messages = db.messages || {};
  db.tasks = db.tasks || [];
  db.routines = db.routines || [];
  if (!db.agSync || typeof db.agSync !== 'object') db.agSync = {};
  if (!Array.isArray(db.agSync.pendingDeletes)) db.agSync.pendingDeletes = [];
  db.agSync.pendingDeletes = Array.from(
    new Set(db.agSync.pendingDeletes.map((x) => String(x || '').trim()).filter(Boolean))
  );
  if (!Array.isArray(db.agSync.pendingRenames)) db.agSync.pendingRenames = [];
  db.agSync.pendingRenames = db.agSync.pendingRenames
    .filter((x) => x && x.conversationId && x.title)
    .map((x) => ({ conversationId: String(x.conversationId), title: String(x.title) }));
  for (const bot of db.bots) {
    if (!bot.kind) bot.kind = 'bot';
    if (!bot.engine) bot.engine = 'claude';
    if (!bot.effort) bot.effort = 'high';
    if (!('providerId' in bot)) bot.providerId = null;
    if (!('model' in bot)) bot.model = null;
    if (bot.kind === 'group') {
      if (!bot.groupModelOverrides || typeof bot.groupModelOverrides !== 'object') {
        bot.groupModelOverrides = {};
      }
      if (!bot.groupPresetMode) bot.groupPresetMode = 'default';
    }
    if (bot.kind === 'bot' && bot.role === '主 Bot · 思考与统筹') bot.role = '思考与代码';
    if (!('conversationId' in bot)) bot.conversationId = null;
    if (!('consultConversationId' in bot)) bot.consultConversationId = null;
    if (!('claudeSessionId' in bot)) bot.claudeSessionId = null;
    if (!Array.isArray(bot.memoryItems)) {
      bot.memoryItems = [];
      if (bot.memory && bot.memory.trim()) {
        for (const line of bot.memory.split(/\r?\n/).map((s) => s.replace(/^[-*•]\s*/, '').trim()).filter(Boolean)) {
          bot.memoryItems.push({
            id: crypto.randomUUID(),
            category: 'rule',
            scope: 'global',
            text: line,
            createdAt: bot.createdAt || nowIso()
          });
        }
      }
    } else {
      for (const m of bot.memoryItems) {
        if (m && m.scope !== 'project') m.scope = 'global';
      }
    }
    if (!db.messages[bot.id]) db.messages[bot.id] = [];
    ensureBotThreads(bot, db);
    syncMemoryText(bot, bot.workdir || '', bot.activeThreadId || bot.id);
  }
  // P1：历史圆桌数据补齐结构字段，保证后续 patchRoundtable 写回时能通过校验。
  for (const list of Object.values(db.messages)) {
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (!m || !m.roundtable || typeof m.roundtable !== 'object') continue;
      const rt = m.roundtable;
      rt.version = ROUNDTABLE_SCHEMA_VERSION;
      if (!rt.topic) rt.topic = rt.question || '（历史圆桌）';
      if (!rt.question) rt.question = rt.topic;
      if (!Array.isArray(rt.participants)) rt.participants = [];
      const cur = Number(rt.currentRound);
      rt.currentRound = Number.isInteger(cur) && cur >= 1 ? cur : Number(rt.totalRounds) || 1;
      if (!Array.isArray(rt.seats)) rt.seats = [];
      for (const s of rt.seats) {
        if (!s || typeof s !== 'object') continue;
        if (typeof s.content !== 'string') s.content = s.content == null ? '' : String(s.content);
        const sr = Number(s.round);
        if (!Number.isInteger(sr) || sr < 1) s.round = rt.currentRound;
        if (!SEAT_STATUSES.includes(s.status)) s.status = 'done';
      }
    }
  }
  if (!db.bots.some((b) => b.kind !== 'group' && b.engine === 'antigravity')) {
    const bot = makeBot({
      name: 'Antigravity',
      role: '重活与调研',
      color: '#8b5cf6',
      blob: 2,
      engine: 'antigravity',
      pinned: false
    });
    db.bots.push(bot);
    db.messages[bot.id] = [];
  }
  if (!db.bots.some((b) => b.kind !== 'group' && b.engine === 'codex')) {
    const bot = makeBot({
      name: 'Codex',
      role: '终端与实操',
      color: '#ff7a00',
      blob: 3,
      engine: 'codex',
      pinned: false
    });
    db.bots.push(bot);
    db.messages[bot.id] = [];
  }
  if (!db.bots.some((b) => b.kind === 'group')) {
    const singles = db.bots.filter((b) => b.kind !== 'group' && !b.hidden);
    const claudeBot = singles.find((b) => b.engine === 'claude') || singles[0];
    const agBot = singles.find((b) => b.engine === 'antigravity');
    const codexBot = singles.find((b) => b.engine === 'codex');
    const defaultMembers = [claudeBot, agBot, codexBot].filter(Boolean).map((b) => b.id);
    if (defaultMembers.length >= 2) {
      const grp = makeGroup({
        name: '核心协作群',
        role: '多 Bot 可视化协作 · 圆桌讨论',
        memberIds: defaultMembers,
        hostBotId: claudeBot ? claudeBot.id : defaultMembers[0],
        pinned: true
      });
      db.bots.unshift(grp);
      db.messages[grp.id] = [];
    }
  }
  {
    db.settings.models = normalizeModelsSetting(db.settings.models);
  }
  if (db.settings.claude && !db.settings.claude.mode) {
    db.settings.claude.mode = 'cc-switch';
  }
  // 1) 把遗留的运行中/排队中任务标为中断；审批票据同步落盘。
  //    普通任务恢复为可重新确认；删除/破坏性任务一律失效，禁止自动重放。
  for (const t of db.tasks) {
    // 与创建时的判定取并集：已落盘的 destructive 标记（含 isRiskyTask 判定的
    // shutdown /s 等）不得被这里更窄的正则覆盖，否则重启后会被错误恢复。
    const destructive = Boolean(t.destructive) || isDestructivePrompt(t.prompt);
    t.destructive = destructive;
    t.runState = 'idle';
    if (t.status === 'running' || t.status === 'queued') {
      t.endedAt = nowIso();
      if (t.approval) {
        t.status = destructive ? 'cancelled' : 'needs_approval';
        t.approval.state = destructive ? 'invalid' : 'interrupted';
        t.approval.updatedAt = nowIso();
        if (destructive) {
          t.approval.invalidReason = '重启后破坏性审批票据失效，禁止自动重放';
          t.resumable = false;
          t.error = '破坏性任务在重启后失效';
        } else {
          t.resumable = true;
          t.error = '上次运行被中断，等待重新确认';
        }
      } else {
        t.status = 'error';
        t.error = '上次运行被中断';
        t.resumable = !destructive;
      }
    } else if (t.status === 'needs_approval' && t.approval) {
      if (destructive) {
        t.status = 'cancelled';
        t.approval.state = 'invalid';
        t.approval.updatedAt = nowIso();
        t.approval.invalidReason = '重启后破坏性审批票据失效，禁止自动重放';
        t.resumable = false;
      } else {
        if (t.approval.state === 'approved') t.approval.state = 'interrupted';
        if (!t.approval.state) t.approval.state = 'pending';
        t.resumable = true;
      }
    } else if (t.resumable === undefined) {
      t.resumable = false;
    }
  }
  // 2) 跨 Bot 对齐所有遗留 status=running / status=approved 的消息卡片（包括挂在主对话里的派活/圆桌卡）
  const taskById = new Map(db.tasks.map((t) => [t.id, t]));
  const PLACEHOLDERS = new Set(['思考中…', '正在分析…', '正在回应其他人的观点…', '执行中…', '正在这台电脑上执行…']);
  for (const botId of Object.keys(db.messages)) {
    const list = db.messages[botId] || [];
    for (const m of list) {
      if (m.kind === 'roundtable' && m.roundtable) {
        let touched = false;
        if (Array.isArray(m.roundtable.seats)) {
          for (const s of m.roundtable.seats) {
            if (s.status === 'running') {
              s.status = s.content && s.content.trim().length >= 30 ? 'done' : 'error';
              if (!s.content || !s.content.trim()) s.content = '上次运行被中断（应用已重启）。';
              touched = true;
            }
          }
        }
        if (m.roundtable.verdict && m.roundtable.verdict.status === 'running') {
          m.roundtable.verdict.status = m.roundtable.verdict.content ? 'done' : 'error';
          if (!m.roundtable.verdict.content) m.roundtable.verdict.content = '主 Bot 裁决被中断（可点击「重新裁决」或「加开一轮」继续）。';
          touched = true;
        }
        if (m.status === 'running' || touched) {
          m.status = 'done';
        }
        continue;
      }
      if (m.kind === 'approval') {
        const linked = m.taskId ? taskById.get(m.taskId) : null;
        if (linked && linked.approval && linked.approval.state === 'invalid') {
          m.status = 'cancelled';
          const note = '（系统：重启后该破坏性审批票据已失效，禁止自动重放。）';
          if (!String(m.content || '').includes('该破坏性审批票据已失效')) {
            m.content = `${m.content || ''}\n\n${note}`.trim();
          }
          continue;
        }
        if (linked && linked.approval && linked.approval.state === 'interrupted' && m.status === 'approved') {
          m.status = 'pending';
          m.content = '上次执行被中断，需重新确认后才会继续。';
          continue;
        }
      }
      if (m.status === 'running' || m.status === 'queued') {
        const linked = m.taskId ? taskById.get(m.taskId) : null;
        if (!linked || (linked.status !== 'running' && linked.status !== 'queued')) {
          const text = String(m.content || '').trim();
          const isTaskEcho = m.kind === 'dispatch' && m.dispatch && text === String(m.dispatch.task || '').trim();
          const hasPartial = text && !PLACEHOLDERS.has(text) && !isTaskEcho && !text.startsWith('排队中');
          if (linked && linked.status === 'done') {
            m.status = 'done';
            if (!hasPartial && linked.output) m.content = linked.output;
          } else if (linked && linked.status === 'cancelled') {
            m.status = 'cancelled';
            if (!hasPartial) m.content = '已停止。';
          } else {
            m.status = 'error';
            if (!hasPartial) {
              m.content = '上次运行被中断（应用已重启）。';
            }
          }
        }
      } else if (m.status === 'approved' && m.content === '已批准，正在执行…') {
        const linked = m.taskId ? taskById.get(m.taskId) : null;
        if (!linked || (linked.status !== 'running' && linked.status !== 'queued')) {
          m.status = linked && linked.status === 'error' ? 'error' : 'done';
          m.content = linked && linked.status === 'error' ? `已批准，执行失败：${linked.error || '被中断'}` : '已批准并执行完毕。';
        }
      }
    }
  }
  if (Array.isArray(db.tasks) && db.tasks.length > 300) {
    const pinned = db.tasks.filter((t) => t && (t.status === 'running' || t.status === 'queued' || t.status === 'needs_approval'));
    const pinnedIds = new Set(pinned.map((t) => t.id));
    const rest = db.tasks.filter((t) => t && !pinnedIds.has(t.id)).slice(0, Math.max(0, 300 - pinned.length));
    db.tasks = [...pinned, ...rest];
  }
  for (const t of db.tasks) {
    if (t) compactTaskPayload(t);
  }
  persist();
  return db;
}

const TAIL_LOG_LINES = 40;
const MAX_TASK_LOG_BYTES = 8192;
const MAX_TERMINAL_LIVE_CHARS = 3072;

function taskLogsDir() {
  if (!dbPath) return null;
  return path.join(path.dirname(dbPath), 'task-logs');
}

function compactTaskPayload(t) {
  if (!t || !t.id) return t;
  const terminal = t.status === 'done' || t.status === 'error' || t.status === 'cancelled';
  if (t.log !== undefined && t.log !== null) {
    const isArr = Array.isArray(t.log);
    const rawStr = isArr ? t.log.join('\n') : String(t.log);
    if (rawStr.length > MAX_TASK_LOG_BYTES || (isArr && t.log.length > TAIL_LOG_LINES)) {
      const dir = taskLogsDir();
      if (dir) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          const logPath = path.join(dir, `${t.id}.log`);
          // Avoid repeatedly rewriting unchanged terminal logs on every boot; append/overwrite if missing or larger.
          if (!fs.existsSync(logPath) || rawStr.length > fs.statSync(logPath).size) {
            fs.writeFileSync(logPath, rawStr, 'utf8');
          }
          t.logFile = `${t.id}.log`;
        } catch (e) {}
      }
      if (isArr) {
        t.log = t.log.slice(-TAIL_LOG_LINES).map((line) => {
          const s = String(line || '');
          return s.length > 480 ? `${s.slice(0, 480)}…` : s;
        });
      } else {
        t.log = rawStr.slice(-MAX_TASK_LOG_BYTES);
      }
    }
  }
  if (terminal && typeof t.live === 'string' && t.live.length > MAX_TERMINAL_LIVE_CHARS) {
    t.live = t.live.slice(-MAX_TERMINAL_LIVE_CHARS);
  }
  return t;
}

function readTaskLog(id) {
  const t = get().tasks.find((x) => x.id === id);
  const dir = taskLogsDir();
  if (dir && t && t.logFile) {
    const p = path.join(dir, path.basename(String(t.logFile)));
    if (fs.existsSync(p)) {
      try {
        return fs.readFileSync(p, 'utf8');
      } catch (e) {}
    }
  }
  if (!t || !t.log) return '';
  return Array.isArray(t.log) ? t.log.join('\n') : String(t.log);
}

// P0：写盘节流。以前每来一行日志就把整库 JSON.stringify + write + rename 一遍，
// @全体 三路并发时主线程被数十上百次全量落盘压死。现在改为脏标记 + 合并落盘，
// 关键路径用 flush() 强制立即写。
const PERSIST_MERGE_MS = 800;
let persistTimer = null;
let pendingPersist = false;
let exitHookInstalled = false;

function writeNow() {
  if (!db || !dbPath) return;
  const tmp = dbPath + '.tmp';
  const payload = JSON.stringify(db);
  fs.writeFileSync(tmp, payload, 'utf8');
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try {
      fs.renameSync(tmp, dbPath);
      return;
    } catch (e) {
      lastErr = e;
      if (e && (e.code === 'EPERM' || e.code === 'EBUSY')) {
        const until = Date.now() + 25 * (i + 1);
        while (Date.now() < until) { /* brief sync wait for Windows file lock */ }
        continue;
      }
      break;
    }
  }
  try {
    fs.copyFileSync(tmp, dbPath);
    try { fs.unlinkSync(tmp); } catch (e) {}
  } catch (copyErr) {
    throw lastErr || copyErr;
  }
}

// 合并落盘：800ms 窗口内多次变更只写一次整库。
function persist() {
  if (!db || !dbPath) return;
  pendingPersist = true;
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on('exit', () => {
      try {
        if (pendingPersist || persistTimer) flush();
      } catch (e) {}
    });
  }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!pendingPersist) return;
    pendingPersist = false;
    try {
      writeNow();
    } catch (e) {
      console.error('[GrokBot store] 延迟落盘失败:', e && e.message ? e.message : e);
    }
  }, PERSIST_MERGE_MS);
}

// 强制立即落盘：退出、审批、破坏性任务等关键路径调用。
function flush() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  pendingPersist = false;
  writeNow();
}

function get() {
  return init();
}

function listCustomEngines() {
  const s = get().settings;
  return Array.isArray(s.customEngines) ? s.customEngines : [];
}

function getCustomEngine(id) {
  return listCustomEngines().find((e) => e.id === id) || null;
}

function normalizeCustomEngine(cfg) {
  const type = cfg.type === 'openai-http' || cfg.type === 'http' ? 'openai-http' : 'cli';
  const base = {
    id: cfg.id || crypto.randomUUID(),
    name: String(cfg.name || '自定义引擎').trim(),
    type,
    enabled: cfg.enabled !== false,
    description: String(cfg.description || ''),
    createdAt: cfg.createdAt || nowIso()
  };
  if (type === 'cli') {
    return {
      ...base,
      command: String(cfg.command || '').trim(),
      argsTemplate: String(cfg.argsTemplate || ''),
      workdir: String(cfg.workdir || '').trim(),
      env: cfg.env && typeof cfg.env === 'object' ? cfg.env : {},
      timeoutMs: Number(cfg.timeoutMs) || 0
    };
  }
  const fallbacks = Array.isArray(cfg.fallbacks)
    ? cfg.fallbacks
        .filter((f) => f && String(f.baseUrl || '').trim())
        .slice(0, 4)
        .map((f) => ({
          label: String(f.label || '').trim(),
          baseUrl: String(f.baseUrl || '').trim(),
          apiKey: String(f.apiKey || ''),
          model: String(f.model || '').trim()
        }))
    : [];
  const localOptions =
    cfg.localOptions && typeof cfg.localOptions === 'object'
      ? {
          ...(Number.isFinite(Number(cfg.localOptions.num_ctx)) && Number(cfg.localOptions.num_ctx) > 0
            ? { num_ctx: Number(cfg.localOptions.num_ctx) }
            : {}),
          ...(Number.isFinite(Number(cfg.localOptions.temperature))
            ? { temperature: Number(cfg.localOptions.temperature) }
            : {}),
          ...(Number.isFinite(Number(cfg.localOptions.top_p))
            ? { top_p: Number(cfg.localOptions.top_p) }
            : {})
        }
      : undefined;
  return {
    ...base,
    baseUrl: String(cfg.baseUrl || '').trim(),
    apiKey: String(cfg.apiKey || ''),
    model: String(cfg.model || '').trim(),
    systemPrompt: String(cfg.systemPrompt || ''),
    ...(localOptions && Object.keys(localOptions).length ? { localOptions } : {}),
    fallbacks
  };
}

function addCustomEngine(cfg) {
  const data = get();
  if (!Array.isArray(data.settings.customEngines)) data.settings.customEngines = [];
  const engine = normalizeCustomEngine(cfg);
  if (engine.type === 'cli' && !engine.command) throw new Error('CLI 引擎必须填写可执行文件路径');
  if (engine.type === 'openai-http' && !engine.baseUrl) throw new Error('HTTP 引擎必须填写 Base URL');
  data.settings.customEngines.push(engine);
  persist();
  return engine;
}

function updateCustomEngine(id, patch) {
  const data = get();
  const list = data.settings.customEngines || [];
  const idx = list.findIndex((e) => e.id === id);
  if (idx < 0) throw new Error('自定义引擎不存在');
  const merged = normalizeCustomEngine({ ...list[idx], ...patch, id });
  if (merged.type === 'cli' && !merged.command) throw new Error('CLI 引擎必须填写可执行文件路径');
  if (merged.type === 'openai-http' && !merged.baseUrl) throw new Error('HTTP 引擎必须填写 Base URL');
  data.settings.customEngines[idx] = merged;
  persist();
  return merged;
}

function removeCustomEngine(id) {
  const data = get();
  data.settings.customEngines = (data.settings.customEngines || []).filter((e) => e.id !== id);
  const engineKey = 'custom:' + id;
  let fallbackCount = 0;
  for (const bot of data.bots) {
    if (bot.engine === engineKey) {
      bot.engine = 'claude';
      fallbackCount++;
    }
  }
  persist();
  return { fallbackCount };
}

function settings() {
  return get().settings;
}

function updateSettings(patch) {
  const data = get();
  data.settings = deepMerge(data.settings, patch);
  data.settings.models = normalizeModelsSetting(data.settings.models);
  persist();
  return data.settings;
}

function listBots() {
  return get().bots;
}

function addBot(overrides = {}) {
  const data = get();
  const bot = makeBot(overrides);
  data.bots.unshift(bot);
  data.messages[bot.id] = [];
  persist();
  return bot;
}

function addGroup(overrides = {}) {
  const data = get();
  const group = makeGroup(overrides);
  data.bots.unshift(group);
  data.messages[group.id] = [];
  persist();
  return group;
}

function setBotModelConfig({
  botId,
  threadId = null,
  scope = 'bot',
  model,
  effort,
  memberId = null,
  groupModelOverrides = null,
  groupPresetMode = null,
  syncToGlobal = false
} = {}) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const tid = threadId || bot.activeThreadId || bot.id;
  const targetThread = bot.threads.find((t) => t.id === tid) || null;
  const normEffort =
    effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh'
      ? effort
      : undefined;
  const normModel = model === undefined ? undefined : model ? String(model).trim() : null;

  if (bot.kind !== 'group') {
    if (scope === 'thread' && targetThread) {
      if (normModel !== undefined) {
        if (normModel === null) delete targetThread.model;
        else targetThread.model = normModel;
      }
      if (normEffort !== undefined) targetThread.effort = normEffort;
      targetThread.updatedAt = nowIso();
    } else {
      if (normModel !== undefined) bot.model = normModel;
      if (normEffort !== undefined) bot.effort = normEffort;
      if (targetThread) {
        if (normModel !== undefined) delete targetThread.model;
        if (normEffort !== undefined) delete targetThread.effort;
        targetThread.updatedAt = nowIso();
      }
    }
    persist();
    return { bot, syncedBot: null };
  }

  // 群聊模型矩阵配置：支持整群情景档位覆盖或逐成员覆盖
  if (!bot.groupModelOverrides || typeof bot.groupModelOverrides !== 'object') {
    bot.groupModelOverrides = {};
  }
  const writeGroupTarget = scope === 'thread' && targetThread ? targetThread : bot;
  if (!writeGroupTarget.groupModelOverrides || typeof writeGroupTarget.groupModelOverrides !== 'object') {
    writeGroupTarget.groupModelOverrides = {};
  }

  if (groupModelOverrides && typeof groupModelOverrides === 'object') {
    writeGroupTarget.groupModelOverrides = JSON.parse(JSON.stringify(groupModelOverrides));
    if (scope !== 'thread' && targetThread && targetThread.groupModelOverrides) {
      delete targetThread.groupModelOverrides;
      delete targetThread.groupPresetMode;
    }
  } else if (memberId) {
    const prev = writeGroupTarget.groupModelOverrides[memberId] || {};
    const nextEntry = {
      ...prev,
      ...(normModel !== undefined ? { model: normModel } : {}),
      ...(normEffort !== undefined ? { effort: normEffort } : {})
    };
    if (!nextEntry.model && !nextEntry.effort) {
      delete writeGroupTarget.groupModelOverrides[memberId];
    } else {
      writeGroupTarget.groupModelOverrides[memberId] = nextEntry;
    }
    if (scope !== 'thread' && targetThread && targetThread.groupModelOverrides && targetThread.groupModelOverrides[memberId]) {
      delete targetThread.groupModelOverrides[memberId];
      if (!Object.keys(targetThread.groupModelOverrides).length) delete targetThread.groupModelOverrides;
    }
  }

  if (groupPresetMode) {
    writeGroupTarget.groupPresetMode = groupPresetMode;
  } else if (!groupModelOverrides && memberId) {
    writeGroupTarget.groupPresetMode = Object.keys(writeGroupTarget.groupModelOverrides || {}).length ? 'custom' : 'default';
  }
  if (targetThread) targetThread.updatedAt = nowIso();

  let syncedBot = null;
  if (syncToGlobal && memberId) {
    const member = data.bots.find((b) => b.id === memberId && b.kind !== 'group');
    if (member) {
      if (normModel !== undefined) member.model = normModel;
      if (normEffort !== undefined) member.effort = normEffort;
      ensureBotThreads(member, data);
      const mActive = member.threads.find((t) => t.id === member.activeThreadId);
      if (mActive) {
        if (normModel !== undefined) delete mActive.model;
        if (normEffort !== undefined) delete mActive.effort;
      }
      syncedBot = member;
    }
  }

  persist();
  return { bot, syncedBot };
}

function updateBot(id, patch) {
  const data = get();
  const bot = data.bots.find((b) => b.id === id);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const prevWorkdir = bot.workdir || null;
  Object.assign(bot, patch);
  // 切换工作目录后自动重置本线程会话，避免因 cwd 变化导致 --resume 找不到会话或串台
  if (patch && 'workdir' in patch && (bot.workdir || null) !== prevWorkdir) {
    bot.claudeSessionId = null;
    bot.conversationId = null;
    bot.consultConversationId = null;
    if (bot.groupSessions && typeof bot.groupSessions === 'object') {
      bot.groupSessions = {};
    }
    if (bot.dispatchSessions && typeof bot.dispatchSessions === 'object') {
      bot.dispatchSessions = {};
    }
    if (bot.consultSessions && typeof bot.consultSessions === 'object') {
      bot.consultSessions = {};
    }
    const activeT = bot.threads.find((t) => t.id === bot.activeThreadId);
    if (activeT && (!activeT.title || activeT.title === '新项目') && bot.workdir) {
      activeT.title = path.basename(String(bot.workdir)) || activeT.title;
    }
  }
  snapshotBotToActiveThread(bot);
  syncMemoryText(bot, bot.workdir || '', bot.activeThreadId || bot.id);
  persist();
  return bot;
}

function deleteBot(id) {
  const data = get();
  const target = data.bots.find((b) => b.id === id);
  data.bots = data.bots.filter((b) => b.id !== id);
  for (const b of data.bots) {
    if (b.kind === 'group' && Array.isArray(b.memberIds)) {
      b.memberIds = b.memberIds.filter((mid) => mid !== id);
      if (b.hostBotId === id) b.hostBotId = b.memberIds[0] || null;
    }
  }
  if (target && Array.isArray(target.threads)) {
    for (const t of target.threads) {
      if (t && t.id) delete data.messages[t.id];
    }
  }
  delete data.messages[id];
  data.tasks = data.tasks.filter((t) => t.botId !== id);
  data.routines = data.routines.filter((r) => r.botId !== id);
  persist();
  return data.bots;
}

function listMessages(botId) {
  return get().messages[botId] || [];
}

function addMessage(botId, message) {
  const data = get();
  if (!data.messages[botId]) data.messages[botId] = [];
  const msg = {
    id: crypto.randomUUID(),
    botId,
    role: 'bot',
    kind: 'text',
    content: '',
    createdAt: nowIso(),
    ...message
  };
  data.messages[botId].push(msg);
  persist();
  return msg;
}

function updateMessage(botId, messageId, patch, opts = {}) {
  const data = get();
  const list = data.messages[botId] || [];
  const msg = list.find((m) => m.id === messageId);
  if (!msg) return null;
  if (patch && patch.roundtable) {
    const check = validateRoundtable(patch.roundtable);
    if (!check.ok) {
      throw new Error(`圆桌结构校验失败，已拒绝写入：${check.issues.join('；')}`);
    }
  }
  Object.assign(msg, patch);
  if (opts.persist !== false) persist();
  return msg;
}

function removeMessage(botId, messageId) {
  const data = get();
  const list = data.messages[botId] || [];
  const next = list.filter((m) => m.id !== messageId);
  if (next.length === list.length) return list;
  data.messages[botId] = next;
  persist();
  return next;
}

function truncateMessagesFrom(botId, messageId) {
  const data = get();
  const list = data.messages[botId] || [];
  const idx = list.findIndex((m) => m.id === messageId);
  if (idx < 0) return list;
  data.messages[botId] = list.slice(0, idx);
  persist();
  return data.messages[botId];
}

function normalizeScopeWorkdir(p) {
  const raw = String(p || '').trim();
  if (!raw) return '';
  try {
    return path.resolve(raw).replace(/[\\/]+$/, '').toLowerCase();
  } catch (e) {
    return raw.replace(/[\\/]+$/, '').toLowerCase();
  }
}

function ensureBotThreads(bot, targetData) {
  if (!bot) return null;
  const data = targetData || db;
  if (!Array.isArray(bot.threads) || bot.threads.length === 0) {
    const baseTitle = bot.workdir ? path.basename(String(bot.workdir)) || (bot.kind === 'group' ? '主协作' : '主会话') : (bot.kind === 'group' ? '主协作' : '主会话');
    bot.threads = [
      {
        id: bot.id,
        title: baseTitle,
        workdir: bot.workdir ?? null,
        claudeSessionId: bot.claudeSessionId ?? null,
        conversationId: bot.conversationId ?? null,
        consultConversationId: bot.consultConversationId ?? null,
        agDispatchConversationId: null,
        agChildConversationIds: [],
        agPendingCreate: false,
        groupSessions: bot.groupSessions ? { ...bot.groupSessions } : {},
        dispatchSessions: {},
        consultSessions: {},
        createdAt: bot.createdAt || nowIso(),
        updatedAt: nowIso()
      }
    ];
  }
  for (const t of bot.threads) {
    if (!t.id) t.id = crypto.randomUUID();
    if (!t.title) t.title = '项目会话';
    if (!('workdir' in t)) t.workdir = null;
    if (!('claudeSessionId' in t)) t.claudeSessionId = null;
    if (!('conversationId' in t)) t.conversationId = null;
    if (!('consultConversationId' in t)) t.consultConversationId = null;
    if (!('agDispatchConversationId' in t)) t.agDispatchConversationId = null;
    if (!Array.isArray(t.agChildConversationIds)) t.agChildConversationIds = [];
    if (typeof t.agPendingCreate !== 'boolean') t.agPendingCreate = false;
    if (!t.groupSessions || typeof t.groupSessions !== 'object') t.groupSessions = {};
    if (!t.dispatchSessions || typeof t.dispatchSessions !== 'object') t.dispatchSessions = {};
    if (!t.consultSessions || typeof t.consultSessions !== 'object') t.consultSessions = {};
    if (data && data.messages && !data.messages[t.id]) data.messages[t.id] = [];
  }
  if (!bot.activeThreadId || !bot.threads.some((t) => t.id === bot.activeThreadId)) {
    bot.activeThreadId = bot.threads[0].id;
  }
  return bot.threads;
}

function snapshotBotToActiveThread(bot) {
  if (!bot || !Array.isArray(bot.threads)) return;
  const active = bot.threads.find((t) => t.id === bot.activeThreadId) || bot.threads[0];
  if (!active) return;
  active.workdir = bot.workdir ?? null;
  active.claudeSessionId = bot.claudeSessionId ?? null;
  active.conversationId = bot.conversationId ?? null;
  active.consultConversationId = bot.consultConversationId ?? null;
  active.groupSessions = bot.groupSessions ? { ...bot.groupSessions } : {};
  if (bot.dispatchSessions && typeof bot.dispatchSessions === 'object') {
    active.dispatchSessions = { ...bot.dispatchSessions };
  }
  if (bot.consultSessions && typeof bot.consultSessions === 'object') {
    active.consultSessions = { ...bot.consultSessions };
  }
  active.updatedAt = nowIso();
}

function applyThreadToBot(bot, thread) {
  if (!bot || !thread) return;
  bot.activeThreadId = thread.id;
  bot.workdir = thread.workdir ?? null;
  bot.claudeSessionId = thread.claudeSessionId ?? null;
  bot.conversationId = thread.conversationId ?? null;
  bot.consultConversationId = thread.consultConversationId ?? null;
  bot.groupSessions = thread.groupSessions ? { ...thread.groupSessions } : {};
  bot.dispatchSessions = thread.dispatchSessions ? { ...thread.dispatchSessions } : {};
  bot.consultSessions = thread.consultSessions ? { ...thread.consultSessions } : {};
  syncMemoryText(bot, bot.workdir || '', thread.id);
}

function getActiveThreadKey(botId) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) return botId;
  ensureBotThreads(bot, data);
  return bot.activeThreadId || bot.id;
}

function createThread(botId, { title, workdir, switchTo = true } = {}) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  snapshotBotToActiveThread(bot);

  const cleanWorkdir = workdir ? String(workdir).trim() : null;
  const cleanTitle =
    String(title || '').trim() ||
    (cleanWorkdir ? path.basename(cleanWorkdir) : `项目 ${bot.threads.length + 1}`);
  const thread = {
    id: crypto.randomUUID(),
    title: cleanTitle,
    workdir: cleanWorkdir,
    claudeSessionId: null,
    conversationId: null,
    consultConversationId: null,
    agDispatchConversationId: null,
    agChildConversationIds: [],
    agPendingCreate: false,
    groupSessions: {},
    dispatchSessions: {},
    consultSessions: {},
    createdAt: nowIso(),
    updatedAt: nowIso()
  };
  bot.threads.push(thread);
  data.messages[thread.id] = [];
  if (switchTo !== false) {
    applyThreadToBot(bot, thread);
  }
  persist();
  return { bot, thread };
}

function selectThread(botId, threadId) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const target = bot.threads.find((t) => t.id === threadId);
  if (!target) throw new Error('项目会话不存在');
  snapshotBotToActiveThread(bot);
  applyThreadToBot(bot, target);
  persist();
  return { bot, thread: target };
}

function renameThread(botId, threadId, title) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const target = bot.threads.find((t) => t.id === threadId);
  if (!target) throw new Error('项目会话不存在');
  const clean = String(title || '').trim();
  if (!clean) throw new Error('项目名称不能为空');
  target.title = clean;
  target.updatedAt = nowIso();
  persist();
  return { bot, thread: target };
}

function removeThread(botId, threadId) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  if (bot.threads.length <= 1) {
    throw new Error('至少保留一个项目会话');
  }
  const idx = bot.threads.findIndex((t) => t.id === threadId);
  if (idx < 0) throw new Error('项目会话不存在');
  const [removed] = bot.threads.splice(idx, 1);
  delete data.messages[threadId];
  // 清理该已删项目线程下的全部项目记忆（不论是否曾绑定过工作目录），避免残留串线
  if (Array.isArray(bot.memoryItems)) {
    bot.memoryItems = bot.memoryItems.filter(
      (m) => !(m.scope === 'project' && m.threadId === threadId)
    );
  }
  try {
    const baseWs = (data.settings && data.settings.claude && data.settings.claude.workspace) || path.join(userHome(), 'GrokBotLocal', 'claude-workspace');
    const threadSandbox = path.join(baseWs, 'threads', String(threadId));
    if (fs.existsSync(threadSandbox)) fs.rmSync(threadSandbox, { recursive: true, force: true });
  } catch (e) {}
  try {
    const agySandbox = path.join(userHome(), 'GrokBotLocal', 'agy-workspace', 'threads', String(threadId));
    if (fs.existsSync(agySandbox)) fs.rmSync(agySandbox, { recursive: true, force: true });
  } catch (e) {}
  if (bot.activeThreadId === removed.id) {
    const fallback = bot.threads[Math.max(0, idx - 1)] || bot.threads[0];
    applyThreadToBot(bot, fallback);
  } else {
    syncMemoryText(bot, bot.workdir || '', bot.activeThreadId || bot.id);
  }
  persist();
  return { bot, activeThreadId: bot.activeThreadId };
}

function filterMemoryItemsForContext(bot, effectiveWorkdir, threadId) {
  const items = Array.isArray(bot && bot.memoryItems) ? bot.memoryItems : [];
  const normCur = normalizeScopeWorkdir(effectiveWorkdir || (bot && bot.workdir) || '');
  const curThread = threadId || (bot && bot.activeThreadId) || (bot && bot.id) || '';
  return items.filter((item) => {
    if (!item || item.scope !== 'project') return true;
    // 严格线程隔离：带有 threadId 的项目记忆绝不跨项目标签页泄露（即使共用同一个工作目录）
    if (item.threadId) {
      if (item.threadId !== curThread) return false;
      if (item.workdir && normCur) {
        return normalizeScopeWorkdir(item.workdir) === normCur;
      }
      return true;
    }
    // 兼容极早期无 threadId 的旧数据：仅限归属于主线程（thread.id === bot.id）且目录匹配时生效
    if (item.workdir) {
      return Boolean(curThread === (bot && bot.id) && normCur && normalizeScopeWorkdir(item.workdir) === normCur);
    }
    return false;
  });
}

function getEffectiveMemoryText(bot, effectiveWorkdir, threadId) {
  const scoped = filterMemoryItemsForContext(bot, effectiveWorkdir, threadId);
  return scoped
    .map((item) => {
      const tag = item.category === 'fact' ? '事实' : item.category === 'log' ? '日志' : '规则';
      const scopeTag = item.scope === 'project' ? '项目/' : '';
      return `- [${scopeTag}${tag}] ${item.text}`;
    })
    .join('\n');
}

function syncMemoryText(bot, effectiveWorkdir, threadId) {
  bot.memory = getEffectiveMemoryText(bot, effectiveWorkdir, threadId);
}

function addMemoryItem(botId, { category = 'rule', text = '', scope = 'global', workdir = null, threadId = null } = {}) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const clean = String(text || '').trim();
  if (!clean) throw new Error('记忆内容不能为空');
  const normScope = scope === 'project' ? 'project' : 'global';
  const curThreadId = threadId || bot.activeThreadId || bot.id;
  const activeThread = bot.threads.find((t) => t.id === curThreadId);
  const effectiveDir = workdir !== undefined && workdir !== null ? workdir : (activeThread && activeThread.workdir) || bot.workdir || null;
  if (!Array.isArray(bot.memoryItems)) bot.memoryItems = [];
  const dup = bot.memoryItems.some((m) => {
    if (m.text !== clean) return false;
    if ((m.scope || 'global') !== normScope) return false;
    if (normScope === 'global') return true;
    return normalizeScopeWorkdir(m.workdir) === normalizeScopeWorkdir(effectiveDir) && (m.threadId || '') === curThreadId;
  });
  if (!dup) {
    bot.memoryItems.unshift({
      id: crypto.randomUUID(),
      category: category === 'fact' || category === 'log' ? category : 'rule',
      scope: normScope,
      ...(normScope === 'project' ? { workdir: effectiveDir || null, threadId: curThreadId } : {}),
      text: clean,
      createdAt: nowIso()
    });
    if (bot.memoryItems.length > 160) bot.memoryItems = bot.memoryItems.slice(0, 160);
    syncMemoryText(bot, bot.workdir || '', bot.activeThreadId || bot.id);
    persist();
  }
  return bot;
}

function updateMemoryItem(botId, itemId, { category, text, scope, workdir, threadId } = {}) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const item = (bot.memoryItems || []).find((m) => m.id === itemId);
  if (!item) throw new Error('记忆条目不存在');
  if (text !== undefined) {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('记忆内容不能为空');
    item.text = clean;
  }
  if (category === 'rule' || category === 'fact' || category === 'log') {
    item.category = category;
  }
  if (scope === 'global' || scope === 'project') {
    item.scope = scope;
    if (scope === 'global') {
      delete item.workdir;
      delete item.threadId;
    } else {
      const curThreadId = threadId || bot.activeThreadId || bot.id;
      const activeThread = bot.threads.find((t) => t.id === curThreadId);
      item.workdir = workdir !== undefined ? workdir : item.workdir ?? (activeThread && activeThread.workdir) ?? bot.workdir ?? null;
      item.threadId = item.threadId || curThreadId;
    }
  }
  syncMemoryText(bot, bot.workdir || '', bot.activeThreadId || bot.id);
  persist();
  return bot;
}

function removeMemoryItem(botId, itemId) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  bot.memoryItems = (bot.memoryItems || []).filter((m) => m.id !== itemId);
  syncMemoryText(bot, bot.workdir || '', bot.activeThreadId || bot.id);
  persist();
  return bot;
}

function recordRoutineRun(routineId, run) {
  const data = get();
  const r = (data.routines || []).find((x) => x.id === routineId);
  if (!r) return null;
  if (!Array.isArray(r.lastRuns)) r.lastRuns = [];
  r.lastRuns.unshift({
    at: nowIso(),
    status: run.status || 'done',
    durationMs: run.durationMs || 0,
    snippet: String(run.snippet || '').slice(0, 180)
  });
  r.lastRuns = r.lastRuns.slice(0, 5);
  r.lastRunAt = nowIso();
  persist();
  return r;
}

function listTasks(botId) {
  const all = get().tasks;
  return botId ? all.filter((t) => t.botId === botId) : all;
}

function addTask(task) {
  const data = get();
  const t = compactTaskPayload({
    id: crypto.randomUUID(),
    status: 'queued',
    createdAt: nowIso(),
    log: [],
    ...task
  });
  data.tasks.unshift(t);
  persist();
  return t;
}

function updateTask(id, patch, opts = {}) {
  const data = get();
  const t = data.tasks.find((x) => x.id === id);
  if (!t) return null;
  Object.assign(t, patch);
  if (patch && (patch.log !== undefined || patch.status || patch.live !== undefined)) {
    compactTaskPayload(t);
  }
  if (opts.persist !== false) persist();
  return t;
}

function listRoutines(botId) {
  const all = get().routines;
  return botId ? all.filter((r) => r.botId === botId) : all;
}

function addRoutine(r) {
  const data = get();
  const routine = {
    id: crypto.randomUUID(),
    enabled: true,
    schedule: 'daily',
    time: '08:00',
    weekday: 1,
    intervalMin: 60,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: nowIso(),
    ...r
  };
  data.routines.push(routine);
  persist();
  return routine;
}

function updateRoutine(id, patch) {
  const data = get();
  const r = data.routines.find((x) => x.id === id);
  if (!r) return null;
  Object.assign(r, patch);
  persist();
  return r;
}

function deleteRoutine(id) {
  const data = get();
  data.routines = data.routines.filter((r) => r.id !== id);
  persist();
  return data.routines;
}

function resetBotSession(id, threadId = null) {
  const data = get();
  const bot = data.bots.find((b) => b.id === id);
  if (!bot) throw new Error('Bot 不存在');
  ensureBotThreads(bot, data);
  const tid = threadId || bot.activeThreadId || bot.id;
  const thread = bot.threads.find((t) => t.id === tid);
  if (thread) {
    thread.conversationId = null;
    thread.consultConversationId = null;
    thread.claudeSessionId = null;
    thread.agDispatchConversationId = null;
    thread.agChildConversationIds = [];
    thread.groupSessions = {};
    thread.dispatchSessions = {};
    thread.consultSessions = {};
    thread.updatedAt = nowIso();
  }
  if (!threadId || tid === bot.activeThreadId) {
    bot.conversationId = null;
    bot.consultConversationId = null;
    bot.claudeSessionId = null;
    bot.groupSessions = {};
    bot.dispatchSessions = {};
    bot.consultSessions = {};
  }
  persist();
  return bot;
}

function updateThreadSession(botId, threadId, patch = {}) {
  const data = get();
  const bot = data.bots.find((b) => b.id === botId);
  if (!bot) return null;
  ensureBotThreads(bot, data);
  const tid = threadId || bot.activeThreadId || bot.id;
  const thread = bot.threads.find((t) => t.id === tid);
  if (thread && patch && typeof patch === 'object') {
    for (const k of [
      'claudeSessionId',
      'conversationId',
      'consultConversationId',
      'agDispatchConversationId',
      'agChildConversationIds',
      'agPendingCreate',
      'groupSessions',
      'dispatchSessions',
      'consultSessions',
      'workdir'
    ]) {
      if (k in patch) thread[k] = patch[k];
    }
    thread.updatedAt = nowIso();
  }
  if (bot.activeThreadId === tid && patch && typeof patch === 'object') {
    for (const k of ['claudeSessionId', 'conversationId', 'consultConversationId', 'groupSessions', 'dispatchSessions', 'consultSessions', 'workdir']) {
      if (k in patch) bot[k] = patch[k];
    }
    syncMemoryText(bot, bot.workdir || '', tid);
  }
  persist();
  return bot;
}

function getAgSyncState() {
  const data = get();
  if (!data.agSync || typeof data.agSync !== 'object') {
    data.agSync = { pendingDeletes: [], pendingRenames: [] };
  }
  if (!Array.isArray(data.agSync.pendingDeletes)) data.agSync.pendingDeletes = [];
  if (!Array.isArray(data.agSync.pendingRenames)) data.agSync.pendingRenames = [];
  return data.agSync;
}

function enqueueAgDelete(ids) {
  const list = Array.isArray(ids) ? ids : [ids];
  const clean = list.map((x) => String(x || '').trim()).filter(Boolean);
  if (!clean.length) return getAgSyncState();
  const state = getAgSyncState();
  const set = new Set(state.pendingDeletes);
  let changed = false;
  for (const cid of clean) {
    if (!set.has(cid)) {
      set.add(cid);
      changed = true;
    }
    const prevLen = state.pendingRenames.length;
    state.pendingRenames = state.pendingRenames.filter((r) => r.conversationId !== cid);
    if (state.pendingRenames.length !== prevLen) changed = true;
  }
  if (changed) {
    state.pendingDeletes = Array.from(set);
    persist();
  }
  return state;
}

function removeAgDeletes(ids) {
  const list = Array.isArray(ids) ? ids : [ids];
  const drop = new Set(list.map((x) => String(x || '').trim()).filter(Boolean));
  if (!drop.size) return getAgSyncState();
  const state = getAgSyncState();
  const next = state.pendingDeletes.filter((cid) => !drop.has(cid));
  if (next.length !== state.pendingDeletes.length) {
    state.pendingDeletes = next;
    persist();
  }
  return state;
}

function enqueueAgRename(conversationId, title) {
  const cid = String(conversationId || '').trim();
  const cleanTitle = String(title || '').trim();
  if (!cid || !cleanTitle) return getAgSyncState();
  const state = getAgSyncState();
  const idx = state.pendingRenames.findIndex((r) => r.conversationId === cid);
  if (idx >= 0) state.pendingRenames[idx].title = cleanTitle;
  else state.pendingRenames.push({ conversationId: cid, title: cleanTitle });
  persist();
  return state;
}

function removeAgRename(conversationId) {
  const cid = String(conversationId || '').trim();
  if (!cid) return getAgSyncState();
  const state = getAgSyncState();
  const next = state.pendingRenames.filter((r) => r.conversationId !== cid);
  if (next.length !== state.pendingRenames.length) {
    state.pendingRenames = next;
    persist();
  }
  return state;
}

function collectThreadAgConversationIds(bot, thread, allBots = null) {
  if (!bot || !thread) return [];
  const botsList = Array.isArray(allBots) ? allBots : get().bots || [];
  const agMemberIds = new Set(
    botsList.filter((b) => b && b.engine === 'antigravity').map((b) => b.id)
  );
  const ids = new Set();
  const add = (v) => {
    const s = String(v || '').trim();
    if (s) ids.add(s);
  };
  if (bot.engine === 'antigravity') {
    add(thread.conversationId);
    add(thread.consultConversationId);
    if (thread.id === bot.activeThreadId) {
      add(bot.conversationId);
      add(bot.consultConversationId);
    }
  }
  add(thread.agDispatchConversationId);
  if (Array.isArray(thread.agChildConversationIds)) {
    for (const c of thread.agChildConversationIds) add(c);
  }
  if (thread.dispatchSessions && typeof thread.dispatchSessions === 'object') {
    for (const sess of Object.values(thread.dispatchSessions)) {
      if (sess && sess.conversationId) add(sess.conversationId);
    }
  }
  if (thread.consultSessions && typeof thread.consultSessions === 'object') {
    for (const cid of Object.values(thread.consultSessions)) add(cid);
  }
  const collectGroupSessions = (gs) => {
    if (!gs || typeof gs !== 'object') return;
    for (const [mid, cid] of Object.entries(gs)) {
      if (agMemberIds.has(mid)) add(cid);
    }
  };
  collectGroupSessions(thread.groupSessions);
  if (thread.id === bot.activeThreadId) collectGroupSessions(bot.groupSessions);
  return Array.from(ids);
}

const ROUNDTABLE_SCHEMA_VERSION = 1;
const SEAT_STATUSES = ['running', 'done', 'error', 'cancelled', 'unavailable'];

// P1：圆桌结构校验。写库前必须通过，非法结构直接拒绝推进，不再静默覆盖。
function validateRoundtable(rt) {
  const issues = [];
  if (!rt || typeof rt !== 'object' || Array.isArray(rt)) {
    return { ok: false, issues: ['roundtable 必须是对象'] };
  }
  if (Number(rt.version || 0) !== ROUNDTABLE_SCHEMA_VERSION) {
    issues.push(`roundtable.version 异常: ${rt.version} !== ${ROUNDTABLE_SCHEMA_VERSION}`);
  }
  if (typeof rt.topic !== 'string' || !rt.topic.trim()) issues.push('topic 必须是非空字符串');
  if (typeof rt.question !== 'string' || !rt.question.trim()) issues.push('question 必须是非空字符串');
  if (!Array.isArray(rt.participants)) issues.push('participants 必须是数组');
  if (!Array.isArray(rt.seats)) {
    issues.push('seats 必须是数组');
  } else {
    rt.seats.forEach((s, i) => {
      if (!s || typeof s !== 'object') {
        issues.push(`seats[${i}] 不是对象`);
        return;
      }
      if (!s.botId) issues.push(`seats[${i}] 缺少 botId`);
      const round = Number(s.round);
      if (!Number.isInteger(round) || round < 1) issues.push(`seats[${i}].round 非法: ${s.round}`);
      if (!SEAT_STATUSES.includes(s.status)) issues.push(`seats[${i}].status 非法: ${s.status}`);
      if (typeof s.content !== 'string') issues.push(`seats[${i}].content 必须是字符串`);
    });
  }
  const curRound = Number(rt.currentRound);
  if (!Number.isInteger(curRound) || curRound < 1) issues.push(`currentRound 非法: ${rt.currentRound}`);
  if (rt.verdict !== null && rt.verdict !== undefined && typeof rt.verdict !== 'object') {
    issues.push('verdict 必须是对象或 null');
  }
  return { ok: issues.length === 0, issues };
}

function validateConsistency(targetDb) {
  const d = targetDb || get();
  const issues = [];
  if (!d || typeof d !== 'object') {
    return { ok: false, issues: ['数据库对象无效'], stats: {} };
  }
  if (d.schemaVersion !== SCHEMA_VERSION) {
    issues.push(`schemaVersion 异常: ${d.schemaVersion} !== ${SCHEMA_VERSION}`);
  }
  if (!Array.isArray(d.bots) || d.bots.length === 0) {
    issues.push('bots 列表为空或不是数组');
  }
  if (!d.messages || typeof d.messages !== 'object') {
    issues.push('messages 映射无效');
  }
  const tasks = Array.isArray(d.tasks) ? d.tasks : [];
  const providerIds = new Set(
    (Array.isArray(d.settings && d.settings.providers) ? d.settings.providers : []).map((p) => p && p.id).filter(Boolean)
  );
  for (const bot of Array.isArray(d.bots) ? d.bots : []) {
    if (bot.providerId && !providerIds.has(bot.providerId)) {
      issues.push(`Bot ${bot.id} 绑定了不存在的供应商: ${bot.providerId}`);
    }
  }
  for (const t of tasks) {
    if (t.destructive && t.resumable) {
      issues.push(`破坏性任务 ${t.id} 不允许标记为 resumable`);
    }
    if (t.approval && t.approval.taskId && t.approval.taskId !== t.id) {
      issues.push(`任务 ${t.id} 审批票据 taskId 不一致: ${t.approval.taskId}`);
    }
    if (t.status === 'needs_approval' && t.approval && t.approval.state === 'approved') {
      issues.push(`任务 ${t.id} 状态撕裂: status=needs_approval 但票据 state=approved`);
    }
  }
  return {
    ok: issues.length === 0,
    issues,
    stats: {
      schemaVersion: d.schemaVersion,
      bots: Array.isArray(d.bots) ? d.bots.length : 0,
      tasks: tasks.length,
      routines: Array.isArray(d.routines) ? d.routines.length : 0
    }
  };
}

module.exports = {
  init,
  get,
  persist,
  flush,
  validateRoundtable,
  ROUNDTABLE_SCHEMA_VERSION,
  validateConsistency,
  SCHEMA_VERSION,
  settings,
  updateSettings,
  listCustomEngines,
  getCustomEngine,
  addCustomEngine,
  updateCustomEngine,
  removeCustomEngine,
  listBots,
  addBot,
  addGroup,
  updateBot,
  setBotModelConfig,
  resetBotSession,
  deleteBot,
  getActiveThreadKey,
  createThread,
  selectThread,
  renameThread,
  removeThread,
  updateThreadSession,
  getAgSyncState,
  enqueueAgDelete,
  removeAgDeletes,
  enqueueAgRename,
  removeAgRename,
  collectThreadAgConversationIds,
  getEffectiveMemoryText,
  normalizeScopeWorkdir,
  listMessages,
  addMessage,
  updateMessage,
  removeMessage,
  truncateMessagesFrom,
  addMemoryItem,
  updateMemoryItem,
  removeMemoryItem,
  recordRoutineRun,
  listTasks,
  addTask,
  updateTask,
  readTaskLog,
  listRoutines,
  addRoutine,
  updateRoutine,
  deleteRoutine,
  DEFAULT_SETTINGS,
  DEFAULT_MODELS,
  isDestructivePrompt,
  isRiskyTask,
  extractDeletePaths,
  inspectDeleteTargets,
  preflightDeleteTask,
  isAllowedDeletePath,
  isProtectedDeletePath,
  ALLOWED_DELETE_ROOTS,
  defaultDataDir,
  userHome
};

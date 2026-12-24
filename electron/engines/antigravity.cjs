const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const store = require('../store.cjs');
const agyCli = require('./agyCli.cjs');

function isCliMode() {
  const cfg = (store.settings() && store.settings().antigravity) || {};
  return String(cfg.transport || 'cli') !== 'desktop';
}

let cached = null;
let cachedAt = 0;

function antigravityRoot() {
  const custom = store.settings().antigravity && store.settings().antigravity.dataDir;
  return custom || store.defaultDataDir();
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function probePort(port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const p = Number(port);
    if (!Number.isFinite(p) || p <= 0) {
      resolve(false);
      return;
    }
    const sock = net.connect({ host: '127.0.0.1', port: p });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (e) {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

function listHubCandidates() {
  const daemonDir = path.join(antigravityRoot(), 'daemon');
  if (!fs.existsSync(daemonDir)) {
    throw new Error('找不到 Antigravity 的 daemon 目录，请先启动 Antigravity');
  }
  return fs
    .readdirSync(daemonDir)
    .filter((f) => /^hub_\d+\.json$/.test(f))
    .map((f) => {
      const full = path.join(daemonDir, f);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function findHub() {
  const now = Date.now();
  if (cached && now - cachedAt < 5000 && alive(cached.pid)) return cached;
  const files = listHubCandidates();
  for (const f of files) {
    try {
      const hub = JSON.parse(fs.readFileSync(f.full, 'utf8'));
      if (hub.pid && hub.httpPort && alive(hub.pid)) {
        cached = hub;
        cachedAt = now;
        return hub;
      }
    } catch (e) {
      // ignore broken discovery file
    }
  }
  throw new Error('Antigravity 正在运行，但没有找到可用的 hub 端口');
}

async function findHubAsync({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cached && now - cachedAt < 5000 && alive(cached.pid)) {
    if (await probePort(cached.httpPort)) return cached;
    cached = null;
  }
  const files = listHubCandidates();
  for (const f of files) {
    try {
      const hub = JSON.parse(fs.readFileSync(f.full, 'utf8'));
      if (hub.pid && hub.httpPort && alive(hub.pid) && (await probePort(hub.httpPort))) {
        cached = hub;
        cachedAt = Date.now();
        return hub;
      }
    } catch (e) {
      // ignore broken discovery file
    }
  }
  cached = null;
  throw new Error('未检测到运行中的 Antigravity 本地服务，请确认 Antigravity 已启动并登录');
}

function agentapiPath() {
  return path.join(store.userHome(), '.gemini', 'antigravity', 'bin', 'agentapi.bat');
}

function languageServerPath() {
  return path.join(
    process.env.LOCALAPPDATA || '',
    'Programs',
    'Antigravity',
    'resources',
    'bin',
    'language_server.exe'
  );
}

// ---------- Antigravity 项目（~/.gemini/config/projects）与「一项目一会话」绑定 ----------
function decodeFolderUri(uri) {
  let s = String(uri || '').trim();
  if (!s) return '';
  if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, '');
  try { s = decodeURIComponent(s); } catch (e) {}
  s = s.replace(/^\/+/, '');
  if (/^[a-zA-Z]:\//.test(s)) s = s.replace(/\//g, '\\');
  return s.replace(/[\\/]+$/, '');
}

function normDir(p) {
  const raw = String(p || '').trim();
  if (!raw) return '';
  try { return path.resolve(raw).replace(/[\\/]+$/, '').toLowerCase(); } catch (e) { return raw.replace(/[\\/]+$/, '').toLowerCase(); }
}

// 列出用户自建的 Antigravity 项目（sidecar 自动注册的项目不算）
function listProjects() {
  const dir = path.join(store.userHome(), '.gemini', 'config', 'projects');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const full = path.join(dir, f);
      const j = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (!j || !j.id || j.sidecar) continue;
      const res = j.projectResources && Array.isArray(j.projectResources.resources) ? j.projectResources.resources : [];
      const dirs = res.map((r) => decodeFolderUri(r && r.folderUri)).filter(Boolean);
      out.push({ id: String(j.id), name: String(j.name || ''), dirs, mtimeMs: fs.statSync(full).mtimeMs });
    } catch (e) {}
  }
  return out;
}

const GROKBOT_PROJECT_ID = '9b2e4c10-7a3f-4d8e-9c12-67726f6b626f';
const GROKBOT_PROJECT_NAME = 'GrokBot 专属';

function encodeFolderUri(dirPath) {
  const fwd = path.resolve(dirPath).replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(fwd)) {
    const drive = fwd[0].toLowerCase();
    const rest = fwd
      .slice(3)
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file:///${drive}%3A/${rest}`;
  }
  return (
    'file:///' +
    fwd
      .replace(/^\/+/, '')
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/')
  );
}

// 在 ~/.gemini/config/projects 中创建/复用专属的「GrokBot 专属」项目栏，与用户日常项目彻底隔离
function ensureGrokbotProject() {
  const projectsDir = path.join(store.userHome(), '.gemini', 'config', 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  const workspaceDir = path.join(
    typeof store.defaultDataDir === 'function' ? store.defaultDataDir() : path.join(store.userHome(), 'AppData', 'Roaming', 'grokbot-local', 'data'),
    'antigravity-workspace'
  );
  fs.mkdirSync(workspaceDir, { recursive: true });

  // 若已存在同名或同 ID 项目则直接复用
  const existing = listProjects().find(
    (p) => p.id === GROKBOT_PROJECT_ID || p.name === GROKBOT_PROJECT_NAME
  );
  if (existing) return existing;

  const projFile = path.join(projectsDir, `${GROKBOT_PROJECT_ID}.json`);
  const payload = {
    id: GROKBOT_PROJECT_ID,
    name: GROKBOT_PROJECT_NAME,
    projectResources: {
      resources: [
        {
          folderUri: encodeFolderUri(workspaceDir)
        }
      ]
    },
    permissionGrants: {
      v2Migrated: true
    },
    settings: {},
    isWorkspaceOnly: false
  };
  fs.writeFileSync(projFile, JSON.stringify(payload, null, 2), 'utf8');
  return {
    id: GROKBOT_PROJECT_ID,
    name: GROKBOT_PROJECT_NAME,
    dirs: [workspaceDir],
    mtimeMs: Date.now()
  };
}

// 所有来自 GrokBot 的 Antigravity 会话统一归入「GrokBot 专属」项目栏，
// 与用户在 Antigravity IDE 中日常使用的项目/对话彻底隔离（工作目录仍通过提示词正常透传，不限制 GrokBot 自身工作区）。
function resolveProject(_workdir, _name) {
  return ensureGrokbotProject();
}

function formatGrokbotTitle(title) {
  const raw = String(title || '').trim() || '会话';
  return raw.startsWith('[GrokBot]') ? raw : `[GrokBot] ${raw}`;
}

async function callConversationService(method, body = {}, timeoutMs = 8000) {
  const postOnce = async (hub) => {
    const res = await fetch(`http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': hub.csrfToken
      },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch (e) {}
    if (!res.ok) {
      const msg = (parsed && (parsed.message || parsed.error)) || text || `HTTP ${res.status}`;
      const err = new Error(`ConversationService.${method} 失败: ${msg}`);
      err.status = res.status;
      err.code = parsed && parsed.code;
      err.notFound = res.status === 404 || /not_found|not found|does not exist/i.test(String(msg));
      err.unsupported = err.code === 'unimplemented' || /unimplemented/i.test(String(msg));
      err.retryable = res.status >= 500 || res.status === 429;
      throw err;
    }
    return parsed || {};
  };

  let hub;
  try {
    hub = await findHubAsync();
  } catch (e) {
    e.offline = true;
    e.retryable = true;
    throw e;
  }

  try {
    return await postOnce(hub);
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    if (e && !e.status && /fetch failed|ECONNREFUSED|actively refused|connection refused|timeout|aborted/i.test(msg)) {
      cached = null;
      try {
        hub = await findHubAsync({ forceRefresh: true });
        return await postOnce(hub);
      } catch (retryErr) {
        retryErr.offline = true;
        retryErr.retryable = true;
        throw retryErr;
      }
    }
    throw e;
  }
}

async function createConversation({ title, model, tags = ['grokbot'], prompt = null, workdir = '', projectName = '' } = {}) {
  const project = resolveProject(workdir, projectName);
  const projectId = project ? project.id : GROKBOT_PROJECT_ID;
  const safeTitle = formatGrokbotTitle(title);
  const payload = {
    projectId,
    title: safeTitle,
    tags: Array.isArray(tags) && tags.length ? tags : ['grokbot']
  };
  if (model) payload.model = String(model).trim();
  if (prompt) payload.prompt = [{ text: String(prompt) }];
  const data = await callConversationService('CreateConversation', payload, 12000);
  const conv = data && data.conversation;
  const conversationId = conv && conv.id ? String(conv.id) : null;
  if (!conversationId) {
    throw new Error('Antigravity CreateConversation 没有返回会话 ID');
  }
  convProjectCache.set(`${conversationId}::${projectId}`, true);
  return {
    ok: true,
    conversationId,
    projectId,
    title: safeTitle,
    conversation: conv
  };
}

async function renameConversation(conversationId, title) {
  if (!conversationId) return { ok: false, skipped: true };
  const safeTitle = formatGrokbotTitle(title);
  try {
    await callConversationService(
      'UpdateConversation',
      {
        conversationId: String(conversationId),
        annotations: { title: safeTitle }
      },
      8000
    );
    return { ok: true, conversationId, title: safeTitle };
  } catch (e) {
    if (e && e.notFound && !conversationExists(conversationId)) {
      return { ok: true, alreadyGone: true, conversationId };
    }
    throw e;
  }
}

async function deleteConversation(conversationId) {
  if (!conversationId) return { ok: false, skipped: true };
  const cid = String(conversationId);
  if (agyCli.conversationExists(cid)) {
    return await agyCli.deleteConversation(cid);
  }
  const legacyFile = path.join(antigravityRoot(), 'conversations', `${cid}.db`);
  if (isCliMode() && !fs.existsSync(legacyFile)) {
    return { ok: true, alreadyGone: true, conversationId: cid };
  }
  try {
    await callConversationService('DeleteConversation', { conversationId: cid }, 8000);
    transcriptCache.delete(cid);
    return { ok: true, conversationId: cid };
  } catch (e) {
    if (e && e.notFound) {
      transcriptCache.delete(cid);
      return { ok: true, alreadyGone: true, conversationId: cid };
    }
    throw e;
  }
}

const convProjectCache = new Map();
function conversationInProject(conversationId, projectId) {
  if (!conversationId || !projectId) return false;
  const key = `${conversationId}::${projectId}`;
  if (convProjectCache.has(key)) return convProjectCache.get(key);
  let ok = false;
  try {
    const f = path.join(antigravityRoot(), 'conversations', `${conversationId}.db`);
    if (fs.existsSync(f) && fs.statSync(f).size <= 128 * 1024 * 1024) {
      ok = fs.readFileSync(f).includes(Buffer.from(String(projectId), 'utf8'));
    }
  } catch (e) {}
  convProjectCache.set(key, ok);
  return ok;
}

function findProjectConversations(projectId) {
  if (!projectId) return [];
  const dir = path.join(antigravityRoot(), 'conversations');
  if (!fs.existsSync(dir)) return [];
  const needle = Buffer.from(String(projectId), 'utf8');
  const hits = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.db')) continue;
    try {
      const full = path.join(dir, f);
      const st = fs.statSync(full);
      if (st.size > 128 * 1024 * 1024) continue;
      if (fs.readFileSync(full).includes(needle)) hits.push({ id: f.slice(0, -3), mtime: st.mtimeMs });
    } catch (e) {}
  }
  hits.sort((a, b) => b.mtime - a.mtime);
  return hits.map((h) => h.id);
}

// 在某个 Antigravity 项目里找出唯一应复用的会话（排除子代理/派生会话）
async function pickProjectConversation(projectId, preferredId) {
  if (!projectId) return null;
  if (preferredId && conversationExists(preferredId) && conversationInProject(preferredId, projectId)) return preferredId;
  const candidates = findProjectConversations(projectId).slice(0, 6);
  for (const cid of candidates) {
    if (!conversationExists(cid)) continue;
    try {
      const meta = await runAgentapi(['get-conversation-metadata', cid], 20000);
      const m = meta && meta.response && meta.response.conversationMetadata && meta.response.conversationMetadata.metadata;
      if (m && String(m.projectId || '') === String(projectId) && !m.parentConversationId && !m.subagentSpec) return cid;
    } catch (e) {}
  }
  return null;
}

function runAgentapiOnce(hub, args, timeoutMs = 30000, extraEnv = null) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${hub.httpPort}`,
      ANTIGRAVITY_CSRF_TOKEN: hub.csrfToken,
      ...(extraEnv && typeof extraEnv === 'object' ? extraEnv : {})
    };
    const exe = languageServerPath();
    const bat = agentapiPath();
    let cmd;
    let cmdArgs;
    if (fs.existsSync(exe)) {
      cmd = exe;
      cmdArgs = ['agentapi', ...args];
    } else if (fs.existsSync(bat)) {
      cmd = 'cmd.exe';
      cmdArgs = ['/d', '/s', '/c', bat, ...args];
    } else {
      reject(new Error('找不到 Antigravity 的 agentapi，请确认已安装'));
      return;
    }
    const child = spawn(cmd, cmdArgs, {
      env,
      windowsHide: true
    });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (process.platform === 'win32' && child.pid) {
        try {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
          });
          killer.unref();
        } catch (e) {}
      }
      try { child.kill(); } catch (e) {}
      reject(new Error('调用 Antigravity 超时'));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.length > 512000) out = out.slice(-512000);
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 65536) err = err.slice(-65536);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !out.trim()) {
        reject(new Error(err.trim() || `agentapi 退出码 ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(new Error(out.trim() || 'Antigravity 返回了无法解析的内容'));
      }
    });
  });
}

async function runAgentapi(args, timeoutMs = 30000, extraEnv = null) {
  let hub = await findHubAsync();
  try {
    const res = await runAgentapiOnce(hub, args, timeoutMs, extraEnv);
    if (res && res.error && /actively refused|connection refused|Error while dialing|Unavailable/i.test(String(res.error))) {
      cached = null;
      hub = await findHubAsync({ forceRefresh: true });
      return await runAgentapiOnce(hub, args, timeoutMs, extraEnv);
    }
    return res;
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    if (/actively refused|connection refused|Error while dialing|Unavailable/i.test(msg)) {
      cached = null;
      hub = await findHubAsync({ forceRefresh: true });
      return await runAgentapiOnce(hub, args, timeoutMs, extraEnv);
    }
    throw e;
  }
}

function transcriptPath(conversationId) {
  return path.join(
    antigravityRoot(),
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
}

function conversationExists(conversationId) {
  if (!conversationId) return false;
  if (isCliMode()) return agyCli.conversationExists(conversationId);
  return fs.existsSync(path.join(antigravityRoot(), 'conversations', `${conversationId}.db`));
}

const transcriptCache = new Map();

function readTranscript(conversationId) {
  const file = transcriptPath(conversationId);
  if (!fs.existsSync(file)) return { steps: [], mtime: 0 };
  const st = fs.statSync(file);
  const mtime = st.mtimeMs;
  let entry = transcriptCache.get(conversationId);
  if (!entry || entry.file !== file || st.size < entry.offset) {
    entry = { file, offset: 0, remainder: '', steps: [], mtime: 0 };
    transcriptCache.set(conversationId, entry);
  }
  if (st.size === entry.offset && mtime === entry.mtime) {
    return { steps: entry.steps, mtime };
  }
  if (st.size > entry.offset) {
    const len = st.size - entry.offset;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, len, entry.offset);
    } finally {
      fs.closeSync(fd);
    }
    const text = entry.remainder + buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    entry.remainder = lines.pop() || '';
    let parsedBytes = len;
    if (entry.remainder) {
      // 保留不完整的末尾分片等下次拼齐
      const remBytes = Buffer.byteLength(entry.remainder, 'utf8');
      if (remBytes <= len) parsedBytes = len - remBytes;
      else entry.remainder = '';
    }
    entry.offset = entry.remainder ? entry.offset + parsedBytes : st.size;
    entry.remainder = '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        entry.steps.push(JSON.parse(line));
      } catch (e) {
        // partial line while the agent writes
      }
    }
  }
  entry.mtime = mtime;
  return { steps: entry.steps, mtime };
}

function lastStepIndex(steps) {
  let max = -1;
  for (const s of steps) {
    if (typeof s.step_index === 'number' && s.step_index > max) max = s.step_index;
  }
  return max;
}

function looksLikeQuotaError(text) {
  return /quota|rate.?limit|resource.?exhausted|exceeded|insufficient|limit reached|too many requests|额度|上限|model.*(not found|invalid|unavailable|not available|does not exist)|模型.*(不可用|不存在)|overloaded|capacity/i.test(
    text || ''
  );
}

function extractError(steps) {
  // 工具步骤的 GENERIC/ERROR（例如先读一个不存在的文件）属于可恢复错误，
  // 只要模型之后继续给出 DONE 的回答，就不算任务失败。
  const modelSteps = steps.filter((s) => s.type === 'PLANNER_RESPONSE');
  for (let i = modelSteps.length - 1; i >= 0; i--) {
    const s = modelSteps[i];
    const text = `${s.content || ''} ${s.error || ''}`;
    if (s.status && !/DONE|RUNNING|QUEUED|PENDING/i.test(String(s.status))) {
      return { text: text.trim() || `状态 ${s.status}`, quota: looksLikeQuotaError(text) };
    }
    if (s.error && String(s.error).trim()) {
      return { text: String(s.error), quota: looksLikeQuotaError(String(s.error)) };
    }
    if (s.content && looksLikeQuotaError(s.content)) {
      return { text: s.content, quota: true };
    }
    if (s.content && /^API error|streamGenerateContent.*failed|TLS handshake timeout/i.test(s.content)) {
      return { text: s.content, quota: false };
    }
  }
  return null;
}

function summarizeSteps(steps) {
  const modelSteps = steps.filter((s) => s.source === 'MODEL' && s.type === 'PLANNER_RESPONSE');
  const last = modelSteps[modelSteps.length - 1] || null;
  const thinkingParts = [];
  const toolCalls = [];
  for (const s of steps) {
    if (s.thinking && typeof s.thinking === 'string') thinkingParts.push(s.thinking);
    else if (s.thought && typeof s.thought === 'string') thinkingParts.push(s.thought);
    if (Array.isArray(s.tool_calls)) {
      for (const t of s.tool_calls) {
        toolCalls.push({ name: t.name, args: t.args, step: s.step_index });
      }
    }
  }
  const thinking = thinkingParts.join('\n').trim().slice(-6000);
  return { last, modelSteps, toolCalls, thinking };
}

function followUpText(text, allowTools) {
  if (allowTools) {
    return `【用户的新消息】\n${text}\n\n请直接处理这条消息。你可以使用工具（读写文件、运行命令等）完成任务；涉及删除、覆盖、系统修改或付款等动作先停下来说明。完成后用一两句话汇报结果。`;
  }
  return `【用户的新消息】\n${text}\n\n请继续保持之前的角色设定和工作协议，直接回答；需要用户决策时输出 <choices> 块。本消息不需要调用工具。`;
}

const convMutexes = new Map();
async function withConversationLock(conversationId, fn) {
  if (!conversationId) return fn();
  const prev = convMutexes.get(conversationId) || Promise.resolve();
  let release;
  const next = new Promise((r) => {
    release = r;
  });
  convMutexes.set(conversationId, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (convMutexes.get(conversationId) === next) {
      convMutexes.delete(conversationId);
    }
  }
}

async function runOnce({
  bot,
  conversationId: explicitConvId = null,
  isolate = false,
  model,
  prompt,
  followUp,
  title,
  timeoutMs,
  onUpdate,
  signal,
  allowTools,
  workdir,
  projectName
}) {
  // 严格对话隔离：绝不通过扫描目录去劫持用户在 Antigravity IDE 里正在使用的其他对话；
  // 若 isolate=true（如自动派活/并行任务）或无专属会话，一律新建独立 [GrokBot] 会话。
  const project = resolveProject(workdir || (bot && bot.workdir) || '', projectName || '');
  const projectId = project ? project.id : null;
  const agentEnv = projectId ? { ANTIGRAVITY_PROJECT_ID: projectId } : null;
  const candidateId = isolate ? null : explicitConvId || (bot && bot.conversationId) || null;
  let reuseId = candidateId && conversationExists(candidateId) ? candidateId : null;
  if (projectId && reuseId && !conversationInProject(reuseId, projectId)) reuseId = null;
  const reuse = Boolean(reuseId);
  let conversationId;
  let baseline = -1;
  let isNewConversation = false;

  if (reuse) {
    return withConversationLock(reuseId, async () => {
      conversationId = reuseId;
      const { steps } = readTranscript(conversationId);
      baseline = lastStepIndex(steps);
      const hasHistory = steps.length > 0;
      const sendArgs = hasHistory
        ? ['send-message', conversationId, followUpText(followUp || prompt, allowTools)]
        : ['send-message', '--as-user', `--model=${model}`, conversationId, prompt];
      const sent = await runAgentapi(sendArgs, 30000, agentEnv);
      if (sent && sent.error) {
        const err = new Error(sent.error);
        err.quota = looksLikeQuotaError(sent.error);
        err.model = model;
        throw err;
      }
      return await pollConversationResult({
        conversationId,
        projectId,
        baseline,
        isNewConversation: !hasHistory,
        model,
        timeoutMs,
        onUpdate,
        signal
      });
    });
  } else {
    const safeTitle = formatGrokbotTitle(title);
    try {
      const created = await createConversation({
        title: safeTitle,
        model,
        tags: ['grokbot'],
        prompt,
        workdir,
        projectName
      });
      conversationId = created.conversationId;
    } catch (createErr) {
      if (createErr && createErr.offline) throw createErr;
      const msg = String((createErr && createErr.message) || createErr || '');
      if (looksLikeQuotaError(msg)) {
        const err = new Error(msg);
        err.quota = true;
        err.model = model;
        throw err;
      }
      const created = await runAgentapi(
        ['new-conversation', `--model=${model}`, '--profile=scheduled', `--title=${safeTitle}`, prompt],
        30000,
        agentEnv
      );
      if (created && created.error) {
        const err = new Error(created.error);
        err.quota = looksLikeQuotaError(created.error);
        err.model = model;
        throw err;
      }
      conversationId =
        created && created.response && created.response.newConversation
          ? created.response.newConversation.conversationId
          : null;
    }
    if (!conversationId) {
      const err = new Error('Antigravity 没有返回会话 ID');
      err.model = model;
      throw err;
    }
    baseline = -1;
    isNewConversation = true;
    return await pollConversationResult({
      conversationId,
      projectId,
      baseline,
      isNewConversation,
      model,
      timeoutMs,
      onUpdate,
      signal
    });
  }
}

async function pollConversationResult({
  conversationId,
  projectId = null,
  baseline,
  isNewConversation,
  model,
  timeoutMs,
  onUpdate,
  signal
}) {

  const started = Date.now();
  let lastChange = Date.now();
  let lastContent = '';
  let lastThinking = '';
  let lastToolCount = 0;
  const logPath = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'Antigravity', 'logs', 'language_server.log')
    : null;
  let logOffset = logPath && fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
  let tick = 0;

  while (true) {
    if (signal && signal.aborted) {
      const err = new Error('已取消');
      err.cancelled = true;
      throw err;
    }
    tick += 1;
    // 仅每 4 次轮询查一次系统日志，减少同步 I/O 开销
    if (tick % 4 === 1 && logPath && fs.existsSync(logPath)) {
      const st = fs.statSync(logPath);
      if (st.size < logOffset) logOffset = 0;
      if (st.size > logOffset) {
        const len = Math.min(st.size - logOffset, 65536);
        const fd = fs.openSync(logPath, 'r');
        const buf = Buffer.alloc(len);
        try {
          fs.readSync(fd, buf, 0, len, st.size - len);
        } finally {
          fs.closeSync(fd);
        }
        logOffset = st.size;
        const chunk = buf.toString('utf8');
        if (/usage limit reached|ResourceExhausted|HTTP 429/i.test(chunk)) {
          const e = new Error(`模型 ${model} 额度已用完（Antigravity 429）`);
          e.quota = true;
          e.model = model;
          throw e;
        }
      }
    }
    const { steps, mtime } = readTranscript(conversationId);
    if (mtime > lastChange) lastChange = mtime;
    const newSteps = steps.filter((s) => (typeof s.step_index === 'number' ? s.step_index : 0) > baseline);
    const { last, toolCalls, thinking } = summarizeSteps(newSteps);
    const activeModel = last && last.model ? last.model : model;
    const lastToolName = toolCalls.length ? toolCalls[toolCalls.length - 1].name : '';
    const liveLine = lastToolName ? `调用 ${lastToolName}（共 ${toolCalls.length} 步）` : thinking && !lastContent ? '深度推理中…' : '';
    if ((last && last.content && last.content !== lastContent) || (thinking && thinking !== lastThinking)) {
      if (last && last.content) lastContent = last.content;
      if (thinking) lastThinking = thinking;
      if (onUpdate) {
        onUpdate({ content: lastContent, thinking: lastThinking, model: activeModel, conversationId, toolCount: toolCalls.length, liveLine });
      }
    }
    if (toolCalls.length !== lastToolCount) {
      lastToolCount = toolCalls.length;
      if (onUpdate) {
        onUpdate({ content: lastContent, thinking: lastThinking, model: activeModel, conversationId, toolCount: lastToolCount, liveLine });
      }
    }
    const err = extractError(newSteps);
    if (err) {
      const e = new Error(err.text);
      e.quota = err.quota;
      e.model = model;
      throw e;
    }
    const idle = Date.now() - lastChange;
    const done = last && /DONE/i.test(String(last.status || '')) && lastContent && idle > 350;
    if (done) {
      return {
        content: lastContent,
        thinking: lastThinking,
        conversationId,
        projectId,
        model: activeModel,
        toolCount: toolCalls.length,
        isNewConversation
      };
    }
    if (Number(timeoutMs) > 0 && Date.now() - started > Number(timeoutMs)) {
      const e = new Error(`模型 ${model} 超时`);
      e.timeout = true;
      e.model = model;
      throw e;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function runWithFallbackRaw({
  bot,
  conversationId = null,
  isolate = false,
  model: explicitModelOpt = '',
  prompt,
  followUp,
  title,
  models,
  allowTools,
  timeoutMs,
  onUpdate,
  onModelSwitch,
  signal,
  workdir,
  projectName
}) {
  const configured = (models && models.length ? models : store.settings().models).filter(Boolean);
  const botPreferred =
    (explicitModelOpt && String(explicitModelOpt).trim()) ||
    (bot && bot.model ? String(bot.model).trim() : '');
  const list = botPreferred
    ? [botPreferred]
    : configured.length
    ? configured
    : [
        bot && bot.effort === 'low'
          ? 'flash'
          : bot && bot.effort === 'medium'
          ? 'pro'
          : 'gemini-4-hydrogen-tiered-xhigh'
      ];
  let currentBot = bot;
  let lastError = null;
  for (let i = 0; i < list.length; i++) {
    const model = list[i];
    try {
      if (onModelSwitch) onModelSwitch({ model, index: i });
      return await runOnce({
        bot: currentBot,
        conversationId,
        isolate,
        model,
        prompt,
        followUp,
        title,
        allowTools,
        timeoutMs: timeoutMs !== undefined ? timeoutMs : store.settings().engineTimeoutMs,
        onUpdate,
        signal,
        workdir,
        projectName
      });
    } catch (e) {
      if (e.cancelled) throw e;
      // 402 / 额度不足 / quota 属于不可恢复错误：立即上抛，绝不切换下一个模型。
      if (e.billing || /402|insufficient balance|额度|quota/i.test(String((e && e.message) || ''))) throw e;
      lastError = e;
      if (i < list.length - 1) {
        currentBot = { ...(currentBot || {}), conversationId: null };
        if (onModelSwitch) {
          onModelSwitch({ model: list[i + 1], index: i + 1, previous: model, reason: e.message });
        }
        continue;
      }
      throw e;
    }
  }
  throw lastError || new Error('没有可用模型');
}

// 对外统一返回形状：{ status:'ok'|'error', text, error?, usage? }
// 模型回退与 429/额度检测仍由 runWithFallbackRaw 原样执行，这里只包出口。
async function runWithFallback(options) {
  if (isCliMode()) {
    return await agyCli.runWithFallback(options);
  }
  try {
    const result = await runWithFallbackRaw(options);
    return {
      status: 'ok',
      text: result.content || '',
      thinking: result.thinking || '',
      usage: result.usage,
      conversationId: result.conversationId,
      model: result.model,
      toolCount: result.toolCount,
      isNewConversation: result.isNewConversation,
      cancelled: false
    };
  } catch (e) {
    return {
      status: 'error',
      text: '',
      error: (e && e.message) || String(e),
      cancelled: !!(e && e.cancelled),
      quota: !!(e && e.quota),
      timeout: !!(e && e.timeout),
      model: e && e.model
    };
  }
}

async function fetchUsage() {
  if (isCliMode()) {
    return await agyCli.fetchUsage();
  }
  const hub = await findHubAsync({ forceRefresh: true });
  const res = await fetch(`http://127.0.0.1:${hub.httpPort}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-codeium-csrf-token': hub.csrfToken
    },
    body: '{}',
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const j = await res.json();
  const rawGroups = (j && (j.groups || (j.response && j.response.groups))) || [];
  return {
    ok: true,
    at: Date.now(),
    groups: rawGroups.map((g) => ({
      name: g.displayName || g.name || '默认分组',
      buckets: (g.buckets || []).map((b) => ({
        id: b.bucketId || '',
        label: b.displayName || b.bucketId || '模型',
        window: b.window || '',
        remaining: Number(b.remainingFraction ?? b.remaining ?? 0),
        reset: b.resetTime || '',
        desc: b.description || ''
      }))
    }))
  };
}

async function status() {
  if (isCliMode()) {
    return await agyCli.status();
  }
  try {
    ensureGrokbotProject();
    const hub = await findHubAsync();
    return {
      available: true,
      mode: 'desktop',
      httpPort: hub.httpPort,
      version: hub.lsVersion,
      detail: `已连接 :${hub.httpPort}`,
      agentapi: fs.existsSync(agentapiPath()) || fs.existsSync(languageServerPath())
    };
  } catch (e) {
    return { available: false, mode: 'desktop', error: e.message };
  }
}

module.exports = {
  isCliMode,
  runWithFallback,
  listModels: agyCli.listModels,
  status,
  fetchUsage,
  findHub,
  findHubAsync,
  looksLikeQuotaError,
  conversationExists,
  listProjects,
  ensureGrokbotProject,
  resolveProject,
  formatGrokbotTitle,
  createConversation,
  renameConversation,
  deleteConversation,
  conversationInProject,
  findProjectConversations
};

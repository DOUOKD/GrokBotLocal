const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const store = require('../store.cjs');

const { killChildTree, installNpmGlobalCli } = require('./cliInstall.cjs');

function claudeConfig() {
  const c = store.settings().claude || {};
  return {
    enabled: c.enabled !== false,
    mode: c.mode || 'cc-switch',
    path: c.path || '',
    baseUrl: c.baseUrl || process.env.ANTHROPIC_BASE_URL || '',
    authToken: c.authToken || process.env.ANTHROPIC_AUTH_TOKEN || '',
    model: c.model || '',
    effort: c.effort || 'high',
    workspace: c.workspace || path.join(store.userHome(), 'GrokBotLocal', 'claude-workspace'),
    // 原生直通：解禁 Claude Code 原生工具、流式输出、保留用户 CLAUDE.md 与插件生态
    nativeMode: c.nativeMode !== false
  };
}

function npmRoot() {
  return path.join(process.env.APPDATA || path.join(store.userHome(), 'AppData', 'Roaming'), 'npm');
}

function cliPath() {
  const home = store.userHome();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const candidates = [
    claudeConfig().path,
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(localAppData, 'Programs', 'claude', 'claude.exe'),
    path.join(npmRoot(), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(npmRoot(), 'node_modules', '@anthropic-ai', 'claude-code', 'cli-wrapper.cjs'),
    path.join(npmRoot(), 'claude.cmd'),
    'D:\\ClaudeCLI\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const bin of ['claude.exe', 'claude.cmd']) {
      const full = path.join(dir.trim().replace(/^"|"$/g, ''), bin);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function findCcSwitchExe() {
  const home = store.userHome();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const candidates = [
    'D:\\CC switch\\cc-switch.exe',
    'D:\\CC Switch\\cc-switch.exe',
    path.join(localAppData, 'com.ccswitch.desktop', 'cc-switch.exe'),
    path.join(localAppData, 'Programs', 'CC Switch', 'cc-switch.exe'),
    'C:\\Program Files\\CC Switch\\cc-switch.exe'
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function readClaudeDotSettings() {
  try {
    const file = path.join(store.userHome(), '.claude', 'settings.json');
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function checkPortOpen(host, port, timeoutMs = 220) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch (e) {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

function parseLocalProxyTarget(baseUrl) {
  const m = /^https?:\/\/(127\.0\.0\.1|localhost):(\d+)/i.exec(String(baseUrl || '').trim());
  if (!m) return null;
  return { host: m[1], port: Number(m[2]) };
}

async function inspectCcSwitch() {
  const dot = readClaudeDotSettings();
  const env = (dot && dot.env) || {};
  const dotBaseUrl = env.ANTHROPIC_BASE_URL || '';
  const dotToken = env.ANTHROPIC_AUTH_TOKEN || '';
  const proxyManaged = dotToken === 'PROXY_MANAGED' || Boolean(parseLocalProxyTarget(dotBaseUrl));
  const proxyTarget = parseLocalProxyTarget(dotBaseUrl) || { host: '127.0.0.1', port: 15721 };
  const proxyListening = await checkPortOpen(proxyTarget.host, proxyTarget.port);

  const mappedModel =
    env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME ||
    env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME ||
    env.ANTHROPIC_MODEL ||
    '';
  const routeDesc =
    env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION ||
    env.ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION ||
    mappedModel ||
    '';

  const exe = findCcSwitchExe();
  return {
    installed: Boolean(exe || fs.existsSync(path.join(store.userHome(), '.cc-switch'))),
    exePath: exe,
    dotBaseUrl,
    hasDotConfig: Boolean(dotBaseUrl || dotToken),
    proxyManaged,
    proxyListening,
    proxyAddress: `${proxyTarget.host}:${proxyTarget.port}`,
    mappedModel,
    routeDesc
  };
}

async function ensureCcSwitchProxyReady(ccInfo) {
  if (!ccInfo.proxyManaged || ccInfo.proxyListening) return true;
  // ~/.claude/settings.json 仍处于 PROXY_MANAGED（上次 CC Switch 未 detach 退出），自动拉起 CC Switch 恢复代理端口
  if (ccInfo.exePath && fs.existsSync(ccInfo.exePath)) {
    try {
      const child = spawn(ccInfo.exePath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
      const target = parseLocalProxyTarget(ccInfo.dotBaseUrl) || { host: '127.0.0.1', port: 15721 };
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 300));
        if (await checkPortOpen(target.host, target.port)) return true;
      }
    } catch (e) {}
  }
  return false;
}

function available() {
  return !!cliPath();
}

// ---- 原生直通：安全护栏与流式解析 ----

function buildDisabledPluginsMap() {
  const out = { 'claude-mem@thedotmack': false };
  try {
    const dotFile = path.join(store.userHome(), '.claude', 'settings.json');
    if (fs.existsSync(dotFile)) {
      const parsed = JSON.parse(fs.readFileSync(dotFile, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && parsed.enabledPlugins && typeof parsed.enabledPlugins === 'object') {
        for (const k of Object.keys(parsed.enabledPlugins)) {
          out[k] = false;
        }
      }
    }
  } catch (e) {}
  return out;
}

function guardSettingsFile() {
  const cfg = claudeConfig();
  const dir = cfg.workspace;
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {}
  const dataDir = path.join(process.env.APPDATA || path.join(store.userHome(), 'AppData', 'Roaming'), 'grokbot-local');
  const dataDirFwd = dataDir.replace(/\\/g, '/');
  const deny = [
    // 应用自己的数据文件：任何写入/编辑都禁止，避免主 Bot 改坏对话记录
    `Write(${dataDir}\\**)`,
    `Edit(${dataDir}\\**)`,
    `Write(${dataDirFwd}/**)`,
    `Edit(${dataDirFwd}/**)`,
    // 破坏性系统命令
    'Bash(diskpart:*)',
    'Bash(format:*)',
    'Bash(diskpart.exe:*)',
    'Bash(bcdedit:*)',
    'Bash(vssadmin:*)',
    'Bash(cipher /w:*)',
    'Bash(shutdown:*)',
    'Bash(rd /s:*)',
    'Bash(rmdir /s:*)',
    'Bash(del /s:*)',
    'Bash(reg delete:*)',
    'Bash(Remove-Item * -Recurse:*)',
    'Bash(rm -rf /:*)',
    'Bash(rm -rf ~:*)',
    'Bash(mkfs:*)'
  ];
  const file = path.join(dir, '.grokbot-guard.json');
  const payload = {
    // 仅对 GrokBot Local 子进程生效：隔离全局 claude-mem 等重型生命周期钩子并禁用 CLI 按目录自动记忆，防止同目录多项目串线
    disableAllHooks: true,
    autoMemoryEnabled: false,
    enabledPlugins: buildDisabledPluginsMap(),
    permissions: { deny }
  };
  try {
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    return { file, deny };
  } catch (e) {
    return { file: null, deny };
  }
}

function clip(text, n = 72) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function toolLiveLine(name, input) {
  const i = input || {};
  switch (name) {
    case 'Read':
      return `读取 ${clip(i.file_path, 60)}`;
    case 'Write':
      return `写入 ${clip(i.file_path, 60)}`;
    case 'Edit':
      return `修改 ${clip(i.file_path, 60)}`;
    case 'Glob':
      return `查找文件 ${clip(i.pattern, 50)}`;
    case 'Grep':
      return `搜索 ${clip(i.pattern, 50)}`;
    case 'Bash':
      return `执行 ${clip(i.command, 90)}`;
    case 'WebFetch':
      return `抓取 ${clip(i.url, 60)}`;
    case 'WebSearch':
      return `搜索网页 ${clip(i.query, 50)}`;
    case 'Task':
    case 'Agent':
      return `子代理(${i.subagent_type || 'helper'}): ${clip(i.description || i.prompt, 70)}`;
    default:
      return name || '工具';
  }
}

const MAX_SEGMENTS = 80;
const MAX_SEG_THINKING_CHARS = 4000;
const MAX_SEG_TEXT_CHARS = 16000;

function cloneSegments(segs) {
  if (!Array.isArray(segs) || !segs.length) return [];
  return segs.map((s) => ({ ...s }));
}

function finalizeSegments(segs, now = Date.now()) {
  if (!Array.isArray(segs) || !segs.length) return [];
  return segs.slice(-MAX_SEGMENTS).map((s) => {
    if (s.done && s.endedAt) return { ...s };
    return { ...s, done: true, endedAt: s.endedAt || now };
  });
}

function makeStreamParser({ onDelta, onTool, onThinking, onSegments, onResult }) {
  let buffer = '';
  let text = '';
  let thinkingText = '';
  let sawAnyDelta = false;
  let thinkingActive = false;
  let segSeq = 0;
  let segments = [];
  let seenToolIds = new Set();
  let toolIdToSeg = new Map();
  let blockHasThinkingDelta = new Set();
  let blockHasTextDelta = new Set();
  let lastSegKind = '';
  let activeThinkingSeg = null;
  let activeTextSeg = null;
  let assistantThinkingSeen = false;

  const nextSegId = (prefix) => `${prefix}-${++segSeq}`;

  const closeActiveThinking = (now) => {
    if (activeThinkingSeg && !activeThinkingSeg.done) {
      if (!String(activeThinkingSeg.text || '').trim()) {
        const idx = segments.indexOf(activeThinkingSeg);
        if (idx >= 0) segments.splice(idx, 1);
      } else {
        activeThinkingSeg.done = true;
        activeThinkingSeg.endedAt = now;
      }
    }
    activeThinkingSeg = null;
    thinkingActive = false;
  };

  const closeActiveText = (now) => {
    if (activeTextSeg && !activeTextSeg.done) {
      activeTextSeg.done = true;
      activeTextSeg.endedAt = now;
    }
    activeTextSeg = null;
  };

  const trimSegments = () => {
    if (segments.length <= MAX_SEGMENTS) return;
    // 优先丢弃最早的工具/思考段，确保最新进度和当前活跃段完整
    while (segments.length > MAX_SEGMENTS) {
      const oldest = segments[0];
      if (oldest === activeThinkingSeg || oldest === activeTextSeg) break;
      segments.shift();
      if (oldest && oldest.toolId) toolIdToSeg.delete(oldest.toolId);
    }
  };

  const emitSegs = () => {
    if (onSegments) onSegments(cloneSegments(segments));
  };

  const ensureThinkingSeg = (now, forceNew = false) => {
    if (!forceNew && activeThinkingSeg && !activeThinkingSeg.done && lastSegKind === 'thinking') {
      return activeThinkingSeg;
    }
    closeActiveText(now);
    closeActiveThinking(now);
    const seg = {
      id: nextSegId('th'),
      kind: 'thinking',
      text: '',
      startedAt: now,
      done: false
    };
    segments.push(seg);
    trimSegments();
    activeThinkingSeg = seg;
    lastSegKind = 'thinking';
    return seg;
  };

  const ensureTextSeg = (now) => {
    if (activeTextSeg && !activeTextSeg.done && lastSegKind === 'text') {
      return activeTextSeg;
    }
    closeActiveThinking(now);
    const seg = {
      id: nextSegId('tx'),
      kind: 'text',
      text: '',
      startedAt: now,
      done: false
    };
    segments.push(seg);
    trimSegments();
    activeTextSeg = seg;
    lastSegKind = 'text';
    return seg;
  };

  const appendText = (chunk, now) => {
    if (!chunk) return;
    const needSep = lastSegKind && lastSegKind !== 'text' && text && !/\n\n$/.test(text);
    if (needSep) text += '\n\n';
    text += chunk;
    const seg = ensureTextSeg(now);
    seg.text = (seg.text || '') + chunk;
    if (seg.text.length > MAX_SEG_TEXT_CHARS) {
      seg.text = seg.text.slice(-MAX_SEG_TEXT_CHARS);
    }
    emitSegs();
    onDelta && onDelta(text, 'typing');
  };

  const appendThinking = (chunk, now, forceNew = false) => {
    const entered = forceNew || !thinkingActive;
    thinkingActive = true;
    const seg = ensureThinkingSeg(now, forceNew && Boolean(activeThinkingSeg && activeThinkingSeg.text));
    if (chunk) {
      thinkingText += chunk;
      if (thinkingText.length > 6000) thinkingText = thinkingText.slice(-6000);
      seg.text = (seg.text || '') + chunk;
      if (seg.text.length > MAX_SEG_THINKING_CHARS) {
        seg.text = seg.text.slice(-MAX_SEG_THINKING_CHARS);
      }
    }
    emitSegs();
    onThinking && onThinking(thinkingText, entered);
  };

  const recordTool = (name, input, toolId, now) => {
    const safeName = name || '工具';
    const summary = toolLiveLine(safeName, input || {});
    if (toolId && seenToolIds.has(toolId)) {
      const existing = toolIdToSeg.get(toolId);
      if (existing) {
        const hasMoreInput = input && Object.keys(input).length > 0;
        if (hasMoreInput || existing.summary !== summary || existing.name !== safeName) {
          existing.name = safeName;
          existing.summary = summary;
          emitSegs();
          onTool && onTool(safeName, input || {}, { toolId, deduped: true });
        }
      }
      return;
    }
    if (toolId) seenToolIds.add(toolId);
    closeActiveThinking(now);
    closeActiveText(now);
    const seg = {
      id: nextSegId('tl'),
      kind: 'tool',
      name: safeName,
      summary,
      ...(toolId ? { toolId } : {}),
      startedAt: now,
      endedAt: now,
      done: true
    };
    segments.push(seg);
    trimSegments();
    if (toolId) toolIdToSeg.set(toolId, seg);
    lastSegKind = 'tool';
    emitSegs();
    onTool && onTool(safeName, input || {}, { toolId, deduped: false });
  };

  const handle = (line) => {
    if (!line) return;
    let d;
    try {
      d = JSON.parse(line);
    } catch (e) {
      return;
    }
    const now = Date.now();
    if (d.type === 'result') {
      closeActiveThinking(now);
      closeActiveText(now);
      emitSegs();
      onResult && onResult(d);
      return;
    }
    if (d.type === 'stream_event' && d.event) {
      const ev = d.event;
      if (ev.type === 'message_start') {
        blockHasThinkingDelta.clear();
        blockHasTextDelta.clear();
        return;
      }
      if (ev.type === 'content_block_start' && ev.content_block) {
        const cb = ev.content_block;
        if (cb.type === 'thinking') {
          appendThinking('', now, true);
        } else if (cb.type === 'tool_use') {
          recordTool(cb.name, cb.input || {}, cb.id || '', now);
        }
        return;
      }
      if (ev.type === 'content_block_stop') {
        const idx = ev.index;
        if (blockHasThinkingDelta.has(idx)) {
          closeActiveThinking(now);
          emitSegs();
        }
        return;
      }
      if (ev.type === 'content_block_delta' && ev.delta) {
        const idx = ev.index;
        if (ev.delta.type === 'text_delta' && ev.delta.text) {
          sawAnyDelta = true;
          blockHasTextDelta.add(idx);
          appendText(ev.delta.text, now);
        } else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) {
          blockHasThinkingDelta.add(idx);
          assistantThinkingSeen = true;
          appendThinking(ev.delta.thinking, now, false);
        }
      }
      return;
    }
    if (d.type === 'assistant' && d.message && Array.isArray(d.message.content)) {
      const sawDeltaThisMsg = blockHasThinkingDelta.size > 0 || blockHasTextDelta.size > 0;
      for (const block of d.message.content) {
        if (block.type === 'thinking' && block.thinking) {
          // 如果本消息已通过 thinking_delta 流式接收过，不重复拼接
          if (!sawDeltaThisMsg && blockHasThinkingDelta.size === 0 && !assistantThinkingSeen) {
            appendThinking(block.thinking, now, true);
            closeActiveThinking(now);
            emitSegs();
          }
        } else if (block.type === 'tool_use') {
          recordTool(block.name, block.input || {}, block.id || '', now);
        } else if (block.type === 'text' && block.text) {
          if (!sawAnyDelta && blockHasTextDelta.size === 0) {
            appendText(block.text, now);
          }
        }
      }
      // 每条 assistant 快照结束时清零本消息块级标记，为下一轮消息准备
      blockHasThinkingDelta.clear();
      blockHasTextDelta.clear();
      assistantThinkingSeen = false;
    }
  };

  return {
    push(chunk) {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        handle(line);
      }
      // 部分行可能没有换行符，但 stream-json 每行都是完整 JSON；超长缓冲兜底解析
      if (buffer.length > 8 * 1024 * 1024) buffer = '';
    },
    flush() {
      if (buffer.trim()) handle(buffer.trim());
      buffer = '';
    },
    finalize(now = Date.now()) {
      closeActiveThinking(now);
      closeActiveText(now);
      segments = finalizeSegments(segments, now);
      return cloneSegments(segments);
    },
    reset() {
      text = '';
      thinkingText = '';
      sawAnyDelta = false;
      thinkingActive = false;
      segSeq = 0;
      segments = [];
      seenToolIds = new Set();
      toolIdToSeg = new Map();
      blockHasThinkingDelta = new Set();
      blockHasTextDelta = new Set();
      lastSegKind = '';
      activeThinkingSeg = null;
      activeTextSeg = null;
      assistantThinkingSeen = false;
    },
    get text() {
      return text;
    },
    get segments() {
      return cloneSegments(segments);
    }
  };
}

// ---- 常驻暖进程池（--input-format stream-json）：砍掉每轮冷启动 2~3s 耗时 ----
const WARM_MAX = 4;
const WARM_IDLE_TTL_MS = 300_000;
const warmPool = new Map(); // scopeKey -> entry

function destroyWarmEntry(entry) {
  if (!entry) return;
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  entry.alive = false;
  if (warmPool.get(entry.scopeKey) === entry) {
    warmPool.delete(entry.scopeKey);
  }
  try {
    if (entry.child && entry.child.exitCode === null) killChildTree(entry.child);
  } catch (e) {}
}

function closeWarmSessions() {
  for (const entry of Array.from(warmPool.values())) {
    destroyWarmEntry(entry);
  }
}

function evictWarmIfFull() {
  if (warmPool.size < WARM_MAX) return;
  let oldest = null;
  for (const entry of warmPool.values()) {
    if (entry.active) continue;
    if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) oldest = entry;
  }
  if (oldest) destroyWarmEntry(oldest);
}

function runOnceWarm({
  scopeKey,
  warmKey,
  cmd,
  baseArgs,
  workdir,
  env,
  prompt,
  timeoutMs,
  onUpdate,
  signal,
  displayModel,
  explicitModel,
  useCcSwitch,
  ccInfo,
  cfg,
  bot
}) {
  return new Promise((resolve, reject) => {
    let entry = warmPool.get(scopeKey);
    const wantsFreshSession = Boolean(bot && !bot.claudeSessionId && entry && entry.turnsDone > 0);
    if (entry && (!entry.alive || entry.warmKey !== warmKey || wantsFreshSession || (bot && bot.claudeSessionId && entry.sessionId && entry.sessionId !== bot.claudeSessionId))) {
      destroyWarmEntry(entry);
      entry = null;
    }
    if (entry && entry.active) {
      const busyErr = new Error('WARM_BUSY');
      busyErr.warmFallback = true;
      reject(busyErr);
      return;
    }

    if (!entry) {
      evictWarmIfFull();
      const isShell = /\.(cmd|bat)$/i.test(cmd);
      const child = spawn(cmd, baseArgs, {
        cwd: workdir,
        env,
        shell: isShell,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      entry = {
        scopeKey,
        warmKey,
        child,
        alive: true,
        sessionId: (bot && bot.claudeSessionId) || null,
        lastUsedAt: Date.now(),
        idleTimer: null,
        stderrBuf: '',
        active: null,
        turnsDone: 0
      };
      entry.parser = makeStreamParser({
        onDelta: (text) => {
          const a = entry.active;
          if (!a) return;
          a.textAcc = text;
          a.liveLine = '';
          a.emitUpdate(false);
        },
        onTool: (name, input, meta) => {
          const a = entry.active;
          if (!a) return;
          if (!meta || !meta.deduped) a.toolCount += 1;
          a.liveLine = toolLiveLine(name, input);
          a.emitUpdate(true);
        },
        onThinking: (t, entered) => {
          const a = entry.active;
          if (!a) return;
          if (typeof t === 'string') a.thinkingAcc = t;
          if (entered || (!a.textAcc && !a.liveLine)) {
            a.liveLine = '思考中…';
          }
          a.emitUpdate(Boolean(entered));
        },
        onSegments: (segs) => {
          const a = entry.active;
          if (!a) return;
          a.segmentsAcc = segs;
        },
        onResult: (d) => {
          const a = entry.active;
          if (!a) return;
          a.finishResult(d);
        }
      });
      child.stdout.on('data', (d) => {
        if (!entry.alive) return;
        entry.parser.push(d.toString());
      });
      child.stderr.on('data', (d) => {
        entry.stderrBuf += d.toString();
        if (entry.stderrBuf.length > 65536) entry.stderrBuf = entry.stderrBuf.slice(-65536);
      });
      child.on('error', (e) => {
        const a = entry.active;
        destroyWarmEntry(entry);
        if (a) a.fail(e, true);
      });
      child.on('close', () => {
        const a = entry.active;
        const stderrSnap = entry.stderrBuf;
        destroyWarmEntry(entry);
        if (a) {
          if (a.abortedByUser) {
            const e = new Error('已停止');
            e.cancelled = true;
            a.fail(e, false);
          } else if (a.timedOut) {
            a.handleTimeout();
          } else {
            const e = new Error(stderrSnap.trim() || 'Claude 常驻进程已退出');
            a.fail(e, entry.turnsDone === 0 && !a.textAcc);
          }
        }
      });
      warmPool.set(scopeKey, entry);
    }

    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    entry.lastUsedAt = Date.now();
    entry.stderrBuf = '';
    entry.parser.reset();

    const activeState = {
      textAcc: '',
      thinkingAcc: '',
      segmentsAcc: [],
      liveLine: '',
      toolCount: 0,
      lastEmit: 0,
      pendingEmit: null,
      settled: false,
      abortedByUser: false,
      timedOut: false,
      timer: null,
      cleanup() {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (this.pendingEmit) { clearTimeout(this.pendingEmit); this.pendingEmit = null; }
        if (signal) signal.removeEventListener('abort', onAbort);
        if (entry.active === this) entry.active = null;
      },
      scheduleIdle() {
        entry.lastUsedAt = Date.now();
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        entry.idleTimer = setTimeout(() => destroyWarmEntry(entry), WARM_IDLE_TTL_MS);
        if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
      },
      emitUpdate(force) {
        if (!onUpdate || this.settled) return;
        const now = Date.now();
        if (!force && now - this.lastEmit < 120) {
          if (!this.pendingEmit) {
            this.pendingEmit = setTimeout(() => {
              this.pendingEmit = null;
              if (this.settled) return;
              this.lastEmit = Date.now();
              onUpdate({
                content: this.textAcc,
                thinking: this.thinkingAcc,
                segments: cloneSegments(this.segmentsAcc),
                model: displayModel(),
                toolCount: this.toolCount,
                liveLine: this.liveLine,
                phase: 'working'
              });
            }, 130);
          }
          return;
        }
        this.lastEmit = now;
        onUpdate({
          content: this.textAcc,
          thinking: this.thinkingAcc,
          segments: cloneSegments(this.segmentsAcc),
          model: displayModel(),
          toolCount: this.toolCount,
          liveLine: this.liveLine,
          phase: 'working'
        });
      },
      handleTimeout() {
        if (this.settled) return;
        this.settled = true;
        this.cleanup();
        const sec = Math.round(effectiveTimeoutMs / 1000);
        const finalSegs = entry.parser ? entry.parser.finalize() : finalizeSegments(this.segmentsAcc);
        destroyWarmEntry(entry);
        if (this.textAcc && this.textAcc.trim().length >= 20) {
          resolve({
            content: `${this.textAcc.trim()}\n\n*（执行达到 ${sec} 秒单次时限已自动收口，以上为已生成内容）*`,
            thinking: this.thinkingAcc,
            segments: finalSegs,
            sessionId: entry.sessionId,
            model: displayModel(),
            toolCount: this.toolCount
          });
          return;
        }
        const e = new Error(`执行超过单次时限（${sec} 秒，已调用 ${this.toolCount} 次工具），请缩小排查范围或拆分任务`);
        e.timeout = true;
        reject(e);
      },
      finishResult(data) {
        if (this.settled) return;
        this.settled = true;
        this.cleanup();
        if (data && data.session_id) entry.sessionId = data.session_id;
        entry.turnsDone += 1;
        if (data && data.is_error) {
          const message = data.result || data.api_error || 'Claude 调用失败';
          const e = new Error(message);
          if (/session|conversation.*not found|No conversation/i.test(message)) {
            e.sessionLost = true;
            destroyWarmEntry(entry);
          } else if (/\b402\b.*(?:balance|payment|billing|insufficient)|(?:API\s*Error|HTTP)\s*[:：]?\s*402\b|insufficient\s*balance/i.test(message)) {
            e.billing = true;
            this.scheduleIdle();
          } else {
            this.scheduleIdle();
          }
          reject(e);
          return;
        }
        this.scheduleIdle();
        const cliReportedModel = (data && data.modelUsage && Object.keys(data.modelUsage)[0]) || '';
        const modelName =
          explicitModel ||
          (useCcSwitch && ccInfo && ccInfo.mappedModel ? ccInfo.mappedModel : '') ||
          cliReportedModel ||
          cfg.model ||
          'claude';
        const finalSegs = entry.parser ? entry.parser.finalize() : finalizeSegments(this.segmentsAcc);
        const rawResText = (data && data.result) || '';
        const mergedContent =
          this.textAcc && rawResText && this.textAcc.length > rawResText.length && this.textAcc.trim().endsWith(rawResText.trim())
            ? this.textAcc
            : rawResText || this.textAcc || '';
        resolve({
          content: mergedContent,
          thinking: this.thinkingAcc,
          segments: finalSegs,
          sessionId: (data && data.session_id) || entry.sessionId,
          model: modelName,
          usage: data && data.usage,
          toolCount: this.toolCount
        });
      },
      fail(err, allowFallback) {
        if (this.settled) return;
        this.settled = true;
        this.cleanup();
        if (allowFallback) err.warmFallback = true;
        reject(err);
      }
    };

    const effectiveTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
    activeState.timer =
      effectiveTimeoutMs > 0
        ? setTimeout(() => {
            activeState.timedOut = true;
            destroyWarmEntry(entry);
          }, effectiveTimeoutMs)
        : null;
    const onAbort = () => {
      activeState.abortedByUser = true;
      destroyWarmEntry(entry);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    entry.active = activeState;
    if (onUpdate) onUpdate({ content: '', model: displayModel(), phase: 'thinking' });

    try {
      const payload = JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n';
      entry.child.stdin.write(payload);
    } catch (writeErr) {
      destroyWarmEntry(entry);
      activeState.fail(writeErr, true);
    }
  });
}


async function runOnce({ bot, systemPrompt, prompt, timeoutMs, onUpdate, signal, readOnly = false, provider = null, noSessionPersistence = false }) {
  const cfg = claudeConfig();
  if (!cfg.enabled) {
    throw new Error('Claude 引擎已关闭');
  }
  const cli = cliPath();
  if (!cli) {
    throw new Error('找不到 Claude Code CLI，请先安装 @anthropic-ai/claude-code');
  }
  const gateway = require('../gateway.cjs');
  const providersMod = require('../providers.cjs');
  const gwStatus = gateway.status();
  const gwActiveId = gwStatus.activeProviders && gwStatus.activeProviders.claude;
  const gwMode = (gwStatus.modes && gwStatus.modes.claude) || 'route';
  const gwActiveProvider = !provider && gwActiveId ? providersMod.withSecret(providersMod.getProvider(gwActiveId)) : null;

  const useCcSwitch = !provider && !gwActiveProvider && cfg.mode !== 'custom';
  const ccInfo = useCcSwitch ? await inspectCcSwitch() : null;
  if (useCcSwitch && ccInfo) {
    await ensureCcSwitchProxyReady(ccInfo);
  }

  return new Promise((resolve, reject) => {
    const native = cfg.nativeMode !== false;
    let workdir;
    if (bot && bot.workdir && fs.existsSync(bot.workdir)) {
      workdir = bot.workdir;
    } else {
      const scopeKey = String((bot && (bot.threadId || bot.id)) || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
      workdir = path.join(cfg.workspace, 'threads', scopeKey);
    }
    fs.mkdirSync(workdir, { recursive: true });
    const guard = guardSettingsFile();
    const rawEffort = String((bot && bot.effort) || cfg.effort || 'high').toLowerCase();
    const claudeEffort = rawEffort === 'xhigh' ? 'high' : /^(low|medium|high|max)$/.test(rawEffort) ? rawEffort : 'high';
    const common = native
      ? [
          '-p',
          prompt,
          '--output-format',
          'stream-json',
          '--verbose',
          '--include-partial-messages',
          '--append-system-prompt',
          systemPrompt,
          '--effort',
          claudeEffort,
          '--permission-mode',
          'bypassPermissions',
          '--strict-mcp-config',
          '--no-chrome',
          '--system-prompt-snapshot',
          'on'
        ]
      : [
          '-p',
          prompt,
          '--output-format',
          'json',
          '--exclude-dynamic-system-prompt-sections',
          '--system-prompt',
          systemPrompt,
          '--strict-mcp-config',
          '--no-chrome',
          '--disallowedTools',
          'Bash',
          'Edit',
          'Write',
          'Read',
          'Glob',
          'Grep',
          'WebFetch',
          'WebSearch',
          'Task',
          'NotebookEdit'
        ];
    if (guard && guard.file) common.push('--settings', guard.file);
    if (native) {
      const denyList = [...((guard && guard.deny) || [])];
      if (readOnly) {
        denyList.push('Write', 'Edit', 'NotebookEdit');
      }
      if (denyList.length) common.push('--disallowedTools', ...denyList);
    }
    if (bot && bot.claudeSessionId) common.push('--resume', bot.claudeSessionId);
    else if (noSessionPersistence) common.push('--no-session-persistence');
    // 优先使用 Bot/线程/群聊解析出的显式模型；其次用供应商模型；CC Switch 默认模式交给代理控制
    const explicitModel = bot && bot.model ? String(bot.model).trim() : '';
    if (explicitModel) {
      common.push('--model', explicitModel);
    } else if (provider && provider.model) {
      common.push('--model', provider.model);
    } else if (!useCcSwitch && cfg.model) {
      common.push('--model', cfg.model);
    }
    const isCjs = cli.toLowerCase().endsWith('.cjs');
    const cmd = isCjs ? 'node' : cli;
    const args = isCjs ? [cli, ...common] : common;

    const env = { ...process.env };
    if (provider) {
      if (provider.viaGateway && gwStatus.running && gwStatus.url) {
        // 全局统一 OpenAI 协议等经由内置网关互转为 Anthropic /v1/messages
        env.ANTHROPIC_BASE_URL = gwStatus.url;
        env.ANTHROPIC_AUTH_TOKEN = `GB_PROV:${provider.providerId}`;
      } else {
        // 显式绑定的供应商：直接注入其地址与密钥，绕开 CC Switch 接管
        if (provider.baseUrl) env.ANTHROPIC_BASE_URL = provider.baseUrl;
        if (provider.authToken) env.ANTHROPIC_AUTH_TOKEN = provider.authToken;
      }
      if (explicitModel && !/^(sonnet|opus|haiku)$/i.test(explicitModel)) {
        env.ANTHROPIC_MODEL = explicitModel;
      } else if (!explicitModel && provider.model) {
        env.ANTHROPIC_MODEL = provider.model;
      }
      if (provider.modelMap) {
        if (provider.modelMap.sonnet) env.ANTHROPIC_DEFAULT_SONNET_MODEL = provider.modelMap.sonnet;
        if (provider.modelMap.opus) env.ANTHROPIC_DEFAULT_OPUS_MODEL = provider.modelMap.opus;
        if (provider.modelMap.haiku) env.ANTHROPIC_DEFAULT_HAIKU_MODEL = provider.modelMap.haiku;
      }
      if (provider.env && typeof provider.env === 'object') Object.assign(env, provider.env);
    } else if (gwActiveProvider) {
      // GrokBot 内置网关接管：路由/聚合模式走本地网关，直连模式直接注入激活供应商
      if ((gwMode === 'route' || gwMode === 'aggregate') && gwStatus.running && gwStatus.url) {
        env.ANTHROPIC_BASE_URL = gwStatus.url;
        env.ANTHROPIC_AUTH_TOKEN = 'GROKBOT_GATEWAY';
        if (explicitModel && !/^(sonnet|opus|haiku)$/i.test(explicitModel)) {
          env.ANTHROPIC_MODEL = explicitModel;
        } else if (!explicitModel && gwActiveProvider.model) {
          env.ANTHROPIC_MODEL = gwActiveProvider.model;
        }
      } else {
        if (gwActiveProvider.baseUrl) env.ANTHROPIC_BASE_URL = gwActiveProvider.baseUrl;
        if (gwActiveProvider.apiKey) env.ANTHROPIC_AUTH_TOKEN = gwActiveProvider.apiKey;
        if (explicitModel && !/^(sonnet|opus|haiku)$/i.test(explicitModel)) {
          env.ANTHROPIC_MODEL = explicitModel;
        } else if (!explicitModel && gwActiveProvider.model) {
          env.ANTHROPIC_MODEL = gwActiveProvider.model;
        }
      }
    } else if (useCcSwitch && (ccInfo?.hasDotConfig || !cfg.authToken)) {
      // CC Switch 接管或本机官方 Claude Code OAuth 登录：不注入默认 DeepSeek baseUrl，保留原生认证与 ~/.claude/settings.json
      delete env.ANTHROPIC_BASE_URL;
      delete env.ANTHROPIC_AUTH_TOKEN;
      delete env.ANTHROPIC_API_KEY;
      if (explicitModel && !/^(sonnet|opus|haiku)$/i.test(explicitModel)) {
        env.ANTHROPIC_MODEL = explicitModel;
      } else {
        delete env.ANTHROPIC_MODEL;
      }
    } else {
      if (cfg.baseUrl) env.ANTHROPIC_BASE_URL = cfg.baseUrl;
      if (cfg.authToken) env.ANTHROPIC_AUTH_TOKEN = cfg.authToken;
      if (explicitModel) env.ANTHROPIC_MODEL = explicitModel;
      if (cfg.baseUrl && !/deepseek|localhost|127\.0\.0\.1/i.test(cfg.baseUrl)) {
        env.HTTPS_PROXY = env.HTTPS_PROXY || 'http://127.0.0.1:7890';
        env.HTTP_PROXY = env.HTTP_PROXY || 'http://127.0.0.1:7890';
      }
    }

    const isShell = /\.(cmd|bat)$/i.test(cmd);
    const displayModel = () =>
      explicitModel
        ? explicitModel
        : provider && provider.model
        ? provider.model
        : useCcSwitch && ccInfo && ccInfo.mappedModel
        ? ccInfo.mappedModel
        : cfg.model || 'claude';

    const runOnceCold = () => new Promise((coldResolve, coldReject) => {
    const child = spawn(cmd, args, {
      cwd: workdir,
      env,
      shell: isShell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    let abortedByUser = false;
    let timedOut = false;
    let streamResult = null;
    let textAcc = '';
    let thinkingAcc = '';
    let segmentsAcc = [];
    let liveLine = '';
    let toolCount = 0;
    let lastEmit = 0;
    let pendingEmit = null;
    const emitUpdate = (force) => {
      if (!onUpdate) return;
      const now = Date.now();
      if (!force && now - lastEmit < 120) {
        if (!pendingEmit) {
          pendingEmit = setTimeout(() => {
            pendingEmit = null;
            lastEmit = Date.now();
            onUpdate({
              content: textAcc,
              thinking: thinkingAcc,
              segments: cloneSegments(segmentsAcc),
              model: displayModel(),
              toolCount,
              liveLine,
              phase: 'working'
            });
          }, 130);
        }
        return;
      }
      lastEmit = now;
      onUpdate({
        content: textAcc,
        thinking: thinkingAcc,
        segments: cloneSegments(segmentsAcc),
        model: displayModel(),
        toolCount,
        liveLine,
        phase: 'working'
      });
    };
    const parser = native
      ? makeStreamParser({
          onDelta: (text) => {
            textAcc = text;
            liveLine = '';
            emitUpdate(false);
          },
          onTool: (name, input, meta) => {
            if (!meta || !meta.deduped) toolCount += 1;
            liveLine = toolLiveLine(name, input);
            emitUpdate(true);
          },
          onThinking: (t, entered) => {
            if (typeof t === 'string') thinkingAcc = t;
            if (entered || (!textAcc && !liveLine)) {
              liveLine = '思考中…';
            }
            emitUpdate(Boolean(entered));
          },
          onSegments: (segs) => {
            segmentsAcc = segs;
          },
          onResult: (d) => {
            streamResult = d;
          }
        })
      : null;
    let settled = false;
    const effectiveTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
    const timer =
      effectiveTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killChildTree(child);
          }, effectiveTimeoutMs)
        : null;
    const onAbort = () => {
      abortedByUser = true;
      killChildTree(child);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (onUpdate) onUpdate({ content: '', model: 'claude', phase: 'thinking' });

    child.stdout.on('data', (d) => {
      const chunk = d.toString();
      if (parser) parser.push(chunk);
      else {
        out += chunk;
        if (out.length > 512000) out = out.slice(-512000);
      }
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 65536) err = err.slice(-65536);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pendingEmit) {
        clearTimeout(pendingEmit);
        pendingEmit = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      coldReject(e);
    });
    child.on('close', () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pendingEmit) {
        clearTimeout(pendingEmit);
        pendingEmit = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      if (abortedByUser) {
        const e = new Error('已停止');
        e.cancelled = true;
        coldReject(e);
        return;
      }
      if (timedOut) {
        const sec = Math.round(effectiveTimeoutMs / 1000);
        if (textAcc && textAcc.trim().length >= 20) {
          coldResolve({
            content: `${textAcc.trim()}\n\n*（执行达到 ${sec} 秒单次时限已自动收口，以上为已生成内容）*`,
            thinking: thinkingAcc,
            segments: parser ? parser.finalize() : finalizeSegments(segmentsAcc),
            sessionId: (streamResult && streamResult.session_id) || (bot && bot.claudeSessionId) || null,
            model: displayModel(),
            toolCount,
            usage: streamResult && streamResult.usage
          });
          return;
        }
        const e = new Error(`执行超过单次时限（${sec} 秒，已调用 ${toolCount} 次工具），请缩小排查范围或拆分任务`);
        e.timeout = true;
        coldReject(e);
        return;
      }
      if (parser) parser.flush();
      let data = streamResult;
      if (!data) {
        // 兼容旧 json 模式：从标准输出的最后一行 JSON 解析
        const text = out.trim();
        const line = text.startsWith('{')
          ? text
          : text
              .split(/\r?\n/)
              .reverse()
              .find((l) => l.trim().startsWith('{'));
        if (!line) {
          coldReject(new Error(err.trim() || 'Claude CLI 没有返回结果'));
          return;
        }
        try {
          data = JSON.parse(line);
        } catch (e) {
          coldReject(new Error('无法解析 Claude CLI 输出：' + line.slice(0, 200)));
          return;
        }
      }
      if (data.is_error) {
        const message = data.result || data.api_error || 'Claude 调用失败';
        const e = new Error(message);
        if (/session|conversation.*not found|No conversation/i.test(message)) e.sessionLost = true;
        if (/\b402\b.*(?:balance|payment|billing|insufficient)|(?:API\s*Error|HTTP)\s*[:：]?\s*402\b|insufficient\s*balance/i.test(message)) e.billing = true;
        coldReject(e);
        return;
      }
      const cliReportedModel = (data.modelUsage && Object.keys(data.modelUsage)[0]) || '';
      const modelName =
        explicitModel ||
        (useCcSwitch && ccInfo && ccInfo.mappedModel ? ccInfo.mappedModel : '') ||
        cliReportedModel ||
        cfg.model ||
        'claude';
      const finalSegs = parser ? parser.finalize() : finalizeSegments(segmentsAcc);
      const rawResText = data.result || '';
      const mergedContent =
        native && textAcc && rawResText && textAcc.length > rawResText.length && textAcc.trim().endsWith(rawResText.trim())
          ? textAcc
          : rawResText || (native ? textAcc : '') || '';
      coldResolve({
        content: mergedContent,
        thinking: thinkingAcc,
        segments: finalSegs,
        sessionId: data.session_id,
        model: modelName,
        usage: data.usage,
        toolCount
      });
    });
    }); // end runOnceCold

    // 真实 Claude CLI 单聊可写会话优先走常驻暖进程池；mock (.cjs)、noSessionPersistence、readOnly 走单次 spawn
    const canWarm = native && !noSessionPersistence && !isCjs && !readOnly && process.env.GROKBOT_DISABLE_CLAUDE_WARM !== '1';
    if (canWarm) {
      const warmArgs = common.slice();
      if (warmArgs[0] === '-p') {
        warmArgs.splice(1, 1, '--input-format', 'stream-json');
      }
      const scopeKey = String((bot && (bot.threadId || bot.id)) || workdir);
      const warmKey = JSON.stringify([
        workdir,
        explicitModel || (provider && provider.model) || cfg.model || '',
        claudeEffort,
        provider ? provider.providerId || provider.baseUrl || '' : gwActiveProvider ? gwActiveId || '' : 'cc',
        (guard && guard.file) || ''
      ]);
      runOnceWarm({
        scopeKey,
        warmKey,
        cmd,
        baseArgs: warmArgs,
        workdir,
        env,
        prompt,
        timeoutMs,
        onUpdate,
        signal,
        displayModel,
        explicitModel,
        useCcSwitch,
        ccInfo,
        cfg,
        bot
      }).then(resolve, (warmErr) => {
        if (warmErr && warmErr.warmFallback && !(warmErr.cancelled || warmErr.billing)) {
          runOnceCold().then(resolve, reject);
        } else {
          reject(warmErr);
        }
      });
      return;
    }

    runOnceCold().then(resolve, reject);
  });
}

// 对外统一返回形状：{ status:'ok'|'error', text, error?, usage? }
async function run({ bot, systemPrompt, prompt, timeoutMs, onUpdate, signal, readOnly = false, provider = null, noSessionPersistence = false }) {
  try {
    let result;
    try {
      result = await runOnce({ bot, systemPrompt, prompt, timeoutMs, onUpdate, signal, readOnly, provider, noSessionPersistence });
    } catch (e) {
      if (e.sessionLost) {
        result = await runOnce({
          bot: { ...bot, claudeSessionId: null },
          systemPrompt,
          prompt,
          timeoutMs,
          onUpdate,
          signal,
          readOnly,
          provider,
          noSessionPersistence
        });
      } else {
        throw e;
      }
    }
    return {
      status: 'ok',
      text: result.content || '',
      thinking: result.thinking || '',
      ...(Array.isArray(result.segments) && result.segments.length ? { segments: result.segments } : {}),
      usage: result.usage,
      sessionId: result.sessionId,
      model: result.model,
      toolCount: result.toolCount || 0,
      cancelled: false
    };
  } catch (e) {
    return {
      status: 'error',
      text: '',
      error: (e && e.message) || String(e),
      cancelled: !!(e && e.cancelled),
      sessionLost: !!(e && e.sessionLost),
      billing: !!(e && e.billing) || /\b402\b.*(?:balance|payment|billing|insufficient)|(?:API\s*Error|HTTP)\s*[:：]?\s*402\b|insufficient\s*balance/i.test(String((e && e.message) || '')),
      model: undefined
    };
  }
}

async function status() {
  const cfg = claudeConfig();
  const useCcSwitch = cfg.mode !== 'custom';
  const cc = await inspectCcSwitch();
  const hasToken = useCcSwitch ? cc.hasDotConfig : !!cfg.authToken;
  return {
    available: available(),
    mode: useCcSwitch ? 'cc-switch' : 'custom',
    nativeMode: cfg.nativeMode,
    path: cliPath(),
    baseUrl: useCcSwitch ? cc.dotBaseUrl || cfg.baseUrl : cfg.baseUrl,
    hasToken,
    model: useCcSwitch ? cc.mappedModel || '跟随 CC Switch' : cfg.model || '默认',
    ccSwitch: {
      installed: cc.installed,
      exePath: cc.exePath,
      proxyManaged: cc.proxyManaged,
      proxyListening: cc.proxyListening,
      proxyAddress: cc.proxyAddress,
      mappedModel: cc.mappedModel,
      routeDesc: cc.routeDesc
    }
  };
}

function openCcSwitchApp() {
  const exe = findCcSwitchExe();
  if (!exe) throw new Error('未找到 CC Switch 安装路径');
  const child = spawn(exe, [], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();
  return { ok: true, path: exe };
}

function ensureClaudeDotFiles(homeDir) {
  const home = homeDir || store.userHome();
  if (!home) return { settingsFile: '', dotFile: '' };
  const dotDir = path.join(home, '.claude');
  fs.mkdirSync(dotDir, { recursive: true });
  const settingsFile = path.join(dotDir, 'settings.json');
  if (!fs.existsSync(settingsFile)) {
    fs.writeFileSync(settingsFile, '{}\n', 'utf8');
  }
  const dotFile = path.join(home, '.claude.json');
  if (!fs.existsSync(dotFile)) {
    fs.writeFileSync(dotFile, JSON.stringify({ hasCompletedOnboarding: true }, null, 2) + '\n', 'utf8');
  }
  return { settingsFile, dotFile };
}

async function installClaudeCli() {
  const res = await installNpmGlobalCli({
    pkgName: '@anthropic-ai/claude-code',
    displayName: 'Claude Code CLI',
    resolvePath: () => cliPath(),
    fallbackPs1: 'irm https://claude.ai/install.ps1 | iex',
    afterInstall: () => ensureClaudeDotFiles()
  });
  if (!res.ok) return res;

  store.updateSettings({
    claude: {
      ...(store.settings().claude || {}),
      enabled: true,
      path: res.path
    }
  });
  store.flush();

  return {
    ...res,
    ccSwitchReady: true
  };
}

module.exports = {
  run,
  status,
  available,
  claudeConfig,
  inspectCcSwitch,
  openCcSwitchApp,
  ensureClaudeDotFiles,
  installClaudeCli,
  closeWarmSessions,
  makeStreamParser,
  finalizeSegments
};

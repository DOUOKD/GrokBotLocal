const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const store = require('../store.cjs');
const { killChildTree } = require('./cliInstall.cjs');

function agyRoot() {
  return path.join(store.userHome(), '.gemini', 'antigravity-cli');
}

function resolveAgyExe(configured = '') {
  const cfg = configured || (store.settings().antigravity && store.settings().antigravity.cliPath) || '';
  if (cfg && fs.existsSync(cfg)) return cfg;
  const home = store.userHome();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const candidates = [
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    path.join(home, '.local', 'bin', 'agy.exe'),
    path.join(home, '.local', 'bin', 'agy.cmd'),
    path.join(localAppData, 'Programs', 'agy', 'agy.exe')
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const bin of ['agy.exe', 'agy.cmd', 'agy']) {
      const full = path.join(dir.trim().replace(/^"|"$/g, ''), bin);
      if (fs.existsSync(full)) return full;
    }
  }
  return '';
}

function parseProxyServer(raw) {
  const s = String(raw || '').trim();
  if (!s) return { http: '', https: '' };
  const withScheme = (v) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `http://${v}`);
  if (!s.includes('=')) {
    const url = withScheme(s);
    return { http: url, https: url };
  }
  const map = {};
  for (const part of s.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    const v = part.slice(i + 1).trim();
    if (k && v) map[k] = withScheme(v);
  }
  const http = map.http || map.https || map.socks || '';
  const https = map.https || map.http || map.socks || '';
  return { http, https };
}

function readSystemProxyReg() {
  // 测试注入钩子：显式设置 GROKBOT_SYS_PROXY_REG 时直接使用该文本（不必真的读注册表）
  if (process.env.GROKBOT_SYS_PROXY_REG !== undefined) return String(process.env.GROKBOT_SYS_PROXY_REG || '');
  if (process.platform !== 'win32') return '';
  try {
    return execFileSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch (e) {
    return '';
  }
}

// agy.exe 是 Go 程序，不读取 Windows 系统代理（IE/注册表），只认 HTTP_PROXY/HTTPS_PROXY 环境变量。
// 当父进程环境未显式配置代理时，读取 Windows 系统代理注入子进程，避免直连 Google 端点 TLS 超时。
function systemProxyEnv() {
  const existingKeys = Object.keys(process.env);
  const hasHttp = existingKeys.some((k) => /^http_proxy$/i.test(k) && process.env[k]);
  const hasHttps = existingKeys.some((k) => /^https_proxy$/i.test(k) && process.env[k]);
  if (hasHttp || hasHttps) return {};
  const raw = readSystemProxyReg();
  if (!raw) return {};
  const enable = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(raw);
  if (!enable || parseInt(enable[1], 16) !== 1) return {};
  const server = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(raw);
  if (!server) return {};
  const { http, https } = parseProxyServer(server[1]);
  if (!http && !https) return {};
  const env = {};
  if (http) {
    env.HTTP_PROXY = http;
    env.http_proxy = http;
  }
  if (https) {
    env.HTTPS_PROXY = https;
    env.https_proxy = https;
  }
  const noProxyKey = existingKeys.find((k) => /^no_proxy$/i.test(k));
  const base = noProxyKey ? String(process.env[noProxyKey] || '') : '';
  const parts = base.split(',').map((s) => s.trim()).filter(Boolean);
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    if (!parts.some((p) => p.toLowerCase() === host)) parts.push(host);
  }
  env.NO_PROXY = parts.join(',');
  env.no_proxy = env.NO_PROXY;
  return env;
}

function conversationExists(conversationId) {
  if (!conversationId) return false;
  const cid = String(conversationId).trim();
  if (!cid) return false;
  const root = agyRoot();
  return (
    fs.existsSync(path.join(root, 'conversations', `${cid}.db`)) ||
    fs.existsSync(path.join(root, 'conversations', `${cid}.pb`))
  );
}

function splitBaseAndTier(rawModel) {
  const m = String(rawModel || '').trim();
  if (!m) return { baseModel: '', tier: '' };
  if (m === 'gemini-4-hydrogen-tiered-xhigh') {
    return { baseModel: 'gemini-4-hydrogen', tier: 'xhigh' };
  }
  if (m === 'hydrogen') return { baseModel: 'gemini-4-hydrogen', tier: '' };
  if (m === 'pro') return { baseModel: 'gemini-4-hydrogen', tier: 'high' };
  if (m === 'flash') return { baseModel: 'gemini-helium', tier: 'medium' };
  if (m === 'flash_lite') return { baseModel: 'gemini-helium', tier: 'low' };
  if (m === 'gemini-pro-orchestrator-neon') return { baseModel: 'gemini-pro-orchestrator', tier: 'high' };
  if (m === 'gemini-pro-orchestrator') return { baseModel: 'gemini-pro-orchestrator', tier: 'medium' };
  const suffix = /^(.*)-(low|medium|high|xhigh)$/i.exec(m);
  if (suffix) {
    return { baseModel: suffix[1], tier: suffix[2].toLowerCase() };
  }
  return { baseModel: m, tier: '' };
}

const AGY_MODEL_META = {
  'gemini-4-hydrogen': {
    label: 'Gemini Hydrogen',
    group: 'Gemini 主力系列',
    badge: '推荐',
    description: '旗舰主力推理与架构模型，支持 4 档思考强度',
    defaultTier: 'xhigh',
    tierOrder: ['low', 'medium', 'high', 'xhigh']
  },
  'gemini-helium': {
    label: 'Gemini Helium',
    group: 'Gemini 主力系列',
    badge: '极速',
    description: '轻量低延迟模型，日常问答与快修首选',
    defaultTier: 'medium',
    tierOrder: ['low', 'medium', 'high', 'xhigh']
  },
  'gemini-4-neon': {
    label: 'Gemini Neon',
    group: 'Gemini 主力系列',
    description: 'Neon 系列综合推理模型，支持 4 档思考强度',
    defaultTier: 'high',
    tierOrder: ['low', 'medium', 'high', 'xhigh']
  },
  'gemini-4-carbon': {
    label: 'Gemini Carbon',
    group: 'Gemini 主力系列',
    description: 'Carbon 均衡模型，支持 Low / Medium / High',
    defaultTier: 'high',
    tierOrder: ['low', 'medium', 'high']
  },
  'gemini-pro-orchestrator': {
    label: 'Orchestrator',
    group: '专业编排模型',
    description: '多步协同与长程规划专用编排模型',
    defaultTier: 'high',
    tierOrder: ['medium', 'high']
  },
  'claude-opus-5-5': {
    label: 'Claude Opus 5.5',
    group: 'Claude (Antigravity 通道)',
    description: '经由 Antigravity 配额运行的 Opus 5.5 旗舰模型',
    defaultTier: 'high',
    tierOrder: ['low', 'medium', 'high']
  },
  'claude-sonnet-5-5': {
    label: 'Claude Sonnet 5.5',
    group: 'Claude (Antigravity 通道)',
    description: '经由 Antigravity 配额运行的 Sonnet 5.5 均衡编码模型',
    defaultTier: 'high',
    tierOrder: ['low', 'medium', 'high']
  }
};

function clampSupportedTier(tierOrder, desired) {
  const list = Array.isArray(tierOrder) && tierOrder.length ? tierOrder : ['low', 'medium', 'high'];
  const eff = String(desired || '').toLowerCase();
  if (list.includes(eff)) return eff;
  if (eff === 'xhigh') return list.includes('high') ? 'high' : list[list.length - 1];
  if (eff === 'high') return list.includes('medium') ? 'medium' : list[list.length - 1];
  if (eff === 'low') return list[0];
  return list[list.length - 1];
}

function mapModelForAgy(rawModel, effort = '') {
  const m = String(rawModel || '').trim();
  const eff = String(effort || '').trim().toLowerCase();
  if (m === 'gemini-4-hydrogen-tiered-xhigh') {
    return 'gemini-4-hydrogen-xhigh';
  }
  if (!m || m === 'hydrogen') {
    const t = clampSupportedTier(['low', 'medium', 'high', 'xhigh'], eff || 'xhigh');
    return `gemini-4-hydrogen-${t}`;
  }
  if (m === 'flash') return 'gemini-helium-medium';
  if (m === 'flash_lite') return 'gemini-helium-low';
  if (m === 'pro') return 'gemini-4-hydrogen-high';

  // 若传入已经带精确档位后缀（且未要求强制重映射），直接返回兼容历史显式型号
  if (/-(low|medium|high|xhigh)$/i.test(m) || /^gemini-pro-orchestrator-neon$/i.test(m)) {
    return m;
  }

  // 基础模型 ID + 独立档位 -> 组合成官方 agy.exe 精确型号
  if (m === 'gemini-pro-orchestrator') {
    return eff === 'high' || eff === 'xhigh' ? 'gemini-pro-orchestrator-neon' : 'gemini-pro-orchestrator';
  }
  const meta = AGY_MODEL_META[m];
  if (meta) {
    const chosenTier = clampSupportedTier(meta.tierOrder, eff || meta.defaultTier);
    return `${m}-${chosenTier}`;
  }
  if (eff && /^(low|medium|high|xhigh)$/i.test(eff) && /^(gemini-|claude-)/i.test(m)) {
    // 自定义但已知命名规范的模型，若在缓存条目中存在对应后缀则自动拼接
    const match = cachedModelsResult && Array.isArray(cachedModelsResult.items)
      ? cachedModelsResult.items.find((it) => it.id === m)
      : null;
    if (match && Array.isArray(match.tiers) && match.tiers.length) {
      const hit = match.tiers.find((t) => t.id === eff) || match.tiers[match.tiers.length - 1];
      if (hit && hit.rawModelId) return hit.rawModelId;
    }
  }
  return m;
}

function looksLikeQuotaError(text) {
  return /quota|rate.?limit|resource.?exhausted|exceeded|insufficient|limit reached|too many requests|429|额度|上限|model.*(not found|invalid|unavailable|not available|does not exist)|模型.*(不可用|不存在)|overloaded|capacity/i.test(
    text || ''
  );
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

function resolveWorkdir(bot, explicitWorkdir) {
  const candidate = explicitWorkdir || (bot && bot.workdir) || '';
  if (candidate && fs.existsSync(candidate)) return candidate;
  const scopeKey = String((bot && (bot.threadId || bot.id)) || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const sandbox = path.join(store.userHome(), 'GrokBotLocal', 'agy-workspace', 'threads', scopeKey);
  fs.mkdirSync(sandbox, { recursive: true });
  return sandbox;
}

function spawnAgyStream({ exe, args, cwd, timeoutMs, signal, onEvent }) {
  return new Promise((resolve, reject) => {
    const isCmd = /\.(cmd|bat)$/i.test(exe);
    const cmd = isCmd ? 'cmd.exe' : exe;
    const cmdArgs = isCmd ? ['/d', '/c', exe, ...args.map((a) => String(a).replace(/\r?\n/g, ' '))] : args;
    const child = spawn(cmd, cmdArgs, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...systemProxyEnv() }
    });
    let buf = '';
    let errBuf = '';
    let settled = false;
    let aborted = false;
    let timedOut = false;
    const effectiveTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
    const timer =
      effectiveTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killChildTree(child);
          }, effectiveTimeoutMs)
        : null;
    const onAbort = () => {
      aborted = true;
      killChildTree(child);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const parseLine = (line) => {
      const s = line.trim();
      if (!s || !s.startsWith('{')) return;
      try {
        const obj = JSON.parse(s);
        onEvent && onEvent(obj);
      } catch (e) {}
    };

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const l of lines) parseLine(l);
    });
    child.stderr.on('data', (chunk) => {
      errBuf += chunk.toString('utf8');
      if (errBuf.length > 65536) errBuf = errBuf.slice(-65536);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (buf.trim()) parseLine(buf);
      if (aborted) {
        const err = new Error('已取消');
        err.cancelled = true;
        reject(err);
        return;
      }
      if (timedOut) {
        const err = new Error(`Antigravity CLI 超时（${Math.round(effectiveTimeoutMs / 1000)} 秒）`);
        err.timeout = true;
        reject(err);
        return;
      }
      resolve({ code, stderr: errBuf.trim() });
    });
  });
}

async function runOnce({
  bot,
  conversationId: explicitConvId = null,
  isolate = false,
  model,
  prompt,
  followUp,
  timeoutMs,
  onUpdate,
  signal,
  allowTools = true,
  workdir,
  readOnly = false
}) {
  const exe = resolveAgyExe();
  if (!exe) {
    throw new Error('找不到 Antigravity CLI（agy.exe），请先安装或在设置中指定路径');
  }
  const candidateId = isolate ? null : explicitConvId || (bot && bot.conversationId) || null;
  const reuseId = candidateId && conversationExists(candidateId) ? candidateId : null;
  const effort = (bot && bot.effort) || 'high';
  const agyModel = mapModelForAgy(model, effort);
  const effectiveCwd = resolveWorkdir(bot, workdir);
  const sendText = reuseId ? followUpText(followUp || prompt, allowTools) : prompt;

  const execBody = async () => {
    const args = ['-p', sendText, '--output-format', 'stream-json', '--model', agyModel];
    const modelHasEffortSuffix = /(?:^|-)(?:none|low|medium|high|xhigh|max)$/i.test(agyModel);
    if (!modelHasEffortSuffix && effort && /^(none|low|medium|high|xhigh|max)$/i.test(effort)) {
      args.push('--effort', effort.toLowerCase());
    }
    if (readOnly || !allowTools) {
      args.push('--mode', 'plan');
    } else {
      args.push('--mode', 'auto', '--dangerously-skip-permissions');
    }
    if (reuseId) {
      args.push('--conversation', reuseId);
    }

    let activeConvId = reuseId || '';
    let activeModel = agyModel;
    let textAcc = '';
    let thinkingAcc = '';
    const seenToolSteps = new Set();
    let resultEvent = null;
    let lastEmit = 0;

    const emitUpdate = (force, liveLine = '') => {
      if (!onUpdate) return;
      const now = Date.now();
      if (!force && now - lastEmit < 80) return;
      lastEmit = now;
      onUpdate({
        content: textAcc,
        thinking: thinkingAcc,
        model: activeModel,
        conversationId: activeConvId || null,
        toolCount: seenToolSteps.size,
        liveLine
      });
    };

    const { code, stderr } = await spawnAgyStream({
      exe,
      args,
      cwd: effectiveCwd,
      timeoutMs,
      signal,
      onEvent: (ev) => {
        if (!ev || typeof ev !== 'object') return;
        if (ev.event === 'init') {
          if (ev.conversation_id) activeConvId = String(ev.conversation_id);
          if (ev.init && ev.init.model) activeModel = String(ev.init.model);
          return;
        }
        if (ev.event === 'step_update' && ev.step_update) {
          const su = ev.step_update;
          if (su.conversation_id && !activeConvId) activeConvId = String(su.conversation_id);
          let force = false;
          let liveLine = '';
          if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
            thinkingAcc += su.thinking_delta;
          } else if (typeof su.thought_delta === 'string' && su.thought_delta) {
            thinkingAcc += su.thought_delta;
          } else if (typeof su.thinking === 'string' && su.thinking.length > thinkingAcc.length) {
            thinkingAcc = su.thinking;
          }
          if (typeof su.text_delta === 'string' && su.text_delta) {
            textAcc += su.text_delta;
          }
          const stype = String(su.step_type || '').toLowerCase();
          const isThinkingStep = /think|thought|reason/.test(stype);
          const isNonTool = !stype || stype === 'user_input' || stype === 'agent_response' || isThinkingStep;
          if (!isNonTool || su.tool_name || su.tool_call) {
            const stepKey = su.step_index !== undefined ? String(su.step_index) : `${stype}:${seenToolSteps.size}`;
            if (!seenToolSteps.has(stepKey)) {
              seenToolSteps.add(stepKey);
              force = true;
            }
            const tName = su.tool_name || su.name || stype;
            liveLine = `调用 ${tName}（共 ${seenToolSteps.size} 步）`;
          } else if (thinkingAcc && !textAcc) {
            liveLine = '深度推理中…';
          }
          emitUpdate(force, liveLine);
          return;
        }
        if (ev.event === 'result' && ev.result) {
          resultEvent = ev.result;
          if (resultEvent.conversation_id) activeConvId = String(resultEvent.conversation_id);
        }
      }
    });

    if (resultEvent) {
      const st = String(resultEvent.status || '').toUpperCase();
      if (st && st !== 'SUCCESS') {
        const errText = resultEvent.error || resultEvent.message || resultEvent.response || `Antigravity CLI 状态异常（${st}）`;
        const e = new Error(String(errText));
        e.quota = looksLikeQuotaError(errText);
        e.model = activeModel;
        throw e;
      }
      const finalContent =
        typeof resultEvent.response === 'string' && resultEvent.response.trim()
          ? resultEvent.response.trim()
          : textAcc.trim();
      const rawUsage = resultEvent.usage;
      const usage =
        rawUsage && (rawUsage.input_tokens || rawUsage.output_tokens)
          ? {
              input_tokens: Number(rawUsage.input_tokens || 0),
              output_tokens: Number(rawUsage.output_tokens || 0)
            }
          : undefined;
      if (!finalContent) {
        throw new Error(stderr || 'Antigravity CLI 返回了空内容');
      }
      return {
        content: finalContent,
        thinking: thinkingAcc.trim().slice(-6000),
        conversationId: activeConvId || null,
        model: activeModel,
        toolCount: seenToolSteps.size,
        usage,
        isNewConversation: !reuseId
      };
    }

    const fallbackContent = textAcc.trim();
    if (fallbackContent) {
      return {
        content: fallbackContent,
        thinking: thinkingAcc.trim().slice(-6000),
        conversationId: activeConvId || null,
        model: activeModel,
        toolCount: seenToolSteps.size,
        isNewConversation: !reuseId
      };
    }

    const errMsg = stderr || `Antigravity CLI 退出码 ${code}，没有输出`;
    const e = new Error(errMsg);
    e.quota = looksLikeQuotaError(errMsg);
    e.model = activeModel;
    throw e;
  };

  return reuseId ? withConversationLock(reuseId, execBody) : execBody();
}

function describeAgyModel(id, rawLabel) {
  const s = String(id || '').toLowerCase();
  const label = String(rawLabel || id || '').trim();
  let group = '其他模型';
  let badge = '';
  let description = label;
  if (s.includes('hydrogen')) {
    group = 'Gemini Hydrogen (主推)';
    badge = s.includes('xhigh') ? '推荐' : undefined;
    description = s.includes('xhigh')
      ? '最高推理深度，适合深度架构、复杂查证与盲评'
      : s.includes('high')
      ? '均衡质量与速度，日常主力开发首选'
      : '轻快版本，适合日常高频对话';
  } else if (s.includes('neon')) {
    group = 'Gemini Neon';
    description = s.includes('xhigh') ? 'Neon 极深推理档位' : 'Neon 系列模型';
  } else if (s.includes('carbon')) {
    group = 'Gemini Carbon';
    description = 'Carbon 均衡推理模型';
  } else if (s.includes('helium')) {
    group = 'Gemini Helium (极速)';
    badge = s.includes('medium') || s.includes('low') ? '极速' : undefined;
    description = '轻量低延迟响应，适合快速问答与日常小改';
  } else if (s.includes('orchestrator')) {
    group = 'Orchestrator 编排';
    description = '复杂多步协同与长程规划模型';
  } else if (s.includes('claude')) {
    group = 'Claude (Antigravity 通道)';
    description = '经由 Antigravity 配额运行的 Claude 5.5 系列';
  }
  const effortLocked = /(?:^|-)(?:none|low|medium|high|xhigh|max)$/i.test(id);
  return {
    id,
    label,
    group,
    description,
    badge,
    effortLocked,
    source: 'agy-cli'
  };
}

const FALLBACK_AGY_MODELS = [
  ['gemini-4-hydrogen-xhigh', 'Gemini Hydrogen (XHigh)'],
  ['gemini-4-hydrogen-high', 'Gemini Hydrogen (High)'],
  ['gemini-4-hydrogen-medium', 'Gemini Hydrogen (Medium)'],
  ['gemini-4-hydrogen-low', 'Gemini Hydrogen (Low)'],
  ['gemini-4-neon-xhigh', 'Gemini Neon (XHigh)'],
  ['gemini-4-neon-high', 'Gemini Neon (High)'],
  ['gemini-4-neon-medium', 'Gemini Neon (Medium)'],
  ['gemini-4-neon-low', 'Gemini Neon (Low)'],
  ['gemini-4-carbon-high', 'Gemini Carbon (High)'],
  ['gemini-4-carbon-medium', 'Gemini Carbon (Medium)'],
  ['gemini-4-carbon-low', 'Gemini Carbon (Low)'],
  ['gemini-helium-xhigh', 'Gemini Helium (XHigh)'],
  ['gemini-helium-high', 'Gemini Helium (High)'],
  ['gemini-helium-medium', 'Gemini Helium (Medium)'],
  ['gemini-helium-low', 'Gemini Helium (Low)'],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
  ['claude-opus-5-5-high', 'Claude Opus 5.5 (High)'],
  ['claude-opus-5-5-medium', 'Claude Opus 5.5 (Medium)'],
  ['claude-opus-5-5-low', 'Claude Opus 5.5 (Low)'],
  ['claude-sonnet-5-5-high', 'Claude Sonnet 5.5 (High)'],
  ['claude-sonnet-5-5-medium', 'Claude Sonnet 5.5 (Medium)'],
  ['claude-sonnet-5-5-low', 'Claude Sonnet 5.5 (Low)']
];

const TIER_DISPLAY = {
  low: { label: '浅层 Low', shortLabel: 'Low' },
  medium: { label: '均衡 Medium', shortLabel: 'Med' },
  high: { label: '深度 High', shortLabel: 'High' },
  xhigh: { label: '极深 XHigh', shortLabel: 'XHigh' }
};

function parseModelsOutput(rawText) {
  const rawEntries = [];
  const seenRaw = new Set();
  for (const raw of String(rawText || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /fetching available models/i.test(line)) continue;
    const parts = line.split(/\t+/);
    const id = String(parts[0] || '').trim();
    if (!id || /\s/.test(id) || seenRaw.has(id)) continue;
    seenRaw.add(id);
    const rawLabel = parts.slice(1).join(' ').trim() || id;
    rawEntries.push({ id, rawLabel });
  }

  const TIER_ORDER = { low: 0, medium: 1, high: 2, xhigh: 3 };
  const groupedMap = new Map();

  for (const entry of rawEntries) {
    const { baseModel, tier } = splitBaseAndTier(entry.id);
    const meta = AGY_MODEL_META[baseModel];
    let item = groupedMap.get(baseModel);
    if (!item) {
      const cleanLabel =
        (meta && meta.label) ||
        entry.rawLabel.replace(/\s*\((Low|Medium|High|XHigh|Carbon|Neon)\)\s*$/i, '').trim() ||
        baseModel;
      item = {
        id: baseModel,
        label: cleanLabel,
        group: (meta && meta.group) || '其他模型',
        description: (meta && meta.description) || cleanLabel,
        badge: meta && meta.badge ? meta.badge : undefined,
        defaultTier: (meta && meta.defaultTier) || 'high',
        tiers: [],
        rawIds: [],
        source: 'agy-cli'
      };
      groupedMap.set(baseModel, item);
    }
    item.rawIds.push(entry.id);
    const tierId = tier || 'high';
    if (!item.tiers.some((t) => t.id === tierId)) {
      if (baseModel === 'gemini-pro-orchestrator') {
        item.tiers.push({
          id: tierId,
          label: tierId === 'high' ? 'Neon 增强' : 'Carbon 标准',
          shortLabel: tierId === 'high' ? 'Neon' : 'Carbon',
          rawModelId: entry.id
        });
      } else {
        const disp = TIER_DISPLAY[tierId] || { label: tierId, shortLabel: tierId };
        item.tiers.push({
          id: tierId,
          label: disp.label,
          shortLabel: disp.shortLabel,
          rawModelId: entry.id
        });
      }
    }
  }

  const GROUP_ORDER = [
    'Gemini 主力系列',
    'Claude (Antigravity 通道)',
    '专业编排模型',
    '其他模型'
  ];
  const BASE_ORDER = [
    'gemini-4-hydrogen',
    'gemini-helium',
    'gemini-4-neon',
    'gemini-4-carbon',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'gemini-pro-orchestrator'
  ];
  const out = Array.from(groupedMap.values());
  for (const item of out) {
    item.tiers.sort((a, b) => (TIER_ORDER[a.id] ?? 9) - (TIER_ORDER[b.id] ?? 9));
  }
  out.sort((a, b) => {
    const ga = GROUP_ORDER.indexOf(a.group);
    const gb = GROUP_ORDER.indexOf(b.group);
    if (ga !== gb) return (ga < 0 ? 99 : ga) - (gb < 0 ? 99 : gb);
    const ba = BASE_ORDER.indexOf(a.id);
    const bb = BASE_ORDER.indexOf(b.id);
    if (ba !== bb) return (ba < 0 ? 99 : ba) - (bb < 0 ? 99 : bb);
    return a.label.localeCompare(b.label);
  });
  return out;
}

let cachedModelsResult = null;
let cachedModelsAt = 0;

async function listModels({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedModelsResult && Date.now() - cachedModelsAt < 60000) {
    return cachedModelsResult;
  }
  const exe = resolveAgyExe();
  if (exe) {
    try {
      const { code, stdout } = await execSimple(exe, ['models'], 10000);
      const parsed = parseModelsOutput(stdout);
      if (parsed.length > 0 || code === 0) {
        if (parsed.length > 0) {
          cachedModelsResult = { ok: true, source: 'agy_cli', items: parsed, updatedAt: Date.now() };
          cachedModelsAt = Date.now();
          return cachedModelsResult;
        }
      }
    } catch (e) {}
  }
  const fallbackRawText = FALLBACK_AGY_MODELS.map(([id, label]) => `${id}\t${label}`).join('\n');
  const fallback = parseModelsOutput(fallbackRawText).map((it) => ({
    ...it,
    source: 'fallback'
  }));
  cachedModelsResult = { ok: false, source: 'fallback', items: fallback, updatedAt: Date.now() };
  cachedModelsAt = Date.now();
  return cachedModelsResult;
}

async function runWithFallbackRaw(options) {
  const { bot, models } = options || {};
  const configured = (models && models.length ? models : store.settings().models).filter(Boolean);
  const explicitModel = options && options.model ? String(options.model).trim() : '';
  const botPreferred =
    explicitModel ||
    (bot && bot.model
      ? String(bot.model).trim()
      : '');
  // 用户显式指定模型时严格锁定，不悄然降级到其他模型；未指定时按默认模型/全局队列运行
  const list = botPreferred
    ? [botPreferred]
    : configured.length
    ? configured
    : [
        bot && bot.effort === 'low'
          ? 'flash'
          : bot && bot.effort === 'medium'
          ? 'pro'
          : 'gemini-4-hydrogen-xhigh'
      ];

  let currentBot = bot;
  let lastError = null;
  for (let i = 0; i < list.length; i++) {
    const model = list[i];
    try {
      if (options.onModelSwitch) options.onModelSwitch({ model, index: i });
      return await runOnce({
        ...options,
        bot: currentBot,
        model,
        timeoutMs: options.timeoutMs !== undefined ? options.timeoutMs : store.settings().engineTimeoutMs
      });
    } catch (e) {
      if (e.cancelled) throw e;
      if (e.billing || /402|insufficient balance|额度|quota/i.test(String((e && e.message) || ''))) throw e;
      lastError = e;
      if (i < list.length - 1) {
        currentBot = { ...(currentBot || {}), conversationId: null };
        if (options.onModelSwitch) {
          options.onModelSwitch({ model: list[i + 1], index: i + 1, previous: model, reason: e.message });
        }
        continue;
      }
      throw e;
    }
  }
  throw lastError || new Error('没有可用模型');
}

async function runWithFallback(options) {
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

function execSimple(exe, args, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const isCmd = /\.(cmd|bat)$/i.test(exe);
    const cmd = isCmd ? 'cmd.exe' : exe;
    const cmdArgs = isCmd ? ['/d', '/c', exe, ...args] : args;
    const child = spawn(cmd, cmdArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...systemProxyEnv() }
    });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChildTree(child);
      reject(new Error('agy CLI 命令超时'));
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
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
      resolve({ code, stdout: out, stderr: err });
    });
  });
}

async function deleteConversation(conversationId) {
  const cid = String(conversationId || '').trim();
  if (!cid) return { ok: false, skipped: true };
  if (!conversationExists(cid)) {
    return { ok: true, alreadyGone: true, conversationId: cid };
  }
  const exe = resolveAgyExe();
  if (!exe) {
    const err = new Error('未找到 agy.exe');
    err.offline = true;
    throw err;
  }
  const { code, stdout, stderr } = await execSimple(exe, ['conversations', 'clean', '--yes', cid], 10000);
  if (code !== 0 && conversationExists(cid)) {
    throw new Error((stderr || stdout || `agy conversations clean 退出码 ${code}`).trim());
  }
  try {
    const brainDir = path.join(agyRoot(), 'brain', cid);
    if (fs.existsSync(brainDir)) fs.rmSync(brainDir, { recursive: true, force: true });
  } catch (e) {}
  return { ok: true, conversationId: cid };
}

function parseUsageOutput(rawText) {
  const groupMap = new Map();
  const lines = String(rawText || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\t+/).map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) continue;
    const [groupName, label, pctRaw, resetRaw] = parts;
    const m = /([0-9]+(?:\.[0-9]+)?)%/.exec(pctRaw || '');
    if (!m) continue;
    const pct = Number(m[1]);
    if (!Number.isFinite(pct)) continue;
    if (!groupMap.has(groupName)) groupMap.set(groupName, []);
    const isWeekly = /week/i.test(label);
    groupMap.get(groupName).push({
      id: `${groupName}:${label}`,
      label,
      window: isWeekly ? 'Weekly' : '5h',
      remaining: Math.max(0, Math.min(1, pct / 100)),
      reset: resetRaw || '',
      desc: ''
    });
  }
  return Array.from(groupMap.entries()).map(([name, buckets]) => ({ name, buckets }));
}

async function fetchUsage() {
  const exe = resolveAgyExe();
  if (!exe) return { ok: false, error: '未检测到 Antigravity CLI (agy.exe)' };
  try {
    const { code, stdout, stderr } = await execSimple(exe, ['usage'], 12000);
    if (code !== 0 && !stdout.trim()) {
      return { ok: false, error: (stderr || `agy usage 退出码 ${code}`).trim() };
    }
    const groups = parseUsageOutput(stdout);
    if (!groups.length) {
      return { ok: false, error: (stderr || stdout || '未解析到额度数据').trim() };
    }
    return { ok: true, at: Date.now(), source: 'agy_cli', groups };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function status() {
  const exe = resolveAgyExe();
  if (!exe) {
    return { available: false, mode: 'cli', error: '未检测到 agy.exe（请确认已安装 Antigravity CLI）' };
  }
  return {
    available: true,
    mode: 'cli',
    cliPath: exe,
    detail: 'agy CLI 就绪'
  };
}

module.exports = {
  agyRoot,
  resolveAgyExe,
  parseProxyServer,
  readSystemProxyReg,
  systemProxyEnv,
  conversationExists,
  mapModelForAgy,
  looksLikeQuotaError,
  parseUsageOutput,
  runWithFallback,
  listModels,
  parseModelsOutput,
  splitBaseAndTier,
  deleteConversation,
  fetchUsage,
  status
};

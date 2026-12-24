// 自定义引擎执行器：CLI（本地命令）与 OpenAI/Anthropic 兼容 HTTP 接口。
// 对外归一化结构与其他引擎完全一致：{ status:'ok'|'error', text, error?, model?, cancelled?, quota?, timeout?, billing? }
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const store = require('../store.cjs');

function isCustomEngine(engine) {
  return typeof engine === 'string' && engine.startsWith('custom:');
}

// 从 'custom:<id>' 解析出已保存且启用的引擎配置；传对象则原样返回（用于 testEngine）
function resolveEngine(engine) {
  if (!engine || typeof engine !== 'string') return typeof engine === 'object' && engine ? engine : null;
  if (!engine.startsWith('custom:')) return null;
  const id = engine.slice('custom:'.length);
  const cfg = store.getCustomEngine(id);
  if (!cfg || cfg.enabled === false) return null;
  return cfg;
}

function killChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.unref();
      return;
    } catch (e) {}
  }
  try { child.kill(); } catch (e) {}
}

// 简单参数分词：支持双引号/单引号分组，其余按空白拆分
function tokenizeArgs(s) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) {
    out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  }
  return out;
}

function buildArgs(engine, prompt, workdir) {
  const tpl = String(engine.argsTemplate || '').trim();
  if (!tpl) return [prompt];
  const tokens = tokenizeArgs(tpl);
  const hasPrompt = tpl.includes('{{prompt}}');
  const hasWorkdir = tpl.includes('{{workdir}}');
  if (hasPrompt || hasWorkdir) {
    return tokens.map((tok) =>
      tok.replace(/\{\{prompt\}\}/g, prompt).replace(/\{\{workdir\}\}/g, workdir)
    );
  }
  // 未写占位符：按模板分词后把 prompt 追加到末尾
  tokens.push(prompt);
  return tokens;
}

function runCli(engine, { prompt, cwd, timeoutMs, onUpdate, signal, readOnly }) {
  return new Promise((resolve, reject) => {
    const exe = String(engine.command || '').trim();
    if (!exe) {
      reject(new Error('自定义 CLI 引擎缺少可执行文件路径'));
      return;
    }
    if (!fs.existsSync(exe)) {
      reject(new Error('找不到自定义引擎可执行文件：' + exe));
      return;
    }
    // 安全护栏：删除路径白名单 + 系统禁区硬拦截
    try {
      store.preflightDeleteTask(null, prompt);
    } catch (e) {
      reject(e);
      return;
    }
    if (readOnly) {
      const err = new Error('当前为「只读/规划模式」，已拦截自定义 CLI 引擎执行');
      err.blocked = true;
      reject(err);
      return;
    }
    const workdir = cwd || engine.workdir || os.tmpdir();
    const args = buildArgs(engine, prompt, workdir);
    const isShell = /\.(cmd|bat)$/i.test(exe);
    const child = spawn(exe, args, {
      cwd: workdir,
      shell: isShell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(engine.env && typeof engine.env === 'object' ? engine.env : {}) }
    });
    let log = '';
    let abortedByUser = false;
    let timedOut = false;
    let settled = false;
    const effectiveTimeoutMs = Number(timeoutMs || engine.timeoutMs) > 0 ? Number(timeoutMs || engine.timeoutMs) : 0;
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

    child.stdout.on('data', (d) => {
      const text = d.toString();
      log += text;
      if (log.length > 200000) log = log.slice(-200000);
      if (onUpdate) onUpdate({ log: text, live: log.slice(-4000) });
    });
    child.stderr.on('data', (d) => {
      const text = d.toString();
      log += text;
      if (log.length > 200000) log = log.slice(-200000);
      if (onUpdate) onUpdate({ log: text, live: log.slice(-4000) });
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
      if (abortedByUser) {
        const err = new Error('已停止');
        err.cancelled = true;
        reject(err);
        return;
      }
      if (timedOut) {
        const err = new Error(`自定义引擎执行超时（${Math.round(effectiveTimeoutMs / 1000)} 秒）`);
        err.timeout = true;
        reject(err);
        return;
      }
      const output = log.trim();
      if (!output) {
        reject(new Error(`自定义引擎退出码 ${code}，没有输出`));
        return;
      }
      resolve({ text: output, log: log.slice(-20000), exitCode: code });
    });
  });
}

function httpErrorMessage(status, body) {
  const prefix = {
    401: '鉴权失败（401）：API Key 无效或缺失',
    402: '余额不足（402）：账户额度已用完',
    429: '请求过于频繁（429）：触发限流，请稍后再试'
  }[status];
  if (prefix) return body ? `${prefix} · ${String(body).slice(0, 200)}` : prefix;
  return `HTTP 接口返回错误（${status}）${body ? '：' + String(body).slice(0, 200) : ''}`;
}

function extractContent(data) {
  if (data && Array.isArray(data.choices) && data.choices[0]) {
    const m = data.choices[0].message;
    if (m && typeof m.content === 'string') return m.content;
    if (m && Array.isArray(m.content)) {
      const t = m.content.find((c) => c && c.type === 'text');
      if (t && t.text) return t.text;
    }
  }
  if (data && Array.isArray(data.content)) {
    const t = data.content.find((c) => c && c.type === 'text');
    if (t && t.text) return t.text;
  }
  return '';
}

function extractThinking(data) {
  if (data && Array.isArray(data.choices) && data.choices[0]) {
    const m = data.choices[0].message;
    if (m && typeof m.reasoning_content === 'string' && m.reasoning_content.trim()) {
      return m.reasoning_content.trim();
    }
    if (m && typeof m.reasoning === 'string' && m.reasoning.trim()) {
      return m.reasoning.trim();
    }
  }
  if (data && Array.isArray(data.content)) {
    const th = data.content.find((c) => c && c.type === 'thinking' && c.thinking);
    if (th && th.thinking) return String(th.thinking).trim();
  }
  return '';
}

// 多轮历史归一化：只保留有效文本对话，过滤运行中/排队/失败/取消与失败占位；
// 超长时从最近往前取，保证最近上下文优先（防止超出模型上下文窗口）。
const HTTP_HISTORY_MAX_MESSAGES = 20; // 最近 10 轮
const HTTP_HISTORY_MAX_CHARS = 12000;
const HTTP_MESSAGE_MAX_CHARS = 6000;
const FAILED_PLACEHOLDER_RE = /^(已停止。?|执行失败|请求失败|自定义引擎未配置|自定义引擎执行超时|自定义 HTTP 引擎请求超时|HTTP 接口返回了空内容)/;

function normalizeHistory(history, maxChars = HTTP_HISTORY_MAX_CHARS) {
  if (!Array.isArray(history) || !history.length) return [];
  const blockedStatus = new Set(['running', 'queued', 'error', 'cancelled']);
  const picked = [];
  let chars = 0;
  for (let i = history.length - 1; i >= 0 && picked.length < HTTP_HISTORY_MAX_MESSAGES; i -= 1) {
    const m = history[i];
    if (!m || typeof m !== 'object') continue;
    if (m.kind && m.kind !== 'text') continue;
    if (blockedStatus.has(m.status)) continue;
    const raw = typeof m.content === 'string' ? m.content.trim() : '';
    if (!raw) continue;
    const role = m.role === 'user' ? 'user' : m.role === 'bot' || m.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    if (role === 'assistant' && FAILED_PLACEHOLDER_RE.test(raw)) continue;
    const content = raw.length > HTTP_MESSAGE_MAX_CHARS ? raw.slice(0, HTTP_MESSAGE_MAX_CHARS) : raw;
    if (chars + content.length > maxChars) break;
    picked.unshift({ role, content });
    chars += content.length;
  }
  return picked;
}

// 去掉与当前 prompt 重复的最后一条用户消息（当前问话已由 prompt 单独传入）
function trimDuplicatePrompt(history, prompt) {
  const p = String(prompt || '').trim();
  if (!p || !history.length) return history;
  const last = history[history.length - 1];
  if (last && last.role === 'user' && last.content.trim() === p) return history.slice(0, -1);
  return history;
}

function isAnthropicUrl(baseUrl) {
  return /\/anthropic(?:\/|$)|\/v1\/messages$/i.test(String(baseUrl || '').trim());
}

function buildHttpRequest(engine, messages, maxTokens, effort) {
  let base = String(engine.baseUrl || '').trim().replace(/\/+$/, '');
  if (isAnthropicUrl(base)) {
    if (!/\/v1\/messages$/i.test(base)) base += '/v1/messages';
    const sysMsg = messages.find((m) => m.role === 'system');
    const chatMsgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    };
    if (engine.apiKey) headers['x-api-key'] = engine.apiKey;
    const body = {
      model: engine.model || 'deepseek-chat',
      max_tokens: maxTokens || 4096,
      messages: chatMsgs
    };
    if (sysMsg && sysMsg.content) body.system = sysMsg.content;
    return { url: base, headers, body, sentEffort: false };
  }
  if (!/\/chat\/completions$/i.test(base)) base += '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (engine.apiKey) headers['Authorization'] = 'Bearer ' + engine.apiKey;
  const body = { model: engine.model || undefined, messages, stream: true };
  if (engine.localOptions && typeof engine.localOptions === 'object') {
    if (Number.isFinite(Number(engine.localOptions.temperature))) {
      body.temperature = Number(engine.localOptions.temperature);
    }
    if (Number.isFinite(Number(engine.localOptions.top_p))) {
      body.top_p = Number(engine.localOptions.top_p);
    }
    if (Number.isFinite(Number(engine.localOptions.num_ctx)) && Number(engine.localOptions.num_ctx) > 0 && /:11434\b/i.test(base)) {
      body.options = { num_ctx: Number(engine.localOptions.num_ctx) };
    }
  }
  let sentEffort = false;
  const normEff = effort && String(effort).toLowerCase() === 'xhigh' ? 'high' : effort;
  if (normEff && /^(low|medium|high)$/i.test(normEff)) {
    body.reasoning_effort = normEff.toLowerCase();
    sentEffort = true;
  }
  if (maxTokens) body.max_tokens = maxTokens;
  return { url: base, headers, body, sentEffort };
}

function extractUsage(data) {
  if (!data || !data.usage || typeof data.usage !== 'object') return undefined;
  const u = data.usage;
  const input_tokens = Number(u.input_tokens ?? u.prompt_tokens ?? 0);
  const output_tokens = Number(u.output_tokens ?? u.completion_tokens ?? 0);
  if (input_tokens > 0 || output_tokens > 0) return { input_tokens, output_tokens };
  return undefined;
}

async function runHttpSingle(targetCfg, messages, { timeoutMs, signal, effort, onUpdate }) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const effectiveTimeoutMs = Number(timeoutMs || targetCfg.timeoutMs) > 0 ? Number(timeoutMs || targetCfg.timeoutMs) : 0;
  const timer = effectiveTimeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, effectiveTimeoutMs) : null;

  const doFetch = async (useEffort) => {
    const req = buildHttpRequest(targetCfg, messages, undefined, useEffort);
    const res = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: controller.signal
    });
    return { res, sentEffort: req.sentEffort };
  };

  try {
    let { res, sentEffort } = await doFetch(effort);
    if (res.status === 400 && sentEffort) {
      ({ res } = await doFetch(null));
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(httpErrorMessage(res.status, body));
      err.httpStatus = res.status;
      if (res.status === 402) { err.quota = true; err.billing = true; }
      if (res.status === 429 || res.status >= 500) err.retryable = true;
      throw err;
    }
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let textAcc = '';
      let thinkingAcc = '';
      let modelName = targetCfg.model || targetCfg.name || 'custom';
      let streamUsage;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const raw = trimmed.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;
          try {
            const obj = JSON.parse(raw);
            if (obj.model) modelName = obj.model;
            if (obj.usage) streamUsage = extractUsage(obj);
            const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
            if (delta) {
              if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
                thinkingAcc += delta.reasoning_content;
              }
              if (typeof delta.content === 'string' && delta.content) {
                textAcc += delta.content;
              }
              if (onUpdate && (delta.reasoning_content || delta.content)) {
                onUpdate({
                  content: textAcc,
                  thinking: thinkingAcc,
                  model: modelName,
                  live: textAcc ? '' : '推理输出中…'
                });
              }
            }
          } catch (e) {}
        }
      }
      if (!textAcc.trim()) throw new Error('HTTP 接口返回了空内容');
      return { text: textAcc, thinking: thinkingAcc, model: modelName, usage: streamUsage };
    }
    const data = await res.json().catch(() => ({}));
    const text = extractContent(data);
    if (!text) throw new Error('HTTP 接口返回了空内容');
    return {
      text,
      thinking: extractThinking(data),
      model: data.model || targetCfg.model || targetCfg.name || 'custom',
      usage: extractUsage(data)
    };
  } catch (e) {
    if (e && e.name === 'AbortError') {
      const err = new Error(timedOut ? '自定义 HTTP 引擎请求超时' : '已停止');
      err.cancelled = !timedOut;
      err.timeout = !!timedOut;
      err.retryable = !!timedOut;
      throw err;
    }
    if (e && !e.httpStatus && !e.cancelled && !e.billing) e.retryable = true;
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function runHttp(engine, { prompt, history, timeoutMs, signal, effort, onUpdate }) {
  const base = String(engine.baseUrl || '').trim();
  if (!base) throw new Error('自定义 HTTP 引擎缺少 Base URL');
  const messages = [];
  if (engine.systemPrompt) messages.push({ role: 'system', content: engine.systemPrompt });
  const prior = trimDuplicatePrompt(normalizeHistory(history), prompt);
  for (const m of prior) messages.push(m);
  messages.push({ role: 'user', content: prompt });

  const candidates = [engine];
  if (Array.isArray(engine.fallbacks)) {
    for (const fb of engine.fallbacks) {
      if (fb && String(fb.baseUrl || '').trim()) {
        candidates.push({
          ...engine,
          baseUrl: fb.baseUrl,
          apiKey: fb.apiKey !== undefined && fb.apiKey !== '' ? fb.apiKey : engine.apiKey,
          model: fb.model || engine.model,
          name: fb.label || engine.name
        });
      }
    }
  }

  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    try {
      return await runHttpSingle(candidates[i], messages, { timeoutMs, signal, effort, onUpdate });
    } catch (e) {
      lastErr = e;
      if (e && (e.cancelled || e.billing || e.httpStatus === 401 || !e.retryable)) {
        throw e;
      }
    }
  }
  throw lastErr || new Error('自定义 HTTP 引擎调用失败');
}

// 对外统一入口：run({ engine, prompt, history, cwd, timeoutMs, onUpdate, signal, readOnly, effort })
async function run(options) {
  const { engine, prompt, history, cwd, timeoutMs, onUpdate, signal, readOnly, effort } = options || {};
  let cfg = null;
  try {
    cfg = resolveEngine(engine);
    if (!cfg) throw new Error('自定义引擎未配置或已停用');
    let result;
    if (cfg.type === 'openai-http' || cfg.type === 'http') {
      result = await runHttp(cfg, { prompt, history, timeoutMs, signal, effort, onUpdate });
      return {
        status: 'ok',
        text: result.text,
        thinking: result.thinking || '',
        model: result.model || cfg.model || cfg.name,
        usage: result.usage,
        cancelled: false
      };
    }
    result = await runCli(cfg, { prompt, cwd, timeoutMs, onUpdate, signal, readOnly });
    return { status: 'ok', text: result.text, log: result.log, exitCode: result.exitCode, model: cfg.model || cfg.name, cancelled: false };
  } catch (e) {
    return {
      status: 'error',
      text: '',
      error: (e && e.message) || String(e),
      cancelled: !!(e && e.cancelled),
      timeout: !!(e && e.timeout),
      quota: !!(e && e.quota),
      billing: !!(e && e.billing),
      blocked: !!(e && e.blocked),
      model: (cfg && cfg.name) || 'custom'
    };
  }
}

// 连通性/可执行性自检，供前端「测试连接」按钮调用
async function testEngine(rawConfig) {
  const cfg = rawConfig || {};
  const type = cfg.type === 'openai-http' || cfg.type === 'http' ? 'openai-http' : 'cli';
  if (type === 'openai-http') {
    if (!cfg.baseUrl) return { ok: false, error: '缺少 Base URL' };
    try {
      const t0 = Date.now();
      let supportsEffort = false;
      const reqEffort = buildHttpRequest(cfg, [{ role: 'user', content: 'ping' }], 4, 'low');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      let res = await fetch(reqEffort.url, {
        method: 'POST',
        headers: reqEffort.headers,
        body: JSON.stringify(reqEffort.body),
        signal: ctrl.signal
      });
      if (res.ok && reqEffort.sentEffort) {
        supportsEffort = true;
      } else if (res.status === 400 && reqEffort.sentEffort) {
        const reqPlain = buildHttpRequest(cfg, [{ role: 'user', content: 'ping' }], 4, null);
        res = await fetch(reqPlain.url, {
          method: 'POST',
          headers: reqPlain.headers,
          body: JSON.stringify(reqPlain.body),
          signal: ctrl.signal
        });
      }
      clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { ok: false, latencyMs, error: httpErrorMessage(res.status, body) };
      }
      return {
        ok: true,
        latencyMs,
        supportsEffort,
        detail: `连接成功 · ${latencyMs}ms${supportsEffort ? ' · 支持思考调节' : ''}`
      };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }
  // CLI 类型
  const exe = String(cfg.command || '').trim();
  if (!exe) return { ok: false, error: '缺少可执行文件路径' };
  if (!fs.existsSync(exe)) return { ok: false, error: '找不到可执行文件：' + exe };
  return await new Promise((resolve) => {
    const workdir = cfg.workdir || os.tmpdir();
    const isShell = /\.(cmd|bat)$/i.test(exe);
    let child;
    try {
      child = spawn(exe, ['--help'], {
        cwd: workdir,
        shell: isShell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(cfg.env && typeof cfg.env === 'object' ? cfg.env : {}) }
      });
    } catch (e) {
      resolve({ ok: false, error: (e && e.message) || String(e) });
      return;
    }
    let out = '';
    const timer = setTimeout(() => {
      killChildTree(child);
      resolve({ ok: true, detail: '可执行文件有效（--help 未在 8 秒内返回，但进程可启动）' });
    }, 8000);
    child.stdout.on('data', (d) => { out += d.toString(); if (out.length > 4000) out = out.slice(-4000); });
    child.stderr.on('data', () => {});
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: '无法启动：' + ((e && e.message) || String(e)) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: true, detail: '可执行文件有效（退出码 ' + code + '）' });
    });
  });
}

module.exports = { run, testEngine, resolveEngine, isCustomEngine };

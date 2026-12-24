const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const store = require('./store.cjs');

const activePulls = new Map();

function normalizeRootUrl(raw, defaultUrl = 'http://127.0.0.1:11434') {
  let u = String(raw || '').trim();
  if (!u) return defaultUrl;
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  u = u.replace(/\/+$/, '');
  u = u.replace(/\/(?:v1|api)$/i, '');
  return u;
}

function normalizeOpenAIV1Url(raw, defaultUrl = 'http://127.0.0.1:11434/v1') {
  let u = String(raw || '').trim();
  if (!u) return defaultUrl;
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  u = u.replace(/\/+$/, '');
  if (!/\/v1$/i.test(u)) {
    u = u.replace(/\/api$/i, '') + '/v1';
  }
  return u;
}

function isLocalUrl(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return false;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') {
      return true;
    }
    if (/^192\.168\.\d+\.\d+$/.test(host) || /^10\.\d+\.\d+\.\d+$/.test(host)) return true;
    const m172 = /^172\.(\d+)\.\d+\.\d+$/.exec(host);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
    return false;
  } catch (e) {
    return /127\.0\.0\.1|localhost|0\.0\.0\.0/.test(s);
  }
}

async function fetchJson(url, opts = {}, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (opts.signal) {
    opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  try {
    const res = await fetch(url, {
      ...opts,
      signal: controller.signal
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {}
    return { ok: res.ok, status: res.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

// 轻量快速探测，用于 engines:status 和端口扫描
async function probeLocalFast(baseUrl, timeoutMs = 450) {
  const raw = String(baseUrl || '').trim();
  if (!raw) return { ok: false, latencyMs: 0 };
  const root = normalizeRootUrl(raw);
  const v1 = normalizeOpenAIV1Url(raw);
  const isOllamaPort = /:11434\b/i.test(raw) || /ollama/i.test(raw);
  const candidates = isOllamaPort
    ? [`${root}/api/tags`, `${v1}/models`]
    : [`${v1}/models`, `${root}/api/tags`, root];

  const t0 = Date.now();
  for (const url of candidates) {
    try {
      const r = await fetchJson(url, { method: 'GET' }, timeoutMs);
      if (r.ok || (r.status > 0 && r.status < 500)) {
        return { ok: true, latencyMs: Math.max(1, Date.now() - t0), url };
      }
    } catch (e) {}
  }
  return { ok: false, latencyMs: 0 };
}

function findOllamaExe() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
    path.join(store.userHome(), 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe'),
    'C:\\Program Files\\Ollama\\ollama.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch (e) {}
  }
  return new Promise((resolve) => {
    execFile('where.exe', ['ollama'], { encoding: 'utf8', timeout: 1200, windowsHide: true }, (err, stdout) => {
      if (!err && stdout) {
        const hit = stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find((p) => p && fs.existsSync(p));
        if (hit) return resolve(hit);
      }
      resolve('');
    });
  });
}

async function probeOllama(baseUrl) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const exePath = await Promise.resolve(findOllamaExe());
  const t0 = Date.now();
  let running = false;
  let version = '';
  let models = [];
  let runningModels = [];
  let error = '';

  try {
    const verRes = await fetchJson(`${root}/api/version`, { method: 'GET' }, 1500);
    if (verRes.ok) {
      running = true;
      version = (verRes.data && verRes.data.version) || '';
    }
  } catch (e) {
    error = e && e.name === 'AbortError' ? '连接超时' : '服务未启动或不可达';
  }

  const latencyMs = running ? Math.max(1, Date.now() - t0) : 0;

  if (running) {
    const [tagsRes, psRes] = await Promise.all([
      fetchJson(`${root}/api/tags`, { method: 'GET' }, 2500).catch(() => ({ ok: false, data: null })),
      fetchJson(`${root}/api/ps`, { method: 'GET' }, 2000).catch(() => ({ ok: false, data: null }))
    ]);
    if (tagsRes.ok && tagsRes.data && Array.isArray(tagsRes.data.models)) {
      models = tagsRes.data.models.map((m) => ({
        name: m.name || m.model || '',
        model: m.model || m.name || '',
        size: Number(m.size || 0),
        modifiedAt: m.modified_at || '',
        digest: m.digest || '',
        family: (m.details && m.details.family) || '',
        families: (m.details && Array.isArray(m.details.families) ? m.details.families : []),
        parameterSize: (m.details && m.details.parameter_size) || '',
        quantization: (m.details && m.details.quantization_level) || '',
        format: (m.details && m.details.format) || ''
      }));
    }
    if (psRes.ok && psRes.data && Array.isArray(psRes.data.models)) {
      runningModels = psRes.data.models.map((m) => ({
        name: m.name || m.model || '',
        model: m.model || m.name || '',
        size: Number(m.size || 0),
        sizeVram: Number(m.size_vram || 0),
        expiresAt: m.expires_at || '',
        family: (m.details && m.details.family) || '',
        parameterSize: (m.details && m.details.parameter_size) || '',
        quantization: (m.details && m.details.quantization_level) || ''
      }));
    }
  }

  const runningMap = new Map(runningModels.map((rm) => [rm.name, rm]));
  models = models.map((m) => {
    const rm = runningMap.get(m.name);
    return {
      ...m,
      isRunning: Boolean(rm),
      sizeVram: rm ? rm.sizeVram : 0,
      expiresAt: rm ? rm.expiresAt : ''
    };
  });

  return {
    running,
    baseUrl: root,
    openAIBaseUrl: `${root}/v1`,
    version,
    exePath: exePath || '',
    cliInstalled: Boolean(exePath),
    latencyMs,
    models,
    runningModels,
    error: running ? '' : error
  };
}

function findOllamaAppExe(cliExePath) {
  const candidates = [
    cliExePath ? path.join(path.dirname(cliExePath), 'ollama app.exe') : '',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama app.exe'),
    path.join(store.userHome(), 'AppData', 'Local', 'Programs', 'Ollama', 'ollama app.exe'),
    'C:\\Program Files\\Ollama\\ollama app.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch (e) {}
  }
  return '';
}

let managedOllamaChild = null;

async function startOllama(baseUrl) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const current = await probeOllama(root);
  if (current.running) return { ok: true, alreadyRunning: true, ...current };

  const exePath = await Promise.resolve(findOllamaExe());
  const appExePath = findOllamaAppExe(exePath);
  if (!exePath && !appExePath) {
    return { ok: false, error: '未在本机找到 ollama.exe，请先安装 Ollama', ...current };
  }

  try {
    const parsed = new URL(root);
    const hostEnv = parsed.host;
    const isDefaultHost = /^(127\.0\.0\.1|localhost):11434$/i.test(hostEnv);
    if (process.platform === 'win32' && appExePath && isDefaultHost) {
      // 优先使用官方 GUI 托盘版 ollama app.exe，内部以 CREATE_NO_WINDOW 管理 runner，全程零黑框
      const child = spawn(appExePath, [], {
        detached: true,
        windowsHide: false,
        stdio: 'ignore'
      });
      child.unref();
    } else {
      // 关键：Windows 下禁止对控制台程序设 detached: true，否则子进程 ollama runner 会不断弹出黑框
      const child = spawn(exePath, ['serve'], {
        detached: false,
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, OLLAMA_HOST: hostEnv }
      });
      managedOllamaChild = child;
      child.on('exit', () => {
        if (managedOllamaChild === child) managedOllamaChild = null;
      });
    }
  } catch (e) {
    return { ok: false, error: e.message || '启动 Ollama 失败', ...current };
  }

  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setTimeout(r, 350));
    const check = await probeOllama(root);
    if (check.running) return { ok: true, started: true, ...check };
  }

  const finalCheck = await probeOllama(root);
  return {
    ok: finalCheck.running,
    error: finalCheck.running ? '' : 'Ollama 进程已拉起，但端口暂未就绪，请稍后刷新',
    ...finalCheck
  };
}

async function restartOllama(baseUrl) {
  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      execFile('taskkill', ['/IM', 'ollama app.exe', '/IM', 'ollama.exe', '/F'], { windowsHide: true }, () =>
        resolve()
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 450));
  }
  return startOllama(baseUrl);
}

async function probeOpenAIEndpoints(extraUrls = []) {
  const presets = [
    { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', kind: 'ollama' },
    { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', kind: 'openai-http' },
    { id: 'vllm', name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1', kind: 'openai-http' },
    { id: 'llamacpp', name: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1', kind: 'openai-http' }
  ];

  const seen = new Set(presets.map((p) => normalizeOpenAIV1Url(p.baseUrl).toLowerCase()));
  const customEngines = store.listCustomEngines().filter((e) => e.type === 'openai-http' && e.baseUrl && isLocalUrl(e.baseUrl));
  for (const ce of customEngines) {
    const v1 = normalizeOpenAIV1Url(ce.baseUrl);
    const key = v1.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      presets.push({ id: `ce-${ce.id}`, name: ce.name || '自定义本地端点', baseUrl: v1, kind: 'openai-http' });
    }
  }
  for (const raw of extraUrls || []) {
    if (!raw) continue;
    const v1 = normalizeOpenAIV1Url(raw);
    const key = v1.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      presets.push({ id: `custom-${seen.size}`, name: '自定义端点', baseUrl: v1, kind: 'openai-http' });
    }
  }

  const results = await Promise.all(
    presets.map(async (ep) => {
      const t0 = Date.now();
      try {
        const res = await fetchJson(`${ep.baseUrl}/models`, { method: 'GET' }, 700);
        const latencyMs = Math.max(1, Date.now() - t0);
        if (res.ok && res.data) {
          const list = Array.isArray(res.data.data)
            ? res.data.data.map((m) => m.id || m.name).filter(Boolean)
            : Array.isArray(res.data.models)
            ? res.data.models.map((m) => m.id || m.name).filter(Boolean)
            : [];
          return { ...ep, online: true, latencyMs, models: list };
        }
        return { ...ep, online: false, latencyMs: 0, models: [] };
      } catch (e) {
        return { ...ep, online: false, latencyMs: 0, models: [] };
      }
    })
  );
  return results;
}

async function showModel(baseUrl, name) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const res = await fetchJson(
    `${root}/api/show`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    },
    3000
  );
  if (!res.ok || !res.data) {
    throw new Error((res.data && res.data.error) || `读取模型详情失败（${res.status}）`);
  }
  const d = res.data;
  const modelInfo = d.model_info && typeof d.model_info === 'object' ? d.model_info : {};
  let contextLength = null;
  for (const [k, v] of Object.entries(modelInfo)) {
    if (/context_length$/i.test(k) && Number.isFinite(Number(v))) {
      contextLength = Number(v);
      break;
    }
  }
  return {
    name,
    modelfile: d.modelfile || '',
    parameters: d.parameters || '',
    template: d.template || '',
    system: d.system || '',
    details: d.details || {},
    contextLength
  };
}

async function warmupModel(baseUrl, name, keepAlive = '10m') {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const t0 = Date.now();
  const res = await fetchJson(
    `${root}/api/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, prompt: '', keep_alive: keepAlive })
    },
    60000
  );
  if (!res.ok) {
    throw new Error((res.data && res.data.error) || `预热加载失败（${res.status}）`);
  }
  return { ok: true, name, durationMs: Math.max(1, Date.now() - t0) };
}

async function unloadModel(baseUrl, name) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const res = await fetchJson(
    `${root}/api/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, prompt: '', keep_alive: 0 })
    },
    10000
  );
  if (!res.ok) {
    throw new Error((res.data && res.data.error) || `卸载模型失败（${res.status}）`);
  }
  return { ok: true, name };
}

async function deleteModel(baseUrl, name) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const res = await fetchJson(
    `${root}/api/delete`,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    },
    10000
  );
  if (!res.ok) {
    throw new Error((res.data && res.data.error) || `删除模型失败（${res.status}）`);
  }
  return { ok: true, name };
}

async function pullModel(baseUrl, name, pullId, onProgress) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const modelName = String(name || '').trim();
  if (!modelName) throw new Error('请输入要拉取的模型名称（如 qwen3:8b）');

  const id = pullId || `pull-${Date.now()}`;
  const controller = new AbortController();
  activePulls.set(id, controller);

  let lastEmit = 0;
  const emit = (payload, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < 80) return;
    lastEmit = now;
    if (onProgress) onProgress({ type: 'local-model-pull', pullId: id, name: modelName, ...payload });
  };

  try {
    emit({ phase: 'starting', status: '正在连接模型仓库…', completed: 0, total: 0, percent: 0 }, true);
    const res = await fetch(`${root}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelName, stream: true }),
      signal: controller.signal
    });

    if (!res.ok || !res.body) {
      const txt = await res.text().catch(() => '');
      throw new Error(txt || `拉取请求失败（${res.status}）`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let lastStatus = '';
    let lastPercent = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s) continue;
        try {
          const obj = JSON.parse(s);
          if (obj.error) throw new Error(obj.error);
          const total = Number(obj.total || 0);
          const completed = Number(obj.completed || 0);
          const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : lastPercent;
          if (total > 0) lastPercent = percent;
          lastStatus = obj.status || lastStatus;
          emit(
            {
              phase: obj.status === 'success' ? 'done' : 'downloading',
              status: lastStatus,
              digest: obj.digest || '',
              completed,
              total,
              percent
            },
            obj.status === 'success'
          );
        } catch (parseErr) {
          if (parseErr && parseErr.message && !parseErr.message.includes('JSON')) {
            throw parseErr;
          }
        }
      }
    }

    emit({ phase: 'done', status: '拉取完成', percent: 100 }, true);
    return { ok: true, pullId: id, name: modelName };
  } catch (err) {
    const cancelled = err && err.name === 'AbortError';
    emit(
      {
        phase: cancelled ? 'cancelled' : 'error',
        status: cancelled ? '已取消拉取' : err.message || '拉取失败',
        error: cancelled ? '' : err.message || '拉取失败'
      },
      true
    );
    return { ok: false, cancelled, pullId: id, name: modelName, error: cancelled ? '已取消' : err.message };
  } finally {
    activePulls.delete(id);
  }
}

function cancelPull(pullId) {
  const ctrl = activePulls.get(pullId);
  if (!ctrl) return { ok: false };
  ctrl.abort();
  activePulls.delete(pullId);
  return { ok: true };
}

async function benchmarkModel(baseUrl, name, prompt, options = {}) {
  const root = normalizeRootUrl(baseUrl, 'http://127.0.0.1:11434');
  const testPrompt = String(prompt || '').trim() || '请用一句话简明介绍你自己，并给出一个 Python 快速排序示例。';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  const t0 = Date.now();
  let ttftMs = 0;
  let text = '';
  let evalCount = 0;
  let evalDurationNs = 0;
  let promptEvalCount = 0;
  let loadDurationNs = 0;

  try {
    const reqOptions = {};
    if (Number.isFinite(Number(options.numCtx)) && Number(options.numCtx) > 0) {
      reqOptions.num_ctx = Number(options.numCtx);
    }
    if (Number.isFinite(Number(options.temperature))) {
      reqOptions.temperature = Number(options.temperature);
    }
    const res = await fetch(`${root}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: name,
        messages: [{ role: 'user', content: testPrompt }],
        stream: true,
        options: Object.keys(reqOptions).length ? reqOptions : undefined
      }),
      signal: controller.signal
    });
    if (!res.ok || !res.body) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(errTxt || `测速请求失败（${res.status}）`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s) continue;
        try {
          const obj = JSON.parse(s);
          if (obj.error) throw new Error(obj.error);
          const content = obj.message && obj.message.content ? obj.message.content : '';
          if (content) {
            if (!ttftMs) ttftMs = Math.max(1, Date.now() - t0);
            text += content;
          }
          if (obj.done) {
            evalCount = Number(obj.eval_count || 0);
            evalDurationNs = Number(obj.eval_duration || 0);
            promptEvalCount = Number(obj.prompt_eval_count || 0);
            loadDurationNs = Number(obj.load_duration || 0);
          }
        } catch (e) {
          if (e && e.message && !e.message.includes('JSON')) throw e;
        }
      }
    }

    const totalMs = Math.max(1, Date.now() - t0);
    const tokensPerSec =
      evalCount > 0 && evalDurationNs > 0
        ? Math.round((evalCount / (evalDurationNs / 1e9)) * 10) / 10
        : text.length > 0
        ? Math.round((Math.max(1, text.length / 2.2) / (totalMs / 1000)) * 10) / 10
        : 0;

    return {
      ok: true,
      name,
      ttftMs: ttftMs || totalMs,
      totalMs,
      loadMs: loadDurationNs > 0 ? Math.round(loadDurationNs / 1e6) : 0,
      evalCount,
      promptEvalCount,
      tokensPerSec,
      preview: text.trim().slice(0, 600)
    };
  } finally {
    clearTimeout(timer);
  }
}

function bindOrCreateBot({ baseUrl, model, botId, botName, role, systemPrompt, numCtx, temperature }) {
  const v1Url = normalizeOpenAIV1Url(baseUrl, 'http://127.0.0.1:11434/v1');
  const modelName = String(model || '').trim();
  if (!modelName) throw new Error('请先选择要绑定的本地模型');

  const existingEngines = store.listCustomEngines();
  let targetBot = botId ? store.listBots().find((b) => b.id === botId) : null;
  let targetEngine = null;

  if (targetBot && typeof targetBot.engine === 'string' && targetBot.engine.startsWith('custom:')) {
    const eid = targetBot.engine.slice('custom:'.length);
    targetEngine = existingEngines.find((e) => e.id === eid) || null;
  }
  if (!targetEngine) {
    const normV1 = v1Url.toLowerCase();
    targetEngine = existingEngines.find(
      (e) =>
        e.type === 'openai-http' &&
        normalizeOpenAIV1Url(e.baseUrl || '').toLowerCase() === normV1 &&
        (!e.model || e.model === modelName)
    );
  }

  const localOptions = {};
  if (Number.isFinite(Number(numCtx)) && Number(numCtx) > 0) localOptions.num_ctx = Number(numCtx);
  if (Number.isFinite(Number(temperature))) localOptions.temperature = Number(temperature);

  const enginePatch = {
    name: targetEngine?.name || `Ollama (${modelName})`,
    type: 'openai-http',
    enabled: true,
    description: '本地私有模型推理引擎',
    baseUrl: v1Url,
    apiKey: targetEngine?.apiKey || '',
    model: modelName,
    systemPrompt: systemPrompt !== undefined ? String(systemPrompt || '') : targetEngine?.systemPrompt || '',
    localOptions: Object.keys(localOptions).length ? localOptions : targetEngine?.localOptions
  };

  if (targetEngine) {
    targetEngine = store.updateCustomEngine(targetEngine.id, enginePatch);
  } else {
    targetEngine = store.addCustomEngine(enginePatch);
  }

  const engineKey = `custom:${targetEngine.id}`;

  if (targetBot) {
    targetBot = store.updateBot(targetBot.id, {
      engine: engineKey,
      model: modelName,
      hidden: false,
      ...(role ? { role } : {})
    });
  } else {
    const cleanTag = modelName.replace(/:latest$/i, '');
    targetBot = store.addBot({
      name: String(botName || '').trim() || `Ollama · ${cleanTag}`,
      role: String(role || '').trim() || '本地离线隐私模型',
      color: '#ea580c',
      blob: 3,
      planetPreset: 'obsidian_lava',
      planetRing: false,
      engine: engineKey,
      model: modelName,
      effort: 'medium'
    });
  }

  store.flush();
  return {
    ok: true,
    bot: targetBot,
    engine: targetEngine,
    bots: store.listBots(),
    settings: store.settings()
  };
}

module.exports = {
  isLocalUrl,
  normalizeRootUrl,
  normalizeOpenAIV1Url,
  probeLocalFast,
  probeOllama,
  startOllama,
  restartOllama,
  probeOpenAIEndpoints,
  showModel,
  warmupModel,
  unloadModel,
  deleteModel,
  pullModel,
  cancelPull,
  benchmarkModel,
  bindOrCreateBot
};

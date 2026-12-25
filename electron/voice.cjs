'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const store = require('./store.cjs');

const MODELS = [
  { id: 'tiny', label: 'tiny（极速 ~75MB）', desc: '体积最小，适合老电脑快速试用' },
  { id: 'base', label: 'base（轻量 ~145MB）', desc: '轻快均衡，适合普通 CPU 电脑' },
  { id: 'small', label: 'small（推荐 ~460MB）', desc: '速度与中英混说准确率最佳平衡' },
  { id: 'medium', label: 'medium（高准 ~1.5GB）', desc: '更稳的中英混说，建议 GPU 使用' },
  { id: 'large-v3-turbo', label: 'large-v3-turbo（旗舰 ~1.6GB）', desc: '近乎满血准确率，RTX GPU 极速' }
];

const IDLE_UNLOAD_MS = 30 * 60 * 1000;

let worker = null;
let workerReady = false;
let workerState = 'idle'; // idle | loading | ready | error
let workerInfo = { model: '', device: '', computeType: '', lastError: '' };
let pending = new Map();
let seq = 0;
let idleTimer = null;
let stdoutBuf = '';
let installing = false;
let emit = () => {};

function setEmitter(fn) {
  emit = typeof fn === 'function' ? fn : () => {};
}

function getVoiceConfig() {
  const s = store.settings() || {};
  const v = s.voice || {};
  return {
    enabled: v.enabled !== false,
    engine: v.engine || 'faster-whisper',
    pythonPath: String(v.pythonPath || '').trim(),
    model: String(v.model || 'small').trim() || 'small',
    language: String(v.language || 'zh').trim() || 'zh',
    device: String(v.device || 'auto').trim() || 'auto',
    hotkey: String(v.hotkey || 'Alt+V').trim() || 'Alt+V',
    initialPrompt:
      typeof v.initialPrompt === 'string'
        ? v.initialPrompt
        : '以下是普通话与英文技术词汇混合的语音，包含：GrokBot, Claude, Codex, Antigravity, DeepSeek, Ollama, GitHub, API, JSON, TypeScript, React, Electron, CSS, HTML, Token, 402。'
  };
}

function systemProxyEnv() {
  const keys = Object.keys(process.env);
  if (keys.some((k) => /^https?_proxy$/i.test(k) && process.env[k])) return {};
  if (process.platform !== 'win32') return {};
  try {
    const raw = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', windowsHide: true, timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const en = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(raw);
    if (!en || parseInt(en[1], 16) !== 1) return {};
    const sv = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(raw);
    if (!sv) return {};
    const val = sv[1].trim();
    const withScheme = (u) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : `http://${u}`);
    let httpUrl = '';
    let httpsUrl = '';
    if (!val.includes('=')) {
      httpUrl = withScheme(val);
      httpsUrl = httpUrl;
    } else {
      for (const part of val.split(';')) {
        const i = part.indexOf('=');
        if (i <= 0) continue;
        const k = part.slice(0, i).trim().toLowerCase();
        const u = part.slice(i + 1).trim();
        if (k === 'http' && u) httpUrl = withScheme(u);
        if (k === 'https' && u) httpsUrl = withScheme(u);
      }
      if (!httpUrl) httpUrl = httpsUrl;
      if (!httpsUrl) httpsUrl = httpUrl;
    }
    if (!httpUrl && !httpsUrl) return {};
    return {
      HTTP_PROXY: httpUrl,
      http_proxy: httpUrl,
      HTTPS_PROXY: httpsUrl,
      https_proxy: httpsUrl,
      NO_PROXY: '127.0.0.1,localhost,::1'
    };
  } catch (e) {
    return {};
  }
}

function voiceRuntimeDir() {
  const base = store.dataDir ? path.dirname(store.dataDir()) : os.tmpdir();
  const dir = path.join(base, 'voice');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function modelsDir() {
  const dir = path.join(voiceRuntimeDir(), 'models');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 打包后 app.asar 内的 .py 无法被外部 python.exe 直接读取，启动时同步复制到 userData/voice/
function ensureWorkerScript() {
  const src = path.join(__dirname, 'voice_worker.py');
  const dst = path.join(voiceRuntimeDir(), 'voice_worker.py');
  const srcBuf = fs.readFileSync(src);
  let needCopy = true;
  if (fs.existsSync(dst)) {
    try {
      const dstBuf = fs.readFileSync(dst);
      needCopy = !srcBuf.equals(dstBuf);
    } catch (e) {}
  }
  if (needCopy) fs.writeFileSync(dst, srcBuf);
  return dst;
}

function resolvePython(customPath = '') {
  const cfg = customPath || getVoiceConfig().pythonPath;
  if (cfg && fs.existsSync(cfg)) return cfg;
  const home = store.userHome ? store.userHome() : os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const candidates = [];
  if (process.platform === 'win32') {
    const pyRoot = path.join(localAppData, 'Programs', 'Python');
    if (fs.existsSync(pyRoot)) {
      try {
        for (const d of fs.readdirSync(pyRoot).sort().reverse()) {
          const p = path.join(pyRoot, d, 'python.exe');
          if (fs.existsSync(p)) candidates.push(p);
        }
      } catch (e) {}
    }
    try {
      const out = execFileSync('where.exe', ['python'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      for (const line of out.split(/\r?\n/)) {
        const p = line.trim();
        if (p && !/WindowsApps\\python\.exe$/i.test(p) && fs.existsSync(p)) candidates.push(p);
      }
    } catch (e) {}
  } else {
    candidates.push('/usr/bin/python3', '/usr/local/bin/python3');
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return '';
}

function listDownloadedModels() {
  const dir = modelsDir();
  const found = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      const m = /^models--Systran--faster-whisper-(.+)$/i.exec(name);
      if (m) {
        const snaps = path.join(dir, name, 'snapshots');
        if (fs.existsSync(snaps)) found.push(m[1]);
      }
    }
  } catch (e) {}
  return found;
}

function probeStatus() {
  const cfg = getVoiceConfig();
  const pythonPath = resolvePython(cfg.pythonPath);
  const downloadedModels = listDownloadedModels();
  const base = {
    pythonPath,
    pythonVersion: '',
    fasterWhisperInstalled: false,
    fasterWhisperVersion: '',
    cudaDevices: 0,
    downloadedModels,
    modelsDir: modelsDir(),
    availableModels: MODELS,
    workerState,
    workerModel: workerInfo.model,
    workerDevice: workerInfo.device,
    workerComputeType: workerInfo.computeType,
    lastError: workerInfo.lastError,
    installing,
    config: cfg
  };
  if (!pythonPath) return { ...base, lastError: base.lastError || '未检测到 Python 3 环境' };
  try {
    const script = [
      'import ctypes, json, os, site, sys',
      'if sys.platform == "win32":',
      '  roots = list(site.getsitepackages() or [])',
      '  us = site.getusersitepackages()',
      '  if us: roots.append(us)',
      '  for r in roots:',
      '    nv = os.path.join(r, "nvidia")',
      '    if os.path.isdir(nv):',
      '      for sub in os.listdir(nv):',
      '        bd = os.path.join(nv, sub, "bin")',
      '        if os.path.isdir(bd):',
      '          try: os.add_dll_directory(bd)',
      '          except Exception: pass',
      '          os.environ["PATH"] = bd + os.pathsep + os.environ.get("PATH", "")',
      'out = {"py": sys.version.split()[0], "fw": None, "cuda": 0, "cublas": False}',
      'try:',
      '  import faster_whisper',
      '  out["fw"] = getattr(faster_whisper, "__version__", "installed")',
      'except Exception:',
      '  pass',
      'try:',
      '  import ctranslate2',
      '  cnt = int(ctranslate2.get_cuda_device_count() or 0)',
      '  ok = cnt > 0',
      '  if ok and sys.platform == "win32":',
      '    try:',
      '      ctypes.WinDLL("cublas64_12.dll")',
      '      out["cublas"] = True',
      '    except OSError:',
      '      ok = False',
      '  out["cuda"] = cnt if ok else 0',
      'except Exception:',
      '  pass',
      'print(json.dumps(out))'
    ].join('\n');
    const raw = execFileSync(pythonPath, ['-c', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const parsed = JSON.parse(String(raw || '').trim().split(/\r?\n/).pop() || '{}');
    return {
      ...base,
      pythonVersion: parsed.py || '',
      fasterWhisperInstalled: Boolean(parsed.fw),
      fasterWhisperVersion: parsed.fw || '',
      cudaDevices: Number(parsed.cuda) || 0
    };
  } catch (e) {
    return {
      ...base,
      lastError: (e && e.message) || 'Python 环境探测失败'
    };
  }
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    unload().catch(() => {});
  }, IDLE_UNLOAD_MS);
  if (typeof idleTimer.unref === 'function') idleTimer.unref();
}

function failAllPending(err) {
  for (const [, p] of pending.entries()) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  pending.clear();
}

function ensureWorker() {
  if (worker && !worker.killed && worker.exitCode === null && workerReady) {
    return Promise.resolve(worker);
  }
  if (worker && !worker.killed && worker.exitCode === null) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('语音引擎启动超时')), 25000);
      const check = () => {
        if (workerReady && worker) {
          clearTimeout(t);
          resolve(worker);
        } else if (!worker || worker.exitCode !== null) {
          clearTimeout(t);
          reject(new Error(workerInfo.lastError || '语音引擎启动失败'));
        } else {
          setTimeout(check, 80);
        }
      };
      check();
    });
  }

  const py = resolvePython();
  if (!py) return Promise.reject(new Error('未检测到 Python 3，请先安装 Python 或在「设置 → 语音输入」指定路径'));
  const scriptPath = ensureWorkerScript();

  return new Promise((resolve, reject) => {
    stdoutBuf = '';
    workerReady = false;
    workerState = 'loading';
    workerInfo.lastError = '';
    let settled = false;

    const child = spawn(py, ['-u', scriptPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...systemProxyEnv(),
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
        KMP_DUPLICATE_LIB_OK: 'TRUE'
      }
    });
    worker = child;

    const startupTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        workerState = 'error';
        workerInfo.lastError = '语音引擎启动超时';
        reject(new Error(workerInfo.lastError));
      }
    }, 25000);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (e) {
          continue;
        }
        if (msg.event === 'ready') {
          workerReady = true;
          workerState = workerInfo.model ? 'ready' : 'idle';
          if (!settled) {
            settled = true;
            clearTimeout(startupTimer);
            resolve(child);
          }
          emit({ type: 'voice:progress', phase: 'worker_ready', cuda: Boolean(msg.cuda) });
          continue;
        }
        if (msg.event === 'status') {
          workerState = 'loading';
          emit({ type: 'voice:progress', ...msg });
          continue;
        }
        if (msg.event === 'fallback') {
          emit({ type: 'voice:progress', phase: 'fallback', ...msg });
          continue;
        }
        if (msg.id && pending.has(msg.id)) {
          const item = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(item.timer);
          if (msg.ok) {
            if (msg.model) workerInfo.model = msg.model;
            if (msg.device) workerInfo.device = msg.device;
            if (msg.compute_type) workerInfo.computeType = msg.compute_type;
            if (msg.model) workerState = 'ready';
            item.resolve(msg);
          } else {
            workerInfo.lastError = msg.error || '语音识别失败';
            item.reject(new Error(workerInfo.lastError));
          }
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const s = String(chunk || '').trim();
      if (s) {
        emit({ type: 'voice:progress', phase: 'log', message: s.slice(-260) });
      }
    });

    child.on('error', (err) => {
      clearTimeout(startupTimer);
      workerReady = false;
      workerState = 'error';
      workerInfo.lastError = err.message;
      if (worker === child) worker = null;
      failAllPending(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(startupTimer);
      workerReady = false;
      if (worker === child) {
        worker = null;
        workerInfo.model = '';
        workerInfo.device = '';
        workerInfo.computeType = '';
        workerState = code && code !== 0 ? 'error' : 'idle';
      }
      failAllPending(new Error('语音引擎进程已退出'));
      if (!settled) {
        settled = true;
        reject(new Error(workerInfo.lastError || `语音引擎退出 (code=${code})`));
      }
    });
  });
}

async function sendCmd(payload, timeoutMs = 180000) {
  const child = await ensureWorker();
  resetIdleTimer();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('语音识别/模型加载超时'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      reject(e);
    }
  });
}

async function preload(opts = {}) {
  const cfg = getVoiceConfig();
  const model = opts.model || cfg.model;
  const device = opts.device || cfg.device;
  emit({ type: 'voice:progress', phase: 'loading', model, device, message: `正在加载/下载模型 ${model}…` });
  const res = await sendCmd(
    { cmd: 'load', model, device, download_root: modelsDir() },
    600000
  );
  workerState = 'ready';
  workerInfo = {
    model: res.model || model,
    device: res.device || '',
    computeType: res.compute_type || '',
    lastError: ''
  };
  emit({
    type: 'voice:progress',
    phase: 'ready',
    model: workerInfo.model,
    device: workerInfo.device,
    computeType: workerInfo.computeType,
    message: `模型 ${workerInfo.model} 已就绪（${workerInfo.device}${workerInfo.computeType ? ' / ' + workerInfo.computeType : ''}）`
  });
  return { ok: true, ...workerInfo, downloadedModels: listDownloadedModels() };
}

async function transcribe({ wavBase64, durationMs = 0, peak = 1 } = {}) {
  const cfg = getVoiceConfig();
  if (!cfg.enabled) throw new Error('语音输入已在设置中关闭');
  if (Number(durationMs) > 0 && Number(durationMs) < 250) {
    return { ok: true, text: '', skipped: 'too_short' };
  }
  if (Number(peak) >= 0 && Number(peak) < 0.004) {
    return { ok: true, text: '', skipped: 'too_quiet' };
  }
  const cleanB64 = String(wavBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!cleanB64) return { ok: true, text: '', skipped: 'empty' };
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length < 256) return { ok: true, text: '', skipped: 'too_small' };

  const tmpWav = path.join(os.tmpdir(), `grokbot-voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
  fs.writeFileSync(tmpWav, buf);
  try {
    const res = await sendCmd(
      {
        cmd: 'transcribe',
        wav_path: tmpWav,
        model: cfg.model,
        device: cfg.device,
        language: cfg.language,
        initial_prompt: cfg.initialPrompt,
        download_root: modelsDir()
      },
      180000
    );
    return {
      ok: true,
      text: res.text || '',
      language: res.language || '',
      durationSec: res.duration_sec || 0,
      elapsedMs: res.elapsed_ms || 0,
      device: res.device || '',
      computeType: res.compute_type || '',
      model: res.model || cfg.model
    };
  } finally {
    try { fs.unlinkSync(tmpWav); } catch (e) {}
  }
}

async function installDeps() {
  if (installing) return { ok: false, error: '正在安装依赖，请稍候…' };
  const py = resolvePython();
  if (!py) return { ok: false, error: '未检测到 Python 3，请先安装 Python 3.10+ 或指定路径' };
  installing = true;
  emit({ type: 'voice:progress', phase: 'installing', message: '正在安装 faster-whisper 离线语音依赖…' });
  return new Promise((resolve) => {
    const child = spawn(py, ['-m', 'pip', 'install', '--upgrade', 'faster-whisper'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...systemProxyEnv(), PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    });
    let tail = '';
    const onData = (chunk) => {
      const s = String(chunk || '').trim();
      if (!s) return;
      const last = s.split(/\r?\n/).pop() || s;
      tail = (tail + '\n' + last).slice(-600);
      emit({ type: 'voice:progress', phase: 'installing', message: last.slice(0, 180) });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => {
      installing = false;
      emit({ type: 'voice:progress', phase: 'error', message: err.message });
      resolve({ ok: false, error: err.message });
    });
    child.on('close', (code) => {
      installing = false;
      if (code === 0) {
        emit({ type: 'voice:progress', phase: 'installed', message: 'faster-whisper 安装完成' });
        resolve({ ok: true, status: probeStatus() });
      } else {
        const msg = `安装失败 (code=${code}) ${tail.slice(-180)}`;
        emit({ type: 'voice:progress', phase: 'error', message: msg });
        resolve({ ok: false, error: msg });
      }
    });
  });
}

async function unload() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const child = worker;
  worker = null;
  workerReady = false;
  workerState = 'idle';
  workerInfo = { model: '', device: '', computeType: '', lastError: '' };
  if (child && !child.killed) {
    try {
      child.stdin.write(JSON.stringify({ id: ++seq, cmd: 'quit' }) + '\n');
    } catch (e) {}
    setTimeout(() => {
      try { if (child.exitCode === null) child.kill(); } catch (e) {}
    }, 600);
  }
  return { ok: true };
}

function shutdown() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const child = worker;
  worker = null;
  workerReady = false;
  workerState = 'idle';
  if (child && !child.killed) {
    try { child.kill(); } catch (e) {}
  }
}

function warmupIfDownloaded() {
  try {
    const cfg = getVoiceConfig();
    if (!cfg.enabled) return;
    if (!listDownloadedModels().includes(cfg.model)) return;
    if (!resolvePython(cfg.pythonPath)) return;
    preload({ model: cfg.model, device: cfg.device }).catch(() => {});
  } catch (e) {}
}

module.exports = {
  MODELS,
  setEmitter,
  getVoiceConfig,
  probeStatus,
  preload,
  warmupIfDownloaded,
  transcribe,
  installDeps,
  unload,
  shutdown
};

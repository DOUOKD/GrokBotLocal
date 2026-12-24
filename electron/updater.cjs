const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');
const store = require('./store.cjs');

let emitter = null;
let activeAbort = null;
let state = {
  phase: 'idle', // idle | checking | available | up-to-date | downloading | downloaded | error
  currentVersion: '',
  latestVersion: '',
  releaseNotes: '',
  downloadUrl: '',
  sha512: '',
  fileName: '',
  totalBytes: 0,
  downloadedBytes: 0,
  percent: 0,
  installerPath: '',
  checkedAt: '',
  error: ''
};

function currentVersion() {
  try {
    return app.getVersion();
  } catch (e) {
    try {
      return require('../package.json').version || '1.7.0';
    } catch (err) {
      return '1.7.0';
    }
  }
}

function setEmitter(fn) {
  emitter = typeof fn === 'function' ? fn : null;
}

function getState() {
  return { ...state, currentVersion: state.currentVersion || currentVersion() };
}

function updateState(patch) {
  state = { ...state, ...patch, currentVersion: currentVersion() };
  if (emitter) {
    try {
      emitter({ type: 'update:state', update: getState() });
    } catch (e) {}
  }
  return getState();
}

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function normalizeBaseUrl(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) return `http://${trimmed}`;
  return trimmed;
}

function httpRequest(targetUrl, { timeoutMs = 10000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('重定向次数过多'));
      return;
    }
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      reject(new Error('更新地址格式无效：' + targetUrl));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(parsed, { timeout: timeoutMs, headers: { 'User-Agent': `GrokBotLocal/${currentVersion()}` } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        httpRequest(nextUrl, { timeoutMs, redirects: redirects + 1 }).then(resolve, reject);
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 512 * 1024) {
          req.destroy(new Error('响应过大'));
        }
      });
      res.on('end', () => resolve(raw));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', (err) => reject(err));
  });
}

function parseLatestYml(ymlText, baseUrl) {
  const lines = String(ymlText || '').split(/\r?\n/);
  const getVal = (key) => {
    const line = lines.find((l) => new RegExp(`^${key}\\s*:`).test(l.trim()));
    if (!line) return '';
    return line.split(':').slice(1).join(':').trim().replace(/^['"]|['"]$/g, '');
  };
  const version = getVal('version');
  const filePath = getVal('path');
  const sha512 = getVal('sha512');
  const releaseNotes = getVal('releaseNotes');
  if (!version || !filePath) return null;
  const downloadUrl = /^https?:\/\//i.test(filePath)
    ? filePath
    : `${baseUrl}/${encodeURIComponent(filePath).replace(/%2F/g, '/')}`;
  return { version, fileName: path.basename(filePath), downloadUrl, sha512, releaseNotes };
}

async function fetchManifest(baseUrl) {
  // 1. Try version.json first
  try {
    const raw = await httpRequest(`${baseUrl}/version.json`, { timeoutMs: 8000 });
    const data = JSON.parse(raw);
    if (data && data.version && (data.url || data.fileName)) {
      const relFile = data.fileName || path.basename(String(data.url));
      const downloadUrl = data.url && /^https?:\/\//i.test(data.url)
        ? data.url
        : `${baseUrl}/${encodeURIComponent(data.url || relFile).replace(/%2F/g, '/')}`;
      return {
        version: String(data.version),
        fileName: relFile,
        downloadUrl,
        sha512: String(data.sha512 || ''),
        releaseNotes: String(data.releaseNotes || data.notes || '')
      };
    }
  } catch (e) {}

  // 2. Fallback to electron-builder latest.yml
  const yml = await httpRequest(`${baseUrl}/latest.yml`, { timeoutMs: 8000 });
  const parsed = parseLatestYml(yml, baseUrl);
  if (!parsed) throw new Error('未能解析版本清单（需要 version.json 或 latest.yml）');
  return parsed;
}

async function checkForUpdates({ feedUrl, silent = false } = {}) {
  const cfg = (store.settings().update || {});
  const base = normalizeBaseUrl(feedUrl !== undefined ? feedUrl : cfg.feedUrl);
  if (!base) {
    if (silent) return getState();
    return updateState({ phase: 'error', error: '请先在设置中填写更新服务器地址（例如局域网或公网分发地址）' });
  }
  if (state.phase === 'downloading') return getState();

  updateState({ phase: 'checking', error: '' });
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const manifest = await fetchManifest(base);
      const cur = currentVersion();
      const hasNew = compareSemver(manifest.version, cur) > 0;
      if (!hasNew) {
        return updateState({
          phase: 'up-to-date',
          latestVersion: manifest.version,
          releaseNotes: manifest.releaseNotes || '',
          downloadUrl: '',
          sha512: '',
          checkedAt: new Date().toISOString(),
          error: ''
        });
      }
      return updateState({
        phase: 'available',
        latestVersion: manifest.version,
        releaseNotes: manifest.releaseNotes || '包含性能、协作与稳定性升级。',
        downloadUrl: manifest.downloadUrl,
        fileName: manifest.fileName || `GrokBot-Local-Setup-${manifest.version}.exe`,
        sha512: manifest.sha512 || '',
        checkedAt: new Date().toISOString(),
        error: ''
      });
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    }
  }

  if (silent) {
    return updateState({ phase: 'idle', error: '' });
  }
  return updateState({
    phase: 'error',
    checkedAt: new Date().toISOString(),
    error: `检查更新失败：${(lastErr && lastErr.message) || '无法连接更新源'}`
  });
}

function downloadFileWithVerify(urlStr, destFile, expectedSha512, signal, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('下载重定向次数过多'));
      return;
    }
    const parsed = new URL(urlStr);
    const mod = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      try {
        out.close(() => {
          try { fs.unlinkSync(destFile); } catch (e) {}
        });
      } catch (e) {
        try { fs.unlinkSync(destFile); } catch (err2) {}
      }
      reject(err);
    };

    const req = mod.get(parsed, { timeout: 25000, headers: { 'User-Agent': `GrokBotLocal/${currentVersion()}` } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        downloadFileWithVerify(nextUrl, destFile, expectedSha512, signal, onProgress, redirects + 1).then(resolve, finishErr);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        finishErr(new Error(`下载失败 HTTP ${res.statusCode}`));
        return;
      }
      const total = Number(res.headers['content-length'] || 0) || 0;
      const hash = crypto.createHash('sha512');
      let downloaded = 0;
      let lastEmit = 0;
      const out = fs.createWriteStream(destFile);

      const abortHandler = () => {
        req.destroy(new Error('已取消下载'));
      };
      if (signal) signal.addEventListener('abort', abortHandler, { once: true });

      res.on('data', (chunk) => {
        downloaded += chunk.length;
        hash.update(chunk);
        const now = Date.now();
        if (now - lastEmit >= 150) {
          lastEmit = now;
          onProgress(downloaded, total);
        }
      });

      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          if (signal) signal.removeEventListener('abort', abortHandler);
          if (settled) return;
          if (expectedSha512) {
            const rawDigest = hash.digest();
            const hex = rawDigest.toString('hex');
            const b64 = rawDigest.toString('base64');
            const want = String(expectedSha512).trim();
            if (want !== b64 && want.toLowerCase() !== hex.toLowerCase()) {
              finishErr(new Error('安装包 SHA-512 校验不匹配，已拦截安装以防文件损坏'));
              return;
            }
          }
          settled = true;
          onProgress(downloaded, total || downloaded);
          resolve(destFile);
        });
      });
      out.on('error', (err) => finishErr(err));
      res.on('error', (err) => finishErr(err));
    });
    req.on('timeout', () => req.destroy(new Error('下载超时（25秒无数据响应）')));
    req.on('error', (err) => finishErr(err));
  });
}

async function downloadUpdate() {
  if (!state.downloadUrl) {
    throw new Error('没有可下载的更新包地址');
  }
  if (state.phase === 'downloading') return getState();

  const tempDir = path.join(app.getPath('temp'), 'grokbot-updates');
  fs.mkdirSync(tempDir, { recursive: true });
  const safeName = path.basename(state.fileName || 'GrokBot-Setup.exe').replace(/[^\w.\- ]+/g, '_');
  const dest = path.join(tempDir, safeName);

  activeAbort = new AbortController();
  updateState({ phase: 'downloading', downloadedBytes: 0, totalBytes: 0, percent: 0, error: '' });

  try {
    await downloadFileWithVerify(
      state.downloadUrl,
      dest,
      state.sha512,
      activeAbort.signal,
      (downloadedBytes, totalBytes) => {
        const percent = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
        updateState({ phase: 'downloading', downloadedBytes, totalBytes, percent });
      }
    );
    activeAbort = null;
    return updateState({
      phase: 'downloaded',
      installerPath: dest,
      percent: 100,
      error: ''
    });
  } catch (e) {
    activeAbort = null;
    return updateState({
      phase: 'error',
      error: (e && e.message) || '下载失败'
    });
  }
}

function cancelDownload() {
  if (activeAbort) {
    try { activeAbort.abort(); } catch (e) {}
    activeAbort = null;
  }
  return updateState({ phase: state.downloadUrl ? 'available' : 'idle', error: '' });
}

function installAndRestart() {
  if (!state.installerPath || !fs.existsSync(state.installerPath)) {
    throw new Error('找不到已下载的安装包，请重新下载');
  }
  const installer = state.installerPath;
  const relaunchExe = app.isPackaged ? process.execPath : '';

  if (process.platform === 'win32') {
    const installDir = relaunchExe ? path.dirname(relaunchExe) : '';
    const tempDir = path.join(app.getPath('temp'), 'grokbot-updates');
    fs.mkdirSync(tempDir, { recursive: true });
    const batPath = path.join(tempDir, 'apply-update.bat');
    const pid = process.pid;
    const installCmd = installDir
      ? `start /wait "" "${installer}" /S /D=${installDir}`
      : `start /wait "" "${installer}" /S`;
    const relaunchLine = relaunchExe ? `start "" "${relaunchExe}"` : '';
    const batContent = [
      '@echo off',
      'chcp 65001 >nul',
      'set /a tries=0',
      ':waitloop',
      `tasklist /FI "PID eq ${pid}" 2>nul | find "${pid}" >nul`,
      'if errorlevel 1 goto runinst',
      'set /a tries+=1',
      'if %tries% GEQ 12 (',
      `  taskkill /PID ${pid} /F /T >nul 2>&1`,
      '  goto runinst',
      ')',
      'ping -n 2 127.0.0.1 >nul',
      'goto waitloop',
      ':runinst',
      'ping -n 2 127.0.0.1 >nul',
      installCmd,
      relaunchLine,
      'del "%~f0" >nul 2>&1'
    ].filter(Boolean).join('\r\n') + '\r\n';
    fs.writeFileSync(batPath, batContent, 'utf8');
    const child = spawn('cmd.exe', ['/c', batPath], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
  } else {
    const child = spawn(installer, [], { detached: true, stdio: 'ignore' });
    child.unref();
  }

  setTimeout(() => {
    try { app.quit(); } catch (e) { process.exit(0); }
    setTimeout(() => {
      try { app.exit(0); } catch (e) { process.exit(0); }
    }, 1500).unref();
  }, 250);
  return { ok: true };
}

module.exports = {
  setEmitter,
  getState,
  checkForUpdates,
  downloadUpdate,
  cancelDownload,
  installAndRestart
};

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const store = require('../store.cjs');

const { killChildTree, installNpmGlobalCli } = require('./cliInstall.cjs');

function resolveCodexExe(configured) {
  if (configured && fs.existsSync(configured)) return configured;
  const appData = process.env.APPDATA || path.join(store.userHome(), 'AppData', 'Roaming');
  const candidates = [
    path.join(appData, 'npm', 'codex.cmd'),
    path.join(appData, 'npm', 'codex.exe'),
    'D:\\Codex\\codex-x86_64-pc-windows-msvc.exe'
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const bin of ['codex.exe', 'codex.cmd', 'codex']) {
      const full = path.join(dir.trim().replace(/^"|"$/g, ''), bin);
      if (fs.existsSync(full)) return full;
    }
  }
  return configured || '';
}

function codexConfig() {
  const cfg = store.settings().codex || {};
  return {
    enabled: cfg.enabled !== false,
    exe: resolveCodexExe(cfg.path),
    sandbox: cfg.sandbox || 'danger-full-access',
    workspace: cfg.workspace || ''
  };
}

function runOnce({ prompt, cwd, timeoutMs, onUpdate, signal, sandbox, effort, model, provider }) {
  return new Promise((resolve, reject) => {
    const cfg = codexConfig();
    if (!cfg.enabled) {
      reject(new Error('Codex 执行器已关闭'));
      return;
    }
    if (!fs.existsSync(cfg.exe)) {
      reject(new Error('找不到 Codex CLI：' + cfg.exe));
      return;
    }
    const workdir = cwd || cfg.workspace || os.tmpdir();
    const outFile = path.join(os.tmpdir(), `grokbot-codex-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.txt`);
    const effectiveModel = model || (provider && provider.model) || '';
    const codexEffort = effort && String(effort).toLowerCase() === 'xhigh' ? 'high' : effort;
    const args = [
      'exec',
      '--skip-git-repo-check',
      '--ephemeral',
      '--disable', 'hooks',
      '-c', 'mcp_servers={}',
      '-c', 'plugins={}',
      '-c', 'notify=[]',
      ...(codexEffort && /^(low|medium|high)$/i.test(codexEffort) ? ['-c', `model_reasoning_effort="${codexEffort.toLowerCase()}"`] : []),
      ...(effectiveModel ? ['-c', `model="${String(effectiveModel).replace(/"/g, '')}"`] : [])
    ];
    const env = { ...process.env };
    if (provider) {
      if (provider.apiKey) env.OPENAI_API_KEY = provider.apiKey;
      if (provider.baseUrl) {
        const cleanUrl = String(provider.baseUrl).trim().replace(/"/g, '');
        args.push(
          '-c', 'model_provider="grokbot"',
          '-c', 'model_providers.grokbot.name="grokbot"',
          '-c', `model_providers.grokbot.base_url="${cleanUrl}"`,
          '-c', 'model_providers.grokbot.env_key="OPENAI_API_KEY"',
          '-c', 'model_providers.grokbot.wire_api="responses"'
        );
      }
      if (provider.env && typeof provider.env === 'object') Object.assign(env, provider.env);
    }
    args.push(
      '-C', workdir,
      '-s', sandbox || cfg.sandbox,
      '--color', 'never',
      '-o', outFile,
      prompt
    );
    const isCmd = /\.(cmd|bat)$/i.test(cfg.exe);
    const spawnCmd = isCmd ? 'cmd.exe' : cfg.exe;
    const spawnArgs = isCmd
      ? ['/d', '/c', cfg.exe, ...args.map((a) => String(a).replace(/\r?\n/g, ' '))]
      : args;
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: workdir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env
    });
    let log = '';
    let abortedByUser = false;
    let timedOut = false;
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
      try { fs.unlinkSync(outFile); } catch (err) {}
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      let output = '';
      try {
        if (fs.existsSync(outFile)) output = fs.readFileSync(outFile, 'utf8').trim();
      } catch (e) {}
      try { fs.unlinkSync(outFile); } catch (e) {}
      if (abortedByUser) {
        const err = new Error('已停止');
        err.cancelled = true;
        reject(err);
        return;
      }
      if (timedOut && !output) {
        const err = new Error(`Codex 执行超时（${Math.round(effectiveTimeoutMs / 1000)} 秒）`);
        err.timeout = true;
        reject(err);
        return;
      }
      if (!output) {
        const tail = log.replace(/\s+/g, ' ').slice(-800);
        reject(new Error(`Codex 退出码 ${code}，没有输出${tail ? '：' + tail : ''}`));
        return;
      }
      resolve({ content: output, log: log.slice(-20000), exitCode: code });
    });
  });
}

// 对外统一返回形状：{ status:'ok'|'error', text, error?, usage? }
// runOnce 的内部行为（输出文件、取消语义、日志回调）保持不变。
async function run(options) {
  try {
    const result = await runOnce(options);
    const usedModel = options.model || (options.provider && options.provider.model) || 'codex';
    return {
      status: 'ok',
      text: result.content || '',
      log: result.log,
      exitCode: result.exitCode,
      model: usedModel,
      cancelled: false
    };
  } catch (e) {
    const usedModel = (options && (options.model || (options.provider && options.provider.model))) || 'codex';
    return {
      status: 'error',
      text: '',
      error: (e && e.message) || String(e),
      cancelled: !!(e && e.cancelled),
      model: usedModel
    };
  }
}

async function installCodexCli() {
  const res = await installNpmGlobalCli({
    pkgName: '@openai/codex',
    displayName: 'Codex CLI',
    resolvePath: () => {
      const found = resolveCodexExe('');
      return found && fs.existsSync(found) ? found : null;
    }
  });
  if (!res.ok) return res;

  store.updateSettings({
    codex: {
      ...(store.settings().codex || {}),
      enabled: true,
      path: res.path
    }
  });
  store.flush();
  return res;
}

module.exports = { run, runOnce, codexConfig, installCodexCli };

const { spawn } = require('child_process');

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

function runSpawnCapture(cmd, args, timeoutMs = 180000, useShell = false) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    let child;
    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        shell: useShell,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env }
      });
    } catch (e) {
      resolve({ ok: false, code: -1, out: '', err: e.message });
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChildTree(child);
      resolve({ ok: false, code: -1, out, err: '安装超时（超过 3 分钟）' });
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.length > 32768) out = out.slice(-32768);
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 32768) err = err.slice(-32768);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: -1, out, err: e.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code, out, err });
    });
  });
}

async function installNpmGlobalCli({ pkgName, displayName, resolvePath, fallbackPs1, afterInstall }) {
  const npmCheck = await runSpawnCapture('npm.cmd', ['--version'], 5000, true);
  let method = 'npm';
  let installRes;
  if (npmCheck.ok) {
    installRes = await runSpawnCapture(
      'npm.cmd',
      ['install', '-g', pkgName, '--registry=https://registry.npmmirror.com'],
      180000,
      true
    );
  } else if (fallbackPs1) {
    method = 'ps1';
    installRes = await runSpawnCapture(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', fallbackPs1],
      180000,
      false
    );
  } else {
    return { ok: false, error: `未检测到 npm（Node.js），请先安装 Node.js 后重试安装 ${displayName}` };
  }

  if (!installRes.ok) {
    const tail = (installRes.err || installRes.out || '').replace(/\s+/g, ' ').slice(-240);
    return { ok: false, error: `安装 ${displayName} 失败：${tail || '退出码 ' + installRes.code}` };
  }

  if (typeof afterInstall === 'function') {
    try { afterInstall(); } catch (e) {}
  }

  const resolved = typeof resolvePath === 'function' ? resolvePath() : null;
  if (!resolved) {
    return {
      ok: false,
      error: `安装包已执行，但未在常见目录或 PATH 中找到 ${displayName} 可执行文件，请重启软件或手动指定路径。`
    };
  }
  const verRes = await runSpawnCapture(resolved, ['--version'], 8000, /\.(cmd|bat)$/i.test(resolved));
  const version = (verRes.out || '').trim().split(/\r?\n/)[0] || '';
  return { ok: true, method, path: resolved, version };
}

module.exports = {
  killChildTree,
  runSpawnCapture,
  installNpmGlobalCli
};

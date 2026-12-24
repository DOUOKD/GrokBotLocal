const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const DIST_DIR = path.join(ROOT, 'dist');
const SERVER_ROOT = process.env.GROKBOT_RELEASE_ROOT || path.join(ROOT, '..', 'GrokBot-发布与更新服务');
const LATEST_DIR = path.join(SERVER_ROOT, '01-当前最新版本');
const ARCHIVE_ROOT = path.join(SERVER_ROOT, '02-历史版本归档');
function resolveDesktopDir() {
  if (process.env.GROKBOT_DESKTOP_DIR) return process.env.GROKBOT_DESKTOP_DIR;
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'reg.exe',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', 'Desktop'],
        { encoding: 'utf8', windowsHide: true, timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const m = /Desktop\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(out);
      if (m) {
        return m[1].trim().replace(/%([^%]+)%/g, (_, k) => process.env[k] || '');
      }
    } catch (e) {}
  }
  return path.join(os.homedir(), 'Desktop');
}
const DESKTOP_DIR = resolveDesktopDir();

function extractReleaseNotes(readmePath, ver) {
  const fallback = `GrokBot Local v${ver}`;
  try {
    if (!fs.existsSync(readmePath)) return fallback;
    const text = fs.readFileSync(readmePath, 'utf8');
    const escaped = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`###\\s+v${escaped}\\b[^\\r\\n]*\\r?\\n([\\s\\S]*?)(?=\\r?\\n###\\s+v|\\r?\\n##\\s+|$)`);
    const m = re.exec(text);
    if (!m) return fallback;
    const summary = m[1]
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*•]\s*/, '').replace(/\*\*/g, '').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' ');
    const full = summary ? `GrokBot Local v${ver}：${summary}` : fallback;
    if (full.length <= 650) return full;
    const cut = full.slice(0, 650);
    const p = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'));
    const out = (p > 120 ? cut.slice(0, p + 1) : cut).trim();
    return out.replace(/[；;]+$/, '。');
  } catch (e) {
    return fallback;
  }
}

function zipDirectory(srcDir, zipPath) {
  const tmpZip = `${zipPath}.tmp`;
  try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch (e) {}
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `if (Test-Path -LiteralPath '${tmpZip.replace(/'/g, "''")}') { Remove-Item -LiteralPath '${tmpZip.replace(/'/g, "''")}' -Force }`,
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${srcDir.replace(/'/g, "''")}', '${tmpZip.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], { stdio: 'inherit' });
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  fs.renameSync(tmpZip, zipPath);
}

function sha512Base64(filePath) {
  const hash = crypto.createHash('sha512');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('base64');
}

function copyIfExists(src, dstDir) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(dstDir, { recursive: true });
  fs.copyFileSync(src, path.join(dstDir, path.basename(src)));
  return true;
}

function cleanOldLatestDir() {
  if (!fs.existsSync(LATEST_DIR)) {
    fs.mkdirSync(LATEST_DIR, { recursive: true });
    return;
  }
  for (const name of fs.readdirSync(LATEST_DIR)) {
    const p = path.join(LATEST_DIR, name);
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) {}
  }
}

function main() {
  const skipBuild = process.argv.includes('--sync-only');
  if (!skipBuild) {
    console.log('[release] Running npm run dist...');
    execSync('npm.cmd run dist', { cwd: ROOT, stdio: 'inherit' });
  }

  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  const ver = pkg.version;
  const setupName = `GrokBot Local Setup ${ver}.exe`;
  const setupSrc = path.join(DIST_DIR, setupName);
  const blockmapSrc = path.join(DIST_DIR, `${setupName}.blockmap`);
  const ymlSrc = path.join(DIST_DIR, 'latest.yml');
  const readmeSrc = path.join(ROOT, 'README.md');

  if (!fs.existsSync(setupSrc)) {
    throw new Error(`找不到构建产物：${setupSrc}`);
  }

  const stat = fs.statSync(setupSrc);
  const sha512 = sha512Base64(setupSrc);
  const versionMeta = {
    version: ver,
    fileName: setupName,
    url: setupName,
    size: stat.size,
    sha512,
    releaseDate: new Date().toISOString(),
    releaseNotes: extractReleaseNotes(readmeSrc, ver)
  };

  // 1. Archive folder per version on D:\
  const verArchiveDir = path.join(ARCHIVE_ROOT, `v${ver}`);
  fs.mkdirSync(verArchiveDir, { recursive: true });
  copyIfExists(setupSrc, verArchiveDir);
  copyIfExists(blockmapSrc, verArchiveDir);
  copyIfExists(ymlSrc, verArchiveDir);
  copyIfExists(readmeSrc, verArchiveDir);
  fs.writeFileSync(path.join(verArchiveDir, 'version.json'), JSON.stringify(versionMeta, null, 2), 'utf8');

  // 2. Sync to 01-当前最新版本 for the update server
  cleanOldLatestDir();
  copyIfExists(setupSrc, LATEST_DIR);
  copyIfExists(blockmapSrc, LATEST_DIR);
  copyIfExists(ymlSrc, LATEST_DIR);
  fs.writeFileSync(path.join(LATEST_DIR, 'version.json'), JSON.stringify(versionMeta, null, 2), 'utf8');

  // 3. Always overwrite into ONE clean Desktop folder so Desktop never accumulates versioned folders
  if (fs.existsSync(DESKTOP_DIR)) {
    const deskPkgDir = path.join(DESKTOP_DIR, 'GrokBot Local 最新安装包');
    if (fs.existsSync(deskPkgDir)) {
      for (const name of fs.readdirSync(deskPkgDir)) {
        try { fs.rmSync(path.join(deskPkgDir, name), { recursive: true, force: true }); } catch (e) {}
      }
    } else {
      fs.mkdirSync(deskPkgDir, { recursive: true });
    }
    copyIfExists(setupSrc, deskPkgDir);
    copyIfExists(blockmapSrc, deskPkgDir);
    copyIfExists(ymlSrc, deskPkgDir);
    copyIfExists(readmeSrc, deskPkgDir);
    fs.writeFileSync(path.join(deskPkgDir, 'version.json'), JSON.stringify(versionMeta, null, 2), 'utf8');

    const deskZipPath = path.join(DESKTOP_DIR, 'GrokBot Local 最新安装包.zip');
    console.log(`[release] Zipping ${deskPkgDir} -> ${deskZipPath}...`);
    zipDirectory(deskPkgDir, deskZipPath);
  }

  console.log(`[release] Synced v${ver} -> ${verArchiveDir} & ${LATEST_DIR}`);
}

main();

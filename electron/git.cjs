const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function runGit(cwd, args, timeout = 8000) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function isGitRepo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  try {
    return runGit(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch (e) {
    return false;
  }
}

function getRepoStatus(cwd) {
  if (!isGitRepo(cwd)) return { isRepo: false, cwd: cwd || '' };
  try {
    const branch = runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'HEAD';
    const head = runGit(cwd, ['rev-parse', '--short', 'HEAD']) || '';
    const porcelain = runGit(cwd, ['status', '--porcelain']);
    const files = porcelain
      ? porcelain
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => ({
            status: line.slice(0, 2).trim() || 'M',
            file: line.slice(3).trim()
          }))
      : [];
    return {
      isRepo: true,
      cwd,
      branch,
      head,
      dirtyCount: files.length,
      files: files.slice(0, 50)
    };
  } catch (e) {
    return { isRepo: false, cwd, error: e.message };
  }
}

/**
 * Create a non-destructive checkpoint before an agent modifies files.
 * Uses `git stash create` (does not alter working tree or stash list).
 */
function createCheckpoint(cwd) {
  if (!isGitRepo(cwd)) return null;
  try {
    const head = runGit(cwd, ['rev-parse', 'HEAD']);
    const stashHash = runGit(cwd, ['stash', 'create']);
    return {
      cwd,
      head,
      stashHash: stashHash || null,
      createdAt: new Date().toISOString()
    };
  } catch (e) {
    return null;
  }
}

/**
 * Compute file-level diff summary and unified diff compared to checkpoint.
 */
function getDiffSince(cwd, checkpoint) {
  if (!isGitRepo(cwd)) return null;
  const baseRef = (checkpoint && (checkpoint.stashHash || checkpoint.head)) || 'HEAD';
  try {
    const numstat = runGit(cwd, ['diff', '--numstat', baseRef]);
    const files = [];
    let insertions = 0;
    let deletions = 0;
    if (numstat) {
      for (const line of numstat.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [insRaw, delRaw, ...rest] = line.split('\t');
        const file = rest.join('\t');
        if (!file) continue;
        const ins = insRaw === '-' ? 0 : parseInt(insRaw, 10) || 0;
        const del = delRaw === '-' ? 0 : parseInt(delRaw, 10) || 0;
        insertions += ins;
        deletions += del;
        files.push({ file, insertions: ins, deletions: del });
      }
    }
    // Also detect newly created untracked files
    const untrackedRaw = runGit(cwd, ['ls-files', '--others', '--exclude-standard']);
    if (untrackedRaw) {
      for (const f of untrackedRaw.split(/\r?\n/).filter(Boolean)) {
        if (!files.some((x) => x.file === f)) {
          files.push({ file: f, insertions: 0, deletions: 0, untracked: true });
        }
      }
    }
    if (!files.length) return null;
    let patch = '';
    try {
      patch = runGit(cwd, ['diff', '--no-color', baseRef]);
      if (patch.length > 60000) {
        patch = patch.slice(0, 60000) + '\n...（Diff 过长，已截断）';
      }
    } catch (e) {}
    return {
      cwd,
      baseRef,
      checkpoint,
      files: files.slice(0, 40),
      fileCount: files.length,
      insertions,
      deletions,
      patch
    };
  } catch (e) {
    return null;
  }
}

/**
 * Safely rollback tracked files to the checkpoint state.
 */
function rollbackToCheckpoint(cwd, checkpoint) {
  if (!isGitRepo(cwd)) throw new Error('当前工作目录不是 Git 仓库，无法自动回滚');
  if (!checkpoint || !checkpoint.head) throw new Error('缺少有效的 Git 快照记录');
  const targetRef = checkpoint.stashHash || checkpoint.head;
  try {
    runGit(cwd, ['checkout', targetRef, '--', '.'], 15000);
  } catch (e) {
    throw new Error(`Git 回滚失败（快照可能已失效或文件被占用）：${e.message}`);
  }
  return getRepoStatus(cwd);
}

module.exports = {
  isGitRepo,
  getRepoStatus,
  createCheckpoint,
  getDiffSince,
  rollbackToCheckpoint
};

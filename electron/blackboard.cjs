const fs = require('fs');
const path = require('path');
const store = require('./store.cjs');

const MAX_FINDING_SUMMARY_CHARS = 2400;
const MAX_PEER_MSG_CHARS = 1200;

function safeId(raw) {
  return String(raw || 'default')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 64);
}

function boardRootDir() {
  const base = typeof store.defaultDataDir === 'function' ? store.defaultDataDir() : process.cwd();
  return path.join(base, 'blackboards');
}

function boardDirFor(boardId) {
  return path.join(boardRootDir(), safeId(boardId));
}

function boardFileFor(boardId) {
  return path.join(boardDirFor(boardId), 'board.json');
}

function readBoard(boardId) {
  const file = boardFileFor(boardId);
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function saveBoard(boardId, data) {
  const dir = boardDirFor(boardId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(boardFileFor(boardId), JSON.stringify(data, null, 2), 'utf8');
  return data;
}

function createBoard(boardId, meta = {}) {
  const existing = readBoard(boardId);
  if (existing) return existing;
  const board = {
    id: safeId(boardId),
    goal: String(meta.goal || '').slice(0, 2000),
    mainBotName: String(meta.mainBotName || '主 Bot'),
    workdir: meta.workdir ? String(meta.workdir) : '',
    budgetMs: Number(meta.budgetMs || 0),
    createdAt: new Date().toISOString(),
    findings: [],
    peerMessages: [],
    scopes: []
  };
  return saveBoard(boardId, board);
}

function registerScope(boardId, { ownerBot, role, scope }) {
  if (!scope) return;
  const board = readBoard(boardId) || createBoard(boardId);
  board.scopes.push({
    ownerBot: String(ownerBot || ''),
    role: String(role || 'worker'),
    scope: String(scope).slice(0, 300),
    at: new Date().toISOString()
  });
  saveBoard(boardId, board);
}

function writeFinding(boardId, { fromBot, role = 'worker', title = '', summary = '', rawLog = '', ok = true, scope = '' }) {
  const board = readBoard(boardId) || createBoard(boardId);
  const dir = boardDirFor(boardId);
  let artifactPath = '';
  const rawStr = String(rawLog || '');
  if (rawStr.length > 600) {
    const artDir = path.join(dir, 'artifacts');
    fs.mkdirSync(artDir, { recursive: true });
    const fname = `${safeId(fromBot)}-${Date.now()}.log`;
    artifactPath = path.join(artDir, fname);
    try {
      fs.writeFileSync(artifactPath, rawStr.slice(0, 120000), 'utf8');
    } catch (e) {
      artifactPath = '';
    }
  }

  const cleanSummary = String(summary || rawStr || '')
    .replace(/\r/g, '')
    .trim()
    .slice(0, MAX_FINDING_SUMMARY_CHARS);

  board.findings.push({
    id: `f-${board.findings.length + 1}`,
    fromBot: String(fromBot || 'Bot'),
    role: String(role || 'worker'),
    title: String(title || '').slice(0, 160),
    ok: Boolean(ok),
    scope: String(scope || ''),
    summary: cleanSummary,
    artifactPath,
    at: new Date().toISOString()
  });
  return saveBoard(boardId, board);
}

function postPeerMessage(boardId, { fromBot, toBot = 'all', content = '' }) {
  const text = String(content || '').trim().slice(0, MAX_PEER_MSG_CHARS);
  if (!text) return null;
  const board = readBoard(boardId) || createBoard(boardId);
  const msg = {
    id: `m-${board.peerMessages.length + 1}`,
    fromBot: String(fromBot || 'Bot'),
    toBot: String(toBot || 'all'),
    content: text,
    at: new Date().toISOString()
  };
  board.peerMessages.push(msg);
  saveBoard(boardId, board);
  return msg;
}

// 从子 Bot 输出中解析 <peer to="同事名">留话内容</peer>
function parsePeerMessages(output) {
  const text = String(output || '');
  const list = [];
  const re = /<peer\s+to=["']([^"']+)["'][^>]*>([\s\S]*?)<\/peer>/gi;
  let m;
  while ((m = re.exec(text)) && list.length < 6) {
    const to = m[1].trim();
    const content = m[2].trim();
    if (to && content) list.push({ to, content });
  }
  return list;
}

function stripPeerMessages(output) {
  return String(output || '')
    .replace(/<peer\s+to=["'][^"']+["'][^>]*>[\s\S]*?<\/peer>/gi, '')
    .trim();
}

function readBoardContext(boardId, { targetBotName = '', maxChars = 4200 } = {}) {
  const board = readBoard(boardId);
  if (!board) return '';
  const fixedParts = [];
  fixedParts.push(`【共享黑板（任务目录：${boardDirFor(boardId)}）】`);
  if (board.goal) fixedParts.push(`总目标：${board.goal.slice(0, 400)}`);

  if (board.scopes.length > 0) {
    const scopeLines = board.scopes.slice(-16).map((s) => `- ${s.ownerBot}（${s.role}）负责分区：${s.scope}`);
    fixedParts.push(`【并行分工与写入分区（严禁越界修改他人负责的文件）】\n${scopeLines.join('\n')}`);
  }

  const targetLower = String(targetBotName || '').trim().toLowerCase();
  const relevantMsgs = board.peerMessages.filter((m) => {
    const to = String(m.toBot || '').trim().toLowerCase();
    return to === 'all' || to === '全体' || (targetLower && to.includes(targetLower));
  });
  let peerBlock = '';
  if (relevantMsgs.length > 0) {
    const msgLines = relevantMsgs.slice(-12).map((m) => `- @${m.fromBot} -> @${m.toBot}：${m.content}`);
    peerBlock = `【同事直达留话】\n${msgLines.join('\n')}`;
  }

  const baseText = [...fixedParts, peerBlock].filter(Boolean).join('\n\n');
  if (board.findings.length === 0 || baseText.length >= maxChars - 60) {
    return baseText.slice(0, maxChars);
  }

  // 从最新往旧取结论，确保最新发现与同事直达留话永远不会被早期记录挤掉
  let remain = maxChars - baseText.length - 16;
  const picked = [];
  for (let i = board.findings.length - 1; i >= 0 && remain > 40; i--) {
    const f = board.findings[i];
    const logHint = f.artifactPath ? `（完整原始日志已归档：${f.artifactPath}）` : '';
    const line = `• [${f.fromBot} · ${f.role} · ${f.ok ? '成功' : '异常'}]${logHint}\n${f.summary}`;
    if (line.length + 2 <= remain) {
      picked.unshift(line);
      remain -= line.length + 2;
    } else if (picked.length === 0) {
      picked.unshift(line.slice(0, remain));
      break;
    } else {
      break;
    }
  }
  const findingsBlock = picked.length ? `【黑板已有结论】\n${picked.join('\n\n')}` : '';
  return [...fixedParts, findingsBlock, peerBlock].filter(Boolean).join('\n\n').slice(0, maxChars);
}

function listBoardSummary(boardId) {
  const board = readBoard(boardId);
  if (!board) return null;
  return {
    dir: boardDirFor(boardId),
    findingsCount: board.findings.length,
    peerMessagesCount: board.peerMessages.length,
    findings: board.findings,
    peerMessages: board.peerMessages
  };
}

module.exports = {
  boardDirFor,
  createBoard,
  readBoard,
  registerScope,
  writeFinding,
  postPeerMessage,
  parsePeerMessages,
  stripPeerMessages,
  readBoardContext,
  listBoardSummary
};

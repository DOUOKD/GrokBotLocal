'use strict';

const crypto = require('crypto');
const store = require('../store.cjs');

const {
  preflightDeleteTask,
  extractDeletePaths,
  inspectDeleteTargets,
  isRiskyTask,
  ALLOWED_DELETE_ROOTS
} = store;

const BILLING_RE = /(?:API\s*Error|HTTP)\s*[:：]?\s*402\b|\b402\b\s*(?:Payment\s*Required|Insufficient\s*Balance)|insufficient\s*balance/i;
const BILLING_MESSAGE = '当前模型接口额度不足（402 Insufficient Balance），请充值或切换供应商后再试，本任务不会自动重试或切换引擎';

function formatBillingMessage(botOrLabel) {
  let label = '';
  if (typeof botOrLabel === 'string') {
    label = botOrLabel.trim();
  } else if (botOrLabel && typeof botOrLabel === 'object') {
    label = String(botOrLabel.name || botOrLabel.engine || '').trim();
  }
  const who = label ? `「${label}」当前接口` : '当前模型接口';
  return `${who}额度不足（402 Insufficient Balance），请充值或切换供应商后再试，本任务不会自动重试或切换引擎`;
}

const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-renderer',
  '.npm-cache',
  '.tmp',
  '.tmp-preview',
  '__pycache__',
  '.next',
  'build',
  'out'
]);

const active = new Map();
const botChatQueues = new Map();
const approvalLocks = new Set();
let emit = () => {};

function setEmitter(fn) {
  emit = typeof fn === 'function' ? fn : () => {};
}

function getEmitter() {
  return emit;
}

function isBillingText(text) {
  return BILLING_RE.test(String(text || ''));
}

function nowIso() {
  return new Date().toISOString();
}

function findBot(botId) {
  const bot = store.listBots().find((b) => b.id === botId);
  if (!bot) throw new Error('Bot 不存在');
  return bot;
}

function pushLog(task, line, extra = {}) {
  const log = Array.isArray(task.log) ? task.log.slice(-120) : [];
  if (line) {
    log.push(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${line}`);
  }
  const persist = !!(extra && (extra.status || extra.error || extra.endedAt));
  return store.updateTask(task.id, { log, ...extra }, { persist });
}

function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return undefined;
  const total = (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
  return total > 0 ? total : undefined;
}

function latestLine(raw) {
  if (!raw) return '';
  const lines = String(raw)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] || '';
  return last.slice(0, 140);
}

function engineError(result) {
  const message = (result && (result.error || result.text)) || '引擎调用失败';
  const e = new Error(message);
  if (result) {
    if (result.cancelled) e.cancelled = true;
    if (result.quota) e.quota = true;
    if (result.timeout) e.timeout = true;
    if (result.model) e.model = result.model;
    if (result.billing || isBillingText(result.error) || isBillingText(result.text)) e.billing = true;
  }
  return e;
}

function unwrapEngineResult(result) {
  if (!result || result.status !== 'ok') throw engineError(result);
  if (result.billing || /^(?:执行失败[：:]\s*)?(?:API\s*Error\s*[:：]?\s*402\b|HTTP\s*402\b)/i.test(String(result.text || '').trim())) {
    const e = new Error(BILLING_MESSAGE);
    e.billing = true;
    throw e;
  }
  return {
    text: result.text || '',
    thinking: result.thinking || '',
    ...(Array.isArray(result.segments) && result.segments.length ? { segments: result.segments } : {}),
    model: result.model,
    usage: result.usage,
    sessionId: result.sessionId,
    conversationId: result.conversationId,
    toolCount: result.toolCount,
    log: result.log,
    exitCode: result.exitCode
  };
}

function isDestructiveTask(text) {
  return store.isDestructivePrompt(text);
}

function deletePreflightNote(preflight) {
  if (!preflight) return '';
  const lines = [
    '',
    '【删除前路径安全校验（系统自动附加）】',
    '严禁触碰 C:\\Windows、C:\\Recovery、Program Files、盘符根目录以及 grokbot.json 用户数据。',
    `仅允许删除以下根目录内的路径：${ALLOWED_DELETE_ROOTS.join('、')}`
  ];
  if (preflight.existing.length) {
    lines.push(`已核验当前存在的涉及路径（${preflight.existing.length} 项）：\n${preflight.existing.map((p) => `- ${p}`).join('\n')}`);
  }
  if (preflight.skipped.length) {
    lines.push(`以下路径当前不存在，执行时请直接跳过并记录，不要报错中断：\n${preflight.skipped.map((p) => `- ${p}`).join('\n')}`);
  }
  return lines.join('\n');
}

function computePathHash(paths) {
  const norm = (Array.isArray(paths) ? paths : [])
    .map((p) => String(p || '').trim().toLowerCase())
    .filter(Boolean)
    .sort();
  if (!norm.length) return '';
  return crypto.createHash('sha256').update(norm.join('\n')).digest('hex').slice(0, 16);
}

function makeApprovalTicket(prompt, extra = {}) {
  const destructive = isDestructiveTask(prompt);
  const paths = extractDeletePaths(prompt);
  const pathHash = computePathHash(paths);
  return {
    taskId: extra.taskId || undefined,
    state: 'pending',
    kind: destructive ? 'destructive' : 'normal',
    prompt: String(prompt || ''),
    pathHash: pathHash || undefined,
    requestedAt: nowIso(),
    ...extra
  };
}

function registerActiveTask(taskId, controller) {
  active.set(taskId, controller);
  try {
    store.updateTask(taskId, {
      runState: 'running',
      attemptId: crypto.randomUUID(),
      heartbeatAt: nowIso()
    });
  } catch (e) {}
}

function releaseActiveTask(taskId, patch = {}) {
  active.delete(taskId);
  try {
    return store.updateTask(taskId, { runState: 'idle', heartbeatAt: nowIso(), ...patch });
  } catch (e) {
    return null;
  }
}

function emitTask(task) {
  emit({ type: 'task:update', task });
}

function emitMessage(botId, message, threadId = null) {
  if (!message) return;
  emit({ type: 'message:update', botId, threadId: threadId || message.threadId || botId, message });
}

function emitNewMessage(botId, message, threadId = null) {
  if (!message) return;
  emit({ type: 'message:new', botId, threadId: threadId || message.threadId || botId, message });
}

function threadStorageId(botId, threadId = null) {
  return threadId || store.getActiveThreadKey(botId);
}

function resolveThreadForBot(bot, storageId) {
  const list = Array.isArray(bot && bot.threads) ? bot.threads : [];
  return list.find((t) => t.id === storageId) || null;
}

function resolveScopedBot(bot, storageId) {
  if (!bot) return bot;
  const tid = storageId || bot.activeThreadId || bot.id;
  const thread = resolveThreadForBot(bot, tid);
  const workdir = (thread && thread.workdir !== undefined ? thread.workdir : bot.workdir) || null;
  const effectiveWorkdir = workdir || store.settings().globalWorkdir || '';
  const memory = store.getEffectiveMemoryText(bot, effectiveWorkdir, tid);
  if (!thread) return { ...bot, threadId: tid, memory };
  return {
    ...bot,
    threadId: tid,
    workdir,
    model: thread.model ?? bot.model ?? null,
    effort: thread.effort ?? bot.effort ?? 'high',
    groupModelOverrides:
      bot.kind === 'group'
        ? { ...(bot.groupModelOverrides || {}), ...(thread.groupModelOverrides || {}) }
        : undefined,
    groupPresetMode:
      bot.kind === 'group'
        ? thread.groupPresetMode || bot.groupPresetMode || 'default'
        : undefined,
    claudeSessionId: thread.claudeSessionId ?? null,
    conversationId: thread.conversationId ?? null,
    consultConversationId: thread.consultConversationId ?? null,
    groupSessions: thread.groupSessions ? { ...thread.groupSessions } : {},
    dispatchSessions: thread.dispatchSessions ? { ...thread.dispatchSessions } : {},
    consultSessions: thread.consultSessions ? { ...thread.consultSessions } : {},
    memory
  };
}

function runQueuedForBot(botId, fn) {
  const prev = botChatQueues.get(botId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  botChatQueues.set(botId, tail);
  tail.finally(() => {
    if (botChatQueues.get(botId) === tail) botChatQueues.delete(botId);
  });
  return next;
}

function getGroupMembers(group) {
  const all = store.listBots().filter((b) => b.kind !== 'group');
  const idSet = new Set(Array.isArray(group.memberIds) ? group.memberIds : []);
  const members = all.filter((b) => idSet.has(b.id));
  return members.length ? members : all.filter((b) => !b.hidden);
}

function getGroupHost(group, members) {
  const list = members || getGroupMembers(group);
  return (
    list.find((b) => b.id === group.hostBotId) ||
    list.find((b) => b.engine === 'claude') ||
    list[0] ||
    null
  );
}

/**
 * 统一的任务 + 占位消息生命周期封装：
 * 消除在 chat / group / mission / roundtable / computer 中重复 8 次的样板代码。
 */
function openRun({
  botId,
  storageId,
  emitBotId,
  task: taskInit = {},
  message: messageInit = null,
  existingTask = null,
  existingPlaceholder = null,
  existingController = null
}) {
  const sid = threadStorageId(emitBotId || botId, storageId);
  const msgEmitBotId = emitBotId || botId;
  const t0 = Date.now();

  const task = existingTask
    ? store.updateTask(existingTask.id, {
        status: 'running',
        startedAt: nowIso(),
        runState: 'running',
        ...taskInit
      })
    : store.addTask({
        botId,
        threadId: sid,
        type: 'chat',
        status: 'running',
        startedAt: nowIso(),
        ...taskInit
      });
  emitTask(task);

  let message = null;
  if (existingPlaceholder) {
    message = store.updateMessage(sid, existingPlaceholder.id, {
      content: '',
      status: 'running',
      liveLine: null,
      ...(messageInit || {})
    });
    if (message) emitMessage(msgEmitBotId, message, sid);
    store.updateTask(task.id, { messageId: existingPlaceholder.id });
  } else if (messageInit !== null) {
    message = store.addMessage(sid, {
      botId: msgEmitBotId,
      threadId: sid,
      role: 'bot',
      kind: 'text',
      content: '',
      taskId: task.id,
      status: 'running',
      ...messageInit
    });
    emitNewMessage(msgEmitBotId, message, sid);
    store.updateTask(task.id, { messageId: message.id });
  }

  const controller = existingController || new AbortController();
  if (!existingController) registerActiveTask(task.id, controller);

  let closed = false;

  const patchLive = (patch) => {
    if (!message || closed) return null;
    const updated = store.updateMessage(sid, message.id, patch, { persist: false });
    if (updated) {
      message = updated;
      emitMessage(msgEmitBotId, updated, sid);
    }
    return updated;
  };

  const finish = (msgPatch = null, taskPatch = {}) => {
    if (closed) return { task, message };
    closed = true;
    const durationMs = Date.now() - t0;
    let finalMsg = message;
    if (message && msgPatch) {
      finalMsg = store.updateMessage(sid, message.id, {
        status: 'done',
        durationMs,
        liveLine: null,
        ...msgPatch
      });
      if (finalMsg) emitMessage(msgEmitBotId, finalMsg, sid);
    }
    const doneTask = store.updateTask(task.id, {
      status: 'done',
      durationMs,
      runState: 'idle',
      endedAt: nowIso(),
      ...taskPatch
    });
    emitTask(doneTask);
    releaseActiveTask(task.id);
    return { task: doneTask, message: finalMsg, durationMs };
  };

  const cancel = (extraMsgPatch = {}, extraTaskPatch = {}) => {
    if (closed) return { task, message };
    closed = true;
    const durationMs = Date.now() - t0;
    let finalMsg = message;
    if (message) {
      finalMsg = store.updateMessage(sid, message.id, {
        status: 'cancelled',
        content: '已停止。',
        durationMs,
        liveLine: null,
        ...extraMsgPatch
      });
      if (finalMsg) emitMessage(msgEmitBotId, finalMsg, sid);
    }
    const cancelTask = store.updateTask(task.id, {
      status: 'cancelled',
      durationMs,
      runState: 'idle',
      endedAt: nowIso(),
      ...extraTaskPatch
    });
    emitTask(cancelTask);
    releaseActiveTask(task.id);
    return { task: cancelTask, message: finalMsg, durationMs };
  };

  const fail = (err, extraMsgPatch = {}, extraTaskPatch = {}) => {
    if (closed) return { task, message };
    closed = true;
    const durationMs = Date.now() - t0;
    const msgText = (err && err.message) || String(err || '未知错误');
    const billing = Boolean(err && err.billing) || isBillingText(msgText);
    let senderLabel = (err && err.billingActor) || (message && message.senderName) || '';
    if (!senderLabel && billing) {
      const b = store.listBots().find((x) => x.id === botId);
      if (b) senderLabel = b.name || '';
    }
    const failureText = billing ? formatBillingMessage(senderLabel) : `执行失败：${msgText}`;
    let finalMsg = message;
    if (message) {
      finalMsg = store.updateMessage(sid, message.id, {
        status: 'error',
        content: failureText,
        durationMs,
        liveLine: null,
        ...extraMsgPatch
      });
      if (finalMsg) emitMessage(msgEmitBotId, finalMsg, sid);
    }
    const errTask = store.updateTask(task.id, {
      status: 'error',
      error: failureText,
      durationMs,
      runState: 'idle',
      endedAt: nowIso(),
      ...extraTaskPatch
    });
    emitTask(errTask);
    releaseActiveTask(task.id);
    return { task: errTask, message: finalMsg, durationMs, billing, failureText };
  };

  return {
    task,
    message,
    controller,
    storageId: sid,
    emitBotId: msgEmitBotId,
    t0,
    patchLive,
    finish,
    cancel,
    fail
  };
}

module.exports = {
  preflightDeleteTask,
  extractDeletePaths,
  inspectDeleteTargets,
  isRiskyTask,
  ALLOWED_DELETE_ROOTS,
  BILLING_RE,
  BILLING_MESSAGE,
  formatBillingMessage,
  SKIP_SCAN_DIRS,
  active,
  botChatQueues,
  approvalLocks,
  emit: (evt) => emit(evt),
  setEmitter,
  getEmitter,
  isBillingText,
  nowIso,
  findBot,
  pushLog,
  usageTokens,
  latestLine,
  engineError,
  unwrapEngineResult,
  isDestructiveTask,
  deletePreflightNote,
  computePathHash,
  makeApprovalTicket,
  registerActiveTask,
  releaseActiveTask,
  emitTask,
  emitMessage,
  emitNewMessage,
  threadStorageId,
  resolveThreadForBot,
  resolveScopedBot,
  runQueuedForBot,
  getGroupMembers,
  getGroupHost,
  openRun
};

'use strict';

const crypto = require('crypto');
const store = require('../store.cjs');
const antigravitySync = require('../antigravitySync.cjs');
const runtime = require('./runtime.cjs');
const mission = require('./mission.cjs');
const chat = require('./chat.cjs');
const group = require('./group.cjs');

function rememberSlash(bot, scopedBot, storageId, clean, forceProject = false) {
  const scope = forceProject
    ? 'project'
    : /^(?:本项目|当前项目|这个项目|本仓库|当前仓库|这个目录)[：:，,\s]/i.test(clean)
    ? 'project'
    : 'global';
  const updatedBot = store.addMemoryItem(bot.id, {
    category: 'rule',
    scope,
    workdir: scope === 'project' ? scopedBot.workdir || null : null,
    threadId: scope === 'project' ? storageId : null,
    text: clean
  });
  runtime.emit({ type: 'bot:update', bot: updatedBot });
  const ack = store.addMessage(storageId, {
    botId: bot.id,
    threadId: storageId,
    role: 'bot',
    kind: 'text',
    content:
      scope === 'project'
        ? `已记入当前项目记忆（仅限本项目生效）：${clean}`
        : bot.kind === 'group'
        ? `已写入全局群共享记忆：${clean}`
        : `已记入全局长期记忆：${clean}`,
    status: 'done'
  });
  runtime.emitNewMessage(bot.id, ack, storageId);
  return { mode: 'memory' };
}

async function sendMessage(botId, text, replyTo = null, threadId = null) {
  const bot = runtime.findBot(botId);
  const cleanTrim = String(text || '').trim();
  const slashNew = /^\/new(?:\s+([\s\S]+))?$/i.exec(cleanTrim);
  if (slashNew) {
    const newTitle = (slashNew[1] || '').trim() || undefined;
    const created = await antigravitySync.createThreadSynced(bot.id, { title: newTitle, switchTo: true });
    runtime.emit({ type: 'bot:update', bot: created.bot });
    return { mode: 'new-thread', bot: created.bot, thread: created.thread };
  }

  const storageId = runtime.threadStorageId(botId, threadId);
  const scopedBot = runtime.resolveScopedBot(bot, storageId);
  const userMsg = store.addMessage(storageId, {
    botId,
    threadId: storageId,
    role: 'user',
    kind: 'text',
    content: text,
    replyTo: replyTo || undefined
  });
  runtime.emitNewMessage(botId, userMsg, storageId);

  const slashRememberProject = /^\/remember-project\s+([\s\S]+)/i.exec(text);
  if (slashRememberProject) {
    return rememberSlash(bot, scopedBot, storageId, slashRememberProject[1].trim(), true);
  }
  const slashRemember = /^\/remember\s+([\s\S]+)/i.exec(text);
  if (slashRemember) {
    return rememberSlash(bot, scopedBot, storageId, slashRemember[1].trim(), false);
  }
  if (/^\/compact\b/i.test(cleanTrim)) {
    return chat.compactConversation(botId, storageId);
  }

  if (bot.kind === 'group') {
    group.runGroupChat({ group: scopedBot, prompt: text, replyTo, threadId: storageId }).catch(() => {});
    return { mode: 'group' };
  }

  if (/^\/discuss\b/i.test(cleanTrim)) {
    const hint = store.addMessage(storageId, {
      botId,
      threadId: storageId,
      role: 'bot',
      kind: 'text',
      status: 'done',
      content: '圆桌讨论已升级为「群聊」专属功能，请切换到左侧「群聊」或点击「+ 拉群」发起多 Bot 圆桌讨论。'
    });
    runtime.emitNewMessage(botId, hint, storageId);
    return { mode: 'hint' };
  }

  const settings = store.settings();
  if (bot.engine === 'codex') {
    const destructive = runtime.isDestructiveTask(text) || runtime.isRiskyTask(text);
    const preview = destructive ? runtime.inspectDeleteTargets(text) : null;
    if (preview && preview.blocked.length) {
      const blockedMsg = store.addMessage(storageId, {
        botId,
        threadId: storageId,
        role: 'bot',
        kind: 'text',
        status: 'error',
        content: `已硬性拦截：目标路径未命中删除白名单或命中系统保护禁区（${preview.blocked.join('、')}）。`
      });
      runtime.emitNewMessage(botId, blockedMsg, storageId);
      return { mode: 'blocked' };
    }
    const autoOk = (settings.autoApprove || settings.autonomyMode === 'auto') && !destructive;
    if (settings.autonomyMode === 'plan') {
      const planMsg = store.addMessage(storageId, {
        botId,
        threadId: storageId,
        role: 'bot',
        kind: 'text',
        status: 'done',
        content: `当前为「只读/规划模式」，已拦截本机执行命令。请切换至「安全自动」或「全自动」后再执行：\n> ${text}`
      });
      runtime.emitNewMessage(botId, planMsg, storageId);
      return { mode: 'plan-blocked' };
    }
    if (autoOk) {
      const task = store.addTask({
        botId,
        threadId: storageId,
        type: 'computer',
        status: 'running',
        prompt: text,
        label: 'Codex 操作',
        destructive: false,
        resumable: false,
        approval: runtime.makeApprovalTicket(text, { state: 'approved', autoApproved: true, approvedAt: runtime.nowIso() })
      });
      runtime.emitTask(task);
      chat.runComputer({ botId, prompt: text, taskId: task.id, threadId: storageId }).catch(() => {});
      return { mode: 'computer' };
    }
    const taskId = crypto.randomUUID();
    const task = store.addTask({
      id: taskId,
      botId,
      threadId: storageId,
      type: 'computer',
      status: 'needs_approval',
      prompt: text,
      label: 'Codex 操作',
      destructive,
      resumable: !destructive,
      checkedPaths: preview ? preview.existing : undefined,
      skippedPaths: preview ? preview.skipped : undefined,
      approval: runtime.makeApprovalTicket(text, { taskId, kind: destructive ? 'destructive' : 'normal' })
    });
    runtime.emitTask(task);
    const approval = store.addMessage(storageId, {
      botId,
      threadId: storageId,
      role: 'bot',
      kind: 'approval',
      content: `即将在本机执行以下任务，确认后立即开始：\n${text}`,
      taskId: task.id,
      taskPrompt: text,
      destructive,
      blockedPaths: preview ? preview.blocked : undefined,
      deletePreview:
        preview && preview.paths.length
          ? { existing: preview.existing, skipped: preview.skipped, blocked: preview.blocked }
          : undefined,
      status: 'pending'
    });
    runtime.emitNewMessage(botId, approval, storageId);
    return { mode: 'approval', taskId: task.id };
  }

  const promptWithReply = replyTo ? `【引用 ${replyTo.author} 的内容】${replyTo.snippet}\n\n${text}` : text;
  chat.runChat({ botId, threadId: storageId, prompt: promptWithReply, allowDispatch: true, allowDiscuss: false }).catch(() => {});
  return { mode: 'chat' };
}

async function approveTask(taskIdOrRequest, options) {
  const request =
    taskIdOrRequest && typeof taskIdOrRequest === 'object' ? taskIdOrRequest : { taskId: taskIdOrRequest };
  const taskId = request.taskId || request.id;
  if (!taskId) throw new Error('缺少任务 ID');
  if (runtime.approvalLocks.has(taskId)) {
    throw new Error('该任务正在处理中，请勿重复操作');
  }
  runtime.approvalLocks.add(taskId);
  try {
    const confirmDestructive = request.confirmDestructive === true || Boolean(options && options.confirmDestructive);
    const task = store.listTasks().find((t) => t.id === taskId);
    if (!task) throw new Error('任务不存在');
    const ticketState = (task.approval && task.approval.state) || (task.status === 'needs_approval' ? 'pending' : '');
    if (ticketState === 'invalid') {
      throw new Error('该审批票据已失效（破坏性任务禁止自动重放），请重新发起任务');
    }
    if (task.status !== 'needs_approval' || (ticketState !== 'pending' && ticketState !== 'interrupted')) {
      throw new Error('任务已被处理或不在待批准状态，已阻止重复执行');
    }
    const destructiveTicket =
      Boolean(task.destructive) ||
      runtime.isDestructiveTask(task.prompt) ||
      Boolean(task.approval && task.approval.kind === 'destructive');
    if (destructiveTicket && !confirmDestructive) {
      throw new Error('破坏性任务需要二次显式确认，请点击「二次确认」后再执行');
    }
    const botId = task.botId;
    const storageId = task.threadId || store.getActiveThreadKey(botId);
    runtime.findBot(botId);

    const currentHash = runtime.computePathHash(runtime.extractDeletePaths(task.prompt));
    if (task.approval && task.approval.pathHash && currentHash !== task.approval.pathHash) {
      throw new Error('审批路径哈希校验失败，已拦截执行');
    }

    let preflight = null;
    try {
      preflight = runtime.preflightDeleteTask(task, task.prompt);
    } catch (e) {
      const msgs = store.listMessages(storageId).filter((m) => m.taskId === taskId && m.kind === 'approval');
      for (const m of msgs) {
        const updated = store.updateMessage(storageId, m.id, {
          status: 'cancelled',
          content: `${m.content || ''}\n\n（已拦截：${e.message}）`.trim()
        });
        if (updated) runtime.emitMessage(botId, updated, storageId);
      }
      const blocked = store.updateTask(taskId, {
        status: 'cancelled',
        error: e.message,
        runState: 'idle',
        resumable: false,
        approval: task.approval
          ? { ...task.approval, taskId, state: 'invalid', invalidReason: e.message, updatedAt: runtime.nowIso() }
          : runtime.makeApprovalTicket(task.prompt, { taskId, state: 'invalid', invalidReason: e.message }),
        endedAt: runtime.nowIso()
      });
      runtime.emitTask(blocked);
      return blocked;
    }

    const confirmedMeta = destructiveTicket ? { confirmedAt: runtime.nowIso(), confirmedBy: 'explicit-second-confirm' } : {};
    const approved = store.updateTask(taskId, {
      status: 'queued',
      destructive: destructiveTicket,
      resumable: false,
      checkedPaths: preflight ? preflight.existing : task.checkedPaths,
      skippedPaths: preflight ? preflight.skipped : task.skippedPaths,
      blockedPaths: preflight ? preflight.blocked : task.blockedPaths,
      approval: task.approval
        ? {
            ...task.approval,
            taskId,
            kind: destructiveTicket ? 'destructive' : task.approval.kind || 'normal',
            state: 'approved',
            approvedAt: runtime.nowIso(),
            updatedAt: runtime.nowIso(),
            ...confirmedMeta
          }
        : runtime.makeApprovalTicket(task.prompt, {
            taskId,
            kind: destructiveTicket ? 'destructive' : 'normal',
            state: 'approved',
            approvedAt: runtime.nowIso(),
            ...confirmedMeta
          })
    });
    const msgs = store.listMessages(storageId).filter((m) => m.taskId === taskId && m.kind === 'approval');
    for (const m of msgs) {
      const updated = store.updateMessage(storageId, m.id, {
        status: 'approved',
        taskPrompt: m.taskPrompt || task.prompt
      });
      runtime.emitMessage(botId, updated, storageId);
    }
    runtime.emitTask(approved);
    chat.runComputer({ botId, prompt: task.prompt, taskId, threadId: storageId }).catch(() => {});
    return approved;
  } finally {
    runtime.approvalLocks.delete(taskId);
  }
}

function cancelTask(taskId) {
  const controller = runtime.active.get(taskId);
  if (controller) controller.abort();
  const task = store.listTasks().find((t) => t.id === taskId);
  if (!task) return null;
  const approval = task.approval ? { ...task.approval, state: 'cancelled', updatedAt: runtime.nowIso() } : task.approval;
  if (task.status === 'needs_approval') {
    const botId = task.botId;
    const storageId = task.threadId || store.getActiveThreadKey(botId);
    const msgs = store.listMessages(storageId).filter((m) => m.taskId === taskId && m.kind === 'approval');
    for (const m of msgs) {
      const updated = store.updateMessage(storageId, m.id, { status: 'cancelled' });
      if (updated) runtime.emitMessage(botId, updated, storageId);
    }
    const t = store.updateTask(taskId, {
      status: 'cancelled',
      approval,
      resumable: false,
      runState: 'idle',
      endedAt: runtime.nowIso()
    });
    runtime.emitTask(t);
    return t;
  }
  return store.updateTask(taskId, { approval, resumable: false });
}

function rejectTask(taskId) {
  const task = store.listTasks().find((t) => t.id === taskId);
  if (!task) throw new Error('任务不存在');
  const botId = task.botId;
  const storageId = task.threadId || store.getActiveThreadKey(botId);
  const msgs = store.listMessages(storageId).filter((m) => m.taskId === taskId && m.kind === 'approval');
  for (const m of msgs) {
    const updated = store.updateMessage(storageId, m.id, {
      kind: 'text',
      status: 'cancelled',
      content: '已拒绝这次本机操作。'
    });
    runtime.emitMessage(botId, updated, storageId);
  }
  const t = store.updateTask(taskId, {
    status: 'cancelled',
    resumable: false,
    approval: task.approval ? { ...task.approval, state: 'cancelled', updatedAt: runtime.nowIso() } : task.approval,
    endedAt: runtime.nowIso()
  });
  runtime.emitTask(t);
  return t;
}

async function answerChoice(botId, messageId, label, threadId = null) {
  const storageId = runtime.threadStorageId(botId, threadId);
  const msgs = store.listMessages(storageId);
  const msg = msgs.find((m) => m.id === messageId);
  if (!msg) throw new Error('消息不存在');
  const updated = store.updateMessage(storageId, messageId, { answered: label });
  runtime.emitMessage(botId, updated, storageId);
  return sendMessage(botId, `我选择：${label}。按这个来。`, null, storageId);
}

async function retryMessage(botId, messageId, threadId = null) {
  const bot = runtime.findBot(botId);
  const storageId = runtime.threadStorageId(botId, threadId);
  const scopedBot = runtime.resolveScopedBot(bot, storageId);
  const msgs = store.listMessages(storageId);
  const idx = msgs.findIndex((m) => m.id === messageId);
  if (idx < 0) throw new Error('消息不存在');
  const msg = msgs[idx];

  if (/\b402\b|Insufficient\s*Balance|余额不足/i.test(msg.content || '')) {
    throw new Error('当前接口余额不足（HTTP 402），请先充值或切换供应商，禁止重试');
  }

  if (msg.kind === 'dispatch' && msg.dispatch) {
    const d = msg.dispatch;
    const plan = {
      goal: d.task,
      steps: [
        {
          id: 1,
          to: d.to,
          role: d.role || '',
          task: d.task,
          accept: '',
          after: [],
          scope: '',
          readOnly: false,
          direct: true,
          why: d.why || '重试派活',
          handoff: ''
        }
      ],
      synthesize: false
    };
    mission
      .runMission({
        leadBot: scopedBot,
        storageId,
        plan,
        surface: mission.chatSurface(scopedBot, storageId)
      })
      .catch(() => {});
    return { mode: 'retry-dispatch' };
  }

  let prompt = '';
  if (msg.taskId) {
    const linked = store.listTasks().find((t) => t.id === msg.taskId);
    if (linked && linked.prompt) prompt = linked.prompt;
  }
  if (!prompt) {
    for (let i = idx - 1; i >= 0; i--) {
      if (msgs[i].role === 'user' && msgs[i].content) {
        prompt = msgs[i].content;
        break;
      }
    }
  }
  if (!prompt) throw new Error('找不到可重试的原始提示词');
  if (msg.role === 'bot' && msg.kind === 'text' && (msg.status === 'error' || msg.status === 'cancelled')) {
    const cleaned = store.removeMessage(storageId, msg.id);
    runtime.emit({ type: 'messages:replace', botId, threadId: storageId, messages: cleaned });
  }
  if (bot.kind === 'group') {
    group.runGroupChat({ group: scopedBot, prompt, threadId: storageId }).catch(() => {});
    return { mode: 'retry-group' };
  }
  if (bot.engine === 'codex') {
    chat.runComputer({ botId, prompt, threadId: storageId }).catch(() => {});
    return { mode: 'retry-computer' };
  }
  chat.runChat({ botId, threadId: storageId, prompt, allowDispatch: true, allowDiscuss: false }).catch(() => {});
  return { mode: 'retry-chat' };
}

async function resumeTask(taskId) {
  if (!taskId) throw new Error('缺少任务 ID');
  if (runtime.approvalLocks.has(taskId)) {
    throw new Error('该任务正在恢复中，请勿重复操作');
  }
  runtime.approvalLocks.add(taskId);
  try {
    const task = store.listTasks().find((t) => t.id === taskId);
    if (!task) throw new Error('任务不存在');
    const destructive =
      !!task.destructive ||
      runtime.isDestructiveTask(task.prompt) ||
      (task.approval && task.approval.kind === 'destructive');
    const ticketState = (task.approval && task.approval.state) || '';
    if (destructive || ticketState === 'invalid') {
      const t = store.updateTask(taskId, {
        status: 'cancelled',
        resumable: false,
        runState: 'idle',
        approval: {
          ...(task.approval || runtime.makeApprovalTicket(task.prompt, { taskId })),
          taskId,
          state: 'invalid',
          invalidReason: '破坏性任务已失效，禁止重放',
          updatedAt: runtime.nowIso()
        },
        endedAt: runtime.nowIso()
      });
      runtime.emitTask(t);
      throw new Error('破坏性任务已失效，禁止重放');
    }
    if (task.status === 'running' || task.status === 'queued' || task.status === 'done' || ticketState === 'approved') {
      throw new Error('任务已处于执行或完成状态，已阻止重复重放');
    }
    const recoverable =
      task.resumable || ticketState === 'pending' || ticketState === 'interrupted' || task.status === 'needs_approval';
    if (!recoverable) throw new Error('该任务不在可恢复状态');

    const botId = task.botId;
    const storageId = task.threadId || store.getActiveThreadKey(botId);
    runtime.findBot(botId);
    const approval = {
      ...(task.approval || runtime.makeApprovalTicket(task.prompt, { taskId })),
      taskId,
      state: 'approved',
      approvedAt: runtime.nowIso(),
      updatedAt: runtime.nowIso(),
      resumedAt: runtime.nowIso()
    };

    if (task.type === 'computer') {
      let preflight = null;
      try {
        preflight = runtime.preflightDeleteTask(task, task.prompt);
      } catch (e) {
        const msgs = store.listMessages(storageId).filter((m) => m.taskId === taskId && m.kind === 'approval');
        for (const m of msgs) {
          const updated = store.updateMessage(storageId, m.id, {
            status: 'cancelled',
            content: `${m.content || ''}\n\n（恢复被拦截：${e.message}）`.trim()
          });
          if (updated) runtime.emitMessage(botId, updated, storageId);
        }
        const t = store.updateTask(taskId, {
          status: 'cancelled',
          resumable: false,
          error: e.message,
          approval: { ...approval, state: 'invalid', invalidReason: e.message, updatedAt: runtime.nowIso() },
          endedAt: runtime.nowIso()
        });
        runtime.emitTask(t);
        throw e;
      }
      const queued = store.updateTask(taskId, {
        status: 'queued',
        resumable: false,
        approval,
        checkedPaths: preflight ? preflight.existing : task.checkedPaths,
        skippedPaths: preflight ? preflight.skipped : task.skippedPaths
      });
      const msgs = store.listMessages(storageId).filter((m) => m.taskId === taskId && m.kind === 'approval');
      for (const m of msgs) {
        const updated = store.updateMessage(storageId, m.id, {
          status: 'approved',
          taskPrompt: m.taskPrompt || task.prompt
        });
        if (updated) runtime.emitMessage(botId, updated, storageId);
      }
      runtime.emitTask(queued);
      chat.runComputer({ botId, prompt: task.prompt, taskId, threadId: storageId }).catch(() => {});
      return { mode: 'resume-computer', task: queued };
    }

    if (task.type === 'dispatch' && task.messageId && task.hostBotId) {
      store.updateTask(taskId, { resumable: false, approval });
      return retryMessage(task.hostBotId, task.messageId, task.threadId || null);
    }

    const t = store.updateTask(taskId, {
      status: 'done',
      resumable: false,
      approval,
      output: '已重新确认，重新发起。',
      endedAt: runtime.nowIso()
    });
    runtime.emitTask(t);
    chat.runChat({ botId, threadId: storageId, prompt: task.prompt }).catch(() => {});
    return { mode: 'resume-chat', task: t };
  } finally {
    runtime.approvalLocks.delete(taskId);
  }
}

async function editAndResend(botId, messageId, newText, threadId = null) {
  runtime.findBot(botId);
  const clean = String(newText || '').trim();
  if (!clean) throw new Error('消息内容不能为空');
  const storageId = runtime.threadStorageId(botId, threadId);
  const exists = store.listMessages(storageId).some((m) => m.id === messageId);
  if (!exists) throw new Error('找不到要编辑的历史消息');
  cancelBotTasks(botId, storageId);
  const remaining = store.truncateMessagesFrom(storageId, messageId);
  const updatedBot = store.resetBotSession(botId, storageId);
  runtime.emit({ type: 'bot:update', bot: updatedBot });
  runtime.emit({ type: 'messages:replace', botId, threadId: storageId, messages: remaining });
  return sendMessage(botId, clean, null, storageId);
}

function cancelBotTasks(botId, threadId = null) {
  const list = store.listTasks().filter((t) => {
    if (t.botId !== botId && t.hostBotId !== botId) return false;
    if (t.status !== 'running' && t.status !== 'queued') return false;
    if (threadId) {
      const taskTid = t.threadId || store.getActiveThreadKey(t.hostBotId || t.botId);
      return taskTid === threadId;
    }
    return true;
  });
  for (const t of list) {
    cancelTask(t.id);
  }
  return list.length;
}

function cancelAll() {
  for (const controller of runtime.active.values()) {
    try {
      controller.abort();
    } catch (e) {}
  }
}

module.exports = {
  sendMessage,
  approveTask,
  cancelTask,
  rejectTask,
  answerChoice,
  retryMessage,
  resumeTask,
  editAndResend,
  cancelBotTasks,
  cancelAll
};

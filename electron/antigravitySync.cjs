const store = require('./store.cjs');
const defaultAg = require('./engines/antigravity.cjs');

let agClientRef = defaultAg;
let emitter = () => {};
let flushInFlight = null;

function setEmitter(fn) {
  emitter = typeof fn === 'function' ? fn : () => {};
}

function setAntigravityClient(client) {
  agClientRef = client || defaultAg;
}

function agClient() {
  return agClientRef;
}

function defaultAgModel(bot) {
  if (bot && bot.model && String(bot.model).trim()) return String(bot.model).trim();
  const s = store.settings();
  const list = Array.isArray(s && s.models) ? s.models : store.DEFAULT_MODELS;
  return (list && list[0]) || 'gemini-4-hydrogen-xhigh';
}

function findAgMembers(bot, allBots) {
  if (!bot || bot.kind !== 'group' || !Array.isArray(bot.memberIds)) return [];
  const map = new Map((allBots || []).map((b) => [b.id, b]));
  return bot.memberIds.map((id) => map.get(id)).filter((m) => m && m.engine === 'antigravity');
}

function shouldSyncThreadCreate(bot, allBots) {
  if (!bot) return false;
  if (typeof agClient().isCliMode === 'function' && agClient().isCliMode()) return false;
  if (bot.kind !== 'group') return bot.engine === 'antigravity';
  return findAgMembers(bot, allBots).length > 0;
}

function getThread(bot, threadId) {
  if (!bot || !Array.isArray(bot.threads)) return null;
  return bot.threads.find((t) => t.id === threadId) || null;
}

function buildConversationTitle(bot, thread, member = null) {
  const bName = (bot && bot.name) || 'Antigravity';
  const tTitle = (thread && thread.title) || '新项目';
  if (member && member.name) return `${bName} · ${member.name} · ${tTitle}`;
  return `${bName} · ${tTitle}`;
}

async function syncOnThreadCreate(botId, threadId) {
  const allBots = store.listBots();
  const bot = allBots.find((b) => b.id === botId);
  const thread = getThread(bot, threadId);
  if (!bot || !thread || !shouldSyncThreadCreate(bot, allBots)) {
    return { skipped: true };
  }

  const ag = agClient();
  if (bot.kind !== 'group') {
    if (thread.conversationId && ag.conversationExists(thread.conversationId)) {
      if (thread.agPendingCreate) {
        const updatedBot = store.updateThreadSession(bot.id, thread.id, { agPendingCreate: false });
        emitter({ type: 'bot:update', bot: updatedBot });
      }
      return { ok: true, conversationId: thread.conversationId, reused: true };
    }
    try {
      const created = await ag.createConversation({
        title: buildConversationTitle(bot, thread),
        model: defaultAgModel(bot),
        tags: ['grokbot'],
        workdir: thread.workdir || ''
      });
      const updatedBot = store.updateThreadSession(bot.id, thread.id, {
        conversationId: created.conversationId,
        agPendingCreate: false
      });
      emitter({ type: 'bot:update', bot: updatedBot });
      return { ok: true, conversationId: created.conversationId };
    } catch (e) {
      if (e && !e.unsupported) {
        const updatedBot = store.updateThreadSession(bot.id, thread.id, { agPendingCreate: true });
        emitter({ type: 'bot:update', bot: updatedBot });
      }
      return { ok: false, offline: Boolean(e && e.offline), error: (e && e.message) || String(e) };
    }
  }

  // 协作群中包含 Antigravity 成员：为每个 Antigravity 成员在此项目线程上分配 1 个专属对话
  const agMembers = findAgMembers(bot, allBots);
  const nextSessions = { ...(thread.groupSessions || {}) };
  let changed = false;
  let anyPending = false;
  let lastError = '';

  for (const member of agMembers) {
    const existing = nextSessions[member.id];
    if (existing && ag.conversationExists(existing)) continue;
    try {
      const created = await ag.createConversation({
        title: buildConversationTitle(bot, thread, member),
        model: defaultAgModel(member),
        tags: ['grokbot'],
        workdir: thread.workdir || ''
      });
      nextSessions[member.id] = created.conversationId;
      changed = true;
    } catch (e) {
      if (e && !e.unsupported) anyPending = true;
      lastError = (e && e.message) || String(e);
    }
  }

  if (changed || thread.agPendingCreate !== anyPending) {
    const updatedBot = store.updateThreadSession(bot.id, thread.id, {
      groupSessions: nextSessions,
      agPendingCreate: anyPending
    });
    emitter({ type: 'bot:update', bot: updatedBot });
  }
  return { ok: !anyPending, pending: anyPending, error: lastError || undefined };
}

async function syncOnThreadRename(botId, threadId, newTitle) {
  const ag = agClient();
  if (typeof ag.isCliMode === 'function' && ag.isCliMode()) return { skipped: true };
  const allBots = store.listBots();
  const bot = allBots.find((b) => b.id === botId);
  const thread = getThread(bot, threadId);
  if (!bot || !thread) return { skipped: true };

  const targets = [];
  if (bot.kind !== 'group') {
    if (bot.engine === 'antigravity' && thread.conversationId) {
      targets.push({
        conversationId: thread.conversationId,
        title: buildConversationTitle(bot, { ...thread, title: newTitle })
      });
    }
  } else {
    for (const member of findAgMembers(bot, allBots)) {
      const cid = thread.groupSessions && thread.groupSessions[member.id];
      if (cid) {
        targets.push({
          conversationId: cid,
          title: buildConversationTitle(bot, { ...thread, title: newTitle }, member)
        });
      }
    }
  }
  if (!targets.length) return { skipped: true };

  let allOk = true;
  for (const item of targets) {
    try {
      await ag.renameConversation(item.conversationId, item.title);
      store.removeAgRename(item.conversationId);
    } catch (e) {
      allOk = false;
      if (e && !e.unsupported) {
        store.enqueueAgRename(item.conversationId, item.title);
      }
    }
  }
  return { ok: allOk };
}

async function deleteConversationsBestEffort(conversationIds) {
  const list = Array.from(new Set((conversationIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
  if (!list.length) return { ok: true, deleted: [], queued: [] };

  const ag = agClient();
  const deleted = [];
  const queued = [];
  for (const cid of list) {
    store.removeAgRename(cid);
    try {
      await ag.deleteConversation(cid);
      store.removeAgDeletes([cid]);
      deleted.push(cid);
    } catch (e) {
      if (e && e.unsupported) continue;
      store.enqueueAgDelete([cid]);
      queued.push(cid);
    }
  }
  return { ok: queued.length === 0, deleted, queued };
}

async function createThreadSynced(botId, opts = {}) {
  const created = store.createThread(botId, opts);
  await syncOnThreadCreate(botId, created.thread.id).catch(() => {});
  const freshBot = store.listBots().find((b) => b.id === botId) || created.bot;
  const freshThread = getThread(freshBot, created.thread.id) || created.thread;
  return { bot: freshBot, thread: freshThread };
}

async function renameThreadSynced(botId, threadId, title) {
  const res = store.renameThread(botId, threadId, title);
  await syncOnThreadRename(botId, threadId, res.thread.title).catch(() => {});
  return res;
}

async function removeThreadSynced(botId, threadId) {
  const allBots = store.listBots();
  const bot = allBots.find((b) => b.id === botId);
  const thread = getThread(bot, threadId);
  const agIds = bot && thread ? store.collectThreadAgConversationIds(bot, thread, allBots) : [];
  const res = store.removeThread(botId, threadId);
  const syncResult = await deleteConversationsBestEffort(agIds);
  return { ...res, agSync: syncResult };
}

async function deleteBotSynced(botId) {
  const allBots = store.listBots();
  const bot = allBots.find((b) => b.id === botId);
  const agIds = new Set();
  if (bot) {
    const threads = Array.isArray(bot.threads) ? bot.threads : [];
    for (const t of threads) {
      for (const cid of store.collectThreadAgConversationIds(bot, t, allBots)) {
        agIds.add(cid);
      }
    }
    if (bot.engine === 'antigravity') {
      if (bot.conversationId) agIds.add(bot.conversationId);
      if (bot.consultConversationId) agIds.add(bot.consultConversationId);
    }
  }
  const bots = store.deleteBot(botId);
  await deleteConversationsBestEffort(Array.from(agIds));
  return bots;
}

function hasPendingWork() {
  const state = store.getAgSyncState();
  if ((state.pendingDeletes && state.pendingDeletes.length > 0) || (state.pendingRenames && state.pendingRenames.length > 0)) {
    return true;
  }
  const allBots = store.listBots();
  for (const bot of allBots) {
    if (!shouldSyncThreadCreate(bot, allBots)) continue;
    for (const t of bot.threads || []) {
      if (t && t.agPendingCreate) return true;
    }
  }
  return false;
}

async function flushPendingSync() {
  if (flushInFlight) return flushInFlight;
  flushInFlight = (async () => {
    const ag = agClient();
    const cliMode = typeof ag.isCliMode === 'function' && ag.isCliMode();
    if (!cliMode) {
      try {
        await ag.findHubAsync();
      } catch (e) {
        return { online: false };
      }
    } else {
      const st = await ag.status();
      if (!st || !st.available) return { online: false };
    }

    const state = store.getAgSyncState();
    const pendingDeletes = state.pendingDeletes.slice();
    for (const cid of pendingDeletes) {
      try {
        await ag.deleteConversation(cid);
        store.removeAgDeletes([cid]);
      } catch (e) {
        if (e && e.unsupported) store.removeAgDeletes([cid]);
      }
    }

    if (cliMode) {
      return { online: true };
    }

    const pendingRenames = state.pendingRenames.slice();
    for (const item of pendingRenames) {
      try {
        await ag.renameConversation(item.conversationId, item.title);
        store.removeAgRename(item.conversationId);
      } catch (e) {
        if (e && e.unsupported) store.removeAgRename(item.conversationId);
      }
    }

    const allBots = store.listBots();
    for (const bot of allBots) {
      if (!shouldSyncThreadCreate(bot, allBots)) continue;
      for (const t of bot.threads || []) {
        if (t && t.agPendingCreate) {
          await syncOnThreadCreate(bot.id, t.id).catch(() => {});
        }
      }
    }

    return { online: true };
  })().finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
}

module.exports = {
  setEmitter,
  setAntigravityClient,
  shouldSyncThreadCreate,
  syncOnThreadCreate,
  syncOnThreadRename,
  deleteConversationsBestEffort,
  createThreadSynced,
  renameThreadSynced,
  removeThreadSynced,
  deleteBotSynced,
  hasPendingWork,
  flushPendingSync
};

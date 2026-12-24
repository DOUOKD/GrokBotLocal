const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-ag-sync-'));
const fakeHome = path.join(tmp, 'home');
const fakeAgData = path.join(fakeHome, '.gemini', 'antigravity');
fs.mkdirSync(path.join(fakeAgData, 'daemon'), { recursive: true });
fs.mkdirSync(path.join(fakeAgData, 'conversations'), { recursive: true });

process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;
process.env.GROKBOT_SECRETS_PLAIN = '1';
process.env.GROKBOT_SECRETS_FILE = path.join(tmp, 'secrets.json');
process.env.GROKBOT_USAGE_DIR = path.join(tmp, 'usage');

const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(
  path.join(dataDir, 'grokbot.json'),
  JSON.stringify({
    version: 2,
    schemaVersion: 5,
    bots: [
      {
        id: 'bot-claude',
        name: 'Claude',
        role: '思考与代码',
        color: '#00b3a4',
        blob: 0,
        engine: 'claude',
        effort: 'high',
        workdir: 'D:\\UserDailyWork',
        memory: '',
        memoryItems: [],
        createdAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'bot-ag',
        name: 'Antigravity',
        role: '重活与调研',
        color: '#8b5cf6',
        blob: 2,
        engine: 'antigravity',
        effort: 'high',
        workdir: 'D:\\Antigravity工作文件',
        memory: '',
        memoryItems: [],
        createdAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'bot-grp',
        name: '核心协作群',
        kind: 'group',
        role: '协作群',
        color: '#2563eb',
        blob: 1,
        engine: 'claude',
        memberIds: ['bot-claude', 'bot-ag'],
        hostBotId: 'bot-claude',
        effort: 'high',
        memory: '',
        memoryItems: [],
        createdAt: '2026-12-01T00:00:00.000Z'
      }
    ],
    messages: {
      'bot-claude': [],
      'bot-ag': [],
      'bot-grp': []
    },
    tasks: [],
    routines: [],
    settings: {
      antigravity: { transport: 'desktop', dataDir: fakeAgData },
      claude: { baseUrl: 'https://api.deepseek.com/anthropic', authToken: 'sk-test', model: 'deepseek-chat' },
      codex: { enabled: true }
    }
  }),
  'utf8'
);

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => tmp },
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString()
      },
      ipcMain: { handle: () => {} },
      shell: {},
      dialog: {},
      BrowserWindow: class {}
    };
  }
  return origLoad.apply(this, arguments);
};

const store = require('../electron/store.cjs');
const antigravity = require('../electron/engines/antigravity.cjs');
const antigravitySync = require('../electron/antigravitySync.cjs');

async function startMockHub() {
  const state = {
    online: true,
    created: [],
    renamed: [],
    deleted: [],
    conversations: new Map()
  };
  let seq = 0;
  const server = http.createServer((req, res) => {
    if (!state.online) {
      res.destroy();
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let json = {};
      try { json = body ? JSON.parse(body) : {}; } catch (e) {}
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/product.v1.ConversationService/CreateConversation') {
        seq += 1;
        const cid = `conv-${seq}-${Date.now()}`;
        const rec = { id: cid, projectId: json.projectId, title: json.title, tags: json.tags || [] };
        state.conversations.set(cid, rec);
        state.created.push(rec);
        fs.writeFileSync(
          path.join(fakeAgData, 'conversations', `${cid}.db`),
          Buffer.from(`mockdb:${json.projectId}:${cid}`, 'utf8')
        );
        res.end(JSON.stringify({
          conversation: {
            id: cid,
            metadata: { projectId: json.projectId, tags: json.tags || [] },
            annotations: { title: json.title }
          }
        }));
        return;
      }
      if (req.url === '/product.v1.ConversationService/UpdateConversation') {
        const cid = json.conversationId;
        const rec = state.conversations.get(cid);
        if (!rec) {
          res.statusCode = 404;
          res.end(JSON.stringify({ code: 'not_found', message: 'not found' }));
          return;
        }
        if (json.annotations && json.annotations.title) rec.title = json.annotations.title;
        state.renamed.push({ conversationId: cid, title: rec.title });
        res.end(JSON.stringify({ conversation: { id: cid, annotations: { title: rec.title } } }));
        return;
      }
      if (req.url === '/product.v1.ConversationService/DeleteConversation') {
        const cid = json.conversationId;
        if (!state.conversations.has(cid)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ code: 'not_found', message: 'not found' }));
          return;
        }
        state.conversations.delete(cid);
        state.deleted.push(cid);
        try { fs.unlinkSync(path.join(fakeAgData, 'conversations', `${cid}.db`)); } catch (e) {}
        res.end('{}');
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  fs.writeFileSync(
    path.join(fakeAgData, 'daemon', `hub_${port}.json`),
    JSON.stringify({ pid: process.pid, httpPort: port, csrfToken: 'test-csrf', lsVersion: '2.39.0' }),
    'utf8'
  );
  return { server, state, port };
}

async function main() {
  store.init();
  const events = [];
  antigravitySync.setEmitter((e) => events.push(e));

  // Verify resolveProject ALWAYS isolates to GrokBot 专属 even when workdir matches a user daily project
  const projDir = path.join(fakeHome, '.gemini', 'config', 'projects');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, 'user-daily-proj.json'),
    JSON.stringify({
      id: 'user-daily-proj',
      name: 'Antigravity工作文件',
      projectResources: { resources: [{ folderUri: 'file:///d%3A/Antigravity%E5%B7%A5%E4%BD%9C%E6%96%87%E4%BB%B6' }] }
    }),
    'utf8'
  );
  const resolved = antigravity.resolveProject('D:\\Antigravity工作文件', 'Antigravity工作文件');
  assert.strictEqual(resolved.id, '9b2e4c10-7a3f-4d8e-9c12-67726f6b626f', 'must isolate into GrokBot 专属 even if workdir matches daily project');

  const { server, state, port } = await startMockHub();
  try {
    // 1. Creating thread on Claude (non-antigravity) must NOT create any Antigravity conversation
    const claudeProj = await antigravitySync.createThreadSynced('bot-claude', { title: 'Claude项目2' });
    assert.strictEqual(claudeProj.thread.conversationId, null, 'non-antigravity bot thread must not allocate AG conversation');
    assert.strictEqual(state.created.length, 0, 'no AG conversation created for Claude bot');

    // 2. Creating thread on Antigravity bot creates 1 dedicated conversation under GrokBot 专属
    const agProj2 = await antigravitySync.createThreadSynced('bot-ag', { title: '敏捷实验项目' });
    assert(agProj2.thread.conversationId, 'AG thread must immediately receive conversationId');
    assert.strictEqual(agProj2.thread.agPendingCreate, false);
    assert.strictEqual(state.created.length, 1);
    assert.strictEqual(state.created[0].projectId, '9b2e4c10-7a3f-4d8e-9c12-67726f6b626f');
    assert(state.created[0].tags.includes('grokbot'));
    assert.strictEqual(state.created[0].title, '[GrokBot] Antigravity · 敏捷实验项目');
    assert(antigravity.conversationExists(agProj2.thread.conversationId), 'mock .db created on disk');

    // 3. Creating a 2nd thread on Antigravity creates a 2nd distinct conversation
    const agProj3 = await antigravitySync.createThreadSynced('bot-ag', { title: '独立重构线' });
    assert(agProj3.thread.conversationId);
    assert.notStrictEqual(agProj3.thread.conversationId, agProj2.thread.conversationId);
    assert.strictEqual(state.created.length, 2);

    // 4. Creating a thread on a Group with an Antigravity member allocates 1 groupSession for AG member
    const grpProj = await antigravitySync.createThreadSynced('bot-grp', { title: '协作新项目' });
    assert(grpProj.thread.groupSessions && grpProj.thread.groupSessions['bot-ag'], 'group with AG member binds 1 AG session');
    assert.strictEqual(state.created.length, 3);

    // 5. Renaming thread on Antigravity updates conversation title in Antigravity
    await antigravitySync.renameThreadSynced('bot-ag', agProj2.thread.id, '敏捷实验-重命名');
    assert.strictEqual(state.conversations.get(agProj2.thread.conversationId).title, '[GrokBot] Antigravity · 敏捷实验-重命名');

    // 6. Deleting thread on Antigravity deletes its corresponding conversation in Antigravity
    const deletedCid2 = agProj2.thread.conversationId;
    await antigravitySync.removeThreadSynced('bot-ag', agProj2.thread.id);
    assert(!state.conversations.has(deletedCid2), 'deleted thread conversation must be removed in AG');
    assert(state.deleted.includes(deletedCid2));

    // Deleting group thread also removes its AG groupSession
    const grpAgCid = grpProj.thread.groupSessions['bot-ag'];
    await antigravitySync.removeThreadSynced('bot-grp', grpProj.thread.id);
    assert(!state.conversations.has(grpAgCid), 'deleted group thread must remove its AG conversation');

    // 7. Offline compensation: simulate Antigravity offline (remove hub file)
    const hubFile = path.join(fakeAgData, 'daemon', `hub_${port}.json`);
    const hubContent = fs.readFileSync(hubFile, 'utf8');
    fs.unlinkSync(hubFile);
    state.online = false;

    const agOfflineProj = await antigravitySync.createThreadSynced('bot-ag', { title: '离线新建项目' });
    assert.strictEqual(agOfflineProj.thread.conversationId, null);
    assert.strictEqual(agOfflineProj.thread.agPendingCreate, true, 'offline thread create marked pending');

    // Delete agProj3 while offline -> local removal succeeds immediately, cid queued for delete
    const cid3 = agProj3.thread.conversationId;
    await antigravitySync.removeThreadSynced('bot-ag', agProj3.thread.id);
    assert(state.conversations.has(cid3), 'AG still offline so conversation still on server temporarily');
    assert(store.getAgSyncState().pendingDeletes.includes(cid3), 'pending delete persisted in store');
    store.flush();

    // Bring Antigravity back online -> flushPendingSync executes both pending delete and pending create
    fs.writeFileSync(hubFile, hubContent, 'utf8');
    state.online = true;
    assert.strictEqual(antigravitySync.hasPendingWork(), true);
    const flushRes = await antigravitySync.flushPendingSync();
    assert.strictEqual(flushRes.online, true);
    assert(!state.conversations.has(cid3), 'pending delete flushed when AG came online');
    assert.strictEqual(store.getAgSyncState().pendingDeletes.length, 0);
    const botAgAfter = store.listBots().find((b) => b.id === 'bot-ag');
    const offlineBound = botAgAfter.threads.find((t) => t.id === agOfflineProj.thread.id);
    assert(offlineBound && offlineBound.conversationId, 'pending create flushed and bound when AG came online');
    assert.strictEqual(offlineBound.agPendingCreate, false);
    assert.strictEqual(antigravitySync.hasPendingWork(), false);

    console.log('ALL ANTIGRAVITY PROJECT SYNC TESTS PASSED');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

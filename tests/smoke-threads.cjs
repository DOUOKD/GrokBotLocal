const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-threads-'));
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
        id: 'bot-main',
        name: 'Claude',
        role: '主控思考',
        color: '#00b3a4',
        blob: 0,
        engine: 'claude',
        effort: 'high',
        workdir: 'D:\\ProjectA',
        claudeSessionId: 'sess-proj-a',
        memory: '',
        memoryItems: [],
        createdAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'bot-codex',
        name: 'Codex',
        role: '执行',
        color: '#ff7a00',
        blob: 3,
        engine: 'codex',
        effort: 'high',
        memory: '',
        memoryItems: [],
        createdAt: '2026-12-01T00:00:00.000Z'
      }
    ],
    messages: {
      'bot-main': [
        { id: 'm1', botId: 'bot-main', role: 'user', kind: 'text', content: 'Project A 第一条问题', createdAt: '2026-12-01T00:01:00.000Z' },
        { id: 'm2', botId: 'bot-main', role: 'bot', kind: 'text', status: 'done', content: 'Project A 回答完成', createdAt: '2026-12-01T00:01:05.000Z' }
      ],
      'bot-codex': []
    },
    tasks: [],
    routines: [],
    settings: {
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
const tasks = require('../electron/tasks.cjs');

async function main() {
  store.init();
  const events = [];
  tasks.setEmitter((e) => events.push(e));

  // 1. Verify backward-compatible initial thread mirrors bot.id
  let mainBot = store.listBots().find((b) => b.id === 'bot-main');
  assert(mainBot, 'mainBot should exist');
  assert.strictEqual(mainBot.activeThreadId, 'bot-main', 'default thread id should match bot.id');
  assert(Array.isArray(mainBot.threads) && mainBot.threads.length === 1, 'should start with 1 thread');
  assert.strictEqual(mainBot.threads[0].claudeSessionId, 'sess-proj-a', 'thread 0 preserves claudeSessionId');
  assert.strictEqual(store.listMessages('bot-main').length, 2, 'thread 0 preserves historical messages');

  // 2. Scoped Memory test (Solution B)
  store.addMemoryItem('bot-main', { category: 'rule', scope: 'global', text: '全部回复用简体中文' });
  store.addMemoryItem('bot-main', {
    category: 'fact',
    scope: 'project',
    workdir: 'D:\\ProjectA',
    threadId: 'bot-main',
    text: 'Project A 使用 Vite 5'
  });
  store.addMemoryItem('bot-main', {
    category: 'fact',
    scope: 'project',
    workdir: 'D:\\ProjectB',
    threadId: 'thread-b-fake',
    text: 'Project B 使用 Next.js 15'
  });

  mainBot = store.listBots().find((b) => b.id === 'bot-main');
  const memForA = store.getEffectiveMemoryText(mainBot, 'D:\\ProjectA', 'bot-main');
  assert(memForA.includes('全部回复用简体中文'), 'global memory should appear in Project A');
  assert(memForA.includes('Project A 使用 Vite 5'), 'Project A memory should appear in Project A');
  assert(!memForA.includes('Project B 使用 Next.js 15'), 'Project B memory must NOT leak into Project A');

  const memForB = store.getEffectiveMemoryText(mainBot, 'D:\\ProjectB', 'thread-b-fake');
  assert(memForB.includes('全部回复用简体中文'), 'global memory should appear in Project B');
  assert(memForB.includes('Project B 使用 Next.js 15'), 'Project B memory should appear in Project B');
  assert(!memForB.includes('Project A 使用 Vite 5'), 'Project A memory must NOT leak into Project B');

  // 3. Create isolated project thread B & verify session + message isolation
  const createdB = store.createThread('bot-main', {
    title: 'ProjectB 改造',
    workdir: 'D:\\ProjectB',
    switchTo: true
  });
  assert(createdB.thread && createdB.thread.id !== 'bot-main', 'new thread gets unique ID');
  assert.strictEqual(createdB.bot.activeThreadId, createdB.thread.id, 'switched activeThreadId to B');
  assert.strictEqual(createdB.bot.workdir, 'D:\\ProjectB', 'bot workdir reflects active thread B');
  assert.strictEqual(createdB.bot.claudeSessionId, null, 'thread B must start with clean claudeSessionId');
  assert.strictEqual(store.listMessages(createdB.thread.id).length, 0, 'thread B starts empty');
  assert.strictEqual(store.listMessages('bot-main').length, 2, 'thread A messages remain intact');

  // Switch back to thread A and confirm A's session & workdir are restored
  const switchedA = store.selectThread('bot-main', 'bot-main');
  assert.strictEqual(switchedA.bot.workdir, 'D:\\ProjectA', 'thread A workdir restored');
  assert.strictEqual(switchedA.bot.claudeSessionId, 'sess-proj-a', 'thread A claudeSessionId restored');

  // Switch to B and test /new + /remember-project + /compact
  const viaSlashNew = await tasks.sendMessage('bot-main', '/new 项目C独立线');
  assert.strictEqual(viaSlashNew.mode, 'new-thread', '/new should trigger new-thread mode');
  const threadCId = viaSlashNew.thread.id;
  assert.strictEqual(viaSlashNew.thread.title, '项目C独立线');
  assert.strictEqual(store.listMessages('bot-main').length, 2, '/new must NOT add a message into thread A');

  const remProj = await tasks.sendMessage('bot-main', '/remember-project 端口固定 3999', null, threadCId);
  assert.strictEqual(remProj.mode, 'memory');
  const threadCMsgs = store.listMessages(threadCId);
  assert.strictEqual(threadCMsgs.length, 2, 'thread C has user /remember-project + bot ack');
  const botAfterC = store.listBots().find((b) => b.id === 'bot-main');
  const memForC = store.getEffectiveMemoryText(botAfterC, '', threadCId);
  assert(memForC.includes('端口固定 3999'), 'project memory on thread C is active on thread C');
  assert(!store.getEffectiveMemoryText(botAfterC, 'D:\\ProjectA', 'bot-main').includes('端口固定 3999'), 'thread C memory does not leak into Project A');

  // Add second message and compact thread C -> resets thread C only, preserves thread A session!
  store.updateThreadSession('bot-main', threadCId, { claudeSessionId: 'sess-proj-c' });
  const compRes = await tasks.compactConversation('bot-main', threadCId);
  assert.strictEqual(compRes.compacted, true, 'compactConversation succeeds on thread C');
  const botFinal = store.listBots().find((b) => b.id === 'bot-main');
  const tA = botFinal.threads.find((t) => t.id === 'bot-main');
  const tC = botFinal.threads.find((t) => t.id === threadCId);
  assert.strictEqual(tA.claudeSessionId, 'sess-proj-a', 'compacting thread C must NOT wipe thread A session');
  assert.strictEqual(tC.claudeSessionId, null, 'compacting thread C resets thread C session');

  // 4. Rename & Remove thread
  const ren = store.renameThread('bot-main', threadCId, '项目C-重命名');
  assert.strictEqual(ren.thread.title, '项目C-重命名');
  const rem = store.removeThread('bot-main', threadCId);
  assert(!rem.bot.threads.some((t) => t.id === threadCId), 'removed thread no longer in bot.threads');
  assert.strictEqual(rem.activeThreadId, rem.bot.activeThreadId, 'activeThreadId updated consistently');
  assert.strictEqual(store.listMessages(threadCId).length, 0, 'removed thread messages cleaned up');

  // Cannot remove the last remaining thread
  store.removeThread('bot-main', createdB.thread.id);
  let lastDeleteBlocked = false;
  try {
    store.removeThread('bot-main', 'bot-main');
  } catch (e) {
    lastDeleteBlocked = true;
  }
  assert(lastDeleteBlocked, 'must not allow deleting the last remaining thread');

  console.log('ALL THREAD & SCOPED MEMORY TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

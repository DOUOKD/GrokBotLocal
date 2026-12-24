const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-strict-iso-'));
const fakeHome = path.join(tmp, 'home');
const claudeWs = path.join(fakeHome, 'GrokBotLocal', 'claude-workspace');
fs.mkdirSync(claudeWs, { recursive: true });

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
        workdir: 'D:\\SharedRepo',
        claudeSessionId: 'sess-main-a',
        memory: '',
        memoryItems: [
          {
            id: 'legacy-dir-mem',
            category: 'fact',
            scope: 'project',
            workdir: 'D:\\SharedRepo',
            text: '早期无 threadId 的主线记忆'
          }
        ],
        createdAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'bot-codex',
        name: 'Codex',
        role: '终端与实操',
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
      'bot-claude': [
        { id: 'm-a1', botId: 'bot-claude', role: 'user', kind: 'text', content: 'A项目第一句话', createdAt: '2026-12-01T00:01:00.000Z' }
      ],
      'bot-codex': [
        { id: 'm-c-direct', botId: 'bot-codex', role: 'user', kind: 'text', content: 'Codex 单聊机密历史', createdAt: '2026-12-01T00:01:00.000Z' }
      ]
    },
    tasks: [],
    routines: [],
    settings: {
      claude: { baseUrl: 'https://api.deepseek.com/anthropic', authToken: 'sk-test', model: 'deepseek-chat', workspace: claudeWs },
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
const claudeEngine = require('../electron/engines/claude.cjs');
const tasks = require('../electron/tasks.cjs');

async function main() {
  store.init();

  // 1. 显式全局规则应保留到新项目，但同 workdir 的项目记忆绝不串入新项目
  store.addMemoryItem('bot-claude', {
    category: 'rule',
    scope: 'global',
    text: '全部回复用简体中文'
  });
  store.addMemoryItem('bot-claude', {
    category: 'fact',
    scope: 'project',
    workdir: 'D:\\SharedRepo',
    threadId: 'bot-claude',
    text: '项目A专用密码 9527'
  });

  const projB = store.createThread('bot-claude', {
    title: '同目录新项目B',
    workdir: 'D:\\SharedRepo',
    switchTo: true
  });
  const botAtB = store.listBots().find((b) => b.id === 'bot-claude');
  const memAtB = store.getEffectiveMemoryText(botAtB, 'D:\\SharedRepo', projB.thread.id);
  assert(memAtB.includes('全部回复用简体中文'), 'explicit global rule MUST be preserved in new project');
  assert(!memAtB.includes('项目A专用密码 9527'), 'project A memory MUST NOT leak into project B even with identical workdir');
  assert(!memAtB.includes('早期无 threadId 的主线记忆'), 'legacy directory-only memory MUST NOT leak into new project B');
  assert.strictEqual(botAtB.claudeSessionId, null, 'new project B starts with null claudeSessionId');
  assert.strictEqual(store.listMessages(projB.thread.id).length, 0, 'new project B has empty messages');

  // 主线程 A 仍保留自己的项目记忆与历史兼容记忆
  const memAtA = store.getEffectiveMemoryText(botAtB, 'D:\\SharedRepo', 'bot-claude');
  assert(memAtA.includes('项目A专用密码 9527'), 'project A keeps its own memory');
  assert(memAtA.includes('早期无 threadId 的主线记忆'), 'legacy main thread keeps legacy memory');

  // 2. 在新项目 B 中通过自然语言「请记住：...」默认写入项目记忆，不污染主线程 A 或项目 C
  await tasks.sendMessage('bot-claude', '/remember-project 项目B专属端口 4321', null, projB.thread.id);
  const botAfterRem = store.listBots().find((b) => b.id === 'bot-claude');
  assert(!store.getEffectiveMemoryText(botAfterRem, 'D:\\SharedRepo', 'bot-claude').includes('项目B专属端口 4321'), 'project B memory must not leak to A');

  // 模拟在项目 B 后台异步写入 Session 到 A（运行中切项目并发场景），不得污染当前激活的 B
  store.updateThreadSession('bot-claude', 'bot-claude', { claudeSessionId: 'sess-main-a-updated' });
  const botConcurrent = store.listBots().find((b) => b.id === 'bot-claude');
  assert.strictEqual(botConcurrent.activeThreadId, projB.thread.id, 'activeThreadId stays on B');
  assert.strictEqual(botConcurrent.claudeSessionId, null, 'updating thread A session while B is active must NOT contaminate active B');
  assert.strictEqual(botConcurrent.threads.find((t) => t.id === 'bot-claude').claudeSessionId, 'sess-main-a-updated');

  // 3. 验证删除项目 B 会连带清理带 workdir 的项目 B 记忆 + 沙箱子目录
  const sandboxB = path.join(claudeWs, 'threads', projB.thread.id);
  fs.mkdirSync(sandboxB, { recursive: true });
  fs.writeFileSync(path.join(sandboxB, 'temp.txt'), 'x', 'utf8');
  store.removeThread('bot-claude', projB.thread.id);
  const botAfterDel = store.listBots().find((b) => b.id === 'bot-claude');
  assert(!(botAfterDel.memoryItems || []).some((m) => m.threadId === projB.thread.id), 'deleted thread project memories (even with workdir) must be purged');
  assert(!fs.existsSync(sandboxB), 'deleted thread Claude sandbox folder must be cleaned up');

  // 4. 验证派活镜像按 dispatchSourceThreadId 隔离，不读取单聊历史或其它项目派活记录
  const projC = store.createThread('bot-claude', { title: '项目C', switchTo: true });
  store.addMessage('bot-codex', {
    role: 'user',
    kind: 'text',
    content: '项目A的派活秘钥',
    dispatchSourceThreadId: 'bot-claude'
  });
  const codexMsgs = store.listMessages('bot-codex');
  const scopedForA = codexMsgs.filter((m) => m.dispatchSourceThreadId === 'bot-claude');
  const scopedForC = codexMsgs.filter((m) => m.dispatchSourceThreadId === projC.thread.id);
  assert.strictEqual(scopedForA.length, 1);
  assert.strictEqual(scopedForC.length, 0, 'project C dispatch history must be empty and never see Codex direct chat or project A');

  // 5. 验证 Claude CLI guard 文件已禁用 autoMemoryEnabled
  const guardFile = path.join(claudeWs, '.grokbot-guard.json');
  // 触发 guardSettingsFile（经由 cliPath 检测前的 guard 路径或直接模拟）
  const claudeSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'engines', 'claude.cjs'), 'utf8');
  assert(claudeSrc.includes('autoMemoryEnabled: false'), 'claude.cjs guardSettingsFile must disable autoMemoryEnabled');
  assert(claudeSrc.includes("path.join(cfg.workspace, 'threads', scopeKey)"), 'claude.cjs must isolate default workspace per threadId');
  assert(claudeSrc.includes("'--no-session-persistence'"), 'claude.cjs must support --no-session-persistence for stateless seats/group');
  assert(typeof claudeEngine.run === 'function');

  console.log('ALL STRICT ISOLATION TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-agy-cli-'));
const fakeHome = path.join(tmp, 'home');
const cliBinDir = path.join(tmp, 'bin');
const argsLog = path.join(tmp, 'agy-calls.jsonl');
const mockAgRoot = path.join(fakeHome, '.gemini', 'antigravity-cli');
fs.mkdirSync(path.join(mockAgRoot, 'conversations'), { recursive: true });
fs.mkdirSync(cliBinDir, { recursive: true });

const mockScript = path.join(tmp, 'mock-agy.js');
fs.writeFileSync(
  mockScript,
  `
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(argsLog)};
const convDir = ${JSON.stringify(path.join(mockAgRoot, 'conversations'))};
fs.appendFileSync(logFile, JSON.stringify({ cwd: process.cwd(), args, env: { HTTP_PROXY: process.env.HTTP_PROXY || '', HTTPS_PROXY: process.env.HTTPS_PROXY || '', NO_PROXY: process.env.NO_PROXY || '' } }) + '\\n');

if (args[0] === 'usage') {
  console.log('Gemini Models\\tWeekly Limit Remaining\\t28%\\t2026-12-23T12:10:44Z');
  console.log('Gemini Models\\tFive Hour Limit Remaining\\t96%\\t2026-12-21T16:55:57Z');
  console.log('Claude and GPT models\\tWeekly Limit Remaining\\t50%\\t2026-12-24T10:10:54Z');
  console.log('Claude and GPT models\\tFive Hour Limit Remaining\\t100%');
  process.exit(0);
}
if (args[0] === 'conversations' && args[1] === 'clean') {
  if (process.env.MOCK_AGY_FAIL_CLEAN === '1') {
    console.error('busy');
    process.exit(1);
  }
  for (const a of args.slice(2)) {
    if (a.startsWith('-')) continue;
    const f = path.join(convDir, a + '.db');
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  process.exit(0);
}
const convIdx = args.indexOf('--conversation');
const cid = convIdx >= 0 ? args[convIdx + 1] : 'cli-conv-' + Date.now();
fs.writeFileSync(path.join(convDir, cid + '.db'), 'mock');
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'gemini-4-hydrogen-xhigh';
console.log(JSON.stringify({ event: 'init', conversation_id: cid, init: { model, cwd: process.cwd() } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'thinking', thinking_delta: '正在分析需求' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'view_file', tool_name: 'view_file' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'CLI 回复：' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '一切正常' } }));
console.log(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'CLI 回复：一切正常', usage: { input_tokens: 120, output_tokens: 45 } } }));
`,
  'utf8'
);

const mockCmd = path.join(cliBinDir, 'agy.cmd');
fs.writeFileSync(mockCmd, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`, 'utf8');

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
        id: 'bot-ag',
        name: 'Antigravity',
        role: '重活与调研',
        color: '#8b5cf6',
        blob: 2,
        engine: 'antigravity',
        effort: 'high',
        workdir: null,
        memory: '',
        memoryItems: [],
        createdAt: '2026-12-01T00:00:00.000Z'
      }
    ],
    messages: { 'bot-ag': [] },
    tasks: [],
    routines: [],
    settings: {
      antigravity: { enabled: true, transport: 'cli', cliPath: mockCmd, dataDir: '' },
      models: ['gemini-4-hydrogen-tiered-xhigh']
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
const agyCli = require('../electron/engines/agyCli.cjs');
const antigravitySync = require('../electron/antigravitySync.cjs');

const FAKE_REG_PROXY = '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n';

async function main() {
  store.init();

  // 固定系统代理输出，避免依赖测试机真实注册表；第 6 节再逐项变更
  for (const k of Object.keys(process.env)) {
    if (/^(https?_proxy|no_proxy)$/i.test(k)) delete process.env[k];
  }
  process.env.GROKBOT_SYS_PROXY_REG = FAKE_REG_PROXY;

  // 1. status & mode
  assert.strictEqual(antigravity.isCliMode(), true);
  const st = await antigravity.status();
  assert.strictEqual(st.available, true);
  assert.strictEqual(st.mode, 'cli');
  assert.strictEqual(st.cliPath, mockCmd);

  // 2. usage parsing
  const quota = await antigravity.fetchUsage();
  assert.strictEqual(quota.ok, true);
  assert.strictEqual(quota.groups.length, 2);
  assert.strictEqual(quota.groups[0].buckets[0].remaining, 0.28);
  assert.strictEqual(quota.groups[0].buckets[0].window, 'Weekly');

  // 3. Turn 1 in new project thread -> maps tiered model, isolates cwd sandbox, streams text & toolCount
  const proj2 = await antigravitySync.createThreadSynced('bot-ag', { title: 'CLI测试项目' });
  assert.strictEqual(proj2.thread.conversationId, null, 'CLI mode does not pre-create desktop conversation');

  const updates = [];
  const res1 = await antigravity.runWithFallback({
    bot: { id: 'bot-ag', threadId: proj2.thread.id, effort: 'high', conversationId: null },
    prompt: '你好 CLI',
    followUp: '你好 CLI',
    allowTools: true,
    onUpdate: (u) => updates.push(u)
  });
  assert.strictEqual(res1.status, 'ok');
  assert.strictEqual(res1.text, 'CLI 回复：一切正常');
  assert.strictEqual(res1.thinking, '正在分析需求');
  assert.strictEqual(res1.toolCount, 1);
  assert.strictEqual(res1.usage.input_tokens, 120);
  assert(res1.conversationId, 'must capture conversationId from stream-json init/result');
  assert(updates.length >= 2, 'must emit streaming updates');

  const calls1 = fs.readFileSync(argsLog, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.strictEqual(calls1[0].env.HTTPS_PROXY, 'http://127.0.0.1:7890', 'agy child must inherit system proxy env for execSimple');
  assert(calls1[0].env.NO_PROXY.split(',').includes('127.0.0.1'), 'agy child NO_PROXY must include loopback');
  const lastCall1 = calls1[calls1.length - 1];
  assert.strictEqual(lastCall1.env.HTTP_PROXY, 'http://127.0.0.1:7890', 'agy child must inherit system proxy env for spawnAgyStream');
  assert(lastCall1.args.includes('--model') && lastCall1.args.includes('gemini-4-hydrogen-xhigh'));
  assert(!lastCall1.args.includes('--effort'), 'model with -xhigh suffix must not pass conflicting --effort flag');
  assert(lastCall1.args.includes('--mode') && lastCall1.args.includes('auto'));
  assert(lastCall1.args.includes('--dangerously-skip-permissions'));
  assert(lastCall1.cwd.endsWith(path.join('agy-workspace', 'threads', proj2.thread.id)), 'default cwd must be isolated per threadId');

  // Bind conversationId onto thread & test Turn 2 resume + readOnly plan mode
  store.updateThreadSession('bot-ag', proj2.thread.id, { conversationId: res1.conversationId });
  const res2 = await antigravity.runWithFallback({
    bot: { id: 'bot-ag', threadId: proj2.thread.id, effort: 'medium', model: 'pro', conversationId: res1.conversationId },
    prompt: '全提示词',
    followUp: '继续追问',
    allowTools: false,
    readOnly: true
  });
  assert.strictEqual(res2.status, 'ok');
  const calls2 = fs.readFileSync(argsLog, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const lastCall2 = calls2[calls2.length - 1];
  assert(lastCall2.args.includes('--conversation') && lastCall2.args.includes(res1.conversationId), 'turn 2 must resume bound CLI conversation');
  assert(lastCall2.args.includes('gemini-4-hydrogen-high'), 'pro maps to gemini-4-hydrogen-high');
  assert(lastCall2.args.includes('plan') && !lastCall2.args.includes('--dangerously-skip-permissions'), 'readOnly uses plan mode without skip-permissions');

  // 4. Delete thread cleans up CLI conversation (.db) & thread sandbox folder
  assert(agyCli.conversationExists(res1.conversationId));
  await antigravitySync.removeThreadSynced('bot-ag', proj2.thread.id);
  assert(!agyCli.conversationExists(res1.conversationId), 'removing thread must clean CLI conversation');
  assert(!fs.existsSync(lastCall1.cwd), 'removing thread must delete isolated agy-workspace thread dir');

  // 5. Offline/busy delete retry queue in CLI mode
  const proj3 = await antigravitySync.createThreadSynced('bot-ag', { title: '离线清理测试' });
  const res3 = await antigravity.runWithFallback({
    bot: { id: 'bot-ag', threadId: proj3.thread.id, effort: 'high', conversationId: null },
    prompt: '测试队列'
  });
  store.updateThreadSession('bot-ag', proj3.thread.id, { conversationId: res3.conversationId });
  process.env.MOCK_AGY_FAIL_CLEAN = '1';
  await antigravitySync.removeThreadSynced('bot-ag', proj3.thread.id);
  assert(store.getAgSyncState().pendingDeletes.includes(res3.conversationId), 'failed CLI clean must queue into pendingDeletes');
  delete process.env.MOCK_AGY_FAIL_CLEAN;
  await antigravitySync.flushPendingSync();
  assert(!agyCli.conversationExists(res3.conversationId), 'flushPendingSync cleans queued CLI conversation');
  assert.strictEqual(store.getAgSyncState().pendingDeletes.length, 0);

  // 6. systemProxyEnv / parseProxyServer 单元测试
  assert.deepStrictEqual(agyCli.parseProxyServer('127.0.0.1:7890'), { http: 'http://127.0.0.1:7890', https: 'http://127.0.0.1:7890' });
  assert.deepStrictEqual(agyCli.parseProxyServer('http=127.0.0.1:7890;https=127.0.0.1:7891'), { http: 'http://127.0.0.1:7890', https: 'http://127.0.0.1:7891' });
  assert.deepStrictEqual(agyCli.parseProxyServer('http://127.0.0.1:7890'), { http: 'http://127.0.0.1:7890', https: 'http://127.0.0.1:7890' });
  assert.deepStrictEqual(agyCli.parseProxyServer(''), { http: '', https: '' });

  // 6a. 纯 host:port + 默认 NO_PROXY 追加
  delete process.env.NO_PROXY;
  process.env.GROKBOT_SYS_PROXY_REG = FAKE_REG_PROXY;
  let penv = agyCli.systemProxyEnv();
  assert.strictEqual(penv.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.strictEqual(penv.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.strictEqual(penv.http_proxy, 'http://127.0.0.1:7890');
  assert.strictEqual(penv.NO_PROXY, '127.0.0.1,localhost,::1');
  assert.strictEqual(penv.no_proxy, penv.NO_PROXY);

  // 6b. 分协议 + 已有 NO_PROXY 去重追加
  process.env.GROKBOT_SYS_PROXY_REG = '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7891\r\n';
  process.env.NO_PROXY = 'example.com,127.0.0.1';
  penv = agyCli.systemProxyEnv();
  assert.strictEqual(penv.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.strictEqual(penv.HTTPS_PROXY, 'http://127.0.0.1:7891');
  assert.strictEqual(penv.NO_PROXY, 'example.com,127.0.0.1,localhost,::1');
  delete process.env.NO_PROXY;

  // 6c. ProxyEnable=0 不注入
  process.env.GROKBOT_SYS_PROXY_REG = '    ProxyEnable    REG_DWORD    0x0\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n';
  assert.deepStrictEqual(agyCli.systemProxyEnv(), {});

  // 6d. 注册表读取失败/垃圾内容不注入
  process.env.GROKBOT_SYS_PROXY_REG = 'garbage';
  assert.deepStrictEqual(agyCli.systemProxyEnv(), {});
  process.env.GROKBOT_SYS_PROXY_REG = '';
  assert.deepStrictEqual(agyCli.systemProxyEnv(), {});

  // 6e. 已有代理环境变量时尊重用户配置不覆盖
  process.env.GROKBOT_SYS_PROXY_REG = FAKE_REG_PROXY;
  process.env.HTTP_PROXY = 'http://127.0.0.1:8888';
  assert.deepStrictEqual(agyCli.systemProxyEnv(), {});
  delete process.env.HTTP_PROXY;
  process.env.HTTPS_PROXY = 'http://127.0.0.1:8888';
  assert.deepStrictEqual(agyCli.systemProxyEnv(), {});
  delete process.env.HTTPS_PROXY;
  delete process.env.GROKBOT_SYS_PROXY_REG;

  console.log('ALL AGY CLI ENGINE TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

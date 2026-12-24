const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-chat-'));
process.env.GROKBOT_SECRETS_PLAIN = '1';
process.env.GROKBOT_SECRETS_FILE = path.join(tmp, 'secrets.json');
process.env.GROKBOT_USAGE_DIR = path.join(tmp, 'usage');
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => tmp },
      safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
      ipcMain: { handle: () => {} },
      shell: {},
      dialog: {},
      BrowserWindow: class {}
    };
  }
  return origLoad.apply(this, arguments);
};

(async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-test',
          model: 'test-model',
          choices: [{ index: 0, message: { role: 'assistant', content: '你好，我是测试回复。' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 }
        })
      );
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const store = require('../electron/store.cjs');
  store.init();
  store.updateSettings({ engineTimeoutMs: 8000 });
  store.addCustomEngine({
    id: 'eng1',
    name: '本地假模型',
    type: 'openai-http',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'test-model',
    enabled: true
  });
  const providers = require('../electron/providers.cjs');
  const p = providers.addProvider({
    name: '假供应商',
    kind: 'openai-http',
    engineId: 'eng1',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'test-model',
    failover: true
  });
  const bot = store.addBot({ name: '测试Bot', engine: 'custom:eng1', providerId: p.id });

  const tasks = require('../electron/tasks.cjs');
  tasks.setEmitter(() => {});
  await tasks.runChat({ botId: bot.id, prompt: '你好', allowDispatch: false, allowDiscuss: false });

  const list = store.listMessages(bot.id);
  const last = list[list.length - 1];
  console.log('reply:', last && last.content, 'status:', last && last.status, 'model:', last && last.model);
  assert.ok(last && String(last.content).includes('你好，我是测试回复'), '应收到假模型回复');
  assert.strictEqual(last.status, 'done');

  const ledger = require('../electron/ledger.cjs');
  const s = ledger.summary();
  console.log('ledger:', s.total.requests, s.total.inputTokens, s.total.outputTokens, s.total.costUsd);
  assert.ok(s.total.requests >= 1);
  assert.strictEqual(s.total.inputTokens, 12);
  assert.strictEqual(s.total.outputTokens, 6);

  const task = store.listTasks(bot.id).slice(-1)[0];
  console.log('task:', task.status, task.model);
  assert.strictEqual(task.status, 'done');

  server.close();
  store.flush();
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {}
  }, 800);
})().catch((e) => {
  console.error('CHAT SMOKE FAILED:', e);
  process.exitCode = 1;
});

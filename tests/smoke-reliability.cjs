const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-rel-'));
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

const store = require('../electron/store.cjs');
store.init();
const providers = require('../electron/providers.cjs');
const reliability = require('../electron/reliability.cjs');

(async () => {
  const p1 = providers.addProvider({ name: '坏节点', kind: 'openai-http', baseUrl: 'http://127.0.0.1:1', priority: 0, failover: true });
  const p2 = providers.addProvider({ name: '好节点', kind: 'openai-http', baseUrl: 'http://127.0.0.1:2', priority: 1, failover: true });
  let bot = store.listBots().find((b) => b.engine === 'claude');
  bot = store.updateBot(bot.id, { providerId: p1.id });

  let calls = [];
  const okInvoke = (p) => {
    calls.push(p ? p.name : 'legacy');
    if (p && p.id === p1.id) return { status: 'error', error: 'HTTP 503 Service Unavailable' };
    return { status: 'ok', text: 'ok', model: 'deepseek-flash', usage: { input_tokens: 10, output_tokens: 20 } };
  };
  const r1 = await reliability.runEngine({ bot, kind: 'http', meta: { source: 'test' }, invoke: okInvoke });
  console.log('failover calls:', calls, 'result:', r1.status);
  assert.strictEqual(r1.status, 'ok');
  assert.deepStrictEqual(calls, ['坏节点', '坏节点', '好节点']);

  calls = [];
  const r2 = await reliability.runEngine({
    bot,
    kind: 'http',
    meta: { source: 'test' },
    invoke: (p) => {
      calls.push(p ? p.name : 'legacy');
      return { status: 'error', error: '余额不足（402）', quota: true, billing: true };
    }
  });
  console.log('402 calls:', calls, 'result:', r2.status, r2.error);
  assert.strictEqual(r2.status, 'error');
  assert.strictEqual(calls.length, 1, '402 不应重试或切节点');

  // 熔断：把坏节点直接置为 Open，下一次应直接走好节点
  store.updateSettings({ providerHealth: { ...store.settings().providerHealth, [p1.id]: { state: 'open', failures: 4, openUntil: Date.now() + 60000 } } });
  calls = [];
  const r3 = await reliability.runEngine({ bot, kind: 'http', meta: { source: 'test' }, invoke: okInvoke });
  console.log('circuit calls:', calls, 'result:', r3.status);
  assert.strictEqual(r3.status, 'ok');
  assert.deepStrictEqual(calls, ['好节点']);

  const summary = require('../electron/ledger.cjs').summary();
  console.log('ledger requests:', summary.total.requests, 'cost:', summary.total.costUsd);
  assert.ok(summary.total.requests >= 5);

  store.flush();
  setTimeout(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {}
  }, 1000);
})().catch((e) => {
  console.error('SMOKE FAILED:', e);
  process.exitCode = 1;
});

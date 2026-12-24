const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-store-'));
process.env.GROKBOT_SECRETS_PLAIN = '1';
process.env.GROKBOT_SECRETS_FILE = path.join(tmp, 'secrets.json');
process.env.GROKBOT_USAGE_DIR = path.join(tmp, 'usage');

const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(
  path.join(dataDir, 'grokbot.json'),
  JSON.stringify({
    version: 2,
    schemaVersion: 4,
    bots: [
      { id: 'b1', name: 'Claude', role: '思考与代码', color: '#00b3a4', blob: 0, engine: 'claude', effort: 'high', memory: '', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'b2', name: 'Codex', role: '终端', color: '#ff7a00', blob: 3, engine: 'codex', effort: 'high', memory: '', createdAt: '2026-12-01T00:00:00.000Z' }
    ],
    messages: { b1: [], b2: [] },
    tasks: [],
    routines: [],
    settings: {
      claude: { baseUrl: 'https://api.deepseek.com/anthropic', authToken: 'sk-legacy-token', model: 'deepseek-flash' },
      codex: { enabled: true },
      customEngines: [
        { id: 'eng1', name: '本地小模型', type: 'openai-http', baseUrl: 'http://127.0.0.1:8080', apiKey: 'sk-local', enabled: true }
      ]
    }
  }),
  'utf8'
);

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
const s = store.settings();
console.log('schemaVersion:', store.get().schemaVersion);
console.log('providers:', (s.providers || []).map((p) => `${p.id}/${p.kind}/${p.name}`).join(', '));
const secrets = require('../electron/secrets.cjs');
console.log('secret legacy-claude:', secrets.getKey('provider:legacy-claude'));
console.log('secret eng1:', secrets.getKey((s.providers || []).find((p) => p.engineId === 'eng1')?.keyRef || ''));
console.log('bots:', store.listBots().map((b) => `${b.id}:${b.providerId === undefined ? 'UNDEF' : String(b.providerId)}`).join(', '));

const bot = store.listBots()[0];
const p = (s.providers || [])[0];
store.updateBot(bot.id, { providerId: p.id });
const v = store.validateConsistency(store.get());
console.log('consistency after bind:', v.ok, v.issues);
store.updateBot(bot.id, { providerId: 'missing-provider' });
const v2 = store.validateConsistency(store.get());
console.log('consistency with bad bind:', v2.ok, v2.issues.slice(0, 3));

store.flush();
setTimeout(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {}
}, 600);

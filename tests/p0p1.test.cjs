const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-p0p1-'));
process.env.GROKBOT_SECRETS_PLAIN = '1';
process.env.GROKBOT_SECRETS_FILE = path.join(tmp, 'secrets.json');
process.env.GROKBOT_USAGE_DIR = path.join(tmp, 'usage');

const secrets = require('../electron/secrets.cjs');
const ledger = require('../electron/ledger.cjs');
const { classify } = require('../electron/reliability.cjs');
const providers = require('../electron/providers.cjs');

test('secrets: 写入 / 读取 / 掩码 / 删除', () => {
  secrets.setKey('provider:test', 'sk-abcdef1234567890');
  assert.strictEqual(secrets.getKey('provider:test'), 'sk-abcdef1234567890');
  assert.strictEqual(secrets.hasKey('provider:test'), true);
  assert.strictEqual(secrets.mask('sk-abcdef1234567890'), 'sk-a...7890');
  secrets.removeKey('provider:test');
  assert.strictEqual(secrets.hasKey('provider:test'), false);
  assert.strictEqual(secrets.getKey('provider:test'), '');
});

test('ledger: 记录两条并聚合成本/请求数', () => {
  ledger.clearAll();
  ledger.record({ model: 'deepseek-flash', inputTokens: 1000000, outputTokens: 1000000, latencyMs: 1000, status: 'ok', providerId: 'p1', providerName: '测试节点' });
  ledger.record({ model: 'deepseek-flash', inputTokens: 500000, outputTokens: 500000, latencyMs: 3000, status: 'error', error: 'HTTP 500', providerId: 'p1', providerName: '测试节点' });
  const s = ledger.summary();
  assert.strictEqual(s.total.requests, 2);
  assert.strictEqual(s.total.inputTokens, 1500000);
  assert.strictEqual(s.total.outputTokens, 1500000);
  assert.ok(s.total.costUsd > 0, '成本应大于 0');
  assert.strictEqual(s.total.errors, 1);
  assert.strictEqual(s.total.avgLatencyMs, 2000);
  assert.strictEqual(s.byProvider[0].name, '测试节点');
});

test('reliability: 401/402/403 不重试，超时可重试', () => {
  assert.strictEqual(classify({ error: '鉴权失败（401）' }).fatal, true);
  assert.strictEqual(classify({ error: '余额不足（402）' }).fatal, true);
  assert.strictEqual(classify({ error: 'Forbidden 403' }).fatal, true);
  assert.strictEqual(classify({ error: '请求超时' }).retryable, true);
  assert.strictEqual(classify({ cancelled: true }).fatal, true);
});

test('providers: 归一化默认值', () => {
  const p = providers.normalizeProvider({ name: '节点 A', kind: 'openai-http', baseUrl: 'https://x.test' });
  assert.ok(p.id.startsWith('prov_'));
  assert.strictEqual(p.failover, true);
  assert.strictEqual(p.enabled, true);
  assert.strictEqual(p.priority, 0);
  assert.strictEqual(p.costMultiplier, 1);
});

test('providers: 旧配置迁移生成供应商但不删原字段', () => {
  const settings = {
    claude: { baseUrl: 'https://api.deepseek.com/anthropic', authToken: 'sk-test-token', model: 'deepseek-flash' },
    codex: { enabled: true },
    customEngines: [
      { id: 'eng1', name: '本地小模型', type: 'openai-http', baseUrl: 'http://127.0.0.1:8080', apiKey: 'sk-local', enabled: true }
    ]
  };
  const migrated = providers.migrateLegacy(settings);
  assert.strictEqual(migrated.providers.length, 3);
  const claude = migrated.providers.find((p) => p.id === 'legacy-claude');
  assert.ok(claude);
  assert.strictEqual(claude.model, 'deepseek-flash');
  assert.ok(claude.keyRef);
  assert.strictEqual(secrets.getKey(claude.keyRef), 'sk-test-token');
  const custom = migrated.providers.find((p) => p.engineId === 'eng1');
  assert.ok(custom);
  assert.strictEqual(secrets.getKey(custom.keyRef), 'sk-local');
  assert.strictEqual(settings.claude.authToken, 'sk-test-token', '迁移不应删除旧字段');
});

test.after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {}
});

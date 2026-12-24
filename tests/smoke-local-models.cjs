const Module = require('module');
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-lm-test-'));
process.env.GROKBOT_SECRETS_PLAIN = '1';
process.env.GROKBOT_SECRETS_FILE = path.join(tmpDir, 'secrets.json');
process.env.GROKBOT_USAGE_DIR = path.join(tmpDir, 'usage');

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => tmpDir },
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
const localModels = require('../electron/localModels.cjs');

store.init();

async function main() {
  assert.strictEqual(localModels.isLocalUrl('http://127.0.0.1:11434/v1'), true);
  assert.strictEqual(localModels.isLocalUrl('http://localhost:1234/v1'), true);
  assert.strictEqual(localModels.isLocalUrl('https://api.openai.com/v1'), false);
  assert.strictEqual(localModels.normalizeRootUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434');
  assert.strictEqual(localModels.normalizeOpenAIV1Url('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');

  const events = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.9.9-test' }));
      return;
    }
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'qwen3:8b',
              model: 'qwen3:8b',
              size: 5200000000,
              details: { family: 'qwen3', parameter_size: '8.2B', quantization_level: 'Q4_K_M' }
            }
          ]
        })
      );
      return;
    }
    if (req.url === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [{ name: 'qwen3:8b', size: 5200000000, size_vram: 5200000000 }]
        })
      );
      return;
    }
    if (req.url === '/api/show') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          parameters: 'temperature 0.6',
          system: 'You are Qwen3.',
          model_info: { 'qwen3.context_length': 32768 }
        })
      );
      return;
    }
    if (req.url === '/api/pull') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
      res.write(JSON.stringify({ status: 'downloading', total: 1000, completed: 500 }) + '\n');
      res.write(JSON.stringify({ status: 'success', total: 1000, completed: 1000 }) + '\n');
      res.end();
      return;
    }
    if (req.url === '/api/chat') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { content: '本地' }, done: false }) + '\n');
      res.write(
        JSON.stringify({
          message: { content: '模型测试通过' },
          done: true,
          eval_count: 20,
          eval_duration: 500000000,
          load_duration: 10000000
        }) + '\n'
      );
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const mockUrl = `http://127.0.0.1:${port}`;

  try {
    const fast = await localModels.probeLocalFast(mockUrl, 500);
    assert.strictEqual(fast.ok, true);

    const status = await localModels.probeOllama(mockUrl);
    assert.strictEqual(status.running, true);
    assert.strictEqual(status.version, '0.9.9-test');
    assert.strictEqual(status.models.length, 1);
    assert.strictEqual(status.models[0].isRunning, true);

    const info = await localModels.showModel(mockUrl, 'qwen3:8b');
    assert.strictEqual(info.contextLength, 32768);
    assert.strictEqual(info.system, 'You are Qwen3.');

    const pullRes = await localModels.pullModel(mockUrl, 'qwen3:4b', 'p1', (e) => events.push(e));
    assert.strictEqual(pullRes.ok, true);
    assert.ok(events.some((e) => e.phase === 'done' && e.percent === 100));

    const bench = await localModels.benchmarkModel(mockUrl, 'qwen3:8b', 'hi', { numCtx: 8192, temperature: 0.5 });
    assert.strictEqual(bench.ok, true);
    assert.strictEqual(bench.tokensPerSec, 40);
    assert.strictEqual(bench.preview, '本地模型测试通过');

    const bound = localModels.bindOrCreateBot({
      baseUrl: mockUrl,
      model: 'qwen3:8b',
      systemPrompt: '你是本地测试助手',
      numCtx: 16384,
      temperature: 0.4
    });
    assert.strictEqual(bound.ok, true);
    assert.strictEqual(bound.bot.model, 'qwen3:8b');
    assert.strictEqual(bound.engine.localOptions.num_ctx, 16384);
    assert.strictEqual(bound.engine.localOptions.temperature, 0.4);
    assert.strictEqual(bound.engine.systemPrompt, '你是本地测试助手');

    console.log('ALL LOCAL MODELS SMOKE TESTS PASSED');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

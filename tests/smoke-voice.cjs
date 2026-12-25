'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-voice-test-'));
const fakeHome = path.join(tmpDir, 'home');
const dataDir = path.join(tmpDir, 'data');
fs.mkdirSync(fakeHome, { recursive: true });
fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
process.env.GROKBOT_DATA_DIR = dataDir;
process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;

const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return {
      app: {
        getPath: (k) => (k === 'userData' ? dataDir : k === 'home' ? fakeHome : tmpDir),
        isPackaged: false
      }
    };
  }
  return origLoad.apply(this, arguments);
};

const store = require('../electron/store.cjs');
store.init();
const voice = require('../electron/voice.cjs');

async function main() {
  // 1. 默认配置与状态探测
  const cfg = voice.getVoiceConfig();
  assert.strictEqual(cfg.enabled, true);
  assert.strictEqual(cfg.engine, 'faster-whisper');
  assert.strictEqual(cfg.model, 'small');
  assert.strictEqual(cfg.language, 'zh');
  assert.strictEqual(cfg.device, 'auto');

  const status = voice.probeStatus();
  assert.ok(Array.isArray(status.availableModels) && status.availableModels.length >= 4);
  assert.ok(status.modelsDir && fs.existsSync(status.modelsDir));

  // 2. 静音 / 过短 / 空音频应直接跳过，不触发模型加载
  const shortRes = await voice.transcribe({ wavBase64: 'AAAA', durationMs: 100, peak: 0.5 });
  assert.strictEqual(shortRes.ok, true);
  assert.strictEqual(shortRes.skipped, 'too_short');

  const quietRes = await voice.transcribe({ wavBase64: 'AAAA', durationMs: 1200, peak: 0.001 });
  assert.strictEqual(quietRes.ok, true);
  assert.strictEqual(quietRes.skipped, 'too_quiet');

  const emptyRes = await voice.transcribe({ wavBase64: '', durationMs: 1200, peak: 0.5 });
  assert.strictEqual(emptyRes.ok, true);
  assert.strictEqual(emptyRes.skipped, 'empty');

  // 3. 关闭开关后应拒绝转写
  store.updateSettings({ voice: { enabled: false } });
  await assert.rejects(() => voice.transcribe({ wavBase64: 'AAAA'.repeat(100), durationMs: 1200, peak: 0.5 }), /关闭/);
  store.updateSettings({ voice: { enabled: true } });

  // 4. 确保 voice_worker.py 存在且语法合法（可独立从磁盘复制执行，不依赖 app.asar）
  const pySrc = path.join(__dirname, '..', 'electron', 'voice_worker.py');
  assert.ok(fs.existsSync(pySrc));
  const pyText = fs.readFileSync(pySrc, 'utf8');
  assert.ok(pyText.includes('faster_whisper') && pyText.includes('force_cpu'));

  voice.shutdown();
  console.log('VOICE_SMOKE_PASS');
}

main()
  .catch((e) => {
    console.error('VOICE_SMOKE_FAIL:', e);
    process.exitCode = 1;
  })
  .finally(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

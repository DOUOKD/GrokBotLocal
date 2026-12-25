'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-err-attr-'));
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
const runtime = require('../electron/collab/runtime.cjs');
const invoke = require('../electron/collab/invoke.cjs');
const mission = require('../electron/collab/mission.cjs');
runtime.setEmitter(() => {});

async function main() {
  // 1. 默认 BILLING_MESSAGE 不再写死 Claude 主 Bot
  assert.ok(!/Claude 主 Bot/.test(runtime.BILLING_MESSAGE), 'BILLING_MESSAGE must not hardcode Claude 主 Bot');
  assert.ok(runtime.formatBillingMessage('DeepSeek Harness').includes('「DeepSeek Harness」'));
  assert.ok(!runtime.formatBillingMessage('DeepSeek Harness').includes('Claude'));
  assert.ok(runtime.formatBillingMessage('Claude').includes('「Claude」'));

  const dsBot = store.addBot({
    name: 'DeepSeek Harness',
    role: '通用问答',
    engine: 'custom:mock-ds',
    color: '#2563eb',
    blob: 1
  });
  const claudeBot = store.listBots().find((b) => b.engine === 'claude') || store.addBot({
    name: 'Claude',
    role: '主控',
    engine: 'claude',
    color: '#00b3a4',
    blob: 0
  });
  const group = store.addBot({
    kind: 'group',
    name: '核心协作群',
    role: '协作群',
    engine: 'claude',
    hostBotId: claudeBot.id,
    memberIds: [claudeBot.id, dsBot.id],
    color: '#6366f1',
    blob: 2
  });

  // 2. 群成员 DeepSeek Harness 报 402 时，消息与任务错误均归属 DeepSeek Harness
  const run1 = runtime.openRun({
    botId: dsBot.id,
    storageId: group.id,
    emitBotId: group.id,
    task: { botId: dsBot.id, hostBotId: group.id, threadId: group.id, type: 'chat', prompt: 'hi' },
    message: {
      kind: 'text',
      senderBotId: dsBot.id,
      senderName: dsBot.name,
      senderColor: dsBot.color,
      senderBlob: dsBot.blob
    }
  });
  const r1 = run1.fail(Object.assign(new Error('HTTP 402 Insufficient Balance'), { billing: true }));
  assert.ok(r1.failureText.includes('「DeepSeek Harness」'), `got: ${r1.failureText}`);
  assert.ok(!r1.failureText.includes('Claude'), `must not mention Claude: ${r1.failureText}`);
  assert.strictEqual(r1.message.senderName, 'DeepSeek Harness');
  assert.strictEqual(r1.task.error, r1.failureText);

  // 3. 主 Bot 汇总透传子步骤 billingActor 时，仍归属真实子步骤 Bot
  const run2 = runtime.openRun({
    botId: claudeBot.id,
    storageId: claudeBot.id,
    emitBotId: claudeBot.id,
    task: { botId: claudeBot.id, threadId: claudeBot.id, type: 'chat', prompt: 'plan' },
    message: { kind: 'text' }
  });
  const r2 = run2.fail(Object.assign(new Error(runtime.BILLING_MESSAGE), { billing: true, billingActor: 'DeepSeek Harness' }));
  assert.ok(r2.failureText.includes('「DeepSeek Harness」'), `got: ${r2.failureText}`);
  assert.ok(!r2.failureText.includes('「Claude」'), `must not blame Claude: ${r2.failureText}`);

  // 4. mission 子步骤 402：summary/output/closeStep 均归属实际 target 且不触发改派
  invoke.setInvoker(async () => ({
    status: 'error',
    billing: true,
    error: '余额不足（402）：Insufficient Balance'
  }));
  const results = await mission.runMission({
    leadBot: group,
    storageId: group.id,
    plan: {
      goal: '测试 402 归属',
      steps: [{ id: 1, to: 'DeepSeek Harness', role: 'writer', task: '写一段话', after: [] }]
    },
    parentTask: { id: 'p-1', botId: group.id, threadId: group.id, prompt: 'test' },
    surface: mission.groupSurface(group, group.id)
  });
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].billing, true);
  assert.strictEqual(results[0].noReroute, true);
  assert.ok(results[0].summary.includes('「DeepSeek Harness」'), `mission summary: ${results[0].summary}`);
  assert.ok(!results[0].summary.includes('Claude'), `mission must not mention Claude: ${results[0].summary}`);

  invoke.setInvoker(null);
  console.log('ERROR_ATTRIBUTION_PASS');
}

main()
  .catch((e) => {
    console.error('ERROR_ATTRIBUTION_FAIL:', e);
    process.exitCode = 1;
  })
  .finally(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

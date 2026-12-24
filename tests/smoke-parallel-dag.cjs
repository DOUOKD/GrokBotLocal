const Module = require('module');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-dag-test-'));
process.env.GROKBOT_DATA_DIR = path.join(tmpDir, 'data');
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
store.init();
const blackboard = require('../electron/blackboard.cjs');
const tasks = require('../electron/tasks.cjs');

async function main() {
  // 1. 测试共享黑板：分区、大日志归档、Peer 留话解析与定向读取
  const boardId = 'dag-board-1';
  blackboard.createBoard(boardId, { goal: '修复并双检模块 X', mainBotName: 'Claude' });
  blackboard.registerScope(boardId, { ownerBot: 'Codex', role: 'builder', scope: 'electron/tasks.cjs' });

  const hugeLog = 'RAW_LOG_LINE\n'.repeat(120);
  blackboard.writeFinding(boardId, {
    fromBot: 'Antigravity',
    role: 'scout',
    title: '定位根因',
    summary: '根因在 runDispatches 波次阻塞',
    rawLog: hugeLog,
    ok: true
  });

  const peers = blackboard.parsePeerMessages('定位完毕。<peer to="Codex">请直接修改 runDispatches 为事件驱动</peer>');
  assert.strictEqual(peers.length, 1);
  assert.strictEqual(peers[0].to, 'Codex');
  blackboard.postPeerMessage(boardId, { fromBot: 'Antigravity', toBot: peers[0].to, content: peers[0].content });

  const ctxForCodex = blackboard.readBoardContext(boardId, { targetBotName: 'Codex' });
  assert.ok(ctxForCodex.includes('electron/tasks.cjs'));
  assert.ok(ctxForCodex.includes('完整原始日志已归档'));
  assert.ok(ctxForCodex.includes('@Antigravity -> @Codex：请直接修改 runDispatches 为事件驱动'));

  const ctxForOther = blackboard.readBoardContext(boardId, { targetBotName: 'OtherBot' });
  assert.ok(!ctxForOther.includes('请直接修改 runDispatches 为事件驱动'));

  // 2. 测试 <dispatch> 扩展字段解析（role / scope / after 数组 / 6 节点上限）
  const rawPrompt = [
    '<dispatch>{"to":"Antigravity","role":"scout","task":"定位源码"}</dispatch>',
    '<dispatch>{"to":"Codex","role":"tester","task":"跑测试复现"}</dispatch>',
    '<dispatch>{"to":"Codex","role":"builder","scope":"electron/tasks.cjs","after":[1],"task":"修改代码"}</dispatch>',
    '<dispatch>{"to":"Antigravity","role":"reviewer","after":[2,3],"task":"双检审查"}</dispatch>'
  ].join('\n');
  const parsed = tasks.parseDispatches(rawPrompt);
  assert.strictEqual(parsed.length, 4);
  assert.strictEqual(parsed[2].role, 'builder');
  assert.strictEqual(parsed[2].scope, 'electron/tasks.cjs');
  assert.deepStrictEqual(parsed[3].after, [2, 3]);

  // 3. 测试事件驱动 DAG 并发池：节点 0 (30ms) 与节点 1 (320ms) 并行；节点 2 依赖节点 0，必须在节点 1 完成前抢先启动！
  const items = [
    { to: 'Scout', after: [] },
    { to: 'SlowTester', after: [] },
    { to: 'Builder', after: [1] },
    { to: 'Reviewer', after: [2, 3] }
  ];
  const durations = [35, 320, 40, 20];
  const startTimes = [];
  const endTimes = [];
  const t0 = Date.now();

  const dagRes = await tasks.runDagPool(
    items,
    async (item, idx) => {
      startTimes[idx] = Date.now() - t0;
      await new Promise((r) => setTimeout(r, durations[idx]));
      endTimes[idx] = Date.now() - t0;
      return { name: item.to, ok: true, output: `done-${idx}` };
    },
    { maxConcurrency: 4, budgetMs: 5000 }
  );

  assert.strictEqual(dagRes.every((r) => r.ok), true);
  // 节点 2 必须在节点 1 结束前（远早于 320ms）就已经启动
  assert.ok(startTimes[2] < endTimes[1] - 100, `Builder should start right after Scout (${startTimes[2]}ms vs SlowTester end ${endTimes[1]}ms)`);
  // 节点 3 必须在节点 1 和节点 2 都完成后才启动
  assert.ok(startTimes[3] >= endTimes[1] - 5 && startTimes[3] >= endTimes[2] - 5);

  console.log('ALL PARALLEL DAG & BLACKBOARD TESTS PASSED', { startTimes, endTimes });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

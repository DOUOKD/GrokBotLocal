'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-interleaved-'));
const fakeHome = path.join(tmpDir, 'home');
const dataDir = path.join(tmpDir, 'data');
const usageDir = path.join(tmpDir, 'usage');
fs.mkdirSync(fakeHome, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(usageDir, { recursive: true });
process.env.GROKBOT_DATA_DIR = dataDir;
process.env.GROKBOT_USAGE_DIR = usageDir;
process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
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

const claude = require('../electron/engines/claude.cjs');
const store = require('../electron/store.cjs');
store.init();
const prompts = require('../electron/collab/prompts.cjs');
const tasks = require('../electron/tasks.cjs');
tasks.setEmitter(() => {});

async function main() {
  // 1. makeStreamParser 交错顺序 + 去重 + 合并 + 空 thinking 清理
  let toolCreates = 0;
  let toolDedupes = 0;
  let lastText = '';
  let lastSegs = [];
  const p = claude.makeStreamParser({
    onDelta: (t) => { lastText = t; },
    onTool: (_name, _input, meta) => {
      if (meta && meta.deduped) toolDedupes += 1;
      else toolCreates += 1;
    },
    onSegments: (s) => { lastSegs = s; }
  });

  const emit = (obj) => p.push(JSON.stringify(obj) + '\n');

  // 第 1 轮：thinking -> text -> tool_use(start无input) -> tool_use(assistant有input) -> tool_use #2
  emit({ type: 'stream_event', event: { type: 'message_start' } });
  emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先分析' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '结构。' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '我先查一下配置文件。' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_1', name: 'Read', input: {} } } });
  emit({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: '先分析结构。' }, // 必须去重不重复拼接
        { type: 'text', text: '我先查一下配置文件。' }, // 必须去重不重复拼接
        { type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'D:/demo/package.json' } },
        { type: 'tool_use', id: 'tu_2', name: 'Grep', input: { pattern: 'build' } }
      ]
    }
  });

  // 插入一个无内容的空 thinking 块，结束后应被自动剔除
  emit({ type: 'stream_event', event: { type: 'message_start' } });
  emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });

  // 第 2 轮：thinking #2 -> 最终正文
  emit({ type: 'stream_event', event: { type: 'message_start' } });
  emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '准备收口。' } } });
  emit({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '已确认没有问题。' } } });
  emit({ type: 'result', result: '已确认没有问题。', session_id: 's1' });
  const segs = p.finalize();

  assert.deepStrictEqual(
    segs.map((s) => s.kind),
    ['thinking', 'text', 'tool', 'tool', 'thinking', 'text'],
    'segments 交错顺序不正确: ' + JSON.stringify(segs.map((s) => s.kind))
  );
  assert.strictEqual(toolCreates, 2, 'tool_use 应严格去重为 2 次');
  assert.strictEqual(toolDedupes, 1, '同 id 的 assistant 快照应原地升级 1 次');
  assert.strictEqual(segs[0].text, '先分析结构。', 'thinking 不应被 assistant 快照重复拼接');
  assert.strictEqual(segs[1].text, '我先查一下配置文件。', 'text 不应被 assistant 快照重复拼接');
  assert.ok(segs[2].summary.includes('package.json'), 'tool_use 原地升级后应含 file_path: ' + segs[2].summary);
  assert.ok(segs.every((s) => s.done && typeof s.endedAt === 'number'), '所有段 finalize 后应有 done 和 endedAt');
  assert.ok(lastText.includes('我先查一下配置文件。') && lastText.includes('已确认没有问题。'), '合并 text 应保留多段内容');
  assert.ok(lastSegs.length === 6, 'onSegments 回调应收到最新段');

  // 2. 超长工具段上限 <= 80
  p.reset();
  for (let i = 0; i < 110; i++) {
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `bulk_${i}`, name: 'Bash', input: { command: `echo ${i}` } }] } });
  }
  const bulkSegs = p.finalize();
  assert.ok(bulkSegs.length <= 80, `段数应受限于 80，实际为 ${bulkSegs.length}`);

  // 3. reset() 暖池复用干净 + 纯 assistant 快照模式兼容
  p.reset();
  emit({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: '旧模式思考' },
        { type: 'tool_use', id: 'legacy_1', name: 'Read', input: { file_path: 'a.txt' } },
        { type: 'text', text: '旧模式回复' }
      ]
    }
  });
  const legacySegs = p.finalize();
  assert.deepStrictEqual(legacySegs.map((s) => s.kind), ['thinking', 'tool', 'text']);
  assert.strictEqual(legacySegs[0].text, '旧模式思考');
  assert.strictEqual(legacySegs[2].text, '旧模式回复');

  // 4. prompts.cjs 含过程播报节奏
  const sysPrompt = prompts.buildClaudeSystemPrompt({ id: 'b1', name: 'Claude', role: '主程', engine: 'claude' }, { isDirectChat: true });
  assert.ok(sysPrompt.includes('过程播报节奏'), '系统提示词应包含过程播报节奏引导');

  // 5. chat.cjs / mission.cjs 全分支持久化 segments（普通 / choices / plan / synthesize）
  store.resetForTest ? store.resetForTest() : null;
  const bot = store.addBot({ name: 'Claude 主程', role: '统筹', engine: 'claude', color: '#00b3a4' });
  const codexBot = store.addBot({ name: 'Codex', role: '执行', engine: 'codex', color: '#3b82f6' });
  assert.ok(bot && codexBot);

  const sampleSegs = [
    { id: 'th-1', kind: 'thinking', text: '先判断需求', startedAt: 1000, endedAt: 3200, done: true },
    { id: 'tx-1', kind: 'text', text: '我先读一下目录。', startedAt: 3200, endedAt: 3500, done: true },
    { id: 'tl-1', kind: 'tool', name: 'Glob', summary: '查找文件 *.cjs', toolId: 't1', startedAt: 3500, endedAt: 3600, done: true }
  ];

  // 5a. 普通文本分支
  tasks.__setInvoker(async () => ({
    text: '完成检查。',
    thinking: '先判断需求',
    segments: sampleSegs,
    model: 'claude-sonnet',
    toolCount: 1
  }));
  const rText = await tasks.runChat({ botId: bot.id, prompt: '查一下目录', allowDispatch: false, allowDiscuss: false });
  assert.strictEqual(rText.message.segments.length, 3, '普通分支应持久化 segments');

  // 5b. choices 分支
  tasks.__setInvoker(async () => ({
    text: '有两种做法：<choices>{"question":"选哪个？","options":[{"label":"A（推荐）","description":"快"},{"label":"B","description":"稳"}]}</choices>',
    thinking: '对比方案',
    segments: sampleSegs,
    model: 'claude-sonnet'
  }));
  const rChoices = await tasks.runChat({ botId: bot.id, prompt: '怎么选', allowDispatch: false, allowDiscuss: false });
  assert.strictEqual(rChoices.message.kind, 'choices');
  assert.strictEqual(rChoices.message.segments.length, 3, 'choices 分支应保留 segments');

  // 5c. plan 派活 + synthesize 分支
  let callCount = 0;
  tasks.__setInvoker(async (opts) => {
    callCount += 1;
    if (opts.source === 'chat') {
      return {
        text: '先拆解派给 Codex。<plan>{"goal":"测试","steps":[{"id":1,"to":"codex","role":"builder","task":"写文件","accept":"存在","direct":false}],"synthesize":true}</plan>',
        thinking: '规划中',
        segments: sampleSegs,
        model: 'claude-sonnet'
      };
    }
    if (opts.source === 'mission-summary') {
      return {
        text: '验收通过。',
        thinking: '汇总核验',
        segments: [{ id: 'th-s', kind: 'thinking', text: '核验中', startedAt: 1000, endedAt: 2000, done: true }, { id: 'tx-s', kind: 'text', text: '验收通过。', startedAt: 2000, endedAt: 2100, done: true }],
        model: 'claude-sonnet'
      };
    }
    return {
      text: '<result status="done">已写入</result>',
      thinking: '执行中',
      segments: [{ id: 'tl-c', kind: 'tool', name: 'Bash', summary: '执行 echo ok', startedAt: 1000, endedAt: 1200, done: true }],
      model: 'codex'
    };
  });
  const rPlan = await tasks.runChat({ botId: bot.id, prompt: '帮我测试交错派活', allowDispatch: true, allowDiscuss: false });
  assert.strictEqual(rPlan.message.segments.length, 3, 'plan 主消息应保留 segments');
  const allMsgs = store.listMessages(bot.id);
  const sumMsg = allMsgs.find((m) => m.summaryMeta);
  assert.ok(sumMsg && Array.isArray(sumMsg.segments) && sumMsg.segments.length === 2, 'synthesize 汇总消息应保留 segments');
  const dispatchMsg = allMsgs.find((m) => m.kind === 'dispatch');
  assert.ok(dispatchMsg && Array.isArray(dispatchMsg.segments) && dispatchMsg.segments.length === 1, 'dispatch 派活卡应保留 segments');
  assert.ok(callCount >= 3, 'plan 全链路应调用规划+子步+汇总');

  tasks.__setInvoker(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('INTERLEAVED_THINKING_PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-collab-cont-'));
const fakeHome = path.join(tmp, 'home');
const dataDir = path.join(tmp, 'data');
const usageDir = path.join(tmp, 'usage');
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
        getPath: (k) => (k === 'userData' ? dataDir : k === 'home' ? fakeHome : tmp),
        isPackaged: false
      }
    };
  }
  return origLoad.apply(this, arguments);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try {
    const store = require('../electron/store.cjs');
    store.init();
    store.updateSettings({ engineTimeoutMs: 0, collabMaxRounds: 4 });
    const prompts = require('../electron/collab/prompts.cjs');
    const blackboard = require('../electron/blackboard.cjs');
    const claudeEngine = require('../electron/engines/claude.cjs');
    const tasks = require('../electron/tasks.cjs');
    tasks.setEmitter(() => {});

    // 1. buildWorkerBrief 永不截断【回报契约】与【验收标准】
    const hugeTask = '详细需求说明。'.repeat(600); // > 4200 字
    const brief = prompts.buildWorkerBrief({
      mission: { goal: '超级长项目目标'.repeat(60) },
      step: {
        role: 'builder',
        scope: 'electron/collab/*',
        task: hugeTask,
        accept: '必须通过全部 smoke 测试'
      },
      target: { name: 'Codex' },
      depResults: [{ name: '上游Bot', status: 'done', summary: '上游摘要'.repeat(100) }]
    });
    assert(brief.length <= 3900, `brief 总长应受控，实际=${brief.length}`);
    assert(brief.includes('【验收标准】'), '必须保留验收标准');
    assert(brief.includes('<result status="done|partial|blocked">'), '必须完整保留 <result> 回报契约');

    // 2. Claude 模块检查：导出 closeWarmSessions，已移除 --system-prompt-snapshot off
    assert.strictEqual(typeof claudeEngine.closeWarmSessions, 'function', 'claude.cjs 应导出 closeWarmSessions');
    const claudeSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'engines', 'claude.cjs'), 'utf8');
    assert(!claudeSrc.includes("'--system-prompt-snapshot',\n          'off'"), '应移除 --system-prompt-snapshot off');
    assert(claudeSrc.includes('--input-format'), '应包含 --input-format 常驻暖进程逻辑');

    const bots = store.listBots();
    const claudeBot = bots.find((b) => b.kind !== 'group' && b.engine === 'claude');
    const agBot = bots.find((b) => b.kind !== 'group' && b.engine === 'antigravity');
    const codexBot = bots.find((b) => b.kind !== 'group' && b.engine === 'codex');
    const grp = bots.find((b) => b.kind === 'group');
    store.updateBot(grp.id, { memberIds: [claudeBot.id, agBot.id, codexBot.id], hostBotId: claudeBot.id });
    // 预埋主线程 claudeSessionId，确认单聊汇总保留会话上下文
    store.updateThreadSession(claudeBot.id, claudeBot.id, { claudeSessionId: 'sess-keep-123' });

    // 3. 主 Bot 汇总保留 session + allowTools:true + 连续多轮推进 + 首次异常自动重试
    let synthRound = 0;
    let synthRetried = false;
    const synthChecks = [];
    tasks.__setInvoker(async (opts) => {
      if (opts.source === 'chat') {
        return {
          status: 'ok',
          text: '开始第一阶段<plan>{"goal":"两阶段项目","steps":[{"id":1,"to":"codex","task":"STAGE_1","accept":"阶段1通过"},{"id":2,"to":"antigravity","task":"STAGE_1B"}]}</plan>',
          model: 'claude'
        };
      }
      if (opts.source === 'mission-summary') {
        synthRound++;
        synthChecks.push({
          claudeSessionId: opts.claudeSessionId,
          allowTools: opts.allowTools,
          noSessionPersistence: opts.noSessionPersistence
        });
        if (synthRound === 1) {
          synthRetried = true;
          throw new Error('模拟临时网络抖动');
        }
        if (synthRound === 2) {
          return {
            status: 'ok',
            text: '阶段1已核验，继续推进阶段2。<plan>{"goal":"两阶段项目","steps":[{"id":1,"to":"codex","task":"STAGE_2","accept":"全部完成"}]}</plan>',
            model: 'claude'
          };
        }
        return { status: 'ok', text: '全部 2 阶段验收完成，项目收口。', model: 'claude' };
      }
      return {
        status: 'ok',
        text: `完成任务\n<result status="done">ok-${opts.bot.engine}</result>`,
        model: opts.bot.engine
      };
    });

    await tasks.runChat({ botId: claudeBot.id, threadId: claudeBot.id, prompt: '做一个两阶段项目', allowDispatch: true, allowDiscuss: false });
    assert(synthRetried, '汇总首次异常应触发重试');
    assert(synthRound >= 3, `应完成重试+续推阶段2+终局汇总（实际 synthRound=${synthRound}）`);
    assert.strictEqual(synthChecks[0].claudeSessionId, 'sess-keep-123', '单聊汇总必须保留 claudeSessionId');
    assert.strictEqual(synthChecks[0].allowTools, true, '单聊汇总必须保留 allowTools:true 供核验产出');
    assert.strictEqual(synthChecks[0].noSessionPersistence, false, '单聊汇总不应禁用会话持久化');

    // 4. engineTimeoutMs === 0 时不设 4 分钟硬总预算
    const missionTasks = store.listTasks().filter((t) => t.botId === claudeBot.id && t.type === 'chat');
    const firstBoard = missionTasks.map((t) => blackboard.readBoard(t.id)).find(Boolean);
    assert(firstBoard, '应创建共享黑板');
    assert.strictEqual(firstBoard.budgetMs, 0, 'engineTimeoutMs 为 0 时 budgetMs 应为 0（不再 4 分钟早退）');

    // 5. 群聊多跳 <handoff>：Claude -> Antigravity -> Codex，且成环自动停下
    const hopOrder = [];
    tasks.__setInvoker(async (opts) => {
      if (opts.source === 'group-summary') {
        return { status: 'ok', text: '群聊三跳汇总完成。', model: 'claude' };
      }
      hopOrder.push(opts.bot.engine);
      if (opts.bot.engine === 'claude') {
        return { status: 'ok', text: '先查完<handoff to="Antigravity">继续分析</handoff>', model: 'claude' };
      }
      if (opts.bot.engine === 'antigravity') {
        return { status: 'ok', text: '分析完<handoff to="Codex">落地验证</handoff><handoff to="Claude">防成环测试</handoff>', model: 'antigravity' };
      }
      return { status: 'ok', text: '落地验证完成', model: 'codex' };
    });

    await tasks.runGroupChat({
      group: store.listBots().find((b) => b.id === grp.id),
      prompt: '@Claude 启动三跳协作',
      threadId: grp.id
    });
    assert.deepStrictEqual(hopOrder, ['claude', 'antigravity', 'codex'], `群聊多跳应为 claude->antigravity->codex 且防成环，实际=${hopOrder.join('->')}`);

    // 6. 流式 <plan> 提前发车：主 Bot 仍在写收尾时，副 Bot 已提前启动
    let workerStartedAt = 0;
    let leadFinishedAt = 0;
    tasks.__setInvoker(async (opts) => {
      if (opts.source === 'chat') {
        const planStr = '<plan>{"goal":"提前发车","steps":[{"id":1,"to":"codex","task":"EARLY_STEP","direct":true}],"synthesize":false}</plan>';
        if (opts.onStream) opts.onStream({ content: `开始安排\n${planStr}` });
        await sleep(220);
        leadFinishedAt = Date.now();
        return { status: 'ok', text: `开始安排\n${planStr}\n收尾说明文字。`, model: 'claude' };
      }
      workerStartedAt = Date.now();
      await sleep(30);
      return { status: 'ok', text: '提前完成\n<result status="done">early-ok</result>', model: 'codex' };
    });

    await tasks.runChat({ botId: claudeBot.id, threadId: claudeBot.id, prompt: '流式提前发车测试', allowDispatch: true, allowDiscuss: false });
    assert(workerStartedAt > 0 && leadFinishedAt > 0, '主副 Bot 都应执行');
    assert(workerStartedAt < leadFinishedAt, `副 Bot 必须在主 Bot 结束前提前启动（worker=${workerStartedAt}, leadEnd=${leadFinishedAt}）`);

    // 7. 父任务 abort 联动取消子步骤
    const parentCtrl = new AbortController();
    let childSawAbort = false;
    tasks.__setInvoker(async (opts) => {
      await new Promise((resolve, reject) => {
        const onAb = () => {
          childSawAbort = true;
          const err = new Error('已停止');
          err.cancelled = true;
          reject(err);
        };
        if (opts.signal && opts.signal.aborted) return onAb();
        if (opts.signal) opts.signal.addEventListener('abort', onAb, { once: true });
        setTimeout(() => resolve({ status: 'ok', text: 'done' }), 1500);
      });
      return { status: 'ok', text: 'done' };
    });
    const mPromise = tasks.runMission({
      leadBot: claudeBot,
      storageId: claudeBot.id,
      parentSignal: parentCtrl.signal,
      plan: {
        goal: '联动取消',
        steps: [{ id: 1, to: 'codex', task: 'LONG_STEP', after: [] }],
        synthesize: false
      }
    });
    await sleep(60);
    parentCtrl.abort();
    const cancelRes = await mPromise;
    assert(childSawAbort && cancelRes[0].cancelled, '父任务 abort 必须联动取消子步骤且不触发改派');

    // 8. 审批续跑：带 continuation 的 runComputer 应把后续步骤传给主 Bot 并允许续派
    let contPromptSeen = '';
    tasks.__setInvoker(async (opts) => {
      if (opts.bot.engine === 'codex') {
        return { status: 'ok', text: '已批准删除完成', model: 'codex' };
      }
      contPromptSeen = String(opts.prompt || '');
      return { status: 'ok', text: '已验收并完成后续', model: 'claude' };
    });
    const approvedTask = store.addTask({
      botId: claudeBot.id,
      threadId: claudeBot.id,
      type: 'computer',
      status: 'running',
      prompt: '执行已批准动作',
      autoDispatch: true,
      depth: 1,
      continuation: {
        goal: '清理后重构建',
        steps: [{ id: 2, to: 'antigravity', role: 'reviewer', task: '复核清理结果' }]
      }
    });
    await tasks.runComputer({ botId: claudeBot.id, prompt: '执行已批准动作', taskId: approvedTask.id, threadId: claudeBot.id });
    assert(contPromptSeen.includes('原计划待续跑步骤') && contPromptSeen.includes('复核清理结果'), '审批回调应附带原计划待续跑步骤');

    tasks.__setInvoker(null);
    console.log(`CONTINUITY_METRICS earlyLeadDelta_ms=${leadFinishedAt - workerStartedAt}`);
    console.log('COLLAB_CONTINUITY_PASS');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
})();

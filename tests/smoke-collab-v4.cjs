'use strict';

const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-collab-v4-'));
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
    const tasks = require('../electron/tasks.cjs');
    tasks.setEmitter(() => {});

    // (a) parsePlan 测试：<plan>、旧 <dispatch>（保留 after）、Windows 路径反斜杠修复、过滤越界 after
    const planText = `<plan>{"goal":"测试目标","steps":[{"id":1,"to":"codex","role":"builder","task":"写 D:\\GrokBotLocal\\a.txt","after":[99,1]},{"id":2,"to":"antigravity","role":"reviewer","task":"评审","after":[1]}],"synthesize":true}</plan>`;
    const parsedPlan = tasks.parsePlan(planText);
    assert(parsedPlan, 'parsePlan 应解析 <plan>');
    assert.strictEqual(parsedPlan.goal, '测试目标');
    assert.strictEqual(parsedPlan.steps.length, 2);
    assert.deepStrictEqual(parsedPlan.steps[0].after, [], '应过滤自指与越界 after');
    assert.deepStrictEqual(parsedPlan.steps[1].after, [1], '应保留合法 after');

    const legacyDispatchText = [
      '<dispatch>{"to":"codex","role":"scout","task":"步骤1"}</dispatch>',
      '<dispatch>{"to":"antigravity","role":"scout","task":"步骤2"}</dispatch>',
      '<dispatch>{"to":"claude","role":"reviewer","task":"步骤3","after":[1,2]}</dispatch>'
    ].join('\n');
    const parsedLegacy = tasks.parsePlan(legacyDispatchText, '兼容目标');
    assert(parsedLegacy, 'parsePlan 应兼容解析旧 <dispatch>');
    assert.strictEqual(parsedLegacy.steps.length, 3);
    assert.deepStrictEqual(parsedLegacy.steps[2].after, [1, 2], '旧 dispatch 的 after 应保留');

    // (b) parseResult 测试三种 status
    assert.deepStrictEqual(tasks.parseResult('正文\n<result status="done">全部完成</result>'), { status: 'done', summary: '全部完成' });
    assert.deepStrictEqual(tasks.parseResult('正文\n<result status="partial">完成一半</result>'), { status: 'partial', summary: '完成一半' });
    assert.deepStrictEqual(tasks.parseResult('正文\n<result status="blocked">缺权限</result>'), { status: 'blocked', summary: '缺权限' });

    // 准备测试 Bot 与群
    const bots = store.listBots();
    const claudeBot = bots.find((b) => b.kind !== 'group' && b.engine === 'claude');
    const agBot = bots.find((b) => b.kind !== 'group' && b.engine === 'antigravity');
    const codexBot = bots.find((b) => b.kind !== 'group' && b.engine === 'codex');
    const customBot = store.addBot({ name: 'Helper4', engine: 'custom:mock-4', role: '辅助专家' });
    const grp = bots.find((b) => b.kind === 'group');
    store.updateBot(grp.id, {
      memberIds: [claudeBot.id, agBot.id, codexBot.id, customBot.id],
      hostBotId: claudeBot.id
    });

    // (c) 3 个互不依赖各耗时 300ms 的步骤并行执行，总耗时 < 750ms，且 after 依赖顺序正确
    const order = [];
    tasks.__setInvoker(async (opts) => {
      const p = String(opts.prompt || '');
      const m = /STEP_(\d+)/.exec(p);
      const id = m ? m[1] : 'X';
      order.push(`start:${id}`);
      await sleep(300);
      order.push(`end:${id}`);
      return { status: 'ok', text: `完成 ${id}\n<result status="done">ok-${id}</result>`, model: opts.bot.engine };
    });

    const tPar0 = Date.now();
    const parRes = await tasks.runMission({
      leadBot: claudeBot,
      storageId: claudeBot.id,
      plan: {
        goal: '并行与依赖',
        steps: [
          { id: 1, to: 'codex', role: 'scout', task: 'STEP_1', after: [] },
          { id: 2, to: 'antigravity', role: 'scout', task: 'STEP_2', after: [] },
          { id: 3, to: 'Helper4', role: 'scout', task: 'STEP_3', after: [] }
        ],
        synthesize: true
      }
    });
    const parMs = Date.now() - tPar0;
    assert.strictEqual(parRes.length, 3);
    assert(parRes.every((r) => r.ok && r.status === 'done'));
    assert(parMs < 750, `3 个 300ms 并行步骤耗时应 < 750ms，实际 ${parMs}ms`);

    // 依赖顺序验证
    order.length = 0;
    tasks.__setInvoker(async (opts) => {
      const m = /DEP_(\d+)/.exec(String(opts.prompt || ''));
      const id = m ? m[1] : 'X';
      order.push(`start:${id}`);
      await sleep(80);
      order.push(`end:${id}`);
      return { status: 'ok', text: `ok ${id}\n<result status="done">dep-${id}</result>`, model: opts.bot.engine };
    });
    await tasks.runMission({
      leadBot: claudeBot,
      storageId: claudeBot.id,
      plan: {
        goal: '依赖顺序',
        steps: [
          { id: 1, to: 'codex', role: 'scout', task: 'DEP_1', after: [] },
          { id: 2, to: 'antigravity', role: 'builder', task: 'DEP_2', after: [1] }
        ],
        synthesize: true
      }
    });
    assert(order.indexOf('end:1') < order.indexOf('start:2'), `步骤 2 必须在步骤 1 完成后启动，顺序=${order.join(',')}`);

    // (d) 某一步抛错后确定性改派给另一个 Bot，attempt === 2 且 rerouteFrom 有值
    const rerouteCalls = [];
    tasks.__setInvoker(async (opts) => {
      rerouteCalls.push(opts.bot.engine);
      if (opts.bot.engine === 'codex') {
        throw new Error('模拟 codex 故障');
      }
      return { status: 'ok', text: '备用 Bot 接手成功\n<result status="done">已恢复</result>', model: opts.bot.engine };
    });
    const rrRes = await tasks.runMission({
      leadBot: claudeBot,
      storageId: claudeBot.id,
      plan: {
        goal: '改派测试',
        steps: [{ id: 1, to: 'codex', role: 'builder', task: '执行构建', after: [] }],
        synthesize: false
      }
    });
    assert.strictEqual(rrRes[0].ok, true, '改派后应成功');
    assert.strictEqual(rrRes[0].attempt, 2, '改派后 attempt 应为 2');
    assert(rrRes[0].rerouteFrom, 'rerouteFrom 应有值');
    assert(rerouteCalls.length === 2, '应恰好尝试 2 次（原 + 改派）');

    // (e) 单步 direct 不触发汇总；多步只触发 1 次汇总
    let synthCount = 0;
    let leadCount = 0;
    tasks.__setInvoker(async (opts) => {
      if (opts.source === 'mission-summary') {
        synthCount++;
        return { status: 'ok', text: '1. 总结完成', model: opts.bot.engine };
      }
      if (opts.source === 'chat') {
        leadCount++;
        if (String(opts.prompt).includes('SINGLE_DIRECT')) {
          return {
            status: 'ok',
            text: '派活中<plan>{"goal":"单步直出","steps":[{"id":1,"to":"codex","task":"单步任务","direct":true}],"synthesize":true}</plan>',
            model: opts.bot.engine
          };
        }
        return {
          status: 'ok',
          text: '派活中<plan>{"goal":"多步协作","steps":[{"id":1,"to":"codex","task":"子1"},{"id":2,"to":"antigravity","task":"子2"}],"synthesize":true}</plan>',
          model: opts.bot.engine
        };
      }
      return { status: 'ok', text: 'worker done\n<result status="done">ok</result>', model: opts.bot.engine };
    });

    await tasks.runChat({ botId: claudeBot.id, threadId: claudeBot.id, prompt: 'SINGLE_DIRECT', allowDispatch: true, allowDiscuss: false });
    assert.strictEqual(synthCount, 0, '单步 direct 任务不应触发汇总 LLM');

    await tasks.runChat({ botId: claudeBot.id, threadId: claudeBot.id, prompt: 'MULTI_STEP', allowDispatch: true, allowDiscuss: false });
    assert.strictEqual(synthCount, 1, '多步任务应恰好触发 1 次汇总 LLM');

    // (f) 单聊 /codex 跑测试 快车道：不调用 lead(claude)，只调用一次 codex
    const fastCalls = [];
    tasks.__setInvoker(async (opts) => {
      fastCalls.push({ source: opts.source, engine: opts.bot.engine });
      return { status: 'ok', text: '测试全部通过\n<result status="done">pass</result>', model: 'codex' };
    });
    const fastOut = await tasks.runChat({
      botId: claudeBot.id,
      threadId: claudeBot.id,
      prompt: '/codex 跑测试',
      allowDispatch: true,
      allowDiscuss: false
    });
    assert.strictEqual(fastOut.fastLane, true, '应命中快车道');
    assert.strictEqual(fastCalls.length, 1, '快车道只应调用 1 次执行引擎');
    assert.strictEqual(fastCalls[0].engine, 'codex', '快车道应直达 codex');

    // (g) & (h) 群聊 @全体（4 成员各耗时 300ms）总耗时 < 900ms，最后有带 summaryMeta 的汇总消息；
    //          且 claude 成员 claudeSessionId === null 且 noSessionPersistence === true
    const groupCalls = [];
    let claudeGroupCheck = null;
    tasks.__setInvoker(async (opts) => {
      groupCalls.push({ source: opts.source, engine: opts.bot.engine, name: opts.bot.name });
      if (opts.source === 'group' && opts.bot.engine === 'claude') {
        claudeGroupCheck = {
          claudeSessionId: opts.claudeSessionId,
          noSessionPersistence: opts.noSessionPersistence
        };
      }
      if (opts.source === 'group-summary') {
        return { status: 'ok', text: '群聊终局汇总：4 席独立方案已收敛。', model: opts.bot.engine };
      }
      await sleep(300);
      return { status: 'ok', text: `${opts.bot.name} 的独立方案`, model: opts.bot.engine };
    });

    const tGrp0 = Date.now();
    await tasks.runGroupChat({
      group: store.listBots().find((b) => b.id === grp.id),
      prompt: '@全体 评估架构方案',
      threadId: grp.id
    });
    const grpTotalMs = Date.now() - tGrp0;
    const memberCalls = groupCalls.filter((c) => c.source === 'group');
    assert.strictEqual(memberCalls.length, 4, '@全体 应调用全部 4 位成员');
    assert(grpTotalMs < 900, `4 个 300ms 群成员并行总耗时应 < 900ms（含汇总），实际 ${grpTotalMs}ms`);
    const grpMsgs = store.listMessages(grp.id);
    const sumMsg = grpMsgs.find((m) => m.summaryMeta && m.summaryMeta.totalTurns === 4);
    assert(sumMsg, '群聊 @全体 结束后应有一条带 summaryMeta 的主持人汇总消息');
    assert(claudeGroupCheck, '应记录到 claude 群成员调用');
    assert.strictEqual(claudeGroupCheck.claudeSessionId, null, '群聊 claude 成员 claudeSessionId 必须为 null');
    assert.strictEqual(claudeGroupCheck.noSessionPersistence, true, '群聊 claude 成员 noSessionPersistence 必须为 true');

    // (i) 门面导出名单是旧导出名单的超集
    const requiredExports = [
      'setEmitter', 'sendMessage', 'editAndResend', 'compactConversation', 'retryMessage',
      'startRoundtable', 'addRoundtableRound', 'adoptRoundtableProposal', 'runChat', 'runGroupChat',
      'runComputer', 'approveTask', 'resumeTask', 'cancelTask', 'cancelBotTasks', 'cancelAll',
      'parseHandoffs', 'stripHandoffs', 'rejectTask', 'answerChoice', 'needsComputer',
      'parseDispatches', 'stripDispatches', 'runDagPool', 'parseChoices', 'stripChoices',
      'parseDiscuss', 'stripDiscuss', 'unwrapEngineResult', 'isBillingText', '__probeEngine',
      'parsePlan', 'parseResult', 'runMission', '__setInvoker'
    ];
    for (const k of requiredExports) {
      assert.strictEqual(typeof tasks[k], 'function', `tasks.${k} 必须为函数`);
    }

    tasks.__setInvoker(null);
    console.log(`COLLAB_V4_METRICS parallel3_ms=${parMs} groupAll4_ms=${grpTotalMs}`);
    console.log('COLLAB_V4_PASS');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
})();

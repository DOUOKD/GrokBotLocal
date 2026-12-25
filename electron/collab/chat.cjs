'use strict';

const fs = require('fs');
const crypto = require('crypto');
const store = require('../store.cjs');
const git = require('../git.cjs');
const customEngine = require('../engines/custom.cjs');
const modelCatalog = require('../modelCatalog.cjs');
const providers = require('../providers.cjs');
const runtime = require('./runtime.cjs');
const protocol = require('./protocol.cjs');
const prompts = require('./prompts.cjs');
const invoke = require('./invoke.cjs');
const mission = require('./mission.cjs');

function appendMemory(bot, rawText, threadId = null) {
  const clean = protocol.extractExplicitMemory(rawText) || String(rawText || '').trim();
  if (!clean) return bot;
  const tid = runtime.threadStorageId(bot.id, threadId);
  const scoped = runtime.resolveScopedBot(bot, tid);
  const isGlobalHint = /(?:全局|所有项目|跨项目)/.test(String(rawText || ''));
  const isProjectHint = /(?:本项目|当前项目|这个项目|本仓库|这个目录)/.test(String(rawText || ''));
  const scope = !isGlobalHint && (isProjectHint || tid !== bot.id) ? 'project' : 'global';
  const updated = store.addMemoryItem(bot.id, {
    category: 'rule',
    scope,
    workdir: scoped.workdir || null,
    threadId: tid,
    text: clean
  });
  runtime.emit({ type: 'bot:update', bot: updated });
  return updated;
}

/**
 * 斜杠 / @ 前缀快车道（零规划调用）：
 * 仅匹配消息开头的 `/codex`、`@codex`、`/antigravity`、`/research`、`@antigravity` 或 `@Bot名`。
 */
function parseFastLane(prompt, currentBot) {
  const text = String(prompt || '').trim();
  if (!text) return null;

  let m = /^(?:\/codex|@codex)\s+([\s\S]+)/i.exec(text);
  if (m && m[1].trim()) {
    const target = mission.resolveTarget('codex', currentBot);
    if (target) return { target, body: m[1].trim(), to: 'codex' };
  }
  m = /^(?:\/antigravity|\/research|@antigravity)\s+([\s\S]+)/i.exec(text);
  if (m && m[1].trim()) {
    const target = mission.resolveTarget('antigravity', currentBot);
    if (target) return { target, body: m[1].trim(), to: 'antigravity' };
  }
  const atMatch = /^@([^\s，。！？,:：]+)\s+([\s\S]+)/.exec(text);
  if (atMatch && atMatch[1] && atMatch[2].trim()) {
    const candidate = mission.resolveTarget(atMatch[1], currentBot);
    if (candidate && candidate.id !== currentBot.id) {
      return { target: candidate, body: atMatch[2].trim(), to: candidate.name };
    }
  }
  return null;
}

async function runChat(opts) {
  const storageId = runtime.threadStorageId(opts.botId, opts.threadId || null);
  const nextOpts = { ...opts, threadId: storageId };
  if ((opts.depth || 0) === 0) {
    const busy = runtime.botChatQueues.has(storageId);
    if (busy) {
      const queuedTask = store.addTask({
        botId: opts.botId,
        threadId: storageId,
        type: 'chat',
        status: 'queued',
        prompt: opts.prompt,
        routineId: opts.routineId || null,
        label: opts.label || '对话（排队中）'
      });
      runtime.emitTask(queuedTask);
      const queuedMsg = store.addMessage(storageId, {
        botId: opts.botId,
        threadId: storageId,
        role: 'bot',
        kind: 'text',
        content: '排队中，等待上一条任务完成…',
        taskId: queuedTask.id,
        status: 'queued',
        routineId: opts.routineId || null,
        routineLabel: opts.label || null
      });
      runtime.emitNewMessage(opts.botId, queuedMsg, storageId);
      store.updateTask(queuedTask.id, { messageId: queuedMsg.id });
      const qCtrl = new AbortController();
      runtime.registerActiveTask(queuedTask.id, qCtrl);
      qCtrl.signal.addEventListener(
        'abort',
        () => {
          const cur = store.listTasks().find((t) => t.id === queuedTask.id);
          if (cur && cur.status === 'queued') {
            const cMsg = store.updateMessage(storageId, queuedMsg.id, {
              status: 'cancelled',
              content: '已取消排队。'
            });
            if (cMsg) runtime.emitMessage(opts.botId, cMsg, storageId);
            const cTask = store.updateTask(queuedTask.id, {
              status: 'cancelled',
              endedAt: runtime.nowIso()
            });
            if (cTask) runtime.emitTask(cTask);
            runtime.releaseActiveTask(queuedTask.id);
          }
        },
        { once: true }
      );
      return runtime.runQueuedForBot(storageId, () => {
        if (qCtrl.signal.aborted) {
          return { cancelled: true };
        }
        return runChatImpl({
          ...nextOpts,
          existingTask: queuedTask,
          existingPlaceholder: queuedMsg,
          existingController: qCtrl
        });
      });
    }
    return runtime.runQueuedForBot(storageId, () => runChatImpl(nextOpts));
  }
  return runChatImpl(nextOpts);
}

async function runChatImpl({
  botId,
  threadId = null,
  prompt,
  routineId = null,
  label = null,
  depth = 0,
  allowDispatch = true,
  allowDiscuss = true,
  replyTo = null,
  summaryMeta = null,
  existingTask = null,
  existingPlaceholder = null,
  existingController = null
}) {
  const rawBot = runtime.findBot(botId);
  const storageId = runtime.threadStorageId(botId, threadId);
  if (depth === 0 && !routineId && protocol.extractExplicitMemory(prompt)) {
    appendMemory(rawBot, prompt, storageId);
  }
  const bot = runtime.resolveScopedBot(runtime.findBot(botId), storageId);

  // 快车道：单聊开头为 /codex / @codex / /antigravity / /research / @Bot名 时，零规划调用直达 Mission
  if (depth === 0 && allowDispatch && bot.kind !== 'group' && store.settings().autoDispatch !== false && !existingPlaceholder) {
    const fast = parseFastLane(prompt, bot);
    if (fast) {
      const fastTask = store.addTask({
        botId,
        threadId: storageId,
        type: 'chat',
        status: 'running',
        prompt,
        label: `快车道 · ${fast.target.name}`,
        startedAt: runtime.nowIso()
      });
      runtime.emitTask(fastTask);
      const plan = {
        goal: fast.body,
        steps: [
          {
            id: 1,
            to: fast.to,
            role: fast.target.engine === 'codex' ? 'builder' : 'scout',
            task: fast.body,
            accept: '',
            after: [],
            scope: '',
            readOnly: false,
            direct: true,
            why: '快车道直派',
            handoff: ''
          }
        ],
        synthesize: false
      };
      const results = await mission.runMission({
        leadBot: bot,
        storageId,
        plan,
        parentTask: fastTask,
        depth,
        surface: mission.chatSurface(bot, storageId)
      });
      const summary = results.map((r) => `${r.name}${r.pendingApproval ? '待批准' : r.ok ? '完成' : '失败'}`).join('、');
      const done = store.updateTask(fastTask.id, {
        status: 'done',
        output: `快车道直派：${summary}`,
        endedAt: runtime.nowIso()
      });
      runtime.emitTask(done);
      if (mission.needsSynthesis(plan, results, 'chat')) {
        await mission.synthesize({
          leadBot: bot,
          storageId,
          goal: fast.body,
          results,
          depth,
          surface: 'chat',
          parentTask: done
        });
      }
      return { task: done, results, fastLane: true };
    }
  }

  const run = runtime.openRun({
    botId,
    storageId,
    emitBotId: botId,
    existingTask,
    existingPlaceholder,
    existingController,
    task: {
      botId,
      threadId: storageId,
      type: 'chat',
      prompt,
      routineId,
      label: label || '对话'
    },
    message: {
      kind: 'text',
      ...(replyTo ? { replyTo } : {}),
      ...(summaryMeta ? { summaryMeta } : {}),
      routineId,
      routineLabel: label || null
    }
  });

  let model = null;
  try {
    const settings = store.settings();
    const autonomyMode = settings.autonomyMode || 'safe';
    const rawThread = runtime.resolveThreadForBot(rawBot, storageId);
    const resolvedChat = modelCatalog.resolveEffectiveModelAndEffort(rawBot, {
      thread: rawThread,
      provider: providers.getForBot(rawBot)
    });
    const effectiveWorkdir = bot.workdir || settings.globalWorkdir || '';
    const gitCheckpoint = effectiveWorkdir && autonomyMode !== 'plan' ? git.createCheckpoint(effectiveWorkdir) : null;
    const effectiveBot = {
      ...bot,
      model: resolvedChat.model,
      effort: resolvedChat.effort,
      workdir: effectiveWorkdir || bot.workdir || null
    };
    const planGuard =
      autonomyMode === 'plan'
        ? '【当前为只读/规划模式】严禁修改、创建或删除任何文件，严禁执行有副作用的命令；只做分析、规划方案与给出步骤建议。\n\n'
        : '';

    const history = store.listMessages(storageId).filter((m) => m.id !== run.message.id);
    const isCustom = customEngine.isCustomEngine(bot.engine);
    const isClaude = bot.engine !== 'antigravity' && !isCustom;
    const sinks = [{ storageId, messageId: run.message.id, emitBotId: botId }];

    // 流式 <plan> 提前发车：主 Bot 边写收尾说明，闭合的 </plan> 一出现立即后台启动副 Bot
    const canEarlyDispatch = Boolean(allowDispatch && bot.kind !== 'group' && bot.engine !== 'codex' && depth < 2 && settings.autoDispatch !== false);
    let earlyPlan = null;
    let earlyMissionPromise = null;
    const maybeStartEarlyMission = (streamText) => {
      if (!canEarlyDispatch || earlyMissionPromise || !streamText || !/<\/plan>/i.test(streamText)) return;
      const parsed = protocol.parsePlan(streamText, prompt);
      if (!parsed || !parsed.steps || !parsed.steps.length) return;
      earlyPlan = parsed;
      runtime.pushLog(run.task, `流式检测到 <plan>（${parsed.steps.length} 步），提前并行发车：${parsed.steps.map((s) => s.to).join('、')}`);
      earlyMissionPromise = mission
        .runMission({
          leadBot: bot,
          storageId,
          plan: parsed,
          parentTask: run.task,
          depth,
          surface: mission.chatSurface(bot, storageId),
          parentSignal: run.controller.signal
        })
        .catch((err) => [
          {
            stepId: 0,
            name: 'Mission',
            ok: false,
            status: 'blocked',
            summary: (err && err.message) || '提前派活异常',
            output: (err && err.message) || '提前派活异常'
          }
        ]);
    };

    let result;
    if (isCustom) {
      model = effectiveBot.model || bot.engine;
      runtime.pushLog(run.task, `使用自定义引擎 ${bot.engine}${effectiveBot.model ? ' · ' + effectiveBot.model : ''} · 工作目录 ${effectiveWorkdir || '默认工作区'}`);
      runtime.emitTask(store.updateTask(run.task.id, { model, log: run.task.log }));
      const finalPrompt = prompts.buildChatPrompt(effectiveBot, history, prompt, true, { lead: allowDispatch && bot.kind !== 'group' });
      result = await invoke.invokeBot({
        bot: effectiveBot,
        source: 'chat',
        taskId: run.task.id,
        task: run.task,
        prompt: allowDispatch ? finalPrompt : prompt,
        history,
        workdir: effectiveWorkdir,
        readOnly: autonomyMode === 'plan',
        signal: run.controller.signal,
        timeoutMs: settings.engineTimeoutMs,
        sinks,
        onStream: (u) => {
          if (u && typeof u.content === 'string') maybeStartEarlyMission(u.content);
        }
      });
      model = result.model || bot.engine;
    } else if (isClaude) {
      model = effectiveBot.model || 'claude';
      runtime.pushLog(run.task, `使用 Claude Code CLI 原生直通（自主档位：${autonomyMode}${effectiveBot.model ? ' · 模型：' + effectiveBot.model : ''}）· 工作目录 ${effectiveWorkdir || '默认工作区'}`);
      runtime.emitTask(store.updateTask(run.task.id, { model, log: run.task.log }));
      let finalPrompt = planGuard + prompt;
      const slashDiscuss = /^\/discuss\s+([\s\S]+)/i.exec(prompt);
      const explicitAg = allowDispatch && bot.engine === 'claude' && /(交给|派给|发给|转交)\s*antigravity/i.test(prompt);
      const explicitCodex = allowDispatch && bot.engine === 'claude' && /(交给|派给|发给|转交)\s*codex/i.test(prompt);
      const wantsDiscuss =
        bot.engine === 'claude' &&
        allowDiscuss &&
        depth < 1 &&
        settings.autoDiscuss !== false &&
        (Boolean(slashDiscuss) || /(讨论|商量|辩论|头脑风暴|评审|圆桌|各自.*(意见|方案|看法))/.test(prompt));
      const explicitDiscuss =
        wantsDiscuss &&
        (Boolean(slashDiscuss) ||
          /(你们|他们|两个|大家|antigravity|codex).{0,12}(讨论|商量|辩论|圆桌)/i.test(prompt) ||
          /圆桌/.test(prompt));
      const namedTeammate =
        allowDispatch && bot.engine === 'claude' && !explicitCodex && !explicitAg
          ? store
              .listBots()
              .filter((b) => b.kind !== 'group' && b.id !== bot.id && !b.hidden)
              .find((b) => {
                const escaped = b.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                return new RegExp(`(?:交给|派给|发给|转交|让)\\s*${escaped}`, 'i').test(prompt);
              })
          : null;
      if (slashDiscuss && wantsDiscuss) {
        finalPrompt = `【硬要求】用户通过 /discuss 发起多 Bot 圆桌讨论。你必须先输出一个 <discuss> 块（最多 3 个参与者，rounds 用 1 或 2），等讨论结果回来后再拍板。\n\n讨论主题与问题：${slashDiscuss[1].trim()}`;
      } else if (explicitCodex && allowDispatch) {
        finalPrompt = `${planGuard}【用户指定派活 Codex】用户明确要求将任务交给 Codex 执行。请直接输出一个规范的 <plan>（或 <dispatch>）块派发给 codex，并用一句话告知用户。\n\n用户消息：${prompt}`;
      } else if (explicitAg && allowDispatch) {
        finalPrompt = `${planGuard}【用户指定派活 Antigravity】用户明确要求将任务交给 Antigravity 执行。请立即输出一个规范的 <plan>（或 <dispatch>）块派发给 antigravity，并用一句话告知用户。\n\n用户消息：${prompt}`;
      } else if (namedTeammate && allowDispatch) {
        finalPrompt = `${planGuard}【用户指定派活 ${namedTeammate.name}】用户要求将该任务交给「${namedTeammate.name}」执行。请立即输出一个规范的 <plan>（或 <dispatch>）块派发给「${namedTeammate.name}」，并用一句话告知用户。\n\n用户消息：${prompt}`;
      } else if (explicitDiscuss) {
        finalPrompt = `【硬要求】用户明确点名让 Bot 之间讨论。你必须先输出一个 <discuss> 块（最多 2 个参与者，rounds 用 1 或 2），等讨论结果回来后再拍板。\n\n${prompt}`;
      } else if (wantsDiscuss) {
        finalPrompt = `【提示】用户这条消息可能希望多方意见。请先判断是否值得讨论：值得就输出 <discuss>；不值得就直接给结论或派活，并用一句话说明为什么不需要讨论。\n\n${prompt}`;
      }

      result = await invoke.invokeBot({
        bot: effectiveBot,
        source: 'chat',
        taskId: run.task.id,
        task: run.task,
        systemPrompt: prompts.buildClaudeSystemPrompt(effectiveBot, { isDirectChat: bot.kind !== 'group', workdir: effectiveWorkdir }),
        prompt: finalPrompt,
        readOnly: autonomyMode === 'plan',
        signal: run.controller.signal,
        timeoutMs: settings.engineTimeoutMs,
        sinks,
        onStream: (u) => {
          if (u && typeof u.content === 'string') maybeStartEarlyMission(u.content);
        }
      });
      model = result.model || 'claude';
      if (result.sessionId) {
        const updatedBot = store.updateThreadSession(bot.id, storageId, { claudeSessionId: result.sessionId });
        runtime.emit({ type: 'bot:update', bot: updatedBot });
      }
    } else {
      const activeThreadObj = runtime.resolveThreadForBot(bot, storageId);
      const finalPrompt = prompts.buildChatPrompt(effectiveBot, history, prompt, true, { lead: allowDispatch && bot.kind !== 'group' });
      result = await invoke.invokeBot({
        bot: effectiveBot,
        source: 'chat',
        taskId: run.task.id,
        task: run.task,
        workdir: effectiveWorkdir || '',
        prompt: finalPrompt,
        followUp: prompt,
        title: activeThreadObj ? `${bot.name} · ${activeThreadObj.title}` : `${bot.name} · GrokBot`,
        allowTools: true,
        readOnly: autonomyMode === 'plan',
        timeoutMs: settings.engineTimeoutMs,
        signal: run.controller.signal,
        sinks,
        onStream: (u) => {
          if (u && typeof u.content === 'string') maybeStartEarlyMission(u.content);
        }
      });
      model = result.model || 'antigravity';
      if (result.conversationId) {
        const updatedBot = store.updateThreadSession(bot.id, storageId, {
          conversationId: result.conversationId,
          agPendingCreate: false
        });
        runtime.emit({ type: 'bot:update', bot: updatedBot });
      }
    }

    const tokens = result.tokens;

    const segsField =
      Array.isArray(result.segments) && result.segments.length ? { segments: result.segments } : {};

    // 1. 选择卡
    const choices = protocol.parseChoices(result.text);
    if (choices) {
      const prose = protocol.stripChoices(protocol.stripProtocol(result.text));
      const displayOut = prose || choices.question;
      return run.finish(
        {
          kind: 'choices',
          content: displayOut,
          ...(result.thinking ? { thinking: String(result.thinking).slice(-4000) } : {}),
          ...segsField,
          choice: choices,
          model: result.model,
          toolCount: result.toolCount || 0,
          tokens
        },
        {
          model: result.model,
          output: prose ? `${prose}\n\n${choices.question}` : choices.question,
          tokens
        }
      );
    }

    // 2. 圆桌讨论（仍仅限 claude 兼容路径）
    const discuss =
      bot.engine === 'claude' && allowDiscuss && depth < 1 && settings.autoDiscuss !== false
        ? protocol.parseDiscuss(result.text)
        : null;
    if (discuss) {
      const roundtable = require('./roundtable.cjs');
      const targets = roundtable.resolveDiscussTargets(discuss.participants, bot.id);
      if (targets.length) {
        const commentary = protocol.stripProtocol(result.text) || '';
        const ctx = prompts.buildDiscussContextBrief({
          mainBot: bot,
          threadId: storageId,
          spec: discuss,
          triggerText: prompt,
          excludeMsgId: run.message.id
        });
        const enrichedSpec = {
          ...discuss,
          projectDir: discuss.projectDir || ctx.meta.projectDir || ''
        };
        const rtCard = store.updateMessage(storageId, run.message.id, {
          kind: 'roundtable',
          content: commentary,
          ...(result.thinking ? { thinking: String(result.thinking).slice(-6000) } : {}),
          ...segsField,
          status: 'running',
          model: result.model,
          durationMs: Date.now() - run.t0,
          tokens,
          roundtable: {
            id: crypto.randomUUID(),
            topic: enrichedSpec.topic,
            question: enrichedSpec.question,
            context: enrichedSpec.context || '',
            mode: enrichedSpec.mode || 'review',
            totalRounds: enrichedSpec.rounds,
            currentRound: 1,
            intro: commentary,
            contextMeta: ctx.meta,
            participants: targets.map((tb) => ({
              botId: tb.id,
              name: tb.name,
              role: prompts.seatProfile(tb, enrichedSpec.mode || 'review').roleTitle,
              color: tb.color,
              blob: tb.blob,
              engine: tb.engine || 'claude'
            })),
            seats: [],
            verdict: null
          }
        });
        runtime.emitMessage(botId, rtCard, storageId);
        runtime.pushLog(run.task, `圆桌会议：${enrichedSpec.topic}（${targets.map((x) => x.name).join('、')} · ${enrichedSpec.rounds} 轮）`);
        const rtDone = store.updateTask(run.task.id, {
          status: 'done',
          model: result.model,
          output: `发起圆桌：${enrichedSpec.topic}`,
          durationMs: Date.now() - run.t0,
          tokens,
          endedAt: runtime.nowIso()
        });
        runtime.emitTask(rtDone);
        runtime.releaseActiveTask(run.task.id);
        roundtable
          .executeRoundtableFlow({
            mainBot: bot,
            threadId: storageId,
            cardId: run.message.id,
            spec: enrichedSpec,
            targets,
            startRound: 1,
            endRound: enrichedSpec.rounds,
            contextBrief: ctx.briefText,
            parentTask: rtDone,
            depth,
            allowFollowDispatch: true
          })
          .catch(() => {});
        return { task: rtDone, message: rtCard };
      }
    }

    // 3. 统一协作计划 <plan>（兼容旧 <dispatch>）：支持复用流式提前发车的 Mission
    const plan =
      earlyPlan ||
      (canEarlyDispatch ? protocol.parsePlan(result.text, prompt) : null);
    if (plan && plan.steps.length) {
      const commentary = protocol.stripProtocol(result.text) || '已拆解协作计划，正在并行调度执行。';
      const sent = store.updateMessage(storageId, run.message.id, {
        content: commentary,
        thinking: result.thinking ? String(result.thinking).slice(-6000) : undefined,
        ...segsField,
        status: 'running',
        model: result.model,
        toolCount: result.toolCount || 0,
        tokens
      });
      runtime.emitMessage(botId, sent, storageId);
      if (!earlyMissionPromise) {
        runtime.pushLog(run.task, `协作计划（${plan.steps.length} 步）：${plan.steps.map((s) => s.to).join('、')}`);
      }

      const results = earlyMissionPromise
        ? await earlyMissionPromise
        : await mission.runMission({
            leadBot: bot,
            storageId,
            plan,
            parentTask: run.task,
            depth,
            surface: mission.chatSurface(bot, storageId),
            parentSignal: run.controller.signal
          });

      const billingFailure = results.find((r) => r.billing);
      if (billingFailure) {
        const billingActor = billingFailure.name || bot.name || '';
        return run.fail(
          Object.assign(new Error(runtime.formatBillingMessage(billingActor)), {
            billing: true,
            billingActor
          })
        );
      }
      const summaryLine = results
        .map((r) => `${r.name}${r.pendingApproval ? '待批准' : r.ok ? '完成' : '失败'}`)
        .join('、');
      const done = run.finish(
        {
          content: commentary,
          thinking: result.thinking ? String(result.thinking).slice(-6000) : undefined,
          ...segsField,
          model: result.model,
          toolCount: result.toolCount || 0,
          tokens
        },
        {
          model: result.model,
          output: `${commentary}\n\n协作结果：${summaryLine}`,
          tokens
        }
      );

      if (mission.needsSynthesis(plan, results, 'chat')) {
        await mission.synthesize({
          leadBot: bot,
          storageId,
          goal: plan.goal || prompt,
          results,
          depth,
          surface: 'chat',
          parentTask: done.task,
          summaryMeta: {
            participants: Array.from(new Set(results.map((r) => r.name))),
            totalTurns: results.length
          },
          allowRepair: true,
          parentSignal: run.controller.signal
        });
      }
      return done;
    }

    // 4. 普通文本收尾
    const deliverable = protocol.parseDeliverable(result.text);
    const stripped = protocol.stripDeliverable(protocol.stripProtocol(result.text));
    const hasBlocks = /<(plan|dispatch|discuss)>/i.test(result.text || '');
    const finalContent =
      stripped ||
      (deliverable
        ? '已完成并产出交付物。'
        : hasBlocks
        ? '已达到自动协作的深度上限，未再继续派活。'
        : result.text || '已完成。');
    const gitDiff = gitCheckpoint ? git.getDiffSince(effectiveWorkdir, gitCheckpoint) : null;
    return run.finish(
      {
        content: finalContent,
        deliverable: deliverable || undefined,
        thinking: result.thinking ? String(result.thinking).slice(-4000) : undefined,
        ...segsField,
        model: result.model,
        toolCount: result.toolCount || 0,
        gitDiff: gitDiff || undefined,
        tokens
      },
      {
        model: result.model,
        output: finalContent,
        tokens
      }
    );
  } catch (e) {
    if (e && e.cancelled) return run.cancel();
    run.fail(e, {}, { model });
    throw e;
  }
}

async function runComputer({ botId, prompt, taskId = null, label = null, threadId = null }) {
  const bot = runtime.findBot(botId);
  let existingTask = taskId
    ? store.updateTask(taskId, { status: 'running', startedAt: runtime.nowIso(), runState: 'running' })
    : null;
  const storageId = runtime.threadStorageId(botId, threadId || (existingTask && existingTask.threadId));
  const rawThread = runtime.resolveThreadForBot(bot, storageId);
  const resolvedComputer = modelCatalog.resolveEffectiveModelAndEffort(bot, {
    thread: rawThread,
    provider: providers.getForBot(bot)
  });
  const scopedBot = {
    ...runtime.resolveScopedBot(bot, storageId),
    model: resolvedComputer.model,
    effort: resolvedComputer.effort
  };

  const run = runtime.openRun({
    botId,
    storageId,
    emitBotId: botId,
    existingTask,
    task: {
      botId,
      threadId: storageId,
      type: 'computer',
      prompt,
      label: label || '本机操作'
    },
    message: {
      kind: 'text',
      model: resolvedComputer.model || 'codex'
    }
  });

  const finishApprovalCards = (finalStatus) => {
    const cards = store.listMessages(storageId).filter((m) => m.taskId === run.task.id && m.kind === 'approval');
    for (const c of cards) {
      const updated = store.updateMessage(storageId, c.id, { status: finalStatus });
      if (updated) runtime.emitMessage(botId, updated, storageId);
    }
  };

  try {
    const preflight = runtime.preflightDeleteTask(run.task, prompt);
    if (preflight) {
      runtime.pushLog(
        run.task,
        `删除前二次校验：${preflight.existing.length} 个存在，${preflight.skipped.length} 个缺失已跳过`
      );
    }
    const memBlock = scopedBot.memory && scopedBot.memory.trim() ? `\n【适用长期记忆】\n${scopedBot.memory.trim()}\n` : '';
    const codexPrompt = [
      '你是 Codex，GrokBot Local 的执行 Bot，在用户的 Windows 电脑上直接动手。',
      prompts.codexCorePrompt(),
      memBlock,
      '用户消息：',
      prompt + runtime.deletePreflightNote(preflight)
    ]
      .filter(Boolean)
      .join('\n');
    const codexSettings = store.settings();
    const codexCwd =
      (scopedBot && scopedBot.workdir) ||
      codexSettings.globalWorkdir ||
      (codexSettings.codex && codexSettings.codex.workspace) ||
      (fs.existsSync('D:\\GrokBotLocal') ? 'D:\\GrokBotLocal' : undefined);

    const result = await invoke.invokeBot({
      bot: scopedBot,
      source: 'computer',
      taskId: run.task.id,
      task: run.task,
      prompt: codexPrompt,
      workdir: codexCwd,
      signal: run.controller.signal,
      timeoutMs: codexSettings.engineTimeoutMs,
      sinks: [{ storageId, messageId: run.message.id, emitBotId: botId }]
    });
    const usedComputerModel = result.model || resolvedComputer.model || 'codex';
    finishApprovalCards('done');
    const done = run.finish(
      { content: result.text, model: usedComputerModel },
      {
        output: result.text,
        model: usedComputerModel,
        resumable: false,
        approval: run.task.approval
          ? { ...run.task.approval, state: 'done', completedAt: runtime.nowIso(), updatedAt: runtime.nowIso() }
          : run.task.approval
      }
    );
    if (run.task.autoDispatch && bot.kind !== 'group' && bot.engine !== 'codex') {
      const cont = run.task.continuation;
      const contText =
        cont && Array.isArray(cont.steps) && cont.steps.length
          ? `\n\n【原计划待续跑步骤】原总目标：${cont.goal || '未注明'}\n${cont.steps.map((s) => `- [${s.id}] ${s.to}（${s.role || 'worker'}）：${s.task}`).join('\n')}\n请验收当前结果；若满足前置条件，直接输出 \`<plan>\` 续跑剩余步骤。`
          : '\n\n请验收：结果是否满足要求？如需继续下一步请输出 `<plan>`，否则用一两句话给结论。';
      try {
        await runChat({
          botId,
          threadId: storageId,
          prompt: `【已批准派活回报 · Codex 完成】\n${String(result.text || '（执行完成，无文本输出）').slice(0, 4000)}${contText}`,
          depth: (run.task.depth || 1) + 1,
          allowDispatch: true,
          allowDiscuss: false
        });
      } catch (approveSumErr) {
        const fallbackMsg = store.addMessage(storageId, {
          botId,
          threadId: storageId,
          role: 'bot',
          kind: 'text',
          status: 'done',
          content: `已批准子任务已执行完成，主 Bot 验收汇总异常（${approveSumErr?.message || '未知错误'}）：\n\n${String(result.text || '').slice(0, 2000)}`
        });
        runtime.emitNewMessage(botId, fallbackMsg, storageId);
      }
    }
    return done;
  } catch (e) {
    if (e && e.cancelled) {
      finishApprovalCards('cancelled');
      return run.cancel(
        {},
        {
          resumable: false,
          approval: run.task.approval
            ? { ...run.task.approval, state: 'cancelled', updatedAt: runtime.nowIso() }
            : run.task.approval
        }
      );
    }
    finishApprovalCards('error');
    run.fail(
      e,
      {},
      {
        resumable: false,
        approval: run.task.approval
          ? { ...run.task.approval, state: 'error', invalidReason: e.message, updatedAt: runtime.nowIso() }
          : run.task.approval
      }
    );
    throw e;
  }
}

async function compactConversation(botId, threadId = null) {
  const bot = runtime.findBot(botId);
  const storageId = runtime.threadStorageId(botId, threadId);
  const scopedBot = runtime.resolveScopedBot(bot, storageId);
  const list = store.listMessages(storageId).filter((m) => m.content && m.content.trim() && m.status !== 'running');
  if (list.length < 2) {
    const info = store.addMessage(storageId, {
      botId,
      threadId: storageId,
      role: 'bot',
      kind: 'text',
      status: 'done',
      content: '当前对话记录较少，无需压缩上下文。'
    });
    runtime.emitNewMessage(botId, info, storageId);
    return { compacted: false };
  }
  const recent = list.slice(-16);
  const highlights = recent
    .map((m) => {
      const who = m.role === 'user' ? '用户' : m.senderName || bot.name;
      return `- **${who}**：${String(m.content || '').replace(/\s+/g, ' ').slice(0, 110)}`;
    })
    .join('\n');
  const summaryText = `**上下文已压缩（共浓缩 ${list.length} 条记录，已重置当前标签页底层 Session）**\n\n最近关键脉络：\n${highlights}`;
  const updatedBot = store.resetBotSession(botId, storageId);
  const memBot = store.addMemoryItem(botId, {
    category: 'log',
    scope: 'project',
    workdir: scopedBot.workdir || null,
    threadId: storageId,
    text: `上下文压缩摘要（${new Date().toLocaleDateString('zh-CN')}）：共 ${list.length} 条对话，最近主题：${String(recent[recent.length - 1].content || '').replace(/\s+/g, ' ').slice(0, 80)}`
  });
  runtime.emit({ type: 'bot:update', bot: memBot || updatedBot });
  const card = store.addMessage(storageId, {
    botId,
    threadId: storageId,
    role: 'bot',
    kind: 'text',
    status: 'done',
    content: summaryText
  });
  runtime.emitNewMessage(botId, card, storageId);
  return { compacted: true, count: list.length };
}

module.exports = {
  appendMemory,
  parseFastLane,
  runChat,
  runComputer,
  compactConversation
};

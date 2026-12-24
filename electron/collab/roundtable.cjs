'use strict';

const fs = require('fs');
const crypto = require('crypto');
const store = require('../store.cjs');
const modelCatalog = require('../modelCatalog.cjs');
const providers = require('../providers.cjs');
const runtime = require('./runtime.cjs');
const protocol = require('./protocol.cjs');
const prompts = require('./prompts.cjs');
const invoke = require('./invoke.cjs');
const mission = require('./mission.cjs');

function resolveDiscussTargets(rawParticipants, mainBotId) {
  const allBots = store.listBots();
  const picked = [];
  const seen = new Set();
  const add = (b) => {
    if (!b || seen.has(b.id) || picked.length >= protocol.DISCUSS_LIMIT) return;
    seen.add(b.id);
    picked.push(b);
  };
  for (const token of rawParticipants || []) {
    const key = String(token || '').trim().toLowerCase();
    if (!key) continue;
    const byId = allBots.find((b) => b.id === token);
    if (byId && byId.id !== mainBotId) {
      add(byId);
      continue;
    }
    const byName = allBots.find((b) => b.id !== mainBotId && b.name.toLowerCase() === key);
    if (byName) {
      add(byName);
      continue;
    }
    const byEngine = allBots.find((b) => b.id !== mainBotId && (b.engine || 'claude').toLowerCase() === key);
    if (byEngine) {
      add(byEngine);
    }
  }
  if (!picked.length) {
    for (const b of allBots) {
      if (b.id !== mainBotId && !b.hidden) add(b);
    }
  }
  return picked;
}

function extractStanceAndEffort(text) {
  const s = String(text || '').trim();
  if (!s) return { stance: null, stanceLabel: '', effort: '' };
  let stance = null;
  let stanceLabel = '';
  const mStance = /【\s*立场\s*[：:]\s*(赞成|有条件赞成|反对)\s*】/.exec(s) || /(?:^|\n)\s*\*?\*?立场\s*[：:]\s*(赞成|有条件赞成|反对)/.exec(s);
  const rawStance = mStance ? mStance[1] : /^(有条件赞成|反对|赞成)/.exec(s.replace(/^[*#\s]+/, ''))?.[1] || '';
  if (rawStance === '有条件赞成') {
    stance = 'conditional';
    stanceLabel = '有条件赞成';
  } else if (rawStance === '反对') {
    stance = 'oppose';
    stanceLabel = '反对';
  } else if (rawStance === '赞成') {
    stance = 'approve';
    stanceLabel = '赞成';
  }
  const mEffort =
    /【\s*工作量\s*[：:]\s*([SML])\s*】/i.exec(s) ||
    /工作量(?:估计|评估)?\s*[：:]\s*\*?\*?([SML])\b/i.exec(s);
  const effort = mEffort ? mEffort[1].toUpperCase() : '';
  return { stance, stanceLabel, effort };
}

async function runSeatConsult({
  mainBot,
  mainStorageId = null,
  target,
  parentTask,
  spec,
  round,
  priorSeats,
  contextBrief,
  focusQuestion,
  depth,
  onSeatUpdate
}) {
  const name = target.name;
  const seat = prompts.seatProfile(target, spec.mode || 'review');
  const callerStorageId = runtime.threadStorageId(mainBot.id, mainStorageId);
  const run = runtime.openRun({
    botId: target.id,
    storageId: callerStorageId,
    emitBotId: mainBot.id,
    task: {
      botId: target.id,
      hostBotId: mainBot.id,
      threadId: callerStorageId,
      type: 'discuss',
      prompt: `${spec.topic}\n\n${spec.question}`,
      label: `圆桌 · ${name} · 第${round}轮`,
      parentId: parentTask ? parentTask.id : undefined,
      depth: depth + 1
    },
    message: null
  });
  onSeatUpdate({ taskId: run.task.id, status: 'running' });

  const isAg = target.engine === 'antigravity';
  const freshTarget = store.listBots().find((b) => b.id === target.id) || target;
  const callerBot = store.listBots().find((b) => b.id === mainBot.id) || mainBot;
  const callerThread = runtime.resolveThreadForBot(callerBot, callerStorageId);
  const resolvedSeat = modelCatalog.resolveEffectiveModelAndEffort(freshTarget, {
    group: callerBot.kind === 'group' ? callerBot : null,
    groupThread: callerBot.kind === 'group' ? callerThread : null,
    provider: providers.getForBot(freshTarget)
  });
  const scopedConsultConvId =
    isAg && callerThread && callerThread.consultSessions && typeof callerThread.consultSessions === 'object'
      ? callerThread.consultSessions[freshTarget.id] || null
      : null;
  const scopedTarget = {
    ...freshTarget,
    model: resolvedSeat.model,
    effort: resolvedSeat.effort,
    memory: store.getEffectiveMemoryText(freshTarget, spec.projectDir || '', freshTarget.id)
  };
  const prompt = prompts.consultPrompt({
    target: scopedTarget,
    spec,
    round,
    priorSeats,
    contextBrief,
    focusQuestion,
    reuseIsolation: isAg && Boolean(scopedConsultConvId)
  });
  const configuredTimeout = Number(store.settings().engineTimeoutMs) || 0;
  const timeoutMs = configuredTimeout > 0 ? configuredTimeout : (freshTarget.engine === 'codex' ? 180000 : 0);
  let model = resolvedSeat.model || (freshTarget.engine === 'codex' ? 'codex' : freshTarget.engine === 'claude' ? 'claude' : null);
  let partialContent = '';
  const workdir =
    spec.projectDir && fs.existsSync(spec.projectDir)
      ? spec.projectDir
      : fs.existsSync('D:\\GrokBotLocal')
      ? 'D:\\GrokBotLocal'
      : undefined;

  try {
    const out = await invoke.invokeBot({
      bot: scopedTarget,
      source: 'roundtable',
      taskId: run.task.id,
      task: run.task,
      systemPrompt:
        freshTarget.engine === 'claude'
          ? `你是「${freshTarget.name}」，岗位：${seat.roleTitle}。只输出精炼中文圆桌发言，不调用任何工具。`
          : '',
      prompt,
      followUp: prompt,
      title: `圆桌咨询 · ${freshTarget.name}`,
      workdir: freshTarget.engine === 'antigravity' ? (spec.projectDir || '') : workdir,
      allowTools: false,
      readOnly: true,
      sandbox: freshTarget.engine === 'codex' ? 'read-only' : undefined,
      conversationId: isAg ? (scopedConsultConvId || null) : undefined,
      claudeSessionId: freshTarget.engine === 'claude' ? null : undefined,
      noSessionPersistence: freshTarget.engine === 'claude',
      timeoutMs,
      hardTimeoutMs: timeoutMs,
      controller: run.controller,
      signal: run.controller.signal,
      onModelSwitch: (info) => {
        if (info && info.model) {
          model = info.model;
          onSeatUpdate({ model: info.model });
        }
      },
      onStream: (u) => {
        if (u.model) model = u.model;
        if (u.content) {
          partialContent = u.content;
          const parsed = extractStanceAndEffort(u.content || '');
          onSeatUpdate({
            content: u.content || '',
            model: u.model || model,
            ...parsed
          });
        }
      }
    });

    model = out.model || model;
    if (isAg && out.conversationId && out.conversationId !== scopedConsultConvId) {
      const freshCaller = store.listBots().find((b) => b.id === mainBot.id);
      const freshCallerThread = freshCaller ? runtime.resolveThreadForBot(freshCaller, callerStorageId) : null;
      const curSessions = (freshCallerThread && freshCallerThread.consultSessions) || {};
      const updatedBot = store.updateThreadSession(mainBot.id, callerStorageId, {
        consultSessions: { ...curSessions, [freshTarget.id]: out.conversationId }
      });
      if (updatedBot) runtime.emit({ type: 'bot:update', bot: updatedBot });
    }

    const finalContent = out.text || '（未给出具体意见）';
    const parsed = extractStanceAndEffort(finalContent);
    const done = run.finish(null, { output: finalContent, model });
    onSeatUpdate({
      content: finalContent,
      status: 'done',
      model,
      durationMs: done.durationMs,
      ...parsed
    });
    return { botId: freshTarget.id, name, role: seat.roleTitle, ok: true, opinion: finalContent, model, durationMs: done.durationMs };
  } catch (e) {
    const cancelled = Boolean(e && e.cancelled);
    if (!cancelled && e && e.timeout && partialContent && partialContent.trim().length >= 40) {
      const salvaged = `${partialContent.trim()}\n\n*（达到圆桌单轮时限，已保留生成观点）*`;
      const parsed = extractStanceAndEffort(salvaged);
      const done = run.finish(null, { output: salvaged, model });
      onSeatUpdate({
        content: salvaged,
        status: 'done',
        model,
        durationMs: done.durationMs,
        ...parsed
      });
      return { botId: freshTarget.id, name, role: seat.roleTitle, ok: true, opinion: partialContent.trim(), model, durationMs: done.durationMs };
    }
    const connectFail = !cancelled && invoke.isConnectFailure(e && e.message);
    const errText = cancelled ? '已停止。' : connectFail ? `引擎不可达，本轮缺席：${e.message}` : `分析失败：${e.message}`;
    const res = cancelled ? run.cancel() : run.fail(e);
    onSeatUpdate({
      content: errText,
      status: cancelled ? 'cancelled' : connectFail ? 'unavailable' : 'error',
      model,
      durationMs: res.durationMs
    });
    return {
      botId: freshTarget.id,
      name,
      role: seat.roleTitle,
      ok: false,
      unavailable: connectFail,
      error: e && e.message,
      opinion: errText,
      model,
      durationMs: res.durationMs
    };
  }
}

async function executeRoundtableFlow({
  mainBot,
  threadId = null,
  cardId,
  spec,
  targets,
  startRound,
  endRound,
  contextBrief,
  focusQuestion = '',
  parentTask = null,
  depth = 0,
  allowFollowDispatch = true
}) {
  const mainStorageId = runtime.threadStorageId(mainBot.id, threadId);
  const flowT0 = Date.now();
  const patchRoundtable = (mutator, opts = {}) => {
    const list = store.listMessages(mainStorageId);
    const cur = list.find((m) => m.id === cardId);
    if (!cur || !cur.roundtable) return null;
    const rt = JSON.parse(JSON.stringify(cur.roundtable));
    const extraMsgPatch = mutator(rt, cur) || {};
    const updated = store.updateMessage(
      mainStorageId,
      cardId,
      {
        roundtable: rt,
        ...extraMsgPatch
      },
      opts
    );
    if (updated) runtime.emitMessage(mainBot.id, updated, mainStorageId);
    return updated;
  };

  const probeResults = await Promise.all(
    targets.map(async (target) => ({ target, probe: await invoke.probeEngine(target) }))
  );
  const activeTargets = [];
  const absentSeats = [];
  for (const pr of probeResults) {
    if (pr.probe.ok) activeTargets.push(pr.target);
    else absentSeats.push({ target: pr.target, reason: pr.probe.reason || '引擎不可达' });
  }
  const absentNames = absentSeats.map((a) => a.target.name);
  const absentDescriptions = absentSeats.map((a) => `${a.target.name}（${a.reason}）`);

  for (let r = startRound; r <= endRound; r++) {
    patchRoundtable((rt) => {
      rt.currentRound = r;
      if (r > rt.totalRounds) rt.totalRounds = r;
      if (focusQuestion && r === startRound) {
        rt.focusNotes = rt.focusNotes || {};
        rt.focusNotes[String(r)] = focusQuestion;
      }
      for (const target of activeTargets) {
        const seat = prompts.seatProfile(target, spec.mode || 'review');
        if (!rt.seats.find((s) => s.round === r && s.botId === target.id)) {
          rt.seats.push({
            botId: target.id,
            name: target.name,
            role: seat.roleTitle,
            engine: target.engine || 'claude',
            color: target.color,
            blob: target.blob,
            round: r,
            status: 'running',
            content: ''
          });
        }
      }
      for (const abs of absentSeats) {
        const seat = prompts.seatProfile(abs.target, spec.mode || 'review');
        if (!rt.seats.find((s) => s.round === r && s.botId === abs.target.id)) {
          rt.seats.push({
            botId: abs.target.id,
            name: abs.target.name,
            role: seat.roleTitle,
            engine: abs.target.engine || 'claude',
            color: abs.target.color,
            blob: abs.target.blob,
            round: r,
            status: 'unavailable',
            content: `引擎不可达，本轮缺席：${abs.reason}`
          });
        }
      }
      return { status: 'running' };
    });

    if (!activeTargets.length) break;

    const curMsg = store.listMessages(mainStorageId).find((m) => m.id === cardId);
    const priorSeats =
      curMsg && curMsg.roundtable
        ? curMsg.roundtable.seats.filter((s) => s.round === r - 1 && s.status === 'done')
        : [];

    const roundResults = await Promise.all(
      activeTargets.map((target) =>
        runSeatConsult({
          mainBot,
          mainStorageId,
          target,
          parentTask,
          spec,
          round: r,
          priorSeats: priorSeats.filter((p) => p.botId !== target.id),
          contextBrief,
          focusQuestion: r === startRound ? focusQuestion : '',
          depth,
          onSeatUpdate: (seatPatch) => {
            patchRoundtable(
              (rt) => {
                const idx = rt.seats.findIndex((s) => s.round === r && s.botId === target.id);
                if (idx >= 0) rt.seats[idx] = { ...rt.seats[idx], ...seatPatch };
              },
              { persist: !!seatPatch.status }
            );
          }
        })
      )
    );

    for (const res of roundResults) {
      if (!res.ok && res.unavailable && !absentNames.includes(res.name)) {
        absentNames.push(res.name);
        absentDescriptions.push(`${res.name}（${res.error || '引擎不可达'}）`);
      }
    }
    if (roundResults.filter((x) => x.ok).length === 0) break;
  }

  patchRoundtable((rt) => {
    rt.verdict = { status: 'running', content: '' };
  });

  const latestMsg = store.listMessages(mainStorageId).find((m) => m.id === cardId);
  const transcript = latestMsg && latestMsg.roundtable ? prompts.formatRoundtableTranscript(latestMsg.roundtable) : '';

  const vRun = runtime.openRun({
    botId: mainBot.id,
    storageId: mainStorageId,
    emitBotId: mainBot.id,
    task: {
      botId: mainBot.id,
      threadId: mainStorageId,
      type: 'chat',
      prompt: `圆桌裁决 · ${spec.topic}`,
      label: `圆桌裁决 · ${spec.topic.slice(0, 22)}`,
      parentId: parentTask ? parentTask.id : undefined
    },
    message: null
  });

  try {
    const verdictPrompt = [
      '【圆桌会议完整纪要】',
      `议题：${spec.topic}`,
      `模式：${prompts.modeLabelText(spec.mode)}`,
      `核心问题：${spec.question}`,
      focusQuestion ? `追问焦点：${focusQuestion}` : '',
      contextBrief || '',
      absentDescriptions.length
        ? `缺席席位（引擎不可达，本轮未参与，严禁臆断其立场）：${absentDescriptions.join('、')}`
        : '',
      '',
      transcript,
      '',
      '请作为主 Bot 给出最终拍板裁决（直接输出结论正文，不要再输出 <discuss>）：',
      absentNames.length ? `0. **缺席声明**：正文第一行必须原样输出「缺席席位：${absentNames.join('、')}」，再进入裁决。` : '',
      '1. **最终裁决**：第一句话直接拍板走哪条路线。',
      '2. **席位观点取舍**：逐一点评参会成员——明确写出【采纳】、【部分采纳】或【不采纳】及一句硬核理由。',
      '3. **下一步动作**：若用户已授权直接落地则附带 <plan>（或 <dispatch>）；否则只需写清建议动作（或附 <choices>）。'
    ]
      .filter(Boolean)
      .join('\n');

    const freshMainRaw = runtime.findBot(mainBot.id);
    const freshMain = runtime.resolveScopedBot(freshMainRaw, mainStorageId);
    const verdictHost = freshMain.kind === 'group' ? (runtime.getGroupHost(freshMainRaw) || freshMainRaw) : freshMainRaw;
    const verdictThread = runtime.resolveThreadForBot(freshMainRaw, mainStorageId);
    const resolvedVerdict = modelCatalog.resolveEffectiveModelAndEffort(verdictHost, {
      group: freshMain.kind === 'group' ? freshMainRaw : null,
      groupThread: freshMain.kind === 'group' ? verdictThread : null,
      thread: freshMain.kind !== 'group' ? verdictThread : null,
      provider: providers.getForBot(verdictHost)
    });
    const verdictBot = {
      ...freshMain,
      engine: verdictHost.engine || 'claude',
      providerId: verdictHost.providerId ?? freshMain.providerId ?? null,
      model: resolvedVerdict.model,
      effort: resolvedVerdict.effort
    };

    const vRes = await invoke.invokeBot({
      bot: verdictBot,
      source: 'roundtable-verdict',
      taskId: vRun.task.id,
      task: vRun.task,
      systemPrompt: prompts.buildClaudeSystemPrompt(freshMain, { isDirectChat: freshMain.kind !== 'group', workdir: freshMain.workdir || '' }),
      prompt: verdictPrompt,
      timeoutMs: Number(store.settings().engineTimeoutMs) || 0,
      signal: vRun.controller.signal
    });
    if (vRes.sessionId && freshMain.kind !== 'group') {
      const updatedBot = store.updateThreadSession(freshMain.id, mainStorageId, { claudeSessionId: vRes.sessionId });
      runtime.emit({ type: 'bot:update', bot: updatedBot });
    }
    const vDone = vRun.finish(null, {
      output: protocol.stripProtocol(vRes.text) || '已完成圆桌评估。',
      model: vRes.model || verdictBot.engine,
      tokens: vRes.tokens
    });

    const rawVerdict = protocol.stripProtocol(vRes.text) || '已完成圆桌评估。';
    const cleanVerdict =
      absentNames.length && !rawVerdict.includes('缺席席位：')
        ? `缺席席位：${absentNames.join('、')}\n\n${rawVerdict}`
        : rawVerdict;
    const totalFlowDur = Date.now() - flowT0;

    patchRoundtable((rt, cur) => {
      rt.verdict = {
        status: 'done',
        content: cleanVerdict,
        model: vRes.model || verdictBot.engine,
        durationMs: vDone.durationMs,
        tokens: vRes.tokens
      };
      return {
        status: 'done',
        content: cleanVerdict,
        model: vRes.model || verdictBot.engine,
        durationMs: (cur.durationMs || 0) + totalFlowDur,
        tokens: (cur.tokens || 0) + (vRes.tokens || 0)
      };
    });

    const choices = protocol.parseChoices(vRes.text);
    if (choices) {
      const cMsg = store.addMessage(mainStorageId, {
        botId: mainBot.id,
        threadId: mainStorageId,
        role: 'bot',
        kind: 'choices',
        content: choices.question,
        choice: choices,
        status: 'done',
        model: vRes.model || verdictBot.engine
      });
      runtime.emitNewMessage(mainBot.id, cMsg, mainStorageId);
    } else if (allowFollowDispatch && store.settings().autoDispatch !== false) {
      const plan = protocol.parsePlan(vRes.text, spec.topic);
      if (plan && plan.steps.length) {
        const effSurface = freshMain.kind === 'group' ? mission.groupSurface(freshMain, mainStorageId) : mission.chatSurface(freshMain, mainStorageId);
        const results = await mission.runMission({
          leadBot: freshMain,
          storageId: mainStorageId,
          plan,
          parentTask: vDone.task,
          depth: depth + 1,
          surface: effSurface
        });
        if (mission.needsSynthesis(plan, results, freshMain.kind === 'group' ? 'group' : 'chat')) {
          await mission.synthesize({
            leadBot: verdictHost,
            storageId: mainStorageId,
            goal: plan.goal || spec.topic,
            results,
            depth: depth + 1,
            surface: freshMain.kind === 'group' ? 'group' : 'chat',
            parentTask: vDone.task,
            emitBotId: mainBot.id,
            allowRepair: false
          });
        }
      }
    }
  } catch (e) {
    const errText = e && e.cancelled ? '裁决已停止。' : `主 Bot 裁决失败：${(e && e.message) || String(e)}`;
    const res = e && e.cancelled ? vRun.cancel() : vRun.fail(e);
    patchRoundtable((rt) => {
      rt.verdict = { status: 'error', content: errText, durationMs: res.durationMs };
      return { status: 'done' };
    });
  }
}

async function startRoundtable({
  botId,
  threadId = null,
  question,
  topic,
  participantIds,
  rounds = 1,
  mode = 'review',
  skipUserMsg = false
}) {
  const rawMainBot = runtime.findBot(botId);
  if (rawMainBot.kind !== 'group') {
    throw new Error('圆桌讨论仅支持在群聊中发起，请先切换到群聊或点击「+ 拉群」');
  }
  const storageId = runtime.threadStorageId(botId, threadId);
  const mainBot = runtime.resolveScopedBot(rawMainBot, storageId);
  const cleanQuestion = String(question || topic || '').trim();
  if (!cleanQuestion) throw new Error('圆桌议题不能为空');
  const cleanTopic = String(topic || cleanQuestion.split(/[\r\n。！？?!]/)[0] || cleanQuestion)
    .trim()
    .slice(0, 48);
  const normMode = protocol.normalizeDiscussMode(mode);
  const normRounds = Math.max(1, Math.min(2, Number(rounds) || (normMode === 'debate' ? 2 : 1)));

  let userMsgId = null;
  if (!skipUserMsg) {
    const userMsg = store.addMessage(storageId, {
      botId,
      threadId: storageId,
      role: 'user',
      kind: 'text',
      content: `/discuss [${prompts.modeLabelText(normMode)} · ${normRounds}轮] ${cleanQuestion}`
    });
    runtime.emitNewMessage(botId, userMsg, storageId);
    userMsgId = userMsg.id;
  }

  const groupMembers = runtime.getGroupMembers(rawMainBot);
  const hostBot = runtime.getGroupHost(rawMainBot, groupMembers);
  const defaultIds =
    groupMembers.length >= 3 && hostBot
      ? groupMembers.filter((m) => m.id !== hostBot.id).map((m) => m.id)
      : groupMembers.map((m) => m.id);
  const targets = resolveDiscussTargets(
    Array.isArray(participantIds) && participantIds.length ? participantIds : defaultIds,
    botId
  );
  if (!targets.length) throw new Error('当前群聊没有找到可参会的成员 Bot');

  const spec = {
    topic: cleanTopic,
    question: cleanQuestion,
    context: '',
    projectDir: '',
    mode: normMode,
    participants: targets.map((t) => t.id),
    rounds: normRounds
  };
  const ctx = prompts.buildDiscussContextBrief({
    mainBot,
    threadId: storageId,
    spec,
    triggerText: cleanQuestion,
    excludeMsgId: userMsgId
  });
  spec.projectDir = ctx.meta.projectDir || '';

  const card = store.addMessage(storageId, {
    botId,
    threadId: storageId,
    role: 'bot',
    kind: 'roundtable',
    content: '',
    status: 'running',
    roundtable: {
      id: crypto.randomUUID(),
      version: store.ROUNDTABLE_SCHEMA_VERSION,
      topic: spec.topic,
      question: spec.question,
      context: '',
      mode: normMode,
      totalRounds: normRounds,
      currentRound: 1,
      intro: '',
      contextMeta: ctx.meta,
      participants: targets.map((tb) => ({
        botId: tb.id,
        name: tb.name,
        role: prompts.seatProfile(tb, normMode).roleTitle,
        color: tb.color,
        blob: tb.blob,
        engine: tb.engine || 'claude'
      })),
      seats: [],
      verdict: null
    }
  });
  runtime.emitNewMessage(botId, card, storageId);

  executeRoundtableFlow({
    mainBot,
    threadId: storageId,
    cardId: card.id,
    spec,
    targets,
    startRound: 1,
    endRound: normRounds,
    contextBrief: ctx.briefText,
    allowFollowDispatch: false
  }).catch(() => {});

  return { mode: 'roundtable', messageId: card.id };
}

async function addRoundtableRound({ botId, messageId, focus = '', threadId = null }) {
  const storageId = runtime.threadStorageId(botId, threadId);
  const mainBot = runtime.resolveScopedBot(runtime.findBot(botId), storageId);
  const msg = store.listMessages(storageId).find((m) => m.id === messageId);
  if (!msg || !msg.roundtable) throw new Error('找不到对应的圆桌会议记录');
  const rt = msg.roundtable;
  if (msg.status === 'running') throw new Error('当前圆桌仍在发言中');
  const nextRound = (Number(rt.totalRounds) || 1) + 1;
  if (nextRound > protocol.DISCUSS_ROUNDS) throw new Error(`单场圆桌最多进行 ${protocol.DISCUSS_ROUNDS} 轮`);

  const targets = resolveDiscussTargets(
    (rt.participants || []).map((p) => p.botId || p.name),
    botId
  );
  if (!targets.length) throw new Error('找不到参会 Bot');

  const spec = {
    topic: rt.topic,
    question: rt.question,
    context: rt.context || '',
    projectDir: rt.contextMeta?.projectDir || '',
    mode: 'debate',
    participants: targets.map((t) => t.id),
    rounds: nextRound
  };
  const ctx = prompts.buildDiscussContextBrief({
    mainBot,
    threadId: storageId,
    spec,
    triggerText: `${rt.question}\n${focus || ''}`,
    excludeMsgId: messageId
  });
  spec.projectDir = spec.projectDir || ctx.meta.projectDir || '';

  executeRoundtableFlow({
    mainBot,
    threadId: storageId,
    cardId: messageId,
    spec,
    targets,
    startRound: nextRound,
    endRound: nextRound,
    contextBrief: ctx.briefText,
    focusQuestion: String(focus || '').trim(),
    allowFollowDispatch: false
  }).catch(() => {});

  return { nextRound };
}

async function adoptRoundtableProposal({ botId, messageId, targetName = '', round = 0, threadId = null }) {
  const rawBot = runtime.findBot(botId);
  const storageId = runtime.threadStorageId(botId, threadId);
  const scopedBot = runtime.resolveScopedBot(rawBot, storageId);
  const msg = store.listMessages(storageId).find((m) => m.id === messageId);
  if (!msg || !msg.roundtable) throw new Error('找不到对应的圆桌会议记录');
  const rt = msg.roundtable;

  let directive = '';
  if (targetName) {
    const seat =
      [...(rt.seats || [])]
        .reverse()
        .find((s) => s.name === targetName && (!round || s.round === round)) || null;
    const excerpt = seat ? seat.content : '';
    const userNote = store.addMessage(storageId, {
      botId,
      threadId: storageId,
      role: 'user',
      kind: 'text',
      content: `按圆桌中「${targetName}」${round ? `第 ${round} 轮` : ''}的方案直接派活落地。`
    });
    runtime.emitNewMessage(botId, userNote, storageId);
    directive = [
      `用户决定直接采纳圆桌会议「${rt.topic}」中【${targetName}】的方案并立即落地执行。`,
      `议题问题：${rt.question}`,
      `被采纳方案原文：\n${excerpt}`,
      '',
      '请立即将该方案拆解为自包含、可执行的 <plan> 任务块派给对应执行 Bot 动手落地，写清具体文件路径与验收标准，不要再次发起 <discuss>。'
    ].join('\n');
  } else {
    const verdictText = rt.verdict?.content || '';
    const userNote = store.addMessage(storageId, {
      botId,
      threadId: storageId,
      role: 'user',
      kind: 'text',
      content: `同意圆桌「${rt.topic}」的主裁决结论，请直接派活落地。`
    });
    runtime.emitNewMessage(botId, userNote, storageId);
    directive = [
      `用户已拍板同意你在圆桌会议「${rt.topic}」中的裁决结论，要求立即派活执行。`,
      `议题问题：${rt.question}`,
      `已确认的裁决结论：\n${verdictText}`,
      '',
      '请直接输出 <plan> 任务块交给对应执行 Bot 落地，写清具体文件路径与验收标准，不要再次发起 <discuss>。'
    ].join('\n');
  }

  if (rawBot.kind === 'group') {
    const group = require('./group.cjs');
    group.runGroupChat({ group: scopedBot, prompt: directive, forceHost: true, threadId: storageId }).catch(() => {});
  } else {
    const chat = require('./chat.cjs');
    chat.runChat({ botId, threadId: storageId, prompt: directive, depth: 0, allowDiscuss: false, allowDispatch: true }).catch(() => {});
  }
  return { ok: true };
}

module.exports = {
  resolveDiscussTargets,
  extractStanceAndEffort,
  runSeatConsult,
  executeRoundtableFlow,
  startRoundtable,
  addRoundtableRound,
  adoptRoundtableProposal
};

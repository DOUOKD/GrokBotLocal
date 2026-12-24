'use strict';

const store = require('../store.cjs');
const git = require('../git.cjs');
const modelCatalog = require('../modelCatalog.cjs');
const providers = require('../providers.cjs');
const runtime = require('./runtime.cjs');
const protocol = require('./protocol.cjs');
const prompts = require('./prompts.cjs');
const invoke = require('./invoke.cjs');
const mission = require('./mission.cjs');

const MAX_GROUP_HOPS = 3;

async function runMemberTurn({
  group,
  member,
  members,
  prompt,
  replyTo = null,
  fromBot = null,
  hop = 0,
  turnCollector = null,
  threadId = null,
  isHost = false,
  heavyIndependent = false
}) {
  const storageId = runtime.threadStorageId(group.id, threadId);
  const scopedGroup = runtime.resolveScopedBot(group, storageId);
  const canHandoff = hop < MAX_GROUP_HOPS - 1;
  const settings = store.settings();
  const autonomyMode = settings.autonomyMode || 'safe';

  const destructive = runtime.isDestructiveTask(prompt) || runtime.isRiskyTask(prompt);
  if (destructive) {
    const preview = runtime.inspectDeleteTargets(prompt);
    if (preview && preview.blocked.length) {
      const blockedMsg = store.addMessage(storageId, {
        botId: group.id,
        threadId: storageId,
        role: 'bot',
        kind: 'text',
        status: 'error',
        senderBotId: member.id,
        senderName: member.name,
        senderRole: member.role || member.engine || '',
        senderColor: member.color,
        senderBlob: member.blob,
        content: `已硬性拦截：目标路径未命中删除白名单或命中系统保护禁区（${preview.blocked.join('、')}）。`
      });
      runtime.emitNewMessage(group.id, blockedMsg, storageId);
      return { ok: false, blocked: true };
    }
  }
  if (member.engine === 'codex' && autonomyMode === 'plan') {
    const planMsg = store.addMessage(storageId, {
      botId: group.id,
      threadId: storageId,
      role: 'bot',
      kind: 'text',
      status: 'done',
      senderBotId: member.id,
      senderName: member.name,
      senderRole: member.role || member.engine || '',
      senderColor: member.color,
      senderBlob: member.blob,
      content: '当前为「只读/规划模式」，Codex 不会在群内执行本机命令。请切换至「安全自动」或「全自动」后再 @Codex 执行。'
    });
    runtime.emitNewMessage(group.id, planMsg, storageId);
    return { ok: true, skipped: true };
  }

  const run = runtime.openRun({
    botId: member.id,
    storageId,
    emitBotId: group.id,
    task: {
      botId: member.id,
      hostBotId: group.id,
      threadId: storageId,
      type: 'chat',
      prompt,
      label: `群聊 · ${member.name}`
    },
    message: {
      kind: 'text',
      senderBotId: member.id,
      senderName: member.name,
      senderRole: member.role || member.engine || '',
      senderColor: member.color,
      senderBlob: member.blob,
      replyTo: replyTo || undefined
    }
  });

  const effectiveWorkdir = scopedGroup.workdir || member.workdir || settings.globalWorkdir || '';
  const gitCheckpoint = effectiveWorkdir && autonomyMode !== 'plan' ? git.createCheckpoint(effectiveWorkdir) : null;
  const planPrefix =
    autonomyMode === 'plan'
      ? '【当前为只读/规划模式】严禁修改任何文件或执行破坏命令，只输出方案分析。\n\n'
      : '';
  const promptOpts = { group: scopedGroup, member, members, prompt, replyTo, fromBot, canHandoff, isHost, threadId: storageId };
  const fullPrompt = planPrefix + (heavyIndependent ? prompts.buildGroupHeavyPrompt(promptOpts) : prompts.buildGroupMemberPrompt(promptOpts));

  const memberScopedMem = store.getEffectiveMemoryText(member, effectiveWorkdir, storageId);
  const rawGroupBot = store.listBots().find((b) => b.id === group.id) || group;
  const rawGroupThread = runtime.resolveThreadForBot(rawGroupBot, storageId);
  const resolvedMember = modelCatalog.resolveEffectiveModelAndEffort(member, {
    group: rawGroupBot,
    groupThread: rawGroupThread,
    provider: providers.getForBot(member)
  });
  const effectiveBot = {
    ...member,
    model: resolvedMember.model,
    effort: resolvedMember.effort,
    workdir: effectiveWorkdir || null,
    memory: memberScopedMem,
    claudeSessionId: null,
    threadId: storageId
  };
  const groupSessions = (scopedGroup.groupSessions && typeof scopedGroup.groupSessions === 'object') ? scopedGroup.groupSessions : {};
  const reusedConvId = member.engine === 'antigravity' ? (groupSessions[member.id] || null) : null;

  try {
    const out = await invoke.invokeBot({
      bot: effectiveBot,
      source: 'group',
      taskId: run.task.id,
      task: run.task,
      systemPrompt: member.engine === 'claude' ? prompts.buildClaudeSystemPrompt(effectiveBot, { isDirectChat: false }) : '',
      prompt: fullPrompt,
      followUp: prompt,
      title: `${group.name} · ${member.name}`,
      workdir: effectiveWorkdir || '',
      allowTools: true,
      readOnly: autonomyMode === 'plan',
      timeoutMs: Number(settings.engineTimeoutMs) || 0,
      signal: run.controller.signal,
      sinks: [{ storageId, messageId: run.message.id, emitBotId: group.id }],
      conversationId: member.engine === 'antigravity' ? reusedConvId : undefined,
      claudeSessionId: member.engine === 'claude' ? null : undefined,
      noSessionPersistence: member.engine === 'claude'
    });

    if (member.engine === 'antigravity' && out.conversationId && out.conversationId !== reusedConvId) {
      const freshGrp = store.listBots().find((b) => b.id === group.id) || scopedGroup;
      const freshThread = runtime.resolveThreadForBot(freshGrp, storageId);
      const curSessions = (freshThread && freshThread.groupSessions) || freshGrp.groupSessions || {};
      store.updateThreadSession(group.id, storageId, { groupSessions: { ...curSessions, [member.id]: out.conversationId } });
    }

    const rawText = out.text || '';
    const hostPlan = isHost && hop < MAX_GROUP_HOPS ? protocol.parsePlan(rawText, prompt) : null;
    const handoffs = !hostPlan && canHandoff ? protocol.parseHandoffs(rawText) : [];
    const groupChoices = !hostPlan && handoffs.length === 0 ? protocol.parseChoices(rawText) : null;
    const groupDeliverable = protocol.parseDeliverable(rawText);
    const displayText =
      protocol.stripDeliverable(protocol.stripProtocol(rawText)) ||
      (groupDeliverable ? '已完成并产出交付物。' : '（无输出）');
    const choiceProse = groupChoices ? protocol.stripChoices(displayText) : '';
    const finalDisplay = groupChoices ? choiceProse || groupChoices.question : displayText;
    const gitDiff = gitCheckpoint ? git.getDiffSince(effectiveWorkdir, gitCheckpoint) : null;

    const done = run.finish(
      {
        ...(groupChoices ? { kind: 'choices', choice: groupChoices } : {}),
        content: finalDisplay,
        deliverable: groupDeliverable || undefined,
        thinking: out.thinking ? String(out.thinking).slice(-4000) : undefined,
        model: out.model || member.engine,
        tokens: out.tokens,
        trace: out.trace && out.trace.length ? out.trace : undefined,
        gitDiff: gitDiff || undefined
      },
      {
        output: groupChoices ? (choiceProse ? `${choiceProse}\n\n${groupChoices.question}` : groupChoices.question) : displayText,
        model: out.model || member.engine,
        tokens: out.tokens
      }
    );

    if (Array.isArray(turnCollector)) {
      turnCollector.push({
        botId: member.id,
        name: member.name,
        engine: member.engine,
        role: member.role || member.engine || '',
        ok: true,
        status: 'done',
        summary: finalDisplay.slice(0, 200),
        output: finalDisplay,
        thinking: out.thinking ? String(out.thinking).slice(-800) : ''
      });
    }

    // 主持人输出 <plan> 或成员输出 <handoff>：统一转成并行 Mission 在 groupSurface 上执行
    const nextPlan = hostPlan || (handoffs.length ? protocol.planFromHandoffs(handoffs) : null);
    if (nextPlan && nextPlan.steps.length) {
      const mResults = await mission.runMission({
        leadBot: group,
        storageId,
        plan: { ...nextPlan, goal: nextPlan.goal || prompt },
        parentTask: done.task,
        depth: hop + 1,
        surface: mission.groupSurface(group, storageId, {
          messageId: run.message.id,
          author: member.name,
          snippet: finalDisplay.replace(/\s+/g, ' ').slice(0, 90)
        }),
        visitedHandoffs: new Set([member.id])
      });
      if (Array.isArray(turnCollector)) {
        for (const mr of mResults) {
          turnCollector.push(mr);
        }
      }
    }

    return { ok: true, messageId: run.message.id, text: displayText };
  } catch (e) {
    const cancelled = Boolean(e && e.cancelled);
    if (Array.isArray(turnCollector)) {
      turnCollector.push({
        botId: member.id,
        name: member.name,
        engine: member.engine,
        role: member.role || member.engine || '',
        ok: false,
        status: cancelled ? 'cancelled' : 'blocked',
        summary: cancelled ? '已停止。' : (e && e.message) || '执行失败',
        output: cancelled ? '已停止。' : (e && e.message) || '执行失败',
        thinking: ''
      });
    }
    if (cancelled) {
      run.cancel();
      return { ok: false, cancelled: true };
    }
    run.fail(e);
    return { ok: false, error: (e && e.message) || '执行失败' };
  }
}

async function runGroupChat({ group, prompt, replyTo = null, forceHost = false, threadId = null }) {
  const storageId = runtime.threadStorageId(group.id, threadId);
  const scopedGroup = runtime.resolveScopedBot(group, storageId);
  const members = runtime.getGroupMembers(group);
  if (!members.length) {
    const errMsg = store.addMessage(storageId, {
      botId: group.id,
      threadId: storageId,
      role: 'bot',
      kind: 'text',
      status: 'error',
      content: '当前群聊没有可用成员，请点击顶栏「管理成员」添加至少 2 个 Bot。'
    });
    runtime.emitNewMessage(group.id, errMsg, storageId);
    return { mode: 'group-empty' };
  }

  const slashDiscuss = /^\/discuss\s+([\s\S]+)/i.exec(prompt);
  if (slashDiscuss) {
    const roundtable = require('./roundtable.cjs');
    return roundtable.startRoundtable({
      botId: group.id,
      threadId: storageId,
      question: slashDiscuss[1].trim(),
      participantIds: members.map((m) => m.id),
      rounds: 1,
      mode: 'review',
      skipUserMsg: true
    });
  }

  const host = runtime.getGroupHost(group, members);
  const turns = [];
  const wantsAll = !forceHost && /(?:^|\s)(?:@全体|@all|\/all)(?=\s|，|。|$)/i.test(prompt);

  if (wantsAll) {
    const cleanPrompt = prompt.replace(/(?:@全体|@all|\/all)\s*/gi, '').trim() || prompt;
    const allMode = store.settings().groupAllMode || 'parallel';
    if (allMode === 'serial') {
      const orderedMembers = [
        ...members.filter((m) => m.id === host?.id),
        ...members.filter((m) => m.id !== host?.id)
      ];
      for (const member of orderedMembers) {
        await runMemberTurn({
          group: scopedGroup,
          member,
          members,
          prompt: cleanPrompt,
          replyTo,
          hop: MAX_GROUP_HOPS,
          turnCollector: turns,
          threadId: storageId
        });
      }
    } else {
      // Grok Heavy 模式：所有成员并行独立作答（互不可见），然后由主持人统一交叉对比汇总
      await Promise.all(
        members.map((member) =>
          runMemberTurn({
            group: scopedGroup,
            member,
            members,
            prompt: cleanPrompt,
            replyTo,
            hop: MAX_GROUP_HOPS,
            turnCollector: turns,
            threadId: storageId,
            heavyIndependent: true
          })
        )
      );
    }

    if (host && mission.needsSynthesis(null, turns, 'group')) {
      const hasAnyIssue = turns.some((t) => !t.ok || t.status === 'partial' || t.status === 'blocked');
      await mission.synthesize({
        leadBot: host,
        storageId,
        goal: cleanPrompt,
        results: turns,
        depth: 0,
        surface: 'group',
        emitBotId: group.id,
        summaryMeta: {
          participants: Array.from(new Set(turns.map((t) => t.name))),
          totalTurns: turns.length
        },
        allowRepair: hasAnyIssue
      });
    }
    return { mode: 'group-all' };
  }

  const mentioned = forceHost ? [] : prompts.findMentionedMembers(prompt, members);
  if (mentioned.length > 0) {
    await Promise.all(
      mentioned.map((member) =>
        runMemberTurn({
          group: scopedGroup,
          member,
          members,
          prompt,
          replyTo,
          hop: 0,
          turnCollector: turns,
          threadId: storageId
        })
      )
    );
    if (host && mission.needsSynthesis(null, turns, 'group')) {
      await mission.synthesize({
        leadBot: host,
        storageId,
        goal: prompt,
        results: turns,
        depth: 0,
        surface: 'group',
        emitBotId: group.id,
        summaryMeta: {
          participants: Array.from(new Set(turns.map((t) => t.name))),
          totalTurns: turns.length
        },
        allowRepair: true
      });
    }
    return { mode: 'group-mention' };
  }

  await runMemberTurn({
    group: scopedGroup,
    member: host,
    members,
    prompt,
    replyTo,
    hop: 0,
    turnCollector: turns,
    threadId: storageId,
    isHost: true
  });
  if (host && mission.needsSynthesis(null, turns, 'group')) {
    await mission.synthesize({
      leadBot: host,
      storageId,
      goal: prompt,
      results: turns,
      depth: 0,
      surface: 'group',
      emitBotId: group.id,
      summaryMeta: {
        participants: Array.from(new Set(turns.map((t) => t.name))),
        totalTurns: turns.length
      },
      allowRepair: true
    });
  }
  return { mode: 'group-host' };
}

module.exports = {
  MAX_GROUP_HOPS,
  runMemberTurn,
  runGroupChat
};

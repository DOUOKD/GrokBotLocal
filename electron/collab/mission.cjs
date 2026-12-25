'use strict';

const fs = require('fs');
const crypto = require('crypto');
const store = require('../store.cjs');
const antigravity = require('../engines/antigravity.cjs');
const blackboard = require('../blackboard.cjs');
const modelCatalog = require('../modelCatalog.cjs');
const providers = require('../providers.cjs');
const runtime = require('./runtime.cjs');
const protocol = require('./protocol.cjs');
const prompts = require('./prompts.cjs');
const invoke = require('./invoke.cjs');
const dag = require('./dag.cjs');

const inFlightAgDispatchThreads = new Set();

function resolveTarget(targetKey, leadBot = null) {
  const q = String(targetKey || '').trim();
  if (!q) return null;
  const low = q.toLowerCase();
  const bots = store.listBots().filter((b) => b.kind !== 'group');
  const match =
    bots.find((b) => b.id === q) ||
    bots.find((b) => String(b.engine || '').toLowerCase() === low) ||
    bots.find((b) => String(b.name || '').toLowerCase() === low) ||
    bots.find((b) => String(b.name || '').toLowerCase().includes(low)) ||
    null;
  if (match && leadBot && match.id === leadBot.id && bots.length > 1) {
    // 若显式按 id/名称匹配自己仍然返回，避免误改
    return match;
  }
  return match;
}

function listScopedDispatchHistory(targetId, mainStorageId) {
  if (!targetId || !mainStorageId) return [];
  return store
    .listMessages(targetId)
    .filter((m) => m && m.kind === 'text' && m.content && m.dispatchSourceThreadId === mainStorageId);
}

function createDispatchMirror(mainBot, target, d, childTaskId, mainStorageId = null) {
  const fromName = (mainBot && mainBot.name) || '主 Bot';
  const sourceThreadId = mainStorageId || (mainBot && (mainBot.activeThreadId || mainBot.id)) || null;
  const mirrorReq = store.addMessage(target.id, {
    role: 'user',
    kind: 'text',
    content: d.task,
    dispatchSourceThreadId: sourceThreadId,
    replyTo: {
      author: fromName,
      snippet: d.why ? `来自 @${fromName} 的派活 · ${d.why}` : `来自 @${fromName} 的派活`
    }
  });
  runtime.emit({ type: 'message:new', botId: target.id, message: mirrorReq });
  const mirrorReply = store.addMessage(target.id, {
    role: 'bot',
    kind: 'text',
    content: '',
    taskId: childTaskId,
    status: 'running',
    dispatchSourceThreadId: sourceThreadId,
    model: (target && target.model) || (d.to === 'codex' ? 'codex' : null),
    replyTo: {
      messageId: mirrorReq.id,
      author: fromName,
      snippet: String(d.task || '').replace(/\s+/g, ' ').slice(0, 72)
    }
  });
  runtime.emit({ type: 'message:new', botId: target.id, message: mirrorReply });
  return { mirrorReq, mirrorReply };
}

function buildDispatchMeta(mainBot, target, d, childTaskId, extra = {}) {
  return {
    to: d.to,
    name: target.name || (d.to === 'codex' ? 'Codex' : d.to),
    task: d.task,
    why: d.why || '',
    handoffFrom: d.handoffFrom || '',
    childTaskId,
    targetBotId: target.id,
    targetColor: target.color,
    targetBlob: target.blob,
    targetRole: target.role || target.engine || '',
    fromBotId: mainBot && mainBot.id,
    fromName: (mainBot && mainBot.name) || 'Claude',
    fromColor: (mainBot && mainBot.color) || '#00b3a4',
    fromBlob: mainBot && typeof mainBot.blob === 'number' ? mainBot.blob : 0,
    ...(d.role ? { role: d.role } : {}),
    ...(d.id != null ? { stepId: d.id } : {}),
    ...(extra.attempt ? { attempt: extra.attempt } : {}),
    ...(extra.rerouteFrom ? { rerouteFrom: extra.rerouteFrom } : {}),
    ...(extra.resultStatus ? { resultStatus: extra.resultStatus } : {})
  };
}

/**
 * 确定性改派（不走 LLM）：
 * 执行类：codex → claude → custom
 * 调研类（antigravity / advisor / scout）：antigravity → claude → custom
 * 其他：任选一个非原 Bot、非 group、非 hidden 的可用 Bot
 */
async function pickReroute(step, failedBot) {
  const bots = store.listBots().filter((b) => b.kind !== 'group' && !b.hidden && (!failedBot || b.id !== failedBot.id));
  if (!bots.length) return null;

  const eng = String((failedBot && failedBot.engine) || '').toLowerCase();
  const role = String((step && step.role) || '').toLowerCase();
  const isResearch = eng === 'antigravity' || role === 'advisor' || role === 'scout';
  const isExec = eng === 'codex' || role === 'builder' || role === 'tester';

  const order = [];
  const pushUnique = (b) => {
    if (b && !order.some((x) => x.id === b.id)) order.push(b);
  };

  if (isExec) {
    bots.filter((b) => b.engine === 'claude').forEach(pushUnique);
    bots.filter((b) => String(b.engine || '').startsWith('custom:')).forEach(pushUnique);
  } else if (isResearch) {
    bots.filter((b) => b.engine === 'antigravity').forEach(pushUnique);
    bots.filter((b) => b.engine === 'claude').forEach(pushUnique);
    bots.filter((b) => String(b.engine || '').startsWith('custom:')).forEach(pushUnique);
  }
  bots.forEach(pushUnique);

  for (const cand of order) {
    const probe = await invoke.probeEngine(cand);
    if (probe && probe.ok) return cand;
  }
  return null;
}

/**
 * 单聊派活表面：维持 dispatch 卡片 + 目标 Bot 镜像消息 + 项目级 session 复用语义。
 */
function chatSurface(leadBot, storageId) {
  const mainStorageId = runtime.threadStorageId(leadBot.id, storageId);
  const mainScoped = runtime.resolveScopedBot(leadBot, mainStorageId);
  const mainWorkdir = mainScoped.workdir || store.settings().globalWorkdir || '';

  return {
    name: 'chat',
    openStep({ step, target, attempt, rerouteFrom, parentTask, depth }) {
      const targetName = target.name || step.to;
      const run = runtime.openRun({
        botId: target.id,
        storageId: mainStorageId,
        emitBotId: leadBot.id,
        task: {
          botId: target.id,
          hostBotId: leadBot.id,
          threadId: mainStorageId,
          type: 'dispatch',
          prompt: step.task,
          label: attempt > 1 ? `改派 · ${targetName}` : `自动派活 · ${targetName}`,
          parentId: parentTask ? parentTask.id : undefined,
          autoDispatch: true,
          depth: (depth || 0) + 1,
          destructive: false
        },
        message: {
          kind: 'dispatch',
          liveLine: attempt > 1 && rerouteFrom ? `已改派 ${targetName} 重试（原 ${rerouteFrom}）…` : '已派发，正在启动执行…',
          trace: [attempt > 1 && rerouteFrom ? `已改派 ${targetName} 重试（原 ${rerouteFrom}）…` : '已派发，正在启动执行…'],
          dispatch: buildDispatchMeta(leadBot, target, step, undefined, { attempt, rerouteFrom })
        }
      });
      // 回填 childTaskId
      if (run.message) {
        const updated = store.updateMessage(mainStorageId, run.message.id, {
          dispatch: buildDispatchMeta(leadBot, target, step, run.task.id, { attempt, rerouteFrom })
        });
        if (updated) runtime.emitMessage(leadBot.id, updated, mainStorageId);
      }
      const { mirrorReply } = createDispatchMirror(leadBot, target, step, run.task.id, mainStorageId);
      const sinks = [
        { storageId: mainStorageId, messageId: run.message.id, emitBotId: leadBot.id },
        { storageId: target.id, messageId: mirrorReply.id, emitBotId: target.id }
      ];
      runtime.pushLog(run.task, `由主 Bot 自动派活：${step.task.slice(0, 80)}`);

      // 计算目标执行 Bot（保持与 v3.2.8 完全一致的会话复用和模型解析）
      const mainThread = runtime.resolveThreadForBot(leadBot, mainStorageId);
      const dispatchSlot =
        mainThread && mainThread.dispatchSessions && typeof mainThread.dispatchSessions === 'object'
          ? mainThread.dispatchSessions[target.id] || {}
          : {};
      const scopedHistory = listScopedDispatchHistory(target.id, mainStorageId);
      const freshProject = Boolean(!dispatchSlot.claudeSessionId && !dispatchSlot.conversationId && scopedHistory.length === 0);
      const dispatchModel = modelCatalog.resolveEffectiveModelAndEffort(target, {
        provider: providers.getForBot(target)
      });
      const effectiveTarget = {
        ...target,
        model: dispatchModel.model,
        effort: dispatchModel.effort,
        workdir: mainWorkdir || target.workdir || null,
        claudeSessionId: dispatchSlot.claudeSessionId || null,
        conversationId: dispatchSlot.conversationId || null,
        memory: store.getEffectiveMemoryText(target, mainWorkdir || target.workdir || '', target.id)
      };

      const isAg = target.engine === 'antigravity';
      const dispatchKey = `${leadBot.id}:${mainStorageId}`;
      let canClaimPrimary = false;
      let reusableConvId = null;
      if (isAg) {
        canClaimPrimary = Boolean(!inFlightAgDispatchThreads.has(dispatchKey));
        if (canClaimPrimary) inFlightAgDispatchThreads.add(dispatchKey);
        reusableConvId =
          canClaimPrimary &&
          mainThread &&
          mainThread.agDispatchConversationId &&
          antigravity.conversationExists(mainThread.agDispatchConversationId)
            ? mainThread.agDispatchConversationId
            : null;
      }

      const workdir =
        mainWorkdir ||
        target.workdir ||
        store.settings().globalWorkdir ||
        ((store.settings().codex && store.settings().codex.workspace) || '') ||
        (fs.existsSync('D:\\GrokBotLocal') ? 'D:\\GrokBotLocal' : undefined);

      return {
        run,
        target,
        effectiveTarget,
        mirrorReply,
        sinks,
        workdir,
        freshProject,
        scopedHistory,
        canClaimPrimary,
        dispatchKey,
        reusableConvId,
        mainStorageId,
        releaseClaim() {
          if (canClaimPrimary) inFlightAgDispatchThreads.delete(dispatchKey);
        },
        persistSession(res) {
          if (!res) return;
          if (isAg && res.conversationId) {
            const freshMain = store.listBots().find((b) => b.id === leadBot.id);
            const freshThread = freshMain ? runtime.resolveThreadForBot(freshMain, mainStorageId) : null;
            if (freshThread) {
              if (canClaimPrimary && (!freshThread.agDispatchConversationId || !antigravity.conversationExists(freshThread.agDispatchConversationId))) {
                store.updateThreadSession(leadBot.id, mainStorageId, { agDispatchConversationId: res.conversationId });
              } else if (res.conversationId !== freshThread.agDispatchConversationId) {
                const curChildren = Array.isArray(freshThread.agChildConversationIds) ? freshThread.agChildConversationIds : [];
                if (!curChildren.includes(res.conversationId)) {
                  store.updateThreadSession(leadBot.id, mainStorageId, {
                    agChildConversationIds: [...curChildren, res.conversationId]
                  });
                }
              }
            }
          }
          if (target.engine === 'claude' && res.sessionId) {
            const freshMain = store.listBots().find((b) => b.id === leadBot.id);
            const freshThread = freshMain ? runtime.resolveThreadForBot(freshMain, mainStorageId) : null;
            const curMap = (freshThread && freshThread.dispatchSessions) || {};
            const nextMap = { ...curMap, [target.id]: { ...(curMap[target.id] || {}), claudeSessionId: res.sessionId } };
            store.updateThreadSession(leadBot.id, mainStorageId, { dispatchSessions: nextMap });
          }
        },
        buildEnginePrompt(brief, preflight) {
          if (target.engine === 'codex') {
            const recentCodex = freshProject
              ? ''
              : scopedHistory
                  .slice(-4)
                  .map((m) => `${m.role === 'user' ? '派活方' : target.name}：${String(m.content).slice(0, 300)}`)
                  .join('\n');
            return [
              '你是 Codex，在本机 Windows 上一次性非交互执行任务。没有人和你实时对话，你必须自己查清、自己决策、自己收尾。',
              prompts.codexCorePrompt(),
              recentCodex ? `【近期上下文】\n${recentCodex}` : '',
              '任务：',
              brief + runtime.deletePreflightNote(preflight)
            ]
              .filter(Boolean)
              .join('\n');
          }
          const history = freshProject ? [] : scopedHistory;
          return prompts.buildChatPrompt(effectiveTarget, history, brief, true);
        }
      };
    },
    closeStep(handle, outcome) {
      handle.releaseClaim();
      const { run, mirrorReply, target, mainStorageId } = handle;
      if (outcome.cancelled) {
        const res = run.cancel({
          content: '已停止。',
          liveLine: ''
        });
        const mCancel = store.updateMessage(target.id, mirrorReply.id, {
          content: '已停止。',
          status: 'cancelled',
          durationMs: res.durationMs,
          liveLine: ''
        });
        if (mCancel) runtime.emitMessage(target.id, mCancel);
        return;
      }
      if (!outcome.ok) {
        const failRes = run.fail(outcome.errorObj || new Error(outcome.error || '执行失败'), {
          dispatch: buildDispatchMeta(leadBot, target, outcome.step, run.task.id, {
            attempt: outcome.attempt,
            rerouteFrom: outcome.rerouteFrom,
            resultStatus: 'blocked'
          })
        });
        const mErr = store.updateMessage(target.id, mirrorReply.id, {
          content: failRes.failureText,
          status: 'error',
          durationMs: failRes.durationMs,
          liveLine: ''
        });
        if (mErr) runtime.emitMessage(target.id, mErr);
        return;
      }
      const msgPatch = {
        content: outcome.output,
        thinking: outcome.thinking || undefined,
        ...(Array.isArray(outcome.segments) && outcome.segments.length ? { segments: outcome.segments } : {}),
        model: outcome.model || null,
        toolCount: outcome.toolCount || 0,
        trace: outcome.trace && outcome.trace.length ? outcome.trace : undefined,
        dispatch: buildDispatchMeta(leadBot, target, outcome.step, run.task.id, {
          attempt: outcome.attempt,
          rerouteFrom: outcome.rerouteFrom,
          resultStatus: outcome.status
        })
      };
      const done = run.finish(msgPatch, {
        output: outcome.output,
        model: outcome.model || null
      });
      const mDone = store.updateMessage(target.id, mirrorReply.id, {
        ...msgPatch,
        status: 'done',
        durationMs: done.durationMs,
        liveLine: ''
      });
      if (mDone) runtime.emitMessage(target.id, mDone);
    }
  };
}

/**
 * 群聊表面：步骤以成员身份的公开群消息形式发出（保留全部 sender* 字段），
 * claude 强制无持久化隔离会话，antigravity 复用 groupSessions[member.id]。
 */
function groupSurface(group, storageId, replyTo = null) {
  const sid = runtime.threadStorageId(group.id, storageId);
  const rawGroupBot = store.listBots().find((b) => b.id === group.id) || group;
  const scopedGroup = runtime.resolveScopedBot(rawGroupBot, sid);
  const settings = store.settings();

  return {
    name: 'group',
    openStep({ step, target, attempt, rerouteFrom, parentTask, depth }) {
      const targetName = target.name || step.to;
      const run = runtime.openRun({
        botId: target.id,
        storageId: sid,
        emitBotId: group.id,
        task: {
          botId: target.id,
          hostBotId: group.id,
          threadId: sid,
          type: 'chat',
          prompt: step.task,
          label: attempt > 1 ? `群聊改派 · ${targetName}` : `群聊 · ${targetName}`,
          parentId: parentTask ? parentTask.id : undefined,
          depth: (depth || 0) + 1
        },
        message: {
          kind: 'text',
          senderBotId: target.id,
          senderName: target.name,
          senderRole: target.role || target.engine || '',
          senderColor: target.color,
          senderBlob: target.blob,
          ...(replyTo ? { replyTo } : {}),
          liveLine: attempt > 1 && rerouteFrom ? `已改派 ${targetName} 重试（原 ${rerouteFrom}）…` : null
        }
      });

      const freshGroup = store.listBots().find((b) => b.id === group.id) || rawGroupBot;
      const freshGroupThread = runtime.resolveThreadForBot(freshGroup, sid);
      const resolvedMember = modelCatalog.resolveEffectiveModelAndEffort(target, {
        group: freshGroup,
        groupThread: freshGroupThread,
        provider: providers.getForBot(target)
      });
      const effectiveWorkdir = scopedGroup.workdir || target.workdir || settings.globalWorkdir || '';
      const memberMem = store.getEffectiveMemoryText(target, effectiveWorkdir, sid);
      const groupSessions = (freshGroupThread && freshGroupThread.groupSessions) || scopedGroup.groupSessions || {};
      const reusedConvId = target.engine === 'antigravity' ? (groupSessions[target.id] || null) : null;

      const effectiveTarget = {
        ...target,
        model: resolvedMember.model,
        effort: resolvedMember.effort,
        workdir: effectiveWorkdir || null,
        memory: memberMem,
        claudeSessionId: null,
        threadId: sid
      };

      return {
        run,
        target,
        effectiveTarget,
        sinks: [{ storageId: sid, messageId: run.message.id, emitBotId: group.id }],
        workdir: effectiveWorkdir || undefined,
        freshProject: false,
        reusableConvId: reusedConvId,
        noSessionPersistence: target.engine === 'claude',
        releaseClaim() {},
        persistSession(res) {
          if (target.engine === 'antigravity' && res && res.conversationId && res.conversationId !== reusedConvId) {
            const fg = store.listBots().find((b) => b.id === group.id) || scopedGroup;
            const ft = runtime.resolveThreadForBot(fg, sid);
            const curSessions = (ft && ft.groupSessions) || fg.groupSessions || {};
            store.updateThreadSession(group.id, sid, {
              groupSessions: { ...curSessions, [target.id]: res.conversationId }
            });
          }
        },
        buildEnginePrompt(brief) {
          return brief;
        }
      };
    },
    closeStep(handle, outcome) {
      const { run } = handle;
      if (outcome.cancelled) {
        run.cancel();
        return;
      }
      if (!outcome.ok) {
        run.fail(outcome.errorObj || new Error(outcome.error || '执行失败'));
        return;
      }
      run.finish(
        {
          content: outcome.output || '（无输出）',
          thinking: outcome.thinking ? String(outcome.thinking).slice(-4000) : undefined,
          ...(Array.isArray(outcome.segments) && outcome.segments.length ? { segments: outcome.segments } : {}),
          model: outcome.model || null,
          tokens: outcome.tokens,
          trace: outcome.trace && outcome.trace.length ? outcome.trace : undefined
        },
        {
          output: outcome.output || '',
          model: outcome.model || null,
          tokens: outcome.tokens
        }
      );
    }
  };
}

function maxMissionRounds() {
  const v = Number(store.settings().collabMaxRounds);
  return Number.isFinite(v) && v >= 1 ? Math.min(8, Math.floor(v)) : 4;
}

const MAX_GROUP_HANDOFF_DEPTH = 3;

async function runSingleStepAttempt({
  surface,
  leadBot,
  storageId,
  plan,
  step,
  target,
  depResults,
  boardId,
  parentTask,
  depth,
  attempt,
  rerouteFrom,
  parentSignal = null,
  stepControllers = null,
  visitedHandoffs = null
}) {
  const settings = store.settings();
  const autonomyMode = settings.autonomyMode || 'safe';

  // 危险操作拦截与审批卡（原样保留自 runOneDispatch，并挂载后续步骤续跑信息）
  if (runtime.isRiskyTask(step.task) || (target.engine === 'codex' && runtime.isDestructiveTask(step.task))) {
    const preview = runtime.inspectDeleteTargets(step.task);
    if (preview && preview.blocked.length) {
      return {
        ok: false,
        status: 'blocked',
        name: target.name || step.to,
        botId: target.id,
        role: step.role || target.role || '',
        summary: '命中系统或核心数据保护禁区，已拦截。',
        output: `已拦截：目标路径命中系统或核心数据保护禁区（${preview.blocked.join('、')}）。`,
        noReroute: true,
        attempt,
        rerouteFrom
      };
    }
    const remainingSteps = Array.isArray(plan && plan.steps)
      ? plan.steps
          .filter((s) => s.id !== step.id && (!Array.isArray(s.after) || s.after.includes(step.id)))
          .map((s) => ({ id: s.id, to: s.to, role: s.role, task: s.task, accept: s.accept }))
      : [];
    const childId = crypto.randomUUID();
    const child = store.addTask({
      id: childId,
      botId: leadBot.id,
      threadId: storageId,
      type: 'computer',
      status: 'needs_approval',
      prompt: step.task,
      label: `自动派活 · ${target.name}（待批准）`,
      parentId: parentTask ? parentTask.id : undefined,
      hostBotId: leadBot.id,
      autoDispatch: true,
      depth: (depth || 0) + 1,
      destructive: true,
      resumable: false,
      continuation: remainingSteps.length ? { goal: (plan && plan.goal) || '', steps: remainingSteps, boardId } : undefined,
      checkedPaths: preview ? preview.existing : undefined,
      skippedPaths: preview ? preview.skipped : undefined,
      approval: runtime.makeApprovalTicket(step.task, { taskId: childId, kind: 'destructive' })
    });
    runtime.emitTask(child);
    const approval = store.addMessage(storageId, {
      botId: leadBot.id,
      threadId: storageId,
      role: 'bot',
      kind: 'approval',
      content: `主 Bot 想把这项操作派给 ${target.name}，涉及删除或高风险变更，需要你批准：\n${step.task}`,
      taskId: child.id,
      taskPrompt: step.task,
      destructive: true,
      blockedPaths: preview ? preview.blocked : undefined,
      deletePreview:
        preview && preview.paths.length
          ? { existing: preview.existing, skipped: preview.skipped, blocked: preview.blocked }
          : undefined,
      status: 'pending'
    });
    runtime.emitNewMessage(leadBot.id, approval, storageId);
    return {
      ok: false,
      pendingApproval: true,
      status: 'blocked',
      name: target.name || step.to,
      botId: target.id,
      role: step.role || '',
      summary: '等待用户批准高风险操作。',
      output: '涉及风险操作，已生成审批卡，等待用户批准。',
      noReroute: true,
      attempt,
      rerouteFrom
    };
  }

  // 只读/规划模式下拦截 Codex 本机命令步骤
  if (target.engine === 'codex' && autonomyMode === 'plan') {
    return {
      ok: false,
      status: 'blocked',
      name: target.name || step.to,
      botId: target.id,
      role: step.role || '',
      summary: '规划模式下已跳过 Codex 命令执行。',
      output: '当前为「只读/规划模式」，Codex 不会执行本机命令。',
      noReroute: true,
      attempt,
      rerouteFrom
    };
  }

  const handle = surface.openStep({ step, target, attempt, rerouteFrom, parentTask, depth });
  const ctrl = handle.run.controller;
  if (stepControllers) stepControllers.add(ctrl);
  let onParentAbort = null;
  if (parentSignal) {
    if (parentSignal.aborted) ctrl.abort();
    else {
      onParentAbort = () => ctrl.abort();
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const preflight = target.engine === 'codex' ? runtime.preflightDeleteTask(handle.run.task, step.task) : null;
  if (preflight) {
    runtime.pushLog(handle.run.task, `删除前校验：${preflight.existing.length} 个存在，${preflight.skipped.length} 个缺失已跳过`);
  }

  const brief = prompts.buildWorkerBrief({
    mission: plan,
    step,
    target,
    depResults,
    boardId,
    workdir: handle.workdir || ''
  });
  const enginePrompt = handle.buildEnginePrompt(brief, preflight);
  const timeoutMs = Number(settings.engineTimeoutMs) || 0;

  try {
    const out = await invoke.invokeBot({
      bot: handle.effectiveTarget,
      prompt: enginePrompt,
      systemPrompt:
        target.engine === 'claude'
          ? prompts.buildClaudeSystemPrompt(handle.effectiveTarget, { isDirectChat: surface.name !== 'group', workdir: handle.workdir || '' })
          : '',
      source: surface.name === 'group' ? 'group' : 'dispatch',
      taskId: handle.run.task.id,
      task: handle.run.task,
      workdir: handle.workdir || '',
      readOnly: Boolean(step.readOnly) || autonomyMode === 'plan',
      signal: ctrl.signal,
      timeoutMs,
      sinks: handle.sinks,
      title: surface.name === 'group' ? `${leadBot.name} · ${target.name}` : `[GrokBot] ${target.name} · 派活`,
      followUp: brief,
      allowTools: true,
      isolate: target.engine === 'antigravity' ? !handle.reusableConvId : undefined,
      conversationId: target.engine === 'antigravity' ? (handle.reusableConvId || null) : undefined,
      claudeSessionId: target.engine === 'claude' ? (surface.name === 'group' ? null : handle.effectiveTarget.claudeSessionId) : undefined,
      noSessionPersistence: target.engine === 'claude' ? Boolean(surface.name === 'group' || handle.noSessionPersistence) : false,
      semaphore: true
    });

    handle.persistSession(out);
    const rawOutput = String(out.text || '');
    const parsedRes = protocol.parseResult(rawOutput);
    const peers = blackboard.parsePeerMessages(rawOutput);
    for (const pm of peers) {
      blackboard.postPeerMessage(boardId, {
        fromBot: target.name || step.to,
        toBot: pm.to,
        content: pm.content
      });
    }
    const followHandoffs = surface.name === 'group' && (depth || 0) < MAX_GROUP_HANDOFF_DEPTH ? protocol.parseHandoffs(rawOutput) : [];
    const cleanOutput = protocol.stripProtocol(rawOutput).trim() || rawOutput.trim() || '已完成。';
    const finalStatus = parsedRes.status || 'done';
    const summary = parsedRes.summary || cleanOutput.slice(0, 200);

    blackboard.writeFinding(boardId, {
      fromBot: target.name || step.to,
      role: step.role || 'worker',
      title: step.why || step.task.slice(0, 80),
      summary: summary.slice(0, 2000),
      rawLog: rawOutput,
      ok: finalStatus !== 'blocked',
      scope: step.scope || ''
    });

    surface.closeStep(handle, {
      ok: true,
      status: finalStatus,
      step,
      output: cleanOutput,
      thinking: out.thinking || '',
      ...(Array.isArray(out.segments) && out.segments.length ? { segments: out.segments } : {}),
      model: out.model || null,
      tokens: out.tokens,
      toolCount: out.toolCount || 0,
      trace: out.trace || [],
      attempt,
      rerouteFrom
    });

    const stepResult = {
      stepId: step.id,
      name: target.name || step.to,
      botId: target.id,
      engine: target.engine,
      role: step.role || target.role || '',
      ok: true,
      status: finalStatus,
      summary,
      output: cleanOutput,
      thinking: out.thinking || '',
      pendingApproval: false,
      billing: false,
      attempt,
      rerouteFrom: rerouteFrom || null,
      messageId: handle.run.message ? handle.run.message.id : null,
      boardId
    };

    // 群聊多跳 <handoff> 接力：不再在 B 处断开（防死循环：visitedHandoffs + 深度上限 3）
    if (followHandoffs.length > 0 && surface.name === 'group') {
      const seen = visitedHandoffs || new Set();
      seen.add(target.id);
      const nextHandoffs = followHandoffs.filter((h) => {
        const nextT = resolveTarget(h.to, leadBot);
        return nextT && !seen.has(nextT.id);
      });
      if (nextHandoffs.length > 0) {
        const nextPlan = protocol.planFromHandoffs(nextHandoffs);
        if (nextPlan && nextPlan.steps.length) {
          const nextRes = await runMission({
            leadBot,
            storageId,
            plan: { ...nextPlan, goal: (plan && plan.goal) || '' },
            parentTask: handle.run.task,
            depth: (depth || 0) + 1,
            surface: groupSurface(leadBot, storageId, {
              messageId: handle.run.message ? handle.run.message.id : undefined,
              author: target.name || step.to,
              snippet: cleanOutput.replace(/\s+/g, ' ').slice(0, 90)
            }),
            parentSignal,
            visitedHandoffs: new Set(seen)
          });
          stepResult.handoffResults = nextRes;
        }
      }
    }

    return stepResult;
  } catch (e) {
    const cancelled = Boolean(e && e.cancelled) || Boolean(parentSignal && parentSignal.aborted);
    const billing = Boolean(e && e.billing) || runtime.isBillingText(e && e.message);
    const billingActor = target.name || step.to;
    const billingText = runtime.formatBillingMessage(billingActor);
    if (billing && e && typeof e === 'object') {
      e.billing = true;
      if (!e.billingActor) e.billingActor = billingActor;
    }
    surface.closeStep(handle, {
      ok: false,
      cancelled,
      errorObj: e,
      error: (e && e.message) || String(e),
      step,
      attempt,
      rerouteFrom
    });
    return {
      stepId: step.id,
      name: target.name || step.to,
      botId: target.id,
      engine: target.engine,
      role: step.role || target.role || '',
      ok: false,
      cancelled,
      billing,
      noReroute: cancelled || billing,
      status: 'blocked',
      summary: cancelled ? '已停止。' : billing ? billingText : `执行失败：${(e && e.message) || String(e)}`,
      output: cancelled ? '已停止。' : billing ? billingText : `执行失败：${(e && e.message) || String(e)}`,
      thinking: '',
      pendingApproval: false,
      attempt,
      rerouteFrom: rerouteFrom || null,
      messageId: handle.run.message ? handle.run.message.id : null,
      boardId
    };
  } finally {
    if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
    if (stepControllers) stepControllers.delete(ctrl);
  }
}

/**
 * 核心 Mission 编排器：
 * 事件驱动 DAG + 按引擎并发信号量 + 共享黑板 + 失败确定性改派（1 次，不走 LLM）+ 父子联动取消。
 */
async function runMission({ leadBot, storageId, plan, parentTask = null, depth = 0, surface = null, parentSignal = null, visitedHandoffs = null }) {
  const sid = runtime.threadStorageId(leadBot.id, storageId);
  const effSurface = surface || chatSurface(leadBot, sid);
  const steps = Array.isArray(plan && plan.steps) ? plan.steps : [];
  if (!steps.length) return [];

  const boardId = (parentTask && parentTask.id) || `mission-${Date.now()}`;
  // 仅在用户显式配置了 engineTimeoutMs > 0 时启用总时间预算；默认 0 不再以 4 分钟硬截断长项目
  const engineTimeout = Number(store.settings().engineTimeoutMs) || 0;
  const defaultBudgetMs = engineTimeout > 0 ? Math.max(240000, engineTimeout * 2) : 0;
  blackboard.createBoard(boardId, {
    goal: (plan && plan.goal) || (parentTask && parentTask.prompt) || '',
    mainBotName: leadBot.name,
    workdir: leadBot.workdir || '',
    budgetMs: defaultBudgetMs
  });

  for (const s of steps) {
    const t = resolveTarget(s.to, leadBot);
    if (s.scope) {
      blackboard.registerScope(boardId, {
        ownerBot: (t && t.name) || s.to,
        role: s.role || 'worker',
        scope: s.scope
      });
    }
  }

  const stepControllers = new Set();
  const onParentCancel = () => {
    for (const c of stepControllers) {
      try { c.abort(); } catch (e) {}
    }
  };
  if (parentSignal) {
    if (parentSignal.aborted) onParentCancel();
    else parentSignal.addEventListener('abort', onParentCancel, { once: true });
  }

  let rawResults;
  try {
    rawResults = await dag.runDagPool(
      steps,
      async (step, _idx, deps, allResults) => {
        if (parentSignal && parentSignal.aborted) {
          return {
            stepId: step.id,
            name: step.to,
            ok: false,
            cancelled: true,
            status: 'blocked',
            summary: '主任务已取消。',
            output: '主任务已取消。',
            attempt: 1
          };
        }
        const target = resolveTarget(step.to, leadBot);
        if (!target) {
          return {
            stepId: step.id,
            name: step.to,
            ok: false,
            status: 'blocked',
            summary: `没有找到对应的执行 Bot（${step.to}）。`,
            output: `没有找到对应的执行 Bot（${step.to}）。`,
            attempt: 1
          };
        }
        const depResults = deps.map((dIdx) => allResults[dIdx]).filter(Boolean);
        const first = await runSingleStepAttempt({
          surface: effSurface,
          leadBot,
          storageId: sid,
          plan,
          step,
          target,
          depResults,
          boardId,
          parentTask,
          depth,
          attempt: 1,
          rerouteFrom: null,
          parentSignal,
          stepControllers,
          visitedHandoffs
        });

        if (first.ok || first.noReroute || first.pendingApproval || first.cancelled || first.billing) {
          return first;
        }

        // 确定性改派重试 1 次（不经 LLM）
        const fallbackBot = await pickReroute(step, target);
        if (!fallbackBot) return first;

        if (parentTask) {
          runtime.pushLog(parentTask, `步骤「${step.to}」失败，确定性改派至「${fallbackBot.name}」重试`);
        }
        return runSingleStepAttempt({
          surface: effSurface,
          leadBot,
          storageId: sid,
          plan,
          step: { ...step, handoff: `原由 ${target.name} 执行失败（${first.summary.slice(0, 120)}），请接手完成并验收。` },
          target: fallbackBot,
          depResults,
          boardId,
          parentTask,
          depth,
          attempt: 2,
          rerouteFrom: target.name || step.to,
          parentSignal,
          stepControllers,
          visitedHandoffs
        });
      },
      { budgetMs: defaultBudgetMs }
    );
  } finally {
    if (parentSignal) parentSignal.removeEventListener('abort', onParentCancel);
  }

  // 展开群聊多跳 <handoff> 产生的接力结果，确保主持人汇总能看到完整链条
  const results = [];
  const flatten = (arr) => {
    for (const r of arr || []) {
      if (!r) continue;
      const { handoffResults, ...clean } = r;
      results.push(clean);
      if (Array.isArray(handoffResults) && handoffResults.length) flatten(handoffResults);
    }
  };
  flatten(rawResults);

  if (parentTask) {
    const line = results.map((r) => `${r.name}:${r.pendingApproval ? '待批准' : r.status || (r.ok ? 'done' : 'blocked')}`).join('、');
    runtime.pushLog(parentTask, `Mission 完成：${line}`);
  }
  return results;
}

/**
 * 是否需要再调用一次汇总 LLM：
 * 单步 direct:true 且成功、或 plan.synthesize === false 时直接跳过；
 * 若单步非 direct 且含 accept 验收标准，或有多步 / 出现问题，则唤醒主 Bot 验收并决定是否继续推进。
 */
function needsSynthesis(plan, results = [], surfaceName = 'chat') {
  if (!Array.isArray(results) || results.length === 0) return false;
  if (results.every((r) => r.pendingApproval)) return false;
  if (results.some((r) => r.billing)) return false;
  if (surfaceName === 'group') {
    const distinct = new Set(results.map((r) => r.botId || r.name).filter(Boolean));
    return distinct.size >= 2;
  }
  if (plan && plan.synthesize === false) return false;
  const skipSingle = store.settings().collabSkipSummaryForSingle !== false;
  const hasIssue = results.some((r) => !r.ok || r.status === 'partial' || r.status === 'blocked');
  const steps = Array.isArray(plan && plan.steps) ? plan.steps : [];
  const allDirect = steps.length > 0 && steps.every((s) => s.direct);
  const needsAcceptCheck = steps.length === 1 && !steps[0].direct && Boolean(steps[0].accept);
  if (allDirect && !hasIssue) return false;
  if (skipSingle && results.length === 1 && !hasIssue && !needsAcceptCheck) return false;
  return true;
}

/**
 * 统一终局汇总与持续推进/修复闭环：
 * - 单聊汇总保留主 Bot 当前线程 session 与只读工具核验能力（allowTools: true）；
 * - 群聊汇总保持无持久化隔离以免污染单聊；
 * - 主 Bot 在未达到 maxMissionRounds 上限时可输出 <plan> 持续推进下一阶段或修复；
 * - 汇总遇到临时错误（非取消/402）自动重试 1 次。
 */
async function synthesize({
  leadBot,
  storageId,
  goal,
  results = [],
  depth = 0,
  surface = 'chat',
  parentTask = null,
  replyTo = null,
  summaryMeta = null,
  emitBotId = null,
  allowRepair = true,
  parentSignal = null
}) {
  const sid = runtime.threadStorageId(emitBotId || leadBot.id, storageId);
  const msgEmitId = emitBotId || leadBot.id;
  const maxRounds = maxMissionRounds();
  const allowPlan = Boolean(allowRepair && depth + 1 < maxRounds && leadBot.engine !== 'codex');

  const boardId = results.find((r) => r.boardId)?.boardId || (parentTask && parentTask.id) || '';
  const boardMeta = boardId ? blackboard.listBoardSummary(boardId) : null;
  const sumPrompt = prompts.buildSynthesisPrompt({
    goal,
    results,
    boardMeta,
    allowPlan,
    surface
  });

  const isGroup = surface === 'group';
  const run = runtime.openRun({
    botId: leadBot.id,
    storageId: sid,
    emitBotId: msgEmitId,
    task: {
      botId: leadBot.id,
      ...(isGroup ? { hostBotId: msgEmitId } : {}),
      threadId: sid,
      type: 'chat',
      prompt: isGroup ? '群聊多 Bot 协作自动总结' : 'Mission 验收汇总与续跑',
      label: isGroup ? `群聊汇总 · ${leadBot.name}` : `验收汇总 · ${leadBot.name}`,
      parentId: parentTask ? parentTask.id : undefined,
      depth: depth + 1
    },
    message: {
      kind: 'text',
      ...(replyTo ? { replyTo } : {}),
      ...(summaryMeta ? { summaryMeta } : {}),
      ...(isGroup
        ? {
            senderBotId: leadBot.id,
            senderName: leadBot.name,
            senderRole: `${leadBot.role || leadBot.engine} · 主控汇总`,
            senderColor: leadBot.color,
            senderBlob: leadBot.blob
          }
        : {})
    }
  });

  const invokeOnce = async () => {
    const rawHostBot = store.listBots().find((b) => b.id === msgEmitId) || leadBot;
    const rawThread = runtime.resolveThreadForBot(rawHostBot, sid);
    const resolved = modelCatalog.resolveEffectiveModelAndEffort(leadBot, {
      group: isGroup ? rawHostBot : null,
      groupThread: isGroup ? rawThread : null,
      thread: isGroup ? null : rawThread,
      provider: providers.getForBot(leadBot)
    });
    const effectiveWorkdir =
      (rawThread && rawThread.workdir) || leadBot.workdir || store.settings().globalWorkdir || '';
    const keepChatSession = !isGroup && Boolean(rawThread);
    const effectiveBot = {
      ...leadBot,
      model: resolved.model,
      effort: resolved.effort,
      workdir: effectiveWorkdir || leadBot.workdir || null,
      threadId: sid,
      claudeSessionId: keepChatSession ? (rawThread.claudeSessionId ?? null) : null,
      conversationId: keepChatSession ? (rawThread.conversationId ?? null) : null
    };

    const out = await invoke.invokeBot({
      bot: effectiveBot,
      prompt: sumPrompt,
      systemPrompt:
        leadBot.engine === 'claude'
          ? isGroup
            ? '你担任团队主控汇总官，直接提炼重点；若允许续派则按需输出 <plan>，否则不调用工具。'
            : prompts.buildClaudeSystemPrompt(effectiveBot, { isDirectChat: true, workdir: effectiveWorkdir })
          : '',
      source: isGroup ? 'group-summary' : 'mission-summary',
      taskId: run.task.id,
      task: run.task,
      workdir: effectiveWorkdir || '',
      readOnly: isGroup ? true : false,
      allowTools: !isGroup,
      conversationId: !isGroup ? effectiveBot.conversationId : undefined,
      claudeSessionId: !isGroup ? effectiveBot.claudeSessionId : null,
      noSessionPersistence: isGroup,
      signal: run.controller.signal,
      timeoutMs: Number(store.settings().engineTimeoutMs) || 0,
      sinks: [{ storageId: sid, messageId: run.message.id, emitBotId: msgEmitId }]
    });
    return { out, rawHostBot };
  };

  try {
    let resPair;
    try {
      resPair = await invokeOnce();
    } catch (firstErr) {
      const noRetry = Boolean(firstErr && (firstErr.cancelled || firstErr.billing)) || runtime.isBillingText(firstErr && firstErr.message);
      if (noRetry) throw firstErr;
      runtime.pushLog(run.task, `汇总首次异常（${(firstErr && firstErr.message) || '未知错误'}），自动重试 1 次`);
      resPair = await invokeOnce();
    }
    const { out, rawHostBot } = resPair;

    if (!isGroup && out.sessionId) {
      const updatedBot = store.updateThreadSession(leadBot.id, sid, { claudeSessionId: out.sessionId });
      runtime.emit({ type: 'bot:update', bot: updatedBot });
    } else if (!isGroup && out.conversationId) {
      const updatedBot = store.updateThreadSession(leadBot.id, sid, { conversationId: out.conversationId });
      runtime.emit({ type: 'bot:update', bot: updatedBot });
    }

    const outSegsField =
      Array.isArray(out.segments) && out.segments.length ? { segments: out.segments } : {};

    const choices = protocol.parseChoices(out.text);
    if (choices) {
      const prose = protocol.stripChoices(protocol.stripProtocol(out.text));
      const res = run.finish(
        {
          kind: 'choices',
          content: prose || choices.question,
          choice: choices,
          model: out.model || leadBot.engine,
          tokens: out.tokens,
          thinking: out.thinking ? String(out.thinking).slice(-6000) : undefined,
          ...outSegsField
        },
        { output: prose || choices.question, model: out.model || leadBot.engine, tokens: out.tokens }
      );
      return res.message;
    }

    const nextPlan = allowPlan ? protocol.parsePlan(out.text, goal) : null;
    const cleanText = protocol.stripProtocol(out.text) || (nextPlan ? '已核验本轮产出，正在继续推进下一阶段。' : '已完成汇总。');
    const done = run.finish(
      {
        content: cleanText,
        model: out.model || leadBot.engine,
        tokens: out.tokens,
        thinking: out.thinking ? String(out.thinking).slice(-6000) : undefined,
        ...outSegsField,
        ...(summaryMeta ? { summaryMeta } : {})
      },
      { output: cleanText, model: out.model || leadBot.engine, tokens: out.tokens }
    );

    if (nextPlan && nextPlan.steps.length) {
      const effLead = isGroup ? rawHostBot : leadBot;
      const effSurf = isGroup ? groupSurface(rawHostBot, sid) : chatSurface(leadBot, sid);
      const nextResults = await runMission({
        leadBot: effLead,
        storageId: sid,
        plan: nextPlan,
        parentTask: done.task,
        depth: depth + 1,
        surface: effSurf,
        parentSignal
      });
      return synthesize({
        leadBot,
        storageId: sid,
        goal,
        results: nextResults,
        depth: depth + 1,
        surface,
        parentTask: done.task,
        replyTo,
        summaryMeta: {
          participants: Array.from(new Set(nextResults.map((r) => r.name))),
          totalTurns: nextResults.length
        },
        emitBotId: msgEmitId,
        allowRepair: depth + 2 < maxRounds,
        parentSignal
      });
    }
    return done.message;
  } catch (e) {
    if (e && e.cancelled) {
      return run.cancel().message;
    }
    const report = results
      .map((r) => `• **${r.name}**（${r.status || (r.ok ? 'done' : 'blocked')}）：${String(r.summary || r.output || '').slice(0, 400)}`)
      .join('\n');
    const fallbackText = `自动汇总异常（${(e && e.message) || '未知错误'}），以下为各步骤直出：\n\n${report}`;
    const fb = run.finish(
      { content: fallbackText, status: 'error' },
      { status: 'error', error: (e && e.message) || '汇总异常' }
    );
    return fb.message;
  }
}

module.exports = {
  resolveTarget,
  listScopedDispatchHistory,
  createDispatchMirror,
  buildDispatchMeta,
  pickReroute,
  chatSurface,
  groupSurface,
  runMission,
  needsSynthesis,
  synthesize
};

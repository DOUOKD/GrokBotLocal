'use strict';

const fs = require('fs');
const net = require('net');
const store = require('../store.cjs');
const antigravity = require('../engines/antigravity.cjs');
const codex = require('../engines/codex.cjs');
const claudeEngine = require('../engines/claude.cjs');
const customEngine = require('../engines/custom.cjs');
const reliability = require('../reliability.cjs');
const providers = require('../providers.cjs');
const dag = require('./dag.cjs');
const {
  latestLine,
  pushLog,
  usageTokens,
  unwrapEngineResult,
  emitTask,
  emitMessage
} = require('./runtime.cjs');

let testInvoker = null;

function setInvoker(fn) {
  testInvoker = typeof fn === 'function' ? fn : null;
}

async function runClaudePolicy({ bot, systemPrompt, prompt, timeoutMs, signal, readOnly, onUpdate, source = 'chat', taskId = '', noSessionPersistence = false }) {
  return reliability.runEngine({
    bot,
    kind: 'claude',
    meta: { engine: 'claude', source, taskId },
    invoke: (provider) =>
      claudeEngine.run({
        bot,
        systemPrompt,
        prompt,
        timeoutMs,
        signal,
        readOnly,
        noSessionPersistence,
        onUpdate,
        provider: providers.claudeOverride(provider)
      })
  });
}

async function runCustomPolicy({ bot, engine, prompt, history, effort, cwd, timeoutMs, signal, readOnly, onUpdate, source = 'chat', taskId = '' }) {
  return reliability.runEngine({
    bot,
    kind: providers.kindOfBot(bot),
    meta: { engine, source, taskId },
    invoke: (provider) =>
      customEngine.run({
        engine: providers.customEngineFor(provider, engine, bot),
        prompt,
        history,
        effort,
        cwd,
        timeoutMs,
        signal,
        readOnly,
        onUpdate
      })
  });
}

async function runCodexPolicy({ bot, source = 'chat', taskId = '', ...engineOpts }) {
  return reliability.runEngine({
    bot,
    kind: 'codex',
    meta: { engine: 'codex', source, taskId },
    invoke: (provider) => {
      const resolvedModel =
        (engineOpts.model && String(engineOpts.model).trim()) ||
        (bot && bot.model && String(bot.model).trim()) ||
        (provider && provider.model) ||
        '';
      return codex.run({ ...engineOpts, provider, model: resolvedModel });
    }
  });
}

async function runAntigravityPolicy({ bot, source = 'chat', taskId = '', ...engineOpts }) {
  return reliability.runEngine({
    bot,
    kind: 'antigravity',
    meta: { engine: 'antigravity', source, taskId },
    invoke: () => antigravity.runWithFallback({ ...engineOpts, bot })
  });
}

async function withHardTimeout(promise, ms, controller) {
  if (!(Number(ms) > 0)) return promise;
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (e) {}
          const err = new Error('分析超时');
          err.timeout = true;
          reject(err);
        }, ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function tcpProbe(port, host = '127.0.0.1', timeoutMs = 2000) {
  return new Promise((resolve) => {
    if (!Number(port)) return resolve(false);
    let settled = false;
    const sock = net.connect({ port: Number(port), host });
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch (e) {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

async function probeEngine(target) {
  if (testInvoker) return { ok: true };
  try {
    if (target.engine === 'antigravity') {
      const st = await antigravity.status();
      if (!st.available) return { ok: false, reason: st.error || 'Antigravity hub 不可达' };
      if (st.httpPort) {
        const reachable = await tcpProbe(st.httpPort);
        if (!reachable) {
          return { ok: false, reason: `Antigravity hub 端口 ${st.httpPort} 无响应（127.0.0.1 连接被拒绝）` };
        }
      }
      return { ok: true };
    }
    if (target.engine === 'codex') {
      const cfg = codex.codexConfig();
      if (!cfg.enabled) return { ok: false, reason: 'Codex 执行器已关闭' };
      if (!fs.existsSync(cfg.exe)) return { ok: false, reason: `Codex 可执行文件不存在：${cfg.exe}` };
      return { ok: true };
    }
    if (target.engine === 'claude') {
      if (!claudeEngine.available()) return { ok: false, reason: 'Claude CLI 不可用' };
      return { ok: true };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e && e.message ? e.message : String(e) };
  }
}

function isConnectFailure(message) {
  return /ECONNREFUSED|actively refused|连接被拒绝|ECONNRESET|ETIMEDOUT|ENOTFOUND|EPIPE|socket hang up/i.test(
    String(message || '')
  );
}

/**
 * 统一引擎调用适配层：
 * 收口全系统 9 处重复的 claude / antigravity / codex / custom 分发与 liveTrace 推送逻辑。
 */
async function invokeBot(opts) {
  const {
    bot,
    prompt,
    systemPrompt = '',
    history = undefined,
    source = 'chat',
    taskId = '',
    workdir = '',
    readOnly = false,
    signal,
    timeoutMs = 0,
    sinks = [],
    title = '',
    followUp = undefined,
    allowTools = true,
    conversationId = undefined,
    claudeSessionId = undefined,
    noSessionPersistence = false,
    isolate = undefined,
    sandbox = undefined,
    onModelSwitch = undefined,
    onStream = undefined,
    task = null,
    semaphore = false,
    hardTimeoutMs = 0,
    controller = null
  } = opts;

  const engineKey = (bot && bot.engine) || 'claude';
  const liveTrace = [];
  let lastModel = (bot && bot.model) || null;
  let lastThinking = '';
  let lastToolCount = 0;
  let lastSegments = [];

  const pushTraceAndSinks = (patch, rawLine) => {
    const line = rawLine ? latestLine(rawLine) : '';
    if (line && liveTrace[liveTrace.length - 1] !== line) {
      liveTrace.push(line);
      if (liveTrace.length > 30) liveTrace.shift();
    }
    const merged = {
      ...patch,
      ...(line ? { liveLine: line } : {}),
      ...(liveTrace.length ? { trace: liveTrace.slice() } : {})
    };
    if (Array.isArray(sinks) && sinks.length) {
      for (const s of sinks) {
        if (!s || !s.storageId || !s.messageId) continue;
        const msg = store.updateMessage(s.storageId, s.messageId, merged, { persist: false });
        if (msg) emitMessage(s.emitBotId || s.storageId, msg, s.storageId);
      }
    }
    return line;
  };

  const exec = async () => {
    if (testInvoker) {
      const stubRes = await testInvoker({
        ...opts,
        claudeSessionId: claudeSessionId !== undefined ? claudeSessionId : (bot && bot.claudeSessionId) ?? null,
        noSessionPersistence
      });
      if (stubRes && stubRes.status === 'error') {
        unwrapEngineResult(stubRes);
      }
      const text = stubRes && typeof stubRes.text === 'string' ? stubRes.text : '';
      return {
        text,
        thinking: (stubRes && stubRes.thinking) || '',
        model: (stubRes && stubRes.model) || lastModel || engineKey,
        usage: (stubRes && stubRes.usage) || undefined,
        tokens: usageTokens(stubRes && stubRes.usage),
        toolCount: (stubRes && stubRes.toolCount) || 0,
        ...(Array.isArray(stubRes && stubRes.segments) && stubRes.segments.length ? { segments: stubRes.segments } : {}),
        sessionId: (stubRes && stubRes.sessionId) || undefined,
        conversationId: (stubRes && stubRes.conversationId) || undefined,
        trace: liveTrace
      };
    }

    const effBot = {
      ...bot,
      ...(conversationId !== undefined ? { conversationId } : {}),
      ...(claudeSessionId !== undefined ? { claudeSessionId } : {}),
      ...(workdir ? { workdir } : {})
    };

    const runCore = () => {
      if (customEngine.isCustomEngine(engineKey)) {
        return runCustomPolicy({
          bot: effBot,
          source,
          taskId,
          engine: engineKey,
          prompt,
          history,
          effort: effBot.effort || 'high',
          cwd: workdir || effBot.workdir || undefined,
          timeoutMs,
          signal,
          readOnly,
          onUpdate: (u) => {
            if (u.model) lastModel = u.model;
            if (u.thinking) lastThinking = String(u.thinking);
            const rawLine = u.liveLine || u.live || '';
            const line = pushTraceAndSinks(
              {
                ...(typeof u.content === 'string' ? { content: u.content } : {}),
                ...(u.thinking ? { thinking: String(u.thinking).slice(-6000) } : {}),
                ...(u.model ? { model: u.model } : {})
              },
              rawLine
            );
            if (task && rawLine) {
              const t = pushLog(task, line, { live: u.live || rawLine });
              if (t) emitTask(t);
            }
            if (onStream) onStream(u);
          }
        });
      }

      if (engineKey === 'codex') {
        return runCodexPolicy({
          bot: effBot,
          source,
          taskId,
          prompt,
          cwd: workdir || effBot.workdir || undefined,
          effort: effBot.effort || 'high',
          timeoutMs,
          signal,
          ...(sandbox ? { sandbox } : {}),
          onUpdate: (u) => {
            const rawLine = u.live || u.log || '';
            const line = pushTraceAndSinks({}, rawLine);
            if (task && (rawLine || line)) {
              const t = pushLog(task, line, { live: u.live || rawLine });
              if (t) emitTask(t);
            }
            if (onStream) onStream(u);
          }
        });
      }

      if (engineKey === 'antigravity') {
        return runAntigravityPolicy({
          bot: effBot,
          source,
          taskId,
          workdir: workdir || effBot.workdir || '',
          prompt,
          followUp: followUp !== undefined ? followUp : prompt,
          title: title || `${effBot.name || 'Antigravity'} · GrokBot`,
          allowTools,
          readOnly,
          timeoutMs,
          signal,
          ...(isolate !== undefined ? { isolate } : {}),
          onModelSwitch: (info) => {
            if (info && info.model) lastModel = info.model;
            if (task && info && info.model) {
              if (info.previous) pushLog(task, `模型 ${info.previous} 不可用（${info.reason || '额度或超时'}），切换到 ${info.model}`);
              else pushLog(task, `使用模型 ${info.model}`);
              emitTask(store.updateTask(task.id, { model: info.model, log: task.log }));
            }
            if (onModelSwitch) onModelSwitch(info);
          },
          onUpdate: (u) => {
            if (u.model) lastModel = u.model;
            if (u.thinking) lastThinking = String(u.thinking);
            if (u.toolCount && u.toolCount > lastToolCount) {
              lastToolCount = u.toolCount;
            }
            const rawLine = u.liveLine || (u.toolCount ? `已调用 ${u.toolCount} 个工具` : '');
            pushTraceAndSinks(
              {
                ...(u.content !== undefined ? { content: u.content || '' } : {}),
                ...(u.thinking ? { thinking: String(u.thinking).slice(-6000) } : {}),
                ...(u.model ? { model: u.model } : {}),
                ...(u.toolCount ? { toolCount: u.toolCount } : {})
              },
              rawLine
            );
            if (onStream) onStream(u);
          }
        });
      }

      return runClaudePolicy({
        bot: effBot,
        source,
        taskId,
        noSessionPersistence,
        systemPrompt,
        prompt,
        timeoutMs,
        signal,
        readOnly,
        onUpdate: (u) => {
          if (u.model) lastModel = u.model;
          if (u.thinking) lastThinking = String(u.thinking);
          if (u.toolCount) lastToolCount = u.toolCount;
          if (Array.isArray(u.segments)) lastSegments = u.segments;
          const rawLine = u.liveLine || u.live || '';
          pushTraceAndSinks(
            {
              ...(typeof u.content === 'string' ? { content: u.content } : {}),
              ...(u.thinking ? { thinking: String(u.thinking).slice(-6000) } : {}),
              ...(Array.isArray(u.segments) && u.segments.length ? { segments: u.segments } : {}),
              ...(u.model ? { model: u.model } : {}),
              ...(u.toolCount !== undefined ? { toolCount: u.toolCount || 0 } : {})
            },
            rawLine
          );
          if (task && u.live) {
            const t = pushLog(task, latestLine(u.live), { live: u.live });
            if (t) emitTask(t);
          }
          if (onStream) onStream(u);
        }
      });
    };

    const raw =
      hardTimeoutMs > 0 && controller
        ? await withHardTimeout(runCore(), hardTimeoutMs, controller)
        : await runCore();
    const res = unwrapEngineResult(raw);
    const finalSegs =
      Array.isArray(res.segments) && res.segments.length
        ? res.segments
        : lastSegments.length
        ? lastSegments
        : [];
    return {
      text: res.text || '',
      thinking: res.thinking || lastThinking || '',
      ...(finalSegs.length ? { segments: finalSegs } : {}),
      model: res.model || lastModel || engineKey,
      usage: res.usage,
      tokens: usageTokens(res.usage),
      toolCount: res.toolCount || lastToolCount || 0,
      sessionId: res.sessionId,
      conversationId: res.conversationId,
      trace: liveTrace
    };
  };

  if (semaphore) {
    await dag.acquire(engineKey);
    try {
      return await exec();
    } finally {
      dag.release(engineKey);
    }
  }
  return exec();
}

module.exports = {
  runClaudePolicy,
  runCustomPolicy,
  runCodexPolicy,
  runAntigravityPolicy,
  withHardTimeout,
  tcpProbe,
  probeEngine,
  isConnectFailure,
  invokeBot,
  setInvoker
};

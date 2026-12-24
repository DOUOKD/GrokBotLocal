// 内置本地协议路由网关（替代外部 CC Switch 代理）：
// 支持 /v1/messages (Anthropic) 与 /v1/chat/completions (OpenAI)，
// 自动完成 Anthropic <-> OpenAI 协议互转、模型映射、直连/路由/聚合、熔断与用量记账。
const http = require('http');
const crypto = require('crypto');
const store = require('./store.cjs');
const providers = require('./providers.cjs');
const ledger = require('./ledger.cjs');

let server = null;
let boundPort = 0;
let startingPromise = null;
let reqCount = 0;
let lastError = '';
const recentLogList = [];

function pushLog(entry) {
  recentLogList.unshift({ ts: new Date().toISOString(), ...entry });
  if (recentLogList.length > 25) recentLogList.length = 25;
}

function recentLogs() {
  return [...recentLogList];
}

function gatewayConfig() {
  const g = (store.settings() && store.settings().gateway) || {};
  return {
    enabled: g.enabled !== false,
    port: Number(g.port) > 0 ? Number(g.port) : 15722,
    syncCli: Boolean(g.syncCli),
    modes: {
      claude: (g.modes && g.modes.claude) || 'route',
      codex: (g.modes && g.modes.codex) || 'direct',
      http: (g.modes && g.modes.http) || 'direct'
    },
    activeProviders: {
      claude: (g.activeProviders && g.activeProviders.claude) || '',
      codex: (g.activeProviders && g.activeProviders.codex) || '',
      http: (g.activeProviders && g.activeProviders.http) || ''
    },
    followGlobal: {
      claude: !(g.followGlobal && g.followGlobal.claude === false),
      codex: !(g.followGlobal && g.followGlobal.codex === false),
      http: !(g.followGlobal && g.followGlobal.http === false)
    },
    globalApi: {
      enabled: Boolean(g.globalApi && g.globalApi.enabled),
      providerId: (g.globalApi && g.globalApi.providerId) || ''
    }
  };
}

function mapModel(requestedModel, provider) {
  const req = String(requestedModel || '').trim();
  const map = (provider && provider.modelMap) || {};
  const lower = req.toLowerCase();
  if (lower.includes('haiku') && map.haiku) return map.haiku;
  if (lower.includes('opus') && map.opus) return map.opus;
  if (lower.includes('sonnet') && map.sonnet) return map.sonnet;
  if (provider && provider.model) return provider.model;
  return req || 'deepseek-chat';
}

function resolveCandidates(kind, forcedProviderId) {
  if (forcedProviderId) {
    const exact = providers.getProvider(forcedProviderId);
    if (exact && exact.enabled) return [providers.withSecret(exact)];
  }
  const cfg = gatewayConfig();
  const mode = cfg.modes[kind] || 'route';
  const followsGlobal = !cfg.followGlobal || cfg.followGlobal[kind] !== false;
  if (cfg.globalApi && cfg.globalApi.enabled && cfg.globalApi.providerId && followsGlobal) {
    const gp = providers.getProvider(cfg.globalApi.providerId);
    if (gp && gp.enabled) return [providers.withSecret(gp)];
  }
  const activeId = cfg.activeProviders[kind] || '';
  const all = providers.listProviders().filter((p) => {
    if (!p.enabled) return false;
    if (kind === 'http') return p.kind === 'openai-http' || p.kind === 'anthropic-http';
    if (kind === 'claude') return p.kind === 'claude' || p.kind === 'anthropic-http';
    return p.kind === kind;
  });
  const active = activeId ? all.find((p) => p.id === activeId) : null;
  if (mode === 'direct' || mode === 'route') {
    const chosen = active || all[0] || null;
    return chosen ? [providers.withSecret(chosen)] : [];
  }
  // aggregate 模式：优先当前激活节点，再按 priority 排序且跳过已熔断节点
  const rest = all
    .filter((p) => !active || p.id !== active.id)
    .sort((a, b) => (a.priority || 0) - (b.priority || 0));
  const ordered = active ? [active, ...rest] : rest;
  const healthy = ordered.filter((p) => !providers.isCircuitOpen(p));
  const finalList = healthy.length ? healthy : ordered;
  return finalList.map((p) => providers.withSecret(p));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 16 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function anthropicToOpenAI(body, model) {
  const messages = [];
  if (typeof body.system === 'string' && body.system.trim()) {
    messages.push({ role: 'system', content: body.system });
  } else if (Array.isArray(body.system)) {
    const sysText = body.system.map((b) => (b && b.text) || '').filter(Boolean).join('\n');
    if (sysText) messages.push({ role: 'system', content: sysText });
  }
  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    if (!m) continue;
    let content = '';
    if (typeof m.content === 'string') content = m.content;
    else if (Array.isArray(m.content)) {
      content = m.content
        .map((b) => (typeof b === 'string' ? b : (b && b.text) || ''))
        .filter(Boolean)
        .join('\n');
    }
    messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content });
  }
  const out = {
    model,
    messages,
    stream: Boolean(body.stream)
  };
  if (body.max_tokens) out.max_tokens = Number(body.max_tokens);
  if (body.temperature != null) out.temperature = Number(body.temperature);
  return out;
}

function openAIResponseToAnthropic(data, model) {
  const choice = (data && data.choices && data.choices[0]) || {};
  const text = (choice.message && choice.message.content) || '';
  const u = (data && data.usage) || {};
  return {
    id: data.id || `msg_${crypto.randomUUID().slice(0, 12)}`,
    type: 'message',
    role: 'assistant',
    model: data.model || model,
    content: [{ type: 'text', text }],
    stop_reason: choice.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: Number(u.prompt_tokens || 0),
      output_tokens: Number(u.completion_tokens || 0)
    }
  };
}

function buildUpstreamUrl(provider, endpointKind) {
  let base = String((provider && provider.baseUrl) || '').trim().replace(/\/+$/, '');
  if (!base) {
    base = endpointKind === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
  }
  if (endpointKind === 'anthropic') {
    if (/\/v1\/messages$/i.test(base)) return base;
    if (/\/anthropic$/i.test(base) || /\/v1$/i.test(base)) return `${base}/v1/messages`.replace(/\/v1\/v1\//, '/v1/');
    return `${base}/v1/messages`;
  }
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v1$/i.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

function isRetryableStatus(status) {
  if (status === 401 || status === 402 || status === 403 || status === 400 || status === 404) return false;
  return status === 429 || status >= 500;
}

async function forwardOnce(provider, incomingKind, body, clientRes) {
  const baseLower = String((provider && provider.baseUrl) || '').toLowerCase();
  const isProviderAnthropic =
    provider.kind === 'claude' ||
    provider.kind === 'anthropic-http' ||
    /\/anthropic(?:\/|$)|\/v1\/messages$/i.test(baseLower);
  const isProviderOpenAI = !isProviderAnthropic;
  const targetModel = mapModel(body.model, provider);
  const t0 = Date.now();

  let url;
  let headers;
  let payload;
  let needAnthropicWrap = false;

  if (incomingKind === 'anthropic' && isProviderOpenAI) {
    url = buildUpstreamUrl(provider, 'openai');
    headers = { 'Content-Type': 'application/json' };
    if (provider.apiKey) headers['Authorization'] = `Bearer ${provider.apiKey}`;
    payload = anthropicToOpenAI(body, targetModel);
    needAnthropicWrap = true;
  } else if (incomingKind === 'anthropic') {
    url = buildUpstreamUrl(provider, 'anthropic');
    headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    };
    if (provider.apiKey) headers['x-api-key'] = provider.apiKey;
    payload = { ...body, model: targetModel };
  } else {
    url = buildUpstreamUrl(provider, 'openai');
    headers = { 'Content-Type': 'application/json' };
    if (provider.apiKey) headers['Authorization'] = `Bearer ${provider.apiKey}`;
    payload = { ...body, model: targetModel };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  try {
    const up = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    const latencyMs = Date.now() - t0;

    if (!up.ok) {
      const errText = await up.text().catch(() => '');
      return {
        ok: false,
        status: up.status,
        retryable: isRetryableStatus(up.status),
        errText,
        latencyMs,
        model: targetModel
      };
    }

    if (payload.stream && up.body) {
      clientRes.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      const reader = up.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let outTokens = 0;

      if (needAnthropicWrap) {
        const msgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
        clientRes.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: { id: msgId, type: 'message', role: 'assistant', model: targetModel, content: [], usage: { input_tokens: 0, output_tokens: 0 } }
          })}\n\n`
        );
        clientRes.write(
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`
        );
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const raw = trimmed.slice(5).trim();
            if (raw === '[DONE]') continue;
            try {
              const obj = JSON.parse(raw);
              const delta = obj.choices && obj.choices[0] && obj.choices[0].delta && obj.choices[0].delta.content;
              if (delta) {
                outTokens += Math.max(1, Math.ceil(delta.length / 4));
                clientRes.write(
                  `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } })}\n\n`
                );
              }
            } catch (e) {}
          }
        }
        clientRes.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`);
        clientRes.write(
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: outTokens } })}\n\n`
        );
        clientRes.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
        clientRes.end();
      } else {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          clientRes.write(Buffer.from(value));
        }
        clientRes.end();
      }
      return { ok: true, status: 200, latencyMs: Date.now() - t0, model: targetModel, inputTokens: 0, outputTokens: outTokens };
    }

    const rawJson = await up.json().catch(() => ({}));
    const outJson = needAnthropicWrap ? openAIResponseToAnthropic(rawJson, targetModel) : rawJson;
    const u = outJson.usage || rawJson.usage || {};
    const inputTokens = Number(u.input_tokens ?? u.prompt_tokens ?? 0) || 0;
    const outputTokens = Number(u.output_tokens ?? u.completion_tokens ?? 0) || 0;
    clientRes.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    clientRes.end(JSON.stringify(outJson));
    return { ok: true, status: 200, latencyMs, model: outJson.model || targetModel, inputTokens, outputTokens };
  } catch (e) {
    return {
      ok: false,
      status: 502,
      retryable: true,
      errText: (e && e.message) || 'Upstream error',
      latencyMs: Date.now() - t0,
      model: targetModel
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleProxy(req, res, incomingKind) {
  reqCount += 1;
  let body;
  try {
    body = await readJsonBody(req);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: e.message } }));
    return;
  }

  const authHdr = String(req.headers['x-api-key'] || req.headers['authorization'] || '');
  const forcedMatch = /GB_PROV:([A-Za-z0-9_:\-]+)/.exec(authHdr);
  const forcedProviderId = forcedMatch ? forcedMatch[1] : '';
  const routeKind = incomingKind === 'anthropic' ? 'claude' : 'http';
  const candidates = resolveCandidates(routeKind, forcedProviderId);
  if (!candidates.length) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `GrokBot 内置网关：暂无可用的 ${routeKind} 供应商` } }));
    return;
  }

  let lastFail = null;
  for (let i = 0; i < candidates.length; i++) {
    const p = candidates[i];
    const r = await forwardOnce(p, incomingKind, body, res);
    providers.markHealth(p.id, r.ok, r.ok ? '' : r.errText || `HTTP ${r.status}`);
    pushLog({
      kind: routeKind,
      providerName: p.name,
      model: r.model,
      status: r.ok ? 200 : r.status,
      latencyMs: r.latencyMs || 0,
      attempt: i + 1,
      error: r.ok ? '' : (r.errText || `HTTP ${r.status}`).slice(0, 120)
    });
    ledger.record({
      providerId: p.id,
      providerName: p.name,
      engine: `gateway:${routeKind}`,
      model: r.model,
      inputTokens: r.inputTokens || 0,
      outputTokens: r.outputTokens || 0,
      latencyMs: r.latencyMs || 0,
      status: r.ok ? 'ok' : 'error',
      error: r.ok ? '' : (r.errText || `HTTP ${r.status}`).slice(0, 200),
      source: 'gateway',
      attempt: i + 1,
      costUsd:
        (r.inputTokens || 0) + (r.outputTokens || 0) > 0
          ? ledger.estimateCost({
              model: r.model,
              inputTokens: r.inputTokens || 0,
              outputTokens: r.outputTokens || 0,
              costMultiplier: p.costMultiplier
            }).toFixed(6)
          : undefined
    });
    if (r.ok) return;
    lastFail = r;
    if (!r.retryable) break;
  }

  const code = (lastFail && lastFail.status) || 502;
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end((lastFail && lastFail.errText) || JSON.stringify({ error: { message: `Upstream HTTP ${code}` } }));
}

function listenOnPort(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '').split('?')[0];
      if (req.method === 'GET' && urlPath === '/health') {
        const cfg = gatewayConfig();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, port: boundPort, modes: cfg.modes, activeProviders: cfg.activeProviders }));
        return;
      }
      if (req.method === 'POST' && /^\/v1\/messages$/i.test(urlPath)) {
        handleProxy(req, res, 'anthropic');
        return;
      }
      if (req.method === 'POST' && /^\/v1\/chat\/completions$/i.test(urlPath)) {
        handleProxy(req, res, 'openai');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not Found' } }));
    });
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      srv.removeListener('error', reject);
      resolve(srv);
    });
  });
}

async function start(forcePort) {
  if (server && boundPort) return status();
  if (startingPromise) return startingPromise;
  const cfg = gatewayConfig();
  if (!cfg.enabled && !forcePort) return status();

  startingPromise = (async () => {
    const basePort = forcePort || cfg.port || 15722;
    lastError = '';
    for (let offset = 0; offset < 10; offset++) {
      try {
        const srv = await listenOnPort(basePort + offset);
        server = srv;
        boundPort = basePort + offset;
        return status();
      } catch (e) {
        lastError = e.message || String(e);
      }
    }
    return status();
  })();

  try {
    return await startingPromise;
  } finally {
    startingPromise = null;
  }
}

async function stop() {
  if (!server) {
    boundPort = 0;
    return status();
  }
  const s = server;
  server = null;
  boundPort = 0;
  await new Promise((resolve) => s.close(() => resolve()));
  return status();
}

function status() {
  const cfg = gatewayConfig();
  return {
    running: Boolean(server && boundPort > 0),
    port: boundPort || cfg.port,
    url: boundPort ? `http://127.0.0.1:${boundPort}` : '',
    enabled: cfg.enabled,
    syncCli: cfg.syncCli,
    modes: cfg.modes,
    activeProviders: cfg.activeProviders,
    followGlobal: cfg.followGlobal,
    globalApi: cfg.globalApi,
    reqCount,
    lastError
  };
}

module.exports = {
  start,
  stop,
  status,
  gatewayConfig,
  mapModel,
  recentLogs
};

// 供应商注册表：把「调谁」从引擎实现里拆出来。
// 每条供应商只保存 keyRef，真实密钥在 secrets.cjs（DPAPI）。
const crypto = require('crypto');
const store = require('./store.cjs');
const secrets = require('./secrets.cjs');

const KINDS = ['claude', 'codex', 'antigravity', 'openai-http', 'anthropic-http', 'custom-cli'];
const HTTP_KINDS = new Set(['openai-http', 'anthropic-http']);

function kindOfBot(bot) {
  const engine = String((bot && bot.engine) || 'claude');
  if (engine === 'claude') return 'claude';
  if (engine === 'codex') return 'codex';
  if (engine === 'antigravity') return 'antigravity';
  if (engine.startsWith('custom:')) {
    const cfg = store.getCustomEngine(engine.slice('custom:'.length));
    return cfg && cfg.type === 'cli' ? 'custom-cli' : 'http';
  }
  return 'claude';
}

function matchesKind(provider, kind) {
  if (!provider) return false;
  if (kind === 'http') return HTTP_KINDS.has(provider.kind);
  return provider.kind === kind;
}

function normalizeProvider(input = {}) {
  const kind = KINDS.includes(input.kind) ? input.kind : 'anthropic-http';
  const id = String(input.id || `prov_${crypto.randomUUID().slice(0, 8)}`);
  return {
    id,
    name: String(input.name || '未命名供应商').trim().slice(0, 60),
    kind,
    engineId: input.engineId ? String(input.engineId) : '',
    baseUrl: String(input.baseUrl || '').trim(),
    model: String(input.model || '').trim(),
    models: Array.isArray(input.models) ? input.models.filter(Boolean).map(String).slice(0, 30) : [],
    keyRef: input.keyRef ? String(input.keyRef) : '',
    env: input.env && typeof input.env === 'object' ? input.env : {},
    systemPrompt: String(input.systemPrompt || ''),
    modelMap: input.modelMap && typeof input.modelMap === 'object' ? {
      sonnet: String(input.modelMap.sonnet || ''),
      opus: String(input.modelMap.opus || ''),
      haiku: String(input.modelMap.haiku || '')
    } : { sonnet: '', opus: '', haiku: '' },
    websiteUrl: String(input.websiteUrl || ''),
    notes: String(input.notes || '').slice(0, 200),
    modelEntries: Array.isArray(input.modelEntries)
      ? input.modelEntries.slice(0, 20).map((m) => ({
          label: String((m && m.label) || ''),
          model: String((m && m.model) || ''),
          effort: String((m && m.effort) || 'high')
        }))
      : [],
    source: String(input.source || 'manual'),
    priority: Number.isFinite(Number(input.priority)) ? Number(input.priority) : 0,
    failover: input.failover !== false,
    enabled: input.enabled !== false,
    costMultiplier: Number.isFinite(Number(input.costMultiplier)) ? Number(input.costMultiplier) : 1,
    limits: {
      dailyUsd: input.limits && Number.isFinite(Number(input.limits.dailyUsd)) ? Number(input.limits.dailyUsd) : null,
      monthlyUsd: input.limits && Number.isFinite(Number(input.limits.monthlyUsd)) ? Number(input.limits.monthlyUsd) : null
    },
    createdAt: input.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function listProviders() {
  const list = store.settings().providers;
  return Array.isArray(list) ? list.map((p) => normalizeProvider(p)) : [];
}

function getProvider(id) {
  if (!id) return null;
  return listProviders().find((p) => p.id === id) || null;
}

function secretRef(id) {
  return `provider:${id}`;
}

function withSecret(provider) {
  if (!provider) return null;
  const apiKey = provider.keyRef ? secrets.getKey(provider.keyRef) : '';
  return { ...provider, apiKey };
}

function publicProvider(provider) {
  if (!provider) return null;
  return {
    ...provider,
    hasKey: Boolean(provider.keyRef && secrets.hasKey(provider.keyRef)),
    keyPreview: provider.keyRef && secrets.hasKey(provider.keyRef) ? secrets.mask(secrets.getKey(provider.keyRef)) : ''
  };
}

function publicList() {
  return listProviders().map(publicProvider);
}

function saveAll(providers) {
  store.updateSettings({ providers: providers.map((p) => normalizeProvider(p)) });
  return publicList();
}

function addProvider(input) {
  const provider = normalizeProvider(input);
  if (input.apiKey) {
    provider.keyRef = secretRef(provider.id);
    secrets.setKey(provider.keyRef, input.apiKey);
  }
  const list = listProviders();
  list.push(provider);
  saveAll(list);
  return publicProvider(provider);
}

function updateProvider(id, patch = {}) {
  const list = listProviders();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error('供应商不存在');
  const merged = normalizeProvider({ ...list[idx], ...patch, id, createdAt: list[idx].createdAt });
  if (patch.apiKey !== undefined) {
    if (patch.apiKey) {
      merged.keyRef = merged.keyRef || secretRef(id);
      secrets.setKey(merged.keyRef, patch.apiKey);
    } else if (patch.apiKey === '') {
      if (merged.keyRef) secrets.removeKey(merged.keyRef);
      merged.keyRef = '';
    }
  }
  if (merged.keyRef === '') {
    const ref = secretRef(id);
    if (secrets.hasKey(ref)) merged.keyRef = ref;
  }
  list[idx] = merged;
  saveAll(list);
  return publicProvider(merged);
}

function removeProvider(id) {
  const list = listProviders();
  const target = list.find((p) => p.id === id);
  if (!target) throw new Error('供应商不存在');
  if (target.keyRef) secrets.removeKey(target.keyRef);
  saveAll(list.filter((p) => p.id !== id));
  // 绑定该供应商的 Bot 自动回退到默认配置
  const bots = store.listBots();
  const affected = bots.filter((b) => b.providerId === id);
  for (const bot of affected) store.updateBot(bot.id, { providerId: null });
  return { ok: true, fallbackCount: affected.length };
}

function getForBot(bot) {
  if (!bot || !bot.providerId) return null;
  const provider = getProvider(bot.providerId);
  if (!provider || !provider.enabled) return null;
  return withSecret(provider);
}

function healthMap() {
  const h = store.settings().providerHealth;
  return h && typeof h === 'object' ? h : {};
}

function healthFor(id) {
  return healthMap()[id] || { state: 'unknown', failures: 0, lastSuccessAt: null, lastError: null, openUntil: 0 };
}

function isCircuitOpen(provider) {
  if (!provider) return false;
  const h = healthFor(provider.id);
  return Number(h.openUntil || 0) > Date.now();
}

function markHealth(id, ok, error) {
  if (!id) return;
  const map = { ...healthMap() };
  const cur = map[id] || { state: 'unknown', failures: 0, lastSuccessAt: null, lastError: null, openUntil: 0 };
  if (ok) {
    map[id] = {
      ...cur,
      state: 'healthy',
      failures: 0,
      lastSuccessAt: new Date().toISOString(),
      lastError: null,
      openUntil: 0
    };
  } else {
    const failures = Number(cur.failures || 0) + 1;
    const open = failures >= 4;
    map[id] = {
      ...cur,
      state: open ? 'open' : 'degraded',
      failures,
      lastFailureAt: new Date().toISOString(),
      lastError: String(error || '调用失败').slice(0, 300),
      openUntil: open ? Date.now() + 60_000 : Number(cur.openUntil || 0)
    };
  }
  store.updateSettings({ providerHealth: map });
}

function resolveGatewayDefault(kind) {
  if (!kind || kind === 'antigravity') return null;
  const gw = (store.settings() && store.settings().gateway) || {};
  const globalApi = gw.globalApi || {};
  const followMap = gw.followGlobal || {};
  const followsGlobal = followMap[kind] !== false;
  if (globalApi.enabled && globalApi.providerId && followsGlobal) {
    const gp = getProvider(globalApi.providerId);
    if (gp && gp.enabled) return withSecret(gp);
  }
  const activeId = gw.activeProviders && gw.activeProviders[kind];
  if (activeId) {
    const ap = getProvider(activeId);
    if (ap && ap.enabled) return withSecret(ap);
  }
  return null;
}

function candidatesFor(bot, kind) {
  if (kind === 'antigravity') return [null]; // Antigravity 仅走原生本地通道，不支持全局/独立 API 覆盖
  const botExplicit = getForBot(bot);
  const primary = botExplicit || resolveGatewayDefault(kind);
  if (!primary) return [null]; // 未绑定且网关未激活：保持原有本地配置
  const others = listProviders()
    .filter((p) => p.enabled && p.failover && p.id !== primary.id && matchesKind(p, kind))
    .sort((a, b) => a.priority - b.priority)
    .map(withSecret)
    .filter((p) => !isCircuitOpen(p))
    .slice(0, 2);
  return [primary, ...others];
}

function isAnthropicProvider(provider) {
  if (!provider) return false;
  const base = String(provider.baseUrl || '').toLowerCase();
  if (/\/anthropic(?:\/|$)|\/v1\/messages$/i.test(base)) return true;
  if (provider.kind === 'anthropic-http') return true;
  if (provider.kind === 'claude' && !/\/v1\/?$/i.test(base)) return true;
  return false;
}

function claudeOverride(provider) {
  if (!provider) return null;
  if (isAnthropicProvider(provider) || !provider.baseUrl) {
    return {
      baseUrl: provider.baseUrl || '',
      authToken: provider.apiKey || '',
      model: provider.model || '',
      modelMap: provider.modelMap || {},
      env: provider.env || {}
    };
  }
  // OpenAI 协议供应商（含 Codex / DeepSeek Harness 全局共用）：经由内置网关自动互转为 Anthropic /v1/messages
  return {
    viaGateway: true,
    providerId: provider.id,
    model: provider.model || '',
    modelMap: provider.modelMap || {},
    env: provider.env || {}
  };
}

function customEngineFor(provider, fallbackEngine, bot = null) {
  const botModel = bot && bot.model ? String(bot.model).trim() : '';
  if (!provider) {
    if (botModel && typeof fallbackEngine === 'string' && fallbackEngine.startsWith('custom:')) {
      const cfg = store.getCustomEngine(fallbackEngine.slice('custom:'.length));
      if (cfg && cfg.enabled !== false) {
        return { ...cfg, model: botModel };
      }
    }
    return fallbackEngine;
  }
  if (provider.kind === 'custom-cli') {
    if (provider.engineId) return `custom:${provider.engineId}`;
    return fallbackEngine;
  }
  let base = null;
  if (typeof fallbackEngine === 'string' && fallbackEngine.startsWith('custom:')) {
    base = store.getCustomEngine(fallbackEngine.slice('custom:'.length));
  }
  if (!base && provider.engineId) base = store.getCustomEngine(provider.engineId);
  // 若自定义引擎是本地 CLI（非 HTTP），且没有显式覆盖为 HTTP 供应商，则保留原 CLI 执行
  if (base && base.type === 'cli' && !HTTP_KINDS.has(provider.kind) && provider.kind !== 'claude' && provider.kind !== 'codex') {
    return fallbackEngine;
  }
  const effectiveBaseUrl =
    provider.baseUrl ||
    (provider.kind === 'claude' ? 'https://api.anthropic.com' : provider.kind === 'codex' ? 'https://api.openai.com/v1' : '') ||
    (base && base.baseUrl) ||
    '';
  if (base && base.type !== 'cli') {
    return {
      ...base,
      baseUrl: effectiveBaseUrl,
      apiKey: provider.apiKey || base.apiKey,
      model: botModel || provider.model || base.model,
      systemPrompt: provider.systemPrompt || base.systemPrompt
    };
  }
  return {
    id: `provider:${provider.id}`,
    name: provider.name,
    type: 'openai-http',
    enabled: true,
    description: provider.name,
    baseUrl: effectiveBaseUrl,
    apiKey: provider.apiKey,
    model: botModel || provider.model || (base && base.model) || '',
    systemPrompt: provider.systemPrompt || (base && base.systemPrompt) || '',
    fallbacks: [],
    createdAt: provider.createdAt
  };
}

async function queryBalance(provider) {
  if (!provider || !provider.apiKey) return { supported: false };
  const base = String(provider.baseUrl || '').toLowerCase();
  const name = String(provider.name || '').toLowerCase();
  if (!base.includes('deepseek') && !name.includes('deepseek')) return { supported: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: 'application/json' },
      signal: ctrl.signal
    });
    if (!res.ok) return { supported: true, ok: false, status: res.status };
    const data = await res.json().catch(() => ({}));
    const info = Array.isArray(data.balance_infos) && data.balance_infos[0];
    if (!info) return { supported: true, ok: false };
    return {
      supported: true,
      ok: true,
      available: Boolean(data.is_available),
      currency: info.currency || 'CNY',
      totalBalance: String(info.total_balance ?? '0')
    };
  } catch (e) {
    return { supported: true, ok: false, error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

async function testProvider(id) {
  const raw = getProvider(id);
  if (!raw) throw new Error('供应商不存在');
  const provider = withSecret(raw);
  if (HTTP_KINDS.has(provider.kind)) {
    if (!provider.baseUrl) return { ok: false, error: '缺少 Base URL' };
    const key = provider.apiKey || '';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const base = provider.baseUrl.replace(/\/+$/, '');
      const url = /\/v\d+$/.test(base) ? `${base}/models` : `${base}/v1/models`;
      const t0 = Date.now();
      const res = await fetch(url, {
        headers: key ? { Authorization: `Bearer ${key}`, 'x-api-key': key } : {},
        signal: ctrl.signal
      });
      const latencyMs = Date.now() - t0;
      const balance = await queryBalance(provider);
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs, balance, error: `鉴权失败（${res.status}）` };
      }
      if (res.status === 404) {
        return { ok: true, latencyMs, balance, detail: `地址可达（${latencyMs}ms，无 /models 端点）` };
      }
      if (!res.ok) return { ok: false, latencyMs, balance, error: `HTTP ${res.status}` };
      const balText = balance && balance.ok ? ` · 余额 ${balance.totalBalance} ${balance.currency}` : '';
      return { ok: true, latencyMs, balance, detail: `连接成功 · ${latencyMs}ms${balText}` };
    } catch (e) {
      const msg = e && e.name === 'AbortError' ? '连接超时（8 秒）' : (e && e.message) || String(e);
      return { ok: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }
  if (provider.kind === 'claude') {
    if (provider.baseUrl) {
      const base = provider.baseUrl.replace(/\/+$/, '');
      // DeepSeek Anthropic 兼容端点无 /v1/models，改用官方余额接口探测真实可用性与余额
      if (base.toLowerCase().includes('deepseek.com') && provider.apiKey) {
        const t0 = Date.now();
        const balance = await queryBalance(provider);
        const latencyMs = Date.now() - t0;
        if (balance && balance.ok) {
          return {
            ok: true,
            latencyMs,
            balance,
            detail: `连接成功 · ${latencyMs}ms · 余额 ${balance.totalBalance} ${balance.currency}`
          };
        }
        if (balance && (balance.status === 401 || balance.status === 403)) {
          return { ok: false, latencyMs, error: `鉴权失败（${balance.status}）` };
        }
      }
      const url = /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
      const headers = { 'anthropic-version': '2023-06-01' };
      if (provider.apiKey) {
        headers['x-api-key'] = provider.apiKey;
        headers['Authorization'] = `Bearer ${provider.apiKey}`;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const t0 = Date.now();
      try {
        const res = await fetch(url, { method: 'GET', headers, signal: ctrl.signal });
        const latencyMs = Date.now() - t0;
        if (res.status === 401 || res.status === 403) return { ok: false, latencyMs, error: `鉴权失败（${res.status}）` };
        if (res.status === 404) return { ok: true, latencyMs, detail: `地址可达（${latencyMs}ms）` };
        if (!res.ok) return { ok: false, latencyMs, error: `HTTP ${res.status}` };
        return { ok: true, latencyMs, detail: `连接成功 · ${latencyMs}ms` };
      } catch (e) {
        return { ok: false, error: e && e.name === 'AbortError' ? '连接超时（8 秒）' : (e && e.message) || String(e) };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: true, detail: '使用本机 Claude Code 默认配置' };
  }
  if (provider.kind === 'codex') return { ok: true, detail: '由 Codex CLI 使用（模型由 CLI 配置决定）' };
  if (provider.kind === 'antigravity') return { ok: true, detail: '由 Antigravity 使用' };
  if (provider.kind === 'custom-cli') {
    const engine = provider.engineId ? store.getCustomEngine(provider.engineId) : null;
    if (!engine) return { ok: false, error: '关联的自定义 CLI 引擎不存在' };
    const fs = require('fs');
    return fs.existsSync(engine.command || '')
      ? { ok: true, detail: '可执行文件存在' }
      : { ok: false, error: '可执行文件不存在：' + (engine.command || '') };
  }
  return { ok: true, detail: '无需测试' };
}

// schema v5 迁移：把旧的单引擎配置与自定义引擎复制成供应商，不删除原字段。
function migrateLegacy(settings) {
  const providers = [];
  const claude = settings.claude || {};
  if (claude.baseUrl || claude.authToken || claude.model) {
    const id = 'legacy-claude';
    let keyRef = '';
    if (claude.authToken) {
      keyRef = secretRef(id);
      secrets.setKey(keyRef, claude.authToken);
    }
    providers.push(
      normalizeProvider({
        id,
        name: '默认 Claude 配置',
        kind: 'claude',
        baseUrl: claude.baseUrl || '',
        model: claude.model || '',
        keyRef,
        priority: 0,
        failover: true,
        enabled: true
      })
    );
  }
  const codex = settings.codex || {};
  if (codex.enabled !== false) {
    providers.push(
      normalizeProvider({
        id: 'legacy-codex',
        name: '默认 Codex 配置',
        kind: 'codex',
        priority: 10,
        failover: false,
        enabled: true
      })
    );
  }
  for (const engine of Array.isArray(settings.customEngines) ? settings.customEngines : []) {
    if (!engine || !engine.id) continue;
    const id = `legacy-engine-${engine.id}`;
    let keyRef = '';
    if (engine.apiKey) {
      keyRef = secretRef(id);
      secrets.setKey(keyRef, engine.apiKey);
    }
    providers.push(
      normalizeProvider({
        id,
        name: engine.name || '自定义引擎',
        kind: engine.type === 'cli' ? 'custom-cli' : 'openai-http',
        engineId: engine.id,
        baseUrl: engine.baseUrl || '',
        model: engine.model || '',
        keyRef,
        priority: 20,
        failover: false,
        enabled: engine.enabled !== false,
        createdAt: engine.createdAt
      })
    );
  }
  return { providers, migrated: true };
}

async function fetchModels({ baseUrl, apiKey, providerId } = {}) {
  let key = String(apiKey || '').trim();
  if (!key && providerId) {
    const existing = getProvider(providerId);
    if (existing && existing.keyRef) key = secrets.getKey(existing.keyRef) || '';
  }
  let base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请先填写 API 请求地址');
  if (base.toLowerCase().includes('deepseek.com/anthropic')) {
    base = 'https://api.deepseek.com/v1';
  }
  const url = /\/v\d+$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: key ? { Authorization: `Bearer ${key}`, 'x-api-key': key } : {},
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    const list = Array.isArray(data.data)
      ? data.data.map((m) => String(m.id || '')).filter(Boolean)
      : Array.isArray(data.models)
      ? data.models.map((m) => String(m.id || m.name || '')).filter(Boolean)
      : [];
    return { ok: true, models: list.slice(0, 40) };
  } finally {
    clearTimeout(timer);
  }
}

async function probeUrl({ baseUrl, apiKey, providerId, kind } = {}) {
  let key = String(apiKey || '').trim();
  if (!key && providerId) {
    const existing = getProvider(providerId);
    if (existing && existing.keyRef) key = secrets.getKey(existing.keyRef) || '';
  }
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return { ok: false, error: '请先填写 API 请求地址' };
  const t0 = Date.now();
  if (base.toLowerCase().includes('deepseek.com') && key) {
    const bal = await queryBalance({ baseUrl: base, name: 'deepseek', apiKey: key });
    const latencyMs = Date.now() - t0;
    if (bal && bal.ok) {
      return {
        ok: true,
        latencyMs,
        balance: bal,
        detail: `连接成功 · ${latencyMs}ms · 余额 ${bal.totalBalance} ${bal.currency}`
      };
    }
    if (bal && (bal.status === 401 || bal.status === 403)) {
      return { ok: false, latencyMs, error: `鉴权失败（${bal.status}）` };
    }
  }
  const url = /\/v\d+$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const headers = { 'anthropic-version': '2023-06-01' };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
      headers['x-api-key'] = key;
    }
    const res = await fetch(url, { headers, signal: ctrl.signal });
    const latencyMs = Date.now() - t0;
    if (res.status === 401 || res.status === 403) return { ok: false, latencyMs, error: `鉴权失败（${res.status}）` };
    if (res.status === 404) return { ok: true, latencyMs, detail: `地址可达（${latencyMs}ms）` };
    if (!res.ok) return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    return { ok: true, latencyMs, detail: `连接成功 · ${latencyMs}ms` };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? '连接超时（8 秒）' : (e && e.message) || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

function resetHealth(id) {
  const map = { ...(store.settings().providerHealth || {}) };
  delete map[id];
  store.updateSettings({ providerHealth: map });
  return map;
}

module.exports = {
  KINDS,
  HTTP_KINDS,
  kindOfBot,
  normalizeProvider,
  listProviders,
  publicList,
  publicProvider,
  getProvider,
  withSecret,
  getForBot,
  addProvider,
  updateProvider,
  removeProvider,
  secretRef,
  healthFor,
  isCircuitOpen,
  markHealth,
  candidatesFor,
  claudeOverride,
  customEngineFor,
  testProvider,
  queryBalance,
  fetchModels,
  probeUrl,
  resetHealth,
  migrateLegacy
};

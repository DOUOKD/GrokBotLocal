// CC Switch 一键迁移与本机 CLI 配置同步模块：
// 只读读取 ~/.cc-switch/cc-switch.db，将供应商/密钥/模型映射/提示词/MCP 完整导入 GrokBot Local。
const fs = require('fs');
const path = require('path');
const store = require('./store.cjs');
const providers = require('./providers.cjs');
const secrets = require('./secrets.cjs');
const gateway = require('./gateway.cjs');

function ccDbPath() {
  return path.join(store.userHome(), '.cc-switch', 'cc-switch.db');
}

function openCcDb() {
  const p = ccDbPath();
  if (!fs.existsSync(p)) return null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(p, { readOnly: true });
  } catch (e) {
    return null;
  }
}

function extractCodexBaseUrl(tomlText) {
  const m = /base_url\s*=\s*["']([^"']+)["']/i.exec(String(tomlText || ''));
  return m ? m[1].trim() : '';
}

function extractCodexModel(tomlText) {
  const m = /model\s*=\s*["']([^"']+)["']/i.exec(String(tomlText || ''));
  return m ? m[1].trim() : '';
}

function importFromCcSwitch() {
  const db = openCcDb();
  if (!db) {
    throw new Error('未在本机检测到 ~/.cc-switch/cc-switch.db');
  }
  let importedProviders = 0;
  let importedPrompts = 0;
  let importedMcps = 0;
  const activeProviders = { ...(store.settings().gateway?.activeProviders || {}) };

  try {
    // 1. 导入供应商
    const rows = db.prepare('SELECT * FROM providers ORDER BY sort_index ASC').all();
    for (const r of rows) {
      if (r.category === 'official') continue;
      let cfg = {};
      try {
        cfg = JSON.parse(r.settings_config || '{}');
      } catch (e) {}

      let kind = '';
      let baseUrl = '';
      let apiKey = '';
      let model = '';
      let modelMap = { sonnet: '', opus: '', haiku: '' };

      if (r.app_type === 'claude') {
        kind = 'claude';
        const env = cfg.env || {};
        baseUrl = env.ANTHROPIC_BASE_URL || '';
        apiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '';
        model = env.ANTHROPIC_MODEL || '';
        modelMap = {
          sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL || env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME || '',
          opus: env.ANTHROPIC_DEFAULT_OPUS_MODEL || env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME || '',
          haiku: env.ANTHROPIC_DEFAULT_HAIKU_MODEL || env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME || ''
        };
      } else if (r.app_type === 'codex') {
        kind = 'codex';
        const auth = cfg.auth || {};
        apiKey = auth.OPENAI_API_KEY || '';
        baseUrl = extractCodexBaseUrl(cfg.config) || (r.website_url && r.website_url.includes('deepseek') ? 'https://api.deepseek.com' : '');
        model = extractCodexModel(cfg.config);
      } else {
        continue;
      }

      if (!apiKey && !baseUrl) continue;
      const targetId = `ccs-${r.app_type}-${String(r.id).slice(0, 12)}`;
      const existing = providers.getProvider(targetId);
      const payload = {
        id: targetId,
        name: `${r.name} (CC Switch)`,
        kind,
        baseUrl,
        model,
        modelMap,
        apiKey: apiKey || undefined,
        websiteUrl: r.website_url || '',
        source: 'cc-switch',
        costMultiplier: Number(r.cost_multiplier) || 1,
        priority: Number(r.sort_index) || 0,
        failover: true,
        enabled: true
      };
      if (existing) providers.updateProvider(targetId, payload);
      else providers.addProvider(payload);
      importedProviders += 1;

      if (Number(r.is_current) === 1 && (kind === 'claude' || kind === 'codex')) {
        activeProviders[kind] = targetId;
      }
    }

    // 2. 导入提示词预设
    const promptRows = db.prepare('SELECT id, name, description, content FROM prompts').all();
    const curPresets = Array.isArray(store.settings().promptPresets) ? [...store.settings().promptPresets] : [];
    for (const p of promptRows) {
      const pid = `ccs:${p.id}`;
      if (!curPresets.some((x) => x.id === pid || x.name === p.name)) {
        curPresets.push({
          id: pid,
          name: p.name || 'CC Switch 预设',
          description: p.description || '',
          content: p.content || '',
          source: 'cc-switch'
        });
        importedPrompts += 1;
      }
    }

    // 3. 导入 MCP 服务
    const mcpRows = db.prepare('SELECT id, name, description, server_config, enabled_claude, enabled_codex FROM mcp_servers').all();
    const curMcps = Array.isArray(store.settings().mcpServers) ? [...store.settings().mcpServers] : [];
    for (const m of mcpRows) {
      const mid = `ccs-mcp:${m.id}`;
      if (!curMcps.some((x) => x.id === mid || x.name === m.name)) {
        let serverConfig = {};
        try {
          serverConfig = typeof m.server_config === 'string' ? JSON.parse(m.server_config) : (m.server_config || {});
        } catch (e) {}
        curMcps.push({
          id: mid,
          name: m.name || '未命名 MCP',
          description: m.description || '',
          command: serverConfig.command || '',
          args: Array.isArray(serverConfig.args) ? serverConfig.args : [],
          url: serverConfig.url || '',
          enabledClaude: Boolean(m.enabled_claude),
          enabledCodex: Boolean(m.enabled_codex),
          source: 'cc-switch'
        });
        importedMcps += 1;
      }
    }

    const gw = store.settings().gateway || {};
    store.updateSettings({
      promptPresets: curPresets,
      mcpServers: curMcps,
      gateway: { ...gw, activeProviders }
    });

    return { ok: true, importedProviders, importedPrompts, importedMcps, activeProviders };
  } finally {
    try {
      db.close();
    } catch (e) {}
  }
}

function syncCliConfig(kind, providerId) {
  const p = providerId ? providers.withSecret(providers.getProvider(providerId)) : null;
  const gw = gateway.status();
  const mode = (gw.modes && gw.modes[kind]) || 'direct';

  if (kind === 'claude') {
    const file = path.join(store.userHome(), '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let data = {};
    if (fs.existsSync(file)) {
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (e) {}
    }
    const env = { ...(data.env || {}) };
    if ((mode === 'route' || mode === 'aggregate') && gw.running && gw.url) {
      env.ANTHROPIC_BASE_URL = gw.url;
      env.ANTHROPIC_AUTH_TOKEN = 'GROKBOT_GATEWAY';
      if (p && p.model) env.ANTHROPIC_MODEL = p.model;
    } else if (p) {
      if (p.baseUrl) env.ANTHROPIC_BASE_URL = p.baseUrl;
      if (p.apiKey) env.ANTHROPIC_AUTH_TOKEN = p.apiKey;
      if (p.model) env.ANTHROPIC_MODEL = p.model;
    }
    data.env = env;
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    return { ok: true, file };
  }

  if (kind === 'codex' && p && p.apiKey) {
    const authFile = path.join(store.userHome(), '.codex', 'auth.json');
    fs.mkdirSync(path.dirname(authFile), { recursive: true });
    let auth = {};
    if (fs.existsSync(authFile)) {
      try {
        auth = JSON.parse(fs.readFileSync(authFile, 'utf8'));
      } catch (e) {}
    }
    auth.OPENAI_API_KEY = p.apiKey;
    fs.writeFileSync(authFile, JSON.stringify(auth, null, 2), 'utf8');
    return { ok: true, file: authFile };
  }

  return { ok: false, error: '当前类型无需写入 CLI 配置' };
}

function sanitizeEnv(env) {
  if (!env || typeof env !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/(key|token|secret|auth|password|cookie|bearer)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

function exportShareBundle() {
  const s = store.settings();
  const provs = providers.listProviders().map((p) => ({
    name: p.name,
    kind: p.kind,
    baseUrl: p.baseUrl,
    model: p.model,
    models: p.models || [],
    modelMap: p.modelMap || { sonnet: '', opus: '', haiku: '' },
    modelEntries: p.modelEntries || [],
    systemPrompt: p.systemPrompt || '',
    websiteUrl: p.websiteUrl || '',
    notes: p.notes || '',
    priority: p.priority || 0,
    failover: p.failover !== false,
    enabled: p.enabled !== false,
    env: sanitizeEnv(p.env)
  }));
  const presets = (Array.isArray(s.promptPresets) ? s.promptPresets : []).map((p) => ({
    name: p.name,
    description: p.description || '',
    content: p.content || ''
  }));
  const mcps = (Array.isArray(s.mcpServers) ? s.mcpServers : []).map((m) => ({
    name: m.name,
    description: m.description || '',
    command: m.command || '',
    args: Array.isArray(m.args) ? m.args : [],
    url: m.url || '',
    enabledClaude: Boolean(m.enabledClaude),
    enabledCodex: Boolean(m.enabledCodex)
  }));
  const customEngines = (Array.isArray(s.customEngines) ? s.customEngines : []).map((ce) => ({
    name: ce.name,
    type: ce.type,
    command: ce.type === 'cli' ? ce.command || '' : '',
    argsTemplate: ce.argsTemplate || '',
    baseUrl: ce.baseUrl || '',
    model: ce.model || '',
    apiFormat: ce.apiFormat || 'openai',
    enabled: ce.enabled !== false
  }));
  let appVersion = '1.7.0';
  try {
    appVersion = require('../package.json').version || appVersion;
  } catch (e) {}
  return {
    format: 'grokbot-share-v1',
    version: appVersion,
    exportedAt: new Date().toISOString(),
    sanitized: true,
    providers: provs,
    promptPresets: presets,
    mcpServers: mcps,
    customEngines
  };
}

function importShareBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || bundle.format !== 'grokbot-share-v1') {
    throw new Error('无效的配置包格式（需要 grokbot-share-v1 JSON）');
  }
  const existingProviders = providers.listProviders();
  let importedProviders = 0;
  for (const p of Array.isArray(bundle.providers) ? bundle.providers : []) {
    if (!p || !p.name) continue;
    const dup = existingProviders.find((x) => x.name === p.name && x.kind === p.kind);
    if (dup) continue;
    providers.addProvider({
      name: p.name,
      kind: p.kind,
      baseUrl: p.baseUrl || '',
      model: p.model || '',
      models: Array.isArray(p.models) ? p.models : [],
      modelMap: p.modelMap || {},
      modelEntries: Array.isArray(p.modelEntries) ? p.modelEntries : [],
      systemPrompt: p.systemPrompt || '',
      websiteUrl: p.websiteUrl || '',
      notes: p.notes || '',
      priority: Number(p.priority) || 0,
      failover: p.failover !== false,
      enabled: p.enabled !== false,
      env: sanitizeEnv(p.env),
      source: 'share-import'
    });
    importedProviders += 1;
  }

  const s = store.settings();
  const curPresets = Array.isArray(s.promptPresets) ? [...s.promptPresets] : [];
  let importedPrompts = 0;
  for (const pr of Array.isArray(bundle.promptPresets) ? bundle.promptPresets : []) {
    if (!pr || !pr.name || !pr.content) continue;
    if (curPresets.some((x) => x.name === pr.name)) continue;
    curPresets.push({
      id: `share_pr_${Date.now()}_${importedPrompts}`,
      name: String(pr.name).slice(0, 60),
      description: String(pr.description || ''),
      content: String(pr.content),
      source: 'share-import'
    });
    importedPrompts += 1;
  }

  const curMcps = Array.isArray(s.mcpServers) ? [...s.mcpServers] : [];
  let importedMcps = 0;
  for (const m of Array.isArray(bundle.mcpServers) ? bundle.mcpServers : []) {
    if (!m || !m.name) continue;
    if (curMcps.some((x) => x.name === m.name)) continue;
    curMcps.push({
      id: `share_mcp_${Date.now()}_${importedMcps}`,
      name: String(m.name).slice(0, 60),
      description: String(m.description || ''),
      command: String(m.command || ''),
      args: Array.isArray(m.args) ? m.args : [],
      url: String(m.url || ''),
      enabledClaude: Boolean(m.enabledClaude),
      enabledCodex: Boolean(m.enabledCodex),
      source: 'share-import'
    });
    importedMcps += 1;
  }

  let importedEngines = 0;
  const curEngines = store.listCustomEngines();
  for (const ce of Array.isArray(bundle.customEngines) ? bundle.customEngines : []) {
    if (!ce || !ce.name) continue;
    if (curEngines.some((x) => x.name === ce.name)) continue;
    store.addCustomEngine({
      name: ce.name,
      type: ce.type === 'cli' ? 'cli' : 'openai-http',
      command: ce.type === 'cli' ? ce.command || '' : '',
      argsTemplate: ce.argsTemplate || '',
      baseUrl: ce.baseUrl || '',
      model: ce.model || '',
      apiFormat: ce.apiFormat || 'openai',
      enabled: ce.enabled !== false
    });
    importedEngines += 1;
  }

  store.updateSettings({
    promptPresets: curPresets,
    mcpServers: curMcps
  });

  return { ok: true, importedProviders, importedPrompts, importedMcps, importedEngines };
}

module.exports = {
  importFromCcSwitch,
  syncCliConfig,
  exportShareBundle,
  importShareBundle
};

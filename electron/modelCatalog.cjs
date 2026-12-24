const fs = require('fs');
const path = require('path');
const store = require('./store.cjs');
const providers = require('./providers.cjs');
const gateway = require('./gateway.cjs');
const antigravity = require('./engines/antigravity.cjs');
const claudeEngine = require('./engines/claude.cjs');
const localModels = require('./localModels.cjs');

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);
const STANDARD_TIERS = [
  { id: 'low', label: '浅层 Low', shortLabel: 'Low' },
  { id: 'medium', label: '均衡 Med', shortLabel: 'Med' },
  { id: 'high', label: '深度 High', shortLabel: 'High' }
];
const remoteModelsCache = new Map();

function cleanModelId(v) {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return s || null;
}

function cleanEffort(v) {
  const s = v === null || v === undefined ? '' : String(v).trim().toLowerCase();
  return VALID_EFFORTS.has(s) ? s : null;
}

function resolveEffectiveModelAndEffort(
  bot,
  { group = null, thread = null, groupThread = null, provider = null, explicitModel = null, explicitEffort = null } = {}
) {
  const botId = bot && bot.id ? bot.id : '';
  let model = cleanModelId(explicitModel);
  let source = model ? 'explicit' : 'default';

  if (group) {
    const gtMap = groupThread && groupThread.groupModelOverrides && typeof groupThread.groupModelOverrides === 'object'
      ? groupThread.groupModelOverrides
      : null;
    const gMap = group.groupModelOverrides && typeof group.groupModelOverrides === 'object'
      ? group.groupModelOverrides
      : null;
    const gtOv = botId && gtMap ? gtMap[botId] : null;
    const gOv = botId && gMap ? gMap[botId] : null;

    if (!model && gtOv && cleanModelId(gtOv.model)) {
      model = cleanModelId(gtOv.model);
      source = 'group_thread';
    }
    if (!model && gOv && cleanModelId(gOv.model)) {
      model = cleanModelId(gOv.model);
      source = 'group';
    }
    if (!model && bot && cleanModelId(bot.model)) {
      model = cleanModelId(bot.model);
      source = 'bot';
    }
    if (!model && provider && cleanModelId(provider.model)) {
      model = cleanModelId(provider.model);
      source = 'provider';
    }

    const effort =
      cleanEffort(explicitEffort) ||
      cleanEffort(gtOv && gtOv.effort) ||
      cleanEffort(gOv && gOv.effort) ||
      cleanEffort(bot && bot.effort) ||
      cleanEffort(group && group.effort) ||
      'high';

    return { model, effort, source };
  }

  if (!model && thread && cleanModelId(thread.model)) {
    model = cleanModelId(thread.model);
    source = 'thread';
  }
  if (!model && bot && cleanModelId(bot.model)) {
    model = cleanModelId(bot.model);
    source = 'bot';
  }
  if (!model && provider && cleanModelId(provider.model)) {
    model = cleanModelId(provider.model);
    source = 'provider';
  }

  const effort =
    cleanEffort(explicitEffort) ||
    cleanEffort(thread && thread.effort) ||
    cleanEffort(bot && bot.effort) ||
    'high';

  return { model, effort, source };
}

function addUniqueModel(list, seen, item) {
  if (!item || !item.id) return;
  const id = String(item.id).trim();
  if (!id || seen.has(id)) return;
  seen.add(id);
  list.push({
    id,
    label: item.label ? String(item.label).trim() : id,
    group: item.group || '可用模型',
    description: item.description || '',
    badge: item.badge || undefined,
    tiers: Array.isArray(item.tiers) && item.tiers.length ? item.tiers : STANDARD_TIERS.slice(),
    defaultTier: item.defaultTier || 'high',
    rawIds: Array.isArray(item.rawIds) ? item.rawIds : undefined,
    source: item.source || 'preset'
  });
}

function readCodexTomlInfo() {
  try {
    const file = path.join(store.userHome(), '.codex', 'config.toml');
    if (!fs.existsSync(file)) return { model: '', baseUrl: '' };
    const text = fs.readFileSync(file, 'utf8');
    const mm = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(text);
    const bm = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(text);
    return {
      model: mm ? mm[1].trim() : '',
      baseUrl: bm ? bm[1].trim() : ''
    };
  } catch (e) {
    return { model: '', baseUrl: '' };
  }
}

function readCodexCatalogJson() {
  try {
    const file = path.join(store.userHome(), '.codex', 'cc-switch-model-catalog.json');
    if (!fs.existsSync(file)) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const raw = Array.isArray(data)
      ? data
      : Array.isArray(data && data.models)
      ? data.models
      : Array.isArray(data && data.data)
      ? data.data
      : [];
    return raw
      .map((x) => {
        if (typeof x === 'string') return { id: x, label: x };
        if (x && typeof x === 'object') {
          const id = x.id || x.slug || x.model || x.name || '';
          const label = x.display_name || x.displayName || x.name || id;
          return id ? { id: String(id), label: String(label) } : null;
        }
        return null;
      })
      .filter(Boolean);
  } catch (e) {
    return [];
  }
}

async function fetchRemoteModelsSafe({ cacheKey, baseUrl, apiKey, providerId, forceRefresh = false }) {
  if (!baseUrl && !providerId) return [];
  const cached = remoteModelsCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.at < 60000) {
    return cached.items;
  }
  const items = [];
  const tryOpenAI = async () => {
    const r = await Promise.race([
      providers.fetchModels({ baseUrl, apiKey, providerId }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500))
    ]);
    if (r && Array.isArray(r.models)) return r.models;
    return [];
  };
  try {
    if (baseUrl && localModels.isLocalUrl(baseUrl) && /:11434\b/i.test(baseUrl)) {
      const ollama = await localModels.probeOllama(baseUrl);
      if (ollama && ollama.running && Array.isArray(ollama.models)) {
        for (const m of ollama.models) {
          if (m && (m.name || m.model)) items.push(String(m.name || m.model));
        }
      }
    }
    if (!items.length && baseUrl) {
      const list = await tryOpenAI();
      for (const m of list) {
        if (m) items.push(String(m));
      }
    }
  } catch (e) {}
  remoteModelsCache.set(cacheKey, { items, at: Date.now() });
  return items;
}

function appendProviderModels(list, seen, provider, groupName = '供应商配置') {
  if (!provider) return;
  if (provider.model) {
    addUniqueModel(list, seen, {
      id: provider.model,
      label: provider.model,
      group: groupName,
      badge: '主模型',
      description: `${provider.name || '当前供应商'} 默认模型`,
      source: 'provider'
    });
  }
  if (Array.isArray(provider.modelEntries)) {
    for (const entry of provider.modelEntries) {
      if (!entry || !entry.model) continue;
      addUniqueModel(list, seen, {
        id: entry.model,
        label: entry.label || entry.model,
        group: groupName,
        description: `${provider.name || '供应商'}预设条目（${entry.model}）`,
        source: 'provider'
      });
    }
  }
  if (Array.isArray(provider.models)) {
    for (const m of provider.models) {
      if (!m) continue;
      addUniqueModel(list, seen, {
        id: m,
        label: m,
        group: groupName,
        description: `${provider.name || '供应商'}可用模型`,
        source: 'provider'
      });
    }
  }
}

async function listModels({ botId = '', engine = '', providerId = '', forceRefresh = false } = {}) {
  const bots = store.listBots();
  const bot = botId ? bots.find((b) => b.id === botId) : null;
  const effEngine = engine || (bot && bot.engine) || 'claude';
  const settings = store.settings();

  // 1. Antigravity
  if (effEngine === 'antigravity') {
    const res = await antigravity.listModels({ forceRefresh });
    const configuredDefault =
      (Array.isArray(settings.models) && settings.models[0]) || 'gemini-4-hydrogen-xhigh';
    const agyCli = require('./engines/agyCli.cjs');
    const split = agyCli.splitBaseAndTier ? agyCli.splitBaseAndTier(configuredDefault) : { baseModel: configuredDefault, tier: '' };
    const defaultDesc = split.tier
      ? `${split.baseModel} (${split.tier})`
      : split.baseModel || 'gemini-4-hydrogen (xhigh)';
    return {
      engine: 'antigravity',
      defaultLabel: `跟随全局默认（${defaultDesc}）`,
      items: Array.isArray(res && res.items) ? res.items : [],
      source: (res && res.source) || 'fallback',
      updatedAt: (res && res.updatedAt) || Date.now()
    };
  }

  // 解析当前 Bot 关联供应商 / 网关激活供应商
  const explicitProvId = providerId || (bot && bot.providerId) || '';
  const boundProv = explicitProvId ? providers.withSecret(providers.getProvider(explicitProvId)) : null;

  // 2. Claude
  if (effEngine === 'claude') {
    const cfg = (settings && settings.claude) || {};
    const gwStatus = gateway.status();
    const gwProvId = gwStatus.activeProviders && gwStatus.activeProviders.claude;
    const activeProv = boundProv || (gwProvId ? providers.withSecret(providers.getProvider(gwProvId)) : null);
    const useCcSwitch = !activeProv && cfg.mode !== 'custom';
    const ccInfo = useCcSwitch ? await claudeEngine.inspectCcSwitch().catch(() => null) : null;

    const list = [];
    const seen = new Set();

    appendProviderModels(list, seen, activeProv, activeProv ? `供应商 · ${activeProv.name}` : '供应商配置');

    const mapObj = (activeProv && activeProv.modelMap) || {};
    const aliasDefs = [
      ['sonnet', 'Claude Sonnet（别名）', mapObj.sonnet ? `当前映射：${mapObj.sonnet}` : '均衡速度与代码质量，Claude CLI 原生别名'],
      ['opus', 'Claude Opus（别名）', mapObj.opus ? `当前映射：${mapObj.opus}` : '最强深度推理与架构设计，Claude CLI 原生别名'],
      ['haiku', 'Claude Haiku（别名）', mapObj.haiku ? `当前映射：${mapObj.haiku}` : '极速响应与轻量任务，Claude CLI 原生别名']
    ];
    for (const [id, label, description] of aliasDefs) {
      addUniqueModel(list, seen, { id, label, group: 'Claude CLI 档位', description, source: 'alias' });
    }

    if (cfg.model) {
      addUniqueModel(list, seen, {
        id: cfg.model,
        label: cfg.model,
        group: '全局 Claude 配置',
        badge: '全局设置',
        description: '来自「设置 → Claude 引擎」默认模型',
        source: 'settings'
      });
    }

    const probeUrl = (activeProv && activeProv.baseUrl) || (!useCcSwitch ? cfg.baseUrl : '');
    const probeKey = (activeProv && activeProv.apiKey) || (!useCcSwitch ? cfg.authToken : '');
    if (probeUrl && probeKey) {
      const fetched = await fetchRemoteModelsSafe({
        cacheKey: `claude:${activeProv ? activeProv.id : 'settings'}:${probeUrl}`,
        baseUrl: probeUrl,
        apiKey: probeKey,
        providerId: activeProv ? activeProv.id : '',
        forceRefresh
      });
      for (const m of fetched) {
        addUniqueModel(list, seen, {
          id: m,
          label: m,
          group: '接口拉取模型',
          description: '从当前 API /models 端点动态发现',
          source: 'remote'
        });
      }
    }

    for (const [id, label, desc] of [
      ['claude-opus-4-6', 'Claude Opus 4.6', 'Anthropic 旗舰深度推理型号'],
      ['claude-sonnet-4-6', 'Claude Sonnet 4.6', 'Anthropic 均衡主力开发型号'],
      ['claude-haiku-4-5', 'Claude Haiku 4.5', 'Anthropic 轻量高速型号']
    ]) {
      addUniqueModel(list, seen, { id, label, group: '常用官方模型 ID', description: desc, source: 'preset' });
    }

    let defaultLabel = '跟随默认配置';
    if (boundProv) {
      defaultLabel = `跟随独立供应商（${boundProv.model || boundProv.name}）`;
    } else if (activeProv) {
      defaultLabel = `跟随网关默认（${activeProv.model || activeProv.name}）`;
    } else if (useCcSwitch) {
      defaultLabel = `跟随 CC Switch（${(ccInfo && ccInfo.mappedModel) || '自动路由'}）`;
    } else if (cfg.model) {
      defaultLabel = `跟随全局设置（${cfg.model}）`;
    }

    return {
      engine: 'claude',
      defaultLabel,
      items: list,
      source: 'catalog',
      updatedAt: Date.now()
    };
  }

  // 3. Codex
  if (effEngine === 'codex') {
    const gwStatus = gateway.status();
    const gwProvId = gwStatus.activeProviders && gwStatus.activeProviders.codex;
    const activeProv = boundProv || (gwProvId ? providers.withSecret(providers.getProvider(gwProvId)) : null);
    const toml = readCodexTomlInfo();
    const catalogItems = readCodexCatalogJson();

    const list = [];
    const seen = new Set();

    appendProviderModels(list, seen, activeProv, activeProv ? `供应商 · ${activeProv.name}` : '供应商配置');

    if (toml.model) {
      addUniqueModel(list, seen, {
        id: toml.model,
        label: toml.model,
        group: '本机 Codex CLI 配置',
        badge: '当前 CLI 默认',
        description: '读取自 ~/.codex/config.toml',
        source: 'codex-toml'
      });
    }

    for (const c of catalogItems) {
      addUniqueModel(list, seen, {
        id: c.id,
        label: c.label,
        group: 'Codex 本地模型目录',
        description: '读取自 ~/.codex/cc-switch-model-catalog.json',
        source: 'codex-catalog'
      });
    }

    const probeUrl = (activeProv && activeProv.baseUrl) || toml.baseUrl;
    const probeKey = (activeProv && activeProv.apiKey) || '';
    if (probeUrl && probeKey) {
      const fetched = await fetchRemoteModelsSafe({
        cacheKey: `codex:${activeProv ? activeProv.id : 'toml'}:${probeUrl}`,
        baseUrl: probeUrl,
        apiKey: probeKey,
        providerId: activeProv ? activeProv.id : '',
        forceRefresh
      });
      for (const m of fetched) {
        addUniqueModel(list, seen, {
          id: m,
          label: m,
          group: '接口拉取模型',
          description: '从 Codex 接口 /models 动态发现',
          source: 'remote'
        });
      }
    }

    for (const [id, label, desc] of [
      ['gpt-5.4', 'GPT-5.4', 'OpenAI 旗舰通用与推理型号'],
      ['gpt-5.3-codex', 'GPT-5.3 Codex', '专精软件工程与命令行代理型号'],
      ['gpt-5.2-codex', 'GPT-5.2 Codex', '稳定代码执行型号'],
      ['o3', 'OpenAI o3', '深度高强度推理型号'],
      ['deepseek-chat', 'DeepSeek Chat', 'DeepSeek 通用高速模型'],
      ['deepseek-reasoner', 'DeepSeek Reasoner', 'DeepSeek 深度思考模型']
    ]) {
      addUniqueModel(list, seen, { id, label, group: '常用模型预设', description: desc, source: 'preset' });
    }

    const defaultLabel = boundProv
      ? `跟随独立供应商（${boundProv.model || boundProv.name}）`
      : activeProv
      ? `跟随网关默认（${activeProv.model || activeProv.name}）`
      : toml.model
      ? `跟随本机 Codex CLI（${toml.model}）`
      : '跟随 Codex CLI 默认';

    return {
      engine: 'codex',
      defaultLabel,
      items: list,
      source: 'catalog',
      updatedAt: Date.now()
    };
  }

  // 4. Custom engine (custom:<id>)
  const customId = String(effEngine).startsWith('custom:') ? effEngine.slice('custom:'.length) : '';
  const cfg = customId ? store.getCustomEngine(customId) : null;
  const gwStatus = gateway.status();
  const gwProvId = gwStatus.activeProviders && gwStatus.activeProviders.http;
  const activeProv = boundProv || (gwProvId ? providers.withSecret(providers.getProvider(gwProvId)) : null);

  const list = [];
  const seen = new Set();

  if (cfg && cfg.model) {
    addUniqueModel(list, seen, {
      id: cfg.model,
      label: cfg.model,
      group: cfg.name || '引擎默认',
      badge: '引擎默认',
      description: '当前自定义引擎配置的默认模型',
      source: 'custom-engine'
    });
  }
  appendProviderModels(list, seen, activeProv, activeProv ? `供应商 · ${activeProv.name}` : '供应商配置');

  if (cfg && Array.isArray(cfg.fallbacks)) {
    for (const fb of cfg.fallbacks) {
      if (fb && fb.model) {
        addUniqueModel(list, seen, {
          id: fb.model,
          label: fb.model,
          group: '备用线路模型',
          description: fb.label ? `备用节点：${fb.label}` : '自定义引擎备用模型',
          source: 'fallback'
        });
      }
    }
  }

  if (cfg && cfg.type !== 'cli') {
    const baseUrl = (activeProv && activeProv.baseUrl) || cfg.baseUrl || '';
    const apiKey = (activeProv && activeProv.apiKey) || cfg.apiKey || '';
    if (baseUrl) {
      const fetched = await fetchRemoteModelsSafe({
        cacheKey: `custom:${customId}:${baseUrl}`,
        baseUrl,
        apiKey,
        providerId: activeProv ? activeProv.id : '',
        forceRefresh
      });
      for (const m of fetched) {
        addUniqueModel(list, seen, {
          id: m,
          label: m,
          group: localModels.isLocalUrl(baseUrl) ? '本机实盘发现模型' : '接口发现模型',
          description: localModels.isLocalUrl(baseUrl) ? '来自本机 Ollama / OpenAI 兼容端口' : '从接口 /models 自动拉取',
          source: 'remote'
        });
      }
    }
    if (/deepseek/i.test(baseUrl) || (cfg && /deepseek/i.test(cfg.name || ''))) {
      for (const [id, label, desc] of [
        ['deepseek-chat', 'deepseek-chat', 'DeepSeek V3 通用高速对话与代码'],
        ['deepseek-reasoner', 'deepseek-reasoner', 'DeepSeek R1/思考推理模型']
      ]) {
        addUniqueModel(list, seen, { id, label, group: 'DeepSeek 常用模型', description: desc, source: 'preset' });
      }
    }
  }

  const defaultLabel = boundProv
    ? `跟随独立供应商（${boundProv.model || boundProv.name}）`
    : cfg && cfg.model
    ? `跟随引擎配置（${cfg.model}）`
    : '跟随自定义引擎默认';

  return {
    engine: effEngine,
    defaultLabel,
    items: list,
    source: 'catalog',
    updatedAt: Date.now()
  };
}

function pickModelByHint(items, patterns, fallback = null) {
  for (const re of patterns) {
    const hit = items.find((it) => re.test(it.id));
    if (hit) return hit.id;
  }
  return fallback;
}

async function buildGroupPresetOverrides(group, mode, allBots) {
  if (!group || mode === 'default') return {};
  const members = (allBots || []).filter(
    (b) => b.kind !== 'group' && Array.isArray(group.memberIds) && group.memberIds.includes(b.id)
  );
  const overrides = {};
  for (const m of members) {
    const cat = await listModels({ botId: m.id, engine: m.engine, providerId: m.providerId || '' }).catch(() => ({
      items: []
    }));
    const items = Array.isArray(cat.items) ? cat.items : [];
    const eng = m.engine || 'claude';
    if (eng === 'antigravity') {
      if (mode === 'speed') {
        overrides[m.id] = {
          model: pickModelByHint(items, [/^gemini-helium$/i, /^gemini-4-hydrogen$/i], 'gemini-helium'),
          effort: 'low'
        };
      } else if (mode === 'balanced') {
        overrides[m.id] = {
          model: pickModelByHint(items, [/^gemini-4-hydrogen$/i, /^gemini-4-carbon$/i], 'gemini-4-hydrogen'),
          effort: 'high'
        };
      } else {
        overrides[m.id] = {
          model: pickModelByHint(items, [/^gemini-4-hydrogen$/i, /^gemini-4-neon$/i], 'gemini-4-hydrogen'),
          effort: 'xhigh'
        };
      }
      continue;
    }

    if (eng === 'claude') {
      const hasDeepSeek = items.some((it) => /deepseek/i.test(it.id));
      if (mode === 'speed') {
        overrides[m.id] = {
          model: hasDeepSeek
            ? pickModelByHint(items, [/^deepseek-chat$/i, /flash/i, /^haiku$/i], 'deepseek-chat')
            : pickModelByHint(items, [/^haiku$/i, /haiku/i], 'haiku'),
          effort: 'low'
        };
      } else if (mode === 'balanced') {
        overrides[m.id] = {
          model: hasDeepSeek
            ? pickModelByHint(items, [/^deepseek-chat$/i, /^sonnet$/i], null)
            : pickModelByHint(items, [/^sonnet$/i, /sonnet/i], 'sonnet'),
          effort: 'medium'
        };
      } else {
        overrides[m.id] = {
          model: hasDeepSeek
            ? pickModelByHint(items, [/^deepseek-reasoner$/i, /^opus$/i], 'deepseek-reasoner')
            : pickModelByHint(items, [/^opus$/i, /opus/i], 'opus'),
          effort: 'high'
        };
      }
      continue;
    }

    if (eng === 'codex') {
      if (mode === 'speed') {
        overrides[m.id] = {
          model: pickModelByHint(items, [/flash/i, /mini/i, /^deepseek-chat$/i], null),
          effort: 'low'
        };
      } else if (mode === 'balanced') {
        overrides[m.id] = {
          model: pickModelByHint(items, [/codex/i, /^gpt-5/i], null),
          effort: 'medium'
        };
      } else {
        overrides[m.id] = {
          model: pickModelByHint(items, [/^deepseek-reasoner$/i, /^gpt-5\.4$/i, /codex/i, /^o3$/i], null),
          effort: 'high'
        };
      }
      continue;
    }

    // Custom HTTP / Ollama / CLI
    if (mode === 'speed') {
      overrides[m.id] = {
        model: pickModelByHint(items, [/^deepseek-chat$/i, /flash/i, /mini/i, /:4b\b/i, /:8b\b/i, /:(?:1\.5|3|7)b\b/i], m.model || null),
        effort: 'low'
      };
    } else if (mode === 'balanced') {
      overrides[m.id] = {
        model: pickModelByHint(items, [/^deepseek-chat$/i, /coder/i], m.model || null),
        effort: 'medium'
      };
    } else {
      overrides[m.id] = {
        model: pickModelByHint(items, [/reasoner/i, /thinking/i, /\br1\b/i, /:32b\b/i, /:70b\b/i, /pro/i], m.model || null),
        effort: 'high'
      };
    }
  }
  return overrides;
}

module.exports = {
  resolveEffectiveModelAndEffort,
  listModels,
  buildGroupPresetOverrides,
  cleanModelId,
  cleanEffort
};

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const store = require('./store.cjs');
const providers = require('./providers.cjs');
const antigravity = require('./engines/antigravity.cjs');
const claudeEngine = require('./engines/claude.cjs');

function withTimeout(promise, ms, fallback) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function findInPathSync(names) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch (e) {}
    }
  }
  return '';
}

function whereAsync(names) {
  const direct = findInPathSync(names);
  if (direct) return Promise.resolve(direct);
  return new Promise((resolve) => {
    let idx = 0;
    const next = () => {
      if (idx >= names.length) {
        resolve('');
        return;
      }
      const name = names[idx++];
      execFile(
        'where.exe',
        [name],
        { encoding: 'utf8', timeout: 1500, windowsHide: true },
        (err, stdout) => {
          if (!err && stdout) {
            const first = stdout
              .split(/\r?\n/)
              .map((s) => s.trim())
              .find((p) => p && fs.existsSync(p));
            if (first) {
              resolve(first);
              return;
            }
          }
          next();
        }
      );
    };
    next();
  });
}

function findFirstExisting(candidates) {
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch (e) {}
  }
  return '';
}

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return null;
  }
}

function readCodexConfigInfo() {
  const file = path.join(store.userHome(), '.codex', 'config.toml');
  if (!fs.existsSync(file)) return { exists: false, provider: '', model: '', baseUrl: '' };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const providerMatch = /^\s*model_provider\s*=\s*["']([^"']+)["']/m.exec(raw);
    const modelMatch = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(raw);
    const urlMatch = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(raw);
    return {
      exists: true,
      provider: providerMatch ? providerMatch[1] : '',
      model: modelMatch ? modelMatch[1] : '',
      baseUrl: urlMatch ? urlMatch[1] : ''
    };
  } catch (e) {
    return { exists: false, provider: '', model: '', baseUrl: '' };
  }
}

function readDeepSeekKeyFromCcSwitchDb(dbPath) {
  if (!fs.existsSync(dbPath)) return '';
  let db = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT app_type, name, settings_config, is_current FROM providers WHERE settings_config LIKE '%deepseek%' OR name LIKE '%deepseek%' ORDER BY is_current DESC"
      )
      .all();
    // Prefer active claude/codex provider first
    rows.sort((a, b) => {
      const score = (r) => (r.is_current ? 10 : 0) + (r.app_type === 'claude' || r.app_type === 'codex' ? 5 : 0);
      return score(b) - score(a);
    });
    for (const r of rows) {
      try {
        const cfg = JSON.parse(r.settings_config || '{}');
        const env = cfg.env || {};
        const auth = cfg.auth || {};
        const key = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || auth.OPENAI_API_KEY || '';
        if (typeof key === 'string' && key.startsWith('sk-')) return key.trim();
      } catch (e) {}
    }
  } catch (e) {
    // Ignore SQLite lock / unsupported runtime errors gracefully
  } finally {
    try {
      if (db && typeof db.close === 'function') db.close();
    } catch (e) {}
  }
  return '';
}

function detectCcSwitch() {
  const dir = path.join(store.userHome(), '.cc-switch');
  const dbPath = path.join(dir, 'cc-switch.db');
  const liveState = readJsonSafe(path.join(dir, 'live-state.json'));
  const claudeSettings = readJsonSafe(path.join(store.userHome(), '.claude', 'settings.json'));
  const env = (claudeSettings && claudeSettings.env) || {};
  const baseUrl = String(env.ANTHROPIC_BASE_URL || '');
  const apiKey = String(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '');
  const model = String(env.ANTHROPIC_MODEL || '');
  const dbDeepSeekKey = readDeepSeekKeyFromCcSwitchDb(dbPath);
  const envDeepSeekKey = /deepseek/i.test(baseUrl) ? apiKey : '';
  const deepSeekKey = dbDeepSeekKey || envDeepSeekKey;
  return {
    installed: fs.existsSync(dbPath) || fs.existsSync(dir),
    proxyListening: /127\.0\.0\.1:15721|localhost:15721/i.test(baseUrl) || Boolean(liveState?.apps?.claude?.mode === 'proxy'),
    claudeBaseUrl: baseUrl,
    claudeModel: model,
    hasDeepSeekKey: Boolean(deepSeekKey),
    deepSeekKey,
    keySource: dbDeepSeekKey ? 'CC Switch 数据库' : envDeepSeekKey ? '~/.claude/settings.json' : '',
    liveState: Boolean(liveState)
  };
}

function detectDeepSeekHarness(home, localAppData) {
  const dshDir = path.join(home, '.dsh');
  const credFile = path.join(dshDir, '.credentials.yaml');
  let apiKey = '';
  try {
    if (fs.existsSync(credFile)) {
      const raw = fs.readFileSync(credFile, 'utf8');
      const m = /^\s*DEEPSEEK_API_KEY:\s*["']?([^\s"'\r\n]+)["']?/m.exec(raw);
      if (m && m[1]) apiKey = m[1].trim();
    }
  } catch (e) {}

  const appExe = findFirstExisting([
    'D:\\deepseek\\DeepSeek Harness.exe',
    path.join(localAppData, 'Programs', 'deepseek-harness', 'DeepSeek Harness.exe'),
    path.join(localAppData, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe')
  ]);

  return {
    installed: fs.existsSync(dshDir) || Boolean(appExe) || Boolean(apiKey),
    dshDirExists: fs.existsSync(dshDir),
    appExe,
    apiKey
  };
}

/**
 * Scan the local machine for installed AI Agents / CLIs / CC Switch configurations.
 * Non-blocking and timeout-guarded so it never stalls the UI.
 */
async function scanLocalAgents() {
  const home = store.userHome();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const npmBin = path.join(appData, 'npm');
  const scoopBin = path.join(home, 'scoop', 'shims');

  const ccSwitch = detectCcSwitch();
  const codexCfg = readCodexConfigInfo();
  const dshInfo = detectDeepSeekHarness(home, localAppData);

  const extraClis = [
    {
      key: 'opencode',
      name: 'OpenCode',
      role: '本地开源编程 Agent',
      color: '#0ea5e9',
      bins: ['opencode.exe', 'opencode.cmd', 'opencode'],
      extraPaths: [
        path.join(localAppData, 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe'),
        path.join(npmBin, 'opencode.cmd'),
        path.join(scoopBin, 'opencode.exe')
      ],
      argsTemplate: 'run "{{prompt}}"'
    },
    {
      key: 'gemini-cli',
      name: 'Gemini CLI',
      role: 'Google Gemini 终端助手',
      color: '#4f46e5',
      bins: ['gemini.cmd', 'gemini.exe', 'gemini'],
      extraPaths: [path.join(npmBin, 'gemini.cmd'), path.join(scoopBin, 'gemini.cmd')],
      argsTemplate: '-p "{{prompt}}"'
    },
    {
      key: 'aider',
      name: 'Aider',
      role: 'Git 结对编程助手',
      color: '#10b981',
      bins: ['aider.exe', 'aider'],
      extraPaths: [path.join(home, '.local', 'bin', 'aider.exe')],
      argsTemplate: '--message "{{prompt}}" --yes'
    }
  ];

  // Run all async probes & PATH lookups in parallel with strict timeouts
  const [agStatus, clStatus, claudePathRes, codexPathRes, dshCliRes, ...extraPathsRes] = await Promise.all([
    withTimeout(antigravity.status(), 2200, { available: false }),
    withTimeout(claudeEngine.status(), 2200, { available: false }),
    findFirstExisting([
      path.join(npmBin, 'claude.cmd'),
      path.join(npmBin, 'claude'),
      path.join(scoopBin, 'claude.exe'),
      'D:\\ClaudeCLI\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'
    ])
      ? Promise.resolve('')
      : whereAsync(['claude.exe', 'claude.cmd', 'claude']),
    findFirstExisting([
      store.settings().codex?.path || '',
      'D:\\Codex\\codex-x86_64-pc-windows-msvc.exe',
      path.join(npmBin, 'codex.cmd'),
      path.join(scoopBin, 'codex.exe'),
      path.join(localAppData, 'Programs', 'codex', 'codex.exe')
    ])
      ? Promise.resolve('')
      : whereAsync(['codex.exe', 'codex-x86_64-pc-windows-msvc.exe', 'codex.cmd', 'codex']),
    findFirstExisting([
      'D:\\deepseek\\resources\\runtime\\cli\\bin\\dsh.cmd',
      'D:\\deepseek\\resources\\runtime\\cli\\bin\\dsh.exe'
    ])
      ? Promise.resolve('')
      : whereAsync(['dsh.cmd', 'dsh.exe', 'dsh', 'deepseek-harness.exe', 'deepseek-harness.cmd', 'deepseek.exe']),
    ...extraClis.map((item) => {
      const hit = findFirstExisting(item.extraPaths);
      return hit ? Promise.resolve(hit) : whereAsync(item.bins);
    })
  ]);

  const claudeExe =
    clStatus.path ||
    findFirstExisting([
      path.join(npmBin, 'claude.cmd'),
      path.join(npmBin, 'claude'),
      path.join(scoopBin, 'claude.exe'),
      'D:\\ClaudeCLI\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'
    ]) ||
    claudePathRes;

  const codexExe =
    findFirstExisting([
      store.settings().codex?.path || '',
      'D:\\Codex\\codex-x86_64-pc-windows-msvc.exe',
      path.join(npmBin, 'codex.cmd'),
      path.join(scoopBin, 'codex.exe'),
      path.join(localAppData, 'Programs', 'codex', 'codex.exe')
    ]) || codexPathRes;

  const dshCli =
    findFirstExisting([
      'D:\\deepseek\\resources\\runtime\\cli\\bin\\dsh.cmd',
      'D:\\deepseek\\resources\\runtime\\cli\\bin\\dsh.exe'
    ]) || dshCliRes;

  const existingBots = store.listBots().filter((b) => b.kind !== 'group');
  const agents = [];

  agents.push({
    id: 'builtin:claude',
    kind: 'builtin',
    engine: 'claude',
    name: 'Claude',
    role: '思考与代码主力',
    color: '#00b3a4',
    blob: 0,
    detected: Boolean(claudeExe),
    path: claudeExe || '',
    detail: claudeExe
      ? ccSwitch.installed
        ? `已检测到 Claude CLI · 走 CC Switch (${ccSwitch.claudeModel || '已配置'})`
        : `已检测到 Claude CLI (${path.basename(claudeExe)})`
      : '未检测到 Claude CLI，可稍后在设置中指定路径',
    alreadyAdded: existingBots.some((b) => b.engine === 'claude'),
    recommendedMain: Boolean(claudeExe)
  });

  const codexCcHint = codexCfg.exists
    ? ` · 配置 ${codexCfg.provider || '默认'}${codexCfg.model ? ` (${codexCfg.model})` : ''}`
    : ccSwitch.installed
    ? ' · 可走 CC Switch'
    : '';
  agents.push({
    id: 'builtin:codex',
    kind: 'builtin',
    engine: 'codex',
    name: 'Codex',
    role: '终端与本机实操',
    color: '#ff7a00',
    blob: 3,
    detected: Boolean(codexExe),
    path: codexExe || '',
    detail: codexExe ? `已检测到 Codex CLI${codexCcHint}` : '未检测到 Codex CLI，可在设置中填入 codex.exe 路径',
    alreadyAdded: existingBots.some((b) => b.engine === 'codex'),
    recommendedMain: false
  });

  agents.push({
    id: 'builtin:antigravity',
    kind: 'builtin',
    engine: 'antigravity',
    name: 'Antigravity',
    role: '重活与长调研',
    color: '#8b5cf6',
    blob: 2,
    detected: Boolean(agStatus.available),
    path: agStatus.cliPath || '',
    detail: agStatus.available
      ? agStatus.mode === 'cli'
        ? `已检测到 Antigravity CLI (${path.basename(agStatus.cliPath || 'agy.exe')})`
        : `已连接本地 Antigravity (:${agStatus.httpPort})`
      : '未检测到 Antigravity CLI（agy.exe），可在设置中指定路径',
    alreadyAdded: existingBots.some((b) => b.engine === 'antigravity'),
    recommendedMain: false
  });

  // DeepSeek Harness: prefer active CC Switch DB key over potentially stale ~/.dsh/.credentials.yaml
  const resolvedDsKey = ccSwitch.deepSeekKey || dshInfo.apiKey || '';
  const dsKeySource = ccSwitch.deepSeekKey ? ccSwitch.keySource : dshInfo.apiKey ? '~/.dsh/.credentials.yaml' : '';
  const dsDetected = dshInfo.installed || Boolean(dshCli) || Boolean(resolvedDsKey);
  agents.push({
    id: 'preset:deepseek-harness',
    kind: 'custom',
    customType: 'openai-http',
    name: 'DeepSeek Harness',
    role: 'DeepSeek 深度执行与推理',
    color: '#2563eb',
    blob: 1,
    detected: dsDetected,
    path: dshCli || dshInfo.appExe || '',
    argsTemplate: '',
    baseUrl: 'https://api.deepseek.com',
    apiKey: resolvedDsKey,
    model: 'deepseek-chat',
    detail: resolvedDsKey
      ? `已检测到 DeepSeek Harness · 已从 ${dsKeySource} 自动载入密钥（可随时在下方修改）`
      : dsDetected
      ? `已检测到本机 DeepSeek Harness（${dshInfo.appExe || '~/.dsh'}），请在下方填入有效 DeepSeek API Key`
      : '未自动检测到 ~/.dsh 或 Key，勾选后可填入你自己的 DeepSeek API Key',
    alreadyAdded: existingBots.some((b) => /deepseek/i.test(b.name)),
    recommendedMain: !claudeExe && dsDetected
  });

  extraClis.forEach((item, i) => {
    const found = extraPathsRes[i];
    if (!found) return;
    agents.push({
      id: `preset:${item.key}`,
      kind: 'custom',
      customType: 'cli',
      name: item.name,
      role: item.role,
      color: item.color,
      blob: 2,
      detected: true,
      path: found,
      argsTemplate: item.argsTemplate,
      detail: `已检测到本地 CLI：${found}`,
      alreadyAdded: existingBots.some((b) => b.name.toLowerCase() === item.name.toLowerCase()),
      recommendedMain: false
    });
  });

  return { ccSwitch, agents };
}

/**
 * Apply the user's selections from the Agent Discovery Wizard:
 * - Updates built-in engine paths if discovered
 * - Adds/updates selected custom engines & creates Bots for newly selected agents
 * - Promotes the chosen mainAgentId as pinned host Bot (and updates default group)
 */
function applyDiscoveredAgents({ selectedIds = [], mainAgentId = '', agents = [] }) {
  const selectedSet = new Set(selectedIds);
  const settingsPatch = {};
  const createdBots = [];
  let chosenMainBotId = null;

  const existingBots = store.listBots();
  const findBotByEngine = (engine) => existingBots.find((b) => b.kind !== 'group' && b.engine === engine);

  for (const agent of agents) {
    if (!selectedSet.has(agent.id)) continue;

    if (agent.kind === 'builtin') {
      if (agent.engine === 'claude' && agent.path) {
        settingsPatch.claude = { ...(store.settings().claude || {}), enabled: true, path: agent.path };
      } else if (agent.engine === 'codex' && agent.path) {
        settingsPatch.codex = { ...(store.settings().codex || {}), enabled: true, path: agent.path };
      }
      let bot = findBotByEngine(agent.engine);
      if (!bot) {
        bot = store.addBot({
          name: agent.name,
          role: agent.role,
          color: agent.color,
          blob: agent.blob,
          engine: agent.engine,
          pinned: agent.id === mainAgentId
        });
        createdBots.push(bot);
      } else if (bot.hidden) {
        bot = store.updateBot(bot.id, { hidden: false });
      }
      if (agent.id === mainAgentId) chosenMainBotId = bot.id;
    } else if (agent.kind === 'custom') {
      const existingCustom = store.listCustomEngines().find((c) => c.name === agent.name);
      const customCfg = existingCustom
        ? store.updateCustomEngine(existingCustom.id, {
            enabled: true,
            type: agent.customType,
            command: agent.path || existingCustom.command,
            argsTemplate: agent.argsTemplate || existingCustom.argsTemplate,
            baseUrl: agent.baseUrl || existingCustom.baseUrl,
            apiKey: agent.apiKey !== undefined ? agent.apiKey : existingCustom.apiKey,
            model: agent.model || existingCustom.model
          })
        : store.addCustomEngine({
            name: agent.name,
            type: agent.customType,
            enabled: true,
            description: agent.role,
            command: agent.path || '',
            argsTemplate: agent.argsTemplate || '',
            baseUrl: agent.baseUrl || '',
            apiKey: agent.apiKey || '',
            model: agent.model || ''
          });
      const engineKey = `custom:${customCfg.id}`;
      // 同步为 DeepSeek Harness 等 HTTP 引擎注册一条网关供应商，方便在「内置网关中心」全局共享或独立切换
      let syncedProviderId = null;
      if (agent.customType === 'openai-http' && (agent.baseUrl || agent.apiKey)) {
        const pid = `dsh-${customCfg.id}`;
        const existingProv = providers.getProvider(pid);
        const provPayload = {
          id: pid,
          name: agent.name,
          kind: 'openai-http',
          engineId: customCfg.id,
          baseUrl: agent.baseUrl || customCfg.baseUrl || 'https://api.deepseek.com',
          model: agent.model || customCfg.model || 'deepseek-chat',
          apiKey: agent.apiKey || undefined,
          source: 'discovery',
          enabled: true
        };
        if (existingProv) providers.updateProvider(pid, provPayload);
        else providers.addProvider(provPayload);
        syncedProviderId = pid;
      }
      let bot = findBotByEngine(engineKey);
      if (!bot) {
        bot = store.addBot({
          name: agent.name,
          role: agent.role,
          color: agent.color,
          blob: agent.blob,
          engine: engineKey,
          providerId: syncedProviderId,
          pinned: agent.id === mainAgentId
        });
        createdBots.push(bot);
      } else if (bot.hidden) {
        bot = store.updateBot(bot.id, { hidden: false });
      }
      if (agent.id === mainAgentId) chosenMainBotId = bot.id;
    }
  }

  if (Object.keys(settingsPatch).length) {
    store.updateSettings(settingsPatch);
  }

  const allSingles = store.listBots().filter((b) => b.kind !== 'group' && !b.hidden);
  if (chosenMainBotId) {
    for (const b of allSingles) {
      store.updateBot(b.id, { pinned: b.id === chosenMainBotId });
    }
  }
  const defaultGroup = store.listBots().find((b) => b.kind === 'group');
  if (defaultGroup) {
    const memberIds = Array.from(new Set([...(defaultGroup.memberIds || []), ...createdBots.map((b) => b.id)])).filter(
      (id) => allSingles.some((b) => b.id === id)
    );
    store.updateBot(defaultGroup.id, {
      memberIds,
      hostBotId: chosenMainBotId || defaultGroup.hostBotId || memberIds[0] || null
    });
  }

  store.flush();
  return {
    bots: store.listBots(),
    settings: store.settings(),
    mainBotId: chosenMainBotId,
    addedCount: createdBots.length
  };
}

module.exports = { scanLocalAgents, applyDiscoveredAgents };

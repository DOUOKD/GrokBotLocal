const fs = require('fs');
const { ipcMain, app, shell, dialog, BrowserWindow } = require('electron');
const store = require('./store.cjs');
const tasks = require('./tasks.cjs');
const scheduler = require('./scheduler.cjs');
const computer = require('./computer.cjs');
const git = require('./git.cjs');
const antigravity = require('./engines/antigravity.cjs');
const codex = require('./engines/codex.cjs');
const claudeEngine = require('./engines/claude.cjs');
const customEngine = require('./engines/custom.cjs');
const discovery = require('./discovery.cjs');
const usage = require('./usage.cjs');
const providers = require('./providers.cjs');
const ledger = require('./ledger.cjs');
const gateway = require('./gateway.cjs');
const ccswitch = require('./ccswitch.cjs');
const updater = require('./updater.cjs');
const localModels = require('./localModels.cjs');
const antigravitySync = require('./antigravitySync.cjs');
const modelCatalog = require('./modelCatalog.cjs');
const voice = require('./voice.cjs');

function emitToRenderers(payload) {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win && !win.isDestroyed()) {
        win.webContents.send('grokbot:event', payload);
      }
    }
  } catch (e) {}
}

function register() {
  ipcMain.handle('bots:list', () => store.listBots());
  ipcMain.handle('bots:create', (_e, data) => store.addBot(data || {}));
  ipcMain.handle('groups:create', (_e, data) => store.addGroup(data || {}));
  ipcMain.handle('bots:update', (_e, { id, patch }) => store.updateBot(id, patch));
  ipcMain.handle('bots:updateModel', (_e, payload) => {
    const res = store.setBotModelConfig(payload || {});
    if (res && res.bot) emitToRenderers({ type: 'bot:update', bot: res.bot });
    if (res && res.syncedBot) emitToRenderers({ type: 'bot:update', bot: res.syncedBot });
    return res;
  });
  ipcMain.handle('bots:applyGroupPreset', async (_e, { botId, threadId = null, scope = 'group', mode = 'default' } = {}) => {
    const allBots = store.listBots();
    const group = allBots.find((b) => b.id === botId);
    if (!group || group.kind !== 'group') throw new Error('群聊不存在');
    const overrides = await modelCatalog.buildGroupPresetOverrides(group, mode, allBots);
    const res = store.setBotModelConfig({
      botId,
      threadId,
      scope,
      groupModelOverrides: overrides,
      groupPresetMode: mode
    });
    if (res && res.bot) emitToRenderers({ type: 'bot:update', bot: res.bot });
    return res;
  });
  ipcMain.handle('bots:resetSession', (_e, payload) => {
    if (payload && typeof payload === 'object') {
      return store.resetBotSession(payload.id, payload.threadId || null);
    }
    return store.resetBotSession(payload);
  });
  ipcMain.handle('bots:createThread', (_e, { botId, title, workdir, switchTo }) =>
    antigravitySync.createThreadSynced(botId, { title, workdir, switchTo })
  );
  ipcMain.handle('bots:selectThread', (_e, { botId, threadId }) => store.selectThread(botId, threadId));
  ipcMain.handle('bots:renameThread', (_e, { botId, threadId, title }) =>
    antigravitySync.renameThreadSynced(botId, threadId, title)
  );
  ipcMain.handle('bots:removeThread', (_e, { botId, threadId }) =>
    antigravitySync.removeThreadSynced(botId, threadId)
  );
  ipcMain.handle('bots:delete', (_e, id) => antigravitySync.deleteBotSynced(id));

  ipcMain.handle('messages:list', (_e, payload) => {
    if (payload && typeof payload === 'object') {
      const storageId = payload.threadId || store.getActiveThreadKey(payload.botId);
      return store.listMessages(storageId);
    }
    return store.listMessages(store.getActiveThreadKey(payload));
  });
  ipcMain.handle('messages:send', (_e, { botId, text, replyTo, threadId }) =>
    tasks.sendMessage(botId, text, replyTo, threadId || null)
  );
  ipcMain.handle('messages:editAndResend', (_e, { botId, messageId, newText, threadId }) =>
    tasks.editAndResend(botId, messageId, newText, threadId || null)
  );
  ipcMain.handle('messages:compact', (_e, payload) => {
    if (payload && typeof payload === 'object') {
      return tasks.compactConversation(payload.botId, payload.threadId || null);
    }
    return tasks.compactConversation(payload);
  });
  ipcMain.handle('messages:retry', (_e, { botId, messageId, threadId }) =>
    tasks.retryMessage(botId, messageId, threadId || null)
  );
  ipcMain.handle('messages:answerChoice', (_e, { botId, messageId, label, threadId }) =>
    tasks.answerChoice(botId, messageId, label, threadId || null)
  );

  ipcMain.handle('memory:add', (_e, { botId, category, text, scope, workdir, threadId }) =>
    store.addMemoryItem(botId, { category, text, scope, workdir, threadId })
  );
  ipcMain.handle('memory:update', (_e, { botId, itemId, category, text, scope, workdir, threadId }) =>
    store.updateMemoryItem(botId, itemId, { category, text, scope, workdir, threadId })
  );
  ipcMain.handle('memory:remove', (_e, { botId, itemId }) => store.removeMemoryItem(botId, itemId));

  ipcMain.handle('git:status', (_e, cwd) => git.getRepoStatus(cwd || store.settings().globalWorkdir || ''));
  ipcMain.handle('git:rollback', (_e, { botId, threadId, messageId, cwd, checkpoint }) => {
    const status = git.rollbackToCheckpoint(cwd, checkpoint);
    if (botId && messageId) {
      const storageId = threadId || store.getActiveThreadKey(botId);
      const msg = store.listMessages(storageId).find((m) => m.id === messageId);
      if (msg && msg.gitDiff) {
        store.updateMessage(storageId, messageId, { gitDiff: { ...msg.gitDiff, rolledBack: true } });
      }
    }
    return status;
  });

  ipcMain.handle('roundtable:start', (_e, payload) => tasks.startRoundtable(payload));
  ipcMain.handle('roundtable:addRound', (_e, payload) => tasks.addRoundtableRound(payload));
  ipcMain.handle('roundtable:adopt', (_e, payload) => tasks.adoptRoundtableProposal(payload));

  ipcMain.handle('tasks:list', (_e, botId) => store.listTasks(botId));
  ipcMain.handle('tasks:approve', (_e, taskId) => tasks.approveTask(taskId));
  ipcMain.handle('tasks:resume', (_e, taskId) => tasks.resumeTask(taskId));
  ipcMain.handle('tasks:cancel', (_e, taskId) => tasks.cancelTask(taskId));
  ipcMain.handle('tasks:cancelBot', (_e, payload) => {
    if (payload && typeof payload === 'object') {
      return tasks.cancelBotTasks(payload.botId, payload.threadId || null);
    }
    return tasks.cancelBotTasks(payload);
  });
  ipcMain.handle('tasks:cancelAll', () => {
    tasks.cancelAll();
    return true;
  });
  ipcMain.handle('tasks:reject', (_e, taskId) => tasks.rejectTask(taskId));

  ipcMain.handle('routines:list', (_e, botId) => store.listRoutines(botId));
  ipcMain.handle('routines:create', (_e, data) => {
    const routine = store.addRoutine(data);
    const updated = store.updateRoutine(routine.id, {
      nextRunAt: routine.trigger === 'file' ? null : scheduler.computeNext(routine),
      scheduleLabel: scheduler.scheduleLabel(routine)
    });
    scheduler.refreshWatchers();
    return updated;
  });
  ipcMain.handle('routines:update', (_e, { id, patch }) => {
    const current = store.listRoutines().find((r) => r.id === id);
    if (!current) throw new Error('例程不存在');
    const merged = { ...current, ...patch };
    const updated = store.updateRoutine(id, {
      ...patch,
      nextRunAt: merged.trigger === 'file' ? null : scheduler.computeNext(merged),
      scheduleLabel: scheduler.scheduleLabel(merged)
    });
    scheduler.refreshWatchers();
    return updated;
  });
  ipcMain.handle('routines:remove', (_e, id) => {
    const res = store.deleteRoutine(id);
    scheduler.refreshWatchers();
    return res;
  });
  ipcMain.handle('routines:runNow', (_e, id) => {
    const routine = store.listRoutines().find((r) => r.id === id);
    if (!routine) throw new Error('例程不存在');
    scheduler.triggerRoutine(routine);
    return true;
  });

  ipcMain.handle('settings:get', () => store.settings());
  ipcMain.handle('settings:update', (_e, patch) => store.updateSettings(patch));

  ipcMain.handle('engines:status', async () => {
    const [ag, cl] = await Promise.all([antigravity.status(), claudeEngine.status()]);
    if (ag && ag.available) {
      antigravitySync.flushPendingSync().catch(() => {});
    }
    const cfg = codex.codexConfig();
    const rawCustoms = store.listCustomEngines();
    const custom = await Promise.all(
      rawCustoms.map(async (e) => {
        const isLocal = e.type !== 'cli' && localModels.isLocalUrl(e.baseUrl);
        let available = false;
        if (e.enabled !== false) {
          if (e.type === 'cli') {
            available = Boolean(e.command && fs.existsSync(e.command));
          } else if (isLocal) {
            const probe = await localModels.probeLocalFast(e.baseUrl, 450);
            available = Boolean(probe.ok);
          } else {
            available = Boolean(e.baseUrl);
          }
        }
        return {
          id: e.id,
          name: e.name,
          type: e.type,
          enabled: e.enabled,
          available,
          model: e.model || '',
          baseUrl: e.baseUrl || '',
          isLocal
        };
      })
    );
    return {
      antigravity: ag,
      claude: cl,
      codex: {
        enabled: cfg.enabled,
        available: fs.existsSync(cfg.exe),
        path: cfg.exe,
        sandbox: cfg.sandbox
      },
      custom
    };
  });

  ipcMain.handle('engines:listModels', (_e, payload) => modelCatalog.listModels(payload || {}));
  ipcMain.handle('engines:addCustom', (_e, cfg) => store.addCustomEngine(cfg || {}));
  ipcMain.handle('engines:updateCustom', (_e, { id, patch }) => store.updateCustomEngine(id, patch));
  ipcMain.handle('engines:removeCustom', (_e, id) => store.removeCustomEngine(id));
  ipcMain.handle('engines:testCustom', (_e, cfg) => customEngine.testEngine(cfg || {}));
  ipcMain.handle('engines:installClaude', () => claudeEngine.installClaudeCli());
  ipcMain.handle('engines:installCodex', () => codex.installCodexCli());
  ipcMain.handle('agents:scan', () => discovery.scanLocalAgents());
  ipcMain.handle('agents:apply', (_e, payload) => discovery.applyDiscoveredAgents(payload || {}));
  ipcMain.handle('usage:summary', () => usage.getUsageSummary());
  ipcMain.handle('ledger:summary', () => ledger.summary());
  ipcMain.handle('ledger:events', (_e, limit) => ledger.listEvents(limit));
  ipcMain.handle('providers:list', () => providers.publicList());
  ipcMain.handle('providers:upsert', (_e, payload) => {
    const data = payload || {};
    if (data.id && providers.getProvider(data.id)) return providers.updateProvider(data.id, data);
    return providers.addProvider(data);
  });
  ipcMain.handle('providers:remove', (_e, id) => providers.removeProvider(id));
  ipcMain.handle('providers:test', (_e, id) => providers.testProvider(id));
  ipcMain.handle('providers:probe', (_e, payload) => providers.probeUrl(payload || {}));
  ipcMain.handle('providers:fetchModels', (_e, payload) => providers.fetchModels(payload || {}));
  ipcMain.handle('providers:resetHealth', (_e, id) => providers.resetHealth(id));
  ipcMain.handle('providers:balance', (_e, id) => {
    const p = providers.getProvider(id);
    return p ? providers.queryBalance(providers.withSecret(p)) : { supported: false };
  });
  ipcMain.handle('providers:health', () => store.settings().providerHealth || {});
  ipcMain.handle('gateway:status', () => gateway.status());
  ipcMain.handle('gateway:logs', () => gateway.recentLogs());
  ipcMain.handle('gateway:start', () => {
    const gw = { ...(store.settings().gateway || {}), enabled: true };
    store.updateSettings({ gateway: gw });
    return gateway.start(gw.port);
  });
  ipcMain.handle('gateway:stop', () => {
    const gw = { ...(store.settings().gateway || {}), enabled: false };
    store.updateSettings({ gateway: gw });
    return gateway.stop();
  });
  ipcMain.handle('gateway:setMode', (_e, { kind, mode }) => {
    const gw = { ...(store.settings().gateway || {}) };
    gw.modes = { ...(gw.modes || {}), [kind]: mode };
    store.updateSettings({ gateway: gw });
    if (gw.syncCli && gw.activeProviders && gw.activeProviders[kind]) {
      try { ccswitch.syncCliConfig(kind, gw.activeProviders[kind]); } catch (e) {}
    }
    return gateway.status();
  });
  ipcMain.handle('gateway:setActive', (_e, { kind, providerId }) => {
    const gw = { ...(store.settings().gateway || {}) };
    gw.activeProviders = { ...(gw.activeProviders || {}), [kind]: providerId || '' };
    if (providerId) {
      gw.followGlobal = { ...(gw.followGlobal || {}), [kind]: false };
    }
    store.updateSettings({ gateway: gw });
    if (gw.syncCli && providerId) {
      try { ccswitch.syncCliConfig(kind, providerId); } catch (e) {}
    }
    return gateway.status();
  });
  ipcMain.handle('gateway:setGlobalApi', (_e, { enabled, providerId }) => {
    const gw = { ...(store.settings().gateway || {}) };
    gw.globalApi = {
      enabled: enabled !== undefined ? Boolean(enabled) : Boolean(gw.globalApi && gw.globalApi.enabled),
      providerId: providerId !== undefined ? String(providerId || '') : String((gw.globalApi && gw.globalApi.providerId) || '')
    };
    store.updateSettings({ gateway: gw });
    return gateway.status();
  });
  ipcMain.handle('gateway:setFollowGlobal', (_e, { kind, follow }) => {
    const gw = { ...(store.settings().gateway || {}) };
    gw.followGlobal = { ...(gw.followGlobal || {}), [kind]: Boolean(follow) };
    store.updateSettings({ gateway: gw });
    return gateway.status();
  });
  ipcMain.handle('gateway:setSyncCli', (_e, enabled) => {
    const gw = { ...(store.settings().gateway || {}), syncCli: Boolean(enabled) };
    store.updateSettings({ gateway: gw });
    return gateway.status();
  });
  ipcMain.handle('gateway:syncCli', (_e, { kind, providerId }) => ccswitch.syncCliConfig(kind, providerId));
  ipcMain.handle('ccswitch:import', () => ccswitch.importFromCcSwitch());
  ipcMain.handle('share:export', async () => {
    const bundle = ccswitch.exportShareBundle();
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showSaveDialog(win || undefined, {
      title: '导出脱敏配置包（不含任何密钥）',
      defaultPath: `grokbot-share-v${bundle.version || '1.7.0'}.json`,
      filters: [{ name: 'GrokBot 配置文件', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, JSON.stringify(bundle, null, 2), 'utf8');
    return {
      ok: true,
      filePath: res.filePath,
      counts: {
        providers: bundle.providers.length,
        prompts: bundle.promptPresets.length,
        mcps: bundle.mcpServers.length,
        customEngines: bundle.customEngines.length
      }
    };
  });
  ipcMain.handle('share:import', async () => {
    const win = BrowserWindow.getFocusedWindow();
    const res = await dialog.showOpenDialog(win || undefined, {
      title: '导入脱敏配置包',
      properties: ['openFile'],
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { canceled: true };
    const raw = fs.readFileSync(res.filePaths[0], 'utf8').replace(/^\uFEFF/, '');
    const bundle = JSON.parse(raw);
    return ccswitch.importShareBundle(bundle);
  });
  ipcMain.handle('update:state', () => updater.getState());
  ipcMain.handle('update:check', (_e, opts) => updater.checkForUpdates(opts || {}));
  ipcMain.handle('update:download', () => updater.downloadUpdate());
  ipcMain.handle('update:cancel', () => updater.cancelDownload());
  ipcMain.handle('update:install', () => updater.installAndRestart());
  ipcMain.handle('mcp:list', () => Array.isArray(store.settings().mcpServers) ? store.settings().mcpServers : []);
  ipcMain.handle('mcp:upsert', (_e, item) => {
    const list = Array.isArray(store.settings().mcpServers) ? [...store.settings().mcpServers] : [];
    const id = item && item.id ? String(item.id) : `mcp_${Date.now()}`;
    const next = {
      id,
      name: String((item && item.name) || '未命名 MCP').trim(),
      description: String((item && item.description) || ''),
      command: String((item && item.command) || ''),
      args: Array.isArray(item && item.args) ? item.args.map(String) : [],
      url: String((item && item.url) || ''),
      enabledClaude: item ? Boolean(item.enabledClaude) : true,
      enabledCodex: item ? Boolean(item.enabledCodex) : false,
      source: (item && item.source) || 'manual'
    };
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) list[idx] = next;
    else list.push(next);
    store.updateSettings({ mcpServers: list });
    return list;
  });
  ipcMain.handle('mcp:remove', (_e, id) => {
    const list = (Array.isArray(store.settings().mcpServers) ? store.settings().mcpServers : []).filter((x) => x.id !== id);
    store.updateSettings({ mcpServers: list });
    return list;
  });
  ipcMain.handle('prompts:listAll', () => {
    const built = Array.isArray(store.settings().promptPresets) ? store.settings().promptPresets : [];
    const nativeMcps = Array.isArray(store.settings().mcpServers) ? store.settings().mcpServers : [];
    const cc = usage.readCcSwitchPromptsAndMcps();
    const mergedPresets = [...built];
    for (const cp of cc.prompts || []) {
      if (!mergedPresets.some((x) => x.id === cp.id || x.name === cp.name)) mergedPresets.push(cp);
    }
    const mergedMcps = [...nativeMcps];
    for (const cm of cc.mcps || []) {
      if (!mergedMcps.some((x) => x.id === cm.id || x.name === cm.name)) mergedMcps.push(cm);
    }
    return { presets: mergedPresets, mcps: mergedMcps, ccAvailable: cc.available };
  });
  ipcMain.handle('prompts:upsert', (_e, item) => {
    const list = Array.isArray(store.settings().promptPresets) ? [...store.settings().promptPresets] : [];
    const id = item && item.id ? String(item.id) : `preset_${Date.now()}`;
    const next = {
      id,
      name: String((item && item.name) || '未命名预设').trim(),
      description: String((item && item.description) || ''),
      content: String((item && item.content) || ''),
      source: (item && item.source) || 'manual'
    };
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) list[idx] = next;
    else list.push(next);
    store.updateSettings({ promptPresets: list });
    return list;
  });
  ipcMain.handle('prompts:remove', (_e, id) => {
    const list = (Array.isArray(store.settings().promptPresets) ? store.settings().promptPresets : []).filter((x) => x.id !== id);
    store.updateSettings({ promptPresets: list });
    return list;
  });

  ipcMain.handle('computer:screenshot', () => computer.captureScreen());
  ipcMain.handle('computer:start', () => {
    const cfg = codex.codexConfig();
    if (!fs.existsSync(cfg.exe)) throw new Error('找不到 Codex CLI');
    return true;
  });

  ipcMain.handle('app:dataDir', () => app.getPath('userData'));
  ipcMain.handle('app:openDataDir', () => {
    shell.openPath(app.getPath('userData'));
    return true;
  });
  ipcMain.handle('app:openExternal', (_e, url) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return true;
  });
  ipcMain.handle('app:openCcSwitch', () => claudeEngine.openCcSwitchApp());
  ipcMain.handle('app:pickFiles', async () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
    const opts = {
      title: '选择要附加给 Bot 的本地文件',
      properties: ['openFile', 'multiSelections']
    };
    const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
    if (res.canceled) return [];
    return res.filePaths || [];
  });
  ipcMain.handle('app:pickDirectory', async (_e, current) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
    const opts = {
      title: '选择这个 Bot 的工作目录',
      defaultPath: current || undefined,
      properties: ['openDirectory', 'createDirectory']
    };
    const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
    if (res.canceled) return null;
    return res.filePaths[0] || null;
  });
  ipcMain.handle('app:saveClipboardImage', async (_e, { base64, ext }) => {
    const path = require('path');
    const crypto = require('crypto');
    const safeExt = /^(png|jpe?g|webp|gif|bmp)$/i.test(String(ext || '')) ? String(ext).toLowerCase() : 'png';
    const cleanB64 = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!cleanB64) throw new Error('图片数据为空');
    const dir = path.join(app.getPath('temp'), 'grokbot-clipboard');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `paste-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.${safeExt}`);
    fs.writeFileSync(file, Buffer.from(cleanB64, 'base64'));
    return file;
  });
  ipcMain.handle('app:quotaAG', async () => {
    try {
      return await antigravity.fetchUsage();
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('app:upgradeCheck', async () => {
    const path = require('path');
    const appData = process.env.APPDATA || path.join(store.userHome(), 'AppData', 'Roaming');
    const defs = [
      { name: 'claude', label: 'Claude Code CLI', pkg: '@anthropic-ai/claude-code', dir: path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code') },
      { name: 'codex', label: 'Codex CLI', pkg: '@openai/codex', dir: path.join(appData, 'npm', 'node_modules', '@openai', 'codex') },
      { name: 'gemini', label: 'Gemini CLI', pkg: '@google/gemini-cli', dir: path.join(appData, 'npm', 'node_modules', '@google', 'gemini-cli') }
    ];
    const out = [];
    for (const d of defs) {
      let current = '';
      try {
        current = JSON.parse(fs.readFileSync(path.join(d.dir, 'package.json'), 'utf8')).version || '';
      } catch (e) {}
      if (!current && d.name === 'codex') {
        const cfg = codex.codexConfig();
        if (cfg.exe && fs.existsSync(cfg.exe)) current = '已安装(独立可执行)';
      }
      if (!current && d.name === 'claude') {
        const st = await claudeEngine.status();
        if (st && st.available) current = '已安装';
      }
      let latest = '';
      let error = '';
      for (const reg of ['https://registry.npmmirror.com/', 'https://registry.npmjs.org/']) {
        try {
          const res = await fetch(reg + encodeURIComponent(d.pkg) + '/latest', { signal: AbortSignal.timeout(7000) });
          if (res.ok) {
            const j = await res.json();
            latest = j.version || '';
            error = '';
            break;
          }
          error = `HTTP ${res.status}`;
        } catch (e) {
          error = String((e && e.message) || e);
        }
      }
      out.push({ name: d.name, label: d.label, pkg: d.pkg, current, latest, error });
    }
    return out;
  });
  ipcMain.handle('app:upgradeInstall', async (_e, name) => {
    if (name === 'claude') return await claudeEngine.installClaudeCli();
    if (name === 'codex') return await codex.installCodexCli();
    if (name === 'gemini') {
      const cliInstall = require('./engines/cliInstall.cjs');
      return await cliInstall.installNpmGlobalCli({
        pkgName: '@google/gemini-cli',
        displayName: 'Gemini CLI',
        resolvePath: () => {
          const path = require('path');
          const appData = process.env.APPDATA || path.join(store.userHome(), 'AppData', 'Roaming');
          const p = path.join(appData, 'npm', 'gemini.cmd');
          return fs.existsSync(p) ? p : null;
        }
      });
    }
    return { ok: false, error: '未知 CLI 类型' };
  });
  ipcMain.handle('app:saveCsv', async (_e, { fileName, content }) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
    const safe = String(fileName || 'grokbot-usage.csv').replace(/[^A-Za-z0-9_.\-]/g, '_');
    const path = require('path');
    const res = await dialog.showSaveDialog(win || undefined, {
      title: '导出用量统计 CSV',
      defaultPath: path.join(app.getPath('downloads'), safe),
      filters: [{ name: 'CSV 表格', extensions: ['csv'] }]
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, '\uFEFF' + String(content || ''), 'utf8');
    return { ok: true, path: res.filePath };
  });
  ipcMain.handle('workspace:listFiles', async (_e, { cwd, query }) => {
    const path = require('path');
    const dir = cwd || store.settings().globalWorkdir || '';
    if (!dir || !fs.existsSync(dir)) return [];
    const skip = new Set(['node_modules', '.git', 'dist', 'dist-renderer', '.npm-cache', '.tmp', '__pycache__', '.next', 'build', 'out']);
    const files = [];
    const walk = (d, rel, depth) => {
      if (files.length >= 250 || depth > 3) return;
      let items = [];
      try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const it of items) {
        if (files.length >= 250) break;
        if (it.name.startsWith('.') || skip.has(it.name)) continue;
        const r = rel ? `${rel}/${it.name}` : it.name;
        if (it.isDirectory()) walk(path.join(d, it.name), r, depth + 1);
        else files.push(r);
      }
    };
    walk(dir, '', 0);
    const q = String(query || '').trim().toLowerCase();
    return (q ? files.filter((f) => f.toLowerCase().includes(q)) : files).slice(0, 30);
  });
  ipcMain.handle('window:setTitleBarTheme', (_e, payload) => {
    try {
      const dark = Boolean(payload && payload.dark);
      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed() && typeof win.setTitleBarOverlay === 'function') {
        win.setTitleBarOverlay({
          color: '#00000000',
          symbolColor: dark ? '#ffffff' : '#0a0a0a',
          height: 48
        });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false };
    }
  });

  // 本地模型管理工作台 IPC
  ipcMain.handle('localModels:probeOllama', (_e, baseUrl) => localModels.probeOllama(baseUrl));
  ipcMain.handle('localModels:startOllama', (_e, baseUrl) => localModels.startOllama(baseUrl));
  ipcMain.handle('localModels:restartOllama', (_e, baseUrl) => localModels.restartOllama(baseUrl));
  ipcMain.handle('localModels:probeEndpoints', (_e, extraUrls) => localModels.probeOpenAIEndpoints(extraUrls));
  ipcMain.handle('localModels:show', (_e, { baseUrl, name }) => localModels.showModel(baseUrl, name));
  ipcMain.handle('localModels:warmup', (_e, { baseUrl, name, keepAlive }) =>
    localModels.warmupModel(baseUrl, name, keepAlive)
  );
  ipcMain.handle('localModels:unload', (_e, { baseUrl, name }) => localModels.unloadModel(baseUrl, name));
  ipcMain.handle('localModels:delete', (_e, { baseUrl, name }) => localModels.deleteModel(baseUrl, name));
  ipcMain.handle('localModels:pull', (_e, { baseUrl, name, pullId }) =>
    localModels.pullModel(baseUrl, name, pullId, (evt) => emitToRenderers(evt))
  );
  ipcMain.handle('localModels:cancelPull', (_e, pullId) => localModels.cancelPull(pullId));
  ipcMain.handle('localModels:benchmark', (_e, { baseUrl, name, prompt, options }) =>
    localModels.benchmarkModel(baseUrl, name, prompt, options)
  );
  ipcMain.handle('localModels:bindBot', (_e, payload) => localModels.bindOrCreateBot(payload || {}));

  // 离线语音输入（faster-whisper）IPC
  ipcMain.handle('voice:status', () => voice.probeStatus());
  ipcMain.handle('voice:installDeps', () => voice.installDeps());
  ipcMain.handle('voice:preload', (_e, opts) => voice.preload(opts || {}));
  ipcMain.handle('voice:unload', () => voice.unload());
  ipcMain.handle('voice:transcribe', (_e, payload) => voice.transcribe(payload || {}));
}

module.exports = { register };

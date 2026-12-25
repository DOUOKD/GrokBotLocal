const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

const verArg = (process.argv || []).find((a) => a.startsWith('--grokbot-version='));
const appVersion = verArg ? verArg.split('=')[1] : process.env.npm_package_version || '0.7.0';

contextBridge.exposeInMainWorld('grokbot', {
  version: appVersion,
  platform: process.platform,
  bots: {
    list: () => invoke('bots:list'),
    create: (data) => invoke('bots:create', data),
    createGroup: (data) => invoke('groups:create', data),
    update: (id, patch) => invoke('bots:update', { id, patch }),
    updateModel: (payload) => invoke('bots:updateModel', payload),
    applyGroupPreset: (payload) => invoke('bots:applyGroupPreset', payload),
    resetSession: (id, threadId) => invoke('bots:resetSession', threadId ? { id, threadId } : id),
    createThread: (botId, opts) => invoke('bots:createThread', { botId, ...(opts || {}) }),
    selectThread: (botId, threadId) => invoke('bots:selectThread', { botId, threadId }),
    renameThread: (botId, threadId, title) => invoke('bots:renameThread', { botId, threadId, title }),
    removeThread: (botId, threadId) => invoke('bots:removeThread', { botId, threadId }),
    remove: (id) => invoke('bots:delete', id)
  },
  messages: {
    list: (botId, threadId) => invoke('messages:list', threadId ? { botId, threadId } : botId),
    send: (botId, text, replyTo, threadId) => invoke('messages:send', { botId, text, replyTo, threadId }),
    editAndResend: (botId, messageId, newText, threadId) =>
      invoke('messages:editAndResend', { botId, messageId, newText, threadId }),
    compact: (botId, threadId) => invoke('messages:compact', threadId ? { botId, threadId } : botId),
    retry: (botId, messageId, threadId) => invoke('messages:retry', { botId, messageId, threadId }),
    answerChoice: (botId, messageId, label, threadId) =>
      invoke('messages:answerChoice', { botId, messageId, label, threadId })
  },
  memory: {
    add: (botId, category, text, meta) => invoke('memory:add', { botId, category, text, ...(meta || {}) }),
    update: (botId, itemId, patch) => invoke('memory:update', { botId, itemId, ...(patch || {}) }),
    remove: (botId, itemId) => invoke('memory:remove', { botId, itemId })
  },
  git: {
    status: (cwd) => invoke('git:status', cwd),
    rollback: (payload) => invoke('git:rollback', payload)
  },
  roundtable: {
    start: (payload) => invoke('roundtable:start', payload),
    addRound: (payload) => invoke('roundtable:addRound', payload),
    adopt: (payload) => invoke('roundtable:adopt', payload)
  },
  tasks: {
    list: (botId) => invoke('tasks:list', botId),
    approve: (taskId) => invoke('tasks:approve', taskId),
    resume: (taskId) => invoke('tasks:resume', taskId),
    cancel: (taskId) => invoke('tasks:cancel', taskId),
    cancelBot: (botId, threadId) => invoke('tasks:cancelBot', threadId ? { botId, threadId } : botId),
    cancelAll: () => invoke('tasks:cancelAll'),
    reject: (taskId) => invoke('tasks:reject', taskId)
  },
  routines: {
    list: (botId) => invoke('routines:list', botId),
    create: (data) => invoke('routines:create', data),
    update: (id, patch) => invoke('routines:update', { id, patch }),
    remove: (id) => invoke('routines:remove', id),
    runNow: (id) => invoke('routines:runNow', id)
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (patch) => invoke('settings:update', patch)
  },
  engines: {
    status: () => invoke('engines:status'),
    listModels: (payload) => invoke('engines:listModels', payload),
    addCustom: (cfg) => invoke('engines:addCustom', cfg),
    updateCustom: (id, patch) => invoke('engines:updateCustom', { id, patch }),
    removeCustom: (id) => invoke('engines:removeCustom', id),
    testCustom: (cfg) => invoke('engines:testCustom', cfg),
    installClaude: () => invoke('engines:installClaude'),
    installCodex: () => invoke('engines:installCodex')
  },
  agents: {
    scan: () => invoke('agents:scan'),
    apply: (payload) => invoke('agents:apply', payload)
  },
  usage: {
    summary: () => invoke('usage:summary')
  },
  ledger: {
    summary: () => invoke('ledger:summary'),
    events: (limit) => invoke('ledger:events', limit)
  },
  providers: {
    list: () => invoke('providers:list'),
    upsert: (payload) => invoke('providers:upsert', payload),
    remove: (id) => invoke('providers:remove', id),
    test: (id) => invoke('providers:test', id),
    probe: (payload) => invoke('providers:probe', payload),
    fetchModels: (payload) => invoke('providers:fetchModels', payload),
    resetHealth: (id) => invoke('providers:resetHealth', id),
    balance: (id) => invoke('providers:balance', id),
    health: () => invoke('providers:health')
  },
  gateway: {
    status: () => invoke('gateway:status'),
    logs: () => invoke('gateway:logs'),
    start: () => invoke('gateway:start'),
    stop: () => invoke('gateway:stop'),
    setMode: (kind, mode) => invoke('gateway:setMode', { kind, mode }),
    setActive: (kind, providerId) => invoke('gateway:setActive', { kind, providerId }),
    setGlobalApi: (payload) => invoke('gateway:setGlobalApi', payload),
    setFollowGlobal: (kind, follow) => invoke('gateway:setFollowGlobal', { kind, follow }),
    setSyncCli: (enabled) => invoke('gateway:setSyncCli', enabled),
    syncCli: (kind, providerId) => invoke('gateway:syncCli', { kind, providerId })
  },
  ccswitch: {
    importAll: () => invoke('ccswitch:import')
  },
  share: {
    exportBundle: () => invoke('share:export'),
    importBundle: () => invoke('share:import')
  },
  update: {
    state: () => invoke('update:state'),
    check: (opts) => invoke('update:check', opts),
    download: () => invoke('update:download'),
    cancel: () => invoke('update:cancel'),
    install: () => invoke('update:install')
  },
  mcp: {
    list: () => invoke('mcp:list'),
    upsert: (item) => invoke('mcp:upsert', item),
    remove: (id) => invoke('mcp:remove', id)
  },
  prompts: {
    listAll: () => invoke('prompts:listAll'),
    upsert: (item) => invoke('prompts:upsert', item),
    remove: (id) => invoke('prompts:remove', id)
  },
  computer: {
    screenshot: () => invoke('computer:screenshot')
  },
  files: {
    pathForFile: (file) => {
      try { return (webUtils && webUtils.getPathForFile && webUtils.getPathForFile(file)) || ''; } catch (e) { return (file && file.path) || ''; }
    },
    fileUrl: (p) => {
      const s = String(p || '').trim();
      if (!s) return '';
      const fwd = s.replace(/\\/g, '/');
      if (/^[A-Za-z]:\//.test(fwd)) {
        const encoded = fwd.slice(2).split('/').map(encodeURIComponent).join('/');
        return `file:///${fwd.slice(0, 2)}${encoded}`;
      }
      return 'file:///' + fwd.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    },
    saveClipboardImage: (base64, ext) => invoke('app:saveClipboardImage', { base64, ext })
  },
  app: {
    dataDir: () => invoke('app:dataDir'),
    openDataDir: () => invoke('app:openDataDir'),
    openExternal: (url) => invoke('app:openExternal', url),
    openCcSwitch: () => invoke('app:openCcSwitch'),
    pickFiles: () => invoke('app:pickFiles'),
    pickDirectory: (current) => invoke('app:pickDirectory', current),
    quotaAG: () => invoke('app:quotaAG'),
    upgradeCheck: () => invoke('app:upgradeCheck'),
    upgradeInstall: (name) => invoke('app:upgradeInstall', name),
    saveCsv: (fileName, content) => invoke('app:saveCsv', { fileName, content })
  },
  window: {
    setTitleBarTheme: (dark) => invoke('window:setTitleBarTheme', { dark })
  },
  localModels: {
    probeOllama: (baseUrl) => invoke('localModels:probeOllama', baseUrl),
    startOllama: (baseUrl) => invoke('localModels:startOllama', baseUrl),
    restartOllama: (baseUrl) => invoke('localModels:restartOllama', baseUrl),
    probeEndpoints: (extraUrls) => invoke('localModels:probeEndpoints', extraUrls),
    show: (baseUrl, name) => invoke('localModels:show', { baseUrl, name }),
    warmup: (baseUrl, name, keepAlive) => invoke('localModels:warmup', { baseUrl, name, keepAlive }),
    unload: (baseUrl, name) => invoke('localModels:unload', { baseUrl, name }),
    remove: (baseUrl, name) => invoke('localModels:delete', { baseUrl, name }),
    pull: (baseUrl, name, pullId) => invoke('localModels:pull', { baseUrl, name, pullId }),
    cancelPull: (pullId) => invoke('localModels:cancelPull', pullId),
    benchmark: (baseUrl, name, prompt, options) => invoke('localModels:benchmark', { baseUrl, name, prompt, options }),
    bindBot: (payload) => invoke('localModels:bindBot', payload)
  },
  workspace: {
    listFiles: (cwd, query) => invoke('workspace:listFiles', { cwd, query })
  },
  voice: {
    status: () => invoke('voice:status'),
    installDeps: () => invoke('voice:installDeps'),
    preload: (opts) => invoke('voice:preload', opts),
    unload: () => invoke('voice:unload'),
    transcribe: (payload) => invoke('voice:transcribe', payload)
  },
  onEvent: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('grokbot:event', handler);
    return () => ipcRenderer.removeListener('grokbot:event', handler);
  }
});

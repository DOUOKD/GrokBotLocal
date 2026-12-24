const assert = require('assert');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-models-test-'));
const fakeHome = path.join(tmp, 'home');
const binDir = path.join(tmp, 'bin');
const claudeCallsFile = path.join(tmp, 'claude-calls.jsonl');
const codexCallsFile = path.join(tmp, 'codex-calls.jsonl');
const agyCallsFile = path.join(tmp, 'agy-calls.jsonl');
const httpCallsFile = path.join(tmp, 'http-calls.jsonl');

fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });

fs.writeFileSync(
  path.join(fakeHome, '.codex', 'config.toml'),
  'model = "deepseek-flash"\nmodel_reasoning_effort = "high"\n',
  'utf8'
);

// Mock Claude CLI
const mockClaudeJs = path.join(tmp, 'mock-claude.cjs');
fs.writeFileSync(
  mockClaudeJs,
  `
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(claudeCallsFile)}, JSON.stringify(args) + '\\n');
const mIdx = args.indexOf('--model');
const model = mIdx >= 0 ? args[mIdx + 1] : 'default-claude';
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'claude-ok:' + model, session_id: 'cs-' + Date.now(), modelUsage: { [model]: { inputTokens: 10, outputTokens: 5 } }, usage: { input_tokens: 10, output_tokens: 5 } }));
`,
  'utf8'
);

// Mock Codex CLI
const mockCodexJs = path.join(tmp, 'mock-codex.js');
fs.writeFileSync(
  mockCodexJs,
  `
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(codexCallsFile)}, JSON.stringify(args) + '\\n');
const outIdx = args.indexOf('-o');
let model = 'default-codex';
for (const a of args) {
  const m = /^model="(.*)"$/.exec(a);
  if (m) model = m[1];
}
if (outIdx >= 0 && args[outIdx + 1]) {
  fs.writeFileSync(args[outIdx + 1], 'codex-ok:' + model, 'utf8');
}
process.exit(0);
`,
  'utf8'
);
const mockCodexCmd = path.join(binDir, 'codex.cmd');
fs.writeFileSync(mockCodexCmd, `@echo off\r\n"${process.execPath}" "${mockCodexJs}" %*\r\n`, 'utf8');

// Mock Agy CLI
const mockAgyJs = path.join(tmp, 'mock-agy.js');
fs.writeFileSync(
  mockAgyJs,
  `
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const convDir = ${JSON.stringify(path.join(fakeHome, '.gemini', 'antigravity-cli', 'conversations'))};
fs.appendFileSync(${JSON.stringify(agyCallsFile)}, JSON.stringify(args) + '\\n');
if (args[0] === 'models') {
  console.log('gemini-4-hydrogen-xhigh\\tGemini Hydrogen (XHigh)');
  console.log('gemini-4-hydrogen-high\\tGemini Hydrogen (High)');
  console.log('gemini-4-neon-xhigh\\tGemini Neon (XHigh)');
  console.log('gemini-helium-medium\\tGemini Helium (Medium)');
  console.log('claude-opus-5-5-high\\tClaude Opus 5.5 (High)');
  process.exit(0);
}
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'gemini-4-hydrogen-xhigh';
const convIdx = args.indexOf('--conversation');
const cid = convIdx >= 0 ? args[convIdx + 1] : 'ag-' + Date.now();
fs.writeFileSync(path.join(convDir, cid + '.db'), 'ok');
console.log(JSON.stringify({ event: 'init', conversation_id: cid, init: { model } }));
console.log(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'agy-ok:' + model, usage: { input_tokens: 8, output_tokens: 4 } } }));
`,
  'utf8'
);
const mockAgyCmd = path.join(binDir, 'agy.cmd');
fs.writeFileSync(mockAgyCmd, `@echo off\r\n"${process.execPath}" "${mockAgyJs}" %*\r\n`, 'utf8');

process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;
process.env.GROKBOT_SECRETS_PLAIN = '1';
process.env.GROKBOT_SECRETS_FILE = path.join(tmp, 'secrets.json');
process.env.GROKBOT_USAGE_DIR = path.join(tmp, 'usage');

const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return {
      app: { getPath: () => tmp },
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString()
      },
      ipcMain: { handle: () => {} },
      shell: {},
      dialog: {},
      BrowserWindow: class {}
    };
  }
  return origLoad.apply(this, arguments);
};

async function main() {
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url && req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }));
        return;
      }
      const parsed = JSON.parse(body || '{}');
      fs.appendFileSync(httpCallsFile, JSON.stringify({ model: parsed.model, reasoning_effort: parsed.reasoning_effort }) + '\n');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'c-1',
          model: parsed.model || 'deepseek-chat',
          choices: [{ index: 0, message: { role: 'assistant', content: 'http-ok:' + parsed.model } }],
          usage: { prompt_tokens: 5, completion_tokens: 3 }
        })
      );
    });
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = httpServer.address().port;

  try {
    const store = require('../electron/store.cjs');
    store.init();
    store.updateSettings({
      claude: { enabled: true, mode: 'custom', nativeMode: true, path: mockClaudeJs, baseUrl: '', authToken: '', model: '' },
      codex: { enabled: true, path: mockCodexCmd, sandbox: 'read-only', workspace: tmp },
      antigravity: { enabled: true, transport: 'cli', cliPath: mockAgyCmd, dataDir: '' },
      engineTimeoutMs: 10000
    });

    const customEng = store.addCustomEngine({
      id: 'ds1',
      name: 'DeepSeek 测试',
      type: 'openai-http',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'deepseek-chat',
      enabled: true
    });

    const bots = store.listBots();
    const claudeBot = bots.find((b) => b.kind !== 'group' && b.engine === 'claude');
    const agBot = bots.find((b) => b.kind !== 'group' && b.engine === 'antigravity');
    const codexBot = bots.find((b) => b.kind !== 'group' && b.engine === 'codex');
    const dsBot = store.addBot({ name: 'DeepSeek', engine: `custom:${customEng.id}` });
    const grp = bots.find((b) => b.kind === 'group');
    store.updateBot(grp.id, { memberIds: [claudeBot.id, agBot.id, codexBot.id, dsBot.id], hostBotId: claudeBot.id });

    const modelCatalog = require('../electron/modelCatalog.cjs');
    const tasks = require('../electron/tasks.cjs');
    tasks.setEmitter(() => {});

    // 1. Catalog listing for every engine (collapsed base models with tiers)
    const agCat = await modelCatalog.listModels({ botId: agBot.id, forceRefresh: true });
    assert.strictEqual(agCat.items.length, 4, 'ag catalog collapses suffixed models into 4 base models in mock');
    const hydrogen = agCat.items.find((i) => i.id === 'gemini-4-hydrogen');
    assert(hydrogen && hydrogen.tiers.some((t) => t.id === 'xhigh') && hydrogen.tiers.some((t) => t.id === 'high'));
    const agyCli = require('../electron/engines/agyCli.cjs');
    assert.strictEqual(agyCli.mapModelForAgy('gemini-4-neon', 'medium'), 'gemini-4-neon-medium');
    assert.strictEqual(agyCli.mapModelForAgy('gemini-4-carbon', 'xhigh'), 'gemini-4-carbon-high');
    assert.strictEqual(agyCli.mapModelForAgy('gemini-pro-orchestrator', 'high'), 'gemini-pro-orchestrator-neon');
    assert.strictEqual(agyCli.mapModelForAgy('gemini-pro-orchestrator', 'medium'), 'gemini-pro-orchestrator');
    const dsCat = await modelCatalog.listModels({ botId: dsBot.id, forceRefresh: true });
    assert(dsCat.items.some((i) => i.id === 'deepseek-reasoner'), 'custom HTTP catalog discovers /models');
    const codexCat = await modelCatalog.listModels({ botId: codexBot.id });
    assert(codexCat.items.some((i) => i.id === 'deepseek-flash'), 'codex catalog reads config.toml model');
    const claudeCat = await modelCatalog.listModels({ botId: claudeBot.id });
    assert(claudeCat.items.some((i) => i.id === 'opus') && claudeCat.items.some((i) => i.id === 'sonnet'));

    // 2. Single-bot global + thread-scoped model override
    store.setBotModelConfig({ botId: claudeBot.id, scope: 'bot', model: 'opus', effort: 'high' });
    const claudeT2 = store.createThread(claudeBot.id, { title: '项目二', switchTo: true }).thread;
    store.setBotModelConfig({ botId: claudeBot.id, threadId: claudeT2.id, scope: 'thread', model: 'sonnet', effort: 'low' });
    assert.strictEqual(store.listBots().find((b) => b.id === claudeBot.id).model, 'opus', 'thread override must not overwrite bot default');

    await tasks.runChat({ botId: claudeBot.id, threadId: claudeBot.id, prompt: 't1', allowDispatch: false, allowDiscuss: false });
    await tasks.runChat({ botId: claudeBot.id, threadId: claudeT2.id, prompt: 't2', allowDispatch: false, allowDiscuss: false });
    const claudeArgs = fs.readFileSync(claudeCallsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.strictEqual(claudeArgs[0][claudeArgs[0].indexOf('--model') + 1], 'opus');
    assert.strictEqual(claudeArgs[1][claudeArgs[1].indexOf('--model') + 1], 'sonnet');
    assert.strictEqual(claudeArgs[1][claudeArgs[1].indexOf('--effort') + 1], 'low');

    // 3. Codex & Custom single-bot model switch
    store.setBotModelConfig({ botId: codexBot.id, scope: 'bot', model: 'gpt-5.4', effort: 'medium' });
    await tasks.runComputer({ botId: codexBot.id, prompt: 'run codex check' });
    const codexArgs = fs.readFileSync(codexCallsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert(codexArgs[0].includes('model="gpt-5.4"'), 'codex bot.model passed to CLI');
    assert(codexArgs[0].includes('model_reasoning_effort="medium"'), 'codex bot.effort passed to CLI');

    store.setBotModelConfig({ botId: dsBot.id, scope: 'bot', model: 'deepseek-reasoner', effort: 'high' });
    await tasks.runChat({ botId: dsBot.id, prompt: 'hi ds', allowDispatch: false, allowDiscuss: false });
    const httpCalls = fs.readFileSync(httpCallsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.strictEqual(httpCalls[0].model, 'deepseek-reasoner', 'custom bot.model overrides engine model');

    // 4. Antigravity decoupled baseModel + tier selection (no conflicting --effort)
    store.setBotModelConfig({ botId: agBot.id, scope: 'bot', model: 'gemini-4-neon', effort: 'xhigh' });
    await tasks.runChat({ botId: agBot.id, prompt: 'hi ag', allowDispatch: false, allowDiscuss: false });
    const agCalls = fs.readFileSync(agyCallsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const agChatCall = agCalls.find((a) => a.includes('-p'));
    assert.strictEqual(agChatCall[agChatCall.indexOf('--model') + 1], 'gemini-4-neon-xhigh');
    assert(!agChatCall.includes('--effort'), 'tier-synthesized agy call must not pass conflicting --effort');

    // 5. Group chat preset + isolated group override + syncToGlobal
    const freshGrp = store.listBots().find((b) => b.id === grp.id);
    const speedOverrides = await modelCatalog.buildGroupPresetOverrides(freshGrp, 'speed', store.listBots());
    assert.strictEqual(speedOverrides[agBot.id].model, 'gemini-helium');
    assert.strictEqual(speedOverrides[agBot.id].effort, 'low');
    assert.strictEqual(speedOverrides[dsBot.id].model, 'deepseek-chat');
    store.setBotModelConfig({ botId: grp.id, scope: 'bot', groupModelOverrides: speedOverrides, groupPresetMode: 'speed' });
    // Single bot model must remain untouched!
    assert.strictEqual(store.listBots().find((b) => b.id === agBot.id).model, 'gemini-4-neon', 'group override must not mutate single bot default');

    await tasks.runGroupChat({ group: store.listBots().find((b) => b.id === grp.id), prompt: '@Antigravity 测一下群模型', threadId: grp.id });
    const agCallsAfterGroup = fs.readFileSync(agyCallsFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)).filter((a) => a.includes('-p'));
    const lastAgGroupCall = agCallsAfterGroup[agCallsAfterGroup.length - 1];
    assert.strictEqual(lastAgGroupCall[lastAgGroupCall.indexOf('--model') + 1], 'gemini-helium-low', 'group turn synthesizes gemini-helium + low -> gemini-helium-low');

    // 6. Sync member model from group to global
    store.setBotModelConfig({
      botId: grp.id,
      scope: 'bot',
      memberId: dsBot.id,
      model: 'deepseek-chat',
      effort: 'low',
      syncToGlobal: true
    });
    assert.strictEqual(store.listBots().find((b) => b.id === dsBot.id).model, 'deepseek-chat');
    assert.strictEqual(store.listBots().find((b) => b.id === dsBot.id).effort, 'low');

    console.log('ALL MODEL SWITCHER TESTS PASSED');
  } finally {
    httpServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

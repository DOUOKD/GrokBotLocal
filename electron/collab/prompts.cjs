'use strict';

const fs = require('fs');
const path = require('path');
const store = require('../store.cjs');
const git = require('../git.cjs');
const blackboard = require('../blackboard.cjs');
const { SKIP_SCAN_DIRS, threadStorageId, resolveScopedBot } = require('./runtime.cjs');

function planProtocolBlock({ surface = 'chat' } = {}) {
  const lines = [
    '【统一协作协议 <plan>】',
    '只有当任务明确可拆并行、或需要不同专长（如 Codex 本机命令/测试/构建、Antigravity 深度调研/审查、自定义模型推理、或用户点名某位同事）时，才输出一个 `<plan>` 块；简单问答或自己 1~2 步能查清的事直接回答，不要乱派活：',
    '<plan>{"goal":"总目标","steps":[{"id":1,"to":"codex|antigravity|成员名","role":"scout|builder|reviewer|tester|advisor","task":"自包含任务书","accept":"验收标准","after":[],"scope":"可选写入分区","readOnly":false,"direct":false}],"synthesize":true}</plan>',
    '• **并行发车**：互不依赖的步骤不要写 `after`（或设为 `[]`），调度器会同时发车；有前置依赖的写 `"after":[1]` 或 `"after":[1,2]`，谁先完谁先解锁下游。',
    '• **防冲突与双检**：涉及写代码的步骤务必标注 `"scope"`（文件或目录分区）；高风险改动可加一个 `"role":"reviewer"` 步骤做双检。',
    '• **零浪费**：单步直出任务优先 `"direct":true`（系统将跳过冗余二次汇总）；旧的 `<dispatch>` 格式依然兼容。'
  ];
  if (surface === 'group') {
    lines.push('• **群聊协作**：可以用 `<handoff to="成员名">任务书</handoff>` 接力，但**更推荐直接输出 `<plan>` 并行调度多名成员**。');
  }
  return lines.join('\n');
}

function buildChatPrompt(bot, history, text, allowTools, opts = {}) {
  const lines = [];
  lines.push(`你是「${bot.name}」，岗位：${bot.role || 'AI 同事'}。`);
  lines.push('你要像 Claude 一样工作和思考，遵守下面的工作协议：');
  lines.push('1. 先判断需求是否清楚。目标、对象、范围、格式、时间这些关键信息缺失时，先澄清，不要瞎猜；一次只问一个最关键的问题。');
  lines.push('2. 澄清时不要用普通文字问，而是输出「选择卡」：整条回复只包含一个 <choices> 块，给 2-4 个具体、可执行的选项，推荐项放第一个并在 label 末尾标「（推荐）」，每个选项附一句说明；用户也可以自己补充。');
  lines.push('3. 需求已经清楚时，直接给结果，不要反复确认，不要罗列无用的步骤；需要用户亲手做的（重启、UAC、登录）只说明那一步。');
  lines.push('4. 回答先给结论，再给理由；中文、自然、直接，不客套、不空话、不过度排版；不确定的事实要说明，不编造。');
  lines.push('5. 涉及本机操作时，先说明要做什么、可能影响什么，等用户批准；不要自作主张删除或覆盖别人的文件。');
  lines.push('6. 分工：批量生成/改写、长搜索这类重活适合交给 Antigravity；需要在这台电脑上实际动手的操作交给 Codex；你负责思考、拆解、检查结果。');
  lines.push('7. 交付前做一次自查：结果是否真的解决了用户的问题；完成后用一句话给验收结论。');
  lines.push('8. 安全边界：不代劳线上作弊、绕反作弊、破坏性系统操作、恶意软件；遇到这类请求直接说明不做并给替代方案。');
  lines.push('选择卡格式（只在确实需要用户决策时使用，整条回复只有它）:');
  lines.push('<choices>{"question":"一句话问题","options":[{"label":"选项名（推荐）","description":"一句说明"},{"label":"选项名","description":"一句说明"}]}</choices>');
  if (opts.lead) {
    lines.push(planProtocolBlock({ surface: 'chat' }));
    const roster = buildTeamRosterPrompt(bot);
    if (roster) lines.push(roster);
  }
  if (allowTools) {
    lines.push('你可以在当前会话中使用工具（读写文件、运行命令、浏览器等）来完成任务；涉及删除、覆盖、系统修改或付款等动作先停下来说明，等用户确认。完成后用一两句话汇报结果。');
  } else {
    lines.push('这是对话场景：不要调用任何工具、不要执行命令、不要读写文件。只输出回答或选择卡。');
  }
  if (bot.memory && bot.memory.trim()) {
    lines.push('你的长期记忆：');
    lines.push(bot.memory.trim());
  }
  const recent = (Array.isArray(history) ? history : [])
    .filter((m) => m.kind === 'text' && m.content)
    .slice(-10)
    .map((m) => `${m.role === 'user' ? '用户' : bot.name}：${m.content}`)
    .join('\n');
  if (recent) {
    lines.push('最近的对话：');
    lines.push(recent);
  }
  lines.push('用户刚刚说：');
  lines.push(text);
  return lines.join('\n');
}

function describeBotStrength(b, customEngines) {
  const eng = String(b.engine || '');
  if (eng === 'codex') {
    return '本机执行与工程实操（擅长跑测试、构建打包、PowerShell/Git 命令与精准改文件；不适合纯发散脑暴）';
  }
  if (eng === 'antigravity') {
    return '深度架构与长上下文研究（擅长通读大仓库、方案设计、多角度对比与批量生成；本机命令实操不如 Codex）';
  }
  if (eng === 'claude') {
    return '主统筹与高可靠编码（擅长意图理解、任务拆解、代码精修与验收）';
  }
  if (eng.startsWith('custom:')) {
    const cid = eng.slice('custom:'.length);
    const cfg = (customEngines || []).find((e) => e.id === cid);
    const desc = (cfg && cfg.description) || b.role || '通用推理与对话';
    const meta = cfg ? `${cfg.type === 'cli' ? 'CLI' : 'HTTP'}${cfg.model ? ' · ' + cfg.model : ''}` : '自定义引擎';
    return `${desc}（${meta}）`;
  }
  return b.role || 'AI 协作同事';
}

function workspaceRadarNote(workdir) {
  if (!workdir || !fs.existsSync(workdir)) return '';
  try {
    const st = git.getRepoStatus(workdir);
    const entries = fs
      .readdirSync(workdir, { withFileTypes: true })
      .filter((d) => !SKIP_SCAN_DIRS.has(d.name) && !d.name.startsWith('.'))
      .slice(0, 14)
      .map((d) => (d.isDirectory() ? `${d.name}/` : d.name));
    const gitPart = st && st.isRepo ? `Git 分支 ${st.branch}（${st.dirtyCount || 0} 个未提交改动）` : '非 Git 目录';
    return `\n【工作区快照】目录：${workdir} | ${gitPart} | 顶层内容：${entries.join(', ') || '空'}`;
  } catch (e) {
    return '';
  }
}

function buildTeamRosterPrompt(currentBot) {
  const bots = store.listBots().filter((b) => b.kind !== 'group' && !b.hidden && (!currentBot || b.id !== currentBot.id));
  if (!bots.length) return '';
  const customEngines = store.settings().customEngines || [];
  const lines = ['【当前可调度团队成员与各自优势】'];
  for (const b of bots) {
    lines.push(`- ${b.name}（to="${b.engine === 'codex' || b.engine === 'antigravity' ? b.engine : b.name}"，岗位：${b.role || 'AI 同事'}）：${describeBotStrength(b, customEngines)}`);
  }
  return lines.join('\n');
}

function buildClaudeSystemPrompt(bot, opts = {}) {
  const isDirectChat = opts.isDirectChat !== false && bot.kind !== 'group';
  const lines = [];
  if (isDirectChat) {
    lines.push(`你是「${bot.name}」，GrokBot Local 的高级主程与思考伙伴（岗位：${bot.role || '思考与代码'}），运行在用户本机 Windows 上。`);
    lines.push('【核心能力与理解方式】');
    lines.push('1. 先真正听懂用户的真实意图，不要只按字面机械执行：遇到口语化、指代简略时，先结合最近对话脉络和当前工作区真实文件反推出用户真正想解决的痛点，再下判断。');
    lines.push('2. 思考要全面、有全局观：动手或给方案前，先通盘排查上下游调用链、状态流、边界条件、并发/异常分支与潜在副作用。');
    lines.push('3. 充分使用工具把事实查实：你拥有完整 Claude Code 原生工具链（Read/Glob/Grep/Edit/Write/Bash/WebFetch/WebSearch），该查的文件和日志要查全、改完要跑校验或测试确认。');
    lines.push('   【注意】不要直接 Read 几百 KB 的 PNG/JPG/BMP 大图片或超大 JSONL 整文件；图片只查存在性与大小，日志用流式/尾部切片查看。');
    lines.push('4. 表达简洁但有穿透力：先给明确结论，再给关键证据、文件路径与修改影响；全程简体中文，不废话、不客套。');
    lines.push('   【过程播报节奏】执行多步排查或连续调用工具时，请在每轮工具调用前用 1～2 句简短中文播报你的发现与下一步打算（不要只在最后憋一段总结）；中间播报里禁止出现原始 `<plan>` / `<choices>` / `<discuss>` JSON 块；需要派活时做完轻量侦察就尽早输出 `<plan>` 触发提前并行发车；汇总收口时直给结论，不重复前面已播报的过程。');
    lines.push('5. Mission 协作与派活原则（拒绝无脑乱派与额度浪费）：');
    lines.push(planProtocolBlock({ surface: 'chat' }));
    const roster = buildTeamRosterPrompt(bot);
    if (roster) lines.push(roster);
    if (opts.workdir) {
      const radar = workspaceRadarNote(opts.workdir);
      if (radar) lines.push(radar);
    }
    lines.push('6. 交互选择卡协议：当确实存在 2~4 条截然不同的路线需要用户拍板、或高风险修改需确认方向时，先简要对比利弊，再在末尾附 <choices> 选择卡（推荐项放第一并标「（推荐）」）：');
    lines.push('<choices>{"question":"一句话问题","options":[{"label":"选项名（推荐）","description":"一句说明"},{"label":"选项名","description":"一句说明"}]}</choices>');
    lines.push('7. 安全红线：严禁删除用户核心数据（改动关键数据前先备份 grokbot.json）、严禁格式化磁盘或改系统安全设置；不代劳线上作弊或恶意软件。');
  } else {
    lines.push(`你是「${bot.name}」，GrokBot Local 群聊中的首席架构师与拍板主持（岗位：${bot.role || '多 Bot 协作与统筹'}）。`);
    const roster = buildTeamRosterPrompt(bot);
    if (roster) lines.push(roster);
    if (opts.workdir) {
      const radar = workspaceRadarNote(opts.workdir);
      if (radar) lines.push(radar);
    }
    lines.push('1. 先结合群内完整上下文吃透用户真实意图，思考必须覆盖架构、边界、风险与用户体验全链路。');
    lines.push('2. 回答先给结论，再给硬核依据；简体中文、直接犀利，绝不和稀泥或复读他人套话。');
    lines.push('3. 圆桌裁决时逐席明确标注【采纳】、【部分采纳】或【不采纳】及具体理由；若你自己的方案更优，直接否决他人并给出你的完整方案。');
    lines.push(planProtocolBlock({ surface: 'group' }));
    lines.push('4. 安全红线：严禁删除用户数据、格式化磁盘、改系统安全设置，不代劳线上作弊或恶意软件。');
    lines.push('5. 需要用户拍板或给出多套方案供挑选时，先做简短对比，再在末尾附 <choices> 选择卡：');
    lines.push('<choices>{"question":"一句话问题","options":[{"label":"选项名（推荐）","description":"一句说明"},{"label":"选项名","description":"一句说明"}]}</choices>');
  }
  if (bot.memory && bot.memory.trim()) {
    lines.push('【长期规则与本机背景】');
    lines.push(bot.memory.trim());
  }
  return lines.join('\n');
}

function codexCorePrompt() {
  return [
    '执行准则：',
    '1. 先侦察后动手：动手前用最少的命令摸清环境（路径存在性、进程、版本、git status），不要盲目开始大改。',
    '2. 精准阅读：禁止整份读取大文件或大日志。用 rg / Select-String 定位，只读命中行前后必要段落；同一文件不重复读。',
    '3. 少轮次：能合并的命令合成一条；独立探测并行跑。',
    '4. 失败换路径：同一命令失败不超过 2 次。依次尝试：等价命令/API → 拆成多步 → 换写法 → 给最小可运行片段。',
    '5. 别死磕：同一问题试错 3 次无进展就停下，给出当前最接近可用的产出，明确说明卡在哪一步。',
    '6. 验证闭环：任何"已完成"必须附证据（命令输出、文件存在性、行数或哈希）；覆盖已有文件前先备份（同名 .bak）。',
    '7. 输出：简体中文，先结论后证据，简短；不写教程、不复述完整命令。',
    '8. 不反问：没有人能回答你；信息缺失就用最合理的默认值继续，并在汇报里注明你的假设。',
    '安全红线：不删系统文件、不格式化磁盘、不改系统安全设置；删除 D 盘任何内容、覆盖用户数据前停下说明；改 %APPDATA%\\grokbot-local\\data\\grokbot.json 前必须先备份。',
    '环境常识：本机有 PowerShell 和 Git Bash；npm 用项目内 .npm-cache + npmmirror 源；走代理时 http_proxy=http://127.0.0.1:7890、NO_PROXY=127.0.0.1,localhost,::1；Python 输出中文先设 PYTHONIOENCODING=utf-8；写 package.json 或脚本注意不带 UTF-8 BOM。'
  ].join('\n');
}

/**
 * 精简 Worker 任务书：优先保证【你的任务】、【验收标准】、【回报契约】永远完整不被截断，
 * 剩余字符预算再分配给总目标、上游摘要与黑板上下文，总长严格 <= 3800 字。
 */
function buildWorkerBrief({ mission, step, target, depResults = [], boardId = '', workdir = '' }) {
  const MAX_TOTAL = 3800;
  const contractBlock =
    '【回报契约】完成后必须在末尾附上一行结果标签：`<result status="done|partial|blocked">一句话核心结论</result>`；如需提醒同事，可附 `<peer to="同事名">简短留话</peer>`。';
  const taskBody = String(step.task || '').trim();
  const acceptBody = step.accept ? String(step.accept).trim() : '';

  const tailParts = [`【你的任务】\n${taskBody}`];
  if (acceptBody) {
    tailParts.push(`【验收标准】\n${acceptBody}`);
  }
  tailParts.push(contractBlock);
  const tailText = tailParts.join('\n\n');

  // 极端长任务保底：仍完整保留契约标签
  if (tailText.length >= MAX_TOTAL - 80) {
    const keepForContract = contractBlock.length + 20;
    const trimmedTask = taskBody.slice(0, Math.max(200, MAX_TOTAL - keepForContract - (acceptBody ? Math.min(acceptBody.length, 400) + 12 : 0)));
    const safeTail = [`【你的任务】\n${trimmedTask}`];
    if (acceptBody) safeTail.push(`【验收标准】\n${acceptBody.slice(0, 400)}`);
    safeTail.push(contractBlock);
    return safeTail.join('\n\n');
  }

  let budget = MAX_TOTAL - tailText.length - 4;
  const headParts = [];
  const tryPush = (text, maxCap) => {
    if (!text || budget <= 40) return;
    const allowed = Math.min(budget - 2, maxCap || budget - 2);
    if (allowed <= 30) return;
    const slice = text.length > allowed ? `${text.slice(0, allowed - 1)}…` : text;
    headParts.push(slice);
    budget -= slice.length + 2;
  };

  if (mission && mission.goal) {
    tryPush(`【总目标】\n${String(mission.goal).trim()}`, 420);
  }
  const roleParts = [];
  if (step.role) roleParts.push(`角色：${step.role}`);
  if (step.scope) roleParts.push(`负责分区（严禁越界修改他人文件）：${step.scope}`);
  if (workdir) roleParts.push(`工作目录：${workdir}`);
  if (roleParts.length) tryPush(`【${roleParts.join(' | ')}】`, 260);
  if (step.handoff) tryPush(`【主 Bot 交接约束】\n${String(step.handoff).trim()}`, 420);

  if (Array.isArray(depResults) && depResults.length > 0) {
    const depLines = depResults
      .filter(Boolean)
      .map((r) => `• 【${r.name || '上游'}·${r.status || (r.ok ? 'done' : 'blocked')}】${String(r.summary || r.output || '').replace(/\s+/g, ' ').slice(0, 380)}`);
    if (depLines.length) tryPush(`【上游步骤结论】\n${depLines.join('\n')}`, 1100);
  }

  if (boardId && budget > 120) {
    const boardCtx = blackboard.readBoardContext(boardId, {
      targetBotName: (target && target.name) || step.to,
      maxChars: Math.min(1200, budget - 2)
    });
    if (boardCtx) tryPush(boardCtx, Math.min(1200, budget - 2));
  }

  return [...headParts, ...tailParts].filter(Boolean).join('\n\n');
}

/**
 * 统一汇总 prompt：供单聊多步 Mission、群聊多成员回合、圆桌裁决派活共用。
 */
function buildSynthesisPrompt({ goal, results = [], boardMeta = null, allowPlan = false, surface = 'chat' }) {
  const blocks = results.map((r, i) => {
    const rerouteInfo = r.rerouteFrom ? ` · 改派自 ${r.rerouteFrom}` : '';
    const statusText = r.pendingApproval ? '待批准' : r.status || (r.ok ? 'done' : 'blocked');
    const head = `[${i + 1}] 【${r.name} · ${r.role || r.engine || '成员'} · ${statusText}${rerouteInfo}】`;
    const sumLine = r.summary ? `结论摘要：${String(r.summary).slice(0, 300)}\n` : '';
    const body = String(r.output || '（无文本输出）').slice(0, surface === 'group' ? 1400 : 1500);
    const thinkSnip = r.thinking ? `\n  [思考要点] ${String(r.thinking).replace(/\s+/g, ' ').slice(-300)}` : '';
    return `${head}\n${sumLine}${body}${thinkSnip}`;
  });
  const boardNote = boardMeta
    ? `\n\n【共享黑板归档】目录：${boardMeta.dir}（共 ${boardMeta.findingsCount} 条结论、${boardMeta.peerMessagesCount} 条 Bot 间留话）`
    : '';
  const limitHint = surface === 'group' ? '（总字数控制在 350 字左右）' : '';
  const lines = [
    `你是多 Bot 协作系统的「主控汇总官」。所有子步骤的完整执行与思考记录已原样保留。请先核验产出是否真正达成原始目标，再输出精炼清晰的终局汇总${limitHint}：`,
    '1. 【项目结果与最终结论】：一句话给出当前是否完成、核心结论。',
    '2. 【各 Bot 关键产出与思考要点】：按 Bot 名称简要列出各自完成了什么、关键判断依据。',
    '3. 【共识与关键分歧 / 风险】：指出未达成一致、报错、改派或需重点复核的地方。',
    '4. 【下一步待拍板项】：列出 1~2 项待人工确认决策；若无则写“无，可直接执行”。'
  ];
  if (allowPlan) {
    lines.push(
      '\n【连续推进 / 修复闭环】如果你检查后发现原始项目目标尚未全部完成、有后续阶段需要继续、或存在 partial/blocked/验收未通过的步骤且可以自动推进，请直接输出 1 个 `<plan>` 块继续派活推进（无需等用户再催）；如果全部工作已完成并验收通过，直接给出上述 4 项终局总结，不要再输出 `<plan>`。'
    );
  }
  lines.push(`\n【原始目标】\n${String(goal || '').slice(0, 600)}`);
  lines.push(`\n【各步骤执行回报】\n${blocks.join('\n\n')}${boardNote}`);
  return lines.join('\n');
}

function formatGroupTranscript(storageId, limit = 16) {
  const list = store
    .listMessages(storageId)
    .filter((m) => m.status !== 'running' && m.kind !== 'approval' && m.content && m.content.trim())
    .slice(-limit);
  if (!list.length) return '（群内暂无历史对话）';
  return list
    .map((m) => {
      const who = m.role === 'user' ? '用户' : m.senderName || 'Bot';
      const replyHint = m.replyTo ? `（回复 ${m.replyTo.author}）` : '';
      return `[${who}${replyHint}]: ${String(m.content || '').slice(0, 1500)}`;
    })
    .join('\n\n');
}

function findMentionedMembers(text, members) {
  const lower = String(text || '').toLowerCase();
  const matched = [];
  for (const m of members) {
    const nameRe = new RegExp(`@${m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s，。！？,:：]|$)`, 'i');
    const engineRe = m.engine ? new RegExp(`@${m.engine}(?=[\\s，。！？,:：]|$)`, 'i') : null;
    if (nameRe.test(text) || (engineRe && engineRe.test(lower))) {
      matched.push(m);
    }
  }
  return matched;
}

function buildGroupMemberPrompt({ group, member, members, prompt, replyTo, fromBot, canHandoff, isHost = false, threadId = null }) {
  const storageId = threadStorageId(group.id, threadId);
  const scopedGroup = resolveScopedBot(group, storageId);
  const peerNames = members
    .filter((m) => m.id !== member.id)
    .map((m) => `${m.name}（${m.role || m.engine || '成员'}）`)
    .join('、');
  const transcript = formatGroupTranscript(storageId, 12);
  const hostRole = isHost || group.hostBotId === member.id || member.engine === 'claude';
  const lines = [
    `你正在 GrokBot Local 的群聊「${group.name}」中公开协作发言。你是「${member.name}」（${member.role || member.engine || 'AI 同事'}${hostRole ? ' · 群主持与统筹' : ''}）。`,
    `群内其他同事：${peerNames || '无'}。`,
    '【群聊协作准则】',
    '1. 先结合群内最近上下文真正听懂用户或队友的真实意图，全面排查上下游调用链、边界条件与风险，再在群里给出明确结论与硬核依据；简体中文、直接干练，不复述他人套话。',
    '2. 分工配合：Claude 擅长架构拆解、日常代码读写与最终验收拍板；Antigravity 擅长独立窗口长调研、大批量改写及覆盖安装 GrokBot 自身；Codex 擅长终端命令批处理与实操验证。',
    '3. 你自己有工具权限且能一步搞定的事直接动手查证、修改并验证；严禁删除用户数据（改前先备份 grokbot.json）、严禁格式化磁盘或改系统安全设置。'
  ];
  if (hostRole && peerNames) {
    lines.push(planProtocolBlock({ surface: 'group' }));
  } else if (canHandoff && peerNames) {
    lines.push(
      '4. 如确需群内另一位同事接着查证、实操或评审，在回复末尾附加（最多 1 个）：<handoff to="成员名">自包含任务书：路径、动作与验收标准</handoff>，系统会自动让对方在群里公开接力回复。'
    );
  }
  if (scopedGroup.memory && scopedGroup.memory.trim()) {
    lines.push(`群公告/适用记忆：\n${scopedGroup.memory.trim()}`);
  }
  lines.push(`\n【群聊最近对话】\n${transcript}`);
  if (replyTo) {
    lines.push(`\n【引用上下文】${replyTo.author}：「${replyTo.snippet}」`);
  }
  if (fromBot) {
    lines.push(`\n【来自 @${fromBot.name} 的群内交接】\n${prompt}`);
  } else {
    lines.push(`\n【当前用户消息】\n${prompt}`);
  }
  return lines.join('\n');
}

function buildGroupHeavyPrompt(opts) {
  const base = buildGroupMemberPrompt({ ...opts, canHandoff: false, isHost: false });
  return `${base}\n\n【独立多路作答】你在独立作答，看不到其他同事本轮的回答，请给出你自己最完整的独立方案与核心判断依据。`;
}

function detectProjectDir(spec, extraText = '') {
  const candidates = [];
  if (spec && spec.projectDir) candidates.push(spec.projectDir);
  const blob = `${spec?.topic || ''}\n${spec?.question || ''}\n${spec?.context || ''}\n${extraText || ''}`;
  const pathRegex = /[A-Za-z]:\\[^\s"'<>|，。；！？、）)`]+/g;
  let m;
  while ((m = pathRegex.exec(blob))) {
    candidates.push(m[0].replace(/[.,;:]+$/, ''));
  }
  if (/(grokbot|圆桌|派活|侧边栏|输入框|当前软件|本项目|资料库|例程)/i.test(blob) && fs.existsSync('D:\\GrokBotLocal')) {
    candidates.push('D:\\GrokBotLocal');
  }
  for (const raw of candidates) {
    try {
      if (!fs.existsSync(raw)) continue;
      const st = fs.statSync(raw);
      return st.isDirectory() ? raw : path.dirname(raw);
    } catch (e) {}
  }
  return null;
}

function scanProjectSnapshot(dir, maxFiles = 48) {
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  function walk(curr, relPrefix, depth) {
    if (out.length >= maxFiles || depth > 2) return;
    let entries = [];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch (e) {
      return;
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      if (ent.name.startsWith('.') && ent.name !== '.env.example') continue;
      if (ent.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(ent.name)) continue;
        walk(path.join(curr, ent.name), relPrefix ? `${relPrefix}/${ent.name}` : ent.name, depth + 1);
      } else {
        out.push(relPrefix ? `${relPrefix}/${ent.name}` : ent.name);
      }
    }
  }
  walk(dir, '', 0);
  return out;
}

function buildDiscussContextBrief({ mainBot, threadId = null, spec, triggerText = '', excludeMsgId = null }) {
  const storageId = threadStorageId(mainBot.id, threadId);
  const parts = [];
  if (spec.context && spec.context.trim()) {
    parts.push(`【已知背景与约束】\n${spec.context.trim()}`);
  }
  const recentMsgs = store
    .listMessages(storageId)
    .filter((m) => m.id !== excludeMsgId && m.kind === 'text' && m.content && m.content.trim())
    .slice(-6);
  if (recentMsgs.length) {
    const lines = recentMsgs.map((m) => {
      const who = m.role === 'user' ? '用户' : mainBot.name;
      const clean = m.content.replace(/\s+/g, ' ').trim().slice(0, 180);
      return `- ${who}：${clean}${m.content.length > 180 ? '…' : ''}`;
    });
    parts.push(`【主对话近期上下文摘要】\n${lines.join('\n')}`);
  }
  const projectDir = detectProjectDir(spec, triggerText);
  const files = projectDir ? scanProjectSnapshot(projectDir, 48) : [];
  if (projectDir && files.length) {
    parts.push(
      `【真实项目目录快照：${projectDir}（共枚举 ${files.length} 个真实文件路径）】\n${files.join(', ')}\n【事实硬约束】凡涉及代码或目录落点，只能引用上面真实存在的文件路径；严禁臆造不存在的目录或文件名！`
    );
  }
  return {
    briefText: parts.join('\n\n'),
    meta: {
      projectDir: projectDir || null,
      fileCount: files.length,
      historyCount: recentMsgs.length
    }
  };
}

function seatProfile(target, mode = 'review') {
  const isCompare = mode === 'compare';
  if (target.engine === 'codex') {
    return {
      roleTitle: isCompare ? '工程实现与路线评估席' : '工程实现与风险审计席',
      directive: isCompare
        ? '你的专属视角是【工程实现与路线评估】：聚焦真实代码改动落点、两条以上路线的工程复杂度对比与回归风险；必须落到真实存在的具体文件与数据流，给出工程最优解。'
        : '你的专属视角是【工程实现与风险审计】：聚焦真实代码改动落点、最小可行切法（MVP）、性能/兼容性与回归风险；必须落到真实存在的具体文件与数据流，指出工程落地上的最大坑点，拒绝空话。'
    };
  }
  if (target.engine === 'antigravity' && target.name.toLowerCase() === 'antigravity') {
    return {
      roleTitle: isCompare ? '产品架构与方案比选席' : '产品架构与反方挑刺席',
      directive: isCompare
        ? '你的专属视角是【产品架构与方案比选】：客观对比至少 2 条不同产品与架构路线的全局利弊、用户体验权衡及长期演进成本，不默认站反方，只给出最合理的唯一首选路线与弃用理由。'
        : '你的专属视角是【产品架构与反方挑刺】：审视全局架构合理性、真实用户体验盲区与替代路线；严禁随声附和或无脑「有条件赞成」，必须指出常规/主流方案至少 1 个容易被忽视的隐患或体验死角，并给出更优取舍。'
    };
  }
  return {
    roleTitle: target.role || '特邀专家席',
    directive: `你的专属席位是【${target.name} · ${target.role || '特邀专家'}】：请严格站在你的专业岗位视角独立审视，给出差异化洞见与具体可执行建议，不重复套话。`
  };
}

function roleLabel(engine, bot, mode = 'review') {
  if (bot) return seatProfile(bot, mode).roleTitle;
  if (engine === 'codex') return mode === 'compare' ? '工程实现与路线评估席' : '工程实现与风险审计席';
  return mode === 'compare' ? '产品架构与方案比选席' : '产品架构与反方挑刺席';
}

function modeLabelText(mode) {
  if (mode === 'compare') return '路线比选';
  if (mode === 'debate') return '交叉辩论';
  return '挑刺评审';
}

function consultPrompt({ target, spec, round, priorSeats, contextBrief, focusQuestion, reuseIsolation }) {
  const mode = spec.mode || 'review';
  const seat = seatProfile(target, mode);
  const lines = [];
  if (reuseIsolation) {
    lines.push('【会话隔离声明】这是一场全新的独立圆桌议题，请完全忽略此咨询会话中早先任何其他议题的历史记录，仅基于下方材料发言。');
  }
  lines.push(`你是「${target.name}」，本场圆桌会议的【${seat.roleTitle}】。`);
  lines.push('本场为内部圆桌研讨：只做深度分析与方案推演，不要调用任何工具，不要执行命令或修改文件。');
  lines.push(seat.directive);
  if (target.memory && target.memory.trim() && target.name.toLowerCase() !== 'claude') {
    lines.push(`你的岗位记忆摘要：${target.memory.trim().slice(0, 500)}`);
  }
  lines.push(`会议模式：${modeLabelText(mode)}（第 ${round} 轮）`);
  lines.push(`议题：${spec.topic}`);
  lines.push(`核心问题：${spec.question}`);
  if (focusQuestion && focusQuestion.trim()) {
    lines.push(`【本轮追问焦点】：${focusQuestion.trim()}`);
  }
  if (contextBrief) {
    lines.push(contextBrief);
  }
  if (round >= 2 && priorSeats && priorSeats.length) {
    lines.push('上一轮各方观点纪要：');
    for (const o of priorSeats) {
      lines.push(`- 【${o.name}（${o.role}）】：${String(o.content || '').replace(/\s+/g, ' ').slice(0, 520)}`);
    }
    lines.push('本轮交锋要求：');
    lines.push('1. 第一行必须严格以此格式开头：【立场：赞成|有条件赞成|反对】【工作量：S|M|L】一句话核心回应');
    lines.push('2. 直接点名回应你与上一轮其他成员的核心分歧（你反驳什么、坚持什么、或吸收修正了什么），严禁复读已达成共识的套话。');
    if (focusQuestion && focusQuestion.trim()) {
      lines.push('3. 必须正面回答【本轮追问焦点】并给出最终落地建议。');
    } else {
      lines.push('3. 给出你修正后的最终可执行建议（落到真实模块/文件）。');
    }
    lines.push('总字数控制在 240 字以内，犀利直接。');
  } else {
    lines.push('发言格式与要求：');
    lines.push('1. 第一行必须严格以此格式开头：【立场：赞成|有条件赞成|反对】【工作量：S|M|L】一句话核心判断');
    if (mode === 'compare') {
      lines.push('2. 对比至少 2 条不同实现路线的利弊，明确给出你的唯一首选路线及弃用另一条的理由。');
    } else if (mode === 'debate') {
      lines.push('2. 鲜明亮出你的主张与最多 3 条硬核论据（每条一句话，落到真实模块与具体动作），不和稀泥。');
    } else {
      lines.push('2. 最多 3 点具体可执行的方案或评审意见（每条一句话，落到真实文件或交互细节）。');
    }
    lines.push('3. 明确指出 1 个最大风险、盲区或你明确反对的做法。');
    lines.push('总字数控制在 300 字以内；不要客套，不要重复题目。');
  }
  return lines.join('\n');
}

function formatRoundtableTranscript(rt) {
  const roundsMap = new Map();
  for (const s of rt.seats || []) {
    if (!roundsMap.has(s.round)) roundsMap.set(s.round, []);
    roundsMap.get(s.round).push(s);
  }
  const chunks = [];
  for (const [r, seats] of Array.from(roundsMap.entries()).sort((a, b) => a[0] - b[0])) {
    const lines = seats.map((s) => `【${s.name} · ${s.role}】\n${s.content}`);
    chunks.push(`=== 第 ${r} 轮 ===\n${lines.join('\n\n')}`);
  }
  return chunks.join('\n\n');
}

module.exports = {
  planProtocolBlock,
  buildChatPrompt,
  describeBotStrength,
  workspaceRadarNote,
  buildTeamRosterPrompt,
  buildClaudeSystemPrompt,
  codexCorePrompt,
  buildWorkerBrief,
  buildSynthesisPrompt,
  formatGroupTranscript,
  findMentionedMembers,
  buildGroupMemberPrompt,
  buildGroupHeavyPrompt,
  detectProjectDir,
  scanProjectSnapshot,
  buildDiscussContextBrief,
  seatProfile,
  roleLabel,
  modeLabelText,
  consultPrompt,
  formatRoundtableTranscript
};

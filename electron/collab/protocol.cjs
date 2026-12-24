'use strict';

const blackboard = require('../blackboard.cjs');

const DISPATCH_LIMIT = 6;
const DISCUSS_LIMIT = 3;
const DISCUSS_ROUNDS = 4;

function repairJsonEscapes(str) {
  let out = '';
  let inStr = false;
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (!inStr) {
      if (ch === '"') inStr = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = str[i + 1] || '';
      if (next === '"' || next === '\\' || next === '/') {
        out += ch + next;
        i += 2;
        continue;
      }
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(str.slice(i + 2, i + 6))) {
        out += str.slice(i, i + 6);
        i += 6;
        continue;
      }
      if ((next === 'n' || next === 't' || next === 'r') && !/[a-zA-Z0-9_.-]/.test(str[i + 2] || '')) {
        out += ch + next;
        i += 2;
        continue;
      }
      out += '\\\\';
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function tryParseJson(raw) {
  const body = String(raw || '').trim();
  if (!body) return null;
  for (const candidate of [body, repairJsonEscapes(body)]) {
    try {
      return JSON.parse(candidate);
    } catch (e) {}
  }
  return null;
}

function parseChoices(content) {
  const m = /<choices>\s*([\s\S]*?)\s*<\/choices>/i.exec(content || '');
  if (!m) return null;
  const data = tryParseJson(m[1]);
  if (!data || !data.question || !Array.isArray(data.options) || data.options.length < 2) return null;
  const options = data.options
    .filter((o) => o && o.label)
    .slice(0, 4)
    .map((o) => ({ label: String(o.label), description: o.description ? String(o.description) : '' }));
  if (options.length < 2) return null;
  return { question: String(data.question), options };
}

function stripChoices(content) {
  return String(content || '').replace(/<choices>[\s\S]*?<\/choices>/gi, '').trim();
}

function parseSingleDispatchBody(rawBody) {
  const body = String(rawBody || '').trim();
  if (!body) return null;
  const data = tryParseJson(body);
  if (data) {
    const to = String(data.to || '').trim();
    const task = String(data.task || '').trim();
    if (to && task) {
      const afterRaw = data.after ?? data.dependsOn;
      const after = Array.isArray(afterRaw)
        ? afterRaw.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : Number.isFinite(Number(afterRaw)) && Number(afterRaw) > 0
        ? [Number(afterRaw)]
        : [];
      return {
        to,
        task,
        why: data.why ? String(data.why) : '',
        handoff: data.handoff ? String(data.handoff) : '',
        role: data.role ? String(data.role).trim() : '',
        scope: data.scope ? String(data.scope).trim() : '',
        accept: data.accept ? String(data.accept).trim() : '',
        readOnly: Boolean(data.readOnly),
        after,
        direct: Boolean(data.direct || data.noSummary)
      };
    }
  }
  const toMatch = /"to"\s*:\s*"([^"]+)"/i.exec(body);
  const taskMatch = /"task"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"why"\s*:\s*"([\s\S]*?)"\s*)?\}\s*$/i.exec(body);
  if (toMatch && taskMatch && taskMatch[1].trim()) {
    return {
      to: toMatch[1].trim(),
      task: taskMatch[1].trim(),
      why: taskMatch[2] ? taskMatch[2].trim() : '',
      handoff: '',
      role: '',
      scope: '',
      accept: '',
      readOnly: false,
      after: [],
      direct: false
    };
  }
  return null;
}

function parseDispatches(content) {
  const text = String(content || '');
  const items = [];
  const reJson = /<dispatch>\s*([\s\S]*?)\s*<\/dispatch>/gi;
  let m;
  while ((m = reJson.exec(text)) && items.length < DISPATCH_LIMIT) {
    const parsed = parseSingleDispatchBody(m[1]);
    if (parsed) items.push(parsed);
  }
  const reAttr = /<dispatch\s+to=["']([^"']+)["']([^>]*)>([\s\S]*?)<\/dispatch>/gi;
  while ((m = reAttr.exec(text)) && items.length < DISPATCH_LIMIT) {
    const to = m[1].trim();
    const attrs = m[2] || '';
    const task = String(m[3] || '').trim();
    const afterM = /\bafter=["']?(\d+)["']?/i.exec(attrs);
    const roleM = /\brole=["']([^"']+)["']/i.exec(attrs);
    const scopeM = /\bscope=["']([^"']+)["']/i.exec(attrs);
    const direct = /\bdirect(?:=["']?true["']?)?/i.test(attrs);
    if (to && task) {
      items.push({
        to,
        task,
        why: '',
        handoff: '',
        role: roleM ? roleM[1].trim() : '',
        scope: scopeM ? scopeM[1].trim() : '',
        accept: '',
        readOnly: false,
        after: afterM ? [Number(afterM[1])] : [],
        direct
      });
    }
  }
  return items;
}

function stripDispatches(content) {
  return String(content || '')
    .replace(/<dispatch(?:\s+[^>]*)?>[\s\S]*?<\/dispatch>/gi, '')
    .trim();
}

function normalizePlanSteps(rawSteps) {
  const list = Array.isArray(rawSteps) ? rawSteps.slice(0, DISPATCH_LIMIT) : [];
  const steps = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || typeof s !== 'object') continue;
    const to = String(s.to || '').trim();
    const task = String(s.task || '').trim();
    if (!to || !task) continue;
    const id = Number.isFinite(Number(s.id)) && Number(s.id) > 0 ? Math.floor(Number(s.id)) : i + 1;
    const afterRaw = s.after ?? s.dependsOn;
    const after = Array.isArray(afterRaw)
      ? afterRaw.map(Number).filter((n) => Number.isFinite(n) && n > 0)
      : Number.isFinite(Number(afterRaw)) && Number(afterRaw) > 0
      ? [Number(afterRaw)]
      : [];
    steps.push({
      id,
      to,
      role: s.role ? String(s.role).trim() : '',
      task,
      accept: s.accept ? String(s.accept).trim() : '',
      after,
      scope: s.scope ? String(s.scope).trim() : '',
      readOnly: Boolean(s.readOnly),
      direct: Boolean(s.direct || s.noSummary),
      why: s.why ? String(s.why).trim() : '',
      handoff: s.handoff ? String(s.handoff).trim() : ''
    });
  }
  const validIds = new Set(steps.map((s) => s.id));
  for (const s of steps) {
    s.after = s.after.filter((dep) => dep !== s.id && validIds.has(dep));
  }
  return steps;
}

/**
 * 统一协作计划解析器：优先解析 <plan>...</plan>，找不到则兼容解析旧的 <dispatch> 块。
 */
function parsePlan(content, fallbackGoal = '') {
  const text = String(content || '');
  const m = /<plan>\s*([\s\S]*?)\s*<\/plan>/i.exec(text);
  if (m) {
    const data = tryParseJson(m[1]);
    if (data && Array.isArray(data.steps)) {
      const steps = normalizePlanSteps(data.steps);
      if (steps.length > 0) {
        return {
          goal: String(data.goal || fallbackGoal || '').trim(),
          steps,
          synthesize: data.synthesize === undefined ? true : Boolean(data.synthesize)
        };
      }
    }
  }
  const dispatches = parseDispatches(text);
  if (dispatches.length > 0) {
    const steps = normalizePlanSteps(
      dispatches.map((d, idx) => ({
        id: idx + 1,
        to: d.to,
        role: d.role,
        task: d.task,
        accept: d.accept || '',
        after: d.after || [],
        scope: d.scope || '',
        readOnly: Boolean(d.readOnly),
        direct: Boolean(d.direct),
        why: d.why || '',
        handoff: d.handoff || ''
      }))
    );
    if (steps.length > 0) {
      return {
        goal: String(fallbackGoal || '').trim(),
        steps,
        synthesize: !steps.every((s) => s.direct)
      };
    }
  }
  return null;
}

function stripPlan(content) {
  return String(content || '')
    .replace(/<plan>\s*[\s\S]*?\s*<\/plan>/gi, '')
    .trim();
}

function planFromHandoffs(handoffs, afterId = null) {
  const list = Array.isArray(handoffs) ? handoffs : [];
  const steps = list
    .filter((h) => h && h.to && h.task)
    .slice(0, DISPATCH_LIMIT)
    .map((h, idx) => ({
      id: idx + 1,
      to: String(h.to).trim(),
      role: 'worker',
      task: String(h.task).trim(),
      accept: '',
      after: afterId ? [Number(afterId)] : [],
      scope: '',
      readOnly: false,
      direct: false,
      why: '群内交接接力',
      handoff: ''
    }));
  if (!steps.length) return null;
  return { goal: '', steps, synthesize: true };
}

function parseResult(content) {
  const text = String(content || '');
  const m = /<result\s+status=["']?(done|partial|blocked)["']?\s*>([\s\S]*?)<\/result>/i.exec(text);
  if (m) {
    return {
      status: String(m[1]).toLowerCase(),
      summary: String(m[2] || '').trim()
    };
  }
  const mNoAttr = /<result>([\s\S]*?)<\/result>/i.exec(text);
  if (mNoAttr) {
    return { status: null, summary: String(mNoAttr[1] || '').trim() };
  }
  return { status: null, summary: '' };
}

function stripResult(content) {
  return String(content || '')
    .replace(/<result(?:\s+[^>]*)?>[\s\S]*?<\/result>/gi, '')
    .trim();
}

function parseDeliverable(content) {
  const m = /<deliverable>([\s\S]*?)<\/deliverable>/i.exec(String(content || ''));
  return m ? m[1].trim().slice(0, 4000) : '';
}

function stripDeliverable(content) {
  return String(content || '').replace(/<deliverable>[\s\S]*?<\/deliverable>/gi, '').trim();
}

function normalizeDiscussMode(raw) {
  const m = String(raw || '').toLowerCase().trim();
  if (m === 'compare' || m === 'brainstorm') return 'compare';
  if (m === 'debate') return 'debate';
  return 'review';
}

function parseDiscuss(content) {
  const m = /<discuss>\s*([\s\S]*?)\s*<\/discuss>/i.exec(content || '');
  if (!m) return null;
  const d = tryParseJson(m[1]);
  if (!d) return null;
  const topic = String(d.topic || '').trim();
  const question = String(d.question || d.topic || '').trim();
  if (!topic || !question) return null;
  const mode = normalizeDiscussMode(d.mode);
  const context = d.context ? String(d.context).trim() : '';
  const projectDir = d.projectDir ? String(d.projectDir).trim() : '';
  const raw = Array.isArray(d.with) && d.with.length ? d.with : ['antigravity', 'codex'];
  const participants = raw.map((x) => String(x).trim()).filter(Boolean).slice(0, DISCUSS_LIMIT);
  const defaultRounds = mode === 'debate' ? 2 : 1;
  const rounds = Math.max(1, Math.min(2, Number(d.rounds) || defaultRounds));
  return { topic, question, context, projectDir, mode, participants, rounds };
}

function stripDiscuss(content) {
  return String(content || '').replace(/<discuss>[\s\S]*?<\/discuss>/gi, '').trim();
}

function parseHandoffs(content) {
  const items = [];
  const re = /<handoff\s+to=["']([^"']+)["']\s*>([\s\S]*?)<\/handoff>/gi;
  let m;
  while ((m = re.exec(content || '')) && items.length < 4) {
    const to = String(m[1] || '').trim();
    const task = String(m[2] || '').trim();
    if (to && task) items.push({ to, task });
  }
  return items;
}

function stripHandoffs(content) {
  return String(content || '')
    .replace(/<handoff\s+to=["']([^"']+)["']\s*>([\s\S]*?)<\/handoff>/gi, (_all, to, task) => {
      const clean = String(task || '').trim();
      return clean ? `\n\n> ↪ 交接给 **@${to}**：${clean}` : '';
    })
    .trim();
}

function stripProtocol(content) {
  let s = String(content || '');
  s = stripPlan(s);
  s = stripDispatches(s);
  s = stripDiscuss(s);
  s = stripResult(s);
  s = blackboard.stripPeerMessages(s);
  s = stripHandoffs(s);
  return s.trim();
}

function extractExplicitMemory(text) {
  const s = String(text || '').trim();
  if (!s || s.includes('\n')) return null;
  const m = /^(?:请?记住|记下|保存到记忆|写进记忆|以后都按这个来|以后记住)[：:，,\s]+(.{2,240})$/i.exec(s);
  return m ? m[1].trim() : null;
}

function needsComputer(text) {
  if (
    /(打开|点击|安装|卸载|下载|截图|录屏|移动到|复制到|删除|发送|上传|提交|扫码|付款|购买|下单|填写|打开网页|访问网站|powershell|cmd|命令行)/i.test(
      text
    )
  ) {
    return true;
  }
  if (/(操作|整理|清理|运行|执行).*(电脑|桌面|文件|程序|命令|终端)/i.test(text)) return true;
  if (/(电脑|桌面|文件夹).*(操作|整理|清理|打开|截图)/i.test(text)) return true;
  return false;
}

module.exports = {
  DISPATCH_LIMIT,
  DISCUSS_LIMIT,
  DISCUSS_ROUNDS,
  repairJsonEscapes,
  parseChoices,
  stripChoices,
  parseSingleDispatchBody,
  parseDispatches,
  stripDispatches,
  parsePlan,
  stripPlan,
  planFromHandoffs,
  parseResult,
  stripResult,
  parseDeliverable,
  stripDeliverable,
  normalizeDiscussMode,
  parseDiscuss,
  stripDiscuss,
  parseHandoffs,
  stripHandoffs,
  stripProtocol,
  extractExplicitMemory,
  needsComputer
};

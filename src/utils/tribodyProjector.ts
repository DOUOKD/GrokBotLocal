import { Bot, EngineStatus, Message, PlanetPresetId, Task } from '../types';
import { defaultPlanetForBot, getPlanetMeta } from './agentPresets';

export type RoleId = string;

export interface OrbitSatellite {
  id: string;
  label: string;
  taskId?: string;
}

export interface TriBodyNodeData {
  id: RoleId;
  botId?: string;
  roleKind: 'hub' | 'executor' | 'advisor';
  planetPreset: PlanetPresetId;
  planetRing: boolean;
  name: string;
  provider: string;
  roleZh: string;
  color: string;
  accent: string;
  radius: number;
  remainingPct: number | null;
  burnRatePctPerH: number | null;
  resetsAt: string | null;
  windowLabel: string;
  source: string;
  pool?: string;
  pressure: 'normal' | 'warning' | 'critical' | 'unknown';
  satellites: OrbitSatellite[];
  active: boolean;
  msgCount: number;
  totalTokens: number;
  avgDurationMs: number;
  lastReply?: string;
}

export interface TriBodyLink {
  source: RoleId;
  target: RoleId;
  kind: 'dispatch' | 'receipt' | 'consult';
  active: boolean;
}

export interface TriBodyEvent {
  id: string;
  source: RoleId;
  target: RoleId;
  kind: 'dispatch' | 'receipt' | 'consult';
  summary: string;
  status: string;
  at: string;
  active: boolean;
}

export interface TriBodyGateRecord {
  id: string;
  gate: 'visual_or_tone' | 'major_plan_fork' | 'rework_arbitration';
  reason: string;
  at: string;
  override?: boolean;
}

export interface TriBodySnapshot {
  isDemo: boolean;
  serverTime: string;
  routing: {
    tier: 'normal' | 'thin_hub' | 'recovery' | 'circuit_breaker';
    summaryZh: string;
    trackHintZh: string;
  };
  nodes: TriBodyNodeData[];
  links: TriBodyLink[];
  events: TriBodyEvent[];
  gates: {
    limit: number;
    used: number;
    remaining: number;
    mode: 'normal' | 'unknown_quota' | 'circuit_breaker';
    recent: TriBodyGateRecord[];
  };
  agyStatus: {
    ok: boolean;
    at?: number;
    error?: string;
  };
}

function pressureOf(pct: number | null): 'normal' | 'warning' | 'critical' | 'unknown' {
  if (pct === null || !Number.isFinite(pct)) return 'unknown';
  if (pct <= 15) return 'critical';
  if (pct <= 30) return 'warning';
  return 'normal';
}

function extractAgyPools(quotaAG: any) {
  let gemini: { pct: number; reset: string | null; window: string } | null = null;
  let claudeGpt: { pct: number; reset: string | null; window: string } | null = null;
  if (!quotaAG?.ok || !Array.isArray(quotaAG.groups)) return { gemini, claudeGpt };
  for (const g of quotaAG.groups) {
    const gName = String(g.name || '').toLowerCase();
    for (const b of g.buckets || []) {
      const bid = String(b.id || b.label || '').toLowerCase();
      const frac = Number(b.remaining);
      if (!Number.isFinite(frac) || frac < 0 || frac > 1) continue;
      const pct = Math.round(frac * 1000) / 10;
      const win = String(b.window || '').toLowerCase().includes('week') ? '7d' : '5h';
      const item = { pct, reset: b.reset || null, window: win };
      if (bid.includes('gemini') || gName.includes('gemini')) {
        if (!gemini || item.pct < gemini.pct) gemini = item;
      } else if (bid.includes('claude') || bid.includes('3p') || bid.includes('gpt') || gName.includes('claude')) {
        if (!claudeGpt || item.pct < claudeGpt.pct) claudeGpt = item;
      }
    }
  }
  return { gemini, claudeGpt };
}

export function buildLiveTriBodySnapshot(params: {
  bots: Bot[];
  messages: Record<string, Message[]>;
  tasks: Task[];
  engines: EngineStatus | null;
  quotaAG: any;
}): TriBodySnapshot {
  const { bots, messages, tasks, quotaAG } = params;
  const singleBots = bots.filter((b) => b.kind !== 'group' && !b.hidden);
  const hostBot =
    singleBots.find((b) => b.pinned && b.engine === 'claude') ||
    singleBots.find((b) => b.engine === 'claude') ||
    singleBots.find((b) => b.pinned) ||
    singleBots[0] ||
    null;

  const runningTasks = tasks.filter((t) => t.status === 'running' || t.status === 'queued' || t.status === 'needs_approval');
  const { gemini, claudeGpt } = extractAgyPools(quotaAG);

  const orderedBots = hostBot ? [hostBot, ...singleBots.filter((b) => b.id !== hostBot.id)] : [];

  const botStats = (b: Bot | null) => {
    if (!b) return { msgCount: 0, totalTokens: 0, avgDurationMs: 0, lastReply: undefined };
    const ms = (messages[b.id] || []).filter((m) => m.role === 'bot');
    const totalTokens = ms.reduce((s, m) => s + (Number(m.tokens) || 0), 0);
    const durs = ms.map((m) => Number(m.durationMs || 0)).filter((x) => x > 0);
    const avgDurationMs = durs.length ? Math.round(durs.reduce((a, c) => a + c, 0) / durs.length) : 0;
    const last = ms[ms.length - 1];
    return { msgCount: ms.length, totalTokens, avgDurationMs, lastReply: last?.content?.slice(0, 240) };
  };

  const quotaForBot = (bot: Bot) => {
    const eng = String(bot.engine || '').toLowerCase();
    if (eng === 'antigravity') {
      return {
        pct: gemini ? gemini.pct : null,
        reset: gemini?.reset || null,
        windowLabel: gemini?.window || 'Antigravity',
        pool: gemini ? 'gemini' : undefined
      };
    }
    if (eng === 'claude' || eng === 'codex') {
      return {
        pct: claudeGpt ? claudeGpt.pct : null,
        reset: claudeGpt?.reset || null,
        windowLabel: claudeGpt?.window || '本地引擎',
        pool: claudeGpt ? 'claude_gpt' : undefined
      };
    }
    return {
      pct: null,
      reset: null,
      windowLabel: eng.replace(/^custom:/, '') || '自定义接口',
      pool: undefined
    };
  };

  const nodes: TriBodyNodeData[] = orderedBots.map((b, idx) => {
    const isHub = idx === 0;
    const eng = String(b.engine || 'claude').toLowerCase();
    const roleKind: 'hub' | 'executor' | 'advisor' = isHub
      ? 'hub'
      : eng === 'antigravity'
      ? 'advisor'
      : 'executor';
    const { preset, ring } = defaultPlanetForBot(b, idx);
    const pMeta = getPlanetMeta(preset);
    const q = quotaForBot(b);
    const sats: OrbitSatellite[] = [];
    for (const t of runningTasks) {
      if (t.botId === b.id) {
        sats.push({
          id: t.id,
          label: String(t.prompt || '执行中任务').slice(0, 36),
          taskId: t.id
        });
      }
    }

    return {
      id: b.id,
      botId: b.id,
      roleKind,
      planetPreset: preset,
      planetRing: ring,
      name: b.name,
      provider: eng.replace(/^custom:/, ''),
      roleZh: isHub ? `主球 · ${b.role || '中枢调度'}` : `副球 · ${b.role || '协同执行'}`,
      color: pMeta.color,
      accent: pMeta.atmoColor,
      radius: isHub ? 0.54 : 0.31,
      remainingPct: q.pct,
      burnRatePctPerH: null,
      resetsAt: q.reset,
      windowLabel: q.windowLabel,
      source: q.pool && quotaAG?.ok ? 'agy_usage' : 'local_runtime',
      pool: q.pool,
      pressure: pressureOf(q.pct),
      satellites: sats.slice(0, 8),
      active: sats.length > 0,
      ...botStats(b)
    };
  });

  // Fallback placeholder if user has 0 bots
  if (nodes.length === 0) {
    nodes.push({
      id: 'hub',
      roleKind: 'hub',
      planetPreset: 'earth',
      planetRing: false,
      name: 'Claude 主 Bot',
      provider: 'claude',
      roleZh: '主球 · 中枢调度与收口',
      color: '#3B82F6',
      accent: '#38bdf8',
      radius: 0.54,
      remainingPct: null,
      burnRatePctPerH: null,
      resetsAt: null,
      windowLabel: '本地直连',
      source: 'local_runtime',
      pressure: 'unknown',
      satellites: [],
      active: false,
      msgCount: 0,
      totalTokens: 0,
      avgDurationMs: 0
    });
  }

  const hubNode = nodes[0];
  const nodeIds = new Set(nodes.map((n) => n.id));
  const recentTasks = [...tasks].slice(-16).reverse();
  const events: TriBodyEvent[] = [];
  const links: TriBodyLink[] = [];

  const addLink = (source: RoleId, target: RoleId, kind: 'dispatch' | 'receipt' | 'consult', active: boolean) => {
    if (source === target || !nodeIds.has(source) || !nodeIds.has(target)) return;
    const ex = links.find((l) => l.source === source && l.target === target);
    if (!ex) links.push({ source, target, kind, active });
    else if (active) ex.active = true;
  };

  for (const t of recentTasks) {
    const targetNode = nodes.find((n) => n.botId === t.botId) || nodes[1] || hubNode;
    const isRunning = t.status === 'running' || t.status === 'queued';
    const sourceId = targetNode.id === hubNode.id && nodes[1] ? nodes[1].id : hubNode.id;
    const kind: 'dispatch' | 'receipt' | 'consult' =
      targetNode.roleKind === 'advisor' ? 'consult' : t.status === 'done' ? 'receipt' : 'dispatch';
    addLink(sourceId, targetNode.id, kind, isRunning);
    events.push({
      id: t.id,
      source: kind === 'receipt' ? targetNode.name : hubNode.name,
      target: kind === 'receipt' ? hubNode.name : targetNode.name,
      kind,
      summary: String(t.prompt || '协作任务').slice(0, 80),
      status: t.status,
      at: String(t.endedAt || t.createdAt || new Date().toISOString()),
      active: isRunning
    });
  }

  const execNode = nodes.find((n) => n.roleKind === 'executor');
  const advNode = nodes.find((n) => n.roleKind === 'advisor');
  const hubPct = hubNode.remainingPct;
  const execPct = execNode?.remainingPct ?? null;
  const advPct = advNode?.remainingPct ?? null;

  let tier: TriBodySnapshot['routing']['tier'] = 'normal';
  let summaryZh = `主球 ${hubNode.name} 统筹调度 · 共 ${nodes.length} 颗星球协同在线（新增 Agent 自动加入星盘）`;
  let trackHintZh = '推荐 Track 2 并行协作，保留完整思考轨迹与主 Bot 自动收口';
  if (advPct !== null && advPct < 30) {
    tier = 'circuit_breaker';
    summaryZh = `副球 ${advNode?.name || 'Antigravity'} 额度低于 30%（${advPct}%），重调研已收窄为轻量简报`;
    trackHintZh = `建议由主球 ${hubNode.name} 与其他副球协同完成日常编码与验证`;
  } else if (execPct !== null && execPct < 20) {
    tier = 'recovery';
    summaryZh = `副球 ${execNode?.name || 'Codex'} 额度低于 20%（${execPct}%），进入恢复模式，轻量任务由主球直接处理`;
    trackHintZh = '建议收拢大批量派单，优先完成已排队任务';
  } else if (hubPct !== null && hubPct < 30) {
    tier = 'thin_hub';
    summaryZh = `主球 ${hubNode.name} 共享池额度低于 30%（${hubPct}%），切换精简派单与本地直连模式`;
    trackHintZh = '建议先本地压缩长日志（Track 1）再派发副球执行';
  }

  return {
    isDemo: false,
    serverTime: new Date().toISOString(),
    routing: { tier, summaryZh, trackHintZh },
    nodes,
    links,
    events,
    gates: {
      limit: tier === 'circuit_breaker' ? 0 : 3,
      used: events.filter((e) => e.kind === 'consult').length,
      remaining: Math.max(0, (tier === 'circuit_breaker' ? 0 : 3) - events.filter((e) => e.kind === 'consult').length),
      mode: tier === 'circuit_breaker' ? 'circuit_breaker' : advPct === null ? 'unknown_quota' : 'normal',
      recent: events
        .filter((e) => e.kind === 'consult')
        .slice(0, 6)
        .map((e) => ({
          id: e.id,
          gate: 'major_plan_fork',
          reason: e.summary,
          at: e.at
        }))
    },
    agyStatus: {
      ok: Boolean(quotaAG?.ok),
      at: quotaAG?.at,
      error: quotaAG?.error
    }
  };
}

export function buildDemoTriBodySnapshot(): TriBodySnapshot {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const reset5h = new Date(now + 3.4 * 3600 * 1000).toISOString();
  const reset7d = new Date(now + 4.5 * 24 * 3600 * 1000).toISOString();
  return {
    isDemo: true,
    serverTime: iso,
    routing: {
      tier: 'normal',
      summaryZh: '演示模式（4 星体动态星盘演练）：Claude 主球统筹 · Codex / Antigravity / DeepSeek 副球环绕协同',
      trackHintZh: '演示数据与本机真实 grokbot.json 严格隔离，可随时切回实盘'
    },
    nodes: [
      {
        id: 'demo-hub',
        roleKind: 'hub',
        planetPreset: 'earth',
        planetRing: false,
        name: 'Claude 主 Bot',
        provider: 'claude',
        roleZh: '主球 · 中枢调度与收口',
        color: '#3B82F6',
        accent: '#38bdf8',
        radius: 0.54,
        remainingPct: 78.4,
        burnRatePctPerH: 4.6,
        resetsAt: reset5h,
        windowLabel: '5h 窗口',
        source: 'demo',
        pool: 'claude_gpt',
        pressure: 'normal',
        satellites: [
          { id: 'S-HUB-01', label: '拆解需求并派发单轴任务', taskId: 'DEMO-01' },
          { id: 'S-HUB-02', label: '汇总副球结果并自动收口', taskId: 'DEMO-02' }
        ],
        active: true,
        msgCount: 18,
        totalTokens: 12450,
        avgDurationMs: 2400,
        lastReply: '已将后端构建交由 Codex，长文调研交由 Antigravity，深度推理交由 DeepSeek。'
      },
      {
        id: 'demo-codex',
        roleKind: 'executor',
        planetPreset: 'saturn',
        planetRing: true,
        name: 'Codex 副 Bot',
        provider: 'codex',
        roleZh: '副球 · 主力执行与交付',
        color: '#D97757',
        accent: '#fbbf24',
        radius: 0.31,
        remainingPct: 64.2,
        burnRatePctPerH: 8.4,
        resetsAt: reset5h,
        windowLabel: '5h 窗口',
        source: 'demo',
        pool: 'claude_gpt',
        pressure: 'normal',
        satellites: [{ id: 'S-EXE-01', label: 'TypeScript 编译与单测闭环', taskId: 'DEMO-01' }],
        active: true,
        msgCount: 34,
        totalTokens: 48200,
        avgDurationMs: 4100,
        lastReply: '已完成编译并全部通过。'
      },
      {
        id: 'demo-ag',
        roleKind: 'advisor',
        planetPreset: 'mars',
        planetRing: false,
        name: 'Antigravity 副 Bot',
        provider: 'antigravity',
        roleZh: '副球 · 深度调研与协同',
        color: '#E05A47',
        accent: '#f97316',
        radius: 0.31,
        remainingPct: 72.5,
        burnRatePctPerH: 2.1,
        resetsAt: reset7d,
        windowLabel: '7d 窗口',
        source: 'demo',
        pool: 'gemini',
        pressure: 'normal',
        satellites: [{ id: 'S-ADV-01', label: '架构方案交叉对比', taskId: 'DEMO-04' }],
        active: true,
        msgCount: 6,
        totalTokens: 4200,
        avgDurationMs: 3200,
        lastReply: '已输出可行性简报并回传主球。'
      },
      {
        id: 'demo-ds',
        roleKind: 'executor',
        planetPreset: 'emerald',
        planetRing: true,
        name: 'DeepSeek R1',
        provider: 'deepseek',
        roleZh: '副球 · 深度推理与算法',
        color: '#10A37F',
        accent: '#34d399',
        radius: 0.31,
        remainingPct: null,
        burnRatePctPerH: null,
        resetsAt: null,
        windowLabel: 'deepseek',
        source: 'demo',
        pressure: 'unknown',
        satellites: [{ id: 'S-DS-01', label: '复杂逻辑边界推演', taskId: 'DEMO-05' }],
        active: true,
        msgCount: 11,
        totalTokens: 19400,
        avgDurationMs: 3600,
        lastReply: '已完成边界状态机收敛证明。'
      }
    ],
    links: [
      { source: 'demo-hub', target: 'demo-codex', kind: 'dispatch', active: true },
      { source: 'demo-hub', target: 'demo-ag', kind: 'consult', active: true },
      { source: 'demo-hub', target: 'demo-ds', kind: 'dispatch', active: true }
    ],
    events: [
      {
        id: 'DEMO-EV-1',
        source: 'Claude 主 Bot',
        target: 'Codex 副 Bot',
        kind: 'dispatch',
        summary: '派发 Track 2：全动态 N 星体 3D 轨道与编译检查',
        status: 'running',
        at: iso,
        active: true
      },
      {
        id: 'DEMO-EV-2',
        source: 'Claude 主 Bot',
        target: 'DeepSeek R1',
        kind: 'dispatch',
        summary: '派发算法推理：多轨道防碰撞黄金角分布校验',
        status: 'running',
        at: iso,
        active: true
      }
    ],
    gates: {
      limit: 3,
      used: 1,
      remaining: 2,
      mode: 'normal',
      recent: [
        {
          id: 'GATE-DEMO-1',
          gate: 'visual_or_tone',
          reason: '审定 8 种 WebGL 星球材质与 N 星体动态轨道布局',
          at: iso
        }
      ]
    },
    agyStatus: { ok: true, at: now }
  };
}

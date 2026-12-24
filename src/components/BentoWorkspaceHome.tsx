import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, EngineStatus, LedgerSummary, Task } from '../types';
import { api } from '../api';
import { BlobAvatar } from './BlobAvatar';
import {
  AnimatedNumber,
  CoverflowCarousel,
  HoverDock,
  ParallaxTiltCard,
  ScrollReveal,
  SpringTabs
} from './NotionMotion';

interface UsageSummaryPayload {
  local?: {
    totalTasks: number;
    doneCount: number;
    errorCount: number;
    successRate: number;
    avgDurationMs: number;
    todayTokens: number;
    totalTokens: number;
    byBot?: { botId: string; name: string; count: number; tokens: number }[];
  };
  ccSwitch?: {
    available: boolean;
    today?: { requests: number; inputTokens: number; outputTokens: number; costUsd: number };
    week?: { requests: number; avgLatencyMs: number };
  };
}

interface QuotaBucket {
  remaining: number;
  label?: string;
}

interface Props {
  bot: Bot;
  allBots: Bot[];
  allTasks?: Task[];
  engines?: EngineStatus | null;
  engine: Bot['engine'];
  suggestions: [string, string][];
  autonomyMode?: 'plan' | 'safe' | 'auto';
  onAutonomyChange?: (mode: 'plan' | 'safe' | 'auto') => void;
  onSend: (text: string) => void;
  onOpenPanel: (p: 'details' | 'library' | 'usage' | 'computer') => void;
  onOpenSettings: () => void;
  onOpenWorkbench?: () => void;
  onOpenLocalModels?: () => void;
  onOpenCommandPalette?: () => void;
}

const FAQ_ITEMS = [
  {
    q: '主 Bot 如何自动协同 Codex 与 Antigravity？',
    a: '直接向主 Bot 下达目标即可。它会自动拆解任务，将本机命令/代码修改派发给 Codex，将长文档调研交给 Antigravity，并在完成后统一汇总。'
  },
  {
    q: '顶栏面板与 TriBody 3D 工作台怎么分工？',
    a: '右上角 Spring 标签页可随时滑出「详情 / 资料库 / 用量 / 电脑」抽屉，旁边的星盘图标可打开 3D 三体协同工作台与实时额度探针。'
  },
  {
    q: '为什么交互与列表滑动如此顺滑？',
    a: '界面动效全部采用自适应刷新率（60–360Hz）物理弹簧求解器，并锁定在 GPU 合成层变换，支持随时打断并保持惯性速度。'
  }
];

export function BentoWorkspaceHome({
  bot,
  allBots,
  allTasks = [],
  engines = null,
  engine,
  suggestions,
  autonomyMode = 'safe',
  onAutonomyChange,
  onSend,
  onOpenPanel,
  onOpenSettings,
  onOpenWorkbench,
  onOpenLocalModels
}: Props) {
  const [chartRange, setChartRange] = useState<'day' | 'week'>('day');
  const userToggledRangeRef = useRef(false);
  const [deckMode, setDeckMode] = useState<'dock' | 'coverflow'>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('deck');
      return q === 'coverflow' ? 'coverflow' : 'dock';
    } catch {
      return 'dock';
    }
  });
  const [depthLevel, setDepthLevel] = useState<number>(2);
  const [quickSending, setQuickSending] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [hoverBarIdx, setHoverBarIdx] = useState<number | null>(null);

  const [usageData, setUsageData] = useState<UsageSummaryPayload | null>(null);
  const [ledgerData, setLedgerData] = useState<LedgerSummary | null>(null);
  const [quotaPct, setQuotaPct] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    api?.usage?.summary?.().then((res: UsageSummaryPayload) => {
      if (!cancelled && res) setUsageData(res);
    }).catch(() => {});
    api?.ledger?.summary?.().then((res: LedgerSummary) => {
      if (!cancelled && res) setLedgerData(res);
    }).catch(() => {});
    api?.app?.quotaAG?.().then((res: { ok?: boolean; groups?: { buckets?: QuotaBucket[] }[] }) => {
      if (cancelled || !res?.ok || !Array.isArray(res.groups)) return;
      const allBuckets = res.groups.flatMap((g) => g.buckets || []);
      if (allBuckets.length > 0) {
        const avg = allBuckets.reduce((sum, b) => sum + Math.max(0, Math.min(1, Number(b.remaining || 0))), 0) / allBuckets.length;
        setQuotaPct(Math.round(avg * 100));
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [bot.id]);

  // Real telemetry derivations
  const botMap = useMemo(() => new Map(allBots.map((b) => [b.id, b])), [allBots]);

  const computeStats = useMemo(() => {
    const doneTasks = allTasks.filter((t) => t.status === 'done');
    const errTasks = allTasks.filter((t) => t.status === 'error');
    const finished = doneTasks.length + errTasks.length;
    const successRate =
      usageData?.local?.successRate ??
      (finished > 0 ? Math.round((doneTasks.length / finished) * 1000) / 10 : 100);

    const avgLatencyMs =
      ledgerData?.week?.avgLatencyMs ||
      ledgerData?.total?.avgLatencyMs ||
      usageData?.ccSwitch?.week?.avgLatencyMs ||
      usageData?.local?.avgDurationMs ||
      0;

    // Build 6 Day buckets from real tasks today (by 4h window)
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayCounts = [0, 0, 0, 0, 0, 0];
    allTasks.forEach((t) => {
      const ts = Date.parse(t.createdAt || '');
      if (!Number.isFinite(ts) || ts < todayStart) return;
      const h = new Date(ts).getHours();
      const bucket = Math.min(5, Math.floor(h / 4));
      dayCounts[bucket] += 1;
    });
    const maxDay = Math.max(1, ...dayCounts);
    const dayLabels = ['00h', '04h', '08h', '12h', '16h', '20h'];
    const dayBars = dayCounts.map((count, i) => ({
      label: dayLabels[i],
      count,
      ratio: count > 0 ? Math.max(0.22, count / maxDay) : 0.12,
      active: i === Math.floor(now.getHours() / 4)
    }));

    // Build 7 Week buckets from ledgerData.byDay or tasks
    const weekMap = new Map<string, number>();
    (ledgerData?.byDay || []).forEach((d) => weekMap.set(d.date, (weekMap.get(d.date) || 0) + (d.requests || 0)));
    allTasks.forEach((t) => {
      const d = String(t.createdAt || '').slice(0, 10);
      if (d) weekMap.set(d, (weekMap.get(d) || 0) + 1);
    });
    const weekKeys: { key: string; label: string; count: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(Date.now() - i * 86400000);
      const iso = dt.toISOString().slice(0, 10);
      const lbl = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getDay()];
      weekKeys.push({ key: iso, label: lbl, count: weekMap.get(iso) || 0 });
    }
    const maxWeek = Math.max(1, ...weekKeys.map((w) => w.count));
    const weekBars = weekKeys.map((w, idx) => ({
      label: w.label,
      count: w.count,
      ratio: w.count > 0 ? Math.max(0.22, w.count / maxWeek) : 0.12,
      active: idx === 6
    }));

    const weekTotal = weekKeys.reduce((acc, w) => acc + w.count, 0);
    const todayTotal = dayCounts.reduce((acc, c) => acc + c, 0);

    return {
      successRate,
      avgLatencyMs,
      totalTasks: usageData?.local?.totalTasks ?? allTasks.length,
      todayTotal,
      weekTotal,
      dayBars,
      weekBars
    };
  }, [allTasks, usageData, ledgerData]);

  // If today has 0 tasks after midnight while past 7 days are populated, default to Week chart
  useEffect(() => {
    if (!userToggledRangeRef.current && computeStats.todayTotal === 0 && computeStats.weekTotal > 0) {
      setChartRange('week');
    }
  }, [computeStats.todayTotal, computeStats.weekTotal]);
  const routeInfo = useMemo(() => {
    const customColors = ['#ea580c', '#ec4899', '#06b6d4', '#f59e0b', '#6366f1'];
    const hostBot = bot.kind === 'group' && bot.hostBotId ? botMap.get(bot.hostBotId) : null;
    const currentEngineId =
      bot.kind === 'group' ? hostBot?.engine || 'claude' : bot.engine || engine || 'claude';

    type RouteNode = {
      id: string;
      shortLabel: string;
      label: string;
      online: boolean;
      color: string;
      tasks: number;
      pct: number;
      isCurrent: boolean;
      isLocal: boolean;
      statusText: string;
    };

    const rawNodes: Omit<RouteNode, 'pct'>[] = [
      {
        id: 'claude',
        shortLabel: 'Claude',
        label: 'Claude · Hub',
        online: engines ? Boolean(engines.claude?.available) : true,
        color: '#10b981',
        tasks: 0,
        isCurrent: currentEngineId === 'claude',
        isLocal: false,
        statusText: engines?.claude?.available ? '在线' : '未就绪'
      },
      {
        id: 'codex',
        shortLabel: 'Codex',
        label: 'Codex · Exec',
        online: engines ? Boolean(engines.codex?.available) : true,
        color: '#3b82f6',
        tasks: 0,
        isCurrent: currentEngineId === 'codex',
        isLocal: false,
        statusText: engines?.codex?.available ? '在线' : '未就绪'
      },
      {
        id: 'antigravity',
        shortLabel: 'Antigravity',
        label: 'Antigravity · Advisor',
        online: engines ? Boolean(engines.antigravity?.available) : false,
        color: '#8b5cf6',
        tasks: 0,
        isCurrent: currentEngineId === 'antigravity',
        isLocal: false,
        statusText: engines?.antigravity?.available ? '在线' : '未就绪'
      }
    ];

    const seenIds = new Set(rawNodes.map((n) => n.id));
    let customIdx = 0;
    const customList = engines?.custom || [];
    for (const ce of customList) {
      if (ce.enabled === false) continue;
      const id = `custom:${ce.id}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const isOllama = /ollama|11434/i.test(`${ce.name} ${ce.baseUrl || ''}`);
      const boundBot = allBots.find((b) => b.engine === id && !b.hidden);
      const color = isOllama
        ? '#ea580c'
        : boundBot?.color || customColors[customIdx % customColors.length];
      customIdx += 1;
      const shortName = ce.name.length > 10 ? ce.name.slice(0, 9) + '…' : ce.name;
      const modelSuffix = ce.model ? ` · ${ce.model}` : '';
      rawNodes.push({
        id,
        shortLabel: shortName,
        label: `${ce.name}${modelSuffix}`,
        online: Boolean(ce.available),
        color,
        tasks: 0,
        isCurrent: currentEngineId === id,
        isLocal: Boolean(ce.isLocal || isOllama),
        statusText: ce.available ? (ce.isLocal || isOllama ? '本地在线' : '在线') : (ce.isLocal || isOllama ? '本地离线' : '未配置')
      });
    }

    // 兜底：若存在绑定了 custom:* 引擎的 Bot，但 engines.custom 尚未返回（例如首次渲染）
    for (const b of allBots) {
      if (b.kind === 'group' || b.hidden || !b.engine || !b.engine.startsWith('custom:')) continue;
      if (seenIds.has(b.engine)) continue;
      seenIds.add(b.engine);
      const isOllama = /ollama/i.test(b.name);
      const shortName = b.name.length > 10 ? b.name.slice(0, 9) + '…' : b.name;
      rawNodes.push({
        id: b.engine,
        shortLabel: shortName,
        label: b.model ? `${b.name} · ${b.model}` : b.name,
        online: false,
        color: b.color || (isOllama ? '#ea580c' : customColors[customIdx++ % customColors.length]),
        tasks: 0,
        isCurrent: currentEngineId === b.engine,
        isLocal: isOllama,
        statusText: '检测中'
      });
    }

    const nodeMap = new Map(rawNodes.map((n) => [n.id, n]));
    let totalTasks = 0;
    allTasks.forEach((t) => {
      const targetBot = botMap.get(t.botId);
      const eng = targetBot?.engine || 'claude';
      const targetNode = nodeMap.get(eng);
      if (targetNode) {
        targetNode.tasks += 1;
        totalTasks += 1;
      }
    });

    const onlineNodes = rawNodes.filter((n) => n.online);
    const totalCount = rawNodes.length;
    const onlineCount = onlineNodes.length;

    const nodes: RouteNode[] = rawNodes.map((n) => {
      let pct = 0;
      if (totalTasks > 0) {
        pct = Math.round((n.tasks / totalTasks) * 100);
      } else if (onlineCount > 0 && n.online) {
        if (n.isCurrent) {
          pct = onlineCount === 1 ? 100 : 48;
        } else {
          const restPool = rawNodes.some((x) => x.isCurrent && x.online) ? 52 : 100;
          const otherOnline = rawNodes.filter((x) => x.online && !x.isCurrent).length;
          pct = otherOnline > 0 ? Math.round(restPool / otherOnline) : 0;
        }
      }
      return { ...n, pct };
    });

    // 拓扑图最多展示 5 个节点，确保当前 Bot 引擎与在线/本地引擎优先入列
    const topoCandidates = [...nodes].sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.tasks !== b.tasks) return b.tasks - a.tasks;
      return 0;
    });
    const topoOrder = topoCandidates.slice(0, 5);
    // 保持原始相对顺序以减少切换时的跳动
    const topoSet = new Set(topoOrder.map((n) => n.id));
    const topoNodes = nodes.filter((n) => topoSet.has(n.id));

    const currentNode = nodes.find((n) => n.isCurrent) || null;
    return {
      nodes,
      topoNodes,
      onlineCount,
      totalCount,
      totalTasks,
      currentNode,
      isGroup: bot.kind === 'group'
    };
  }, [allTasks, allBots, bot, botMap, engine, engines]);

  const onlineEngines = routeInfo.onlineCount;
  const totalEngines = routeInfo.totalCount;

  const ringPct =
    quotaPct !== null
      ? quotaPct
      : engines
      ? Math.round((onlineEngines / Math.max(1, totalEngines)) * 100)
      : 100;

  const ringCirc = 2 * Math.PI * 24;
  const ringOffset = ringCirc * (1 - Math.max(0, Math.min(100, ringPct)) / 100);

  const activeBars = chartRange === 'day' ? computeStats.dayBars : computeStats.weekBars;
  const visibleBotCount = allBots.filter((b) => !b.hidden).length;
  const hasRunning = allTasks.some((t) => t.status === 'running' || t.status === 'queued');

  const triggerQuickCheck = () => {
    if (quickSending) return;
    setQuickSending(true);
    window.setTimeout(() => {
      setQuickSending(false);
      onSend(
        suggestions[0]?.[1] ||
          `请用深度 ${depthLevel} 快速巡检当前工作区与引擎协同状态。`
      );
    }, 520);
  };

  return (
    <div className="bento-home bento-home-rational">
      <div className="bento-workspace-grid">
        {/* LEFT COLUMN: Clean Hero + Autonomy + Starter Deck + FAQ */}
        <div className="bento-col-main">
          <ScrollReveal index={0}>
            <section className="bento-hero bento-hero-compact bento-dots-bg">
              <div className="bento-hero-top-row">
                <div className="bento-hero-ident">
                  <BlobAvatar color={bot.color} variant={bot.blob} size={46} />
                  <div>
                    <div className="bento-hero-title-row">
                      <h1>你好，我是 {bot.name}</h1>
                      <span className="bento-pill soft">v{api?.version || '2.9.0'}</span>
                    </div>
                    <p className="bento-hero-sub" style={{ textAlign: 'left', marginTop: 4 }}>
                      {engine === 'codex'
                        ? '负责本机命令行、文件改写与工程验证。'
                        : engine === 'antigravity'
                        ? '擅长深度调研、长文档检索与架构审查。'
                        : `统筹本地 ${visibleBotCount} 个 Agent 协同派单、圆桌评审与工程实操。`}
                    </p>
                  </div>
                </div>
              </div>

              <div className="bento-hero-controls-row">
                <div className="bento-autonomy-bar" title="切换当前自主执行权限边界">
                  <span className="bento-ctrl-label">自主权限</span>
                  <SpringTabs<'plan' | 'safe' | 'auto'>
                    value={autonomyMode}
                    tabs={[
                      { id: 'plan', label: '规划只读' },
                      { id: 'safe', label: '安全确认' },
                      { id: 'auto', label: '自动执行' }
                    ]}
                    onChange={(m) => onAutonomyChange?.(m)}
                  />
                </div>
                <div className="bento-hero-actions">
                  <button
                    type="button"
                    className="bento-cta-black"
                    onClick={() => onSend(suggestions[0]?.[1] || '帮我梳理当前项目状态与下一步优先事项')}
                  >
                    <span>立即开始协作</span>
                    <span>→</span>
                  </button>
                  <button
                    type="button"
                    className="bento-cta-ghost"
                    onClick={() => (onOpenWorkbench ? onOpenWorkbench() : onOpenSettings())}
                  >
                    3D 工作台
                  </button>
                </div>
              </div>
            </section>
          </ScrollReveal>

          {/* Starter Command Deck with Switchable Physics Showcase */}
          <ScrollReveal index={1}>
            <section className="bento-card">
              <div className="bento-card-head">
                <div>
                  <h3 className="bento-card-title">快捷指令台</h3>
                  <span className="bento-muted">
                    {deckMode === 'dock' ? '悬停单张即触发物理挤压让位' : '拖拽或点按 3D 扇形唱片卡片'}
                  </span>
                </div>
                <SpringTabs<'dock' | 'coverflow'>
                  value={deckMode}
                  tabs={[
                    { id: 'dock', label: '让位滑轨' },
                    { id: 'coverflow', label: '3D 轮播' }
                  ]}
                  onChange={setDeckMode}
                />
              </div>

              <div className="nm-spring-panel" key={deckMode}>
                {deckMode === 'dock' ? (
                  <HoverDock
                    items={suggestions.slice(0, 3).map(([title, prompt]) => ({
                      id: title,
                      onClick: () => onSend(prompt),
                      content: (
                        <div className="bento-starter-inner">
                          <div className="bento-starter-top">
                            <strong>{title}</strong>
                            <span className="bento-pill soft">→</span>
                          </div>
                          <span className="bento-starter-desc">{prompt}</span>
                        </div>
                      )
                    }))}
                  />
                ) : (
                  <CoverflowCarousel
                    items={suggestions.map(([title, prompt]) => ({
                      id: `cf-${title}`,
                      onSelect: () => onSend(prompt),
                      content: (
                        <div className="bento-starter-inner">
                          <span className="bento-pill dark" style={{ alignSelf: 'flex-start' }}>{title}</span>
                          <span className="bento-starter-desc">{prompt}</span>
                          <span className="bento-cf-cta">点击发送 →</span>
                        </div>
                      )
                    }))}
                  />
                )}
              </div>

              <div className="bento-depth-row">
                <span className="bento-muted">推理深度</span>
                <input
                  type="range"
                  min={1}
                  max={4}
                  step={1}
                  value={depthLevel}
                  onChange={(e) => setDepthLevel(Number(e.target.value))}
                  className="bento-slider"
                  style={{ flex: 1 }}
                  aria-label="推理深度刻度"
                />
                <span className="bento-pill outline">
                  {depthLevel === 1 ? 'L1 极速' : depthLevel === 2 ? 'L2 均衡' : depthLevel === 3 ? 'L3 严谨' : 'L4 圆桌'}
                </span>
              </div>
            </section>
          </ScrollReveal>

          {/* Compact Smooth Grid Accordion FAQ */}
          <ScrollReveal index={2}>
            <section className="bento-faq">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q} className="bento-faq-item">
                    <button
                      type="button"
                      className="bento-faq-trigger"
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                    >
                      <span>{item.q}</span>
                      <span className={`bento-faq-arrow ${isOpen ? 'open' : ''}`}>▾</span>
                    </button>
                    <div className={`bento-faq-collapse ${isOpen ? 'open' : ''}`}>
                      <div className="bento-faq-body">{item.a}</div>
                    </div>
                  </div>
                );
              })}
            </section>
          </ScrollReveal>
        </div>

        {/* RIGHT COLUMN: Strictly 3 Balanced Live-Telemetry Bento Cards */}
        <div className="bento-col-telemetry">
          {/* 1. High-Contrast Focal Dark Card (#0a0a0a): Real Compute & Latency */}
          <ScrollReveal index={1}>
            <ParallaxTiltCard className="bento-card-dark" maxTilt={4} glare={false}>
              <div className="bento-card-head">
                <div>
                  <h3 className="bento-card-title" style={{ color: '#ffffff' }}>算力与响应节律</h3>
                  <span className="bento-muted" style={{ color: '#a1a1aa' }}>
                    {computeStats.avgLatencyMs > 0
                      ? `均耗 ${(computeStats.avgLatencyMs / 1000).toFixed(1)}s · 累计 ${computeStats.totalTasks} 次`
                      : `实时任务 · 累计 ${computeStats.totalTasks} 次派单`}
                  </span>
                </div>
                <SpringTabs<'day' | 'week'>
                  className="bento-dark-tabs"
                  value={chartRange}
                  tabs={[
                    { id: 'day', label: 'Day' },
                    { id: 'week', label: 'Week' }
                  ]}
                  onChange={(r) => {
                    userToggledRangeRef.current = true;
                    setChartRange(r);
                  }}
                />
              </div>

              <div className="bento-metric-hero">
                <strong className="bento-big-num">
                  {chartRange === 'day' ? (
                    <AnimatedNumber value={computeStats.successRate} decimals={1} suffix="%" />
                  ) : (
                    <AnimatedNumber value={computeStats.weekTotal} suffix=" 次" />
                  )}
                </strong>
                <span className="bento-muted" style={{ color: '#a1a1aa' }}>
                  {chartRange === 'day'
                    ? `今日 ${computeStats.todayTotal} 轮 · 可用率`
                    : '近 7 天活跃请求数'}
                </span>
              </div>

              <div className="bento-bars-wrap" data-no-tip="1" onMouseLeave={() => setHoverBarIdx(null)}>
                {hoverBarIdx !== null && activeBars[hoverBarIdx] ? (
                  <div
                    className="bento-chart-follow-tip is-dark"
                    style={{ left: `${((hoverBarIdx + 0.5) / activeBars.length) * 100}%` }}
                  >
                    {activeBars[hoverBarIdx].label} · {activeBars[hoverBarIdx].count} 次
                  </div>
                ) : null}
                <div className="bento-bars">
                  {activeBars.map((b, i) => (
                    <div
                      key={`${chartRange}-${b.label}`}
                      className={`bento-bar-col ${hoverBarIdx === i ? 'is-hover' : ''}`}
                      onMouseEnter={() => setHoverBarIdx(i)}
                    >
                      <div
                        className={`bento-bar-scale ${b.active ? 'is-current' : ''}`}
                        style={{ transform: `scaleY(${b.ratio})` }}
                      />
                      <span className="bento-bar-lbl">{b.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </ParallaxTiltCard>
          </ScrollReveal>

          {/* 2. Node Architecture & Animated SVG Hairline Flow */}
          <ScrollReveal index={2}>
            <ParallaxTiltCard className="bento-card bento-node-card" maxTilt={4.5}>
              <div className="bento-card-head">
                <h3 className="bento-card-title">多引擎细线路由</h3>
                <span
                  className={`bento-pill outline ${
                    routeInfo.currentNode && !routeInfo.currentNode.online ? 'is-warn' : ''
                  }`}
                >
                  <span
                    className={`bento-live-dot ${
                      hasRunning
                        ? 'busy'
                        : routeInfo.currentNode && !routeInfo.currentNode.online
                        ? 'off'
                        : 'ok'
                    }`}
                  />
                  {hasRunning
                    ? '派单调度中'
                    : routeInfo.currentNode && !routeInfo.currentNode.online
                    ? `${routeInfo.currentNode.shortLabel} · ${routeInfo.currentNode.statusText}`
                    : `${onlineEngines}/${totalEngines} 就绪`}
                </span>
              </div>

              {/* Dynamic SVG Bezier Hairline Flow Diagram */}
              <div className="bento-svg-topology" aria-hidden="true">
                <svg viewBox="0 0 320 96" preserveAspectRatio="none" className="bento-topology-svg">
                  <defs>
                    <linearGradient id="bentoPulseGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.15" />
                      <stop offset="50%" stopColor="#10b981" stopOpacity="0.95" />
                      <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.95" />
                    </linearGradient>
                  </defs>
                  {routeInfo.topoNodes.map((node, idx) => {
                    const nCount = Math.max(1, routeInfo.topoNodes.length);
                    const x = Math.round(((idx + 0.5) / nCount) * 320);
                    const cx = Math.round(x + (160 - x) * 0.72);
                    const pathD =
                      Math.abs(x - 160) < 4
                        ? `M ${x} 24 L 160 72`
                        : `M ${x} 24 C ${x} 54, ${cx} 48, 160 72`;
                    return (
                      <React.Fragment key={node.id}>
                        <path
                          d={pathD}
                          className={`bento-topo-track ${!node.online ? 'is-offline' : ''} ${
                            node.isCurrent ? 'is-current' : ''
                          }`}
                          style={node.isCurrent ? { stroke: node.color, strokeOpacity: 0.45 } : undefined}
                        />
                        {node.online ? (
                          <path
                            d={pathD}
                            className={`bento-topo-pulse ${hasRunning || node.isCurrent ? 'fast' : ''}`}
                            style={{
                              animationDelay: `${-(idx * 0.65)}s`,
                              stroke: node.isCurrent ? node.color : undefined
                            }}
                          />
                        ) : null}
                      </React.Fragment>
                    );
                  })}
                </svg>

                <div className="bento-topo-nodes">
                  {routeInfo.topoNodes.map((node) => (
                    <span
                      key={node.id}
                      className={`bento-topo-pill ${node.isCurrent ? 'is-current' : ''} ${
                        !node.online ? 'is-offline' : ''
                      }`}
                      style={
                        node.isCurrent
                          ? { borderColor: node.color }
                          : undefined
                      }
                      title={`${node.label} · ${node.statusText}`}
                    >
                      <span
                        className="bento-topo-pill-dot"
                        style={{ background: node.online ? node.color : '#a1a1aa' }}
                      />
                      <span>{node.shortLabel}</span>
                    </span>
                  ))}
                </div>
                <div className="bento-topo-hub-row">
                  <span className="bento-circuit-hub-sm">
                    {routeInfo.isGroup
                      ? 'Hub · 协同'
                      : routeInfo.currentNode
                      ? `路由 · ${routeInfo.currentNode.shortLabel}`
                      : 'Hub'}
                  </span>
                </div>
              </div>

              <div className="bento-share-bars">
                {routeInfo.nodes.map((item) => {
                  const clickableLocal = item.isLocal && Boolean(onOpenLocalModels);
                  return (
                    <div
                      key={item.id}
                      className={`bento-share-row ${item.isCurrent ? 'is-current' : ''} ${
                        clickableLocal ? 'is-clickable' : ''
                      }`}
                      onClick={clickableLocal ? onOpenLocalModels : undefined}
                      title={clickableLocal ? '点击打开「本地模型管理工作台」' : `${item.label}（${item.statusText}）`}
                    >
                      <div className="bento-share-meta">
                        <span
                          className="bento-share-dot"
                          style={{ background: item.online ? item.color : '#a1a1aa' }}
                        />
                        <span className="bento-share-name">{item.label}</span>
                        {item.isCurrent ? <span className="bento-share-tag">当前</span> : null}
                        {!item.online ? <span className="bento-share-tag is-off">{item.statusText}</span> : null}
                        <strong className="nm-tabular">
                          {routeInfo.totalTasks > 0 ? `${item.pct}%` : item.online ? `${item.pct}%` : '离线'}
                        </strong>
                      </div>
                      <div className="bento-share-track">
                        <div
                          className="bento-share-fill"
                          style={{
                            transform: `scaleX(${Math.max(item.online ? 0.06 : 0.03, item.pct / 100)})`,
                            background: item.online ? item.color : '#a1a1aa',
                            opacity: item.online ? 1 : 0.45
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </ParallaxTiltCard>
          </ScrollReveal>

          {/* 3. Bottom Split Pair: Real Quota Ring + Interactive Quick Pulse */}
          <ScrollReveal index={3}>
            <div className="bento-split-pair">
              <ParallaxTiltCard
                className="bento-card bento-mini-tile"
                maxTilt={5}
                onClick={() => (onOpenWorkbench ? onOpenWorkbench() : onOpenPanel('usage'))}
              >
                <span className="bento-mini-title">
                  {quotaPct !== null ? 'AG 剩余配额' : '引擎就绪度'}
                </span>
                <div className="bento-ring-wrap">
                  <svg viewBox="0 0 60 60" className="bento-ring-svg">
                    <circle cx="30" cy="30" r="24" className="bento-ring-bg" />
                    <circle
                      cx="30"
                      cy="30"
                      r="24"
                      className="bento-ring-fg"
                      strokeDasharray={ringCirc}
                      strokeDashoffset={ringOffset}
                    />
                  </svg>
                  <div className="bento-ring-val">
                    <AnimatedNumber value={ringPct} suffix="%" />
                  </div>
                </div>
                <span className="bento-muted" style={{ fontSize: 11 }}>
                  点击查看探针与统计
                </span>
              </ParallaxTiltCard>

              <ParallaxTiltCard
                className={`bento-card bento-mini-tile bento-pulse-tile ${quickSending ? 'is-sending' : ''}`}
                maxTilt={5}
              >
                <div className="bento-mini-head">
                  <span className="bento-mini-title">快速自检</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autonomyMode === 'auto'}
                    className={`bento-mini-switch ${autonomyMode === 'auto' ? 'on' : ''}`}
                    onClick={() => onAutonomyChange?.(autonomyMode === 'auto' ? 'safe' : 'auto')}
                    title="一键切换 Auto 自动执行模式"
                  >
                    <span className="bento-mini-thumb" />
                  </button>
                </div>
                <svg viewBox="0 0 110 34" className="bento-spark-svg" aria-hidden="true">
                  <path
                    d="M4 26 L24 19 L42 23 L60 11 L78 16 L104 6"
                    className="bento-spark-line"
                  />
                </svg>
                <button
                  type="button"
                  className="bento-cta-black"
                  style={{ width: '100%', justifyContent: 'center', padding: '7px 10px', fontSize: 11.5 }}
                  onClick={triggerQuickCheck}
                >
                  {quickSending ? 'Dispatching…' : '一键巡检工作区 →'}
                </button>
              </ParallaxTiltCard>
            </div>
          </ScrollReveal>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Bot, EngineStatus, Message, Task } from '../types';
import { TriBodyOrbit3D, WorkbenchSkin } from './TriBodyOrbit3D';
import { buildDemoTriBodySnapshot, buildLiveTriBodySnapshot, TriBodySnapshot } from '../utils/tribodyProjector';
import {
  AnimatedNumber,
  DirectionalStage,
  LoadingButton,
  ParallaxTiltCard,
  ScrollReveal,
  SharedLayoutModal,
  SpringTabs,
  useSmoothWheelScroll
} from './NotionMotion';
import { emitToast } from './BentoOverlayHost';

export type WbTab = 'overview' | 'orbit' | 'probe' | 'stats' | 'upgrade';

interface Props {
  bots: Bot[];
  messages: Record<string, Message[]>;
  tasks: Task[];
  engines: EngineStatus | null;
  onSelectBot: (botId: string) => void;
  onUpdateBot?: (botId: string, patch: Partial<Bot>) => void;
  onClose: () => void;
  initialTab?: WbTab;
}

const SKIN_OPTIONS: Array<{ id: WorkbenchSkin; label: string }> = [
  { id: 'bento', label: 'Bento 浅色' },
  { id: 'soot', label: '炭黑极简' },
  { id: 'ivory', label: '暖羊皮纸' },
  { id: 'ios', label: 'iOS 系统' },
  { id: 'obsidian', label: '黑曜石' },
  { id: 'cinema', label: '黑金' }
];

function fmtDur(ms?: number) {
  if (!ms || ms <= 0) return '-';
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m${Math.round(s % 60)}s`;
}

function fmtTok(n?: number) {
  const v = Number(n || 0);
  if (!v) return '0';
  return v >= 10000 ? `${(v / 1000).toFixed(1)}k` : String(v);
}

function fmtCountdown(iso: string | null) {
  if (!iso) return '重置未知';
  const sec = Math.floor((Date.parse(iso) - Date.now()) / 1000);
  if (!Number.isFinite(sec)) return '重置未知';
  if (sec <= 0) return '即将重置';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${String(m).padStart(2, '0')}m`;
}

export function WorkbenchModal({ bots, messages, tasks, engines, onSelectBot, onUpdateBot, onClose, initialTab }: Props) {
  const [tab, setTab] = useState<WbTab>(initialTab || 'overview');
  const [skin, setSkin] = useState<WorkbenchSkin>(() => {
    const pal = document.documentElement.dataset.palette;
    if (pal === 'bento') return 'bento';
    if (pal === 'soot') return 'soot';
    if (pal === 'ivory') return 'ivory';
    if (pal === 'ios') return 'ios';
    if (pal === 'ios-dark') return 'obsidian';
    try {
      const saved = window.localStorage.getItem('grokbot:wbSkin');
      if (saved === 'bento' || saved === 'soot' || saved === 'ivory' || saved === 'ios' || saved === 'obsidian' || saved === 'cinema') return saved;
    } catch (e) {}
    return 'bento';
  });
  const [expandedNode, setExpandedNode] = useState<{ node: TriBodySnapshot['nodes'][number]; rect: DOMRect } | null>(null);
  const [demoMode, setDemoMode] = useState(false);
  const [quotaAG, setQuotaAG] = useState<any>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [upgrades, setUpgrades] = useState<any[] | null>(null);
  const [upLoading, setUpLoading] = useState(false);
  const [installingName, setInstallingName] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [taskFilter, setTaskFilter] = useState<'all' | 'running' | 'done' | 'error'>('all');
  const wbBodyRef = useRef<HTMLDivElement | null>(null);
  useSmoothWheelScroll(wbBodyRef, true);

  useEffect(() => {
    try {
      window.localStorage.setItem('grokbot:wbSkin', skin);
    } catch (e) {}
  }, [skin]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const loadQuota = async () => {
    setQuotaLoading(true);
    try {
      const res = await api.app.quotaAG();
      setQuotaAG(res);
    } catch (e: any) {
      setQuotaAG({ ok: false, error: e?.message || '读取失败' });
    } finally {
      setQuotaLoading(false);
    }
  };

  const loadUpgrades = async () => {
    setUpLoading(true);
    try {
      const res = await api.app.upgradeCheck();
      setUpgrades(Array.isArray(res) ? res : []);
    } catch (e) {
      setUpgrades([]);
    } finally {
      setUpLoading(false);
    }
  };

  useEffect(() => {
    loadQuota();
  }, []);

  useEffect(() => {
    if (tab === 'upgrade' && upgrades === null && !upLoading) {
      loadUpgrades();
    }
  }, [tab]);

  const snapshot: TriBodySnapshot = useMemo(() => {
    if (demoMode) return buildDemoTriBodySnapshot();
    return buildLiveTriBodySnapshot({ bots, messages, tasks, engines, quotaAG });
  }, [demoMode, bots, messages, tasks, engines, quotaAG]);

  const singleBots = useMemo(() => bots.filter((b) => b.kind !== 'group' && !b.hidden), [bots]);
  const allFlatMsgs = useMemo(() => Object.values(messages).flat(), [messages]);

  const metrics = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const botMsgs = allFlatMsgs.filter((m) => m.role === 'bot');
    const todayMsgs = botMsgs.filter((m) => String(m.createdAt || '').startsWith(todayStr));
    const totalTok = botMsgs.reduce((s, m) => s + (Number(m.tokens) || 0), 0);
    const todayTok = todayMsgs.reduce((s, m) => s + (Number(m.tokens) || 0), 0);
    const durs = botMsgs.map((m) => Number(m.durationMs || 0)).filter((x) => x > 0);
    const avgDur = durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0;
    return { totalMsgs: botMsgs.length, todayMsgs: todayMsgs.length, totalTok, todayTok, avgDur };
  }, [allFlatMsgs]);

  const perBotStats = useMemo(() => {
    return singleBots.map((b) => {
      const ms = (messages[b.id] || []).filter((m) => m.role === 'bot');
      const tok = ms.reduce((s, m) => s + (Number(m.tokens) || 0), 0);
      const durs = ms.map((m) => Number(m.durationMs || 0)).filter((x) => x > 0);
      const avg = durs.length ? Math.round(durs.reduce((a, c) => a + c, 0) / durs.length) : 0;
      const errCount = ms.filter((m) => m.status === 'error').length;
      return { bot: b, count: ms.length, tok, avg, errCount };
    });
  }, [singleBots, messages]);

  const recentPoints = useMemo(() => {
    const list = allFlatMsgs
      .filter((m) => m.role === 'bot' && (m.tokens || m.durationMs))
      .slice(-24);
    return list.map((m, idx) => ({
      idx,
      label: `${m.senderName || m.model || 'Bot'} · ${fmtTok(m.tokens)} tok · ${fmtDur(m.durationMs)}`,
      val: Number(m.tokens || 0) || Math.round((Number(m.durationMs || 0) / 1000) * 50)
    }));
  }, [allFlatMsgs]);

  const filteredTasks = useMemo(() => {
    const rev = [...tasks].slice(-30).reverse();
    if (taskFilter === 'all') return rev;
    if (taskFilter === 'running') return rev.filter((t) => t.status === 'running' || t.status === 'queued' || t.status === 'needs_approval');
    return rev.filter((t) => t.status === taskFilter);
  }, [tasks, taskFilter]);

  const exportStatsCsv = async () => {
    const header = 'Bot名称,引擎,回复数,总Token,平均耗时(ms),异常次数\n';
    const rows = perBotStats
      .map((r) => `"${r.bot.name}","${r.bot.engine || ''}",${r.count},${r.tok},${r.avg},${r.errCount}`)
      .join('\n');
    const res = await api.app.saveCsv(`tribody-stats-${new Date().toISOString().slice(0, 10)}.csv`, header + rows);
    if (res && res.ok) {
      setNotice(`已导出 CSV：${res.path}`);
      emitToast('已导出统计 CSV', 'ok');
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tb-modal" data-skin={skin}>
        <header className="tb-topbar">
          <div className="tb-brand-group">
            <span className="tb-brand-mark">✦</span>
            <div className="tb-wordmark">
              <strong>TriBody · 三体协同工作台</strong>
              <small>中枢拆单 · 执行体交付 · 高阶关口守门</small>
            </div>
            <span className={`tb-status-pill ${demoMode ? 'is-demo' : 'is-live'}`}>
              <i className="tb-status-dot" />
              {demoMode ? '演示态' : '实盘直连'}
            </span>
          </div>

          <SpringTabs
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'overview', label: '监工台' },
              { id: 'orbit', label: '3D 星盘' },
              { id: 'stats', label: '用量趋势' },
              { id: 'probe', label: '实时探针' },
              { id: 'upgrade', label: '规则与升级' }
            ]}
          />

          <div className="tb-top-actions">
            <div className="tb-skin-group" title="切换工作台皮肤">
              {SKIN_OPTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={skin === s.id ? 'is-active' : ''}
                  onClick={() => setSkin(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`tb-demo-btn ${demoMode ? 'is-on' : ''}`}
              onClick={() => setDemoMode((d) => !d)}
              title="演示数据与本机真实数据严格隔离"
            >
              {demoMode ? '切回实盘' : '演示'}
            </button>
            <button type="button" className="tb-close-btn" onClick={onClose} title="关闭 (Esc)">×</button>
          </div>
        </header>

        {notice && <div className="tb-notice">{notice}</div>}

        <div className="tb-body" ref={wbBodyRef}>
          <DirectionalStage
            activeKey={tab}
            order={['overview', 'orbit', 'stats', 'probe', 'upgrade']}
            style={{ height: '100%' }}
          >
          {tab === 'overview' && (
            <div className="tb-cockpit-scroll">
              <div className={`tb-routing-banner tier-${snapshot.routing.tier}`}>
                <div className="tb-routing-copy">
                  <strong>{snapshot.routing.summaryZh}</strong>
                  <span>{snapshot.routing.trackHintZh}</span>
                </div>
                <div className="tb-routing-actions">
                  <span className="tb-agy-pill">
                    {quotaLoading
                      ? '探针同步中…'
                      : snapshot.agyStatus.ok
                      ? `Antigravity 已同步 (${new Date(snapshot.agyStatus.at || Date.now()).toLocaleTimeString()})`
                      : '本地引擎遥测'}
                  </span>
                  <LoadingButton type="button" className="tb-mini-btn" loading={quotaLoading} onClick={loadQuota}>
                    刷新额度
                  </LoadingButton>
                </div>
              </div>

              <section className="tb-quota-grid">
                {snapshot.nodes.map((n, idx) => {
                  const hasPct = typeof n.remainingPct === 'number' && Number.isFinite(n.remainingPct);
                  const val = hasPct ? Math.max(0, Math.min(100, n.remainingPct!)) : 0;
                  return (
                    <ScrollReveal key={n.id} index={idx}>
                      <ParallaxTiltCard
                        className="tb-quota-card"
                        style={{ ['--card-accent' as any]: n.color, cursor: 'pointer' }}
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setExpandedNode({ node: n, rect });
                        }}
                      >
                        <div className="tb-ring-layout">
                          <div className="tb-ring-box">
                            <svg viewBox="0 0 72 72">
                              <circle className="tb-ring-track" cx="36" cy="36" r="29" />
                              <circle
                                className="tb-ring-arc"
                                cx="36"
                                cy="36"
                                r="29"
                                pathLength="100"
                                style={{ strokeDashoffset: (100 - val).toFixed(1), opacity: hasPct ? 1 : 0.25 }}
                              />
                            </svg>
                            <span className="tb-ring-center">{hasPct ? `${Math.round(val)}%` : '在线'}</span>
                          </div>
                          <div className="tb-quota-meta">
                            <div className="tb-quota-title">
                              <strong>{n.name}</strong>
                              <small>{n.provider} · {n.roleZh}</small>
                            </div>
                            <div className="tb-quota-kv">
                              <span>{n.windowLabel} · {fmtCountdown(n.resetsAt)}</span>
                              <span>{n.satellites.length} 卫星 · {n.msgCount} 回复</span>
                            </div>
                          </div>
                        </div>
                      </ParallaxTiltCard>
                    </ScrollReveal>
                  );
                })}
              </section>

              <SharedLayoutModal
                open={Boolean(expandedNode)}
                originRect={expandedNode?.rect || null}
                onClose={() => setExpandedNode(null)}
              >
                {expandedNode ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 16 }}>{expandedNode.node.name}</strong>
                        <span className="bento-pill outline">{expandedNode.node.provider}</span>
                        <span className="bento-pill emerald">{expandedNode.node.roleZh}</span>
                      </div>
                      <button type="button" className="btn-ghost" onClick={() => setExpandedNode(null)}>
                        关闭
                      </button>
                    </div>
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 14,
                        background: '#f4f4f5',
                        border: '1px solid rgba(0, 0, 0, 0.06)',
                        fontSize: 13,
                        color: '#52525b'
                      }}
                    >
                      <span>
                        当前窗口：{expandedNode.node.windowLabel} · 重置倒计时：{fmtCountdown(expandedNode.node.resetsAt)} · 活跃卫星：{expandedNode.node.satellites.length} · 累计回复：{expandedNode.node.msgCount}
                      </span>
                    </div>
                    {expandedNode.node.botId ? (
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => {
                            const id = expandedNode.node.botId!;
                            setExpandedNode(null);
                            onClose();
                            onSelectBot(id);
                          }}
                        >
                          前往该 Bot 对话 →
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </SharedLayoutModal>

              <div className="tb-cockpit-main">
                <TriBodyOrbit3D snapshot={snapshot} skin={skin} onSelectBot={onSelectBot} onUpdateBot={onUpdateBot} />

                <aside className="tb-side-panels">
                  <section className="tb-panel">
                    <div className="tb-panel-head">
                      <h3>活跃派单任务</h3>
                      <div className="tb-chip-group">
                        {(
                          [
                            ['all', '全部'],
                            ['running', '进行中'],
                            ['done', '完成']
                          ] as const
                        ).map(([f, lbl]) => (
                          <button
                            key={f}
                            type="button"
                            className={taskFilter === f ? 'is-active' : ''}
                            onClick={() => setTaskFilter(f)}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>
                    {filteredTasks.length === 0 ? (
                      <div className="tb-empty-compact">当前暂无派单任务 · 主 Bot 派活后实时显示</div>
                    ) : (
                      <div className="tb-task-list">
                        {filteredTasks.slice(0, 4).map((t) => {
                          const bot = singleBots.find((b) => b.id === t.botId);
                          const pct = t.status === 'done' ? 100 : t.status === 'running' ? 62 : 25;
                          return (
                            <div key={t.id} className="tb-task-row">
                              <div className="tb-task-top">
                                <strong>{bot?.name || t.botId}</strong>
                                <span className={`tb-task-badge st-${t.status}`}>{t.status}</span>
                              </div>
                              <p className="tb-task-prompt">{t.prompt || '协作派单'}</p>
                              <div className="tb-battery">
                                <div className={`tb-battery-fill st-${t.status}`} style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="tb-panel">
                    <div className="tb-panel-head">
                      <h3>光流日志 & 5h 关口</h3>
                      <span className="tb-routing-badge">
                        关口 {snapshot.gates.used}/{snapshot.gates.limit}
                      </span>
                    </div>
                    {snapshot.events.length === 0 ? (
                      <div className="tb-empty-compact">本窗口顾问额度受控 · 暂无待处理回执</div>
                    ) : (
                      <ul className="tb-feed-list">
                        {snapshot.events.slice(0, 4).map((ev) => (
                          <li key={ev.id} className="tb-feed-item">
                            <span className="tb-feed-route">{ev.source} → {ev.target} ({ev.kind})</span>
                            <p>{ev.summary}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </aside>
              </div>

            </div>
          )}

          {tab === 'orbit' && (
            <div className="tb-orbit-full-wrap">
              <TriBodyOrbit3D snapshot={snapshot} standalone skin={skin} onSelectBot={onSelectBot} onUpdateBot={onUpdateBot} />
            </div>
          )}

          {tab === 'probe' && (
            <div className="tb-cockpit-scroll">
              <div className="tb-panel">
                <div className="tb-panel-head">
                  <h3>Antigravity 本地账号实时额度探针</h3>
                  <button type="button" className="tb-primary-btn" onClick={loadQuota} disabled={quotaLoading}>
                    {quotaLoading ? '探测中...' : '立即刷新探测'}
                  </button>
                </div>
                {!quotaAG ? (
                  <div className="tb-empty-compact">正在读取...</div>
                ) : !quotaAG.ok ? (
                  <div className="tb-empty-compact">未检测到运行中的 Antigravity：{quotaAG.error}</div>
                ) : (
                  <div className="tb-probe-grid">
                    {(quotaAG.groups || []).map((g: any, idx: number) => (
                      <div key={idx} className="tb-probe-group">
                        <h4>{g.name}</h4>
                        {(g.buckets || []).map((b: any, bi: number) => {
                          const pct = Math.max(0, Math.min(100, Math.round((Number(b.remaining) || 0) * 100)));
                          return (
                            <div key={bi} className="tb-probe-row">
                              <div className="tb-probe-label">
                                <span>{b.label}</span>
                                <b>{pct}%</b>
                              </div>
                              <div className="tb-battery">
                                <div className="tb-battery-fill st-done" style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'stats' && (
            <div className="tb-cockpit-scroll">
              <div className="tb-panel">
                <div className="tb-panel-head">
                  <h3>全团队用量统计与趋势</h3>
                  <button type="button" className="tb-primary-btn" onClick={exportStatsCsv}>
                    导出 CSV 报表
                  </button>
                </div>
                <div className="tb-kpi-row">
                  <div className="tb-kpi"><span>累计回复</span><b>{metrics.totalMsgs}</b></div>
                  <div className="tb-kpi"><span>今日回复</span><b>{metrics.todayMsgs}</b></div>
                  <div className="tb-kpi"><span>累计 Token</span><b>{fmtTok(metrics.totalTok)}</b></div>
                  <div className="tb-kpi"><span>今日 Token</span><b>{fmtTok(metrics.todayTok)}</b></div>
                  <div className="tb-kpi"><span>平均耗时</span><b>{fmtDur(metrics.avgDur)}</b></div>
                </div>
                <div className="tb-bars">
                  {recentPoints.length === 0 ? (
                    <div className="tb-empty-compact">暂无历史输出记录。</div>
                  ) : (
                    (() => {
                      const maxVal = Math.max(...recentPoints.map((p) => p.val), 1);
                      return recentPoints.map((p) => (
                        <div key={p.idx} className="tb-bar-col" title={p.label}>
                          <div className="tb-bar" style={{ height: `${Math.max(8, Math.round((p.val / maxVal) * 100))}%` }} />
                        </div>
                      ));
                    })()
                  )}
                </div>
                <table className="tb-table">
                  <thead>
                    <tr>
                      <th>Bot 名称</th>
                      <th>引擎</th>
                      <th>回复数</th>
                      <th>总 Token</th>
                      <th>平均耗时</th>
                      <th>异常</th>
                    </tr>
                  </thead>
                  <tbody>
                    {perBotStats.map((r) => (
                      <tr key={r.bot.id}>
                        <td>{r.bot.name}</td>
                        <td>{r.bot.engine}</td>
                        <td>{r.count}</td>
                        <td>{fmtTok(r.tok)}</td>
                        <td>{fmtDur(r.avg)}</td>
                        <td>{r.errCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'upgrade' && (
            <div className="tb-cockpit-scroll">
              <div className="tb-panel">
                <div className="tb-panel-head">
                  <h3>TriBody 三体五原则 & 派活规则（已融合至主 Bot 调度内核）</h3>
                </div>
                <ul className="tb-rules-list">
                  <li><b>三轨动态路由</b>：Track 0 简单问答中枢直答；Track 1 长日志先压缩再读；Track 2 多文件编码/测试交由执行体。</li>
                  <li><b>稀缺顾问关口保护</b>：高阶顾问仅用于视觉审美、重大方案分叉、两轮返工仲裁（简报 ≤3KB），低于 30% 自动熔断。</li>
                  <li><b>单轴派单契约</b>：每次派单聚焦单一明确目标与可验证验收标准，杜绝重复返工超过 3 轮。</li>
                  <li><b>全链路透明 + 会话复用</b>：保留完整思考轨迹与主副 Bot 对话，任务完成后由主 Bot 自动收口总结。</li>
                </ul>
              </div>

              <div className="tb-panel">
                <div className="tb-panel-head">
                  <h3>本机 CLI 引擎版本检查与一键升级</h3>
                  <LoadingButton type="button" className="tb-primary-btn" loading={upLoading} onClick={loadUpgrades}>
                    重新检查更新
                  </LoadingButton>
                </div>
                <div className="tb-cli-list">
                  {(upgrades || []).map((u) => (
                    <div key={u.name} className="tb-cli-row">
                      <div>
                        <strong>{u.label}</strong>
                        <small>{u.pkg} · 当前：{u.current || '未安装'} · 最新：{u.latest || u.error || '未知'}</small>
                      </div>
                      <button
                        type="button"
                        className="tb-primary-btn"
                        disabled={Boolean(installingName)}
                        onClick={async () => {
                          setInstallingName(u.name);
                          try {
                            const res = await api.app.upgradeInstall(u.name);
                            setNotice(res?.ok ? `${u.label} 安装/升级成功` : `${u.label} 失败：${res?.error || ''}`);
                            await loadUpgrades();
                          } finally {
                            setInstallingName(null);
                          }
                        }}
                      >
                        {installingName === u.name ? '安装中...' : '一键安装 / 升级'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          </DirectionalStage>
        </div>
      </div>
    </div>
  );
}

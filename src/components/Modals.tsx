import React, { useEffect, useRef, useState } from 'react';
import { Bot, CustomEngine, EngineStatus, PlanetPresetId, ProviderHealth, ProviderPublic, Routine, Settings } from '../types';
import { BlobAvatar, BLOB_COLORS } from './BlobAvatar';
import { api } from '../api';
import { AGENT_PRESETS, AgentPresetTemplate, PLANET_PRESETS } from '../utils/agentPresets';
import { DirectionalStage, SpringSlidingRail, useSmoothWheelScroll } from './NotionMotion';
import { VoiceSettingsTab } from './VoiceSettingsTab';

export interface DiscoveredAgent {
  id: string;
  kind: 'builtin' | 'custom';
  customType?: 'cli' | 'openai-http';
  engine?: Bot['engine'];
  name: string;
  role: string;
  color: string;
  blob: number;
  detected: boolean;
  path?: string;
  argsTemplate?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  detail: string;
  alreadyAdded?: boolean;
  recommendedMain?: boolean;
}

export function TutorialModal({
  onClose,
  onOpenDiscovery
}: {
  onClose: () => void;
  onOpenDiscovery: () => void;
}) {
  useEscClose(onClose);
  const [step, setStep] = useState(0);

  const steps = [
    {
      badge: '第 1 步 · 认识你的本地 AI 团队',
      title: '欢迎使用 GrokBot Local',
      desc: '把你电脑里的 Claude Code、Codex、Antigravity、DeepSeek Harness 等工具变成常驻本地的数字同事——各自有头像、岗位、长期记忆和工作目录，数据全部留在你本机。',
      bullets: [
        '新电脑首次上手不用手动敲配置：点下方按钮即可自动扫描本机已安装的 Agent 与 CC Switch 路由。',
        '扫描后勾选要加入团队的成员，并指定其中 1 个作为默认主 Bot。'
      ],
      actionLabel: '🔍 立即扫描本机 Agent',
      onAction: () => {
        onClose();
        onOpenDiscovery();
      }
    },
    {
      badge: '第 2 步 · 核心协作方式',
      title: '单聊专精 + 拉群公开协作',
      desc: '单聊与群聊彻底分离，再也不会在单个对话框里看到一团乱麻的后台派活。',
      bullets: [
        '单聊 Bot：专注 1 对 1 深度思考、写代码或操控终端，各自独立会话与记忆。',
        '拉群协作（左上角「+ 拉群」）：把多个 Bot 拉进一个群，支持 @成员 点名、@全体 并行发言、Bot 之间公开「↪ 交接」。',
        '群专属「圆桌会议」：点击底部「圆桌」或输入 /discuss，召集全群席位多轮辩论，再由主 Bot 拍板裁决并一键派活落地。'
      ]
    },
    {
      badge: '第 3 步 · 安全与可控执行',
      title: '3 档自主控制 & Git 一键回滚',
      desc: '既能放心让 Bot 自主干活，又能随时兜底撤回，不怕改坏代码或误删文件。',
      bullets: [
        '输入栏 3 档自主胶囊：「规划」（只读分析不改文件）/「安全自动」（默认，高风险操作弹窗批准）/「全自动」。',
        '选择真实 Git 项目目录后，Bot 改代码前自动创建快照；完成后可点开「查看 Diff」红绿审阅，不满意「一键回滚到执行前」。',
        '系统关键目录与核心数据受硬性白名单拦截，无法被误删。'
      ]
    },
    {
      badge: '第 4 步 · 日常高频提效技巧',
      title: '1 分钟变身主力工作台',
      desc: '掌握这几个高频手势与快捷键，日常沟通与自动化效率翻倍：',
      bullets: [
        '悬停任意消息：支持「引用」上下文、「编辑重发」从该条分支重来、以及一键「存记忆」。',
        '输入「/」调用快捷技能：/discuss（群圆桌）、/compact（长对话压缩省 token）、/remember（记入长期记忆）、/clear（重置底层会话）。',
        '全局快捷键：Ctrl+/ 打开命令面板，Ctrl+Shift+G 一键拉群；右侧「详情」可配置定时或目录文件监听例程。'
      ]
    }
  ];

  const cur = steps[step];
  const isLast = step === steps.length - 1;

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal tutorial-modal">
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <BlobAvatar color="#00b3a4" variant={2} size={26} />
            <h3>新手上手指南</h3>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose}>
            跳过
          </button>
        </div>
        <div className="modal-body tutorial-body">
          <div className="tutorial-badge">{cur.badge}</div>
          <h2 className="tutorial-title">{cur.title}</h2>
          <p className="tutorial-desc">{cur.desc}</p>
          <ul className="tutorial-list">
            {cur.bullets.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
          {cur.actionLabel && cur.onAction ? (
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn-primary" onClick={cur.onAction}>
                {cur.actionLabel}
              </button>
            </div>
          ) : null}
        </div>
        <div className="modal-foot tutorial-foot">
          <div className="tutorial-dots">
            {steps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                className={`tutorial-dot ${idx === step ? 'active' : ''}`}
                aria-label={`第 ${idx + 1} 步`}
                onClick={() => setStep(idx)}
              />
            ))}
            <span className="tutorial-count">
              {step + 1} / {steps.length}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {step > 0 ? (
              <button type="button" className="btn-ghost" onClick={() => setStep((s) => s - 1)}>
                上一步
              </button>
            ) : null}
            {isLast ? (
              <>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    onClose();
                    onOpenDiscovery();
                  }}
                >
                  去扫描 Agent
                </button>
                <button type="button" className="btn-primary" onClick={onClose}>
                  开始使用
                </button>
              </>
            ) : (
              <button type="button" className="btn-primary" onClick={() => setStep((s) => s + 1)}>
                下一步 →
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function AgentDiscoveryModal({
  onClose,
  onApplied
}: {
  onClose: () => void;
  onApplied: (res: { bots: Bot[]; settings: Settings; mainBotId?: string | null }) => void;
}) {
  useEscClose(onClose);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ccSwitch, setCcSwitch] = useState<{ installed: boolean; proxyListening: boolean; claudeModel?: string } | null>(null);
  const [agents, setAgents] = useState<DiscoveredAgent[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mainAgentId, setMainAgentId] = useState<string>('');

  const scan = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.agents.scan();
      const list: DiscoveredAgent[] = res?.agents || [];
      setCcSwitch(res?.ccSwitch || null);
      setAgents(list);
      const initialSelected = list.filter((a) => a.detected || a.alreadyAdded).map((a) => a.id);
      setSelectedIds(initialSelected.length ? initialSelected : list.slice(0, 1).map((a) => a.id));
      const rec = list.find((a) => a.recommendedMain) || list.find((a) => a.detected) || list[0];
      if (rec) setMainAgentId(rec.id);
    } catch (err: any) {
      setError(err?.message || '扫描本机 Agent 失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (!next.includes(mainAgentId)) setMainAgentId(next[0] || '');
      return next;
    });
  };

  const updateAgentField = (id: string, patch: Partial<DiscoveredAgent>) => {
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const apply = async () => {
    if (!selectedIds.length) return;
    setApplying(true);
    setError(null);
    try {
      const res = await api.agents.apply({
        selectedIds,
        mainAgentId: mainAgentId || selectedIds[0],
        agents
      });
      onApplied(res);
      onClose();
    } catch (err: any) {
      setError(err?.message || '导入失败');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal discovery-modal">
        <div className="modal-head">
          <h3>本机 Agent 自动识别与团队导入</h3>
          <button className="icon-btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="discovery-banner">
            <div>
              <strong>
                {ccSwitch?.installed
                  ? `已检测到本机 CC Switch${ccSwitch.proxyListening ? '（代理已启用）' : ''}`
                  : '自动扫描本机 CLI、CC Switch 与 DeepSeek 配置'}
              </strong>
              <div className="hint" style={{ marginTop: 2 }}>
                勾选要加入团队的 Agent，并指定其中一个作为默认主 Bot（群聊牵头人与单聊主力）。
              </div>
            </div>
            <button type="button" className="btn-ghost" onClick={scan} disabled={loading}>
              {loading ? '扫描中…' : '重新扫描'}
            </button>
          </div>

          {error ? <div className="discovery-error">{error}</div> : null}

          {loading ? (
            <div className="empty-row" style={{ padding: '24px 0' }}>
              正在扫描本机 PATH、npm、CC Switch 与常见 Agent 目录…
            </div>
          ) : (
            <div className="discovery-list">
              {agents.map((a) => {
                const checked = selectedIds.includes(a.id);
                const isMain = mainAgentId === a.id && checked;
                return (
                  <div key={a.id} className={`discovery-card ${checked ? 'selected' : ''}`}>
                    <div className="discovery-card-top">
                      <label className="discovery-check">
                        <input type="checkbox" checked={checked} onChange={() => toggleSelect(a.id)} />
                        <BlobAvatar color={a.color} variant={a.blob} size={28} />
                        <div>
                          <div className="discovery-name">
                            <span>{a.name}</span>
                            <span className={`discovery-badge ${a.detected ? 'ok' : 'miss'}`}>
                              {a.detected ? '已识别' : '未检测到'}
                            </span>
                            {a.alreadyAdded ? <span className="discovery-badge added">已在团队</span> : null}
                          </div>
                          <div className="discovery-detail">{a.detail}</div>
                        </div>
                      </label>
                      {checked ? (
                        <label className={`discovery-main-radio ${isMain ? 'active' : ''}`}>
                          <input
                            type="radio"
                            name="main-agent"
                            checked={isMain}
                            onChange={() => setMainAgentId(a.id)}
                          />
                          <span>{isMain ? '★ 主 Bot' : '设为主 Bot'}</span>
                        </label>
                      ) : null}
                    </div>
                    {checked && a.kind === 'custom' && a.customType === 'openai-http' ? (
                      <div className="discovery-inline-fields">
                        <input
                          value={a.baseUrl || ''}
                          placeholder="Base URL（例如 https://api.deepseek.com）"
                          onChange={(e) => updateAgentField(a.id, { baseUrl: e.target.value })}
                        />
                        <input
                          type="password"
                          value={a.apiKey || ''}
                          placeholder="API Key（如未自动识别可在此填写）"
                          onChange={(e) => updateAgentField(a.id, { apiKey: e.target.value })}
                        />
                        <input
                          value={a.model || ''}
                          placeholder="模型名（如 deepseek-chat）"
                          onChange={(e) => updateAgentField(a.id, { model: e.target.value })}
                        />
                      </div>
                    ) : checked && (a.kind === 'custom' || !a.detected) && a.engine !== 'antigravity' ? (
                      <div className="discovery-inline-fields">
                        <input
                          value={a.path || ''}
                          placeholder="可执行文件路径（如未自动找到，可粘贴 exe / cmd 路径）"
                          onChange={(e) => updateAgentField(a.id, { path: e.target.value })}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn-primary"
            disabled={loading || applying || selectedIds.length === 0}
            onClick={apply}
          >
            {applying ? '正在导入…' : `一键导入 (${selectedIds.length} 个 Agent)`}
          </button>
        </div>
      </div>
    </div>
  );
}

function useEscClose(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="slider" />
    </label>
  );
}

export function CommandPaletteModal({
  bots,
  autonomyMode,
  onClose,
  onSelectBot,
  onNewGroup,
  onNewBot,
  onAutonomyChange,
  onCompact,
  onOpenSettings,
  onOpenTutorial
}: {
  bots: Bot[];
  autonomyMode: 'plan' | 'safe' | 'auto';
  onClose: () => void;
  onSelectBot: (id: string) => void;
  onNewGroup: () => void;
  onNewBot: () => void;
  onAutonomyChange: (mode: 'plan' | 'safe' | 'auto') => void;
  onCompact: () => void;
  onOpenSettings: () => void;
  onOpenTutorial?: () => void;
}) {
  useEscClose(onClose);
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const query = q.trim().toLowerCase();
  useSmoothWheelScroll(listRef, true);

  const actions = [
    { id: 'new-group', label: '拉群 · 新建多 Bot 协作群聊', hint: 'Ctrl+Shift+G', run: onNewGroup },
    { id: 'new-bot', label: '新建单聊 Bot', hint: 'Ctrl+N', run: onNewBot },
    { id: 'compact', label: '压缩当前对话上下文 (/compact)', hint: '省 token', run: onCompact },
    ...(onOpenTutorial ? [{ id: 'tutorial', label: '打开新手上手教程', hint: '指南', run: onOpenTutorial }] : []),
    {
      id: 'mode-plan',
      label: `切换自主档位：规划模式（只读）${autonomyMode === 'plan' ? ' ✓' : ''}`,
      hint: 'Plan',
      run: () => onAutonomyChange('plan')
    },
    {
      id: 'mode-safe',
      label: `切换自主档位：安全自动${autonomyMode === 'safe' ? ' ✓' : ''}`,
      hint: 'Safe',
      run: () => onAutonomyChange('safe')
    },
    {
      id: 'mode-auto',
      label: `切换自主档位：全自动${autonomyMode === 'auto' ? ' ✓' : ''}`,
      hint: 'Auto',
      run: () => onAutonomyChange('auto')
    },
    { id: 'settings', label: '打开应用设置', hint: 'Settings', run: onOpenSettings },
    ...bots
      .filter((b) => !b.hidden)
      .map((b) => ({
        id: `bot-${b.id}`,
        label: `${b.kind === 'group' ? '切换群聊：' : '切换单聊：'}${b.name}`,
        hint: b.role || b.engine || '',
        run: () => onSelectBot(b.id)
      }))
  ].filter((a) => !query || a.label.toLowerCase().includes(query) || a.hint.toLowerCase().includes(query));

  const safeIdx = Math.min(Math.max(0, activeIdx), Math.max(0, actions.length - 1));
  const activeKey = actions[safeIdx]?.id || null;

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small cmd-palette">
        <div className="cmd-input-wrap">
          <input
            autoFocus
            value={q}
            placeholder="输入命令、切换群聊/Bot 或调整自主档位… (Esc 关闭)"
            onChange={(e) => {
              setQ(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && actions.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i + 1) % actions.length);
              } else if (e.key === 'ArrowUp' && actions.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i - 1 + actions.length) % actions.length);
              } else if (e.key === 'Enter' && actions[safeIdx]) {
                actions[safeIdx].run();
                onClose();
              }
            }}
          />
        </div>
        <div className="cmd-list cmd-list-spring" ref={listRef}>
          <SpringSlidingRail containerRef={listRef} activeKey={activeKey} watchKey={actions.length} />
          {actions.map((a, i) => (
            <button
              key={a.id}
              data-rail-id={a.id}
              type="button"
              className={`cmd-item ${i === safeIdx ? 'is-focused' : ''}`}
              onMouseEnter={() => setActiveIdx(i)}
              onClick={() => {
                a.run();
                onClose();
              }}
            >
              <span>{a.label}</span>
              <kbd>{a.hint}</kbd>
            </button>
          ))}
          {actions.length === 0 ? <div className="empty-row">没有匹配的命令</div> : null}
        </div>
      </div>
    </div>
  );
}

export function GroupModal({
  allBots,
  group,
  onClose,
  onSave
}: {
  allBots: Bot[];
  group?: Bot | null;
  onClose: () => void;
  onSave: (data: Partial<Bot>) => void;
}) {
  useEscClose(onClose);
  const singleBots = allBots.filter((b) => b.kind !== 'group' && !b.hidden);
  const defaultIds =
    group?.memberIds && group.memberIds.length
      ? group.memberIds
      : singleBots.slice(0, Math.min(3, singleBots.length)).map((b) => b.id);

  const [name, setName] = useState(group?.name || '');
  const [role, setRole] = useState(group?.role || '多 Bot 可视化协作 · 圆桌讨论');
  const [memberIds, setMemberIds] = useState<string[]>(defaultIds);
  const [hostBotId, setHostBotId] = useState<string>(group?.hostBotId || defaultIds[0] || '');

  const toggleMember = (id: string) => {
    setMemberIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (!next.includes(hostBotId)) setHostBotId(next[0] || '');
      return next;
    });
  };

  const selectedMembers = singleBots.filter((b) => memberIds.includes(b.id));
  const canSubmit = memberIds.length >= 2;

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small">
        <div className="modal-head">
          <h3>{group ? '管理群聊成员' : '拉群 · 新建协作群聊'}</h3>
          <button className="icon-btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="group-modal-avatars">
            {selectedMembers.length ? (
              selectedMembers.map((m) => (
                <div key={m.id} className="group-modal-chip" title={m.name}>
                  <BlobAvatar color={m.color} variant={m.blob} size={34} />
                  <span>{m.name}</span>
                </div>
              ))
            ) : (
              <span className="muted-hint">请至少选择 2 个 Bot 成员</span>
            )}
          </div>
          <label className="field">
            <span>群名称</span>
            <input
              autoFocus
              value={name}
              placeholder="比如：研发评审群、全栈交付群"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            <span>群定位 / 协作目标</span>
            <input value={role} onChange={(e) => setRole(e.target.value)} />
          </label>
          <div className="field">
            <span>选择群成员（至少 2 个，群内发言互相可见）</span>
            <div className="group-member-picker">
              {singleBots.map((b) => {
                const checked = memberIds.includes(b.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    className={`group-member-opt ${checked ? 'active' : ''}`}
                    onClick={() => toggleMember(b.id)}
                  >
                    <BlobAvatar color={b.color} variant={b.blob} size={24} />
                    <div className="group-member-meta">
                      <strong>{b.name}</strong>
                      <span>{b.role || b.engine}</span>
                    </div>
                    <span className="group-member-check">{checked ? '✓' : '+'}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <label className="field">
            <span>默认主持 Bot（不 @ 时由它牵头回应并拍板圆桌）</span>
            <select value={hostBotId} onChange={(e) => setHostBotId(e.target.value)}>
              {selectedMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}（{m.role || m.engine}）
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={!canSubmit}
            onClick={() =>
              onSave({
                kind: 'group',
                name: name.trim() || `${selectedMembers.map((m) => m.name).slice(0, 2).join(' + ')} 协作群`,
                role: role.trim() || '多 Bot 可视化协作 · 圆桌讨论',
                memberIds,
                hostBotId: hostBotId || memberIds[0] || null
              })
            }
          >
            {group ? '保存修改' : `创建群聊 (${memberIds.length} 人)`}
          </button>
        </div>
      </div>
    </div>
  );
}

export function NewBotModal({
  onClose,
  onCreate,
  onEnginesChanged,
  customEngines = []
}: {
  onClose: () => void;
  onCreate: (data: Partial<Bot>) => void;
  onEnginesChanged?: () => void;
  customEngines?: CustomEngine[];
}) {
  useEscClose(onClose);
  const [presetId, setPresetId] = useState<string>('claude');
  const [name, setName] = useState('');
  const [role, setRole] = useState('统筹与代码');
  const [engine, setEngine] = useState<Bot['engine']>('claude');
  const [color, setColor] = useState(BLOB_COLORS[1]);
  const [blob, setBlob] = useState(0);
  const [planetPreset, setPlanetPreset] = useState<PlanetPresetId>('earth');
  const [planetRing, setPlanetRing] = useState<boolean>(false);
  const [httpBaseUrl, setHttpBaseUrl] = useState('');
  const [httpModel, setHttpModel] = useState('');
  const [httpApiKey, setHttpApiKey] = useState('');
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState('');

  const selectedPreset = AGENT_PRESETS.find((p) => p.id === presetId) || AGENT_PRESETS[0];
  const isHttpPreset = selectedPreset.engineKind === 'custom' && !String(engine).startsWith('custom:');

  const applyPreset = (p: AgentPresetTemplate) => {
    setPresetId(p.id);
    if (!name.trim() || AGENT_PRESETS.some((x) => x.defaultName === name.trim())) {
      setName(p.defaultName);
    }
    setRole(p.defaultRole);
    setColor(p.color);
    setBlob(p.blob);
    setPlanetPreset(p.planetPreset);
    setPlanetRing(p.planetRing);
    setErr('');
    if (p.engineKind === 'custom') {
      const matched = customEngines.find(
        (ce) => ce.enabled && p.baseUrl && ce.baseUrl && ce.baseUrl.includes(p.baseUrl.replace(/^https?:\/\//, '').split('/')[0])
      );
      if (matched) {
        setEngine(`custom:${matched.id}`);
      } else {
        setEngine('claude'); // temporary until created via addCustom
        setHttpBaseUrl(p.baseUrl || '');
        setHttpModel(p.model || '');
        setHttpApiKey('');
      }
    } else {
      setEngine(p.engineKind);
    }
  };

  const handleCreate = async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    setErr('');
    try {
      let finalEngine = engine;
      if (isHttpPreset) {
        if (!httpBaseUrl.trim() || !httpModel.trim()) {
          setErr('请填写接口地址 (Base URL) 与默认模型名');
          setCreating(false);
          return;
        }
        const created = await api.engines.addCustom({
          name: name.trim(),
          type: 'openai-http',
          enabled: true,
          baseUrl: httpBaseUrl.trim(),
          apiKey: httpApiKey.trim(),
          model: httpModel.trim()
        });
        finalEngine = `custom:${created.id}`;
        onEnginesChanged?.();
      }
      onCreate({
        name: name.trim(),
        role: role.trim() || 'AI 同事',
        color,
        blob,
        engine: finalEngine,
        planetPreset,
        planetRing
      });
    } catch (e: any) {
      setErr(String(e?.message || e || '创建失败'));
      setCreating(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 'min(660px, 94vw)' }}>
        <div className="modal-head">
          <h3>新建 AI 同事（内置主流预设）</h3>
          <button className="icon-btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
          <div className="field">
            <span>一键选择 Agent 预设模板（选好自动配置引擎与星球）</span>
            <div className="agent-preset-grid">
              {AGENT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`agent-preset-chip ${presetId === p.id ? 'active' : ''}`}
                  onClick={() => applyPreset(p)}
                >
                  <span className="agent-preset-badge" style={{ background: p.color }}>{p.badge}</span>
                  <div>
                    <strong>{p.label}</strong>
                    <small>{p.desc}</small>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="newbot-preview" style={{ marginTop: 8 }}>
            <BlobAvatar color={color} variant={blob} size={64} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label className="field">
              <span>名字</span>
              <input
                autoFocus
                value={name}
                placeholder="比如：DeepSeek 推理、Kimi 策划"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              <span>岗位</span>
              <input value={role} onChange={(e) => setRole(e.target.value)} />
            </label>
          </div>

          {!isHttpPreset ? (
            <label className="field">
              <span>执行引擎</span>
              <select value={engine} onChange={(e) => setEngine(e.target.value as Bot['engine'])}>
                <option value="claude">Claude 统筹与思考（Claude Code CLI）</option>
                <option value="antigravity">Antigravity 重活与调研（Gemini 可调工具）</option>
                <option value="codex">Codex 操控这台电脑（Codex CLI）</option>
                {customEngines.filter((e) => e.enabled).map((e) => (
                  <option key={e.id} value={`custom:${e.id}`}>
                    {e.name}（自定义 · {e.type === 'cli' ? 'CLI' : 'HTTP'}）
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="http-preset-box">
              <div className="http-preset-title">接口连接参数（创建时自动注册为独立引擎）</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 8 }}>
                <label className="field" style={{ margin: 0 }}>
                  <span>Base URL</span>
                  <input value={httpBaseUrl} onChange={(e) => setHttpBaseUrl(e.target.value)} placeholder="https://api.deepseek.com" />
                </label>
                <label className="field" style={{ margin: 0 }}>
                  <span>默认模型</span>
                  <input value={httpModel} onChange={(e) => setHttpModel(e.target.value)} placeholder="deepseek-reasoner" />
                </label>
              </div>
              <label className="field" style={{ margin: '8px 0 0' }}>
                <span>API Key</span>
                <input
                  type="password"
                  value={httpApiKey}
                  onChange={(e) => setHttpApiKey(e.target.value)}
                  placeholder={selectedPreset.keyHint || 'sk-...'}
                />
              </label>
            </div>
          )}

          <div className="field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>3D 星盘外观预设（该 Agent 在星图里的星球样式）</span>
              <label className="tb-ring-toggle" style={{ fontSize: 12 }}>
                <input type="checkbox" checked={planetRing} onChange={(e) => setPlanetRing(e.target.checked)} />
                <span>带行星光环</span>
              </label>
            </div>
            <div className="planet-preset-grid">
              {PLANET_PRESETS.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  className={`planet-preset-chip ${planetPreset === pl.id ? 'active' : ''}`}
                  onClick={() => {
                    setPlanetPreset(pl.id);
                    setPlanetRing(pl.defaultRing);
                  }}
                >
                  <span className="planet-dot" style={{ background: pl.atmoColor }} />
                  <strong>{pl.label}</strong>
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <span>头像颜色</span>
            <div className="swatches">
              {BLOB_COLORS.map((c) => (
                <button
                  key={c}
                  className={`swatch ${c === color ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>
          </div>

          {err ? <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{err}</div> : null}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn-primary" disabled={!name.trim() || creating} onClick={handleCreate}>
            {creating ? '创建中…' : '创建并加入星盘'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function RoutineModal({
  botId,
  routine,
  onClose,
  onSave
}: {
  botId: string;
  routine: Routine | null;
  onClose: () => void;
  onSave: (data: Partial<Routine>) => void;
}) {
  useEscClose(onClose);
  const [name, setName] = useState(routine?.name || '');
  const [prompt, setPrompt] = useState(routine?.prompt || '');
  const [trigger, setTrigger] = useState<'schedule' | 'file'>(routine?.trigger || 'schedule');
  const [watchPath, setWatchPath] = useState(routine?.watchPath || '');
  const [schedule, setSchedule] = useState<Routine['schedule']>(routine?.schedule || 'daily');
  const [time, setTime] = useState(routine?.time || '08:00');
  const [weekday, setWeekday] = useState(routine?.weekday ?? 1);
  const [intervalMin, setIntervalMin] = useState(routine?.intervalMin || 60);

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-head">
          <h3>{routine ? '编辑例程' : '新建例程'}</h3>
          <button className="icon-btn" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span>名称</span>
            <input autoFocus value={name} placeholder="比如：每日简报 / 目录新文件自动汇总" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>交给 Bot / 群聊的任务</span>
            <textarea
              rows={4}
              value={prompt}
              placeholder="每个工作日早上，检查项目状态并输出三点今日待办。"
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <label className="field">
            <span>触发方式</span>
            <select value={trigger} onChange={(e) => setTrigger(e.target.value as 'schedule' | 'file')}>
              <option value="schedule">定时调度</option>
              <option value="file">目录文件变动监听（有新文件或改动时自动触发）</option>
            </select>
          </label>
          {trigger === 'file' ? (
            <label className="field">
              <span>监听目录路径</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  value={watchPath}
                  placeholder="例如：D:\Inbox 或项目文档目录"
                  onChange={(e) => setWatchPath(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={async () => {
                    const dir = await api.app.pickDirectory(watchPath);
                    if (dir) setWatchPath(dir);
                  }}
                >
                  浏览
                </button>
              </div>
            </label>
          ) : (
          <div className="field-row">
            <label className="field">
              <span>频率</span>
              <select value={schedule} onChange={(e) => setSchedule(e.target.value as Routine['schedule'])}>
                <option value="hourly">每小时</option>
                <option value="interval">按分钟间隔</option>
                <option value="daily">每天</option>
                <option value="weekdays">工作日</option>
                <option value="weekly">每周</option>
              </select>
            </label>
            {schedule === 'hourly' || schedule === 'interval' ? (
              <label className="field">
                <span>间隔（分钟）</span>
                <input
                  type="number"
                  min={5}
                  value={intervalMin}
                  onChange={(e) => setIntervalMin(Number(e.target.value) || 60)}
                />
              </label>
            ) : (
              <label className="field">
                <span>时间</span>
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
            )}
            {schedule === 'weekly' ? (
              <label className="field">
                <span>星期</span>
                <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                  {['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((d, i) => (
                    <option key={i} value={i}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          )}
          <div className="hint">例程支持单聊 Bot 与群聊；涉及高风险本机操作时仍会向你申请批准。</div>
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn-primary"
            disabled={!name.trim() || !prompt.trim() || (trigger === 'file' && !watchPath.trim())}
            onClick={() =>
              onSave({
                botId,
                name: name.trim(),
                prompt: prompt.trim(),
                trigger,
                watchPath: trigger === 'file' ? watchPath.trim() : '',
                schedule,
                time,
                weekday,
                intervalMin
              })
            }
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

const PROVIDER_KIND_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  antigravity: 'Antigravity',
  'anthropic-http': 'Anthropic HTTP',
  'openai-http': 'OpenAI HTTP',
  'custom-cli': '自定义 CLI'
};

function ProvidersSettings({ customEngines, onOpenGateway }: { customEngines: CustomEngine[]; onOpenGateway?: () => void }) {
  const [list, setList] = useState<ProviderPublic[]>([]);
  const [health, setHealth] = useState<Record<string, ProviderHealth>>({});
  const [draft, setDraft] = useState<any>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = async () => {
    const [l, h] = await Promise.all([api.providers.list(), api.providers.health()]);
    setList(Array.isArray(l) ? l : []);
    setHealth(h && typeof h === 'object' ? h : {});
  };

  const notifyChanged = () => {
    try {
      window.dispatchEvent(new Event('grokbot:providers-changed'));
    } catch (e) {}
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const blank = () => ({
    id: '',
    name: '',
    kind: 'anthropic-http',
    baseUrl: '',
    model: '',
    apiKey: '',
    engineId: '',
    priority: 0,
    failover: true,
    enabled: true,
    costMultiplier: 1
  });

  const edit = (p?: ProviderPublic) => {
    setNotice(null);
    setDraft(p ? { ...p, apiKey: '', keyPreview: p.keyPreview || '' } : blank());
  };

  const save = async () => {
    if (!draft || busy) return;
    if (!String(draft.name || '').trim()) {
      setNotice('请填写供应商名称');
      return;
    }
    setBusy(true);
    try {
      await api.providers.upsert({
        id: draft.id || undefined,
        name: draft.name.trim(),
        kind: draft.kind,
        baseUrl: (draft.baseUrl || '').trim(),
        model: (draft.model || '').trim(),
        apiKey: draft.apiKey ? draft.apiKey : undefined,
        engineId: draft.engineId || '',
        priority: Number(draft.priority) || 0,
        failover: Boolean(draft.failover),
        enabled: Boolean(draft.enabled),
        costMultiplier: Number(draft.costMultiplier) || 1
      });
      setDraft(null);
      setNotice(draft.id ? '供应商已更新 ✓' : '供应商已新增 ✓');
      await load();
      notifyChanged();
    } catch (e: any) {
      setNotice(e?.message || '保存供应商失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: ProviderPublic) => {
    try {
      const res = await api.providers.remove(p.id);
      setConfirmDeleteId(null);
      if (draft && draft.id === p.id) setDraft(null);
      setNotice(`已删除「${p.name}」${res?.fallbackCount ? `，${res.fallbackCount} 个 Bot 已回退` : ''}`);
      await load();
      notifyChanged();
    } catch (e: any) {
      setNotice(e?.message || '删除失败');
    }
  };

  const test = async (p: ProviderPublic) => {
    if (testingId) return;
    setTestingId(p.id);
    setNotice(`正在测试「${p.name}」…`);
    try {
      const res = await api.providers.test(p.id);
      setNotice(`${p.name}：${res?.ok ? '✓ ' : '✗ '}${res?.detail || res?.error || '无返回'}`);
      await load();
      notifyChanged();
    } catch (e: any) {
      setNotice(e?.message || '测试失败');
    } finally {
      setTestingId(null);
    }
  };

  const healthText = (id: string) => {
    const h = health[id];
    if (!h || h.state === 'unknown') return '未检测';
    if (h.state === 'healthy') return '正常';
    if (h.state === 'open') return '已熔断';
    return `降级（失败 ${h.failures} 次）`;
  };

  const showBaseUrl = ['claude', 'anthropic-http', 'openai-http'].includes(draft?.kind);
  const showKey = ['claude', 'anthropic-http', 'openai-http'].includes(draft?.kind);
  const showModel = ['claude', 'codex', 'anthropic-http', 'openai-http'].includes(draft?.kind);
  const showEngine = ['custom-cli', 'anthropic-http', 'openai-http'].includes(draft?.kind);

  return (
    <div className="settings-body">
      {onOpenGateway ? (
        <div className="setting-block" style={{ borderColor: 'rgba(16, 185, 129, 0.45)', background: 'rgba(16, 185, 129, 0.05)' }}>
          <div className="setting-row" style={{ marginBottom: 0 }}>
            <div>
              <div className="setting-name">⚡ 内置网关中心（CC Switch 融合版）</div>
              <div className="setting-desc">
                支持直连 / 路由 / 聚合、CC Switch 一键导入、DeepSeek 实时余额、模型拉取与实时路由日志。
              </div>
            </div>
            <button type="button" className="btn-primary slim" onClick={onOpenGateway}>
              打开网关中心 →
            </button>
          </div>
        </div>
      ) : null}
      <div className="setting-block">
        <div className="setting-name">供应商</div>
        <div className="setting-desc">
          把「调谁」从引擎里拆出来：密钥加密保存在本机 secrets.json，grokbot.json 只存引用。绑定后单聊/群聊/圆桌都会走这里。
        </div>
      </div>
      {notice ? <div className="hint">{notice}</div> : null}
      <div className="setting-row">
        <div>
          <div className="setting-name">已有供应商（{list.length}）</div>
          <div className="setting-desc">测试状态会写回健康记录；连续失败 4 次进入熔断 60 秒。</div>
        </div>
        <button className="btn-ghost" onClick={() => edit()}>
          ＋ 新增
        </button>
      </div>
      {list.length === 0 ? (
        <div className="hint" style={{ marginTop: 0 }}>
          还没有供应商。新增一个 HTTP 供应商，或在旧配置里已有 Claude/Codex/自定义引擎时启动会自动迁移。
        </div>
      ) : (
        <div className="usage-list">
          {list.map((p) => {
            const h = health[p.id];
            const dotCls = !h || h.state === 'unknown' ? '' : h.state === 'healthy' ? 'done' : 'error';
            const confirming = confirmDeleteId === p.id;
            return (
              <div key={p.id} className="usage-list-row">
                <span className="break" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className={`status-dot ${dotCls}`} />
                  <span>
                    {p.name} · {PROVIDER_KIND_LABELS[p.kind] || p.kind}
                    {p.hasKey ? ' · 已存密钥' : ''}
                  </span>
                </span>
                <span className="usage-list-meta">
                  {healthText(p.id)}
                  {p.model ? ` · ${p.model}` : ''}
                </span>
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  <button className="text-btn" onClick={() => test(p)} disabled={testingId === p.id}>
                    {testingId === p.id ? '测试中…' : '测试'}
                  </button>
                  <button className="text-btn" onClick={() => edit(p)}>
                    编辑
                  </button>
                  {confirming ? (
                    <>
                      <button className="text-btn" style={{ color: '#dc2626', fontWeight: 600 }} onClick={() => remove(p)}>
                        确认删除
                      </button>
                      <button className="text-btn" onClick={() => setConfirmDeleteId(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button className="text-btn" onClick={() => setConfirmDeleteId(p.id)}>
                      删除
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {draft ? (
        <div className="setting-block" style={{ marginTop: 12 }}>
          <div className="setting-name">{draft.id ? '编辑供应商' : '新增供应商'}</div>
          <div className="setting-row">
            <div>
              <div className="setting-name">名称</div>
            </div>
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="例如 DeepSeek 官方" />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-name">类型</div>
            </div>
            <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>
              {Object.entries(PROVIDER_KIND_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {showBaseUrl ? (
            <div className="setting-row">
              <div>
                <div className="setting-name">Base URL</div>
                <div className="setting-desc">例如 https://api.deepseek.com/anthropic</div>
              </div>
              <input value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} placeholder="https://…" />
            </div>
          ) : null}
          {showKey ? (
            <div className="setting-row">
              <div>
                <div className="setting-name">API Key</div>
                <div className="setting-desc">{draft.hasKey ? `已保存 ${draft.keyPreview || ''}，留空保持不变` : '只写入加密密钥仓'}</div>
              </div>
              <input
                type="password"
                value={draft.apiKey || ''}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                placeholder={draft.hasKey ? '留空保持不变' : 'sk-…'}
              />
            </div>
          ) : null}
          {showModel ? (
            <div className="setting-row">
              <div>
                <div className="setting-name">模型</div>
              </div>
              <input value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} placeholder="deepseek-flash" />
            </div>
          ) : null}
          {showEngine ? (
            <div className="setting-row">
              <div>
                <div className="setting-name">关联自定义引擎</div>
                <div className="setting-desc">可选；HTTP 类型可复用现有引擎的 systemPrompt/超时等设置</div>
              </div>
              <select value={draft.engineId || ''} onChange={(e) => setDraft({ ...draft, engineId: e.target.value })}>
                <option value="">不关联</option>
                {customEngines
                  .filter((e) => (draft.kind === 'custom-cli' ? e.type === 'cli' : e.type === 'openai-http'))
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
              </select>
            </div>
          ) : null}
          <div className="setting-row">
            <div>
              <div className="setting-name">故障转移</div>
              <div className="setting-desc">同类型供应商按优先级接力；401/402/403 永不切换</div>
            </div>
            <Toggle checked={Boolean(draft.failover)} onChange={(v) => setDraft({ ...draft, failover: v })} />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-name">优先级</div>
              <div className="setting-desc">数字越小越先尝试</div>
            </div>
            <input
              type="number"
              value={draft.priority}
              onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
              style={{ width: 90 }}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-name">启用</div>
            </div>
            <Toggle checked={Boolean(draft.enabled)} onChange={(v) => setDraft({ ...draft, enabled: v })} />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-name">成本倍率</div>
              <div className="setting-desc">账本按此倍率折算费用</div>
            </div>
            <input
              type="number"
              step="0.1"
              value={draft.costMultiplier}
              onChange={(e) => setDraft({ ...draft, costMultiplier: Number(e.target.value) })}
              style={{ width: 90 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn-ghost" onClick={() => setDraft(null)}>
              取消
            </button>
            <button className="btn-primary" onClick={save} disabled={busy}>
              {busy ? '保存中…' : '保存供应商'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function SettingsModal({
  settings,
  engines,
  dataDir,
  initialTab,
  onClose,
  onSave,
  onCustomEnginesChanged,
  onBotsRefresh,
  onEnginesRefresh,
  onOpenDiscovery,
  onOpenTutorial,
  onOpenGateway
}: {
  settings: Settings;
  engines: EngineStatus | null;
  dataDir: string;
  initialTab?: 'general' | 'engine' | 'providers' | 'voice' | 'about';
  onClose: () => void;
  onSave: (patch: Partial<Settings>) => void;
  onCustomEnginesChanged?: (list: CustomEngine[]) => void;
  onBotsRefresh?: () => void;
  onEnginesRefresh?: () => void;
  onOpenDiscovery?: () => void;
  onOpenTutorial?: () => void;
  onOpenGateway?: () => void;
}) {
  useEscClose(onClose);
  const [tab, setTab] = useState<'general' | 'engine' | 'providers' | 'voice' | 'about'>(initialTab || 'general');
  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);
  const [draft, setDraft] = useState<Settings>(JSON.parse(JSON.stringify(settings)));
  const [modelsText, setModelsText] = useState((settings.models || []).join('\n'));
  const [customList, setCustomList] = useState<CustomEngine[]>(settings.customEngines || []);
  const [customDraft, setCustomDraft] = useState<CustomEngine | null>(null);
  const [customTest, setCustomTest] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [customNotice, setCustomNotice] = useState<string | null>(null);
  const [installingClaude, setInstallingClaude] = useState(false);
  const [claudeInstallMsg, setClaudeInstallMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [installingCodex, setInstallingCodex] = useState(false);
  const [codexInstallMsg, setCodexInstallMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [updState, setUpdState] = useState<any>(null);

  useEffect(() => {
    api.update.state().then(setUpdState).catch(() => {});
    const off = api.onEvent((e: any) => {
      if (e && e.type === 'update:state' && e.update) setUpdState(e.update);
    });
    return off;
  }, []);

  const handleInstallCodex = async () => {
    setInstallingCodex(true);
    setCodexInstallMsg(null);
    try {
      const res = await api.engines.installCodex();
      if (res && res.ok) {
        patchCodex({ enabled: true, path: res.path || '' });
        if (onEnginesRefresh) onEnginesRefresh();
        setCodexInstallMsg({
          ok: true,
          text: `✓ Codex CLI 已就绪（${res.version || 'codex'}，路径：${res.path}）`
        });
      } else {
        setCodexInstallMsg({ ok: false, text: (res && res.error) || '安装失败' });
      }
    } catch (err: any) {
      setCodexInstallMsg({ ok: false, text: err?.message || '安装过程异常' });
    } finally {
      setInstallingCodex(false);
    }
  };

  const handleInstallClaude = async () => {
    setInstallingClaude(true);
    setClaudeInstallMsg(null);
    try {
      const res = await api.engines.installClaude();
      if (res && res.ok) {
        patchClaude({ enabled: true, path: res.path || '' });
        if (onEnginesRefresh) onEnginesRefresh();
        setClaudeInstallMsg({
          ok: true,
          text: `✓ 已安装并初始化 ~/.claude/settings.json（${res.version || 'Claude Code'}，路径：${res.path}）。${
            engines?.claude?.ccSwitch?.installed ? '请在 CC Switch 中刷新或重新启用 Claude 代理即可接管。' : ''
          }`
        });
      } else {
        setClaudeInstallMsg({ ok: false, text: (res && res.error) || '安装失败' });
      }
    } catch (err: any) {
      setClaudeInstallMsg({ ok: false, text: err?.message || '安装过程异常' });
    } finally {
      setInstallingClaude(false);
    }
  };

  const patch = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));
  const patchCodex = (p: Partial<Settings['codex']>) => setDraft((d) => ({ ...d, codex: { ...d.codex, ...p } }));
  const patchClaude = (p: Partial<Settings['claude']>) => setDraft((d) => ({ ...d, claude: { ...d.claude, ...p } }));
  const patchAntigravity = (p: Partial<Settings['antigravity']>) =>
    setDraft((d) => ({ ...d, antigravity: { ...d.antigravity, ...p } }));

  const refreshCustomList = async () => {
    const st = await api.settings.get();
    const list = st.customEngines || [];
    setCustomList(list);
    setDraft((d) => ({ ...d, customEngines: list }));
    if (onCustomEnginesChanged) onCustomEnginesChanged(list);
  };

  const blankCustomDraft = (): CustomEngine => ({
    id: '',
    name: '',
    type: 'cli',
    enabled: true,
    description: '',
    command: '',
    argsTemplate: '',
    workdir: '',
    env: {},
    timeoutMs: 0,
    baseUrl: '',
    apiKey: '',
    model: '',
    systemPrompt: '',
    fallbacks: [],
    createdAt: ''
  });

  const openCustomEditor = (e?: CustomEngine) => setCustomDraft(e ? { ...e, fallbacks: e.fallbacks ? [...e.fallbacks] : [] } : blankCustomDraft());

  const saveCustomEngine = async () => {
    if (!customDraft || !customDraft.name.trim()) return;
    const cleanedFallbacks = (customDraft.fallbacks || [])
      .map((f) => ({
        baseUrl: (f.baseUrl || '').trim(),
        apiKey: (f.apiKey || '').trim(),
        model: (f.model || '').trim()
      }))
      .filter((f) => f.baseUrl);
    const payload = { ...customDraft, fallbacks: cleanedFallbacks };
    try {
      if (customDraft.id) await api.engines.updateCustom(customDraft.id, payload);
      else await api.engines.addCustom(payload);
      setCustomDraft(null);
      await refreshCustomList();
    } catch (err) {
      setCustomNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleCustomEngine = async (e: CustomEngine) => {
    try {
      await api.engines.updateCustom(e.id, { enabled: !e.enabled });
      await refreshCustomList();
    } catch (err) {
      setCustomNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const removeCustomEngine = async (e: CustomEngine) => {
    try {
      const res = await api.engines.removeCustom(e.id);
      setConfirmDeleteId(null);
      if (customDraft && customDraft.id === e.id) setCustomDraft(null);
      await refreshCustomList();
      if (onBotsRefresh) onBotsRefresh();
      setCustomNotice(
        res && res.fallbackCount > 0
          ? `已删除「${e.name}」，${res.fallbackCount} 个 Bot 已自动回退到 Claude 引擎。`
          : `已删除「${e.name}」。`
      );
    } catch (err) {
      setCustomNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const testCustomEngine = async (e: CustomEngine) => {
    setCustomTest((m) => ({ ...m, [e.id]: '测试中…' }));
    try {
      const r = await api.engines.testCustom(e);
      setCustomTest((m) => ({ ...m, [e.id]: r && r.ok ? '✓ ' + (r.detail || '可用') : '✗ ' + ((r && r.error) || '失败') }));
    } catch (err) {
      setCustomTest((m) => ({ ...m, [e.id]: '✗ ' + (err instanceof Error ? err.message : String(err)) }));
    }
  };

  const save = () => {
    const models = modelsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    onSave({
      theme: draft.theme,
      notify: draft.notify,
      autoApprove: draft.autoApprove,
      autoDispatch: draft.autoDispatch !== false,
      autoDiscuss: draft.autoDiscuss !== false,
      runInTray: draft.runInTray,
      executionOnThisComputer: draft.executionOnThisComputer,
      engineTimeoutMs: draft.engineTimeoutMs,
      models: models.length ? models : settings.models,
      codex: draft.codex,
      claude: draft.claude,
      voice: draft.voice,
      update: draft.update
    });
  };

  const settingsSideRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings">
        <div className="settings-side settings-side-spring" ref={settingsSideRef}>
          <SpringSlidingRail containerRef={settingsSideRef} activeKey={tab} />
          <div className="settings-title">设置</div>
          <button data-rail-id="general" className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>
            通用
          </button>
          <button data-rail-id="engine" className={tab === 'engine' ? 'active' : ''} onClick={() => setTab('engine')}>
            执行引擎
          </button>
          <button data-rail-id="providers" className={tab === 'providers' ? 'active' : ''} onClick={() => setTab('providers')}>
            供应商
          </button>
          <button data-rail-id="voice" className={tab === 'voice' ? 'active' : ''} onClick={() => setTab('voice')}>
            语音输入
          </button>
          {onOpenGateway ? (
            <button
              onClick={() => {
                onClose();
                onOpenGateway();
              }}
            >
              ⚡ 内置网关中心
            </button>
          ) : null}
          <button data-rail-id="about" className={tab === 'about' ? 'active' : ''} onClick={() => setTab('about')}>
            关于
          </button>
        </div>
        <div className="settings-main">
          <div className="modal-head">
            <h3>
              {tab === 'general'
                ? '通用'
                : tab === 'engine'
                ? '执行引擎'
                : tab === 'providers'
                ? '供应商'
                : tab === 'voice'
                ? '语音输入'
                : '关于'}
            </h3>
            <button className="icon-btn" onClick={onClose}>
              ×
            </button>
          </div>
          <DirectionalStage
            activeKey={tab}
            order={['general', 'engine', 'providers', 'voice', 'about']}
            style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
          >

          {tab === 'general' ? (
            <div className="settings-body">
              <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div>
                  <div className="setting-name">应用外观方案</div>
                  <div className="setting-desc">Bento 极简浅色 · 炭黑极简 · 暖羊皮纸 · Apple iOS 系统配色或跟随系统</div>
                </div>
                <div className="theme-cards-grid">
                  {(
                    [
                      ['bento', 'Bento 浅色', '默认 · bencho 极简', '#fafafa', '#0a0a0a'],
                      ['soot', '炭黑极简', '方案 2 · 暗夜', '#0b0c0e', '#2563eb'],
                      ['ivory', '暖羊皮纸', '方案 3 · 浅色', '#f6f4ef', '#c6613f'],
                      ['ios', 'iOS 浅色', 'Apple 系统', '#f2f2f7', '#007aff'],
                      ['ios-dark', 'iOS 深色', 'Apple 暗黑', '#000000', '#0a84ff'],
                      ['system', '跟随系统', '自适应明暗', 'linear-gradient(135deg,#f6f4ef 50%,#0f0f0f 50%)', '#34c759']
                    ] as const
                  ).map(([id, title, sub, bg, dot]) => {
                    const active =
                      draft.theme === id ||
                      (id === 'soot' && draft.theme === 'dark') ||
                      (id === 'ivory' && draft.theme === 'light');
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`theme-card-opt ${active ? 'active' : ''}`}
                        onClick={() => patch({ theme: id as Settings['theme'] })}
                      >
                        <div className="theme-card-preview" style={{ background: bg }}>
                          <span style={{ background: dot }} />
                        </div>
                        <strong>{title}</strong>
                        <small>{sub}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">任务完成通知</div>
                  <div className="setting-desc">后台跑完时弹系统通知</div>
                </div>
                <Toggle checked={draft.notify} onChange={(v) => patch({ notify: v })} />
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">自动批准本机操作</div>
                  <div className="setting-desc">关闭时，直接发给 Codex 或高风险任务会先询问你</div>
                </div>
                <Toggle checked={draft.autoApprove} onChange={(v) => patch({ autoApprove: v })} />
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">允许主 Bot 自动派活</div>
                  <div className="setting-desc">主 Bot 可将子任务自动派给 Antigravity / Codex，失败时支持自动回退</div>
                </div>
                <Toggle checked={draft.autoDispatch !== false} onChange={(v) => patch({ autoDispatch: v })} />
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">允许 Bot 圆桌讨论</div>
                  <div className="setting-desc">主 Bot 认为值得或输入 /discuss 时，并行征询多方意见后再拍板</div>
                </div>
                <Toggle checked={draft.autoDiscuss !== false} onChange={(v) => patch({ autoDiscuss: v })} />
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">允许在这台电脑上执行</div>
                  <div className="setting-desc">Grok Bot 的「Execution on this computer」等价开关</div>
                </div>
                <Toggle
                  checked={draft.executionOnThisComputer}
                  onChange={(v) => patch({ executionOnThisComputer: v })}
                />
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">关闭窗口时留在托盘</div>
                  <div className="setting-desc">后台例程继续运行</div>
                </div>
                <Toggle checked={!!draft.runInTray} onChange={(v) => patch({ runInTray: v })} />
              </div>
            </div>
          ) : null}

          {tab === 'engine' ? (
            <div className="settings-body">
              <div className="setting-block">
                <div className="setting-head-inline">
                  <div>
                    <div className="setting-name">Claude 主 Bot（Claude Code CLI）</div>
                    <div className="setting-desc">
                      默认交由 CC Switch「Claude」页签统一接管供应商、模型映射与实时流量统计。
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-ghost slim"
                      disabled={installingClaude}
                      onClick={handleInstallClaude}
                    >
                      {installingClaude
                        ? '正在下载安装…'
                        : engines?.claude?.available
                        ? '重装 / 初始化 CLI'
                        : '⬇ 一键下载安装 CLI'}
                    </button>
                    {engines?.claude?.ccSwitch?.installed ? (
                      <button
                        type="button"
                        className="btn-ghost slim"
                        onClick={() => api.app.openCcSwitch?.()}
                      >
                        打开 CC Switch
                      </button>
                    ) : null}
                  </div>
                </div>
                {claudeInstallMsg ? (
                  <div
                    className="hint"
                    style={{
                      marginTop: 8,
                      color: claudeInstallMsg.ok ? '#059669' : '#dc2626',
                      wordBreak: 'break-all'
                    }}
                  >
                    {claudeInstallMsg.text}
                  </div>
                ) : null}

                <label className="field" style={{ marginTop: 10 }}>
                  <span>连接管理方式</span>
                  <select
                    value={draft.claude.mode || 'cc-switch'}
                    onChange={(e) => patchClaude({ mode: e.target.value as 'cc-switch' | 'custom' })}
                  >
                    <option value="cc-switch">由 CC Switch 统一接管（推荐 · 实时走 CC Switch 代理与模型映射）</option>
                    <option value="custom">手动独立配置（覆盖并绕过 CC Switch）</option>
                  </select>
                </label>

                <div className="setting-row">
                  <div>
                    <div className="setting-name">Claude Code 原生直通模式</div>
                    <div className="setting-desc">
                      解禁主 Bot 的 Read / Glob / Grep / Edit / Write / Bash / Task 原生工具，单进程直接干活；
                      流式输出，保留你本机的 CLAUDE.md、outputStyle 与 claude-mem 插件，只追加协作协议。
                      关闭后回到旧的「只思考、写派活书」模式。
                    </div>
                  </div>
                  <Toggle
                    checked={draft.claude.nativeMode !== false}
                    onChange={(v) => patchClaude({ nativeMode: v })}
                  />
                </div>

                {(draft.claude.mode || 'cc-switch') === 'cc-switch' ? (
                  <div className="ccswitch-card">
                    <div className="ccswitch-status-row">
                      <span
                        className={`status-dot ${
                          engines?.claude?.ccSwitch?.proxyListening
                            ? 'done'
                            : engines?.claude?.hasToken
                            ? 'running'
                            : 'error'
                        }`}
                      />
                      <strong>
                        {engines?.claude?.ccSwitch?.proxyListening
                          ? `CC Switch 本地代理实时接管中 (${engines.claude.ccSwitch.proxyAddress})`
                          : engines?.claude?.hasToken
                          ? 'CC Switch 直连配置生效中（启动 CC Switch 后自动切回实时代理监控）'
                          : '未检测到 ~/.claude/settings.json 配置'}
                      </strong>
                    </div>
                    {engines?.claude?.ccSwitch?.routeDesc ? (
                      <div className="ccswitch-meta">
                        当前激活路由与模型：<code>{engines.claude.ccSwitch.routeDesc}</code>
                      </div>
                    ) : null}
                    <div className="ccswitch-tip">
                      管理入口：打开 CC Switch → 顶部选择 <strong>「Claude」</strong>（对应 Claude Code CLI，非 Claude Desktop），即可实时看到主 Bot 的请求日志、Token 消耗，并随时切换 DeepSeek 或其他供应商与模型。
                    </div>
                  </div>
                ) : (
                  <>
                    <label className="field">
                      <span>API Base URL</span>
                      <input value={draft.claude.baseUrl} onChange={(e) => patchClaude({ baseUrl: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>Auth Token</span>
                      <input
                        type="password"
                        value={draft.claude.authToken}
                        onChange={(e) => patchClaude({ authToken: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>模型（可空，默认用端点默认模型）</span>
                      <input
                        value={draft.claude.model}
                        placeholder="例如 deepseek-chat"
                        onChange={(e) => patchClaude({ model: e.target.value })}
                      />
                    </label>
                  </>
                )}
              </div>
              <div className="setting-block">
                <div className="setting-name">Antigravity 执行底层与模型优先级</div>
                <div className="setting-desc">
                  默认走官方命令行 agy.exe 直通（数据独立于 ~/.gemini/antigravity-cli，不依赖且不污染桌面端 Antigravity）；每行一个模型用于配额或超时回退。
                </div>
                <label className="field" style={{ marginTop: 10 }}>
                  <span>运行底层</span>
                  <select
                    value={draft.antigravity?.transport || 'cli'}
                    onChange={(e) => patchAntigravity({ transport: e.target.value as 'cli' | 'desktop' })}
                  >
                    <option value="cli">agy CLI 命令行直通（推荐 · 物理隔离桌面端）</option>
                    <option value="desktop">旧版桌面 Hub 模式（兼容未安装 agy.exe 的电脑）</option>
                  </select>
                </label>
                {(draft.antigravity?.transport || 'cli') === 'cli' ? (
                  <label className="field">
                    <span>agy.exe 路径（留空自动探测 %LOCALAPPDATA%\agy\bin\agy.exe 与 PATH）</span>
                    <input
                      value={draft.antigravity?.cliPath || ''}
                      placeholder="留空自动识别本机 agy.exe"
                      onChange={(e) => patchAntigravity({ cliPath: e.target.value })}
                    />
                  </label>
                ) : null}
                <textarea
                  rows={4}
                  value={modelsText}
                  onChange={(e) => setModelsText(e.target.value)}
                  className="code-box"
                />
                <div className="hint">推荐可用：gemini-4-hydrogen-xhigh、gemini-4-hydrogen-high、gemini-4-neon-xhigh</div>
              </div>
              <div className="setting-row">
                <div>
                  <div className="setting-name">单次执行超时</div>
                  <div className="setting-desc">设为 0 表示不限时（默认），任务将一直运行直至完成或手动停止</div>
                </div>
                <div className="inline">
                  <input
                    type="number"
                    min={0}
                    step={30}
                    value={Math.max(0, Math.round((Number(draft.engineTimeoutMs) || 0) / 1000))}
                    onChange={(e) => {
                      const sec = Math.max(0, Number(e.target.value) || 0);
                      patch({ engineTimeoutMs: sec * 1000 });
                    }}
                  />
                  <span className="hint">{Number(draft.engineTimeoutMs) > 0 ? '秒' : '秒（不限时）'}</span>
                </div>
              </div>
              <div className="setting-block">
                <div className="setting-head-inline">
                  <div>
                    <div className="setting-name">Codex 操控电脑（Codex CLI）</div>
                    <div className="setting-desc">支持代码编辑、测试执行与沙盒终端；新电脑可一键安装 @openai/codex。</div>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost slim"
                    disabled={installingCodex}
                    onClick={handleInstallCodex}
                  >
                    {installingCodex
                      ? '正在下载安装…'
                      : engines?.codex?.available
                      ? '重装 / 验证 CLI'
                      : '⬇ 一键下载安装 CLI'}
                  </button>
                </div>
                {codexInstallMsg ? (
                  <div
                    className="hint"
                    style={{
                      marginTop: 6,
                      color: codexInstallMsg.ok ? '#059669' : '#dc2626',
                      wordBreak: 'break-all'
                    }}
                  >
                    {codexInstallMsg.text}
                  </div>
                ) : null}
                <label className="field">
                  <span>CLI 路径</span>
                  <input value={draft.codex.path} onChange={(e) => patchCodex({ path: e.target.value })} />
                </label>
                <label className="field">
                  <span>沙盒权限</span>
                  <select value={draft.codex.sandbox} onChange={(e) => patchCodex({ sandbox: e.target.value })}>
                    <option value="read-only">只读</option>
                    <option value="workspace-write">工作目录可写</option>
                    <option value="danger-full-access">完全访问（操控电脑）</option>
                  </select>
                </label>
                <label className="field">
                  <span>默认工作目录（可空）</span>
                  <input
                    value={draft.codex.workspace}
                    placeholder="留空则默认当前项目或临时目录"
                    onChange={(e) => patchCodex({ workspace: e.target.value })}
                  />
                </label>
              </div>
              <div className="engine-rows">
                <div className="engine-row">
                  <span className={`status-dot ${engines?.claude?.available ? 'done' : 'error'}`} />
                  <span>Claude CLI</span>
                  <span className="engine-note">
                    {engines?.claude?.available
                      ? engines.claude.mode !== 'custom' && engines.claude.ccSwitch?.proxyListening
                        ? `CC Switch 代理接管 · ${engines.claude.ccSwitch.mappedModel || '已连接'}`
                        : `已安装 · ${engines.claude.hasToken ? '已就绪' : '缺少 Token'}`
                      : '未安装'}
                  </span>
                </div>
                <div className="engine-row">
                  <span className={`status-dot ${engines?.antigravity?.available ? 'done' : 'error'}`} />
                  <span>Antigravity</span>
                  <span className="engine-note">
                    {engines?.antigravity?.available
                      ? engines.antigravity.detail ||
                        (engines.antigravity.mode === 'cli'
                          ? 'agy CLI 就绪'
                          : `已连接 :${engines.antigravity.httpPort}`)
                      : engines?.antigravity?.error || '未连接'}
                  </span>
                </div>
                <div className="engine-row">
                  <span className={`status-dot ${engines?.codex?.available ? 'done' : 'error'}`} />
                  <span>Codex</span>
                  <span className="engine-note">{engines?.codex?.available ? '可用' : '未找到 CLI'}</span>
                </div>
              </div>
              <div className="setting-block">
                <div className="setting-row" style={{ marginBottom: 8 }}>
                  <div>
                    <div className="setting-name">自定义引擎</div>
                    <div className="setting-desc">接入任意本地 CLI 工具或兼容 OpenAI / Anthropic 的 HTTP 接口，作为 Bot 的执行引擎。</div>
                  </div>
                  {onOpenDiscovery ? (
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => {
                        onClose();
                        onOpenDiscovery();
                      }}
                    >
                      🔍 扫描本机 Agent
                    </button>
                  ) : null}
                </div>
                {customNotice ? <div className="hint" style={{ marginBottom: 8, color: '#059669' }}>{customNotice}</div> : null}
                {customList.map((e) => {
                  const av = (engines?.custom || []).find((c) => c.id === e.id);
                  const confirming = confirmDeleteId === e.id;
                  return (
                    <div className="engine-row" key={e.id}>
                      <span className={`status-dot ${e.enabled && av && av.available ? 'done' : 'error'}`} />
                      <span>{e.name}</span>
                      <span className="engine-note">
                        {e.type === 'cli' ? 'CLI' : 'HTTP'}
                        {customTest[e.id] ? ` · ${customTest[e.id]}` : ''}
                      </span>
                      <button type="button" className="btn-ghost" onClick={() => testCustomEngine(e)}>测试</button>
                      <button type="button" className="btn-ghost" onClick={() => openCustomEditor(e)}>编辑</button>
                      <button type="button" className="btn-ghost" onClick={() => toggleCustomEngine(e)}>{e.enabled ? '停用' : '启用'}</button>
                      {confirming ? (
                        <>
                          <button type="button" className="btn-ghost" style={{ color: '#dc2626', fontWeight: 600 }} onClick={() => removeCustomEngine(e)}>确认删除</button>
                          <button type="button" className="btn-ghost" onClick={() => setConfirmDeleteId(null)}>取消</button>
                        </>
                      ) : (
                        <button type="button" className="btn-ghost" onClick={() => setConfirmDeleteId(e.id)}>删除</button>
                      )}
                    </div>
                  );
                })}
                <button type="button" className="btn-ghost" onClick={() => openCustomEditor()}>＋ 新增引擎</button>
              </div>
              {customDraft ? (
                <div className="setting-block">
                  <div className="setting-name">{customDraft.id ? '编辑引擎' : '新增引擎'}</div>
                  <label className="field">
                    <span>名称</span>
                    <input value={customDraft.name} onChange={(e) => setCustomDraft({ ...customDraft, name: e.target.value })} placeholder="比如：本地 DeepSeek" />
                  </label>
                  <label className="field">
                    <span>类型</span>
                    <select value={customDraft.type} onChange={(e) => setCustomDraft({ ...customDraft, type: e.target.value as 'cli' | 'openai-http' })}>
                      <option value="cli">CLI（本地命令）</option>
                      <option value="openai-http">HTTP（OpenAI / Anthropic 兼容）</option>
                    </select>
                  </label>
                  {customDraft.type === 'cli' ? (
                    <>
                      <label className="field">
                        <span>可执行文件路径</span>
                        <input value={customDraft.command || ''} onChange={(e) => setCustomDraft({ ...customDraft, command: e.target.value })} placeholder="D:\tools\my-cli.exe（支持 .exe/.cmd/.bat）" />
                      </label>
                      <label className="field">
                        <span>参数模板（可选）</span>
                        <input value={customDraft.argsTemplate || ''} onChange={(e) => setCustomDraft({ ...customDraft, argsTemplate: e.target.value })} placeholder="留空则把问题作为末尾参数；支持 {{prompt}} {{workdir}}" />
                      </label>
                      <label className="field">
                        <span>默认工作目录</span>
                        <input value={customDraft.workdir || ''} onChange={(e) => setCustomDraft({ ...customDraft, workdir: e.target.value })} placeholder="留空则用临时目录" />
                      </label>
                      <label className="field">
                        <span>超时（秒，0=不限）</span>
                        <input type="number" value={Math.round((customDraft.timeoutMs || 0) / 1000)} onChange={(e) => setCustomDraft({ ...customDraft, timeoutMs: Math.max(0, Number(e.target.value)) * 1000 })} />
                      </label>
                    </>
                  ) : (
                    <>
                      <label className="field">
                        <span>Base URL</span>
                        <input value={customDraft.baseUrl || ''} onChange={(e) => setCustomDraft({ ...customDraft, baseUrl: e.target.value })} placeholder="https://api.deepseek.com/v1" />
                      </label>
                      <label className="field">
                        <span>API Key</span>
                        <input value={customDraft.apiKey || ''} onChange={(e) => setCustomDraft({ ...customDraft, apiKey: e.target.value })} type="password" />
                      </label>
                      <label className="field">
                        <span>模型</span>
                        <input value={customDraft.model || ''} onChange={(e) => setCustomDraft({ ...customDraft, model: e.target.value })} placeholder="deepseek-chat" />
                      </label>
                      <label className="field">
                        <span>系统提示词（可选）</span>
                        <textarea value={customDraft.systemPrompt || ''} onChange={(e) => setCustomDraft({ ...customDraft, systemPrompt: e.target.value })} rows={2} />
                      </label>
                      <div className="setting-block" style={{ marginTop: 8, padding: '10px 12px' }}>
                        <div className="setting-name" style={{ fontSize: 12.5 }}>备用节点 / Failover（可选）</div>
                        <div className="setting-desc" style={{ marginBottom: 8 }}>
                          主节点遇到 429 限流、5xx 或超时时自动切换；402 余额不足或 401 鉴权失败不会切换。
                        </div>
                        <label className="field">
                          <span>备用 Base URL</span>
                          <input
                            value={customDraft.fallbacks?.[0]?.baseUrl || ''}
                            onChange={(e) => {
                              const cur = customDraft.fallbacks?.[0] || { baseUrl: '', apiKey: '', model: '' };
                              setCustomDraft({ ...customDraft, fallbacks: [{ ...cur, baseUrl: e.target.value }] });
                            }}
                            placeholder="https://backup-api.example.com/v1"
                          />
                        </label>
                        <label className="field">
                          <span>备用 API Key</span>
                          <input
                            type="password"
                            value={customDraft.fallbacks?.[0]?.apiKey || ''}
                            onChange={(e) => {
                              const cur = customDraft.fallbacks?.[0] || { baseUrl: '', apiKey: '', model: '' };
                              setCustomDraft({ ...customDraft, fallbacks: [{ ...cur, apiKey: e.target.value }] });
                            }}
                            placeholder="留空则沿用主 Key"
                          />
                        </label>
                        <label className="field">
                          <span>备用模型</span>
                          <input
                            value={customDraft.fallbacks?.[0]?.model || ''}
                            onChange={(e) => {
                              const cur = customDraft.fallbacks?.[0] || { baseUrl: '', apiKey: '', model: '' };
                              setCustomDraft({ ...customDraft, fallbacks: [{ ...cur, model: e.target.value }] });
                            }}
                            placeholder="留空则沿用主模型"
                          />
                        </label>
                      </div>
                    </>
                  )}
                  <label className="field">
                    <span>描述（可选）</span>
                    <input value={customDraft.description || ''} onChange={(e) => setCustomDraft({ ...customDraft, description: e.target.value })} />
                  </label>
                  <div className="modal-foot">
                    <button className="btn-ghost" onClick={() => setCustomDraft(null)}>取消</button>
                    <button className="btn-primary" onClick={saveCustomEngine} disabled={!customDraft.name.trim()}>保存引擎</button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === 'providers' ? (
            <ProvidersSettings
              customEngines={customList}
              onOpenGateway={
                onOpenGateway
                  ? () => {
                      onClose();
                      onOpenGateway();
                    }
                  : undefined
              }
            />
          ) : null}

          {tab === 'voice' ? (
            <VoiceSettingsTab
              value={
                draft.voice || {
                  enabled: true,
                  engine: 'faster-whisper',
                  pythonPath: '',
                  model: 'small',
                  language: 'zh',
                  device: 'auto',
                  hotkey: 'Alt+V',
                  initialPrompt:
                    '以下是普通话与英文技术词汇混合的语音，包含：GrokBot, Claude, Codex, Antigravity, DeepSeek, Ollama, GitHub, API, JSON, TypeScript, React, Electron, CSS, HTML, Token, 402。'
                }
              }
              onChange={(nextVoice) => patch({ voice: nextVoice })}
            />
          ) : null}

          {tab === 'about' ? (
            <div className="settings-body">
              <div className="setting-block">
                <div className="setting-head-inline">
                  <div>
                    <div className="setting-name">GrokBot Local {api?.version || '1.7.0'}</div>
                    <div className="setting-desc">
                      本地多 Bot 协作桌面工作台：支持单聊专精、拉群接力、圆桌讨论、内置 CC Switch 网关与在线自动更新。
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-ghost slim"
                      disabled={updState?.phase === 'checking' || updState?.phase === 'downloading'}
                      onClick={() => api.update.check({ feedUrl: draft.update?.feedUrl || '' })}
                    >
                      {updState?.phase === 'checking' ? '检查中…' : '🔄 检查更新'}
                    </button>
                  </div>
                </div>
                <label className="setting-row" style={{ marginTop: 10 }}>
                  <div>
                    <div className="setting-name">启动时自动检查更新</div>
                    <div className="setting-desc">配置更新源后，每次打开软件静默检测新版本并弹窗提醒一键升级。</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.update?.autoCheck !== false}
                    onChange={(e) => patch({ update: { ...(draft.update || {}), autoCheck: e.target.checked } })}
                  />
                </label>
                <label className="field" style={{ marginTop: 8 }}>
                  <span>更新服务器 / OSS 地址（放 version.json 或 latest.yml 的目录 URL）</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      style={{ flex: 1 }}
                      value={draft.update?.feedUrl || ''}
                      placeholder="例如 http://192.168.1.8:15780 或 https://你的域名/releases"
                      onChange={(e) => patch({ update: { ...(draft.update || {}), feedUrl: e.target.value } })}
                    />
                    <button
                      type="button"
                      className="btn-ghost slim"
                      onClick={() => patch({ update: { ...(draft.update || {}), feedUrl: 'http://127.0.0.1:15780' } })}
                    >
                      本机测试源
                    </button>
                  </div>
                </label>
                {updState && updState.phase !== 'idle' ? (
                  <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 8, background: 'var(--bg-soft, #f4f4f2)', fontSize: 12 }}>
                    {updState.phase === 'up-to-date' ? (
                      <span style={{ color: '#059669' }}>✓ 当前已是最新版本（v{updState.currentVersion}）</span>
                    ) : updState.phase === 'available' ? (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div>
                          <strong>发现新版本 v{updState.latestVersion}</strong>
                          <div className="hint">{updState.releaseNotes}</div>
                        </div>
                        <button type="button" className="btn-primary slim" onClick={() => api.update.download()}>
                          ⬇ 立即下载更新
                        </button>
                      </div>
                    ) : updState.phase === 'downloading' ? (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span>正在下载更新包 v{updState.latestVersion}… {updState.percent || 0}%</span>
                        <button type="button" className="btn-ghost slim" onClick={() => api.update.cancel()}>
                          取消
                        </button>
                      </div>
                    ) : updState.phase === 'downloaded' ? (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ color: '#059669' }}>✓ v{updState.latestVersion} 已下载并完成 SHA-512 校验</span>
                        <button type="button" className="btn-primary slim" onClick={() => api.update.install()}>
                          🚀 立即重启并覆盖更新
                        </button>
                      </div>
                    ) : updState.phase === 'error' ? (
                      <span style={{ color: '#dc2626' }}>{updState.error}</span>
                    ) : (
                      <span>正在检查更新…</span>
                    )}
                  </div>
                ) : null}
              </div>
              {onOpenTutorial ? (
                <div className="setting-row">
                  <div>
                    <div className="setting-name">新手上手教程</div>
                    <div className="setting-desc">重新查看 4 步交互式使用指南（首次打开自动显示，后续可随时在此重看）。</div>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => {
                      onClose();
                      onOpenTutorial();
                    }}
                  >
                    查看教程
                  </button>
                </div>
              ) : null}
              <div className="setting-row">
                <div>
                  <div className="setting-name">数据目录</div>
                  <div className="setting-desc break">{dataDir}</div>
                </div>
                <button className="btn-ghost" onClick={() => api.app.openDataDir()}>
                  打开
                </button>
              </div>
              <div className="hint">所有 Bot、记忆、例程和运行记录都保存在本机，不上传云端。</div>
            </div>
          ) : null}
          </DirectionalStage>

          <div className="modal-foot">
            {tab === 'providers' ? (
              <button className="btn-primary" onClick={onClose}>
                完成
              </button>
            ) : (
              <>
                <button className="btn-ghost" onClick={onClose}>
                  取消
                </button>
                <button className="btn-primary" onClick={save}>
                  保存
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, CustomEngine, EngineStatus, GitRepoStatus, LedgerSummary, MemoryItem, PlanetPresetId, PromptPreset, ProviderHealth, ProviderPublic, Routine, Task, UsageSummary } from '../types';
import { BlobAvatar, BLOB_COLORS } from './BlobAvatar';
import { Markdown } from './Markdown';
import { api } from '../api';
import { defaultPlanetForBot, PLANET_PRESETS } from '../utils/agentPresets';
import { DetailsModelSection, ModelUpdatePayload } from './ModelPicker';
import {
  AnimatedNumber,
  BentoSkeleton,
  LoadingButton,
  SmoothCollapse,
  SpringTabs,
  SwipeDismissItem,
  triggerErrorShake,
  useSmoothWheelScroll
} from './NotionMotion';
import { emitToast } from './BentoOverlayHost';

function fmt(iso?: string | null) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  } catch (e) {
    return '—';
  }
}

function fmtDur(ms?: number) {
  if (!ms || ms < 100) return '';
  return ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

const STATUS_TEXT: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  needs_approval: '待批准',
  done: '完成',
  error: '失败',
  cancelled: '已取消'
};

export function DetailsPanel({
  bot,
  allBots = [],
  customEngines = [],
  activeThreadId,
  routines,
  tasks,
  onClose,
  onUpdate,
  onUpdateBot,
  onSelectBot,
  onOpenSettings,
  onUpdateModel,
  onApplyPreset,
  onResetSession,
  onNewRoutine,
  onEditRoutine,
  onRunRoutine,
  onDeleteRoutine,
  onToggleRoutine
}: {
  bot: Bot;
  allBots?: Bot[];
  customEngines?: CustomEngine[];
  activeThreadId?: string;
  routines: Routine[];
  tasks: Task[];
  onClose: () => void;
  onUpdate: (patch: Partial<Bot>) => void;
  onUpdateBot?: (botId: string, patch: Partial<Bot>) => void;
  onSelectBot?: (botId: string) => void;
  onOpenSettings?: () => void;
  onUpdateModel?: (payload: ModelUpdatePayload) => Promise<void> | void;
  onApplyPreset?: (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'group' | 'thread';
    mode: 'default' | 'speed' | 'balanced' | 'deep';
  }) => Promise<void> | void;
  onResetSession: () => Promise<void>;
  onNewRoutine: () => void;
  onEditRoutine: (r: Routine) => void;
  onRunRoutine: (r: Routine) => void;
  onDeleteRoutine: (r: Routine) => void;
  onToggleRoutine: (r: Routine, enabled: boolean) => void;
}) {
  const [name, setName] = useState(bot.name);
  const [role, setRole] = useState(bot.role);
  const [memCat, setMemCat] = useState<'all' | 'rule' | 'fact' | 'log'>('all');
  const [memScope, setMemScope] = useState<'all' | 'global' | 'project'>('all');
  const [newMemCat, setNewMemCat] = useState<'rule' | 'fact' | 'log'>('rule');
  const [newMemScope, setNewMemScope] = useState<'global' | 'project'>('global');
  const [newMemText, setNewMemText] = useState('');
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editingMemText, setEditingMemText] = useState('');
  const [editingMemCat, setEditingMemCat] = useState<'rule' | 'fact' | 'log'>('rule');
  const [editingMemScope, setEditingMemScope] = useState<'global' | 'project'>('global');
  const [showAppearance, setShowAppearance] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [expandedRoutineId, setExpandedRoutineId] = useState<string | null>(null);
  const [presets, setPresets] = useState<PromptPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [mcps, setMcps] = useState<{ id: string; name: string; description: string; enabledClaude: boolean; enabledCodex: boolean }[]>([]);
  const [ccAvailable, setCcAvailable] = useState(false);
  const [showMcps, setShowMcps] = useState(false);
  const [providers, setProviders] = useState<ProviderPublic[]>([]);
  const [providerHealth, setProviderHealth] = useState<Record<string, ProviderHealth>>({});
  const [scrolled, setScrolled] = useState(false);
  const panelBodyRef = useRef<HTMLDivElement | null>(null);
  const memListRef = useRef<HTMLDivElement | null>(null);
  const memInputRef = useRef<HTMLInputElement | null>(null);

  useSmoothWheelScroll(panelBodyRef, true);
  useSmoothWheelScroll(memListRef, true);

  useEffect(() => {
    setName(bot.name);
    setRole(bot.role);
  }, [bot.id, bot.name, bot.role]);

  useEffect(() => {
    let alive = true;
    api.prompts.listAll().then((res: { presets: PromptPreset[]; mcps: { id: string; name: string; description: string; enabledClaude: boolean; enabledCodex: boolean }[]; ccAvailable: boolean }) => {
      if (!alive || !res) return;
      setPresets(res.presets || []);
      setMcps(res.mcps || []);
      setCcAvailable(Boolean(res.ccAvailable));
      if (res.presets?.length && !selectedPresetId) {
        setSelectedPresetId(res.presets[0].id);
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    const refreshProviders = () => {
      Promise.all([api.providers.list(), api.providers.health()])
        .then(([list, health]) => {
          if (!alive) return;
          setProviders(Array.isArray(list) ? list : []);
          setProviderHealth(health && typeof health === 'object' ? health : {});
        })
        .catch(() => {});
    };
    refreshProviders();
    window.addEventListener('grokbot:providers-changed', refreshProviders);
    return () => {
      alive = false;
      window.removeEventListener('grokbot:providers-changed', refreshProviders);
    };
  }, []);

  const currentTid = activeThreadId || bot.activeThreadId || bot.id;
  const normScopePath = (p?: string | null) =>
    String(p || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const isItemActiveForContext = (item: MemoryItem) => {
    if ((item.scope || 'global') !== 'project') return true;
    const itemDir = normScopePath(item.workdir);
    const botDir = normScopePath(bot.workdir);
    if (itemDir && botDir) return itemDir === botDir;
    if (item.threadId && currentTid) return item.threadId === currentTid;
    return !itemDir && !item.threadId;
  };

  const memoryItems: MemoryItem[] = Array.isArray(bot.memoryItems) ? bot.memoryItems : [];
  const activeScopedCount = memoryItems.filter((m) => isItemActiveForContext(m)).length;
  const filteredMem = memoryItems.filter((m) => {
    if (memCat !== 'all' && m.category !== memCat) return false;
    const scope = m.scope || 'global';
    if (memScope === 'global') return scope === 'global';
    if (memScope === 'project') return scope === 'project' && isItemActiveForContext(m);
    return true;
  });

  const addMem = async () => {
    if (!newMemText.trim()) {
      triggerErrorShake(memInputRef.current);
      memInputRef.current?.focus();
      return;
    }
    try {
      const updated = await api.memory.add(bot.id, newMemCat, newMemText.trim(), {
        scope: newMemScope,
        workdir: newMemScope === 'project' ? bot.workdir || null : null,
        threadId: newMemScope === 'project' ? currentTid : null
      });
      onUpdate({ memory: updated.memory, memoryItems: updated.memoryItems });
      setNewMemText('');
      flash(newMemScope === 'project' ? '已写入当前项目记忆 ✓' : '已写入全局记忆 ✓');
    } catch (e: any) {
      flash(e?.message || '写入记忆失败');
    }
  };

  const removeMem = async (itemId: string) => {
    try {
      const updated = await api.memory.remove(bot.id, itemId);
      onUpdate({ memory: updated.memory, memoryItems: updated.memoryItems });
      if (editingMemId === itemId) setEditingMemId(null);
      flash('已移除记忆');
    } catch (e: any) {
      flash(e?.message || '移除记忆失败');
    }
  };

  const saveEditMem = async (itemId: string) => {
    const clean = editingMemText.trim();
    if (!clean) return;
    try {
      const updated = await api.memory.update(bot.id, itemId, {
        category: editingMemCat,
        text: clean,
        scope: editingMemScope,
        workdir: editingMemScope === 'project' ? bot.workdir || null : null,
        threadId: editingMemScope === 'project' ? currentTid : null
      });
      onUpdate({ memory: updated.memory, memoryItems: updated.memoryItems });
      setEditingMemId(null);
      flash('记忆已更新 ✓');
    } catch (e: any) {
      flash(e?.message || '更新记忆失败');
    }
  };

  const flash = (label: string) => {
    setSavedNotice(label);
    emitToast(label.replace(/\s*✓$/, ''), /失败|异常/.test(label) ? 'error' : 'ok');
    setTimeout(() => setSavedNotice((c) => (c === label ? null : c)), 1800);
  };

  const resumeTask = async (taskId: string) => {
    try {
      await api.tasks.resume(taskId);
      flash('已重新确认');
    } catch (e: any) {
      flash(e?.message || '该任务已失效，无法恢复');
    }
  };

  const cancelRecoveryTask = async (taskId: string) => {
    try {
      await api.tasks.cancel(taskId);
      flash('已取消');
    } catch (e: any) {
      flash(e?.message || '取消失败');
    }
  };

  const dirty = name !== bot.name || role !== bot.role;
  const isAntigravity = bot.engine === 'antigravity';
  const providerKinds = isAntigravity
    ? []
    : ['claude', 'codex', 'openai-http', 'anthropic-http', 'custom-cli'];
  const providerOptions = providers.filter((p) => providerKinds.includes(p.kind));
  const currentProvider = providerOptions.find((p) => p.id === bot.providerId) || null;
  const currentHealth = currentProvider ? providerHealth[currentProvider.id] : null;
  const healthLabel =
    !currentHealth || currentHealth.state === 'unknown'
      ? '未检测'
      : currentHealth.state === 'healthy'
      ? '正常'
      : currentHealth.state === 'open'
      ? '已熔断'
      : '降级';
  const hasSession = Boolean(bot.claudeSessionId || bot.conversationId);
  const recoveryTasks = tasks.filter(
    (t) =>
      (t.approval && ['pending', 'interrupted', 'invalid'].includes(t.approval.state)) ||
      (t.resumable && (t.status === 'error' || t.status === 'needs_approval'))
  );

  return (
    <aside className="panel">
      <div className={`panel-head ${scrolled ? 'is-scrolled' : ''}`}>
        <span>详情</span>
        <div className="panel-head-actions">
          {savedNotice ? <span className="bento-pill emerald">{savedNotice}</span> : null}
          <span className="bento-pill outline">v{api?.version || '3.0.0'}</span>
          <button className="icon-btn" onClick={onClose} title="关闭详情面板">
            ×
          </button>
        </div>
      </div>
      <div
        ref={panelBodyRef}
        className="panel-body bento-panel-body"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
      >
        <div className="bento-drawer-card bento-dots-bg">
          <div className="bot-hero" style={{ padding: 0, border: 'none', marginBottom: 0 }}>
            <button
              type="button"
              className="avatar-edit-btn"
              title="点击更换颜色与造型"
              onClick={() => setShowAppearance((v) => !v)}
            >
              <BlobAvatar color={bot.color} variant={bot.blob} size={56} />
            </button>
            <div className="hero-fields">
              <input className="hero-name" value={name} onChange={(e) => setName(e.target.value)} />
              <input className="hero-role" value={role} onChange={(e) => setRole(e.target.value)} />
            </div>
          </div>

          <SmoothCollapse open={showAppearance}>
            <div className="appearance-drawer" style={{ marginTop: 10 }}>
              <div className="swatches">
                {BLOB_COLORS.map((c) => (
                  <button
                    key={c}
                    className={`swatch ${c === bot.color ? 'active' : ''}`}
                    style={{ background: c }}
                    onClick={() => {
                      onUpdate({ color: c });
                      flash('已更新外观 ✓');
                    }}
                  />
                ))}
              </div>
              <div className="variants" style={{ marginTop: 8 }}>
                {[0, 1, 2, 3].map((v) => (
                  <button
                    key={v}
                    className={`variant ${v === bot.blob ? 'active' : ''}`}
                    onClick={() => {
                      onUpdate({ blob: v });
                      flash('已更新外观 ✓');
                    }}
                  >
                    <BlobAvatar color={bot.color} variant={v} size={32} />
                  </button>
                ))}
              </div>
              {bot.kind !== 'group' ? (
                <div style={{ marginTop: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>3D 星盘星球样式</span>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={defaultPlanetForBot(bot).ring}
                        onChange={(e) => {
                          onUpdate({ planetRing: e.target.checked });
                          flash('已更新光环 ✓');
                        }}
                      />
                      <span>光环</span>
                    </label>
                  </div>
                  <div className="planet-preset-grid compact">
                    {PLANET_PRESETS.map((pl) => {
                      const curPreset = defaultPlanetForBot(bot).preset;
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          className={`planet-preset-chip ${curPreset === pl.id ? 'active' : ''}`}
                          onClick={() => {
                            onUpdate({ planetPreset: pl.id as PlanetPresetId, planetRing: pl.defaultRing });
                            flash(`已切换为「${pl.label}」✓`);
                          }}
                        >
                          <span className="planet-dot" style={{ background: pl.atmoColor }} />
                          <strong>{pl.label}</strong>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          </SmoothCollapse>

          {dirty ? (
            <button
              className="btn-primary slim"
              style={{ marginTop: 10, width: '100%' }}
              onClick={() => {
                onUpdate({ name: name.trim() || bot.name, role: role.trim() });
                flash('资料已保存 ✓');
              }}
            >
              保存资料修改
            </button>
          ) : null}
        </div>

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">
              <span>会话上下文</span>
              <span className={`bento-pill ${hasSession ? 'emerald' : 'outline'}`}>
                {hasSession ? '多轮续聊' : '全新'}
              </span>
            </span>
            <button
              className="bento-pill outline"
              style={{ cursor: 'pointer' }}
              onClick={async () => {
                await onResetSession();
                flash('会话上下文已重置 ✓');
              }}
            >
              重置上下文
            </button>
          </div>
          <div className="bento-card-sub">
            {hasSession ? '已绑定连续单会话，可随时安全重置上下文。' : '当前为纯净空白会话，'}重置不会删除左侧聊天记录。
          </div>
        </div>

        {onUpdateModel ? (
          <DetailsModelSection
            bot={bot}
            activeThread={(bot.threads || []).find((t) => t.id === currentTid) || null}
            allBots={allBots}
            customEngines={customEngines}
            onUpdateModel={onUpdateModel}
            onApplyPreset={onApplyPreset}
            onFlash={flash}
          />
        ) : null}

        {bot.kind === 'group' ? (
          <div className="bento-drawer-card">
            <div className="bento-card-head">
              <span className="bento-card-title">群成员 API / 供应商</span>
              {onOpenSettings ? (
                <button
                  type="button"
                  className="bento-pill outline"
                  style={{ cursor: 'pointer' }}
                  onClick={onOpenSettings}
                >
                  打开设置
                </button>
              ) : null}
            </div>
            <div className="bento-card-sub" style={{ marginBottom: 8 }}>
              群聊本身不占独立 API；报错与计费均归属实际发言成员。
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {((bot.memberIds || [])
                .map((id) => allBots.find((b) => b.id === id && b.kind !== 'group'))
                .filter(Boolean) as Bot[]
              ).map((member) => {
                const isHost = member.id === bot.hostBotId;
                const isMemberAg = member.engine === 'antigravity';
                const customEng =
                  member.engine && member.engine.startsWith('custom:')
                    ? customEngines.find((c) => `custom:${c.id}` === member.engine) || null
                    : null;
                const mOptions = isMemberAg
                  ? []
                  : providers.filter((p) => ['claude', 'codex', 'openai-http', 'anthropic-http', 'custom-cli'].includes(p.kind));
                const mProvider = mOptions.find((p) => p.id === member.providerId) || null;
                const mHealth = mProvider ? providerHealth[mProvider.id] : null;
                const mHealthLabel =
                  !mHealth || mHealth.state === 'unknown'
                    ? '未检测'
                    : mHealth.state === 'healthy'
                    ? '正常'
                    : mHealth.state === 'open'
                    ? '已熔断'
                    : '降级';
                const mEndpoint = mProvider
                  ? mProvider.baseUrl || '继承本机配置'
                  : customEng
                  ? `自定义引擎 · ${customEng.baseUrl || customEng.command || customEng.type}`
                  : member.engine === 'claude'
                  ? '跟随 CC Switch / 网关'
                  : member.engine === 'codex'
                  ? 'Codex CLI 本机配置'
                  : 'agy CLI 直通';
                return (
                  <div
                    key={member.id}
                    style={{
                      padding: '8px 9px',
                      borderRadius: 10,
                      border: '1px solid var(--line)',
                      background: 'var(--bg-soft)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <BlobAvatar color={member.color} variant={member.blob} size={20} />
                        <strong style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {member.name}
                        </strong>
                        {isHost ? <span className="bento-pill emerald">主持</span> : null}
                        {mProvider ? (
                          <span className="bento-pill blue">{mHealthLabel}</span>
                        ) : null}
                      </div>
                      {onSelectBot ? (
                        <button
                          type="button"
                          className="bento-pill outline"
                          style={{ cursor: 'pointer', flexShrink: 0 }}
                          onClick={() => onSelectBot(member.id)}
                          title={`打开「${member.name}」窗口`}
                        >
                          管理 →
                        </button>
                      ) : null}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--muted)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}
                      title={mEndpoint}
                    >
                      {mEndpoint}
                    </div>
                    {!isMemberAg && onUpdateBot ? (
                      <select
                        style={{ width: '100%', padding: '4px 8px', fontSize: 11.5 }}
                        value={member.providerId || ''}
                        onChange={(e) => {
                          const value = e.target.value || null;
                          onUpdateBot(member.id, { providerId: value });
                          flash(value ? `已为「${member.name}」绑定供应商 ✓` : `「${member.name}」已恢复跟随默认 ✓`);
                        }}
                      >
                        <option value="">跟随成员默认 / 网关激活配置</option>
                        {mOptions.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} · {p.kind}
                            {p.hasKey ? '' : '（无密钥）'}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : !isAntigravity ? (
          <div className="bento-drawer-card">
            <div className="bento-card-head">
              <span className="bento-card-title">独立 API / 供应商</span>
              <span className={`bento-pill ${currentProvider ? 'blue' : 'outline'}`}>
                {currentProvider ? `独立 · ${healthLabel}` : '跟随网关默认'}
              </span>
            </div>
            <select
              style={{ width: '100%', padding: '6px 10px', fontSize: 12 }}
              value={bot.providerId || ''}
              onChange={(e) => {
                const value = e.target.value || null;
                onUpdate({ providerId: value });
                flash(value ? '已为该 Bot 单独绑定 API ✓' : '已切换为跟随全局 / 网关默认 ✓');
              }}
            >
              <option value="">跟随全局统一 / 网关激活配置</option>
              {providerOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.kind}
                  {p.hasKey ? '' : '（无密钥）'}
                </option>
              ))}
            </select>
            <div className="bento-card-sub" style={{ marginTop: 6 }}>
              {currentProvider
                ? `${currentProvider.baseUrl || '继承本机配置'}${currentProvider.model ? ' · ' + currentProvider.model : ''}${
                    currentHealth && currentHealth.lastError ? ' · 最近错误：' + currentHealth.lastError : ''
                  }`
                : '支持按 Bot 单独路由或跟随 CC Switch 网关激活配置。'}
            </div>
          </div>
        ) : isAntigravity ? (
          <div className="bento-drawer-card">
            <div className="bento-card-head">
              <span className="bento-card-title">执行协议</span>
              <span className="bento-pill outline">agy CLI 直通</span>
            </div>
            <div className="bento-card-sub">
              Antigravity 走独立 ~/.gemini/antigravity-cli 数据通道，与桌面端彻底隔离，支持按对话与按项目切换模型。
            </div>
          </div>
        ) : null}

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">人设与 MCP 能力</span>
            {ccAvailable && mcps.length > 0 ? (
              <button className="bento-pill outline" style={{ cursor: 'pointer' }} onClick={() => setShowMcps((v) => !v)}>
                {showMcps ? '收起 MCP' : `MCP · ${mcps.length}`}
              </button>
            ) : null}
          </div>
          {presets.length > 0 ? (
            <div className="preset-row" style={{ marginTop: 0 }}>
              <select
                value={selectedPresetId}
                onChange={(e) => setSelectedPresetId(e.target.value)}
                className="preset-select"
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.source === 'cc-switch' ? `[CC Switch] ${p.name}` : p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-ghost slim"
                onClick={async () => {
                  const chosen = presets.find((p) => p.id === selectedPresetId);
                  if (!chosen) return;
                  try {
                    const updated = await api.memory.add(bot.id, 'rule', `【人设 · ${chosen.name}】${chosen.content}`);
                    onUpdate({ memory: updated.memory, memoryItems: updated.memoryItems });
                    flash(`已应用预设「${chosen.name}」✓`);
                  } catch (e: any) {
                    flash(e?.message || '应用预设失败');
                  }
                }}
              >
                应用
              </button>
            </div>
          ) : (
            <div className="bento-card-sub">暂无可用预设</div>
          )}
          {(() => {
            const chosen = presets.find((p) => p.id === selectedPresetId);
            return chosen?.description ? (
              <div className="bento-card-sub" style={{ marginTop: 6 }}>{chosen.description}</div>
            ) : null;
          })()}
          <SmoothCollapse open={showMcps && mcps.length > 0}>
            <div className="mcp-preview-list" style={{ marginTop: 8 }}>
              {mcps.map((m) => (
                <div key={m.id} className="mcp-preview-item">
                  <strong>{m.name}</strong>
                  <span>
                    {[m.enabledClaude ? 'Claude' : '', m.enabledCodex ? 'Codex' : ''].filter(Boolean).join(' · ') || '未启用'}
                  </span>
                </div>
              ))}
            </div>
          </SmoothCollapse>
        </div>

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">
              <span>{bot.kind === 'group' ? '群分层记忆' : '分层记忆'}</span>
              <span className="bento-pill soft">{activeScopedCount}/{memoryItems.length}</span>
            </span>
            <div className="mem-scope-pills" role="group" aria-label="记忆作用域筛选">
              {(['all', 'global', 'project'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`mem-scope-pill ${memScope === s ? 'active' : ''}`}
                  onClick={() => setMemScope(s)}
                >
                  {s === 'all' ? '全部' : s === 'global' ? '全局' : '本项目'}
                </button>
              ))}
            </div>
          </div>
          <SpringTabs
            value={memCat}
            onChange={setMemCat}
            tabs={[
              { id: 'all', label: '全部' },
              { id: 'rule', label: '规则' },
              { id: 'fact', label: '事实' },
              { id: 'log', label: '日志' }
            ]}
          />
          <div className="mem-add-row">
            <select
              value={newMemScope}
              onChange={(e) => setNewMemScope(e.target.value as 'global' | 'project')}
              className="mem-cat-select mem-scope-select"
              title="选择作用域：全局规则跨项目生效；本项目仅在当前目录/标签页生效"
            >
              <option value="global">全局</option>
              <option value="project">本项目</option>
            </select>
            <select
              value={newMemCat}
              onChange={(e) => setNewMemCat(e.target.value as 'rule' | 'fact' | 'log')}
              className="mem-cat-select"
            >
              <option value="rule">规则</option>
              <option value="fact">事实</option>
              <option value="log">日志</option>
            </select>
            <input
              ref={memInputRef}
              value={newMemText}
              placeholder={newMemScope === 'project' ? '仅限当前项目生效的记忆，回车保存…' : '跨项目通用的全局记忆，回车保存…'}
              onChange={(e) => setNewMemText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addMem();
                }
              }}
            />
            <button type="button" className="text-btn accent" onClick={addMem}>
              +
            </button>
          </div>
          {filteredMem.length === 0 ? (
            <div className="empty-row">
              {memScope === 'project'
                ? '当前项目暂无专属记忆（输入 /remember-project 或在上方选择「本项目」添加）'
                : '暂无该分类记忆（对话中点「存记忆」或输入 /remember 自动写入）'}
            </div>
          ) : (
            <div className="mem-list" ref={memListRef}>
              {filteredMem.map((item) => {
                const scope = item.scope || 'global';
                const activeHere = isItemActiveForContext(item);
                const dirLabel = item.workdir ? item.workdir.split(/[\\/]/).filter(Boolean).pop() : '';
                return (
                <SwipeDismissItem
                  key={item.id}
                  onDismiss={() => removeMem(item.id)}
                  dismissLabel="左滑删除记忆"
                >
                <div
                  className={`mem-item ${!activeHere ? 'is-inactive-scope' : ''}`}
                  title={!activeHere ? `归属其他项目${dirLabel ? `（${dirLabel}）` : ''}，当前对话已隔离不注入` : undefined}
                >
                  {editingMemId === item.id ? (
                    <div className="mem-add-row" style={{ flex: 1 }}>
                      <select
                        value={editingMemScope}
                        onChange={(e) => setEditingMemScope(e.target.value as 'global' | 'project')}
                        className="mem-cat-select mem-scope-select"
                      >
                        <option value="global">全局</option>
                        <option value="project">本项目</option>
                      </select>
                      <select
                        value={editingMemCat}
                        onChange={(e) => setEditingMemCat(e.target.value as 'rule' | 'fact' | 'log')}
                        className="mem-cat-select"
                      >
                        <option value="rule">规则</option>
                        <option value="fact">事实</option>
                        <option value="log">日志</option>
                      </select>
                      <input
                        autoFocus
                        value={editingMemText}
                        onChange={(e) => setEditingMemText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEditingMemId(null);
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            saveEditMem(item.id);
                          }
                        }}
                      />
                      <button type="button" className="text-btn accent" onClick={() => saveEditMem(item.id)}>
                        存
                      </button>
                      <button type="button" className="icon-btn small" onClick={() => setEditingMemId(null)}>
                        ×
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className={`mem-scope-badge scope-${scope}`}>
                        {scope === 'project' ? (dirLabel ? `项目·${dirLabel}` : '本项目') : '全局'}
                      </span>
                      <span className={`mem-tag cat-${item.category}`}>
                        {item.category === 'fact' ? '事实' : item.category === 'log' ? '日志' : '规则'}
                      </span>
                      <span
                        className="mem-text"
                        title="点击编辑此条记忆"
                        style={{ cursor: 'pointer' }}
                        onClick={() => {
                          setEditingMemId(item.id);
                          setEditingMemText(item.text);
                          setEditingMemCat(item.category);
                          setEditingMemScope(scope);
                        }}
                      >
                        {item.text}
                      </span>
                      <button
                        type="button"
                        className="icon-btn small"
                        title="删除此条记忆"
                        onClick={() => removeMem(item.id)}
                      >
                        ×
                      </button>
                    </>
                  )}
                </div>
                </SwipeDismissItem>
                );
              })}
            </div>
          )}
        </div>

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">
              <span>定时例程</span>
              {routines.length > 0 ? <span className="bento-pill soft">{routines.length}</span> : null}
            </span>
            <button className="bento-pill outline" style={{ cursor: 'pointer' }} onClick={onNewRoutine}>
              + 新建
            </button>
          </div>
          {routines.length === 0 ? (
            <div className="bento-card-sub">还没有定时例程，点击「+ 新建」让 Bot 定时自动巡检或汇报。</div>
          ) : (
            <div className="routine-list">
            {routines.map((r) => {
              const runs = Array.isArray(r.lastRuns) ? r.lastRuns : [];
              const expanded = expandedRoutineId === r.id;
              return (
                <SwipeDismissItem
                  key={r.id}
                  onDismiss={() => onDeleteRoutine(r)}
                  dismissLabel="左滑删除例程"
                >
                <div className="routine-card-wrap">
                  <div className="routine-row">
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) => onToggleRoutine(r, e.target.checked)}
                      />
                      <span className="slider" />
                    </label>
                    <div className="routine-main" onClick={() => onEditRoutine(r)}>
                      <div className="routine-name">{r.name}</div>
                      <div className="routine-sub">
                        {r.scheduleLabel || r.schedule}
                        {!r.enabled
                          ? ' · 已暂停'
                          : r.trigger === 'file'
                          ? ' · 文件触发'
                          : ` · 下次 ${fmt(r.nextRunAt)}`}
                      </div>
                    </div>
                    {runs.length > 0 ? (
                      <button
                        className="icon-btn small"
                        title={`查看最近 ${runs.length} 次运行结果`}
                        onClick={() => setExpandedRoutineId(expanded ? null : r.id)}
                      >
                        {expanded ? '▴' : '▾'}
                      </button>
                    ) : null}
                    <button
                      className="icon-btn small"
                      title="立即运行"
                      onClick={() => {
                        onRunRoutine(r);
                        flash('例程已触发 ▶');
                      }}
                    >
                      ▶
                    </button>
                    <button className="icon-btn small" title="删除" onClick={() => onDeleteRoutine(r)}>
                      ×
                    </button>
                  </div>
                  <SmoothCollapse open={expanded && runs.length > 0}>
                    <div className="routine-runs">
                      {runs.map((run, idx) => (
                        <div key={idx} className="routine-run-item">
                          <span className={`status-dot ${run.status}`} />
                          <span className="routine-run-time">{fmt(run.at)}</span>
                          <span className="routine-run-snip">{run.snippet || run.status}</span>
                        </div>
                      ))}
                    </div>
                  </SmoothCollapse>
                </div>
                </SwipeDismissItem>
              );
            })}
            </div>
          )}
        </div>

        {recoveryTasks.length > 0 ? (
          <div className="bento-drawer-card">
            <div className="bento-card-head">
              <span className="bento-card-title">待确认与中断恢复</span>
              <span className="bento-pill amber">{recoveryTasks.length}</span>
            </div>
            {recoveryTasks.slice(0, 8).map((t) => {
              const invalid = Boolean(
                t.destructive ||
                  (t.approval &&
                    (t.approval.state === 'invalid' || t.approval.kind === 'destructive'))
              );
              return (
                <div className="task-row" key={t.id}>
                  <span className={`status-dot ${invalid ? 'error' : 'needs_approval'}`} />
                  <div className="task-main">
                    <div className="task-name">{t.label || (t.type === 'computer' ? '本机操作' : '待确认任务')}</div>
                    <div className="task-sub">
                      {invalid
                        ? '已失效 · 破坏性任务重启禁重放'
                        : t.approval?.state === 'interrupted'
                        ? '上次运行中断 · 可重新确认'
                        : '待确认执行'}
                    </div>
                    <div className="recovery-btns">
                      {!invalid ? (
                        <button
                          className="btn-primary slim"
                          title="重新确认并执行"
                          onClick={() => resumeTask(t.id)}
                        >
                          重新确认
                        </button>
                      ) : null}
                      <button
                        className="btn-ghost slim"
                        onClick={() => cancelRecoveryTask(t.id)}
                      >
                        {invalid ? '清除记录' : '取消'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">最近运行</span>
            {tasks.length > 0 ? <span className="bento-pill soft">{tasks.length}</span> : null}
          </div>
          {tasks.length === 0 ? (
            <div className="bento-card-sub">还没有运行记录</div>
          ) : (
            tasks.slice(0, 8).map((t) => {
              const dur = fmtDur(t.durationMs);
              return (
                <div className="task-row" key={t.id}>
                  <span className={`status-dot ${t.status}`} />
                  <div className="task-main">
                    <div className="task-name">{t.label || (t.type === 'computer' ? '本机操作' : '对话')}</div>
                    <div className="task-sub">
                      {fmt(t.createdAt)} · {STATUS_TEXT[t.status]}
                      {dur ? ` · ${dur}` : ''}
                      {t.model ? ' · ' + t.model : ''}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}

export function LibraryPanel({ tasks, onClose }: { tasks: Task[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useSmoothWheelScroll(bodyRef, true);

  const done = useMemo(() => {
    const base = tasks.filter((t) => t.status === 'done' && t.output);
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (t) =>
        (t.label && t.label.toLowerCase().includes(q)) ||
        (t.output && t.output.toLowerCase().includes(q)) ||
        (t.prompt && t.prompt.toLowerCase().includes(q))
    );
  }, [tasks, query]);

  return (
    <aside className="panel">
      <div className={`panel-head ${scrolled ? 'is-scrolled' : ''}`}>
        <span>资料库与产出</span>
        <div className="panel-head-actions">
          <span className="bento-pill soft">{done.length} 份</span>
          <button className="icon-btn" onClick={onClose} title="关闭面板">
            ×
          </button>
        </div>
      </div>
      <div
        ref={bodyRef}
        className="panel-body bento-panel-body"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
      >
        <div className="bento-drawer-card bento-dots-bg">
          <div className="bento-card-head">
            <span className="bento-card-title">本地工作档案库</span>
            <button className="bento-pill outline" style={{ cursor: 'pointer' }} onClick={() => api.app.openDataDir()}>
              打开目录 ↗
            </button>
          </div>
          <input
            className="panel-search"
            style={{ margin: 0 }}
            value={query}
            placeholder="搜索已完成任务、方案或交付物内容…"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {done.length === 0 ? (
          <div className="bento-drawer-card">
            <div className="bento-card-sub">{query.trim() ? '没有匹配的记录。' : '完成任务后，产出方案与日志将自动沉淀在这里。'}</div>
          </div>
        ) : (
          done.slice(0, 30).map((t) => {
            const expanded = expandedId === t.id;
            const out = t.output || '';
            return (
              <div className="bento-drawer-card" key={t.id}>
                <div className="bento-card-head" style={{ cursor: 'pointer', marginBottom: 6 }} onClick={() => setExpandedId(expanded ? null : t.id)}>
                  <span className="bento-card-title">{t.label || (t.type === 'computer' ? '本机操作' : '对话产出')}</span>
                  <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                    {t.durationMs ? <span className="bento-pill soft">{fmtDur(t.durationMs)}</span> : null}
                    <span className="bento-pill outline">{fmt(t.createdAt)}</span>
                  </div>
                </div>
                {!expanded ? (
                  <div className="bento-card-sub" style={{ cursor: 'pointer' }} onClick={() => setExpandedId(t.id)} title="点击展开全文">
                    {out.slice(0, 180)}
                    {out.length > 180 ? '…' : ''}
                  </div>
                ) : null}
                <SmoothCollapse open={expanded}>
                  <div className="library-full" style={{ marginTop: 4 }}>
                    <Markdown text={out} />
                    <div className="library-actions" style={{ marginTop: 8 }}>
                      <button
                        className="bento-pill outline"
                        style={{ cursor: 'pointer' }}
                        onClick={() => {
                          navigator.clipboard?.writeText(out);
                          setCopiedId(t.id);
                          emitToast('已复制产出全文', 'ok');
                          setTimeout(() => setCopiedId((c) => (c === t.id ? null : c)), 1400);
                        }}
                      >
                        {copiedId === t.id ? '已复制 ✓' : '复制全文'}
                      </button>
                      <button className="bento-pill soft" style={{ cursor: 'pointer' }} onClick={() => setExpandedId(null)}>
                        收起 ▴
                      </button>
                    </div>
                  </div>
                </SmoothCollapse>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

export function ComputerPanel({
  engines,
  tasks,
  workdir,
  globalWorkdir,
  onSetGlobalWorkdir,
  onClose
}: {
  engines: EngineStatus | null;
  tasks: Task[];
  workdir?: string | null;
  globalWorkdir?: string;
  onSetGlobalWorkdir?: (dir: string) => void;
  onClose: () => void;
}) {
  const [shot, setShot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gitStatus, setGitStatus] = useState<GitRepoStatus | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useSmoothWheelScroll(bodyRef, true);
  const activeDir = workdir || globalWorkdir || '';
  const runningTasks = tasks.filter((t) => t.status === 'running' || t.status === 'queued');
  const running = runningTasks[0];

  const refreshGit = async () => {
    try {
      const st = await api.git.status(activeDir);
      setGitStatus(st);
    } catch (e) {}
  };

  useEffect(() => {
    refreshGit();
  }, [activeDir]);

  const grab = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.computer.screenshot();
      setShot(res.dataUrl);
    } catch (e: any) {
      setError(e?.message || '截图失败');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    grab();
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(grab, 30000);
    return () => clearInterval(id);
  }, [autoRefresh]);

  return (
    <aside className="panel">
      <div className={`panel-head ${scrolled ? 'is-scrolled' : ''}`}>
        <span>实时电脑与环境</span>
        <div className="panel-head-actions">
          <button className="bento-pill outline" style={{ cursor: 'pointer' }} onClick={refreshGit}>
            刷新状态
          </button>
          <button className="icon-btn" onClick={onClose} title="关闭面板">
            ×
          </button>
        </div>
      </div>
      <div
        ref={bodyRef}
        className="panel-body bento-panel-body"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
      >
        <div className="bento-drawer-card bento-dots-bg">
          <div className="bento-card-head">
            <span className="bento-card-title">共享工作区 · Git 遥测</span>
            {onSetGlobalWorkdir ? (
              <button
                className="bento-pill outline"
                style={{ cursor: 'pointer' }}
                onClick={async () => {
                  const dir = await api.app.pickDirectory(activeDir);
                  if (dir) onSetGlobalWorkdir(dir);
                }}
              >
                选择目录
              </button>
            ) : null}
          </div>
          <div className="wb-row" style={{ marginTop: 2 }}>
            <span className="wb-path" title={activeDir || '未设置'}>
              {activeDir || '未设置全局项目目录'}
            </span>
          </div>
          {gitStatus?.isRepo ? (
            <div className="wb-git-box" style={{ marginTop: 8 }}>
              <div className="wb-git-head">
                <span className="bento-pill soft">⎇ {gitStatus.branch}</span>
                <span className={`bento-pill ${gitStatus.dirtyCount ? 'amber' : 'emerald'}`}>
                  {gitStatus.dirtyCount ? `${gitStatus.dirtyCount} 个改动文件` : '工作区干净 ✓'}
                </span>
              </div>
              {gitStatus.files && gitStatus.files.length > 0 ? (
                <div className="wb-git-files">
                  {gitStatus.files.slice(0, 6).map((f) => (
                    <div key={f.file} className="wb-git-file">
                      <span className="wb-git-st">{f.status}</span>
                      <code>{f.file}</code>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="bento-card-sub" style={{ marginTop: 6 }}>
              绑定 Git 目录后，Bot 修改文件会自动生成断点并支持一键回滚。
            </div>
          )}
        </div>

        {runningTasks.length > 0 ? (
          <div className="bento-drawer-card">
            <div className="bento-card-head">
              <span className="bento-card-title">
                <span>运行中任务</span>
                <span className="bento-pill emerald">{runningTasks.length}</span>
              </span>
              <button
                className="bento-pill outline"
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  api.tasks.cancelAll().catch(() => {});
                }}
              >
                全部停止
              </button>
            </div>
            {runningTasks.slice(0, 5).map((t) => (
              <div key={t.id} className="task-row">
                <span className="status-dot running" />
                <div className="task-main">
                  <div className="task-name">{t.label || '运行中任务'}</div>
                  <div className="task-sub">{t.prompt.slice(0, 42)}</div>
                </div>
                <button
                  className="icon-btn small"
                  title="停止"
                  onClick={() => {
                    api.tasks.cancel(t.id).catch(() => {});
                  }}
                >
                  ■
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">本地引擎实时探针</span>
          </div>
          <div className="engine-rows" style={{ margin: 0 }}>
            <div className="engine-row">
              <span className={`status-dot ${engines?.claude?.available ? 'done' : 'error'}`} />
              <span>Claude CLI</span>
              <span className="engine-note">
                {engines?.claude?.available
                  ? engines.claude.mode !== 'custom' && engines.claude.ccSwitch?.proxyListening
                    ? `CC Switch :15721 · ${engines.claude.ccSwitch.mappedModel || '已接管'}`
                    : engines.claude.hasToken
                    ? '直连就绪'
                    : '缺少 Token'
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
              <span className="engine-note">
                {engines?.codex?.available ? `操控电脑 · ${engines.codex.sandbox}` : '未找到 CLI'}
              </span>
            </div>
            {(engines?.custom || []).map((c) => (
              <div className="engine-row" key={c.id}>
                <span className={`status-dot ${c.enabled && c.available ? 'done' : 'error'}`} />
                <span>{c.name}</span>
                <span className="engine-note">{c.type === 'cli' ? '自定义 CLI' : '自定义 HTTP'}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">桌面屏幕遥测</span>
            <label className="auto-shot-toggle" style={{ fontSize: 11 }}>
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
              <span>30s 自动</span>
            </label>
          </div>
          <div className="screen-frame">
            {shot ? (
              <img src={shot} alt="本机画面" />
            ) : (
              <div className="screen-placeholder">{busy ? '正在截取画面…' : '暂无画面'}</div>
            )}
          </div>
          {error ? <div className="hint error">{error}</div> : null}
          <div className="panel-actions" style={{ marginTop: 8 }}>
            <LoadingButton className="btn-primary slim" loading={busy} onClick={grab}>
              刷新屏幕画面
            </LoadingButton>
          </div>
        </div>

        <div className="bento-drawer-card">
          <div className="bento-card-head">
            <span className="bento-card-title">{running ? `终端输出 · ${running.label || '任务'}` : '终端日志'}</span>
            {running ? <span className="bento-pill emerald">LIVE</span> : null}
          </div>
          {running ? (
            <div className="live-log" style={{ margin: 0 }}>
              <pre>{(running.live || running.log?.slice(-12).join('\n') || '等待输出…').slice(-2400)}</pre>
            </div>
          ) : (
            <div className="bento-card-sub">Codex 或子任务在本机执行命令时，实时终端流会自动输出到这里。</div>
          )}
        </div>
      </div>
    </aside>
  );
}

function fmtNum(n?: number) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(v);
}

export function UsagePanel({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<UsageSummary | null>(null);
  const [ledger, setLedger] = useState<LedgerSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currency, setCurrency] = useState<'CNY' | 'USD'>('CNY');
  const [hoverDayIdx, setHoverDayIdx] = useState<number | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useSmoothWheelScroll(bodyRef, true);
  const USD_TO_CNY = 7.25;
  const fmtCost = (usd?: number, digits = 3) => {
    const v = Number(usd || 0);
    return currency === 'CNY' ? `¥${(v * USD_TO_CNY).toFixed(digits)}` : `$${v.toFixed(digits)}`;
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, led] = await Promise.all([api.usage.summary(), api.ledger.summary()]);
      setData(res);
      setLedger(led);
    } catch (e: any) {
      setError(e?.message || '读取用量失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <aside className="panel">
      <div className={`panel-head ${scrolled ? 'is-scrolled' : ''}`}>
        <span>用量与成本遥测</span>
        <div className="panel-head-actions">
          <button
            className="bento-pill outline"
            style={{ cursor: 'pointer' }}
            title="切换人民币 / 美元显示（按 1 USD = 7.25 CNY 折算）"
            onClick={() => setCurrency((c) => (c === 'CNY' ? 'USD' : 'CNY'))}
          >
            {currency === 'CNY' ? '¥ CNY' : '$ USD'}
          </button>
          <LoadingButton className="bento-pill soft" loading={loading} style={{ cursor: 'pointer' }} onClick={load}>
            刷新
          </LoadingButton>
          <button className="icon-btn" onClick={onClose} title="关闭面板">
            ×
          </button>
        </div>
      </div>
      <div
        ref={bodyRef}
        className="panel-body bento-panel-body"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
      >
        {error ? <div className="bento-drawer-card"><div className="hint error">{error}</div></div> : null}

        {data ? (
          <>
            <div className="bento-drawer-card bento-dots-bg">
              <div className="bento-card-head">
                <span className="bento-card-title">本机算力与任务分布</span>
                <span className="bento-pill emerald">
                  <AnimatedNumber value={data.local.successRate} decimals={1} suffix="% 成功率" />
                </span>
              </div>
              <div className="bento-kpi-grid-3">
                <div className="bento-kpi-tile">
                  <div className="bento-kpi-label">累计任务</div>
                  <div className="bento-kpi-val"><AnimatedNumber value={data.local.totalTasks} /></div>
                  <div className="bento-kpi-foot">完成 {data.local.doneCount}</div>
                </div>
                <div className="bento-kpi-tile">
                  <div className="bento-kpi-label">今日 Tokens</div>
                  <div className="bento-kpi-val">{fmtNum(data.local.todayTokens)}</div>
                  <div className="bento-kpi-foot">总 {fmtNum(data.local.totalTokens)}</div>
                </div>
                <div className="bento-kpi-tile">
                  <div className="bento-kpi-label">平均耗时</div>
                  <div className="bento-kpi-val">
                    {data.local.avgDurationMs > 0 ? fmtDur(data.local.avgDurationMs) : '—'}
                  </div>
                  <div className="bento-kpi-foot">异常 {data.local.errorCount}</div>
                </div>
              </div>
              {data.local.byBot.length > 0 ? (() => {
                const maxCount = Math.max(1, ...data.local.byBot.map((x) => x.count));
                return (
                  <div style={{ marginTop: 10 }}>
                    {data.local.byBot.slice(0, 5).map((b) => (
                      <div key={b.botId} className="bento-share-row">
                        <div className="bento-share-meta">
                          <span>{b.name}</span>
                          <span style={{ color: 'var(--muted)' }}>
                            {b.count} 次 · {fmtNum(b.tokens)} tok
                          </span>
                        </div>
                        <div className="bento-share-track">
                          <div
                            className="bento-share-fill"
                            style={{ width: `${Math.max(8, Math.round((b.count / maxCount) * 100))}%`, background: b.color || '#10b981' }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })() : null}
            </div>

            <div className="bento-drawer-card">
              <div className="bento-card-head">
                <span className="bento-card-title">GrokBot 原生账本</span>
                <span className="bento-pill outline">
                  {ledger?.firstDate ? `自 ${ledger.firstDate}` : '近 30 天'}
                </span>
              </div>
              {ledger && ledger.total.requests > 0 ? (() => {
                const days = Array.isArray(ledger.byDay) ? ledger.byDay.slice(-7) : [];
                const maxReqs = Math.max(1, ...days.map((d) => d.requests || 0));
                const maxProv = Math.max(1, ...(ledger.byProvider || []).map((p) => p.requests || 0));
                return (
                  <>
                    <div className="bento-kpi-grid-3">
                      <div className="bento-kpi-tile">
                        <div className="bento-kpi-label">今日花费</div>
                        <div className="bento-kpi-val">{fmtCost(ledger.today.costUsd, 3)}</div>
                        <div className="bento-kpi-foot">{ledger.today.requests} 次请求</div>
                      </div>
                      <div className="bento-kpi-tile">
                        <div className="bento-kpi-label">近 7 天</div>
                        <div className="bento-kpi-val">{fmtCost(ledger.week.costUsd, 3)}</div>
                        <div className="bento-kpi-foot">{ledger.week.requests} 次 · 错 {ledger.week.errors || 0}</div>
                      </div>
                      <div className="bento-kpi-tile">
                        <div className="bento-kpi-label">累计成本</div>
                        <div className="bento-kpi-val">{fmtCost(ledger.total.costUsd, 2)}</div>
                        <div className="bento-kpi-foot">
                          {ledger.total.avgLatencyMs > 0 ? `均 ${ledger.total.avgLatencyMs}ms` : `${ledger.total.requests} 次`}
                        </div>
                      </div>
                    </div>
                    {days.length > 0 ? (
                      <div
                        className="bento-mini-chart-wrap"
                        data-no-tip="1"
                        onMouseLeave={() => setHoverDayIdx(null)}
                      >
                        {hoverDayIdx !== null && days[hoverDayIdx] ? (
                          <div
                            className="bento-chart-follow-tip"
                            style={{ left: `${((hoverDayIdx + 0.5) / days.length) * 100}%` }}
                          >
                            {days[hoverDayIdx].date.slice(5)} · {days[hoverDayIdx].requests || 0} 次 · {fmtCost(days[hoverDayIdx].costUsd, 3)}
                          </div>
                        ) : null}
                        <div className="bento-mini-chart" title="近 7 天请求节律">
                          {days.map((d, idx) => (
                            <div
                              key={d.date}
                              className={`bento-mini-bar-col ${hoverDayIdx === idx ? 'is-hover' : ''}`}
                              onMouseEnter={() => setHoverDayIdx(idx)}
                            >
                              <div
                                className={`bento-mini-bar ${idx === days.length - 1 ? 'active' : ''}`}
                                style={{ height: `${Math.max(14, Math.round(((d.requests || 0) / maxReqs) * 100))}%` }}
                              />
                              <span className="bento-mini-bar-lbl">{d.date.slice(5)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {ledger.byProvider.length > 0 ? (
                      <div style={{ marginTop: 8 }}>
                        {ledger.byProvider.slice(0, 5).map((p) => (
                          <div key={p.providerId} className="bento-share-row">
                            <div className="bento-share-meta">
                              <span className="break">{p.name}</span>
                              <span style={{ color: 'var(--muted)' }}>
                                {p.requests} 次 · {fmtCost(p.costUsd, 3)}
                              </span>
                            </div>
                            <div className="bento-share-track">
                              <div
                                className="bento-share-fill"
                                style={{ width: `${Math.max(8, Math.round((p.requests / maxProv) * 100))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </>
                );
              })() : (
                <div className="bento-card-sub">
                  绑定供应商并发出对话后，系统会在此绘制 7 日请求节律曲线与分厂商成本明细。
                </div>
              )}
            </div>

            <div className="bento-drawer-card">
              <div className="bento-card-head">
                <span className="bento-card-title">CC Switch 聚合用量</span>
                <span className={`bento-pill ${data.ccSwitch.available ? 'blue' : 'outline'}`}>
                  {data.ccSwitch.available ? '已接入' : '未启用'}
                </span>
              </div>
              {data.ccSwitch.available ? (
                <>
                  <div className="bento-kpi-grid-3">
                    <div className="bento-kpi-tile">
                      <div className="bento-kpi-label">今日花费</div>
                      <div className="bento-kpi-val">{fmtCost(data.ccSwitch.today?.costUsd ?? 0, 3)}</div>
                      <div className="bento-kpi-foot">{data.ccSwitch.today?.requests ?? 0} 次</div>
                    </div>
                    <div className="bento-kpi-tile">
                      <div className="bento-kpi-label">近 7 天</div>
                      <div className="bento-kpi-val">{fmtCost(data.ccSwitch.week?.costUsd ?? 0, 3)}</div>
                      <div className="bento-kpi-foot">{data.ccSwitch.week?.requests ?? 0} 次</div>
                    </div>
                    <div className="bento-kpi-tile">
                      <div className="bento-kpi-label">平均延迟</div>
                      <div className="bento-kpi-val">
                        {(data.ccSwitch.week?.avgLatencyMs ?? 0) > 0 ? `${data.ccSwitch.week?.avgLatencyMs}ms` : '—'}
                      </div>
                      <div className="bento-kpi-foot">7 日响应均值</div>
                    </div>
                  </div>
                  {data.ccSwitch.byModel && data.ccSwitch.byModel.length > 0 ? (() => {
                    const maxMod = Math.max(1, ...data.ccSwitch.byModel.map((m) => m.requests));
                    return (
                      <div style={{ marginTop: 8 }}>
                        {data.ccSwitch.byModel.slice(0, 6).map((m) => (
                          <div key={m.model} className="bento-share-row">
                            <div className="bento-share-meta">
                              <span className="break">{m.model}</span>
                              <span style={{ color: 'var(--muted)' }}>
                                {m.requests} 次 · {fmtCost(m.costUsd, 3)}
                              </span>
                            </div>
                            <div className="bento-share-track">
                              <div
                                className="bento-share-fill"
                                style={{ width: `${Math.max(8, Math.round((m.requests / maxMod) * 100))}%`, background: '#8b5cf6' }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })() : null}
                </>
              ) : (
                <div className="bento-card-sub">
                  未检测到本地 CC Switch 数据库，当前显示 GrokBot 本机遥测统计。
                </div>
              )}
            </div>
          </>
        ) : loading ? (
          <>
            <div className="bento-drawer-card">
              <BentoSkeleton variant="kpi" />
            </div>
            <BentoSkeleton variant="card" />
          </>
        ) : null}
      </div>
    </aside>
  );
}

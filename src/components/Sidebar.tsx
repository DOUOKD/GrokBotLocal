import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, EngineStatus, Settings, Task } from '../types';
import { BlobAvatar } from './BlobAvatar';
import { BotDraft } from '../App';
import { FluidPresence, SmoothCollapse, SpringSlidingRail, useSmoothWheelScroll } from './NotionMotion';
import { silentConfirm, silentPrompt } from './SilentDialog';

interface Props {
  bots: Bot[];
  activeId: string | null;
  tasks: Task[];
  engines: EngineStatus | null;
  unread: Record<string, number>;
  drafts: Record<string, BotDraft>;
  collapsed?: boolean;
  theme?: Settings['theme'];
  onThemeChange?: (theme: Settings['theme']) => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onNewGroup: () => void;
  onManageGroup: (group: Bot) => void;
  onUpdate: (id: string, patch: Partial<Bot>) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
  onOpenCommandPalette?: () => void;
  onOpenDiscovery?: () => void;
  onOpenGateway?: () => void;
  onOpenWorkbench?: () => void;
  onOpenLocalModels?: () => void;
}

function statusInfoFor(tasks: Task[], botId: string, draft?: BotDraft, isActive?: boolean) {
  const list = tasks.filter((t) => t.botId === botId || t.hostBotId === botId);
  const approvalCount = list.filter((t) => t.status === 'needs_approval').length;
  if (list.some((t) => t.status === 'running' || t.status === 'queued')) {
    return { kind: 'working' as const, label: '正在工作…', approvalCount };
  }
  if (approvalCount > 0) {
    return { kind: 'approval' as const, label: `${approvalCount} 项待批准`, approvalCount };
  }
  const draftText = !isActive && draft?.text?.trim() ? draft.text.trim() : '';
  if (draftText) {
    return { kind: 'draft' as const, label: `草稿：${draftText}`, approvalCount: 0 };
  }
  if (!isActive && draft && draft.attachments && draft.attachments.length > 0) {
    return { kind: 'draft' as const, label: `草稿：${draft.attachments.length} 个附件`, approvalCount: 0 };
  }
  if (list[0] && list[0].status === 'error' && !/上次运行被中断/.test(String(list[0].error || ''))) {
    return { kind: 'err' as const, label: '上次异常', approvalCount: 0 };
  }
  return { kind: 'idle' as const, label: '空闲', approvalCount: 0 };
}

export function Sidebar({
  bots,
  activeId,
  tasks,
  engines,
  unread,
  drafts,
  collapsed = false,
  onSelect,
  onNew,
  onNewGroup,
  onManageGroup,
  onUpdate,
  onDelete,
  onOpenSettings,
  onOpenDiscovery,
  onOpenGateway,
  onOpenWorkbench,
  onOpenLocalModels
}: Props) {
  const [menu, setMenu] = useState<{ botId: string; x: number; y: number } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(
    () => new URLSearchParams(window.location.search).get('tools') === '1'
  );
  const [botOrder, setBotOrder] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('grokbot:botOrder');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const toolsRef = useRef<HTMLDivElement | null>(null);

  useSmoothWheelScroll(listRef, !collapsed);

  const orderIndex = useMemo(() => {
    const map = new Map<string, number>();
    botOrder.forEach((id, i) => map.set(id, i));
    return map;
  }, [botOrder]);

  const sortBots = (arr: Bot[]) =>
    [...arr].sort((a, b) => {
      const pinDiff = Number(!!b.pinned) - Number(!!a.pinned);
      if (pinDiff !== 0) return pinDiff;
      const ai = orderIndex.has(a.id) ? orderIndex.get(a.id)! : 9999;
      const bi = orderIndex.has(b.id) ? orderIndex.get(b.id)! : 9999;
      return ai - bi;
    });

  const visibleGroups = useMemo(() => {
    return sortBots(bots.filter((b) => !b.hidden && b.kind === 'group'));
  }, [bots, orderIndex]);

  const visibleSingles = useMemo(() => {
    return sortBots(bots.filter((b) => !b.hidden && b.kind !== 'group'));
  }, [bots, orderIndex]);

  const reorderWithinBucket = (sourceId: string, targetId: string, bucket: Bot[]) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const ids = bucket.map((b) => b.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    const rest = botOrder.filter((id) => !ids.includes(id));
    const merged = [...ids, ...rest];
    setBotOrder(merged);
    try {
      window.localStorage.setItem('grokbot:botOrder', JSON.stringify(merged));
    } catch {}
  };

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const hiddenBots = useMemo(() => bots.filter((b) => b.hidden), [bots]);

  const onlineCount =
    (engines?.claude?.available ? 1 : 0) +
    (engines?.antigravity?.available ? 1 : 0) +
    (engines?.codex?.available ? 1 : 0) +
    ((engines?.custom || []).filter((c) => c.enabled && c.available).length || 0);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(null);
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const rename = async (bot: Bot) => {
    const name = await silentPrompt({
      title: '重命名 Bot',
      defaultValue: bot.name,
      placeholder: '输入新名称',
      confirmLabel: '保存'
    });
    if (name && name.trim()) onUpdate(bot.id, { name: name.trim() });
  };

  return (
    <aside className={`sidebar sidebar-slim ${collapsed ? 'is-collapsed' : ''}`} aria-hidden={collapsed}>
      <div className="sidebar-slim-inner">
      <div className="sidebar-actions slim-actions">
        <button className="new-bot primary-cta" onClick={onNew} title="新建单聊 Bot (Ctrl+N)">
          <span className="new-bot-plus">+</span>
          <span>新建 Bot</span>
        </button>
        <button
          className="new-bot group-compact-btn"
          onClick={onNewGroup}
          title="拉多个 Bot 进群协作与圆桌讨论"
        >
          <span>+ 拉群</span>
        </button>
      </div>

      <div className="bot-list bot-list-spring" ref={listRef}>
        <SpringSlidingRail
          containerRef={listRef}
          activeKey={activeId}
          watchKey={visibleGroups.length * 100 + visibleSingles.length}
        />

        <div className="sidebar-section-head">
          <span>团队协作</span>
          <span className="sidebar-section-count">{visibleGroups.length}</span>
        </div>
        {visibleGroups.map((group, idx) => {
          const isActive = group.id === activeId;
          const info = statusInfoFor(tasks, group.id, drafts[group.id], isActive);
          const unreadCount = !isActive ? unread[group.id] || 0 : 0;
          const members = (group.memberIds || []).map((id) => botMap.get(id)).filter(Boolean) as Bot[];
          return (
            <div
              key={group.id}
              data-rail-id={group.id}
              draggable
              onDragStart={(e) => {
                setDragId(group.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', group.id);
              }}
              onDragOver={(e) => {
                if (dragId && dragId !== group.id && visibleGroups.some((g) => g.id === dragId)) {
                  e.preventDefault();
                  setDragOverId(group.id);
                }
              }}
              onDragLeave={() => setDragOverId((prev) => (prev === group.id ? null : prev))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId) reorderWithinBucket(dragId, group.id, visibleGroups);
                setDragId(null);
                setDragOverId(null);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDragOverId(null);
              }}
              className={`bot-item ${isActive ? 'active' : ''} ${dragId === group.id ? 'is-dragging' : ''} ${dragOverId === group.id ? 'is-drag-over' : ''}`}
              title={`${group.name} (${members.length} 个成员 · 可拖动调序)`}
              onClick={() => onSelect(group.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                const x = Math.min(e.clientX, window.innerWidth - 184);
                const y = Math.min(e.clientY, window.innerHeight - 196);
                setMenu({ botId: group.id, x, y });
              }}
            >
              <div className="group-avatar-stack">
                {members.slice(0, 3).map((m, mi) => (
                  <span key={m.id} className={`gas-item gas-${mi}`}>
                    <BlobAvatar color={m.color} variant={m.blob} size={18} />
                  </span>
                ))}
              </div>
              <div className="bot-meta">
                <div className="bot-name">
                  <span>{group.name}</span>
                  <span className="group-count-pill">{members.length}</span>
                </div>
                <div className={`bot-sub state-${info.kind}`}>
                  <span className={`bot-state-dot ${info.kind}`} />
                  <span className="bot-sub-text">{info.label}</span>
                </div>
              </div>
              {unreadCount > 0 ? (
                <span className="bot-badge unread">{unreadCount > 99 ? '99+' : unreadCount}</span>
              ) : idx < 9 ? (
                <kbd className="bot-shortcut">^{idx + 1}</kbd>
              ) : null}
            </div>
          );
        })}
        {visibleGroups.length === 0 ? (
          <button className="bot-empty-cta" onClick={onNewGroup}>
            + 拉群开启多 Bot 协作
          </button>
        ) : null}

        <div className="sidebar-section-head">
          <span>本地引擎</span>
          <span className="sidebar-section-count">{visibleSingles.length}</span>
        </div>
        {visibleSingles.map((bot, sIdx) => {
          const idx = visibleGroups.length + sIdx;
          const isActive = bot.id === activeId;
          const info = statusInfoFor(tasks, bot.id, drafts[bot.id], isActive);
          const unreadCount = !isActive ? unread[bot.id] || 0 : 0;
          return (
            <div
              key={bot.id}
              data-rail-id={bot.id}
              draggable
              onDragStart={(e) => {
                setDragId(bot.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', bot.id);
              }}
              onDragOver={(e) => {
                if (dragId && dragId !== bot.id && visibleSingles.some((s) => s.id === dragId)) {
                  e.preventDefault();
                  setDragOverId(bot.id);
                }
              }}
              onDragLeave={() => setDragOverId((prev) => (prev === bot.id ? null : prev))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId) reorderWithinBucket(dragId, bot.id, visibleSingles);
                setDragId(null);
                setDragOverId(null);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDragOverId(null);
              }}
              className={`bot-item ${isActive ? 'active' : ''} ${dragId === bot.id ? 'is-dragging' : ''} ${dragOverId === bot.id ? 'is-drag-over' : ''}`}
              title={idx < 9 ? `${bot.name} (Ctrl+${idx + 1} · 可拖动调序)` : `${bot.name}（可拖动调序）`}
              onClick={() => onSelect(bot.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                const x = Math.min(e.clientX, window.innerWidth - 184);
                const y = Math.min(e.clientY, window.innerHeight - 168);
                setMenu({ botId: bot.id, x, y });
              }}
            >
              <BlobAvatar color={bot.color} variant={bot.blob} size={30} />
              <div className="bot-meta">
                <div className="bot-name">
                  {bot.pinned ? (
                    <svg
                      className="pin-icon"
                      width="10"
                      height="10"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      aria-label="已置顶"
                    >
                      <path d="M9.5 2.5L13.5 6.5L10 10L9 13L3 7L6 6L9.5 2.5Z" />
                      <path d="M3 13L6 10" />
                    </svg>
                  ) : null}
                  <span>{bot.name}</span>
                </div>
                <div className={`bot-sub state-${info.kind}`}>
                  <span className={`bot-state-dot ${info.kind}`} />
                  <span className="bot-sub-text">{info.label}</span>
                </div>
              </div>
              {info.approvalCount > 0 && !isActive ? (
                <span className="bot-badge approval">待批</span>
              ) : unreadCount > 0 ? (
                <span className="bot-badge unread">{unreadCount > 99 ? '99+' : unreadCount}</span>
              ) : idx < 9 ? (
                <kbd className="bot-shortcut">^{idx + 1}</kbd>
              ) : null}
            </div>
          );
        })}
        {visibleSingles.length === 0 ? <div className="bot-empty">还没有可见的单聊 Bot</div> : null}

        {hiddenBots.length > 0 ? (
          <div className="hidden-bots-wrap">
            <button className="hidden-bots-toggle" onClick={() => setShowHidden((s) => !s)}>
              <span>已隐藏 ({hiddenBots.length})</span>
              <span>{showHidden ? '▴' : '▾'}</span>
            </button>
            <SmoothCollapse open={showHidden}>
              <div className="hidden-bots-list">
                {hiddenBots.map((hb) => (
                  <div key={hb.id} className="hidden-bot-row">
                    <span className="hidden-bot-name" onClick={() => onSelect(hb.id)}>
                      {hb.name}
                    </span>
                    <button
                      className="text-btn"
                      onClick={() => onUpdate(hb.id, { hidden: false })}
                      title="恢复到侧边栏"
                    >
                      显示
                    </button>
                  </div>
                ))}
              </div>
            </SmoothCollapse>
          </div>
        ) : null}
      </div>

      <div className="sidebar-bottom slim-bottom" ref={toolsRef}>
        <FluidPresence present={toolsOpen} exitMs={160} className="nm-popover-anchor-bottom">
          {toolsOpen ? (
          <div className="sidebar-tools-popover" role="menu">
            {onOpenWorkbench ? (
              <button
                type="button"
                onClick={() => {
                  setToolsOpen(false);
                  onOpenWorkbench();
                }}
              >
                <span>✦</span> 项目工作台（3D 星盘 · 探针）
              </button>
            ) : null}
            {onOpenLocalModels ? (
              <button
                type="button"
                onClick={() => {
                  setToolsOpen(false);
                  onOpenLocalModels();
                }}
              >
                <span>◈</span> 本地模型工作台（Ollama）
              </button>
            ) : null}
            {onOpenGateway ? (
              <button
                type="button"
                onClick={() => {
                  setToolsOpen(false);
                  onOpenGateway();
                }}
              >
                <span>⚡</span> CC Switch 路由网关
              </button>
            ) : null}
            {onOpenDiscovery ? (
              <button
                type="button"
                onClick={() => {
                  setToolsOpen(false);
                  onOpenDiscovery();
                }}
              >
                <span>⌘</span> 扫描导入本机 Agent
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setToolsOpen(false);
                onOpenSettings();
              }}
            >
              <span>⚙</span> 应用设置与供应商
            </button>
          </div>
          ) : null}
        </FluidPresence>

        <div className="account compact-account" onClick={onOpenSettings} title="点击管理引擎与账号设置">
          <div className="account-avatar">OK</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="account-name">Local</div>
            <div className="account-sub">
              {onlineCount > 0 ? `${onlineCount} 引擎就绪` : '未就绪'}
            </div>
          </div>
        </div>
        <button
          type="button"
          className={`sidebar-more-btn ${toolsOpen ? 'open' : ''}`}
          onClick={() => setToolsOpen((v) => !v)}
          title="工作台 · 网关 · 导入扫描"
          aria-label="更多本地工具"
        >
          ⋯
        </button>
      </div>

      {typeof document !== 'undefined'
        ? createPortal(
            <div
              style={{
                position: 'fixed',
                left: menu?.x ?? -9999,
                top: menu?.y ?? -9999,
                zIndex: 9999,
                pointerEvents: menu ? 'auto' : 'none'
              }}
            >
              <FluidPresence present={Boolean(menu)} exitMs={135} className="nm-ctx-anchor">
                {menu ? (
                  <div className="ctx-menu" ref={menuRef}>
                    {(() => {
                      const bot = bots.find((b) => b.id === menu.botId);
                      if (!bot) return null;
                      return (
                        <>
                          {bot.kind === 'group' ? (
                            <button
                              onClick={() => {
                                onManageGroup(bot);
                                setMenu(null);
                              }}
                            >
                              管理群成员
                            </button>
                          ) : null}
                          <button
                            onClick={() => {
                              onUpdate(bot.id, { pinned: !bot.pinned });
                              setMenu(null);
                            }}
                          >
                            {bot.pinned ? '取消置顶' : '置顶'}
                          </button>
                          <button
                            onClick={() => {
                              rename(bot);
                              setMenu(null);
                            }}
                          >
                            重命名
                          </button>
                          <button
                            onClick={() => {
                              onUpdate(bot.id, { hidden: true });
                              setMenu(null);
                            }}
                          >
                            从侧边栏隐藏
                          </button>
                          <button
                            className="danger"
                            onClick={async () => {
                              const targetBot = bot;
                              setMenu(null);
                              const ok = await silentConfirm({
                                title: '永久删除 Bot',
                                message: `确认永久删除「${targetBot.name}」吗？其对话、长期记忆和例程都会被清除。`,
                                confirmLabel: '删除',
                                danger: true
                              });
                              if (ok) onDelete(targetBot.id);
                            }}
                          >
                            删除
                          </button>
                        </>
                      );
                    })()}
                  </div>
                ) : null}
              </FluidPresence>
            </div>,
            document.body
          )
        : null}
      </div>
    </aside>
  );
}

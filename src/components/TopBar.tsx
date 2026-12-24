import React from 'react';
import { EngineStatus, Panel, Settings, Task } from '../types';
import { BlobAvatar } from './BlobAvatar';
import { api } from '../api';
import { SpringTabs } from './NotionMotion';

interface Props {
  engines: EngineStatus | null;
  tasks: Task[];
  theme: Settings['theme'];
  panel: Panel;
  hasActiveBot: boolean;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onThemeChange: (next: Settings['theme'], point?: { x: number; y: number }) => void;
  onPanelChange: (next: Panel) => void;
  onOpenCommandPalette: () => void;
  onOpenWorkbench: () => void;
  onOpenLocalModels?: () => void;
  onOpenGateway: () => void;
  onOpenSettings: () => void;
}

const THEME_PILLS = [
  ['bento', 'Bento', '#0a0a0a'],
  ['soot', '炭黑', '#2563eb'],
  ['ivory', '羊皮纸', '#c6613f'],
  ['ios', 'iOS', '#007aff']
] as const;

export function TopBar({
  engines,
  tasks,
  theme,
  panel,
  hasActiveBot,
  sidebarCollapsed = false,
  onToggleSidebar,
  onThemeChange,
  onPanelChange,
  onOpenCommandPalette,
  onOpenWorkbench,
  onOpenLocalModels,
  onOpenGateway,
  onOpenSettings
}: Props) {
  const onlineCount =
    (engines?.claude?.available ? 1 : 0) +
    (engines?.antigravity?.available ? 1 : 0) +
    (engines?.codex?.available ? 1 : 0) +
    ((engines?.custom || []).filter((c) => c.enabled && c.available).length || 0);

  const runningCount = tasks.filter((t) => t.status === 'running' || t.status === 'queued').length;

  return (
    <header className="topbar-global">
      <div className="topbar-left">
        {onToggleSidebar ? (
          <button
            type="button"
            className={`topbar-icon-btn topbar-sidebar-toggle ${sidebarCollapsed ? 'is-collapsed' : ''}`}
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? '展开侧边栏 (Ctrl+B)' : '收起侧边栏 (Ctrl+B)'}
            aria-label="切换侧边栏"
          >
            <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2.2" y="3" width="13.6" height="12" rx="2.6" />
              <path d="M6.8 3.2v11.6" />
            </svg>
          </button>
        ) : null}
        <div className="topbar-brand">
          <BlobAvatar color="#00b3a4" variant={2} size={22} />
          <span className="topbar-brand-name">GrokBot</span>
          <span className="topbar-ver">v{api?.version || '3.0.0'}</span>
        </div>

        <button
          type="button"
          className={`topbar-status-pill ${onlineCount > 0 ? 'ok' : ''}`}
          onClick={onOpenGateway}
          title="查看引擎探针、CC Switch 网关与节点健康"
        >
          <span className={`topbar-dot ${runningCount > 0 ? 'busy' : onlineCount > 0 ? 'ok' : ''}`} />
          <span>
            {runningCount > 0
              ? `${runningCount} 任务运行中`
              : engines
              ? `${onlineCount} 引擎在线`
              : '检测中…'}
          </span>
        </button>

        <div className="topbar-theme-pills" role="group" aria-label="快速切换皮肤">
          {THEME_PILLS.map(([id, label, dotCol]) => {
            const active =
              theme === id ||
              (id === 'soot' && theme === 'dark') ||
              (id === 'ivory' && theme === 'light') ||
              (id === 'ios' && theme === 'ios-dark');
            return (
              <button
                key={id}
                type="button"
                className={`topbar-theme-dot-btn ${active ? 'active' : ''}`}
                onClick={(e) => onThemeChange(id, { x: e.clientX, y: e.clientY })}
                title={`切换「${label}」皮肤`}
                aria-label={`切换「${label}」皮肤`}
                aria-pressed={active}
              >
                <span className="topbar-swatch" style={{ background: dotCol }} />
                <span className="topbar-theme-label">{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        className="topbar-search-pill"
        onClick={onOpenCommandPalette}
        title="全局命令面板与快速检索 (Ctrl+K)"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
          <circle cx="7" cy="7" r="4.6" />
          <path d="M10.5 10.5L14 14" strokeLinecap="round" />
        </svg>
        <span>搜索 Bot、指令或工作流…</span>
        <kbd>Ctrl K</kbd>
      </button>

      <div className="topbar-right">
        {hasActiveBot ? (
          <div className="topbar-panel-tabs">
            <SpringTabs<'details' | 'library' | 'usage' | 'computer'>
              value={panel}
              tabs={[
                { id: 'details', label: '详情' },
                { id: 'library', label: '资料库' },
                { id: 'usage', label: '用量' },
                { id: 'computer', label: '电脑' }
              ]}
              onChange={(id) => onPanelChange(panel === id ? null : id)}
            />
          </div>
        ) : null}

        {onOpenLocalModels ? (
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={onOpenLocalModels}
            title="本地模型管理工作台 (Ollama / LM Studio)"
            aria-label="本地模型工作台"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
              <rect x="4" y="4" width="12" height="12" rx="2.8" />
              <rect x="7.5" y="7.5" width="5" height="5" rx="1" />
              <path d="M7.5 2v2M12.5 2v2M7.5 16v2M12.5 16v2M2 7.5h2M2 12.5h2M16 7.5h2M16 12.5h2" strokeLinecap="round" />
            </svg>
          </button>
        ) : null}

        <button
          type="button"
          className="topbar-icon-btn"
          onClick={onOpenWorkbench}
          title="TriBody 3D 星盘与项目工作台"
          aria-label="项目工作台"
        >
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
            <ellipse cx="10" cy="10" rx="8" ry="3.4" transform="rotate(-24 10 10)" />
            <ellipse cx="10" cy="10" rx="8" ry="3.4" transform="rotate(34 10 10)" />
            <circle cx="10" cy="10" r="2.2" fill="currentColor" />
          </svg>
        </button>

        <button
          type="button"
          className="topbar-icon-btn"
          onClick={onOpenSettings}
          title="全局设置与模型供应商"
          aria-label="设置"
        >
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
            <circle cx="10" cy="10" r="2.7" />
            <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </header>
  );
}

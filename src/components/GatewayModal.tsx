import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import {
  CustomEngine,
  GatewayLogEntry,
  GatewayStatus,
  McpServerItem,
  PromptPreset,
  ProviderBalance,
  ProviderHealth,
  ProviderPublic
} from '../types';
import { DirectionalStage, FluidPresence, LoadingButton, SpringSlidingRail, useSmoothWheelScroll } from './NotionMotion';
import { emitToast } from './BentoOverlayHost';

type Section = 'claude' | 'codex' | 'http' | 'mcp' | 'prompts' | 'logs';
type RouteMode = 'direct' | 'route' | 'aggregate';

interface PresetTemplate {
  id: string;
  label: string;
  badge: string;
  color: string;
  websiteUrl: string;
  apiKeyUrl?: string;
  kind: ProviderPublic['kind'];
  baseUrl: string;
  model: string;
  modelMap?: { sonnet?: string; opus?: string; haiku?: string };
  defaultModels: { label: string; model: string; effort: string }[];
}

const PRESET_TEMPLATES: PresetTemplate[] = [
  {
    id: 'deepseek-anthropic',
    label: 'DeepSeek (Claude 兼容)',
    badge: 'DS',
    color: '#2563eb',
    websiteUrl: 'https://platform.deepseek.com',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    kind: 'claude',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-chat',
    modelMap: { sonnet: 'deepseek-chat', opus: 'deepseek-reasoner', haiku: 'deepseek-chat' },
    defaultModels: [
      { label: 'DeepSeek Chat', model: 'deepseek-chat', effort: 'high' },
      { label: 'DeepSeek Reasoner', model: 'deepseek-reasoner', effort: 'high' }
    ]
  },
  {
    id: 'deepseek-openai',
    label: 'DeepSeek (OpenAI 兼容)',
    badge: 'DS',
    color: '#2563eb',
    websiteUrl: 'https://platform.deepseek.com',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    kind: 'openai-http',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    defaultModels: [
      { label: 'DeepSeek Chat', model: 'deepseek-chat', effort: 'high' },
      { label: 'DeepSeek Reasoner', model: 'deepseek-reasoner', effort: 'high' }
    ]
  },
  {
    id: 'anthropic',
    label: 'Anthropic 官方',
    badge: 'AN',
    color: '#d97706',
    websiteUrl: 'https://console.anthropic.com',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    kind: 'claude',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    defaultModels: [
      { label: 'Claude Sonnet 4', model: 'claude-sonnet-4-20250514', effort: 'high' },
      { label: 'Claude Opus 4', model: 'claude-opus-4-20250514', effort: 'high' }
    ]
  },
  {
    id: 'openai',
    label: 'OpenAI 官方',
    badge: 'OA',
    color: '#10b981',
    websiteUrl: 'https://platform.openai.com',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    kind: 'openai-http',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    defaultModels: [
      { label: 'GPT-4o', model: 'gpt-4o', effort: 'high' },
      { label: 'o3-mini', model: 'o3-mini', effort: 'medium' }
    ]
  },
  {
    id: 'kimi',
    label: 'Kimi / Moonshot',
    badge: 'KM',
    color: '#6366f1',
    websiteUrl: 'https://platform.moonshot.cn',
    apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys',
    kind: 'openai-http',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2-0711-preview',
    defaultModels: [{ label: 'Kimi K2', model: 'kimi-k2-0711-preview', effort: 'high' }]
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    badge: 'MM',
    color: '#ec4899',
    websiteUrl: 'https://platform.minimaxi.com',
    apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    kind: 'anthropic-http',
    baseUrl: 'https://api.minimaxi.com/anthropic',
    model: 'MiniMax-M2.5',
    defaultModels: [{ label: 'MiniMax M2.5', model: 'MiniMax-M2.5', effort: 'high' }]
  }
];

const MODE_INFO: Record<RouteMode, { title: string; desc: string }> = {
  direct: {
    title: '直连',
    desc: '直接连接当前「使用中」的单个供应商，零中转延迟。'
  },
  route: {
    title: '路由',
    desc: '通过 GrokBot 内置网关（Anthropic ↔ OpenAI 互转 + 模型映射）转发请求，无需外部 CC Switch。'
  },
  aggregate: {
    title: '聚合',
    desc: '内置网关按优先级自动故障转移与熔断保护（401/402/403 严格不切换）。'
  }
};

function HelpTip({ tip }: { tip: string }) {
  return (
    <span className="gw-help-tip" title={tip} aria-label={tip}>
      ?
    </span>
  );
}

export function GatewayModal({
  customEngines,
  onClose
}: {
  customEngines: CustomEngine[];
  onClose: () => void;
}) {
  const [section, setSection] = useState<Section>('claude');
  const [gw, setGw] = useState<GatewayStatus | null>(null);
  const [providers, setProviders] = useState<ProviderPublic[]>([]);
  const [health, setHealth] = useState<Record<string, ProviderHealth>>({});
  const [balances, setBalances] = useState<Record<string, ProviderBalance>>({});
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const [mcps, setMcps] = useState<McpServerItem[]>([]);
  const [presets, setPresets] = useState<PromptPreset[]>([]);
  const [logs, setLogs] = useState<GatewayLogEntry[]>([]);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  // 编辑/新增供应商向导状态
  const [draft, setDraft] = useState<any>(null);
  const [tplPickerOpen, setTplPickerOpen] = useState(false);
  const [probeState, setProbeState] = useState<{ loading: boolean; ok?: boolean; text?: string } | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);

  // MCP / 提示词草稿
  const [mcpDraft, setMcpDraft] = useState<McpServerItem | null>(null);
  const [promptDraft, setPromptDraft] = useState<PromptPreset | null>(null);
  const gwSideRef = useRef<HTMLDivElement | null>(null);
  const gwMainRef = useRef<HTMLDivElement | null>(null);
  useSmoothWheelScroll(gwMainRef, true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (draft) setDraft(null);
        else if (mcpDraft) setMcpDraft(null);
        else if (promptDraft) setPromptDraft(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, mcpDraft, promptDraft, onClose]);

  const loadAll = async () => {
    const [g, p, h, m, pr, lg] = await Promise.all([
      api.gateway.status(),
      api.providers.list(),
      api.providers.health(),
      api.mcp.list(),
      api.prompts.listAll(),
      api.gateway.logs()
    ]);
    setGw(g);
    const list: ProviderPublic[] = Array.isArray(p) ? p : [];
    setProviders(list);
    setHealth(h && typeof h === 'object' ? h : {});
    setMcps(Array.isArray(m) ? m : []);
    setPresets((pr && pr.presets) || []);
    setLogs(Array.isArray(lg) ? lg : []);

    for (const item of list) {
      if (
        item.hasKey &&
        (String(item.baseUrl || '').toLowerCase().includes('deepseek') ||
          String(item.name || '').toLowerCase().includes('deepseek'))
      ) {
        api.providers
          .balance(item.id)
          .then((bal: ProviderBalance) => {
            if (bal && bal.supported && bal.ok) {
              setBalances((prev) => ({ ...prev, [item.id]: bal }));
            }
          })
          .catch(() => {});
      }
    }
  };

  useEffect(() => {
    loadAll().catch(() => {});
  }, []);

  const notifyChanged = () => {
    try {
      window.dispatchEvent(new Event('grokbot:providers-changed'));
    } catch (e) {}
  };

  const flash = (text: string, ok = true) => {
    setNotice({ ok, text });
    emitToast(text.replace(/\s*✓$/, ''), ok ? 'ok' : 'error');
  };

  const filteredProviders = useMemo(() => {
    if (section === 'claude') return providers.filter((p) => p.kind === 'claude' || p.kind === 'anthropic-http');
    if (section === 'codex') return providers.filter((p) => p.kind === 'codex');
    if (section === 'http') return providers.filter((p) => p.kind === 'openai-http' || p.kind === 'anthropic-http' || p.kind === 'custom-cli');
    return [];
  }, [providers, section]);

  const currentMode: RouteMode =
    section === 'claude' || section === 'codex' || section === 'http'
      ? (gw?.modes?.[section] || 'route')
      : 'route';
  const activeProviderId =
    section === 'claude' || section === 'codex' || section === 'http'
      ? (gw?.activeProviders?.[section] || '')
      : '';

  const handleModeChange = async (mode: RouteMode) => {
    if (section !== 'claude' && section !== 'codex' && section !== 'http') return;
    const next = await api.gateway.setMode(section, mode);
    setGw(next);
    flash(`已切换「${section.toUpperCase()}」为${MODE_INFO[mode].title}模式`);
  };

  const handleActivate = async (p: ProviderPublic) => {
    if (section !== 'claude' && section !== 'codex' && section !== 'http') return;
    const next = await api.gateway.setActive(section, p.id);
    setGw(next);
    notifyChanged();
    flash(`已启用「${p.name}」${next.syncCli ? '（已同步到本机 CLI 配置）' : ''}`);
  };

  const handleTest = async (p: ProviderPublic) => {
    if (testingId) return;
    setTestingId(p.id);
    try {
      const res = await api.providers.test(p.id);
      if (res?.latencyMs) setLatencies((m) => ({ ...m, [p.id]: res.latencyMs }));
      if (res?.balance?.supported && res.balance.ok) {
        setBalances((m) => ({ ...m, [p.id]: res.balance }));
      }
      flash(`${p.name}：${res?.ok ? res.detail || '连接正常' : res?.error || '失败'}`, Boolean(res?.ok));
      await loadAll();
      notifyChanged();
    } catch (e: any) {
      flash(e?.message || '测试失败', false);
    } finally {
      setTestingId(null);
    }
  };

  const handleResetHealth = async (p: ProviderPublic) => {
    await api.providers.resetHealth(p.id);
    await loadAll();
    notifyChanged();
    flash(`已重置「${p.name}」的熔断与健康状态 ✓`);
  };

  const handleImportCcSwitch = async () => {
    if (importing) return;
    setImporting(true);
    try {
      const res = await api.ccswitch.importAll();
      await loadAll();
      notifyChanged();
      flash(
        `已从 CC Switch 导入 ${res.importedProviders} 个供应商、${res.importedPrompts} 条提示词、${res.importedMcps} 个 MCP 服务`
      );
    } catch (e: any) {
      flash(e?.message || '导入失败', false);
    } finally {
      setImporting(false);
    }
  };

  const handleExportShare = async () => {
    try {
      const res = await api.share.exportBundle();
      if (res && res.ok) {
        const c = res.counts || {};
        flash(
          `已导出脱敏配置包（${c.providers || 0} 个供应商、${c.prompts || 0} 条提示词、${c.mcps || 0} 个 MCP），所有 API Key 已自动剔除 ✓`
        );
      }
    } catch (e: any) {
      flash(e?.message || '导出配置包失败', false);
    }
  };

  const handleImportShare = async () => {
    try {
      const res = await api.share.importBundle();
      if (res && res.ok) {
        await loadAll();
        notifyChanged();
        flash(
          `已导入配置包：新增 ${res.importedProviders || 0} 个供应商、${res.importedPrompts || 0} 条提示词、${res.importedMcps || 0} 个 MCP、${res.importedEngines || 0} 个引擎（请在对应供应商中填入你自己的 API Key）`
        );
      }
    } catch (e: any) {
      flash(e?.message || '导入配置包失败', false);
    }
  };

  const applyTemplate = (tpl: PresetTemplate) => {
    setDraft((d: any) => ({
      ...d,
      name: tpl.label.replace(/\s*\(.*\)$/, ''),
      kind: tpl.kind,
      websiteUrl: tpl.websiteUrl,
      apiKeyUrl: tpl.apiKeyUrl || tpl.websiteUrl,
      baseUrl: tpl.baseUrl,
      model: tpl.model,
      modelMap: tpl.modelMap || { sonnet: '', opus: '', haiku: '' },
      modelEntries: tpl.defaultModels.map((m) => ({ ...m })),
      badge: tpl.badge,
      badgeColor: tpl.color
    }));
    setTplPickerOpen(false);
    setProbeState(null);
  };

  const openEditor = (p?: ProviderPublic) => {
    setProbeState(null);
    setTplPickerOpen(false);
    if (p) {
      const entries =
        Array.isArray(p.modelEntries) && p.modelEntries.length > 0
          ? p.modelEntries
          : p.model
          ? [{ label: p.model, model: p.model, effort: 'high' }]
          : [];
      setDraft({
        ...p,
        apiKey: '',
        modelEntries: entries,
        modelMap: { sonnet: p.modelMap?.sonnet || '', opus: p.modelMap?.opus || '', haiku: p.modelMap?.haiku || '' }
      });
      return;
    }
    const defaultTpl =
      section === 'codex'
        ? PRESET_TEMPLATES[1]
        : section === 'http'
        ? PRESET_TEMPLATES[1]
        : PRESET_TEMPLATES[0];
    setDraft({
      id: '',
      name: defaultTpl.label.replace(/\s*\(.*\)$/, ''),
      notes: '',
      kind: defaultTpl.kind,
      websiteUrl: defaultTpl.websiteUrl,
      apiKeyUrl: defaultTpl.apiKeyUrl || defaultTpl.websiteUrl,
      baseUrl: defaultTpl.baseUrl,
      model: defaultTpl.model,
      apiKey: '',
      engineId: '',
      priority: 0,
      failover: true,
      enabled: true,
      costMultiplier: 1,
      modelMap: defaultTpl.modelMap || { sonnet: '', opus: '', haiku: '' },
      modelEntries: defaultTpl.defaultModels.map((m) => ({ ...m })),
      badge: defaultTpl.badge,
      badgeColor: defaultTpl.color
    });
  };

  const handleProbeDraft = async () => {
    if (!draft) return;
    setProbeState({ loading: true });
    try {
      const res = await api.providers.probe({
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        providerId: draft.id || undefined,
        kind: draft.kind
      });
      setProbeState({
        loading: false,
        ok: Boolean(res?.ok),
        text: res?.ok ? res.detail || '连接正常' : res?.error || '连接失败'
      });
    } catch (e: any) {
      setProbeState({ loading: false, ok: false, text: e?.message || '测速失败' });
    }
  };

  const handleFetchModels = async () => {
    if (!draft || fetchingModels) return;
    setFetchingModels(true);
    try {
      const res = await api.providers.fetchModels({
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        providerId: draft.id || undefined
      });
      if (res?.ok && Array.isArray(res.models) && res.models.length > 0) {
        const nextEntries = res.models.slice(0, 10).map((m: string) => ({
          label: m,
          model: m,
          effort: 'high'
        }));
        setDraft((d: any) => ({
          ...d,
          model: d.model || res.models[0],
          modelEntries: nextEntries
        }));
        setProbeState({ loading: false, ok: true, text: `已获取 ${res.models.length} 个可用模型 ✓` });
      } else {
        setProbeState({ loading: false, ok: false, text: '接口未返回模型列表，可手动添加' });
      }
    } catch (e: any) {
      setProbeState({ loading: false, ok: false, text: `获取模型失败：${e?.message || '未知错误'}` });
    } finally {
      setFetchingModels(false);
    }
  };

  const saveProvider = async () => {
    if (!draft || !String(draft.name || '').trim()) {
      flash('请填写供应商名称', false);
      return;
    }
    if (!draft.id && !draft.apiKey && ['claude', 'openai-http', 'anthropic-http'].includes(draft.kind)) {
      setProbeState({ loading: false, ok: false, text: '建议填写 API Key，否则调用时可能返回 401' });
    }
    const entries = Array.isArray(draft.modelEntries)
      ? draft.modelEntries.filter((m: any) => m && String(m.model || '').trim())
      : [];
    const primaryModel = (draft.model || (entries[0] && entries[0].model) || '').trim();

    try {
      await api.providers.upsert({
        id: draft.id || undefined,
        name: draft.name.trim(),
        notes: (draft.notes || '').trim(),
        websiteUrl: (draft.websiteUrl || '').trim(),
        kind: draft.kind,
        baseUrl: (draft.baseUrl || '').trim().replace(/\/+$/, ''),
        model: primaryModel,
        modelEntries: entries,
        modelMap: draft.modelMap,
        apiKey: draft.apiKey ? draft.apiKey.trim() : undefined,
        engineId: draft.engineId || '',
        priority: Number(draft.priority) || 0,
        failover: Boolean(draft.failover),
        enabled: Boolean(draft.enabled),
        costMultiplier: Number(draft.costMultiplier) || 1
      });
      setDraft(null);
      await loadAll();
      notifyChanged();
      flash(draft.id ? '供应商已更新 ✓' : '供应商已添加 ✓');
    } catch (e: any) {
      flash(e?.message || '保存失败', false);
    }
  };

  const removeProvider = async (p: ProviderPublic) => {
    try {
      await api.providers.remove(p.id);
      setConfirmDeleteId(null);
      await loadAll();
      notifyChanged();
      flash(`已删除「${p.name}」`);
    } catch (e: any) {
      flash(e?.message || '删除失败', false);
    }
  };

  const saveMcp = async () => {
    if (!mcpDraft || !mcpDraft.name.trim()) return;
    await api.mcp.upsert(mcpDraft);
    setMcpDraft(null);
    await loadAll();
    flash('MCP 服务已保存 ✓');
  };

  const savePrompt = async () => {
    if (!promptDraft || !promptDraft.name.trim()) return;
    await api.prompts.upsert(promptDraft);
    setPromptDraft(null);
    await loadAll();
    flash('提示词预设已保存 ✓');
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal gw-modal">
        {/* 左侧导航 */}
        <aside className="gw-side">
          <div className="gw-brand">
            <span className="gw-brand-icon">⚡</span>
            <div>
              <div className="gw-brand-title">内置网关中心</div>
              <div className="gw-brand-sub">GrokBot Switch</div>
            </div>
          </div>

          <div className="gw-nav-spring" ref={gwSideRef}>
            <SpringSlidingRail containerRef={gwSideRef} activeKey={section} />
            <div className="gw-nav-group">应用与引擎</div>
            {(
              [
                ['claude', 'Claude Code', '🟠'],
                ['codex', 'Codex CLI', '🟢'],
                ['http', 'DeepSeek / HTTP', '🔵']
              ] as const
            ).map(([id, label, icon]) => (
              <button
                key={id}
                data-rail-id={id}
                type="button"
                className={`gw-nav-item ${section === id ? 'active' : ''}`}
                onClick={() => setSection(id)}
              >
                <span>{icon}</span>
                <span>{label}</span>
              </button>
            ))}

            <div className="gw-nav-group">资产与诊断</div>
            <button
              data-rail-id="mcp"
              type="button"
              className={`gw-nav-item ${section === 'mcp' ? 'active' : ''}`}
              onClick={() => setSection('mcp')}
            >
              <span>🔌</span>
              <span>MCP 服务 ({mcps.length})</span>
            </button>
            <button
              data-rail-id="prompts"
              type="button"
              className={`gw-nav-item ${section === 'prompts' ? 'active' : ''}`}
              onClick={() => setSection('prompts')}
            >
              <span>📝</span>
              <span>提示词预设 ({presets.length})</span>
            </button>
            <button
              data-rail-id="logs"
              type="button"
              className={`gw-nav-item ${section === 'logs' ? 'active' : ''}`}
              onClick={() => {
                setSection('logs');
                loadAll().catch(() => {});
              }}
            >
              <span>📊</span>
              <span>实时路由日志 ({logs.length})</span>
            </button>
          </div>

          <div className="gw-side-foot">
            <div className="gw-status-box">
              <div className="gw-status-row">
                <span className={`status-dot ${gw?.running ? 'done' : 'error'}`} />
                <span className="gw-status-text">
                  {gw?.running ? `网关运行中 :${gw.port}` : '网关已停止'}
                </span>
              </div>
              <div className="gw-status-meta">已转发 {gw?.reqCount || 0} 次请求</div>
              <button
                type="button"
                className="btn-ghost slim"
                style={{ width: '100%', marginTop: 6 }}
                onClick={async () => {
                  const next = gw?.running ? await api.gateway.stop() : await api.gateway.start();
                  setGw(next);
                }}
              >
                {gw?.running ? '停止网关' : '启动网关'}
              </button>
            </div>
            <LoadingButton
              type="button"
              className="btn-primary slim"
              loading={importing}
              style={{ width: '100%', marginTop: 8 }}
              onClick={handleImportCcSwitch}
            >
              ⬇ 从 CC Switch 一键导入
            </LoadingButton>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                className="btn-ghost slim"
                style={{ flex: 1, whiteSpace: 'nowrap', fontSize: 11, padding: '5px 6px' }}
                onClick={handleExportShare}
              >
                📤 导出配置
              </button>
              <button
                type="button"
                className="btn-ghost slim"
                style={{ flex: 1, whiteSpace: 'nowrap', fontSize: 11, padding: '5px 6px' }}
                onClick={handleImportShare}
              >
                📥 导入配置
              </button>
            </div>
          </div>
        </aside>

        {/* 右侧主内容区 */}
        <main className="gw-main" ref={gwMainRef}>
          <div className="gw-head">
            <div>
              <h3>
                {section === 'claude'
                  ? 'Claude Code 供应商'
                  : section === 'codex'
                  ? 'Codex CLI 供应商'
                  : section === 'http'
                  ? 'DeepSeek Harness / 自定义 HTTP 供应商'
                  : section === 'mcp'
                  ? 'MCP 服务管理'
                  : section === 'prompts'
                  ? '提示词与人设预设'
                  : '实时路由日志与故障转移追踪'}
              </h3>
              {(section === 'claude' || section === 'codex' || section === 'http') ? (
                <div className="gw-head-desc">{MODE_INFO[currentMode].desc}</div>
              ) : null}
            </div>
            <button className="icon-btn" onClick={onClose}>
              ×
            </button>
          </div>

          {notice ? (
            <div className={`gw-banner ${notice.ok ? 'ok' : 'err'}`}>
              <span>{notice.text}</span>
              <button className="text-btn" onClick={() => setNotice(null)}>
                关闭
              </button>
            </div>
          ) : null}

          <DirectionalStage
            activeKey={section}
            order={['claude', 'codex', 'http', 'mcp', 'prompts', 'logs']}
            style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
          >

          {section === 'claude' || section === 'codex' || section === 'http' ? (
            <>
              <div
                style={{
                  marginBottom: 10,
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border, #e4e4e7)',
                  background: 'var(--bg-soft, #f7f7f5)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(gw?.globalApi?.enabled)}
                      onChange={async (e) => {
                        const fallbackId = gw?.globalApi?.providerId || providers[0]?.id || '';
                        const next = await api.gateway.setGlobalApi({ enabled: e.target.checked, providerId: fallbackId });
                        setGw(next);
                        notifyChanged();
                        flash(e.target.checked ? '已开启全引擎共用同一条 API（支持单独覆盖）' : '已切换为各引擎独立配置 API');
                      }}
                    />
                    <span>🌐 全局统一 API（Claude · Codex · DeepSeek Harness 共用同一条）</span>
                  </label>
                  <select
                    style={{ maxWidth: 260 }}
                    disabled={!providers.length}
                    value={gw?.globalApi?.providerId || ''}
                    onChange={async (e) => {
                      const next = await api.gateway.setGlobalApi({
                        enabled: true,
                        providerId: e.target.value
                      });
                      setGw(next);
                      notifyChanged();
                      flash('已切换全局统一 API 供应商 ✓');
                    }}
                  >
                    <option value="">选择全局统一供应商…</option>
                    {providers
                      .filter((p) => p.enabled)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.kind})
                        </option>
                      ))}
                  </select>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                  {(
                    [
                      ['claude', 'Claude Code'],
                      ['codex', 'Codex CLI'],
                      ['http', 'DeepSeek Harness / HTTP']
                    ] as const
                  ).map(([k, label]) => {
                    const follows = gw?.globalApi?.enabled && (!gw?.followGlobal || gw.followGlobal[k] !== false);
                    return (
                      <button
                        key={k}
                        type="button"
                        className="btn-ghost slim"
                        style={{
                          padding: '3px 8px',
                          fontSize: 12,
                          borderColor: follows ? '#16a34a' : undefined,
                          color: follows ? '#15803d' : undefined
                        }}
                        title="点击切换「跟随全局统一」或「该引擎单独配置」"
                        onClick={async () => {
                          const nextFollow = !(gw?.followGlobal?.[k] !== false);
                          const next = await api.gateway.setFollowGlobal(k, nextFollow);
                          setGw(next);
                          notifyChanged();
                          flash(`${label} 已切换为：${nextFollow ? '跟随全局统一 API' : '本引擎单独配置'}`);
                        }}
                      >
                        {label} · {gw?.globalApi?.enabled ? (follows ? '跟随全局' : '单独配置') : '单独配置'}
                      </button>
                    );
                  })}
                  <span style={{ opacity: 0.65, padding: '2px 6px' }}>
                    🔒 Antigravity（原生通道 · 不支持统一/独立 API）
                  </span>
                </div>
              </div>
              <div className="gw-toolbar">
                <div className="gw-segmented" role="tablist">
                  {(['direct', 'route', 'aggregate'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`gw-seg-btn ${currentMode === m ? 'active' : ''}`}
                      title={MODE_INFO[m].desc}
                      onClick={() => handleModeChange(m)}
                    >
                      {MODE_INFO[m].title}
                    </button>
                  ))}
                </div>
                <div className="gw-toolbar-right">
                  <label className="gw-sync-check" title="切换供应商时自动写入 ~/.claude/settings.json 或 ~/.codex/auth.json">
                    <input
                      type="checkbox"
                      checked={Boolean(gw?.syncCli)}
                      onChange={async (e) => {
                        const next = await api.gateway.setSyncCli(e.target.checked);
                        setGw(next);
                      }}
                    />
                    <span>同步本机 CLI</span>
                  </label>
                  <button type="button" className="btn-primary slim" onClick={() => openEditor()}>
                    ＋ 添加供应商
                  </button>
                </div>
              </div>

              <div className="gw-cards">
                {filteredProviders.length === 0 ? (
                  <div className="gw-empty">
                    <div>暂无该类型的供应商</div>
                    <div className="hint">点击右上角「＋ 添加供应商」，或点击左下角「从 CC Switch 一键导入」。</div>
                  </div>
                ) : (
                  filteredProviders.map((p) => {
                    const isActive = activeProviderId === p.id;
                    const h = health[p.id];
                    const bal = balances[p.id];
                    const lat = latencies[p.id];
                    const confirming = confirmDeleteId === p.id;
                    const healthCls =
                      !h || h.state === 'unknown' ? 'muted' : h.state === 'healthy' ? 'ok' : 'err';
                    const healthLabel =
                      !h || h.state === 'unknown'
                        ? '未检测'
                        : h.state === 'healthy'
                        ? lat
                          ? `正常 · ${lat}ms`
                          : '正常'
                        : h.state === 'open'
                        ? '已熔断'
                        : `降级 (${h.failures})`;

                    return (
                      <div key={p.id} className={`gw-card ${isActive ? 'active' : ''}`}>
                        <div className="gw-card-top">
                          <div className="gw-card-title-row">
                            <span className={`status-dot ${h?.state === 'healthy' ? 'done' : h?.state === 'open' ? 'error' : ''}`} />
                            <strong className="gw-card-name">{p.name}</strong>
                            {p.notes ? <span className="gw-pill">{p.notes}</span> : null}
                            {p.source === 'cc-switch' ? <span className="gw-pill">CC Switch</span> : null}
                            {p.hasKey ? <span className="gw-pill ok">已加密存 Key</span> : <span className="gw-pill warn">无 Key</span>}
                            {p.model ? <span className="gw-pill">{p.model}</span> : null}
                          </div>
                          <div className="gw-card-badges">
                            {bal && bal.ok ? (
                              <span className={`gw-balance-pill ${bal.available ? 'ok' : 'err'}`}>
                                余额 {bal.totalBalance} {bal.currency}
                              </span>
                            ) : null}
                            <span className={`gw-health-pill ${healthCls}`}>{healthLabel}</span>
                          </div>
                        </div>

                        <div className="gw-card-url">
                          {p.baseUrl || '默认官方端点'}
                          {p.modelMap && (p.modelMap.sonnet || p.modelMap.opus)
                            ? ` · 映射: Sonnet→${p.modelMap.sonnet || p.model || '默认'} / Opus→${p.modelMap.opus || p.model || '默认'}`
                            : ''}
                        </div>

                        <div className="gw-card-actions">
                          {isActive ? (
                            <span className="gw-active-tag">● 使用中</span>
                          ) : (
                            <button type="button" className="btn-primary slim" onClick={() => handleActivate(p)}>
                              启用
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-ghost slim"
                            disabled={testingId === p.id}
                            onClick={() => handleTest(p)}
                          >
                            {testingId === p.id ? '测速中…' : '测速 / 查余额'}
                          </button>
                          {h && (h.state === 'open' || h.state === 'degraded') ? (
                            <button type="button" className="btn-ghost slim" onClick={() => handleResetHealth(p)}>
                              ↺ 重置熔断
                            </button>
                          ) : null}
                          <button type="button" className="btn-ghost slim" onClick={() => openEditor(p)}>
                            编辑
                          </button>
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                className="btn-ghost slim"
                                style={{ color: '#dc2626', fontWeight: 600 }}
                                onClick={() => removeProvider(p)}
                              >
                                确认删除
                              </button>
                              <button type="button" className="btn-ghost slim" onClick={() => setConfirmDeleteId(null)}>
                                取消
                              </button>
                            </>
                          ) : (
                            <button type="button" className="btn-ghost slim" onClick={() => setConfirmDeleteId(p.id)}>
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : null}

          {section === 'mcp' ? (
            <div className="gw-cards">
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                <button
                  type="button"
                  className="btn-primary slim"
                  onClick={() =>
                    setMcpDraft({
                      id: '',
                      name: '',
                      description: '',
                      command: '',
                      args: [],
                      url: '',
                      enabledClaude: true,
                      enabledCodex: false
                    })
                  }
                >
                  ＋ 新增 MCP 服务
                </button>
              </div>
              {mcps.length === 0 ? (
                <div className="gw-empty">暂无 MCP 服务，可新增或从 CC Switch 一键导入。</div>
              ) : (
                mcps.map((m) => (
                  <div key={m.id} className="gw-card">
                    <div className="gw-card-top">
                      <div className="gw-card-title-row">
                        <strong className="gw-card-name">{m.name}</strong>
                        {m.source === 'cc-switch' ? <span className="gw-pill">CC Switch</span> : null}
                        {m.enabledClaude ? <span className="gw-pill ok">Claude 启用</span> : null}
                        {m.enabledCodex ? <span className="gw-pill ok">Codex 启用</span> : null}
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="btn-ghost slim" onClick={() => setMcpDraft({ ...m })}>
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn-ghost slim"
                          onClick={async () => {
                            await api.mcp.remove(m.id);
                            await loadAll();
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                    <div className="gw-card-url">
                      {m.url || [m.command, ...(m.args || [])].filter(Boolean).join(' ') || m.description || '—'}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}

          {section === 'prompts' ? (
            <div className="gw-cards">
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                <button
                  type="button"
                  className="btn-primary slim"
                  onClick={() => setPromptDraft({ id: '', name: '', description: '', content: '' })}
                >
                  ＋ 新增提示词预设
                </button>
              </div>
              {presets.map((pr) => (
                <div key={pr.id} className="gw-card">
                  <div className="gw-card-top">
                    <div className="gw-card-title-row">
                      <strong className="gw-card-name">{pr.name}</strong>
                      {pr.source === 'cc-switch' ? <span className="gw-pill">CC Switch</span> : null}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="btn-ghost slim" onClick={() => setPromptDraft({ ...pr })}>
                        编辑
                      </button>
                      {!pr.id.startsWith('preset:') ? (
                        <button
                          type="button"
                          className="btn-ghost slim"
                          onClick={async () => {
                            await api.prompts.remove(pr.id);
                            await loadAll();
                          }}
                        >
                          删除
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="gw-card-url">{pr.description || pr.content.slice(0, 120)}</div>
                </div>
              ))}
            </div>
          ) : null}

          {section === 'logs' ? (
            <div className="gw-cards">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span className="hint" style={{ marginTop: 0 }}>
                  显示最近 25 次通过内置网关转发的请求与故障转移记录。
                </span>
                <button type="button" className="btn-ghost slim" onClick={() => loadAll().catch(() => {})}>
                  刷新日志
                </button>
              </div>
              {logs.length === 0 ? (
                <div className="gw-empty">暂无网关请求记录。在「路由 / 聚合」模式下发起对话即可实时追踪。</div>
              ) : (
                logs.map((lg, idx) => (
                  <div key={idx} className="gw-log-row">
                    <span className={`status-dot ${lg.status === 200 ? 'done' : 'error'}`} />
                    <span className="gw-log-time">{new Date(lg.ts).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                    <strong className="gw-log-prov">{lg.providerName}</strong>
                    <span className="gw-pill">{lg.model || '—'}</span>
                    <span className={`gw-health-pill ${lg.status === 200 ? 'ok' : 'err'}`}>
                      HTTP {lg.status} · {lg.latencyMs}ms
                    </span>
                    {lg.attempt > 1 ? <span className="gw-pill warn">故障转移 #{lg.attempt}</span> : null}
                    {lg.error ? <span className="gw-log-err">{lg.error}</span> : null}
                  </div>
                ))
              )}
            </div>
          ) : null}

          {/* 高颜值引导式「添加 / 编辑供应商」浮层（对标并超越 CC Switch） */}
          {draft ? (
            <div className="gw-submodal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDraft(null)}>
              <div className="gw-submodal gw-wizard">
                <div className="modal-head">
                  <h3>{draft.id ? '编辑供应商' : '添加供应商'}</h3>
                  <button className="icon-btn" onClick={() => setDraft(null)}>
                    ×
                  </button>
                </div>

                {/* 顶部品牌/模板切换卡 */}
                <div className="gw-tpl-banner">
                  <div className="gw-tpl-left">
                    <span className="gw-tpl-avatar" style={{ background: draft.badgeColor || '#2563eb' }}>
                      {draft.badge || (draft.name || 'AI').slice(0, 2).toUpperCase()}
                    </span>
                    <div>
                      <div className="gw-tpl-name">{draft.name || '自定义供应商'}</div>
                      <div className="gw-tpl-url">{draft.websiteUrl || draft.baseUrl || '选择上方模板快速填充'}</div>
                    </div>
                  </div>
                  <button type="button" className="btn-ghost slim" onClick={() => setTplPickerOpen((v) => !v)}>
                    {tplPickerOpen ? '收起模板' : '更换模板'}
                  </button>
                </div>

                {tplPickerOpen ? (
                  <div className="gw-presets-bar">
                    {PRESET_TEMPLATES.map((tpl) => (
                      <button key={tpl.id} type="button" className="gw-preset-chip" onClick={() => applyTemplate(tpl)}>
                        {tpl.label}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="gw-form">
                  <div className="gw-grid-2">
                    <label className="field">
                      <span>
                        名称 <em className="req">*</em>
                      </span>
                      <input
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        placeholder="例如 DeepSeek"
                      />
                    </label>
                    <label className="field">
                      <span>备注</span>
                      <input
                        value={draft.notes || ''}
                        onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                        placeholder="例如：公司专用账号 / 备用节点"
                      />
                    </label>
                  </div>

                  <div className="gw-grid-2">
                    <label className="field">
                      <span>类型</span>
                      <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>
                        <option value="claude">Claude Code</option>
                        <option value="codex">Codex CLI</option>
                        <option value="openai-http">OpenAI 兼容 HTTP</option>
                        <option value="anthropic-http">Anthropic 兼容 HTTP</option>
                        <option value="custom-cli">自定义 CLI</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>官网链接</span>
                      <input
                        value={draft.websiteUrl || ''}
                        onChange={(e) => setDraft({ ...draft, websiteUrl: e.target.value })}
                        placeholder="https://platform.deepseek.com"
                      />
                    </label>
                  </div>

                  <div className="field">
                    <div className="gw-field-head">
                      <span>
                        API Key <em className="req">*</em>
                      </span>
                      {(draft.apiKeyUrl || draft.websiteUrl) ? (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => api.app.openExternal(draft.apiKeyUrl || draft.websiteUrl)}
                        >
                          获取 API Key ↗
                        </button>
                      ) : null}
                    </div>
                    <input
                      type="password"
                      value={draft.apiKey || ''}
                      onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                      placeholder={
                        draft.hasKey
                          ? `已加密保存 ${draft.keyPreview || ''}，留空保持不变`
                          : '只需要填这里，密钥将加密存入本机 secrets.json'
                      }
                    />
                  </div>

                  <div className="field">
                    <div className="gw-field-head">
                      <span>
                        API 请求地址 <em className="req">*</em>{' '}
                        <HelpTip tip="填写供应商接口根地址（如 https://api.deepseek.com 或 https://api.deepseek.com/anthropic），保存时会自动规范化末尾斜杠。" />
                      </span>
                      <button
                        type="button"
                        className="text-btn"
                        disabled={probeState?.loading}
                        onClick={handleProbeDraft}
                      >
                        {probeState?.loading ? '⚡ 测速中…' : '⚡ 测速与连通性'}
                      </button>
                    </div>
                    <input
                      value={draft.baseUrl || ''}
                      onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                      placeholder="https://api.deepseek.com/anthropic"
                    />
                    {probeState && !probeState.loading && probeState.text ? (
                      <div className={`gw-probe-msg ${probeState.ok ? 'ok' : 'err'}`}>{probeState.text}</div>
                    ) : null}
                  </div>

                  {/* 模型列表 + 一键拉取 */}
                  <div className="field">
                    <div className="gw-field-head">
                      <span>
                        模型列表{' '}
                        <HelpTip tip="支持一键从上游 /v1/models 拉取可用模型，或手动添加多个候选模型与默认思考等级。" />
                      </span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="text-btn"
                          disabled={fetchingModels}
                          onClick={handleFetchModels}
                        >
                          {fetchingModels ? '获取中…' : '⬇ 获取模型列表'}
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() =>
                            setDraft((d: any) => ({
                              ...d,
                              modelEntries: [...(d.modelEntries || []), { label: '', model: '', effort: 'high' }]
                            }))
                          }
                        >
                          ＋ 手动添加
                        </button>
                      </div>
                    </div>

                    <div className="gw-model-rows">
                      {(draft.modelEntries || []).map((me: any, idx: number) => (
                        <div key={idx} className="gw-model-row">
                          <input
                            value={me.label || ''}
                            placeholder="菜单显示名"
                            onChange={(e) => {
                              const next = [...draft.modelEntries];
                              next[idx] = { ...me, label: e.target.value };
                              setDraft({ ...draft, modelEntries: next });
                            }}
                          />
                          <input
                            value={me.model || ''}
                            placeholder="实际请求模型 ID"
                            onChange={(e) => {
                              const next = [...draft.modelEntries];
                              next[idx] = { ...me, model: e.target.value };
                              setDraft({
                                ...draft,
                                model: idx === 0 ? e.target.value : draft.model,
                                modelEntries: next
                              });
                            }}
                          />
                          <select
                            value={me.effort || 'high'}
                            onChange={(e) => {
                              const next = [...draft.modelEntries];
                              next[idx] = { ...me, effort: e.target.value };
                              setDraft({ ...draft, modelEntries: next });
                            }}
                          >
                            <option value="low">浅 (low)</option>
                            <option value="medium">中 (medium)</option>
                            <option value="high">深 (high)</option>
                          </select>
                          <button
                            type="button"
                            className="icon-btn"
                            title="移除此模型"
                            onClick={() => {
                              const next = draft.modelEntries.filter((_: any, i: number) => i !== idx);
                              setDraft({ ...draft, modelEntries: next });
                            }}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {(draft.kind === 'claude' || draft.kind === 'anthropic-http') ? (
                    <div className="field-row">
                      <label className="field">
                        <span>Sonnet 映射</span>
                        <input
                          value={draft.modelMap?.sonnet || ''}
                          onChange={(e) =>
                            setDraft({ ...draft, modelMap: { ...(draft.modelMap || {}), sonnet: e.target.value } })
                          }
                          placeholder="deepseek-chat"
                        />
                      </label>
                      <label className="field">
                        <span>Opus 映射</span>
                        <input
                          value={draft.modelMap?.opus || ''}
                          onChange={(e) =>
                            setDraft({ ...draft, modelMap: { ...(draft.modelMap || {}), opus: e.target.value } })
                          }
                          placeholder="deepseek-reasoner"
                        />
                      </label>
                      <label className="field">
                        <span>Haiku 映射</span>
                        <input
                          value={draft.modelMap?.haiku || ''}
                          onChange={(e) =>
                            setDraft({ ...draft, modelMap: { ...(draft.modelMap || {}), haiku: e.target.value } })
                          }
                          placeholder="deepseek-chat"
                        />
                      </label>
                    </div>
                  ) : null}

                  {draft.kind === 'custom-cli' ? (
                    <label className="field">
                      <span>关联自定义引擎</span>
                      <select value={draft.engineId || ''} onChange={(e) => setDraft({ ...draft, engineId: e.target.value })}>
                        <option value="">不关联</option>
                        {customEngines.map((ce) => (
                          <option key={ce.id} value={ce.id}>
                            {ce.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  <div className="field-row">
                    <label className="field">
                      <span>
                        优先级 <HelpTip tip="聚合故障转移模式下，数字越小越优先尝试。" />
                      </span>
                      <input
                        type="number"
                        value={draft.priority}
                        onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
                      />
                    </label>
                    <label className="field">
                      <span>
                        成本倍率 <HelpTip tip="用于用量账本按倍率折算实际花费（默认 1.0）。" />
                      </span>
                      <input
                        type="number"
                        step="0.1"
                        value={draft.costMultiplier ?? 1}
                        onChange={(e) => setDraft({ ...draft, costMultiplier: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                </div>

                <div className="modal-foot">
                  <button className="btn-ghost" onClick={() => setDraft(null)}>
                    取消
                  </button>
                  <button className="btn-primary" onClick={saveProvider}>
                    保存供应商
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {mcpDraft ? (
            <div className="gw-submodal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setMcpDraft(null)}>
              <div className="gw-submodal">
                <div className="modal-head">
                  <h3>{mcpDraft.id ? '编辑 MCP 服务' : '新增 MCP 服务'}</h3>
                  <button className="icon-btn" onClick={() => setMcpDraft(null)}>
                    ×
                  </button>
                </div>
                <div className="gw-form">
                  <label className="field">
                    <span>名称</span>
                    <input value={mcpDraft.name} onChange={(e) => setMcpDraft({ ...mcpDraft, name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>命令（或留空填 URL）</span>
                    <input
                      value={mcpDraft.command || ''}
                      onChange={(e) => setMcpDraft({ ...mcpDraft, command: e.target.value })}
                      placeholder="npx"
                    />
                  </label>
                  <label className="field">
                    <span>URL（SSE / HTTP MCP 可选）</span>
                    <input value={mcpDraft.url || ''} onChange={(e) => setMcpDraft({ ...mcpDraft, url: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>描述</span>
                    <input
                      value={mcpDraft.description || ''}
                      onChange={(e) => setMcpDraft({ ...mcpDraft, description: e.target.value })}
                    />
                  </label>
                </div>
                <div className="modal-foot">
                  <button className="btn-ghost" onClick={() => setMcpDraft(null)}>
                    取消
                  </button>
                  <button className="btn-primary" onClick={saveMcp}>
                    保存
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {promptDraft ? (
            <div className="gw-submodal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setPromptDraft(null)}>
              <div className="gw-submodal">
                <div className="modal-head">
                  <h3>{promptDraft.id ? '编辑提示词预设' : '新增提示词预设'}</h3>
                  <button className="icon-btn" onClick={() => setPromptDraft(null)}>
                    ×
                  </button>
                </div>
                <div className="gw-form">
                  <label className="field">
                    <span>名称</span>
                    <input
                      value={promptDraft.name}
                      onChange={(e) => setPromptDraft({ ...promptDraft, name: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>简介</span>
                    <input
                      value={promptDraft.description || ''}
                      onChange={(e) => setPromptDraft({ ...promptDraft, description: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>提示词正文</span>
                    <textarea
                      rows={4}
                      value={promptDraft.content || ''}
                      onChange={(e) => setPromptDraft({ ...promptDraft, content: e.target.value })}
                    />
                  </label>
                </div>
                <div className="modal-foot">
                  <button className="btn-ghost" onClick={() => setPromptDraft(null)}>
                    取消
                  </button>
                  <button className="btn-primary" onClick={savePrompt}>
                    保存
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          </DirectionalStage>
        </main>
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import {
  Bot,
  CustomEngine,
  LocalOllamaModel,
  LocalOllamaStatus,
  LocalOpenAIEndpoint
} from '../types';
import { emitToast } from './BentoOverlayHost';
import { silentConfirm } from './SilentDialog';
import {
  AnimatedNumber,
  BentoSkeleton,
  DirectionalStage,
  LoadingButton,
  SpringTabs,
  useSmoothWheelScroll
} from './NotionMotion';

export type LmTab = 'assets' | 'pull' | 'tune';

interface Props {
  bots: Bot[];
  customEngines: CustomEngine[];
  initialTab?: LmTab;
  onBindSuccess: (payload: { bot: Bot; bots: Bot[]; settings: any }) => void;
  onClose: () => void;
}

interface PullProgress {
  pullId: string;
  name: string;
  phase: 'starting' | 'downloading' | 'done' | 'cancelled' | 'error';
  status: string;
  completed: number;
  total: number;
  percent: number;
  error?: string;
}

interface BenchmarkResult {
  name: string;
  ttftMs: number;
  totalMs: number;
  loadMs: number;
  evalCount: number;
  tokensPerSec: number;
  preview: string;
}

interface ModelShowInfo {
  name: string;
  modelfile: string;
  parameters: string;
  template: string;
  system: string;
  contextLength: number | null;
}

const FEATURED_MODELS = [
  {
    name: 'qwen3:8b',
    category: '推理/通用',
    sizeHint: '5.2 GB',
    desc: '最新通义千问 3 代 8B 均衡版，中文理解与深度推理表现突出。'
  },
  {
    name: 'qwen3:4b',
    category: '轻量极速',
    sizeHint: '2.6 GB',
    desc: '8GB 显存或轻薄本首选，响应极快、日常问答与摘要零压力。'
  },
  {
    name: 'deepseek-r1:8b',
    category: '深度思考',
    sizeHint: '4.9 GB',
    desc: '专注数学、逻辑与多步推理的蒸馏版思维链模型。'
  },
  {
    name: 'qwen2.5-coder:7b',
    category: '编程开发',
    sizeHint: '4.7 GB',
    desc: '代码补全、重构与单元测试专项优化，适合本地代码辅助。'
  },
  {
    name: 'qwen2.5vl:7b',
    category: '视觉多模态',
    sizeHint: '6.0 GB',
    desc: '支持图片理解、截图解析与表格 OCR 的本地视觉模型。'
  },
  {
    name: 'nomic-embed-text',
    category: '语义嵌入',
    sizeHint: '274 MB',
    desc: '超轻量高精度文本向量嵌入模型，适合本地 RAG 与知识检索。'
  }
];

function fmtBytes(bytes?: number): string {
  const b = Number(bytes || 0);
  if (!b || b <= 0) return '0 B';
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(0)} MB`;
  return `${Math.round(b / 1024)} KB`;
}

function classifyModel(m: LocalOllamaModel): string {
  const n = `${m.name} ${m.family || ''}`.toLowerCase();
  if (/embed|bge|minilm|nomic/.test(n)) return 'embed';
  if (/coder|codellama|starcoder|devstral/.test(n)) return 'code';
  if (/r1|qwq|reason|think/.test(n)) return 'reason';
  if (/vl|vision|llava|minicpm-v/.test(n)) return 'vision';
  return 'general';
}

export function LocalModelsModal({
  bots,
  customEngines,
  initialTab = 'assets',
  onBindSuccess,
  onClose
}: Props) {
  const [tab, setTab] = useState<LmTab>(initialTab);
  const [baseUrl, setBaseUrl] = useState<string>(() => {
    const existingOllama = customEngines.find(
      (e) => e.type === 'openai-http' && /11434|ollama/i.test(`${e.name} ${e.baseUrl || ''}`)
    );
    if (existingOllama?.baseUrl) {
      return existingOllama.baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '');
    }
    return 'http://127.0.0.1:11434';
  });

  const [status, setStatus] = useState<LocalOllamaStatus | null>(null);
  const [endpoints, setEndpoints] = useState<LocalOpenAIEndpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [startingService, setStartingService] = useState(false);

  const [search, setSearch] = useState('');
  const [filterCat, setFilterCat] = useState<'all' | 'running' | 'code' | 'reason' | 'embed'>('all');

  const [busyModel, setBusyModel] = useState<string | null>(null);
  const [bindTargetModel, setBindTargetModel] = useState<string | null>(null);
  const [bindBotId, setBindBotId] = useState<string>('__new__');
  const [binding, setBinding] = useState(false);

  const [pullName, setPullName] = useState('');
  const [pullState, setPullState] = useState<PullProgress | null>(null);

  const [selectedModel, setSelectedModel] = useState<string>('');
  const [showInfo, setShowInfo] = useState<ModelShowInfo | null>(null);
  const [loadingShow, setLoadingShow] = useState(false);

  const [numCtx, setNumCtx] = useState<number>(8192);
  const [temperature, setTemperature] = useState<number>(0.7);
  const [systemPrompt, setSystemPrompt] = useState<string>('');
  const [benchPrompt, setBenchPrompt] = useState<string>(
    '请用 3 句话概括什么是本地大语言模型推理量化（如 Q4_K_M）。'
  );
  const [benching, setBenching] = useState(false);
  const [benchResult, setBenchResult] = useState<BenchmarkResult | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  useSmoothWheelScroll(bodyRef, true);

  const refreshAll = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [ol, eps] = await Promise.all([
          api.localModels.probeOllama(baseUrl),
          api.localModels.probeEndpoints([baseUrl])
        ]);
        setStatus(ol);
        setEndpoints(Array.isArray(eps) ? eps : []);
        if (ol?.models?.length && !selectedModel) {
          setSelectedModel(ol.models[0].name);
        }
      } catch (e: any) {
        if (!silent) emitToast(e?.message || '探测本地模型服务失败', 'error');
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, selectedModel]
  );

  useEffect(() => {
    refreshAll(false);
  }, []);

  useEffect(() => {
    const off = api.onEvent?.((evt: any) => {
      if (evt?.type === 'local-model-pull') {
        setPullState({
          pullId: evt.pullId,
          name: evt.name,
          phase: evt.phase || 'downloading',
          status: evt.status || '下载中…',
          completed: Number(evt.completed || 0),
          total: Number(evt.total || 0),
          percent: Number(evt.percent || 0),
          error: evt.error
        });
        if (evt.phase === 'done') {
          emitToast(`模型 ${evt.name} 拉取完成`, 'ok');
          refreshAll(true);
        } else if (evt.phase === 'error') {
          emitToast(evt.error || `拉取 ${evt.name} 失败`, 'error');
        }
      }
    });
    return () => {
      if (typeof off === 'function') off();
    };
  }, [refreshAll]);

  // 切换模型时同步读取已保存的 customEngine 参数 + 调用 /api/show
  useEffect(() => {
    if (!selectedModel || tab !== 'tune') return;
    const matchedEngine = customEngines.find(
      (e) =>
        e.type === 'openai-http' &&
        e.model === selectedModel &&
        /11434|ollama/i.test(`${e.name} ${e.baseUrl || ''}`)
    );
    if (matchedEngine) {
      setNumCtx(Number(matchedEngine.localOptions?.num_ctx || 8192));
      setTemperature(
        Number.isFinite(Number(matchedEngine.localOptions?.temperature))
          ? Number(matchedEngine.localOptions?.temperature)
          : 0.7
      );
      setSystemPrompt(matchedEngine.systemPrompt || '');
    }
    if (!status?.running) return;
    let cancelled = false;
    setLoadingShow(true);
    api.localModels
      .show(baseUrl, selectedModel)
      .then((res: ModelShowInfo) => {
        if (!cancelled) {
          setShowInfo(res);
          if (!matchedEngine && res.contextLength) {
            setNumCtx(Math.min(32768, Math.max(2048, res.contextLength)));
          }
          if (!matchedEngine && res.system) {
            setSystemPrompt(res.system);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setShowInfo(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingShow(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedModel, tab, status?.running, baseUrl, customEngines]);

  const handleStartOrRestart = async () => {
    setStartingService(true);
    try {
      const res = status?.running
        ? await api.localModels.restartOllama(baseUrl)
        : await api.localModels.startOllama(baseUrl);
      if (res) setStatus(res);
      if (res?.ok && res?.running) {
        emitToast(
          status?.running ? 'Ollama 服务已重启就绪' : 'Ollama 服务已启动就绪',
          'ok'
        );
        refreshAll(true);
      } else {
        emitToast(res?.error || '未能拉起 Ollama 服务', 'error');
      }
    } catch (e: any) {
      emitToast(e?.message || '操作 Ollama 失败', 'error');
    } finally {
      setStartingService(false);
    }
  };

  const handleWarmupOrUnload = async (m: LocalOllamaModel) => {
    setBusyModel(m.name);
    try {
      if (m.isRunning) {
        await api.localModels.unload(baseUrl, m.name);
        emitToast(`已卸载 ${m.name}，释放显存`, 'ok');
      } else {
        const res = await api.localModels.warmup(baseUrl, m.name, '10m');
        emitToast(
          `${m.name} 预热加载完成 (${(res.durationMs / 1000).toFixed(1)}s)`,
          'ok'
        );
      }
      await refreshAll(true);
    } catch (e: any) {
      emitToast(e?.message || '显存操作失败', 'error');
    } finally {
      setBusyModel(null);
    }
  };

  const handleDeleteModel = async (m: LocalOllamaModel) => {
    const ok = await silentConfirm({
      title: '删除本地模型',
      message: `确定要从磁盘永久删除模型「${m.name}」（约 ${fmtBytes(m.size)}）吗？此操作不可撤销。`,
      confirmLabel: '确认删除',
      cancelLabel: '取消',
      danger: true
    });
    if (!ok) return;
    setBusyModel(m.name);
    try {
      await api.localModels.remove(baseUrl, m.name);
      emitToast(`已删除本地模型 ${m.name}`, 'ok');
      if (selectedModel === m.name) setSelectedModel('');
      await refreshAll(true);
    } catch (e: any) {
      emitToast(e?.message || '删除模型失败', 'error');
    } finally {
      setBusyModel(null);
    }
  };

  const handlePull = async (nameOverride?: string) => {
    const target = String(nameOverride || pullName).trim();
    if (!target) {
      emitToast('请输入或选择要拉取的模型名称', 'info');
      return;
    }
    if (!status?.running) {
      emitToast('请先启动本机 Ollama 服务后再拉取模型', 'error');
      return;
    }
    setPullName(target);
    const pullId = `pull-${Date.now()}`;
    setPullState({
      pullId,
      name: target,
      phase: 'starting',
      status: '正在准备下载…',
      completed: 0,
      total: 0,
      percent: 0
    });
    try {
      await api.localModels.pull(baseUrl, target, pullId);
    } catch (e: any) {
      emitToast(e?.message || '拉取失败', 'error');
    }
  };

  const handleCancelPull = async () => {
    if (!pullState?.pullId) return;
    await api.localModels.cancelPull(pullState.pullId);
    setPullState((prev) => (prev ? { ...prev, phase: 'cancelled', status: '已取消' } : null));
  };

  const handleBindAndChat = async (modelName: string, useTuneOptions = false) => {
    setBinding(true);
    try {
      const res = await api.localModels.bindBot({
        baseUrl,
        model: modelName,
        botId: bindBotId === '__new__' ? undefined : bindBotId,
        ...(useTuneOptions ? { systemPrompt, numCtx, temperature } : {})
      });
      if (res?.ok) {
        emitToast(
          `已绑定「${modelName}」到 ${res.bot.name}，即将进入对话`,
          'ok'
        );
        onBindSuccess(res);
      }
    } catch (e: any) {
      emitToast(e?.message || '绑定模型失败', 'error');
    } finally {
      setBinding(false);
    }
  };

  const handleBenchmark = async (modelName: string) => {
    if (!modelName || !status?.running) return;
    setBenching(true);
    setBenchResult(null);
    try {
      const res = await api.localModels.benchmark(baseUrl, modelName, benchPrompt, {
        numCtx,
        temperature
      });
      if (res?.ok) {
        setBenchResult(res);
        emitToast(`测速完成：${res.tokensPerSec} tok/s`, 'ok');
      }
    } catch (e: any) {
      emitToast(e?.message || '测速失败', 'error');
    } finally {
      setBenching(false);
    }
  };

  const models = status?.models || [];
  const totalBytes = useMemo(() => models.reduce((sum, m) => sum + (m.size || 0), 0), [models]);
  const runningCount = models.filter((m) => m.isRunning).length;
  const onlineEndpointsCount = endpoints.filter((e) => e.online).length;
  const installedSet = useMemo(() => new Set(models.map((m) => m.name)), [models]);

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      if (filterCat === 'running' && !m.isRunning) return false;
      if (filterCat === 'code' && classifyModel(m) !== 'code') return false;
      if (filterCat === 'reason' && classifyModel(m) !== 'reason') return false;
      if (filterCat === 'embed' && classifyModel(m) !== 'embed') return false;
      if (q && !m.name.toLowerCase().includes(q) && !(m.family || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [models, search, filterCat]);

  const singleBots = useMemo(
    () => bots.filter((b) => b.kind !== 'group' && !b.hidden),
    [bots]
  );

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal lm-modal" onClick={(e) => e.stopPropagation()}>
      <header className="lm-topbar">
        <div className="lm-brand-group">
          <div className="lm-brand-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
              <rect x="3.5" y="3.5" width="13" height="13" rx="3" />
              <rect x="7.2" y="7.2" width="5.6" height="5.6" rx="1.2" />
              <path d="M7 1.5v2M13 1.5v2M7 16.5v2M13 16.5v2M1.5 7h2M1.5 13h2M16.5 7h2M16.5 13h2" strokeLinecap="round" />
            </svg>
          </div>
          <div className="lm-wordmark">
            <strong>本地模型管理工作台</strong>
            <small>Ollama · LM Studio · vLLM · 本地私有推理闭环</small>
          </div>
          <span className={`lm-status-pill ${status?.running ? 'is-online' : 'is-offline'}`}>
            <i className="lm-status-dot" />
            {status?.running
              ? `Ollama ${status.version || ''} · ${status.latencyMs}ms`
              : 'Ollama 离线'}
          </span>
        </div>

        <SpringTabs<LmTab>
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'assets', label: '模型资产' },
            { id: 'pull', label: '拉取中心' },
            { id: 'tune', label: '测速与调参' }
          ]}
        />

        <div className="lm-top-actions">
          <div className="lm-endpoint-input-wrap">
            <input
              type="text"
              className="lm-endpoint-input"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:11434"
              title="Ollama 服务地址"
            />
            <button
              type="button"
              className="lm-btn-ghost"
              onClick={() => refreshAll(false)}
              disabled={loading}
              title="重新探测本机服务与端点"
            >
              {loading ? '探测中…' : '探测'}
            </button>
          </div>

          <LoadingButton
            className="lm-btn-primary"
            loading={startingService}
            onClick={handleStartOrRestart}
          >
            {status?.running ? '重启服务' : '启动 Ollama'}
          </LoadingButton>

          <button type="button" className="lm-close-btn" onClick={onClose} title="关闭 (Esc)">
            ×
          </button>
        </div>
      </header>

      {/* Bento Telemetry Strip */}
      <div className="lm-telemetry-strip">
        <div className="lm-kpi-chip">
          <span>已安装模型</span>
          <strong className="nm-tabular">
            <AnimatedNumber value={models.length} />
          </strong>
        </div>
        <div className="lm-kpi-chip">
          <span>显存驻留 RUN</span>
          <strong className="nm-tabular" style={{ color: runningCount > 0 ? '#10b981' : undefined }}>
            <AnimatedNumber value={runningCount} />
          </strong>
        </div>
        <div className="lm-kpi-chip">
          <span>本地磁盘占用</span>
          <strong className="nm-tabular">{fmtBytes(totalBytes)}</strong>
        </div>
        <div className="lm-kpi-chip">
          <span>本机推理端点在线</span>
          <strong className="nm-tabular">
            <AnimatedNumber value={onlineEndpointsCount} /> / {endpoints.length || 4}
          </strong>
        </div>
      </div>

      <div className="lm-body" ref={bodyRef}>
        <DirectionalStage activeKey={tab} order={['assets', 'pull', 'tune']}>
          {tab === 'assets' && (
            <div className="lm-tab-pane">
              {/* OpenAI-Compatible Local Endpoints Discovery Bar */}
              <div className="lm-endpoints-bar">
                <span className="lm-section-lbl">本机推理端点探测</span>
                <div className="lm-endpoints-pills">
                  {endpoints.map((ep) => (
                    <div
                      key={ep.id}
                      className={`lm-ep-pill ${ep.online ? 'is-online' : 'is-offline'}`}
                      title={`${ep.baseUrl}${ep.online ? ` · ${ep.latencyMs}ms · ${ep.models.length} 模型` : ' · 未检测到运行'}`}
                      onClick={() => {
                        if (ep.kind === 'ollama') {
                          setBaseUrl(ep.baseUrl.replace(/\/v1$/i, ''));
                        } else if (ep.online && ep.models.length > 0) {
                          setBindTargetModel(ep.models[0]);
                        }
                      }}
                    >
                      <span className="lm-ep-dot" />
                      <span className="lm-ep-name">{ep.name}</span>
                      <span className="lm-ep-meta nm-tabular">
                        {ep.online ? `${ep.latencyMs}ms (${ep.models.length})` : '离线'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Filter & Search Toolbar */}
              <div className="lm-toolbar">
                <input
                  type="text"
                  className="lm-search-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索本地模型名称或家族（如 qwen3、deepseek、coder）…"
                />
                <div className="lm-filter-pills">
                  {(
                    [
                      ['all', '全部'],
                      ['running', '运行中'],
                      ['reason', '推理'],
                      ['code', '编程'],
                      ['embed', '嵌入']
                    ] as const
                  ).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      className={`lm-filter-btn ${filterCat === id ? 'is-active' : ''}`}
                      onClick={() => setFilterCat(id)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {loading && !status ? (
                <div className="lm-cards-grid">
                  <BentoSkeleton variant="card" />
                  <BentoSkeleton variant="card" />
                  <BentoSkeleton variant="card" />
                  <BentoSkeleton variant="card" />
                </div>
              ) : !status?.running ? (
                <div className="lm-empty-card">
                  <div className="lm-empty-badge">离线</div>
                  <h3>未检测到运行中的 Ollama 服务</h3>
                  <p>
                    {status?.cliInstalled
                      ? `已检测到本机安装路径：${status.exePath}。点击下方按钮即可后台拉起服务，或检查上方端口地址。`
                      : '当前机器暂未检测到运行中的 Ollama（默认 11434 端口）。若尚未安装 Ollama，可前往官网下载安装。'}
                  </p>
                  <div className="lm-empty-actions">
                    {status?.cliInstalled ? (
                      <LoadingButton
                        className="lm-btn-primary"
                        loading={startingService}
                        onClick={handleStartOrRestart}
                      >
                        一键启动 Ollama 服务
                      </LoadingButton>
                    ) : (
                      <button
                        type="button"
                        className="lm-btn-primary"
                        onClick={() => api.app.openExternal('https://ollama.com')}
                      >
                        前往 Ollama 官网下载
                      </button>
                    )}
                    <button type="button" className="lm-btn-ghost" onClick={() => refreshAll(false)}>
                      重新探测端口
                    </button>
                  </div>
                </div>
              ) : filteredModels.length === 0 ? (
                <div className="lm-empty-card">
                  <h3>{models.length === 0 ? '暂无已安装的本地模型' : '没有匹配的本地模型'}</h3>
                  <p>
                    {models.length === 0
                      ? 'Ollama 服务已在线，点击「前往拉取中心」即可一键下载 Qwen3、DeepSeek-R1 等热门本地模型。'
                      : '请尝试清空搜索词或切换分类筛选条件。'}
                  </p>
                  {models.length === 0 ? (
                    <div className="lm-empty-actions">
                      <button type="button" className="lm-btn-primary" onClick={() => setTab('pull')}>
                        前往拉取中心 →
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="lm-cards-grid">
                  {filteredModels.map((m) => {
                    const isBusy = busyModel === m.name;
                    const isBindingThis = bindTargetModel === m.name;
                    const sizeRatio = totalBytes > 0 ? Math.max(4, Math.round((m.size / totalBytes) * 100)) : 0;
                    return (
                      <div key={m.name} className={`lm-model-card ${m.isRunning ? 'is-running' : ''}`}>
                        <div className="lm-model-head">
                          <div className="lm-model-title-wrap">
                            <strong className="lm-model-name" title={m.name}>
                              {m.name}
                            </strong>
                            {m.isRunning ? (
                              <span className="lm-run-badge">
                                <i /> RUN · {fmtBytes(m.sizeVram || m.size)}
                              </span>
                            ) : (
                              <span className="lm-idle-badge">待机</span>
                            )}
                          </div>
                          <span className="lm-size-num nm-tabular">{fmtBytes(m.size)}</span>
                        </div>

                        <div className="lm-model-meta">
                          {m.family ? <span className="lm-meta-tag">{m.family}</span> : null}
                          {m.parameterSize ? <span className="lm-meta-tag">{m.parameterSize}</span> : null}
                          {m.quantization ? <span className="lm-meta-tag">{m.quantization}</span> : null}
                          <span className="lm-meta-tag">占比 {sizeRatio}%</span>
                        </div>

                        <div className="lm-size-bar">
                          <div className="lm-size-fill" style={{ width: `${sizeRatio}%` }} />
                        </div>

                        <div className="lm-model-actions">
                          <button
                            type="button"
                            className="lm-act-btn"
                            disabled={isBusy}
                            onClick={() => handleWarmupOrUnload(m)}
                            title={m.isRunning ? '从显存卸载（keep_alive: 0）' : '加载到显存预热'}
                          >
                            {isBusy ? '处理中…' : m.isRunning ? '卸载显存' : '预热加载'}
                          </button>
                          <button
                            type="button"
                            className="lm-act-btn"
                            onClick={() => {
                              setSelectedModel(m.name);
                              setTab('tune');
                              handleBenchmark(m.name);
                            }}
                          >
                            测速
                          </button>
                          <button
                            type="button"
                            className="lm-act-btn"
                            onClick={() => {
                              setSelectedModel(m.name);
                              setTab('tune');
                            }}
                          >
                            调参
                          </button>
                          <button
                            type="button"
                            className="lm-act-btn is-accent"
                            onClick={() => setBindTargetModel(isBindingThis ? null : m.name)}
                          >
                            绑定开聊
                          </button>
                          <button
                            type="button"
                            className="lm-act-btn is-icon"
                            title="复制模型 ID"
                            onClick={() => {
                              navigator.clipboard?.writeText(m.name);
                              emitToast(`已复制 ${m.name}`, 'info');
                            }}
                          >
                            复制
                          </button>
                          <button
                            type="button"
                            className="lm-act-btn is-danger"
                            disabled={isBusy}
                            onClick={() => handleDeleteModel(m)}
                          >
                            删除
                          </button>
                        </div>

                        {isBindingThis ? (
                          <div className="lm-bind-drawer">
                            <select
                              className="lm-bind-select"
                              value={bindBotId}
                              onChange={(e) => setBindBotId(e.target.value)}
                            >
                              <option value="__new__">＋ 新建独立单聊 Bot（Ollama · {m.name}）</option>
                              {singleBots.map((b) => (
                                <option key={b.id} value={b.id}>
                                  覆盖绑定到：{b.name}
                                </option>
                              ))}
                            </select>
                            <LoadingButton
                              className="lm-btn-primary"
                              loading={binding}
                              onClick={() => handleBindAndChat(m.name, false)}
                            >
                              确定并开聊
                            </LoadingButton>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'pull' && (
            <div className="lm-tab-pane">
              <div className="lm-pull-box">
                <div className="lm-pull-input-row">
                  <input
                    type="text"
                    className="lm-pull-input"
                    value={pullName}
                    onChange={(e) => setPullName(e.target.value)}
                    placeholder="输入 Ollama 模型 Tag，例如 qwen3:8b、deepseek-r1:14b、llama3.2:3b…"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handlePull();
                    }}
                  />
                  <LoadingButton
                    className="lm-btn-primary"
                    loading={pullState?.phase === 'starting' || pullState?.phase === 'downloading'}
                    onClick={() => handlePull()}
                  >
                    拉取模型
                  </LoadingButton>
                </div>

                {pullState ? (
                  <div className={`lm-pull-progress phase-${pullState.phase}`}>
                    <div className="lm-pull-prog-head">
                      <strong>{pullState.name}</strong>
                      <span className="lm-pull-prog-status">{pullState.status}</span>
                      <span className="lm-pull-prog-pct nm-tabular">
                        {pullState.total > 0
                          ? `${fmtBytes(pullState.completed)} / ${fmtBytes(pullState.total)} (${pullState.percent}%)`
                          : `${pullState.percent}%`}
                      </span>
                      {(pullState.phase === 'starting' || pullState.phase === 'downloading') ? (
                        <button type="button" className="lm-act-btn is-danger" onClick={handleCancelPull}>
                          取消
                        </button>
                      ) : null}
                    </div>
                    <div className="lm-pull-bar-track">
                      <div
                        className="lm-pull-bar-fill"
                        style={{ width: `${Math.max(3, pullState.percent)}%` }}
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="lm-section-lbl" style={{ marginTop: 14 }}>
                精选本地模型推荐（一键拉取）
              </div>
              <div className="lm-featured-grid">
                {FEATURED_MODELS.map((fm) => {
                  const installed = installedSet.has(fm.name);
                  return (
                    <div key={fm.name} className="lm-featured-card">
                      <div className="lm-featured-head">
                        <strong>{fm.name}</strong>
                        <span className="lm-meta-tag">{fm.category}</span>
                        <span className="lm-size-num nm-tabular">{fm.sizeHint}</span>
                      </div>
                      <p>{fm.desc}</p>
                      <div className="lm-featured-foot">
                        {installed ? (
                          <button
                            type="button"
                            className="lm-act-btn is-accent"
                            onClick={() => {
                              setSelectedModel(fm.name);
                              setTab('tune');
                            }}
                          >
                            已安装 · 去测速/调参
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="lm-btn-ghost"
                            onClick={() => handlePull(fm.name)}
                          >
                            ↓ 一键拉取
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'tune' && (
            <div className="lm-tab-pane lm-tune-layout">
              <div className="lm-tune-col">
                <div className="lm-tune-card">
                  <div className="lm-tune-card-head">
                    <h4>选择模型与运行参数预设</h4>
                    <select
                      className="lm-bind-select"
                      value={selectedModel}
                      onChange={(e) => setSelectedModel(e.target.value)}
                    >
                      {models.length === 0 ? (
                        <option value="">暂无已安装模型</option>
                      ) : (
                        models.map((m) => (
                          <option key={m.name} value={m.name}>
                            {m.name} ({fmtBytes(m.size)})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="lm-form-row">
                    <label>
                      <span>上下文窗口（num_ctx）</span>
                      <strong className="nm-tabular">{numCtx}</strong>
                    </label>
                    <div className="lm-ctx-presets">
                      {[4096, 8192, 16384, 32768].map((v) => (
                        <button
                          key={v}
                          type="button"
                          className={`lm-filter-btn ${numCtx === v ? 'is-active' : ''}`}
                          onClick={() => setNumCtx(v)}
                        >
                          {v / 1024}K
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="lm-form-row">
                    <label>
                      <span>采样温度（temperature）</span>
                      <strong className="nm-tabular">{temperature.toFixed(2)}</strong>
                    </label>
                    <input
                      type="range"
                      min="0"
                      max="1.5"
                      step="0.05"
                      value={temperature}
                      onChange={(e) => setTemperature(Number(e.target.value))}
                    />
                  </div>

                  <div className="lm-form-row">
                    <label>
                      <span>默认系统提示词</span>
                    </label>
                    <textarea
                      rows={3}
                      className="lm-textarea"
                      value={systemPrompt}
                      onChange={(e) => setSystemPrompt(e.target.value)}
                      placeholder="可选：为该本地模型设定默认角色、回答风格或工作约束…"
                    />
                  </div>

                  <div className="lm-tune-save-row">
                    <select
                      className="lm-bind-select"
                      value={bindBotId}
                      onChange={(e) => setBindBotId(e.target.value)}
                    >
                      <option value="__new__">＋ 新建/同步对应单聊 Bot</option>
                      {singleBots.map((b) => (
                        <option key={b.id} value={b.id}>
                          同步到 Bot：{b.name}
                        </option>
                      ))}
                    </select>
                    <LoadingButton
                      className="lm-btn-primary"
                      loading={binding}
                      disabled={!selectedModel}
                      onClick={() => handleBindAndChat(selectedModel, true)}
                    >
                      保存参数并开聊
                    </LoadingButton>
                  </div>
                </div>

                <div className="lm-tune-card">
                  <div className="lm-tune-card-head">
                    <h4>Modelfile 与架构探针</h4>
                    {showInfo?.contextLength ? (
                      <span className="lm-meta-tag">原生上限 {showInfo.contextLength}</span>
                    ) : null}
                  </div>
                  {loadingShow ? (
                    <BentoSkeleton variant="row" />
                  ) : showInfo ? (
                    <pre className="lm-code-preview">
                      {showInfo.parameters || showInfo.template || showInfo.modelfile || '无额外参数文本'}
                    </pre>
                  ) : (
                    <p className="lm-muted-hint">请选择已安装且服务在线的模型查看架构与模板详情。</p>
                  )}
                </div>
              </div>

              <div className="lm-tune-col">
                <div className="lm-tune-card">
                  <div className="lm-tune-card-head">
                    <h4>实机对话测速台（TTFT &amp; Tokens/s）</h4>
                  </div>
                  <textarea
                    rows={3}
                    className="lm-textarea"
                    value={benchPrompt}
                    onChange={(e) => setBenchPrompt(e.target.value)}
                    placeholder="输入测试提示词…"
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                    <LoadingButton
                      className="lm-btn-primary"
                      loading={benching}
                      disabled={!selectedModel || !status?.running}
                      onClick={() => handleBenchmark(selectedModel)}
                    >
                      开始测速
                    </LoadingButton>
                  </div>

                  {benchResult ? (
                    <div className="lm-bench-result">
                      <div className="lm-bench-metrics">
                        <div className="lm-kpi-chip">
                          <span>生成速率</span>
                          <strong className="nm-tabular" style={{ color: '#10b981' }}>
                            {benchResult.tokensPerSec} tok/s
                          </strong>
                        </div>
                        <div className="lm-kpi-chip">
                          <span>首字延迟 TTFT</span>
                          <strong className="nm-tabular">{benchResult.ttftMs} ms</strong>
                        </div>
                        <div className="lm-kpi-chip">
                          <span>总耗时 / 词元</span>
                          <strong className="nm-tabular">
                            {(benchResult.totalMs / 1000).toFixed(2)}s · {benchResult.evalCount} tok
                          </strong>
                        </div>
                      </div>
                      <div className="lm-bench-preview">{benchResult.preview || '(空输出)'}</div>
                    </div>
                  ) : null}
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

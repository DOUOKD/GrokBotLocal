import React, { useEffect, useState } from 'react';
import { VoiceSettings, VoiceStatus } from '../types';
import { api } from '../api';

const DEFAULT_HOTWORDS =
  '以下是普通话与英文技术词汇混合的语音，包含：GrokBot, Claude, Codex, Antigravity, DeepSeek, Ollama, GitHub, API, JSON, TypeScript, React, Electron, CSS, HTML, Token, 402。';

const MODEL_OPTIONS = [
  { id: 'tiny', label: 'tiny（极速 ~75MB）', desc: '体积最小，老电脑快速试用' },
  { id: 'base', label: 'base（轻量 ~145MB）', desc: '轻快均衡，普通 CPU 流畅运行' },
  { id: 'small', label: 'small（推荐 ~460MB）', desc: '速度与中英混说准确率最佳平衡' },
  { id: 'medium', label: 'medium（高准 ~1.5GB）', desc: '更稳的中英混说，推荐 GPU 使用' },
  { id: 'large-v3-turbo', label: 'large-v3-turbo（旗舰 ~1.6GB）', desc: '极高准确率，RTX GPU 极速推理' }
];

export function VoiceSettingsTab({
  value,
  onChange
}: {
  value: VoiceSettings;
  onChange: (next: VoiceSettings) => void;
}) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<'install' | 'preload' | 'unload' | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [progressLine, setProgressLine] = useState('');

  const refresh = async () => {
    setLoading(true);
    try {
      const s = await api.voice.status();
      setStatus(s || null);
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message || '检测语音环境失败' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    const off = api.onEvent((e: any) => {
      if (e && e.type === 'voice:progress') {
        if (e.message) setProgressLine(String(e.message));
        else if (e.phase === 'fallback') {
          setProgressLine(`CUDA 回退至 CPU int8：${e.reason || '缺少 GPU 运行库'}`);
        } else if (e.phase === 'loading') {
          setProgressLine(`正在加载模型 ${e.model || ''}（${e.device || 'auto'}）…`);
        }
        if (e.phase === 'ready' || e.phase === 'installed' || e.phase === 'error') {
          refresh();
        }
      }
    });
    return off;
  }, []);

  const patch = (p: Partial<VoiceSettings>) => onChange({ ...value, ...p });

  const handleInstall = async () => {
    setBusyAction('install');
    setNotice(null);
    setProgressLine('正在通过 pip 安装 faster-whisper…');
    try {
      const res = await api.voice.installDeps();
      if (res && res.ok) {
        if (res.status) setStatus(res.status);
        setNotice({ ok: true, text: 'faster-whisper 安装完成 ✓' });
      } else {
        setNotice({ ok: false, text: (res && res.error) || '安装失败' });
      }
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message || '安装异常' });
    } finally {
      setBusyAction(null);
      refresh();
    }
  };

  const handlePreload = async () => {
    setBusyAction('preload');
    setNotice(null);
    setProgressLine(`正在下载并预热模型 ${value.model || 'small'}…`);
    try {
      const res = await api.voice.preload({ model: value.model || 'small', device: value.device || 'auto' });
      if (res && res.ok) {
        setNotice({
          ok: true,
          text: `模型「${res.model}」已常驻就绪（${res.device}${res.computeType ? ' / ' + res.computeType : ''}）✓`
        });
      } else {
        setNotice({ ok: false, text: (res && res.error) || '加载失败' });
      }
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message || '模型加载异常' });
    } finally {
      setBusyAction(null);
      refresh();
    }
  };

  const handleUnload = async () => {
    setBusyAction('unload');
    setNotice(null);
    try {
      await api.voice.unload();
      setProgressLine('');
      setNotice({ ok: true, text: '已卸载模型并释放显存/内存 ✓' });
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message || '卸载失败' });
    } finally {
      setBusyAction(null);
      refresh();
    }
  };

  const modelOptions = status?.availableModels?.length ? status.availableModels : MODEL_OPTIONS;
  const downloaded = new Set(status?.downloadedModels || []);
  const isReady = status?.workerState === 'ready' && Boolean(status.workerModel);

  return (
    <div className="settings-body">
      <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div>
            <div className="setting-name">离线语音输入（faster-whisper）</div>
            <div className="setting-desc">
              音频全程本地识别、不上传云端、零 API 费用；识别后写入输入框供确认，支持 <code>Alt+V</code> 启停与 <code>Esc</code> 取消。
            </div>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={value.enabled !== false}
              onChange={(e) => patch({ enabled: e.target.checked })}
            />
            <span className="slider" />
          </label>
        </div>

        <div className="voice-status-card">
          <div className="voice-status-grid">
            <div className="voice-stat">
              <span>Python</span>
              <strong className={status?.pythonPath ? 'ok' : 'err'}>
                {loading && !status
                  ? '检测中…'
                  : status?.pythonPath
                  ? `已就绪 ${status.pythonVersion ? `(${status.pythonVersion})` : ''}`
                  : '未检测到'}
              </strong>
            </div>
            <div className="voice-stat">
              <span>faster-whisper</span>
              <strong className={status?.fasterWhisperInstalled ? 'ok' : 'warn'}>
                {status?.fasterWhisperInstalled ? `v${status.fasterWhisperVersion || '已装'}` : '未安装'}
              </strong>
            </div>
            <div className="voice-stat">
              <span>加速设备</span>
              <strong className={status && status.cudaDevices > 0 ? 'ok' : ''}>
                {status && status.cudaDevices > 0 ? `CUDA × ${status.cudaDevices}` : 'CPU int8'}
              </strong>
            </div>
            <div className="voice-stat">
              <span>常驻引擎</span>
              <strong className={isReady ? 'ok' : ''}>
                {isReady
                  ? `${status?.workerModel} · ${status?.workerDevice}`
                  : status?.workerState === 'loading'
                  ? '加载中…'
                  : '待机（按需启动）'}
              </strong>
            </div>
          </div>

          <div className="voice-status-actions">
            {!status?.fasterWhisperInstalled ? (
              <button type="button" className="btn-primary slim" disabled={busyAction !== null} onClick={handleInstall}>
                {busyAction === 'install' ? '正在安装依赖…' : '一键安装 faster-whisper'}
              </button>
            ) : (
              <button type="button" className="btn-primary slim" disabled={busyAction !== null} onClick={handlePreload}>
                {busyAction === 'preload' ? '正在下载/加载…' : downloaded.has(value.model || 'small') ? '预热当前模型' : '下载并预热模型'}
              </button>
            )}
            {isReady ? (
              <button type="button" className="btn-ghost slim" disabled={busyAction !== null} onClick={handleUnload}>
                卸载释放显存
              </button>
            ) : null}
            <button type="button" className="btn-ghost slim" disabled={loading || busyAction !== null} onClick={refresh}>
              {loading ? '检测中…' : '重新检测'}
            </button>
          </div>

          {progressLine ? <div className="voice-progress-line">{progressLine}</div> : null}
          {notice ? (
            <div className={`voice-notice ${notice.ok ? 'ok' : 'err'}`}>{notice.text}</div>
          ) : status?.lastError && !status.fasterWhisperInstalled ? (
            <div className="voice-notice err">{status.lastError}</div>
          ) : null}
        </div>
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-name">识别模型</div>
          <div className="setting-desc">
            首次使用会自动下载到本机数据目录；RTX 显卡推荐 <code>small</code> 或 <code>large-v3-turbo</code>。
            {downloaded.size > 0 ? ` 已下载：${Array.from(downloaded).join('、')}` : ''}
          </div>
        </div>
        <select
          value={value.model || 'small'}
          onChange={(e) => patch({ model: e.target.value })}
          style={{ minWidth: 230 }}
        >
          {modelOptions.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
              {downloaded.has(m.id) ? ' ✓' : ''}
            </option>
          ))}
        </select>
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-name">识别语言</div>
          <div className="setting-desc">日常中英混说选「中文优先」准确率最稳。</div>
        </div>
        <select value={value.language || 'zh'} onChange={(e) => patch({ language: e.target.value })}>
          <option value="zh">中文优先（支持中英混说）</option>
          <option value="auto">自动检测</option>
          <option value="en">仅英文（en）</option>
        </select>
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-name">计算设备</div>
          <div className="setting-desc">「自动」优先走 GPU CUDA，缺少运行库时自动平滑回退 CPU int8。</div>
        </div>
        <select value={value.device || 'auto'} onChange={(e) => patch({ device: e.target.value })}>
          <option value="auto">自动（GPU 优先）</option>
          <option value="cuda">强制 CUDA GPU</option>
          <option value="cpu">仅 CPU（int8）</option>
        </select>
      </div>

      <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
        <div>
          <div className="setting-name">技术热词提示词（initial_prompt）</div>
          <div className="setting-desc">告诉模型常见项目词与英文缩写，显著降低中英混说识别错误。</div>
        </div>
        <textarea
          rows={3}
          value={typeof value.initialPrompt === 'string' ? value.initialPrompt : DEFAULT_HOTWORDS}
          onChange={(e) => patch({ initialPrompt: e.target.value })}
          placeholder={DEFAULT_HOTWORDS}
          style={{ width: '100%', fontSize: 12 }}
        />
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-name">自定义 Python 路径（可选）</div>
          <div className="setting-desc">留空自动探测系统 Python 3：{status?.pythonPath || '未检测到'}</div>
        </div>
        <input
          style={{ minWidth: 260 }}
          value={value.pythonPath || ''}
          placeholder="留空自动探测"
          onChange={(e) => patch({ pythonPath: e.target.value.trim() })}
        />
      </div>

      <div className="hint">提示：模型文件保存在 {status?.modelsDir || '本机 userData/voice/models'}；启动后若模型已下载会自动后台静默预热，空闲 30 分钟自动释放显存。</div>
    </div>
  );
}

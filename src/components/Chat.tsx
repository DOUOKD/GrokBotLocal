import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, CustomEngine, EngineStatus, GitDiffInfo, Message, Panel, Task } from '../types';
import { BlobAvatar } from './BlobAvatar';
import { Markdown } from './Markdown';
import { RoundtableCard } from './RoundtableCard';
import { BotDraft } from '../App';
import { api } from '../api';
import { BentoWorkspaceHome } from './BentoWorkspaceHome';
import {
  createSpringScroller,
  DirectionalStage,
  FluidModal,
  FluidPresence,
  SmoothCollapse,
  SpringSlidingRail,
  SpringTabs,
  triggerErrorShake,
  useSmoothWheelScroll
} from './NotionMotion';
import { ChatTimelineScrubber, fmtShortTime, TimelineScrubberEntry } from './ChatTimelineScrubber';
import { silentConfirm, silentPrompt } from './SilentDialog';
import {
  GroupModelMatrixPopover,
  ModelUpdatePayload,
  SingleBotModelPopover,
  useEngineModels
} from './ModelPicker';
import {
  detectDraftGroupTargets,
  getTiersForModel,
  presetModeLabel,
  resolveEffectiveGroupMember,
  resolveEffectiveSingleModel,
  shortModelLabel,
  shortTierLabel,
  tierDotClass
} from '../utils/modelHelpers';
import { startVoiceCapture, VoiceCaptureSession } from '../utils/audioCapture';

function formatStreamDisplayText(raw: string, running: boolean): string {
  if (!raw) return '';
  let s = raw;
  // 折叠已闭合的 <plan>...</plan> 原始 JSON
  s = s.replace(/<plan>\s*[\s\S]*?\s*<\/plan>/gi, running ? '\n\n> 已生成协作计划，正在并行调度…\n\n' : '');
  // 折叠尚未闭合的流式 <plan>... 尾部
  s = s.replace(/<plan>[\s\S]*$/gi, '\n\n> 正在编排多 Bot 协作计划…');
  // 剥离旧协议与交互标签，避免按段渲染时漏出裸 JSON
  s = s.replace(/<dispatch>\s*[\s\S]*?\s*<\/dispatch>/gi, running ? '\n\n> 正在派发任务…\n\n' : '');
  s = s.replace(/<dispatch>[\s\S]*$/gi, '\n\n> 正在派发任务…');
  s = s.replace(/<choices>\s*[\s\S]*?\s*<\/choices>/gi, '');
  s = s.replace(/<choices>[\s\S]*$/gi, running ? '\n\n> 正在整理选择项…' : '');
  s = s.replace(/<discuss>\s*[\s\S]*?\s*<\/discuss>/gi, '');
  s = s.replace(/<discuss>[\s\S]*$/gi, running ? '\n\n> 正在发起圆桌讨论…' : '');
  s = s.replace(/<deliverable(?:\s+[^>]*)?>[\s\S]*?<\/deliverable>/gi, '');
  s = s.replace(/<deliverable(?:\s+[^>]*)?>[\s\S]*$/gi, '');
  // 隐藏协议标签 <result> 与 <peer>
  s = s.replace(/<result(?:\s+[^>]*)?>[\s\S]*?<\/result>/gi, '');
  s = s.replace(/<result(?:\s+[^>]*)?>[\s\S]*$/gi, '');
  s = s.replace(/<peer\s+to=["'][^"']+["'][^>]*>[\s\S]*?<\/peer>/gi, '');
  return s.trim();
}

type TimelineItem =
  | { kind: 'thinking'; id: string; segs: NonNullable<Message['segments']>[number][] }
  | { kind: 'text'; seg: NonNullable<Message['segments']>[number]; text: string }
  | { kind: 'tool_live'; id: string; summary: string; count: number };

function formatMergedThinkDuration(
  segs: NonNullable<Message['segments']>[number][],
  running: boolean,
  nowMs: number
): string {
  let ms = 0;
  let anyActive = false;
  for (const seg of segs) {
    const active = running && !seg.done && !seg.endedAt;
    if (active) anyActive = true;
    const end = active ? nowMs : seg.endedAt || seg.startedAt;
    ms += Math.max(0, end - seg.startedAt);
  }
  const sec = Math.floor(ms / 1000);
  if (sec < 1) return anyActive ? '0s' : '<1s';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return r > 0 ? `${m}m ${r}s` : `${m}m`;
}

function hasLiveToolTail(segments: NonNullable<Message['segments']> | undefined, running: boolean): boolean {
  if (!running || !Array.isArray(segments) || !segments.length) return false;
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (!seg) continue;
    if (seg.kind === 'tool') return true;
    if (seg.kind === 'thinking') {
      const hasText = Boolean((seg.text || '').trim());
      const segActive = !seg.done && !seg.endedAt;
      if (!hasText && !segActive) continue;
      return false;
    }
    if (seg.kind === 'text') {
      const cleaned = formatStreamDisplayText(seg.text || '', true);
      if (!cleaned) continue;
      return false;
    }
  }
  return false;
}

function groupTimelineSegments(
  segments: NonNullable<Message['segments']>,
  running: boolean,
  skipTextMatching?: string
): TimelineItem[] {
  const items: TimelineItem[] = [];
  let toolBuf: NonNullable<Message['segments']>[number][] = [];
  let activeToolTail = false;
  for (const seg of segments) {
    if (!seg) continue;
    if (seg.kind === 'tool') {
      toolBuf.push(seg);
      activeToolTail = true;
      continue;
    }
    if (seg.kind === 'thinking') {
      const hasText = Boolean((seg.text || '').trim());
      const segActive = running && !seg.done && !seg.endedAt;
      if (!hasText && !segActive) continue;
      // 历史工具记录不留在对话里；连续的思考段合并成一条简洁记录
      toolBuf = [];
      activeToolTail = false;
      const prev = items[items.length - 1];
      if (prev && prev.kind === 'thinking') {
        prev.segs.push(seg);
      } else {
        items.push({ kind: 'thinking', id: seg.id, segs: [seg] });
      }
      continue;
    }
    if (seg.kind === 'text') {
      const cleaned = formatStreamDisplayText(seg.text || '', running);
      if (!cleaned) continue;
      if (skipTextMatching && cleaned === skipTextMatching.trim()) continue;
      toolBuf = [];
      activeToolTail = false;
      items.push({ kind: 'text', seg, text: cleaned });
    }
  }
  // 仅当当前正在运行且最后一步就是工具调用时，展示一行即时状态
  if (running && activeToolTail && toolBuf.length > 0) {
    const last = toolBuf[toolBuf.length - 1];
    items.push({
      kind: 'tool_live',
      id: `tl-live-${last.id}`,
      summary: last.summary || last.name || '',
      count: toolBuf.length
    });
  }
  return items;
}

function ClaudeTimeline({
  segments,
  running,
  failed,
  expandedIds,
  onToggle,
  skipTextMatching,
  compact
}: {
  segments: NonNullable<Message['segments']>;
  running: boolean;
  failed?: boolean;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  skipTextMatching?: string;
  compact?: boolean;
}) {
  const items = groupTimelineSegments(segments, running, skipTextMatching);
  const hasActiveThinking =
    running &&
    items.some((it) => it.kind === 'thinking' && it.segs.some((s) => !s.done && !s.endedAt));
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasActiveThinking) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasActiveThinking]);

  if (!items.length) return null;
  const lastTextIdx = (() => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].kind === 'text') return i;
    }
    return -1;
  })();

  return (
    <div className={`claude-timeline ${compact ? 'compact' : ''} ${items.length >= 2 ? 'has-rail' : ''}`}>
      {items.map((item, idx) => {
        if (item.kind === 'thinking') {
          const active = running && item.segs.some((s) => !s.done && !s.endedAt);
          const dur = formatMergedThinkDuration(item.segs, running, nowMs);
          const isOpen = expandedIds.has(item.id);
          const mergedBody = item.segs
            .map((s) => (s.text || '').trim())
            .filter(Boolean)
            .join('\n\n');
          const hasBody = Boolean(mergedBody);
          return (
            <div key={item.id} className={`tl-block tl-thinking ${active ? 'active' : 'done'}`}>
              <button
                type="button"
                className="tl-row-toggle"
                onClick={() => { if (hasBody) onToggle(item.id); }}
                aria-expanded={isOpen}
              >
                {active ? <ClaudeSparkle /> : <span className="tl-think-dot" />}
                <span className={`tl-label ${active ? 'shimmer-text' : ''}`}>
                  {active ? `正在思考 · ${dur}` : `思考了 ${dur}`}
                </span>
                {hasBody ? <span className={`tl-chevron ${isOpen ? 'open' : ''}`}>›</span> : null}
              </button>
              {hasBody ? (
                <SmoothCollapse open={isOpen}>
                  <div className="tl-think-body">{mergedBody}</div>
                </SmoothCollapse>
              ) : null}
            </div>
          );
        }
        if (item.kind === 'tool_live') {
          const title = item.summary ? `正在调用工具 · ${item.summary}` : '正在调用工具…';
          return (
            <div key={item.id} className="tl-block tl-tool-live">
              <div className="tl-tool-live-row" title={title}>
                <span className="tl-spinner-ring" aria-hidden="true" />
                <span className="tl-label tl-tool-label shimmer-text">{title}</span>
              </div>
            </div>
          );
        }
        const isStreamingTail = running && idx === lastTextIdx;
        return (
          <div key={item.seg.id} className={`tl-text msg-content ${isStreamingTail ? 'streaming' : ''} ${failed && idx === lastTextIdx ? 'msg-error' : ''}`}>
            <Markdown text={item.text} />
          </div>
        );
      })}
    </div>
  );
}

export interface StartRoundtableInput {
  question: string;
  participantIds: string[];
  rounds: number;
  mode: 'review' | 'compare' | 'debate';
}

interface Props {
  bot: Bot;
  allBots: Bot[];
  navDirection?: 1 | -1;
  allTasks?: Task[];
  engines?: EngineStatus | null;
  customEngines?: CustomEngine[];
  messages: Message[];
  task: Task | undefined;
  panel: Panel;
  draft?: BotDraft;
  onDraftChange: (draft: BotDraft) => void;
  onPanel: (p: Panel) => void;
  onSend: (text: string, replyTo?: { messageId?: string; author: string; snippet: string }) => void;
  onFallbackToEngine: (engine: Bot['engine'], promptText: string) => void;
  onSelectBot?: (botId: string) => void;
  onStartRoundtable: (input: StartRoundtableInput) => void;
  onAddRound: (messageId: string, focus: string) => void;
  onAdoptRoundtable: (messageId: string, targetName?: string, round?: number) => void;
  onRetry: (messageId: string) => void;
  onResetSession: () => Promise<void>;
  activeThreadId?: string;
  onCreateThread?: (opts?: { title?: string; workdir?: string | null; switchTo?: boolean }) => Promise<any>;
  onSelectThread?: (threadId: string) => Promise<any>;
  onRenameThread?: (threadId: string, title: string) => Promise<any>;
  onRemoveThread?: (threadId: string) => Promise<any>;
  onStop: (taskId: string) => void;
  onStopAll?: () => void;
  onManageGroup?: () => void;
  autonomyMode?: 'plan' | 'safe' | 'auto';
  onAutonomyChange?: (mode: 'plan' | 'safe' | 'auto') => void;
  onEditAndResend?: (messageId: string, newText: string) => void;
  onCompact?: () => void;
  onSaveMemory?: (text: string) => void;
  onRollbackDiff?: (messageId: string, diff: GitDiffInfo) => void;
  onApprove: (taskId: string) => void;
  onReject: (taskId: string) => void;
  onAnswer: (messageId: string, label: string) => void;
  onUpdateBot: (patch: Partial<Bot>) => void;
  onUpdateBotModel?: (payload: ModelUpdatePayload) => Promise<void> | void;
  onApplyGroupPreset?: (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'group' | 'thread';
    mode: 'default' | 'speed' | 'balanced' | 'deep';
  }) => Promise<void> | void;
  onOpenSettings: () => void;
  onOpenVoiceSettings?: () => void;
  onOpenWorkbench?: () => void;
  onOpenLocalModels?: () => void;
  onOpenCommandPalette?: () => void;
}

interface SlashSkill {
  cmd: string;
  title: string;
  desc: string;
  immediate?: boolean;
  groupOnly?: boolean;
}

const SLASH_SKILLS: SlashSkill[] = [
  { cmd: '/new ', title: '开启新项目上下文', desc: '新建并切换到空白项目标签页，彻底隔离旧项目对话与项目记忆' },
  { cmd: '/review ', title: '工作区代码审查', desc: '审查当前工作区代码或 Git 改动中的 Bug、竞态与边界条件' },
  { cmd: '/fix ', title: '定位并修复问题', desc: '自动复现并定位报错根因、写入修复后跑校验确认' },
  { cmd: '/test ', title: '运行检查与测试', desc: '运行当前项目的语法检查、类型检查、单测或构建验证' },
  { cmd: '/discuss ', title: '群圆桌讨论', desc: '召集本群成员并行研讨，再由主持 Bot 拍板裁决', groupOnly: true },
  { cmd: '/all ', title: '全体并行发言', desc: '让群内所有成员同时给出各自观点或执行结果', groupOnly: true },
  { cmd: '/compact', title: '压缩上下文', desc: '将长对话浓缩为摘要并重置底层 Session（省钱提速）', immediate: true },
  { cmd: '/remember ', title: '写入全局记忆', desc: '写入跨项目通用规则（前加「本项目：」可仅限定当前项目）' },
  { cmd: '/remember-project ', title: '写入当前项目记忆', desc: '仅绑定当前项目目录/标签页生效，切走项目自动隔离' },
  { cmd: '/clear', title: '重置会话上下文', desc: '清空当前标签页底层引擎 Session（保留全部聊天历史记录）', immediate: true }
];

function timeOf(iso: string) {
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch (e) {
    return '';
  }
}

const DESTRUCTIVE_ACTION_RE =
  /(删|清理|清空|Remove-Item|rmdir|\brd\b|del\s|diskpart|format\s+[a-z]:|shutdown\b|reg\s+delete|vssadmin|cipher\s+\/w)/i;

function looksDestructivePrompt(text?: string) {
  return DESTRUCTIVE_ACTION_RE.test(String(text || ''));
}

function dayKeyOf(iso: string) {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  } catch (e) {
    return '';
  }
}

function dayLabelOf(iso: string) {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const targetStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((todayStart - targetStart) / 86400000);
    if (diffDays === 0) return '今天';
    if (diffDays === 1) return '昨天';
    if (d.getFullYear() === now.getFullYear()) {
      return `${d.getMonth() + 1}月${d.getDate()}日`;
    }
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  } catch (e) {
    return '';
  }
}

function fmtDuration(ms?: number) {
  if (!ms || ms < 100) return '';
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m${s}s`;
}

function baseName(filePath: string) {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function useElapsedSeconds(active: boolean, createdAt: string) {
  const [sec, setSec] = useState(() => Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000)));
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      const diff = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000));
      setSec(diff);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [active, createdAt]);
  return sec;
}

function suggestionsForEngine(engine?: Bot['engine'], isGroup = false): [string, string][] {
  if (isGroup) {
    return [
      ['发起群圆桌讨论', '/discuss 接下来最值得优先落地的一项改进是什么？'],
      ['@全体 方案头脑风暴', '@全体 请从各自专长视角，对当前项目给出最关键的 2 条优化建议。'],
      ['多 Bot 接力交付', '先由 Claude 梳理方案并拆解步骤，再交接给 Codex 在工作区落地验证。'],
      ['写入群共享记忆', '/remember 群内发言先给结论与文件路径，不重复别人已经说过的观点。']
    ];
  }
  if (engine === 'codex') {
    return [
      ['巡检工作区磁盘占用', '统计当前项目工作目录下各子目录占用的磁盘空间，按大小排序汇报。'],
      ['检查端口与进程', '检查本机常用开发端口当前被哪些进程占用，只读列出结果。'],
      ['校验构建状态', '在当前工作目录运行一次只读构建或类型检查，确认是否有报错。'],
      ['写入操作规范', '/remember 执行命令前先确认路径存在，不触碰系统目录与用户核心数据。']
    ];
  }
  if (engine === 'antigravity') {
    return [
      ['深度代码走查', '通读当前项目核心代码目录，梳理主调用链并指出潜在边界隐患。'],
      ['批量整理文档', '对比项目源码与 README.md，列出所有尚未写入文档的新功能点。'],
      ['方案调研对比', '对比本地存储使用单文件 JSON 与 SQLite 在跨平台打包上的优缺点。'],
      ['写入输出偏好', '/remember 调研报告先给结论表格，再列关键证据与文件路径。']
    ];
  }
  return [
    ['整理今天的重点', '帮我列一下今天最该做的三件事，按优先级排序。'],
    ['审查当前项目代码', '检查当前工作区的核心架构，指出最值得优先优化的 2 个地方。'],
    ['拆解一个任务', '把这件事拆成可执行的步骤，并指出先做哪一步：'],
    ['写入长期记忆', '/remember 回答先给结论，再给理由；能代劳就直接落地。']
  ];
}

function stepBadgeIcon(step: string): string {
  const s = String(step || '').trim();
  if (/^(?:读|读取|查看)/.test(s)) return '📖';
  if (/^(?:写|写入|创建)/.test(s)) return '📝';
  if (/^(?:改|修改|编辑)/.test(s)) return '✏️';
  if (/^(?:跑命令|执行|运行|命令行)/.test(s)) return '⚙️';
  if (/^(?:查|搜|搜索|查找|浏览|抓网页)/.test(s)) return '🔍';
  if (/^(?:思考|阶段|更新步骤)/.test(s)) return '💭';
  return '▸';
}

function isImagePath(p: string): boolean {
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(String(p || '').trim());
}

function ClaudeSparkle() {
  return (
    <span className="claude-sparkle" aria-hidden="true">
      <svg className="m-sparkle-svg" viewBox="0 0 24 24" fill="none">
        <path
          d="M12 2.2C12.55 7.45 16.55 11.45 21.8 12C16.55 12.55 12.55 16.55 12 21.8C11.45 16.55 7.45 12.55 2.2 12C7.45 11.45 11.45 7.45 12 2.2Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

function LiveChecklist({ running, traceCount, hasContent }: { running: boolean; traceCount: number; hasContent: boolean }) {
  if (!running) return null;
  const step2Done = hasContent;
  const step2Active = !hasContent && traceCount > 0;
  return (
    <div className="live-checklist">
      <span className="lc-step done">✓ 接收任务</span>
      <span className="lc-sep">→</span>
      <span className={`lc-step ${step2Done ? 'done' : step2Active ? 'active' : 'active'}`}>
        {step2Done ? '✓' : '◌'} {traceCount > 0 ? `工具执行 (${traceCount})` : '思考规划'}
      </span>
      <span className="lc-sep">→</span>
      <span className={`lc-step ${hasContent ? 'active' : ''}`}>
        {hasContent ? '◌' : '○'} 生成回答
      </span>
    </div>
  );
}

interface ErrorDiagnosis {
  code: '402' | '401' | '429' | 'network' | 'env' | 'other';
  title: string;
  summary: string;
  showCcSwitch: boolean;
  showFallbackAg: boolean;
  showSettings: boolean;
  canRetry: boolean;
}

function classifyError(rawText: string, engine?: Bot['engine'], senderName?: string): ErrorDiagnosis {
  const s = String(rawText || '');
  const isClaude = engine === 'claude';
  const whoPrefix = senderName ? `「${senderName}」` : '';
  if (/\b402\b|Insufficient\s*Balance|余额不足/i.test(s)) {
    return {
      code: '402',
      title: whoPrefix ? `${whoPrefix}接口余额不足（HTTP 402）` : '当前接口余额不足（HTTP 402）',
      summary: isClaude
        ? `${whoPrefix ? `${whoPrefix}（` : ''}CC Switch 当前所选供应商${whoPrefix ? '）' : ''}账户余额已用尽（禁止重试）。请打开 CC Switch 切换供应商或充值后再发新消息。`
        : `${whoPrefix ? `成员${whoPrefix}` : '当前'}使用的模型接口返回余额不足（禁止重试）。请在「设置 → 执行引擎 / 供应商」或右侧详情中更换有余额的 Key / 供应商后再试。`,
      showCcSwitch: isClaude,
      showFallbackAg: false,
      showSettings: true,
      canRetry: false
    };
  }
  if (/\b401\b|invalid[_\s-]*api[_\s-]*key|unauthorized|authentication\s*failed|鉴权|缺少\s*Token/i.test(s)) {
    return {
      code: '401',
      title: whoPrefix ? `${whoPrefix}鉴权未通过（HTTP 401）` : 'API 鉴权未通过（HTTP 401）',
      summary: isClaude
        ? 'API Key 无效或已失效，请在 CC Switch 或「设置 → 执行引擎」中检查凭证配置。'
        : `${whoPrefix ? `成员${whoPrefix}的` : ''}接口凭证校验失败或登录已过期，请在设置或终端中检查对应引擎配置。`,
      showCcSwitch: isClaude,
      showFallbackAg: engine !== 'antigravity',
      showSettings: true,
      canRetry: true
    };
  }
  if (/\b429\b|ResourceExhausted|rate[_\s-]*limit|quota|too many requests|额度已用完|上限/i.test(s)) {
    return {
      code: '429',
      title: whoPrefix ? `${whoPrefix}触发频率或额度上限（HTTP 429）` : '触发频率或额度上限（HTTP 429）',
      summary: '当前模型配额暂时受限，可稍后重试、切换供应商，或在设置中调整备用模型优先级。',
      showCcSwitch: isClaude,
      showFallbackAg: isClaude,
      showSettings: true,
      canRetry: true
    };
  }
  if (/ECONNREFUSED|15721|ETIMEDOUT|ECONNRESET|TLS|fetch failed|network|连接超时|超时/i.test(s)) {
    return {
      code: 'network',
      title: whoPrefix ? `${whoPrefix}网络连接超时` : '网络连接超时或本地代理未响应',
      summary: isClaude
        ? '未能收到模型响应，请确认 CC Switch 本地代理（127.0.0.1:15721）与网络连接正常。'
        : `${whoPrefix ? `成员${whoPrefix}` : '当前接口'}网络连接超时或中断，请检查网络、代理或登录状态后重试。`,
      showCcSwitch: isClaude,
      showFallbackAg: false,
      showSettings: true,
      canRetry: true
    };
  }
  if (/找不到.*CLI|找不到.*daemon|未安装|没有找到可用的\s*hub/i.test(s)) {
    return {
      code: 'env',
      title: '本地执行引擎未就绪',
      summary: s.replace(/^执行失败[：:]\s*/, '').trim(),
      showCcSwitch: false,
      showFallbackAg: false,
      showSettings: true,
      canRetry: true
    };
  }
  return {
    code: 'other',
    title: '本次执行未完成',
    summary: s.replace(/^执行失败[：:]\s*/, '').trim().slice(0, 220) || '发生未知错误',
    showCcSwitch: false,
    showFallbackAg: false,
    showSettings: false,
    canRetry: true
  };
}

function isLegacyApprovalTransition(m: Message) {
  if (m.role !== 'bot' || m.kind !== 'text') return false;
  const c = (m.content || '').trim();
  return (
    c === '已批准并执行完毕。' ||
    c === '已批准，正在执行…' ||
    /^收到，我让\s*Codex\s*开始处理[：:]/.test(c)
  );
}

type DisplayEntry =
  | { type: 'date'; key: string; label: string }
  | { type: 'msg'; key: string; message: Message; approvedStepNote?: string }
  | {
      type: 'err-group';
      key: string;
      latest: Message;
      items: Message[];
      senderKey: string;
      senderBot: Bot | null;
      diagnosis: ErrorDiagnosis;
      lastUserPrompt: string;
    };

function resolveMessageSenderBot(m: Message, allBots: Bot[]): Bot | null {
  if (m.senderBotId) {
    const byId = allBots.find((b) => b.id === m.senderBotId && b.kind !== 'group');
    if (byId) return byId;
  }
  if (m.senderName) {
    const byName = allBots.find((b) => b.kind !== 'group' && b.name === m.senderName);
    if (byName) return byName;
  }
  return null;
}

function buildDisplayEntries(
  list: Message[],
  engine?: Bot['engine'],
  allBots: Bot[] = [],
  isGroupContext = false
): DisplayEntry[] {
  const entries: DisplayEntry[] = [];
  let lastDay = '';
  let lastUserPrompt = '';
  let pendingApprovedNote = '';

  const ensureDate = (iso: string, id: string) => {
    const dk = dayKeyOf(iso);
    if (dk && dk !== lastDay) {
      lastDay = dk;
      const label = dayLabelOf(iso);
      if (label) entries.push({ type: 'date', key: `date-${dk}-${id}`, label });
    }
  };

  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (m.role === 'user' && m.content) {
      lastUserPrompt = m.content;
    }

    // P0 #4: 折叠旧版/连续产生的「已批准并执行完毕」「收到，我让 Codex 开始处理…」冗余气泡到下一条实际结果卡上
    if (isLegacyApprovalTransition(m)) {
      const next = list[i + 1];
      const next2 = list[i + 2];
      const hasFollowResult =
        (next && next.role === 'bot') || (next && next.role === 'user' && next2 && next2.role === 'bot');
      if (hasFollowResult) {
        const match = /^收到，我让\s*Codex\s*开始处理[：:]\s*([\s\S]*)/.exec((m.content || '').trim());
        if (match && match[1]) pendingApprovedNote = match[1].trim();
        else if (!pendingApprovedNote) pendingApprovedNote = '已批准执行';
        continue;
      }
    }

    // P0 #1: 友好错误诊断与连续同类报错自动折叠
    const isBotTextError =
      m.role === 'bot' &&
      m.kind === 'text' &&
      m.status === 'error' &&
      Boolean(m.content && !/^上次运行被中断/.test(m.content.trim()));

    if (isBotTextError) {
      const senderBot = isGroupContext ? resolveMessageSenderBot(m, allBots) : null;
      const effectiveEngine = senderBot ? senderBot.engine : isGroupContext ? undefined : engine;
      const effectiveSenderName = isGroupContext ? m.senderName || senderBot?.name || undefined : undefined;
      const senderKey = isGroupContext ? m.senderBotId || senderBot?.id || m.senderName || '' : '';
      const diag = classifyError(m.content, effectiveEngine, effectiveSenderName);
      const prevEntry = entries[entries.length - 1];
      if (
        prevEntry &&
        prevEntry.type === 'err-group' &&
        prevEntry.diagnosis.code === diag.code &&
        prevEntry.senderKey === senderKey
      ) {
        prevEntry.items.push(m);
        prevEntry.latest = m;
        if (lastUserPrompt) prevEntry.lastUserPrompt = lastUserPrompt;
        continue;
      }
      ensureDate(m.createdAt, m.id);
      entries.push({
        type: 'err-group',
        key: `err-${m.id}`,
        latest: m,
        items: [m],
        senderKey,
        senderBot,
        diagnosis: diag,
        lastUserPrompt
      });
      pendingApprovedNote = '';
      continue;
    }

    ensureDate(m.createdAt, m.id);
    const note = m.role === 'bot' && pendingApprovedNote ? pendingApprovedNote : undefined;
    if (m.role === 'bot') pendingApprovedNote = '';
    entries.push({ type: 'msg', key: m.id, message: m, approvedStepNote: note });
  }

  return entries;
}

function CopyBtn({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!text || !text.trim()) return null;
  return (
    <button
      className="msg-action-btn"
      onClick={() => {
        navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
    >
      {copied ? '已复制 ✓' : '复制'}
    </button>
  );
}

const ErrorGroupCard = React.memo(function ErrorGroupCard({
  bot,
  senderBot,
  isGroup,
  latest,
  items,
  diagnosis,
  lastUserPrompt,
  onRetry,
  onOpenSettings,
  onFallbackToEngine,
  onSelectBot
}: {
  bot: Bot;
  senderBot: Bot | null;
  isGroup: boolean;
  latest: Message;
  items: Message[];
  diagnosis: ErrorDiagnosis;
  lastUserPrompt: string;
  onRetry: (messageId: string) => void;
  onOpenSettings: () => void;
  onFallbackToEngine: (engine: Bot['engine'], promptText: string) => void;
  onSelectBot?: (botId: string) => void;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const count = items.length;
  const authorName = isGroup ? latest.senderName || senderBot?.name || bot.name : bot.name;
  const authorColor = isGroup ? latest.senderColor || senderBot?.color || bot.color : bot.color;
  const authorBlob = isGroup
    ? typeof latest.senderBlob === 'number'
      ? latest.senderBlob
      : typeof senderBot?.blob === 'number'
      ? senderBot.blob
      : bot.blob
    : bot.blob;
  const authorRole = isGroup ? latest.senderRole || senderBot?.role || '' : '';
  return (
    <div className="msg-row bot">
      <BlobAvatar color={authorColor} variant={authorBlob} size={30} />
      <div className="msg-main">
        <div className="msg-head">
          <span className="msg-author">{authorName}</span>
          {authorRole ? <span className="chip-sender-role">{authorRole}</span> : null}
          {count > 1 ? <span className="chip-err-fold">已连续失败 {count} 次</span> : null}
          <span className="msg-time">{timeOf(latest.createdAt)}</span>
        </div>
        <div className="error-diag-card">
          <div className="error-diag-title">{diagnosis.title}</div>
          <div className="error-diag-summary">{diagnosis.summary}</div>
          <div className="error-diag-actions">
            {diagnosis.canRetry ? (
              <button className="btn-primary slim" onClick={() => onRetry(latest.id)}>
                重试
              </button>
            ) : null}
            {isGroup && senderBot && onSelectBot ? (
              <button
                className="btn-primary slim"
                onClick={() => onSelectBot(senderBot.id)}
                title={`切换到「${authorName}」窗口管理其 API / 供应商`}
              >
                去管理「{authorName}」→
              </button>
            ) : null}
            {diagnosis.showCcSwitch ? (
              <button className="btn-ghost slim" onClick={() => api?.app?.openCcSwitch?.()}>
                打开 CC Switch
              </button>
            ) : null}
            {diagnosis.showFallbackAg && lastUserPrompt ? (
              <button
                className="btn-ghost slim"
                onClick={() => onFallbackToEngine('antigravity', lastUserPrompt)}
                title="切换到 Antigravity 并直接发送刚才的问题"
              >
                改用 Antigravity 回答 →
              </button>
            ) : null}
            {diagnosis.showSettings ? (
              <button className="btn-ghost slim" onClick={onOpenSettings}>
                打开设置
              </button>
            ) : null}
            <button className="error-raw-toggle" onClick={() => setShowRaw((v) => !v)}>
              {showRaw ? '收起详情 ▴' : '原始报错 ▾'}
            </button>
          </div>
          {showRaw ? (
            <pre className="error-raw-box">
              {items
                .map((it) => `[${timeOf(it.createdAt)}] ${(it.content || '').replace(/^执行失败[：:]\s*/, '')}`)
                .join('\n')}
            </pre>
          ) : null}
        </div>
      </div>
    </div>
  );
}, (prev, next) =>
  prev.latest === next.latest &&
  prev.items.length === next.items.length &&
  prev.bot.id === next.bot.id &&
  prev.isGroup === next.isGroup &&
  prev.senderBot?.id === next.senderBot?.id &&
  prev.senderBot?.engine === next.senderBot?.engine &&
  prev.latest.senderName === next.latest.senderName &&
  prev.latest.senderBotId === next.latest.senderBotId &&
  prev.lastUserPrompt === next.lastUserPrompt
);

function ChoicesCard({
  message,
  onAnswer
}: {
  message: Message;
  onAnswer: (messageId: string, label: string) => void;
}) {
  const [custom, setCustom] = useState('');
  const [showCustom, setShowCustom] = useState(false);
  if (message.answered) {
    return <div className="choice-done">已选择：{message.answered}</div>;
  }
  const question = message.choice?.question || message.content;
  const submit = () => {
    const value = custom.trim();
    if (value) onAnswer(message.id, value);
  };
  return (
    <div className="choice-card">
      <div className="choice-question">{question}</div>
      <div className="choice-options">
        {(message.choice?.options || []).map((o, i) => (
          <button key={i} className="choice-option" onClick={() => onAnswer(message.id, o.label)}>
            <span className="choice-label">{o.label}</span>
            {o.description ? <span className="choice-desc">{o.description}</span> : null}
          </button>
        ))}
      </div>
      {showCustom ? (
        <div className="choice-custom">
          <input
            autoFocus
            value={custom}
            placeholder="或者直接说你想要的…"
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button className="btn-primary slim" onClick={submit} disabled={!custom.trim()}>
            确定
          </button>
        </div>
      ) : (
        <button className="choice-other" onClick={() => setShowCustom(true)}>
          其他…
        </button>
      )}
    </div>
  );
}

function MessageFoot({
  message,
  running,
  copyText,
  stopTaskId,
  canRetry,
  onStop,
  onRetry
}: {
  message: Message;
  running: boolean;
  copyText?: string;
  stopTaskId?: string;
  canRetry?: boolean;
  onStop: (id: string) => void;
  onRetry: (messageId: string) => void;
}) {
  const dur = fmtDuration(message.durationMs);
  return (
    <div className="msg-foot">
      {message.model ? <span className="model-badge">{message.model}</span> : null}
      {message.toolCount ? <span className="model-badge">工具 {message.toolCount}</span> : null}
      {dur ? <span className="model-badge">耗时 {dur}</span> : null}
      {message.tokens ? <span className="model-badge">{message.tokens.toLocaleString()} tok</span> : null}
      {!running && copyText ? <CopyBtn text={copyText} /> : null}
      {!running && canRetry ? (
        <button className="msg-action-btn retry" onClick={() => onRetry(message.id)}>
          重试
        </button>
      ) : null}
      {running && stopTaskId ? (
        <button className="stop-link" onClick={() => onStop(stopTaskId)}>
          {message.status === 'queued' ? '取消排队' : '停止'}
        </button>
      ) : null}
    </div>
  );
}

const MessageItem = React.memo(function MessageItem({
  bot,
  allBots,
  message,
  approvedStepNote,
  onStop,
  onRetry,
  onApprove,
  onReject,
  onAnswer,
  onAddRound,
  onAdoptRoundtable,
  onQuote,
  onEditAndResend,
  onSaveMemory,
  onInspectDiff,
  onRollbackDiff,
  onSelectBot
}: {
  bot: Bot;
  allBots: Bot[];
  message: Message;
  approvedStepNote?: string;
  onStop: (id: string) => void;
  onRetry: (messageId: string) => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onAnswer: (messageId: string, label: string) => void;
  onAddRound: (messageId: string, focus: string) => void;
  onAdoptRoundtable: (messageId: string, targetName?: string, round?: number) => void;
  onQuote?: (quote: { messageId: string; author: string; snippet: string }) => void;
  onEditAndResend?: (messageId: string, newText: string) => void;
  onSaveMemory?: (text: string) => void;
  onInspectDiff?: (messageId: string, diff: GitDiffInfo) => void;
  onRollbackDiff?: (messageId: string, diff: GitDiffInfo) => void;
  onSelectBot?: (botId: string) => void;
}) {
  const queued = message.status === 'queued';
  const running = message.status === 'running' || queued;
  const elapsed = useElapsedSeconds(running, message.createdAt);
  const [expandTask, setExpandTask] = useState(false);
  const [expandThinking, setExpandThinking] = useState(false);
  const [expandedSegIds, setExpandedSegIds] = useState<Set<string>>(() => new Set());
  const toggleSegId = (id: string) => {
    setExpandedSegIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [onlySummary, setOnlySummary] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content || '');
  const [savedMem, setSavedMem] = useState(false);
  const [confirmingDestructive, setConfirmingDestructive] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  if (message.kind === 'roundtable' && message.roundtable) {
    const verdictHost =
      bot.kind === 'group'
        ? allBots.find((b) => b.id === bot.hostBotId) ||
          allBots.find((b) => b.kind !== 'group' && b.engine === 'claude') ||
          undefined
        : undefined;
    return (
      <RoundtableCard
        mainBot={bot}
        verdictHost={verdictHost}
        message={message}
        onStop={onStop}
        onAddRound={onAddRound}
        onAdopt={onAdoptRoundtable}
      />
    );
  }

  if (message.role === 'user') {
    return (
      <div className="msg-row user msg-enter">
        <div className="user-msg-wrap">
          {editing ? (
            <div className="user-edit-box">
              <textarea
                rows={2}
                value={editDraft}
                autoFocus
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEditing(false);
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (editDraft.trim() && onEditAndResend) {
                      onEditAndResend(message.id, editDraft.trim());
                      setEditing(false);
                    }
                  }
                }}
              />
              <div className="user-edit-actions">
                <button type="button" className="btn-ghost slim" onClick={() => setEditing(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary slim"
                  onClick={() => {
                    if (editDraft.trim() && onEditAndResend) {
                      onEditAndResend(message.id, editDraft.trim());
                      setEditing(false);
                    }
                  }}
                >
                  保存并重发
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="bubble-user">
                {message.replyTo ? (
                  <div className="msg-reply-ref user-ref">
                    <span>回复 @{message.replyTo.author}：</span>
                    <span>{message.replyTo.snippet}</span>
                  </div>
                ) : null}
                <div>{message.content}</div>
              </div>
              {onEditAndResend ? (
                <button
                  type="button"
                  className="user-edit-btn"
                  title="从此条消息编辑并重新生成"
                  onClick={() => {
                    setEditDraft(message.content || '');
                    setEditing(true);
                  }}
                >
                  编辑重发
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  }

  if (message.kind === 'approval') {
    const pending = message.status === 'pending';
    const dp = message.deletePreview;
    const blockedPaths = (dp && dp.blocked) || [];
    const hasPreview = Boolean(
      dp && (dp.existing.length > 0 || dp.skipped.length > 0 || blockedPaths.length > 0)
    );
    const destructiveCard =
      Boolean((message as any).destructive) ||
      blockedPaths.length > 0 ||
      looksDestructivePrompt(message.taskPrompt || message.content);
    const approveDestructive = async () => {
      if (!message.taskId) return;
      try {
        setApproveError(null);
        await api.tasks.approve({ taskId: message.taskId, confirmDestructive: true });
        setConfirmingDestructive(false);
      } catch (e: any) {
        setApproveError(e?.message || '二次确认失败，请重试');
      }
    };
    const stateLabel =
      message.status === 'approved'
        ? '已批准 · 正在执行…'
        : message.status === 'done'
        ? '已批准 · 执行完毕'
        : message.status === 'error'
        ? '已批准 · 执行失败'
        : '已拒绝 / 已取消';
    return (
      <div className="msg-row bot">
        <BlobAvatar color={bot.color} variant={bot.blob} size={30} />
        <div className="msg-main">
          <div className="msg-head">
            <span className="msg-author">{bot.name}</span>
            <span className="msg-time">{timeOf(message.createdAt)}</span>
          </div>
          <div className="approval-card">
            <div className="approval-title">需要你的批准</div>
            <div className="approval-body">{message.content}</div>
            {hasPreview && dp ? (
              <div className="approval-delete-preview">
                <div className="adp-head">
                  <span>
                    待变更路径预检：{dp.existing.length} 项存在
                    {dp.skipped.length > 0 ? ` · ${dp.skipped.length} 项不存在（将自动跳过）` : ''}
                    {blockedPaths.length > 0 ? ` · ${blockedPaths.length} 项命中拦截` : ''}
                  </span>
                </div>
                <ul className="adp-list">
                  {dp.existing.map((p) => (
                    <li key={`ex-${p}`}>
                      <span className="adp-tag ok">存在</span>
                      <code>{p}</code>
                    </li>
                  ))}
                  {dp.skipped.map((p) => (
                    <li key={`sk-${p}`} className="muted">
                      <span className="adp-tag skip">跳过</span>
                      <code>{p}</code>
                    </li>
                  ))}
                  {blockedPaths.map((p) => (
                    <li key={`bl-${p}`} style={{ color: '#c0392b' }}>
                      <span className="adp-tag skip" style={{ color: '#c0392b' }}>
                        拦截
                      </span>
                      <code>{p}</code>
                    </li>
                  ))}
                </ul>
                {blockedPaths.length > 0 ? (
                  <div className="adp-head" style={{ color: '#c0392b' }}>
                    命中路径不在删除白名单或属于保护禁区，任务无法执行。
                  </div>
                ) : null}
              </div>
            ) : null}
            {pending ? (
              blockedPaths.length > 0 ? (
                <div className="approval-state" style={{ color: '#c0392b' }}>
                  已拦截 · 不可执行
                </div>
              ) : (
                <div className="approval-actions">
                  {destructiveCard && confirmingDestructive ? (
                    <button className="btn-primary" onClick={approveDestructive}>
                      二次确认：执行破坏性操作
                    </button>
                  ) : (
                    <button
                      className="btn-primary"
                      onClick={() => {
                        if (!destructiveCard) {
                          if (message.taskId) onApprove(message.taskId);
                          return;
                        }
                        setApproveError(null);
                        setConfirmingDestructive(true);
                      }}
                    >
                      {destructiveCard
                        ? '确认删除…（需二次确认）'
                        : hasPreview && dp
                        ? `确认并执行（${dp.existing.length} 项）`
                        : '批准并执行'}
                    </button>
                  )}
                  {destructiveCard && confirmingDestructive ? (
                    <button className="btn-ghost" onClick={() => setConfirmingDestructive(false)}>
                      返回
                    </button>
                  ) : (
                    <button className="btn-ghost" onClick={() => message.taskId && onReject(message.taskId)}>
                      拒绝
                    </button>
                  )}
                  {destructiveCard && confirmingDestructive ? (
                    <div className="approval-warn" style={{ color: '#c0392b' }}>
                      这是删除/破坏性操作，确认后立即执行，且重启后不可重放。
                    </div>
                  ) : null}
                  {approveError ? (
                    <div className="approval-warn" style={{ color: '#c0392b' }}>
                      {approveError}
                    </div>
                  ) : null}
                </div>
              )
            ) : (
              <div className="approval-state">{stateLabel}</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (message.kind === 'dispatch' && message.dispatch) {
    const d = message.dispatch;
    const isLongTask = d.task.length > 320;
    const shownTask = isLongTask && !expandTask ? d.task.slice(0, 320) + '…' : d.task;
    const hasOutput = Boolean(message.content && message.content !== d.task && message.content.trim());
    const failed = message.status === 'error' || message.status === 'cancelled';
    const targetBot =
      (d.targetBotId && allBots.find((b) => b.id === d.targetBotId)) ||
      allBots.find((b) => b.kind !== 'group' && b.engine === d.to) ||
      null;
    const targetId = d.targetBotId || targetBot?.id || '';
    const targetName = d.name || targetBot?.name || (d.to === 'codex' ? 'Codex' : 'Antigravity');
    const targetColor = d.targetColor || targetBot?.color || (d.to === 'codex' ? '#ff7a00' : '#8b5cf6');
    const targetBlob =
      typeof d.targetBlob === 'number'
        ? d.targetBlob
        : typeof targetBot?.blob === 'number'
        ? targetBot.blob
        : d.to === 'codex'
        ? 3
        : 2;
    const targetRole = d.targetRole || targetBot?.role || '';
    const fromName = d.fromName || bot.name;
    const fromColor = d.fromColor || bot.color;
    const fromBlob = typeof d.fromBlob === 'number' ? d.fromBlob : bot.blob;
    const traceSteps = Array.isArray(message.trace) ? message.trace : [];

    return (
      <div className="msg-row bot msg-enter">
        <BlobAvatar color={targetColor} variant={targetBlob} size={30} />
        <div className="msg-main">
          <div className="msg-head">
            <span className="dispatch-route">
              <BlobAvatar color={fromColor} variant={fromBlob} size={16} />
              <strong>{fromName}</strong>
              <span className="dispatch-arrow">→</span>
              <BlobAvatar color={targetColor} variant={targetBlob} size={16} />
              <strong>{targetName}</strong>
            </span>
            <span className={`chip-dispatch ${failed ? 'err' : ''}`}>
              {running
                ? `协作中 · ${elapsed}s`
                : message.status === 'error'
                ? '执行失败'
                : message.status === 'cancelled'
                ? '已停止'
                : '协作完成'}
            </span>
            <span className="msg-time">{timeOf(message.createdAt)}</span>
            {d.handoffFrom ? (
              <span className="dispatch-handoff-pill" title={`接力自上游 ${d.handoffFrom}`}>
                ↳ 接力自 {d.handoffFrom}
              </span>
            ) : null}
            <button
              type="button"
              className="dispatch-jump-btn"
              onClick={() => setOnlySummary((v) => !v)}
            >
              {onlySummary ? '看完整对话' : '只看结论'}
            </button>
            {targetId && onSelectBot ? (
              <button
                type="button"
                className="dispatch-jump-btn"
                title={`切换到 ${targetName} 窗口查看完整派活对话`}
                onClick={() => onSelectBot(targetId)}
              >
                去 {targetName} 窗口看 →
              </button>
            ) : null}
          </div>
          <div className="dispatch-card">
            {!onlySummary ? (
              <div className="dispatch-turn dispatch-turn-from">
                <div className="dispatch-turn-head">
                  <BlobAvatar color={fromColor} variant={fromBlob} size={16} />
                  <span className="dispatch-turn-who">{fromName} 派发任务</span>
                  {d.why ? <span className="dispatch-turn-why">· {d.why}</span> : null}
                </div>
                <div className="dispatch-task">{shownTask}</div>
                {isLongTask ? (
                  <button className="expand-link" onClick={() => setExpandTask((v) => !v)}>
                    {expandTask ? '收起任务书 ▴' : '展开完整任务书 ▾'}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="dispatch-turn dispatch-turn-reply">
              <div className="dispatch-turn-head">
                <BlobAvatar color={targetColor} variant={targetBlob} size={16} />
                <span className="dispatch-turn-who">{targetName}</span>
                {targetRole ? <span className="chip-sender-role">{targetRole}</span> : null}
                <span className={`dispatch-status inline ${failed ? 'err' : ''}`}>
                  {running
                    ? `执行中 · ${elapsed}s`
                    : message.status === 'error'
                    ? '执行失败'
                    : message.status === 'cancelled'
                    ? '已停止'
                    : '已回复'}
                </span>
                {failed && onRetry ? (
                  <button
                    type="button"
                    className="dispatch-jump-btn"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => onRetry(message.id)}
                  >
                    ↻ 重试
                  </button>
                ) : null}
              </div>

              {!onlySummary && Array.isArray(message.segments) && message.segments.length > 0 ? (
                <div style={{ marginTop: 6 }}>
                  <ClaudeTimeline
                    segments={message.segments}
                    running={running}
                    expandedIds={expandedSegIds}
                    onToggle={toggleSegId}
                    compact
                  />
                </div>
              ) : (
                <>
                  {!onlySummary && running && traceSteps.length > 0 ? (
                    <div className="tl-tool-live-row" style={{ marginTop: 6 }} title={traceSteps[traceSteps.length - 1]}>
                      <span className="tl-spinner-ring" aria-hidden="true" />
                      <span className="tl-label tl-tool-label shimmer-text">
                        正在执行 · {traceSteps[traceSteps.length - 1]}
                      </span>
                    </div>
                  ) : null}

                  {!onlySummary && message.thinking ? (
                    <div className="trace-box" style={{ marginTop: 6 }}>
                      <button
                        type="button"
                        className="trace-toggle"
                        onClick={() => setExpandThinking((v) => !v)}
                      >
                        <span>💭 思考过程 · {message.thinking.length} 字</span>
                        <span>{expandThinking || running ? '▴' : '▾'}</span>
                      </button>
                      {expandThinking || running ? (
                        <div className="thinking-stream-box expanded">{message.thinking}</div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}

              {running && !hasOutput ? (
                <div className="thinking-row claude-thinking" style={{ marginTop: 6 }}>
                  <ClaudeSparkle />
                  <span className="thinking-label shimmer-text">
                    {d.to === 'codex' ? '正在本机执行' : '正在处理派活'} · {elapsed}s
                  </span>
                  {message.liveLine ? (
                    <div className="live-inline" title={message.liveLine}>
                      ▸ {message.liveLine}
                    </div>
                  ) : null}
                </div>
              ) : hasOutput ? (
                <>
                  <div className={`msg-content ${running ? 'streaming' : ''} ${failed ? 'msg-error' : ''}`}>
                    <Markdown text={message.content} />
                  </div>
                  {running && message.liveLine ? (
                    <div className="live-inline" title={message.liveLine}>
                      ▸ {message.liveLine}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>

            <MessageFoot
              message={message}
              running={running}
              copyText={hasOutput ? message.content : ''}
              stopTaskId={d.childTaskId || message.taskId}
              canRetry={failed}
              onStop={onStop}
              onRetry={onRetry}
            />
          </div>
        </div>
      </div>
    );
  }

  if (message.kind === 'discuss' && message.discuss) {
    const d = message.discuss;
    return (
      <div className="msg-row bot">
        <BlobAvatar
          color={d.color || bot.color}
          variant={typeof d.blob === 'number' ? d.blob : bot.blob}
          size={30}
        />
        <div className="msg-main">
          <div className="msg-head">
            <span className="msg-author">{d.name || bot.name}</span>
            {d.role ? <span className="chip-discuss-role">{d.role}</span> : null}
            <span className="chip-discuss">圆桌 · 第{d.round}轮</span>
            <span className="msg-time">{timeOf(message.createdAt)}</span>
          </div>
          <div className="discuss-card">
            <div className="discuss-topic">{d.topic}</div>
            {queued ? (
          <div className="thinking-row claude-thinking">
            <ClaudeSparkle />
            <span className="thinking-label">排队中，等待上一条任务完成 · {elapsed}s</span>
          </div>
        ) : running && !message.content ? (
              <div className="thinking-row">
                <div className="thinking">
                  <span />
                  <span />
                  <span />
                </div>
                <span className="thinking-label">正在分析 · {elapsed}s</span>
              </div>
            ) : (
              <div className={`msg-content ${running ? 'streaming' : ''}`}>
                <Markdown text={message.content} />
              </div>
            )}
            <MessageFoot
              message={message}
              running={running}
              copyText={message.content}
              stopTaskId={message.taskId}
              onStop={onStop}
              onRetry={onRetry}
            />
          </div>
        </div>
      </div>
    );
  }

  if (message.kind === 'choices') {
    const senderColor = message.senderColor || bot.color;
    const senderBlob = typeof message.senderBlob === 'number' ? message.senderBlob : bot.blob;
    const senderName = message.senderName || bot.name;
    const senderRole = message.senderRole || '';
    const proseText = (message.content || '').trim();
    const questionText = (message.choice?.question || '').trim();
    const showProse = Boolean(proseText && proseText !== questionText);
    const hasProcessSegs =
      Array.isArray(message.segments) &&
      message.segments.some((s) => s.kind === 'thinking');
    return (
      <div className="msg-row bot msg-enter">
        <BlobAvatar color={senderColor} variant={senderBlob} size={30} />
        <div className="msg-main">
          <div className="msg-head">
            <span className="msg-author">{senderName}</span>
            {senderRole ? <span className="chip-sender-role">{senderRole}</span> : null}
            <span className="msg-time">{timeOf(message.createdAt)}</span>
          </div>
          {hasProcessSegs && message.segments ? (
            <ClaudeTimeline
              segments={message.segments}
              running={false}
              expandedIds={expandedSegIds}
              onToggle={toggleSegId}
              skipTextMatching={questionText}
              compact
            />
          ) : showProse ? (
            <div className="msg-content" style={{ marginBottom: 10 }}>
              <Markdown text={proseText} />
            </div>
          ) : null}
          <ChoicesCard message={message} onAnswer={onAnswer} />
          <MessageFoot message={message} running={false} onStop={onStop} onRetry={onRetry} />
        </div>
      </div>
    );
  }

  const failed = message.status === 'error' || message.status === 'cancelled';
  const senderColor = message.senderColor || bot.color;
  const senderBlob = typeof message.senderBlob === 'number' ? message.senderBlob : bot.blob;
  const senderName = message.senderName || bot.name;
  const senderRole = message.senderRole || '';
  const traceSteps = Array.isArray(message.trace) ? message.trace : [];

  return (
    <div className="msg-row bot msg-enter">
      <BlobAvatar color={senderColor} variant={senderBlob} size={30} />
      <div className="msg-main">
        <div className="msg-head">
          <span className="msg-author">{senderName}</span>
          {senderRole ? <span className="chip-sender-role">{senderRole}</span> : null}
          {approvedStepNote ? (
            <span className="chip-approved-step" title={approvedStepNote}>
              ✓ 已批准执行
            </span>
          ) : null}
          {message.routineLabel ? <span className="chip-routine">例程 · {message.routineLabel}</span> : null}
          <span className="msg-time">{timeOf(message.createdAt)}</span>
          {!running && message.content && onSaveMemory ? (
            <button
              type="button"
              className="msg-quote-btn"
              onClick={() => {
                onSaveMemory(message.content.replace(/\s+/g, ' ').slice(0, 180));
                setSavedMem(true);
                setTimeout(() => setSavedMem(false), 1800);
              }}
            >
              {savedMem ? '已存记忆 ✓' : '存记忆'}
            </button>
          ) : null}
          {!running && message.content && onQuote ? (
            <button
              type="button"
              className="msg-quote-btn"
              onClick={() =>
                onQuote({
                  messageId: message.id,
                  author: senderName,
                  snippet: message.content.replace(/\s+/g, ' ').slice(0, 72)
                })
              }
            >
              引用
            </button>
          ) : null}
        </div>
        {message.replyTo ? (
          <div className="msg-reply-ref">
            <span>↪ 回复 @{message.replyTo.author}：</span>
            <span>{message.replyTo.snippet}</span>
          </div>
        ) : null}
        {message.summaryMeta ? (
          <div
            style={{
              marginBottom: 8,
              padding: '5px 10px',
              borderRadius: 8,
              background: 'rgba(22, 163, 74, 0.1)',
              color: '#15803d',
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6
            }}
          >
            <span>📋 主 Bot 自动汇总 · 已保留上方 {message.summaryMeta.totalTurns} 轮完整对话与思考记录（{message.summaryMeta.participants.join(' / ')}）</span>
          </div>
        ) : null}
        {!(Array.isArray(message.segments) && message.segments.length > 0) ? (
          <LiveChecklist running={message.status === 'running'} traceCount={traceSteps.length} hasContent={Boolean(message.content)} />
        ) : null}
        {Array.isArray(message.segments) && message.segments.length > 0 ? (
          <>
            <ClaudeTimeline
              segments={message.segments}
              running={running}
              failed={failed}
              expandedIds={expandedSegIds}
              onToggle={toggleSegId}
            />
            {queued ? (
              <div className="thinking-row claude-thinking">
                <ClaudeSparkle />
                <span className="thinking-label">排队中，等待上一条任务完成 · {elapsed}s</span>
              </div>
            ) : running &&
              !hasLiveToolTail(message.segments, running) &&
              !message.segments.some(
                (s) => s.kind === 'thinking' && !s.done && !s.endedAt
              ) &&
              message.liveLine ? (
              <div className="live-inline" title={message.liveLine}>
                ▸ {message.liveLine}
              </div>
            ) : null}
          </>
        ) : (
          <>
            {running && traceSteps.length > 0 ? (
              <div className="tl-tool-live-row" style={{ marginBottom: 4 }} title={traceSteps[traceSteps.length - 1]}>
                <span className="tl-spinner-ring" aria-hidden="true" />
                <span className="tl-label tl-tool-label shimmer-text">
                  正在执行 · {traceSteps[traceSteps.length - 1]}
                </span>
              </div>
            ) : null}
            {queued ? (
              <div className="thinking-row claude-thinking">
                <ClaudeSparkle />
                <span className="thinking-label">排队中，等待上一条任务完成 · {elapsed}s</span>
              </div>
            ) : running && !message.content ? (
              (() => {
                const stepCount = Math.max(traceSteps.length, message.toolCount || 0);
                const thinkingSnip = (message.thinking || '').trim().slice(-220);
                return (
                  <div className="thinking-row claude-thinking">
                    <ClaudeSparkle />
                    <span className="thinking-label shimmer-text">
                      {message.model === 'codex'
                        ? '正在本机执行'
                        : stepCount > 0
                        ? `正在执行工具（第 ${stepCount} 步）`
                        : '思考中'}{' '}
                      · {elapsed}s
                    </span>
                    {thinkingSnip ? <div className="thinking-stream-box">{thinkingSnip}</div> : null}
                    {message.liveLine ? <div className="live-inline">▸ {message.liveLine}</div> : null}
                  </div>
                );
              })()
            ) : (
              <>
                {message.thinking ? (
                  <div className="trace-box" style={{ marginBottom: 8 }}>
                    <button
                      type="button"
                      className="trace-toggle"
                      onClick={() => setExpandThinking((v) => !v)}
                    >
                      <span>💭 {running ? '正在思考' : '思考过程'} · {message.thinking.length} 字</span>
                      <span>{expandThinking || running ? '▴' : '▾'}</span>
                    </button>
                    <SmoothCollapse open={expandThinking || running}>
                      <div className="thinking-stream-box expanded">{message.thinking}</div>
                    </SmoothCollapse>
                  </div>
                ) : null}
                <div className={`msg-content ${running ? 'streaming' : ''} ${failed ? 'msg-error' : ''}`}>
                  <Markdown text={formatStreamDisplayText(message.content, running)} />
                </div>
                {running && message.liveLine ? (
                  <div className="live-inline" title={message.liveLine}>
                    ▸ {message.liveLine}
                  </div>
                ) : null}
              </>
            )}
          </>
        )}
        {message.gitDiff && message.gitDiff.fileCount > 0 ? (
          <div className={`git-diff-card ${message.gitDiff.rolledBack ? 'rolled-back' : ''}`}>
            <div className="git-diff-summary">
              <span className="git-diff-badge">Git 快照</span>
              <span>
                改动 {message.gitDiff.fileCount} 个文件
                <strong className="diff-add"> +{message.gitDiff.insertions}</strong>
                <strong className="diff-del"> -{message.gitDiff.deletions}</strong>
              </span>
              {message.gitDiff.rolledBack ? <span className="diff-rolled-tag">已回滚</span> : null}
            </div>
            <div className="git-diff-actions">
              {onInspectDiff ? (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => onInspectDiff(message.id, message.gitDiff!)}
                >
                  查看 Diff
                </button>
              ) : null}
              {!message.gitDiff.rolledBack && onRollbackDiff ? (
                <button
                  type="button"
                  className="btn-xs danger"
                  onClick={async () => {
                    const ok = await silentConfirm({
                      title: '回滚 Git 快照',
                      message: '确认将工作区文件回滚到该次执行前的 Git 快照吗？',
                      confirmLabel: '确认回滚',
                      danger: true
                    });
                    if (ok) onRollbackDiff(message.id, message.gitDiff!);
                  }}
                >
                  回滚到执行前
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        {message.deliverable ? (
          <div className="deliverable-card">
            <div className="deliverable-title">📦 交付物</div>
            <div className="deliverable-body">
              <Markdown text={message.deliverable} />
            </div>
          </div>
        ) : null}
        <MessageFoot
          message={message}
          running={running}
          copyText={message.content}
          stopTaskId={message.taskId}
          canRetry={failed}
          onStop={onStop}
          onRetry={onRetry}
        />
      </div>
    </div>
  );
}, (prev, next) =>
  prev.message === next.message &&
  prev.bot.id === next.bot.id &&
  prev.bot.name === next.bot.name &&
  prev.bot.color === next.bot.color &&
  prev.bot.blob === next.bot.blob &&
  prev.approvedStepNote === next.approvedStepNote &&
  prev.allBots === next.allBots
);

export function Chat({
  bot,
  allBots,
  navDirection = 1,
  allTasks = [],
  engines = null,
  customEngines = [],
  messages,
  task,
  panel: _panel,
  draft,
  onDraftChange,
  onPanel,
  onSend,
  onFallbackToEngine,
  onSelectBot,
  onStartRoundtable,
  onAddRound,
  onAdoptRoundtable,
  onRetry,
  onResetSession,
  activeThreadId,
  onCreateThread,
  onSelectThread,
  onRenameThread,
  onRemoveThread,
  onStop,
  onStopAll,
  onManageGroup,
  autonomyMode = 'safe',
  onAutonomyChange,
  onEditAndResend,
  onCompact,
  onSaveMemory,
  onRollbackDiff,
  onApprove,
  onReject,
  onAnswer,
  onUpdateBot,
  onUpdateBotModel,
  onApplyGroupPreset,
  onOpenSettings,
  onOpenVoiceSettings,
  onOpenWorkbench,
  onOpenLocalModels,
  onOpenCommandPalette
}: Props) {
  const text = draft?.text || '';
  const attachments = draft?.attachments || [];
  const setText = (val: string | ((prev: string) => string)) => {
    const nextText = typeof val === 'function' ? val(text) : val;
    onDraftChange({ text: nextText, attachments });
  };
  const setAttachments = (val: string[] | ((prev: string[]) => string[])) => {
    const nextAtt = typeof val === 'function' ? val(attachments) : val;
    onDraftChange({ text, attachments: nextAtt });
  };

  const [popup, setPopup] = useState<'slash' | 'mention' | 'file' | null>(null);
  const [fileCandidates, setFileCandidates] = useState<string[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [rtOpen, setRtOpen] = useState(
    () => new URLSearchParams(window.location.search).get('rt') === '1'
  );
  const [rtMode, setRtMode] = useState<'review' | 'compare' | 'debate'>('review');
  const [rtRounds, setRtRounds] = useState<number>(1);
  const [rtParticipants, setRtParticipants] = useState<string[]>([]);
  const [replyTarget, setReplyTarget] = useState<{ messageId: string; author: string; snippet: string } | null>(null);
  const [diffDrawer, setDiffDrawer] = useState<{ messageId: string; diff: GitDiffInfo } | null>(null);
  const [openMenu, setOpenMenu] = useState<'autonomy' | 'effort' | 'model' | null>(null);
  const [isHeaderScrolled, setIsHeaderScrolled] = useState(false);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const [voicePhase, setVoicePhase] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [voiceLevels, setVoiceLevels] = useState<number[]>([0.2, 0.35, 0.5, 0.35, 0.2]);
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceStatusNote, setVoiceStatusNote] = useState<string>('');
  const voiceSessionRef = useRef<VoiceCaptureSession | null>(null);
  const textRef = useRef(text);
  const attachmentsRef = useRef(attachments);
  textRef.current = text;
  attachmentsRef.current = attachments;
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const composerBoxRef = useRef<HTMLDivElement | null>(null);
  const popupListRef = useRef<HTMLDivElement | null>(null);
  const threadScrollCacheRef = useRef<Map<string, { top: number; nearBottom: boolean }>>(new Map());
  const dragCounterRef = useRef(0);
  const [visibleCount, setVisibleCount] = useState(50);

  const threads = useMemo(() => {
    if (Array.isArray(bot.threads) && bot.threads.length > 0) return bot.threads;
    const fallbackTitle = bot.workdir
      ? bot.workdir.split(/[\\/]/).filter(Boolean).pop() || '默认会话'
      : '默认会话';
    return [
      {
        id: bot.id,
        title: fallbackTitle,
        workdir: bot.workdir || null,
        createdAt: bot.createdAt,
        updatedAt: bot.createdAt
      }
    ];
  }, [bot.threads, bot.id, bot.workdir, bot.createdAt]);

  const currentThreadId = activeThreadId || bot.activeThreadId || threads[0]?.id || bot.id;
  const currentThread = useMemo(
    () => threads.find((t) => t.id === currentThreadId) || null,
    [threads, currentThreadId]
  );

  const runningThreadIds = useMemo(() => {
    const set = new Set<string>();
    for (const t of allTasks) {
      if ((t.botId === bot.id || t.hostBotId === bot.id) && (t.status === 'running' || t.status === 'queued' || t.status === 'needs_approval')) {
        set.add(t.threadId || bot.id);
      }
    }
    return set;
  }, [allTasks, bot.id]);

  useEffect(() => {
    setVisibleCount(50);
  }, [bot.id, currentThreadId]);

  const handleQuote = useCallback((q: { messageId: string; author: string; snippet: string }) => {
    setReplyTarget(q);
    taRef.current?.focus();
  }, []);

  const handleInspectDiff = useCallback((messageId: string, diff: GitDiffInfo) => {
    setDiffDrawer({ messageId, diff });
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuWrapRef.current && menuWrapRef.current.contains(e.target as Node)) return;
      setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const isGroup = bot.kind === 'group';
  const engine = bot.engine || 'claude';
  const canRoundtable = isGroup;
  const isRunning =
    task?.status === 'running' ||
    task?.status === 'queued' ||
    messages.some((m) => m.status === 'running' || m.status === 'queued');

  const groupMembers = useMemo(() => {
    if (!isGroup) return [];
    const ids = new Set(bot.memberIds || []);
    return allBots.filter((b) => b.kind !== 'group' && ids.has(b.id));
  }, [allBots, bot.memberIds, isGroup]);

  const groupHostBot = useMemo(() => {
    if (!isGroup) return null;
    return (
      groupMembers.find((m) => m.id === bot.hostBotId) ||
      groupMembers.find((m) => m.engine === 'claude') ||
      groupMembers[0] ||
      null
    );
  }, [isGroup, groupMembers, bot.hostBotId]);

  const draftGroupPreview = useMemo(() => {
    if (!isGroup || !groupMembers.length) return null;
    return detectDraftGroupTargets(text, groupMembers, groupHostBot);
  }, [isGroup, text, groupMembers, groupHostBot]);

  const highlightedMemberIds = useMemo(
    () => new Set((draftGroupPreview?.targets || []).map((t) => t.id)),
    [draftGroupPreview]
  );

  const singleCatalog = useEngineModels(
    bot.id,
    engine,
    bot.providerId,
    !isGroup
  );

  const handleModelUpdate = async (payload: ModelUpdatePayload) => {
    if (onUpdateBotModel) {
      await onUpdateBotModel(payload);
    } else if (payload.botId === bot.id) {
      onUpdateBot({
        ...(payload.model !== undefined ? { model: payload.model } : {}),
        ...(payload.effort !== undefined ? { effort: payload.effort } : {})
      });
    }
    if (!isGroup) {
      if (payload.model !== undefined && payload.effort !== undefined) {
        const name = payload.model ? shortModelLabel(payload.model, engine) : '默认模型';
        flashToast(`已切换为 ${name} · ${shortTierLabel(payload.effort, payload.model, engine)} ✓`);
      } else if (payload.model !== undefined) {
        flashToast(payload.model ? `已切换为 ${shortModelLabel(payload.model, engine)} ✓` : '已恢复为跟随默认模型 ✓');
      } else if (payload.effort !== undefined) {
        flashToast(`档位已切换为「${shortTierLabel(payload.effort, bot.model, engine)}」✓`);
      }
    }
  };

  const handleApplyGroupPreset = async (payload: {
    botId: string;
    threadId?: string | null;
    scope?: 'group' | 'thread';
    mode: 'default' | 'speed' | 'balanced' | 'deep';
  }) => {
    if (onApplyGroupPreset) {
      await onApplyGroupPreset(payload);
    }
  };

  const candidateBots = useMemo(
    () => (isGroup ? groupMembers : []),
    [isGroup, groupMembers]
  );

  useEffect(() => {
    setRtParticipants((prev) => {
      const valid = prev.filter((id) => candidateBots.some((b) => b.id === id));
      if (valid.length > 0) return valid;
      return candidateBots.slice(0, 2).map((b) => b.id);
    });
  }, [candidateBots]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const nearBottomRef = useRef(true);
  const lastBotIdRef = useRef(bot.id);
  const lastThreadKeyRef = useRef<string>('');
  const pendingInitialPinRef = useRef<string | null>(`${bot.id}:${currentThreadId}`);
  const programmaticScrollUntilRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const pinTimersRef = useRef<number[]>([]);
  const springScrollerRef = useRef<ReturnType<typeof createSpringScroller> | null>(null);
  if (!springScrollerRef.current) {
    springScrollerRef.current = createSpringScroller(() => listRef.current);
  }

  const clearPinTimers = useCallback(() => {
    for (const id of pinTimersRef.current) {
      clearTimeout(id);
      cancelAnimationFrame(id);
    }
    pinTimersRef.current = [];
  }, []);

  const cancelAutoPin = useCallback(() => {
    pendingInitialPinRef.current = null;
    programmaticScrollUntilRef.current = 0;
    clearPinTimers();
    nearBottomRef.current = false;
    springScrollerRef.current?.stop();
  }, [clearPinTimers]);

  useSmoothWheelScroll(listRef, true);

  useEffect(() => () => {
    clearPinTimers();
    springScrollerRef.current?.stop();
  }, [clearPinTimers]);

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  };

  const syncTextareaHeight = () => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(180, el.scrollHeight) + 'px';
  };

  const snapBottomNow = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    springScrollerRef.current?.stop();
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (Math.abs(el.scrollTop - maxTop) > 0.5) {
      el.scrollTop = maxTop;
    }
    lastScrollTopRef.current = el.scrollTop;
    nearBottomRef.current = true;
    setIsHeaderScrolled((prev) => (prev === (el.scrollTop > 8) ? prev : el.scrollTop > 8));
    setShowJumpBottom((prev) => (prev ? false : prev));
  }, []);

  const pinToBottomBurst = useCallback((key: string) => {
    clearPinTimers();
    pendingInitialPinRef.current = key;
    programmaticScrollUntilRef.current = Date.now() + 450;
    snapBottomNow();
    const rafId = requestAnimationFrame(() => {
      if (pendingInitialPinRef.current === key) snapBottomNow();
    });
    const t1 = window.setTimeout(() => {
      if (pendingInitialPinRef.current === key) snapBottomNow();
    }, 60);
    const t2 = window.setTimeout(() => {
      if (pendingInitialPinRef.current === key) snapBottomNow();
    }, 180);
    const t3 = window.setTimeout(() => {
      if (pendingInitialPinRef.current === key) {
        snapBottomNow();
        pendingInitialPinRef.current = null;
        programmaticScrollUntilRef.current = 0;
      }
    }, 420);
    pinTimersRef.current = [rafId, t1, t2, t3];
  }, [clearPinTimers, snapBottomNow]);

  const scrollToBottom = (smooth = false) => {
    const el = listRef.current;
    if (!el) return;
    clearPinTimers();
    pendingInitialPinRef.current = null;
    if (smooth) {
      springScrollerRef.current?.chaseBottom();
    } else {
      snapBottomNow();
      return;
    }
    nearBottomRef.current = true;
    setShowJumpBottom(false);
  };

  // 仅在重开应用 / 切换线程的最初钉底窗口内响应高度变化；正常发消息与流式输出交由单一 chaseBottom 接管，避免双源抢写闪烁
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (pendingInitialPinRef.current !== `${bot.id}:${currentThreadId}`) return;
      const cur = listRef.current;
      if (!cur) return;
      const maxTop = Math.max(0, cur.scrollHeight - cur.clientHeight);
      if (Math.abs(cur.scrollTop - maxTop) > 1) {
        cur.scrollTop = maxTop;
        lastScrollTopRef.current = cur.scrollTop;
      }
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [bot.id, currentThreadId]);

  useEffect(() => {
    const nextKey = `${bot.id}:${currentThreadId}`;
    const hasConversation = messages.some((m) => m.kind !== 'routine');
    if (lastThreadKeyRef.current !== nextKey) {
      const prevKey = lastThreadKeyRef.current;
      // Save previous scroll state cleanly before switching
      if (prevKey && listRef.current) {
        threadScrollCacheRef.current.set(prevKey, {
          top: listRef.current.scrollTop,
          nearBottom: nearBottomRef.current
        });
      }
      lastThreadKeyRef.current = nextKey;
      const botChanged = lastBotIdRef.current !== bot.id;
      lastBotIdRef.current = bot.id;
      clearPinTimers();
      springScrollerRef.current?.stop();
      if (botChanged) {
        setSearchOpen(false);
        setSearchQuery('');
        if (!canRoundtable) setRtOpen(false);
      }
      setPopup(null);
      setReplyTarget(null);

      const cached = threadScrollCacheRef.current.get(nextKey);
      nearBottomRef.current = cached ? cached.nearBottom : true;
      if (!hasConversation) {
        // 首次启动时 messages 可能尚未异步加载完成，保留 pendingInitialPinRef 等消息到来立即钉底
        pendingInitialPinRef.current = !cached || cached.nearBottom ? nextKey : null;
        if (listRef.current) listRef.current.scrollTop = 0;
        setIsHeaderScrolled(false);
        setShowJumpBottom(false);
        syncTextareaHeight();
      } else if (cached && !cached.nearBottom && listRef.current) {
        pendingInitialPinRef.current = null;
        setTimeout(() => {
          if (!listRef.current) return;
          listRef.current.scrollTop = cached.top;
          setIsHeaderScrolled(cached.top > 8);
          setShowJumpBottom(listRef.current.scrollHeight - cached.top - listRef.current.clientHeight >= 48);
          syncTextareaHeight();
        }, 0);
      } else {
        pinToBottomBurst(nextKey);
        syncTextareaHeight();
      }
      return;
    }
    if (!hasConversation) {
      springScrollerRef.current?.stop();
      if (listRef.current) listRef.current.scrollTop = 0;
      setIsHeaderScrolled(false);
      setShowJumpBottom(false);
    } else if (pendingInitialPinRef.current === nextKey) {
      // 应用重开时 messages 从空异步载入完成后，立刻钉到底部并多帧保底
      pinToBottomBurst(nextKey);
    } else if (nearBottomRef.current) {
      // 正常发消息 / 流式吐字：单一弹簧追底，不再同时触发 ResizeObserver 瞬移
      springScrollerRef.current?.chaseBottom();
    }
  }, [messages, task, bot.id, currentThreadId, canRoundtable, clearPinTimers, pinToBottomBurst]);

  const fmtVoiceTime = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  };

  const cancelVoice = useCallback(() => {
    if (voiceSessionRef.current) {
      try { voiceSessionRef.current.cancel(); } catch {}
      voiceSessionRef.current = null;
    }
    setVoicePhase('idle');
    setVoiceElapsedMs(0);
    setVoiceStatusNote('');
  }, []);

  const stopAndTranscribeVoice = useCallback(async () => {
    const session = voiceSessionRef.current;
    voiceSessionRef.current = null;
    if (!session) {
      setVoicePhase('idle');
      return;
    }
    setVoicePhase('transcribing');
    setVoiceStatusNote('离线转写中…');
    setVoiceError(null);
    try {
      const rec = await session.stop();
      if (rec.durationMs < 250) {
        setVoicePhase('idle');
        setVoiceStatusNote('');
        flashToast('录音太短，已忽略');
        return;
      }
      if (rec.peak < 0.004) {
        setVoicePhase('idle');
        setVoiceStatusNote('');
        flashToast('未检测到有效人声');
        return;
      }
      const res = await api.voice.transcribe({
        wavBase64: rec.wavBase64,
        durationMs: rec.durationMs,
        peak: rec.peak
      });
      const recognized = String(res?.text || '').trim();
      if (!recognized) {
        flashToast('未识别出文字，可再说一次');
      } else {
        const cur = textRef.current || '';
        const needSpace = cur && !/[\s\n]$/.test(cur) && /[A-Za-z0-9]$/.test(cur) && /^[A-Za-z0-9]/.test(recognized);
        const merged = cur ? `${cur}${needSpace ? ' ' : ''}${recognized}` : recognized;
        onDraftChange({ text: merged, attachments: attachmentsRef.current });
        setTimeout(() => {
          syncTextareaHeight();
          taRef.current?.focus();
        }, 0);
        const sec = res?.elapsedMs ? `（${(res.elapsedMs / 1000).toFixed(1)}s${res.device ? ` · ${res.device}` : ''}）` : '';
        flashToast(`已转写写入输入框${sec}`);
      }
    } catch (err: any) {
      const msg = err?.message || '语音转写失败';
      setVoiceError(msg);
    } finally {
      setVoicePhase('idle');
      setVoiceElapsedMs(0);
      setVoiceStatusNote('');
    }
  }, [onDraftChange]);

  const toggleVoice = useCallback(async () => {
    if (voicePhase === 'transcribing') return;
    if (voicePhase === 'recording') {
      await stopAndTranscribeVoice();
      return;
    }
    setVoiceError(null);
    setVoiceStatusNote('');
    try {
      const session = await startVoiceCapture((levels, elapsedMs) => {
        setVoiceLevels(levels);
        setVoiceElapsedMs(elapsedMs);
      });
      voiceSessionRef.current = session;
      setVoiceElapsedMs(0);
      setVoicePhase('recording');
    } catch (err: any) {
      const msg = err?.name === 'NotAllowedError'
        ? '未获得麦克风权限，请在系统隐私设置中允许桌面应用访问麦克风'
        : err?.message || '无法启动麦克风';
      setVoiceError(msg);
      setVoicePhase('idle');
    }
  }, [voicePhase, stopAndTranscribeVoice]);

  useEffect(() => {
    const off = api.onEvent?.((e: any) => {
      if (e && e.type === 'voice:progress') {
        if (e.phase === 'loading') setVoiceStatusNote(`正在加载模型 ${e.model || ''}…`);
        else if (e.phase === 'fallback') setVoiceStatusNote('切换至 CPU int8 转写中…');
      }
    });
    return () => {
      if (typeof off === 'function') off();
      if (voiceSessionRef.current) {
        try { voiceSessionRef.current.cancel(); } catch {}
        voiceSessionRef.current = null;
      }
    };
  }, []);

  // Ctrl+F 聚焦当前对话搜索，Alt+V 启停离线语音，Esc 优先取消录音再停止当前运行任务（Ctrl+K 留给全局 TopBar 命令面板）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'v') {
        if (document.querySelector('.overlay')) return;
        e.preventDefault();
        toggleVoice();
        return;
      }
      if (e.key === 'Escape' && voicePhase === 'recording') {
        e.preventDefault();
        cancelVoice();
        flashToast('已取消录音');
        return;
      }
      if (e.key === 'Escape' && !popup && !searchOpen && !rtOpen && isRunning) {
        if (document.querySelector('.overlay')) return;
        e.preventDefault();
        if (onStopAll) onStopAll();
        else if (task?.id) onStop(task.id);
        flashToast('已停止当前任务');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [popup, searchOpen, rtOpen, isRunning, task?.id, onStop, onStopAll, voicePhase, toggleVoice, cancelVoice]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    const curTop = el.scrollTop;
    lastScrollTopRef.current = curTop;
    const dist = el.scrollHeight - curTop - el.clientHeight;
    const inPin = pendingInitialPinRef.current === `${bot.id}:${currentThreadId}` || Date.now() < programmaticScrollUntilRef.current;
    // 流式输出时内容突然增高也会使 dist 暂时变大；仅在“靠近底部”或“用户确实往上滚动”时更新 nearBottomRef
    const scrolledUp = curTop < prevTop - 4;
    if (dist < 48) {
      nearBottomRef.current = true;
    } else if (!inPin && scrolledUp) {
      nearBottomRef.current = false;
    }
    const headerScrolled = curTop > 8;
    const showJump = dist >= 96 && !inPin && !nearBottomRef.current && el.scrollHeight > el.clientHeight + 200;
    setIsHeaderScrolled((prev) => (prev === headerScrolled ? prev : headerScrolled));
    setShowJumpBottom((prev) => (prev === showJump ? prev : showJump));
  };

  const availableSkills = useMemo(
    () => SLASH_SKILLS.filter((s) => !s.groupOnly || isGroup),
    [isGroup]
  );

  const slashFilter = useMemo(() => {
    if (popup !== 'slash') return [];
    const token = text.startsWith('/') ? text.split(/\s/)[0].toLowerCase() : '';
    return availableSkills.filter((s) => !token || s.cmd.trim().toLowerCase().startsWith(token));
  }, [popup, text, availableSkills]);

  const mentionBots = useMemo(() => {
    if (popup !== 'mention' || !isGroup) return [];
    const m = /@([^\s@]*)$/.exec(text);
    const q = m ? m[1].toLowerCase() : '';
    const allItem: Bot = {
      id: '__all__',
      name: '全体',
      role: `本群全部 ${groupMembers.length} 位成员并行发言`,
      color: '#6366f1',
      blob: 1,
      memory: '',
      createdAt: ''
    };
    const pool = [allItem, ...groupMembers];
    return pool.filter((b) => !q || b.name.toLowerCase().includes(q));
  }, [popup, text, isGroup, groupMembers]);

  const handleClearSession = async () => {
    await onResetSession();
    onDraftChange({ text: '', attachments });
    setPopup(null);
    flashToast(`已重置「${bot.name}」的底层会话上下文（聊天记录完好保留）`);
  };

  const applySlash = (skill: SlashSkill) => {
    if (skill.immediate && skill.cmd === '/clear') {
      handleClearSession();
      return;
    }
    if (skill.immediate && skill.cmd === '/compact') {
      onDraftChange({ text: '', attachments });
      setPopup(null);
      if (onCompact) {
        onCompact();
        flashToast('正在压缩上下文并重置底层 Session…');
      }
      return;
    }
    if (skill.cmd === '/discuss ' && canRoundtable) {
      setRtOpen(true);
      onDraftChange({ text: '', attachments });
      setPopup(null);
      taRef.current?.focus();
      return;
    }
    setText(skill.cmd);
    setPopup(null);
    taRef.current?.focus();
  };

  const applyMention = (target: Bot) => {
    const next = /@([^\s@]*)$/.test(text)
      ? text.replace(/@([^\s@]*)$/, `@${target.name} `)
      : `${text}${text && !text.endsWith(' ') ? ' ' : ''}@${target.name} `;
    setText(next);
    setPopup(null);
    taRef.current?.focus();
  };

  const pickFiles = async () => {
    try {
      const files: string[] = (await api?.app?.pickFiles?.()) || [];
      if (files.length) {
        setAttachments((prev) => Array.from(new Set([...prev, ...files])));
        taRef.current?.focus();
      }
    } catch (e) {}
  };

  const send = () => {
    const raw = text.trim();
    if (!raw && attachments.length === 0) {
      triggerErrorShake(composerBoxRef.current);
      taRef.current?.focus();
      return;
    }
    if (raw.toLowerCase() === '/clear') {
      handleClearSession();
      return;
    }
    let payload = raw;
    if (attachments.length > 0) {
      const attBlock = `【附加本地文件】\n${attachments.map((p) => `- ${p}`).join('\n')}`;
      payload = payload ? `${payload}\n\n${attBlock}` : `请查看并处理以下本地文件：\n${attBlock}`;
    }
    const slashDiscussMatch = /^\/discuss\s+([\s\S]+)/i.exec(payload);
    if (canRoundtable && (rtOpen || slashDiscussMatch)) {
      const question = slashDiscussMatch ? slashDiscussMatch[1].trim() : payload;
      if (!question) return;
      const chosen = rtParticipants.length ? rtParticipants : candidateBots.slice(0, 2).map((b) => b.id);
      onDraftChange({ text: '', attachments: [] });
      setPopup(null);
      setRtOpen(false);
      nearBottomRef.current = true;
      onStartRoundtable({
        question,
        participantIds: chosen,
        rounds: rtRounds,
        mode: rtMode
      });
      if (taRef.current) taRef.current.style.height = 'auto';
      return;
    }
    if (isRunning) {
      flashToast('上一条仍在运行，已加入排队（可随时点停止取消）');
    }
    const currentReply = replyTarget || undefined;
    onDraftChange({ text: '', attachments: [] });
    setReplyTarget(null);
    setPopup(null);
    nearBottomRef.current = true;
    onSend(payload, currentReply);
    if (taRef.current) taRef.current.style.height = 'auto';
  };

  const applyFilePick = (relPath: string) => {
    const next = text.replace(/(^|\s)[#@][^\s#@]*$/, `$1${relPath} `);
    setText(next);
    setPopup(null);
    taRef.current?.focus();
  };

  const onInputChange = (val: string) => {
    setText(val);
    if (/^\/[^\s]*$/.test(val)) {
      setPopup('slash');
      setActiveIdx(0);
    } else if (isGroup && /(^|\s)@[^\s@]*$/.test(val)) {
      setPopup('mention');
      setActiveIdx(0);
    } else if (/(^|\s)#[^\s#]*$/.test(val) || (!isGroup && /(^|\s)@[^\s@]*$/.test(val))) {
      const m = /(?:^|\s)[#@]([^\s#@]*)$/.exec(val);
      const q = m ? m[1] : '';
      setPopup('file');
      setActiveIdx(0);
      api.workspace
        ?.listFiles?.(bot.workdir || '', q)
        .then((list: string[]) => setFileCandidates(Array.isArray(list) ? list : []))
        .catch(() => setFileCandidates([]));
    } else {
      setPopup(null);
    }
  };

  const statusLabel = task
    ? task.status === 'running'
      ? '正在工作'
      : task.status === 'needs_approval'
      ? '等待批准'
      : '空闲'
    : '空闲';
  const taskElapsed = useElapsedSeconds(
    Boolean(task && (task.status === 'running' || task.status === 'queued')),
    task?.createdAt || ''
  );

  const visibleMessages = useMemo(() => {
    const base = messages.filter((m) => m.kind !== 'routine');
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (m) =>
        (m.content && m.content.toLowerCase().includes(q)) ||
        (m.dispatch?.task && m.dispatch.task.toLowerCase().includes(q)) ||
        (m.discuss?.topic && m.discuss.topic.toLowerCase().includes(q)) ||
        (m.roundtable?.topic && m.roundtable.topic.toLowerCase().includes(q)) ||
        (m.roundtable?.question && m.roundtable.question.toLowerCase().includes(q)) ||
        (m.roundtable?.seats && m.roundtable.seats.some((s) => s.content.toLowerCase().includes(q)))
    );
  }, [messages, searchQuery]);

  const displayEntries = useMemo(
    () => buildDisplayEntries(visibleMessages, engine, allBots, bot.kind === 'group'),
    [visibleMessages, engine, allBots, bot.kind]
  );

  const isSearching = Boolean(searchQuery.trim());
  const hiddenCount = !isSearching && displayEntries.length > visibleCount ? displayEntries.length - visibleCount : 0;
  const windowedEntries = useMemo(
    () => (hiddenCount > 0 ? displayEntries.slice(hiddenCount) : displayEntries),
    [displayEntries, hiddenCount]
  );

  const scrubberEntries = useMemo<TimelineScrubberEntry[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const out: TimelineScrubberEntry[] = [];
    displayEntries.forEach((entry, entryIndex) => {
      if (entry.type === 'date') return;
      if (entry.type === 'err-group') {
        out.push({
          key: entry.key,
          entryIndex,
          role: 'error',
          author: bot.kind === 'group' ? entry.latest.senderName || entry.senderBot?.name || bot.name : bot.name,
          snippet: `${entry.items.length} 条连续异常 · ${entry.diagnosis.title}`,
          timeLabel: fmtShortTime(entry.latest.createdAt),
          tall: false,
          matched: Boolean(q)
        });
        return;
      }
      const m = entry.message;
      if (m.kind === 'roundtable' && m.roundtable) {
        out.push({
          key: entry.key,
          entryIndex,
          role: 'roundtable',
          author: '圆桌会议',
          snippet: (m.roundtable.question || m.roundtable.topic || '多方协同讨论').slice(0, 48),
          timeLabel: fmtShortTime(m.createdAt),
          tall: true,
          matched: Boolean(q)
        });
        return;
      }
      const raw = String(m.content || m.dispatch?.task || '').replace(/\s+/g, ' ').trim();
      const author =
        m.role === 'user'
          ? '你'
          : m.senderName || (m.botId ? allBots.find((b) => b.id === m.botId)?.name : null) || bot.name;
      const isRich =
        raw.length > 220 ||
        Boolean(m.deliverable) ||
        String(m.content || '').includes('```');
      out.push({
        key: entry.key,
        entryIndex,
        role: m.role === 'user' ? 'user' : 'bot',
        author,
        snippet: raw.slice(0, 48) || (m.status === 'running' ? '正在思考输出…' : '交互卡片'),
        timeLabel: fmtShortTime(m.createdAt),
        tall: isRich,
        matched: Boolean(q && raw.toLowerCase().includes(q))
      });
    });
    return out;
  }, [displayEntries, bot.name, allBots, searchQuery]);

  const ensureScrubberEntryIndex = useCallback(
    (entryIndex: number) => {
      if (entryIndex < hiddenCount) {
        const needed = displayEntries.length - entryIndex + 8;
        setVisibleCount((c) => Math.max(c, needed));
      }
    },
    [hiddenCount, displayEntries.length]
  );

  const threadStageOrder = useMemo(
    () => threads.map((t) => `${bot.id}:${t.id}`),
    [threads, bot.id]
  );

  const lastSentByUser = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user' && messages[i].content?.trim()) {
        return messages[i].content.trim();
      }
    }
    return '';
  }, [messages]);

  const activeListLen =
    popup === 'slash'
      ? slashFilter.length
      : popup === 'mention'
      ? mentionBots.length
      : popup === 'file'
      ? fileCandidates.length
      : 0;

  const activePopupKey =
    popup === 'slash'
      ? slashFilter[activeIdx]?.cmd || null
      : popup === 'mention'
      ? mentionBots[activeIdx]?.id || null
      : popup === 'file'
      ? fileCandidates[activeIdx] || null
      : null;

  const placeholderText = isGroup
    ? rtOpen
      ? `输入圆桌议题，Enter 立即召集本群 ${rtParticipants.length} 位成员开会…`
      : `在「${bot.name}」发消息…  @成员 点名、@全体 并行发言，或点下方「圆桌」开研讨会`
    : engine === 'codex'
    ? `给 ${bot.name} 下达本机命令、文件处理或巡检任务…（单聊模式 · 支持 / 技能与拖入文件）`
    : engine === 'antigravity'
    ? `给 ${bot.name} 交代深度调研、长搜索或批量改写任务…（单聊模式 · 支持 / 技能与拖入文件）`
    : engine?.startsWith('custom:')
    ? `给 ${bot.name} 发消息…（自定义引擎 · 一对一单聊）`
    : `给 ${bot.name} 发消息…（一对一单聊 · 输入 / 调用技能或拖入文件）`;

  const footerNote = isGroup
    ? `群聊模式 · 所有 Bot 互相对话与交接全程可见 · 支持 @点名 / @全体 / 群圆桌`
    : engine === 'codex'
    ? 'Codex 单聊 · 执行前经安全策略核验，系统目录与核心数据受硬性保护'
    : engine === 'antigravity'
    ? 'Antigravity CLI · 独立会话与配额直通，受限时自动回退'
    : engine?.startsWith('custom:')
    ? '自定义引擎单聊 · 由你接入的 CLI / HTTP 引擎直接回答'
    : 'Claude 单聊 · 原生工具直通执行，点名可实时派活给 Antigravity / Codex（圆桌请在左侧「群聊」发起）';

  const suggestions = useMemo(() => suggestionsForEngine(engine, isGroup), [engine, isGroup]);
  const estTokens = useMemo(() => {
    const chars = messages.reduce((acc, m) => acc + (m.content ? m.content.length : 0), 0);
    return Math.round(chars / 2.2);
  }, [messages]);

  return (
    <section
      className={`main ${isFileDragOver ? 'is-drag-over' : ''}`}
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          dragCounterRef.current += 1;
          setIsFileDragOver(true);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDragLeave={() => {
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) setIsFileDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragCounterRef.current = 0;
        setIsFileDragOver(false);
        const dropped: string[] = [];
        for (const f of Array.from(e.dataTransfer.files || [])) {
          const p = api?.files?.pathForFile ? api.files.pathForFile(f) : (f as any).path;
          if (p) dropped.push(p);
        }
        if (dropped.length) {
          setAttachments((prev) => Array.from(new Set([...prev, ...dropped])));
        }
      }}
    >
      <header className={`chat-header ${isHeaderScrolled ? 'is-scrolled' : ''}`}>
        <div className="chat-title">
          {isGroup ? (
            <div className="group-avatar-stack header-stack">
              {groupMembers.slice(0, 3).map((m, mi) => (
                <span key={m.id} className={`gas-item gas-${mi}`}>
                  <BlobAvatar color={m.color} variant={m.blob} size={20} />
                </span>
              ))}
            </div>
          ) : (
            <BlobAvatar color={bot.color} variant={bot.blob} size={30} />
          )}
          <div>
            <div className="chat-name">{bot.name}</div>
            <div className="chat-role">
              {isGroup
                ? `${groupMembers.map((m) => m.name).join(' · ') || '暂无成员'}`
                : bot.role}
            </div>
          </div>
          {isGroup ? (
            <button
              type="button"
              className="workdir-chip"
              onClick={onManageGroup}
              title="添加/移除群成员或切换默认主持 Bot"
            >
              <span>管理成员 ({groupMembers.length})</span>
            </button>
          ) : (
            <span className="engine-chip">
              {engine === 'codex'
                ? 'CODEX'
                : engine === 'antigravity'
                ? 'ANTIGRAVITY'
                : engine?.startsWith('custom:')
                ? (customEngines.find((c) => `custom:${c.id}` === engine)?.name || 'CUSTOM').toUpperCase()
                : 'CLAUDE · CC SWITCH'}
            </span>
          )}
          <button
            className={`workdir-chip ${bot.workdir ? 'set' : ''}`}
            title={
              bot.workdir
                ? `工作目录：${bot.workdir}\n点击切换 · 右键恢复默认工作区`
                : '当前使用默认工作区 · 点击选择真实项目目录'
            }
            onClick={async () => {
              const dir = await api.app.pickDirectory(bot.workdir || '');
              if (!dir || dir === bot.workdir) return;
              if (messages.length > 0 && onCreateThread) {
                const folderName = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
                const isolate = await silentConfirm({
                  title: '切换项目工作区 · 隔离上下文',
                  message: `工作目录将切换到「${folderName}」。是否同时新建独立项目标签页并开启纯净新会话？（原有对话与项目记忆将继续保留在当前标签页中）`,
                  confirmLabel: '新建独立标签页（推荐）',
                  cancelLabel: '仅切换当前页目录'
                });
                if (isolate) {
                  await onCreateThread({ title: folderName, workdir: dir, switchTo: true });
                  flashToast(`已为「${folderName}」新建独立项目标签页 ✓`);
                  return;
                }
              }
              onUpdateBot({ workdir: dir });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (bot.workdir) onUpdateBot({ workdir: null });
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M1.8 4.2a1 1 0 0 1 1-1h3l1.4 1.6h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9.4a1 1 0 0 1-1-1z" strokeLinejoin="round" />
            </svg>
            <span className="workdir-name">
              {bot.workdir ? bot.workdir.split(/[\\/]/).filter(Boolean).pop() : '默认工作区'}
            </span>
          </button>
          <span
            className={`status-chip ${
              task && (task.status === 'running' || task.status === 'needs_approval') ? 'active' : ''
            }`}
          >
            <span className="dot" /> {statusLabel}
          </span>
        </div>
        <div className="header-right">
          {isRunning && onStopAll ? (
            <button
              type="button"
              className="stop-pill-btn slim"
              title="停止当前 Bot 执行的任务"
              onClick={onStopAll}
            >
              ■ 停止
            </button>
          ) : null}
          <button
            className={`icon-btn ${searchOpen ? 'active' : ''}`}
            title="搜索当前对话 (Ctrl+F)"
            onClick={() => {
              setSearchOpen((v) => {
                if (v) setSearchQuery('');
                return !v;
              });
            }}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
              <circle cx="7" cy="7" r="4.6" />
              <path d="M10.5 10.5L14 14" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {onSelectThread && onCreateThread ? (
        <div className="project-thread-bar" role="navigation" aria-label="项目会话标签页">
          <div className="ptb-scroll">
            <SpringTabs
              className="ptb-tabs"
              value={currentThreadId}
              onChange={(tid) => {
                if (tid !== currentThreadId) onSelectThread(tid);
              }}
              tabs={threads.map((t) => {
                const folderName = t.workdir ? t.workdir.split(/[\\/]/).filter(Boolean).pop() : '';
                const busy = runningThreadIds.has(t.id);
                return {
                  id: t.id,
                  label: (
                    <span
                      className="ptb-tab-inner"
                      title={
                        t.workdir
                          ? `${t.title}\n目录：${t.workdir}\n双击重命名`
                          : `${t.title}\n双击重命名`
                      }
                      onDoubleClick={async (e) => {
                        e.stopPropagation();
                        if (!onRenameThread) return;
                        const nextName = await silentPrompt({
                          title: '重命名项目标签页',
                          message: '建议用简洁的项目名或任务主题命名，方便快速识别上下文：',
                          defaultValue: t.title,
                          placeholder: '例如：后端重构 / UI 打磨',
                          confirmLabel: '保存'
                        });
                        if (nextName && nextName.trim() && nextName.trim() !== t.title) {
                          onRenameThread(t.id, nextName.trim());
                        }
                      }}
                    >
                      {busy ? <span className="ptb-busy-dot" aria-label="运行中" /> : null}
                      {folderName && folderName !== t.title ? (
                        <span className="ptb-dir-tag">{folderName}</span>
                      ) : null}
                      <span className="ptb-tab-title">{t.title}</span>
                      {threads.length > 1 && onRemoveThread ? (
                        <span
                          className="ptb-close"
                          role="button"
                          tabIndex={-1}
                          title="关闭此项目标签页"
                          onClick={async (e) => {
                            e.stopPropagation();
                            const ok = await silentConfirm({
                              title: '关闭项目标签页',
                              message: `确认关闭「${t.title}」吗？该标签页下的聊天记录与会话状态将被清理（全局长期记忆保留）。`,
                              confirmLabel: '关闭标签',
                              danger: true
                            });
                            if (ok) onRemoveThread(t.id);
                          }}
                        >
                          ×
                        </span>
                      ) : null}
                    </span>
                  )
                };
              })}
            />
          </div>
          <button
            type="button"
            className="ptb-new-btn"
            title="新建独立项目标签页（彻底隔离旧上下文，保留全部历史在原标签）"
            onClick={async () => {
              await onCreateThread({ switchTo: true });
              flashToast('已开启新项目标签页，旧上下文已隔离 ✓');
            }}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M6 2v8M2 6h8" strokeLinecap="round" />
            </svg>
            <span>新项目</span>
          </button>
        </div>
      ) : null}

      <FluidPresence
        present={Boolean(task && (task.status === 'running' || task.status === 'queued' || task.status === 'needs_approval'))}
        exitMs={190}
        className="nm-collapse-strip"
      >
        {task && (task.status === 'running' || task.status === 'queued' || task.status === 'needs_approval') ? (
        <div className={`work-progress-strip ${task.status === 'needs_approval' ? 'approval' : 'running'}`}>
          <div className="wps-bar">
            <div className="wps-bar-fill" />
          </div>
          <div className="wps-inner">
            <span className={`wps-dot ${task.status === 'needs_approval' ? 'warn' : ''}`} />
            <span className="wps-title">
              {task.status === 'needs_approval'
                ? '等待你的批准'
                : task.status === 'queued'
                ? '排队中'
                : `${bot.name} 工作中`}
            </span>
            <span className="wps-step">
              {(() => {
                const lines = String(task.live || '')
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                return lines.length ? lines[lines.length - 1] : task.label || '正在思考与处理…';
              })()}
            </span>
            {task.createdAt ? <span className="wps-elapsed">{taskElapsed}s</span> : null}
            {task.status === 'running' ? (
              <button type="button" className="wps-stop" onClick={() => onStop(task.id)}>
                停止
              </button>
            ) : null}
          </div>
        </div>
        ) : null}
      </FluidPresence>

      <FluidPresence present={searchOpen} exitMs={170} className="nm-collapse-strip">
        {searchOpen ? (
        <div className="chat-search-bar">
          <input
            ref={searchInputRef}
            autoFocus
            value={searchQuery}
            placeholder="搜索当前对话消息、派活或圆桌内容…（Esc 关闭）"
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchQuery('');
                setSearchOpen(false);
              }
            }}
          />
          <span className="chat-search-count">
            {searchQuery.trim() ? `匹配 ${visibleMessages.length} 条` : `共 ${messages.length} 条`}
          </span>
          <button
            className="icon-btn small"
            onClick={() => {
              setSearchQuery('');
              setSearchOpen(false);
            }}
          >
            ×
          </button>
        </div>
        ) : null}
      </FluidPresence>

      <div className="chat-stage">
      {displayEntries.length > 0 ? (
        <ChatTimelineScrubber
          entries={scrubberEntries}
          scrollElRef={listRef}
          searchActive={isSearching}
          onEnsureIndex={ensureScrubberEntryIndex}
          onScrubStart={() => {
            cancelAutoPin();
          }}
          onJumpBottom={() => scrollToBottom(true)}
        />
      ) : null}
      <div
        className={`messages ${scrubberEntries.length > 0 ? 'has-scrubber' : ''}`}
        ref={listRef}
        onScroll={onScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) {
            cancelAutoPin();
          }
        }}
        onPointerDown={(e) => {
          // 用户按住右侧原生滚动条拖动时立刻解除自动钉底，绝不抢滚动条
          const el = listRef.current;
          if (el && e.clientX >= el.getBoundingClientRect().right - 20) {
            cancelAutoPin();
          }
        }}
      >
        <DirectionalStage
          activeKey={`${bot.id}:${currentThreadId}`}
          order={threadStageOrder}
          className={`nm-chat-switch nm-dir-${navDirection > 0 ? 'down' : 'up'}`}
        >
        {messages.filter((m) => m.kind !== 'routine').length === 0 ? (
          <BentoWorkspaceHome
            bot={bot}
            allBots={allBots}
            allTasks={allTasks}
            engines={engines}
            engine={engine}
            suggestions={suggestions}
            autonomyMode={autonomyMode}
            onAutonomyChange={onAutonomyChange}
            onSend={(promptText) => onSend(promptText)}
            onOpenPanel={onPanel}
            onOpenSettings={onOpenSettings}
            onOpenWorkbench={onOpenWorkbench}
            onOpenLocalModels={onOpenLocalModels}
            onOpenCommandPalette={onOpenCommandPalette}
          />
        ) : displayEntries.length === 0 ? (
          <div className="empty">
            <p>没有找到包含「{searchQuery}」的消息。</p>
          </div>
        ) : (
          <>
            {hiddenCount > 0 ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0 12px' }}>
                <button
                  type="button"
                  className="btn-ghost slim"
                  onClick={() => {
                    const el = listRef.current;
                    const prevHeight = el ? el.scrollHeight : 0;
                    setVisibleCount((c) => c + 50);
                    if (el) {
                      requestAnimationFrame(() => {
                        const diff = el.scrollHeight - prevHeight;
                        if (diff > 0) el.scrollTop += diff;
                      });
                    }
                  }}
                >
                  加载更早消息（还有 {hiddenCount} 条）
                </button>
              </div>
            ) : null}
            {windowedEntries.map((entry) => {
              if (entry.type === 'date') {
                return (
                  <div key={entry.key} className="date-divider">
                    <span>{entry.label}</span>
                  </div>
                );
              }
              if (entry.type === 'err-group') {
                return (
                  <div key={entry.key} data-tl-key={entry.key}>
                    <ErrorGroupCard
                      bot={bot}
                      senderBot={entry.senderBot}
                      isGroup={bot.kind === 'group'}
                      latest={entry.latest}
                      items={entry.items}
                      diagnosis={entry.diagnosis}
                      lastUserPrompt={entry.lastUserPrompt}
                      onRetry={onRetry}
                      onOpenSettings={onOpenSettings}
                      onFallbackToEngine={onFallbackToEngine}
                      onSelectBot={onSelectBot}
                    />
                  </div>
                );
              }
              return (
                <div key={entry.key} data-tl-key={entry.key}>
                  <MessageItem
                    bot={bot}
                    allBots={allBots}
                    message={entry.message}
                    approvedStepNote={entry.approvedStepNote}
                    onStop={onStop}
                    onRetry={onRetry}
                    onApprove={onApprove}
                    onReject={onReject}
                    onAnswer={onAnswer}
                    onAddRound={onAddRound}
                    onAdoptRoundtable={onAdoptRoundtable}
                    onQuote={handleQuote}
                    onEditAndResend={onEditAndResend}
                    onSaveMemory={onSaveMemory}
                    onInspectDiff={handleInspectDiff}
                    onRollbackDiff={onRollbackDiff}
                    onSelectBot={onSelectBot}
                  />
                </div>
              );
            })}
          </>
        )}
        </DirectionalStage>
      </div>
      {isFileDragOver ? (
        <div className="nm-drop-ghost" aria-hidden="true">
          <div className="nm-drop-ghost-card">
            <span className="nm-drop-badge">+</span>
            <strong>松开即可附加本地文件</strong>
            <small>支持多文件与代码文件直接传入当前对话</small>
          </div>
        </div>
      ) : null}
      </div>

      <div className="composer-wrap">
        <FluidPresence present={showJumpBottom} exitMs={150}>
          {showJumpBottom ? (
            <button className="jump-bottom-btn" onClick={() => scrollToBottom(true)}>
              回到底部 ↓
            </button>
          ) : null}
        </FluidPresence>

        <FluidPresence present={Boolean(toast)} exitMs={180}>
          {toast ? <div className="composer-toast">{toast}</div> : null}
        </FluidPresence>

        <FluidPresence present={Boolean(popup && activeListLen > 0)} exitMs={150} className="nm-popup-anchor">
        {popup === 'slash' && slashFilter.length > 0 ? (
          <div className="composer-popup popup-spring">
            <div className="popup-head">快捷技能（↑↓ 选择，Enter 确认）</div>
            <div className="popup-list-inner" ref={popupListRef}>
              <SpringSlidingRail containerRef={popupListRef} activeKey={activePopupKey} watchKey={slashFilter.length} />
              {slashFilter.map((s, idx) => (
                <button
                  key={s.cmd}
                  data-rail-id={s.cmd}
                  className={`popup-item ${idx === activeIdx ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => applySlash(s)}
                >
                  <span className="popup-cmd">{s.cmd.trim()}</span>
                  <span className="popup-title">{s.title}</span>
                  <span className="popup-desc">{s.desc}</span>
                </button>
              ))}
            </div>
          </div>
        ) : popup === 'mention' && mentionBots.length > 0 ? (
          <div className="composer-popup popup-spring">
            <div className="popup-head">提及团队成员</div>
            <div className="popup-list-inner" ref={popupListRef}>
              <SpringSlidingRail containerRef={popupListRef} activeKey={activePopupKey} watchKey={mentionBots.length} />
              {mentionBots.map((mb, idx) => {
                const effState =
                  mb.id === '__all__'
                    ? null
                    : resolveEffectiveGroupMember(mb, bot, currentThread);
                return (
                  <button
                    key={mb.id}
                    data-rail-id={mb.id}
                    className={`popup-item ${idx === activeIdx ? 'active' : ''}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => applyMention(mb)}
                  >
                    <BlobAvatar color={mb.color} variant={mb.blob} size={20} />
                    <span className="popup-title">@{mb.name}</span>
                    <span className="popup-desc">{mb.role}</span>
                    {effState ? (
                      <span className="popup-model-tag">
                        {shortModelLabel(effState.baseModel, mb.engine)} · {shortTierLabel(effState.effort, effState.baseModel, mb.engine)}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : popup === 'file' && fileCandidates.length > 0 ? (
          <div className="composer-popup popup-spring">
            <div className="popup-head">引用工作区文件（# 或单聊 @）</div>
            <div className="popup-list-inner" ref={popupListRef}>
              <SpringSlidingRail containerRef={popupListRef} activeKey={activePopupKey} watchKey={fileCandidates.length} />
              {fileCandidates.map((fp, idx) => (
                <button
                  key={fp}
                  data-rail-id={fp}
                  className={`popup-item ${idx === activeIdx ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => applyFilePick(fp)}
                >
                  <span className="popup-cmd">📄</span>
                  <span className="popup-title" style={{ fontWeight: 500 }}>{fp}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        </FluidPresence>

        <div ref={composerBoxRef} className={`composer ${rtOpen ? 'rt-mode' : ''}`}>
          {rtOpen && canRoundtable ? (
            <div className="rt-launcher">
              <div className="rt-launcher-group">
                <span className="rt-launcher-label">参会席位</span>
                {candidateBots.map((cb) => {
                  const checked = rtParticipants.includes(cb.id);
                  return (
                    <button
                      key={cb.id}
                      type="button"
                      className={`rt-chip ${checked ? 'active' : ''}`}
                      onClick={() => {
                        setRtParticipants((prev) => {
                          if (prev.includes(cb.id)) {
                            return prev.length > 1 ? prev.filter((x) => x !== cb.id) : prev;
                          }
                          if (prev.length >= 3) return [...prev.slice(1), cb.id];
                          return [...prev, cb.id];
                        });
                      }}
                    >
                      <BlobAvatar color={cb.color} variant={cb.blob} size={14} />
                      <span>{cb.name}</span>
                    </button>
                  );
                })}
              </div>

              <div className="rt-launcher-group">
                <span className="rt-launcher-label">模式</span>
                {(
                  [
                    ['review', '挑刺评审'],
                    ['compare', '路线比选'],
                    ['debate', '交叉辩论']
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`rt-chip ${rtMode === k ? 'active' : ''}`}
                    onClick={() => {
                      setRtMode(k);
                      if (k === 'debate') setRtRounds(2);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="rt-launcher-group">
                <span className="rt-launcher-label">轮次</span>
                {[1, 2].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`rt-chip ${rtRounds === n ? 'active' : ''}`}
                    onClick={() => setRtRounds(n)}
                  >
                    {n}轮
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="rt-launcher-close"
                title="退出圆桌模式"
                onClick={() => setRtOpen(false)}
              >
                ×
              </button>
            </div>
          ) : null}

          {replyTarget ? (
            <div className="composer-reply-bar">
              <span>
                ↪ 回复 <strong>@{replyTarget.author}</strong>：{replyTarget.snippet}
              </span>
              <button type="button" onClick={() => setReplyTarget(null)} title="取消引用">
                ×
              </button>
            </div>
          ) : null}

          {voicePhase === 'recording' ? (
            <div className="voice-live-bar">
              <span className="voice-rec-dot" aria-hidden="true" />
              <div className="voice-waveform" aria-hidden="true">
                {voiceLevels.map((lv, i) => (
                  <span key={i} style={{ transform: `scaleY(${lv.toFixed(2)})` }} />
                ))}
              </div>
              <span className="voice-live-label">正在聆听 · {fmtVoiceTime(voiceElapsedMs)}</span>
              <span className="voice-live-hint">Alt+V / 点击麦克风完成转写</span>
              <div className="voice-live-actions">
                <button type="button" className="btn-ghost slim" onClick={cancelVoice}>
                  取消
                </button>
                <button type="button" className="btn-primary slim" onClick={stopAndTranscribeVoice}>
                  完成转写
                </button>
              </div>
            </div>
          ) : voicePhase === 'transcribing' ? (
            <div className="voice-live-bar transcribing">
              <span className="tl-spinner-ring" aria-hidden="true" />
              <span className="shimmer-text">{voiceStatusNote || '离线转写中…'}</span>
            </div>
          ) : voiceError ? (
            <div className="voice-inline-alert">
              <span>{voiceError}</span>
              <div className="voice-live-actions">
                {onOpenVoiceSettings ? (
                  <button
                    type="button"
                    className="btn-ghost slim"
                    onClick={() => {
                      setVoiceError(null);
                      onOpenVoiceSettings();
                    }}
                  >
                    去设置配置 →
                  </button>
                ) : null}
                <button type="button" className="icon-btn" onClick={() => setVoiceError(null)} title="关闭提示">
                  ×
                </button>
              </div>
            </div>
          ) : null}

          {attachments.length > 0 ? (
            <div className="composer-attachments">
              {attachments.map((file) => {
                const imgUrl = isImagePath(file) && api?.files?.fileUrl ? api.files.fileUrl(file) : '';
                return (
                  <span key={file} className={`att-chip ${imgUrl ? 'att-img-chip' : ''}`} title={file}>
                    {imgUrl ? (
                      <img src={imgUrl} alt={baseName(file)} className="att-thumb" />
                    ) : null}
                    <span className="att-name">{imgUrl ? baseName(file) : `⌗ ${baseName(file)}`}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((x) => x !== file))}
                      title="移除附件"
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          ) : null}

          <textarea
            ref={taRef}
            rows={1}
            value={text}
            placeholder={placeholderText}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items || []);
              const imgItem = items.find((it) => it.type && it.type.startsWith('image/'));
              if (imgItem && api?.files?.saveClipboardImage) {
                const blob = imgItem.getAsFile();
                if (blob) {
                  e.preventDefault();
                  const ext = (imgItem.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
                  const reader = new FileReader();
                  reader.onload = async () => {
                    try {
                      const saved = await api.files.saveClipboardImage(String(reader.result || ''), ext);
                      if (saved) setAttachments((prev) => Array.from(new Set([...prev, saved])));
                    } catch (err) {}
                  };
                  reader.readAsDataURL(blob);
                }
              }
            }}
            onChange={(e) => {
              onInputChange(e.target.value);
              syncTextareaHeight();
            }}
            onKeyDown={(e) => {
              if (popup && activeListLen > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIdx((i) => (i + 1) % activeListLen);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIdx((i) => (i - 1 + activeListLen) % activeListLen);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  if (popup === 'slash' && slashFilter[activeIdx]) applySlash(slashFilter[activeIdx]);
                  else if (popup === 'mention' && mentionBots[activeIdx]) applyMention(mentionBots[activeIdx]);
                  else if (popup === 'file' && fileCandidates[activeIdx]) applyFilePick(fileCandidates[activeIdx]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setPopup(null);
                  return;
                }
              }
              if (e.key === 'ArrowUp' && !text && lastSentByUser) {
                e.preventDefault();
                setText(lastSentByUser);
                setTimeout(syncTextareaHeight, 0);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="composer-bar" ref={menuWrapRef}>
            <div className="composer-tools">
              <button className="tool-btn" title="附加本地文件（也支持直接拖拽）" onClick={pickFiles}>
                ＋
              </button>
              <button
                className={`tool-btn ${popup === 'slash' ? 'active' : ''}`}
                title="快捷技能 (/)"
                onClick={() => {
                  setOpenMenu(null);
                  if (popup === 'slash') {
                    setPopup(null);
                  } else {
                    if (!text.startsWith('/')) setText('/');
                    setPopup('slash');
                    setActiveIdx(0);
                    taRef.current?.focus();
                  }
                }}
              >
                /
              </button>
              {isGroup ? (
                <button
                  className={`tool-btn ${popup === 'mention' ? 'active' : ''}`}
                  title="点名群成员 (@)"
                  onClick={() => {
                    setOpenMenu(null);
                    if (popup === 'mention') {
                      setPopup(null);
                    } else {
                      if (!/(^|\s)@[^\s@]*$/.test(text)) {
                        setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@`);
                      }
                      setPopup('mention');
                      setActiveIdx(0);
                      taRef.current?.focus();
                    }
                  }}
                >
                  @
                </button>
              ) : null}
              {isGroup ? (
                <button
                  type="button"
                  className="tool-pill-btn"
                  title="插入 @全体 让所有群成员同时回复"
                  onClick={() => {
                    setOpenMenu(null);
                    if (!text.includes('@全体')) {
                      setText((t) => `@全体 ${t}`.trimStart());
                    }
                    taRef.current?.focus();
                  }}
                >
                  <span>@全体</span>
                </button>
              ) : null}
              {canRoundtable && candidateBots.length > 0 ? (
                <button
                  type="button"
                  className={`tool-pill-btn ${rtOpen ? 'active' : ''}`}
                  title="在群内发起多 Bot 圆桌会议（并行研讨 + 主持拍板）"
                  onClick={() => {
                    setOpenMenu(null);
                    setRtOpen((v) => !v);
                    setPopup(null);
                    taRef.current?.focus();
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <circle cx="8" cy="8" r="5.3" />
                    <circle cx="8" cy="2.3" r="1.2" fill="currentColor" />
                    <circle cx="3.1" cy="11" r="1.2" fill="currentColor" />
                    <circle cx="12.9" cy="11" r="1.2" fill="currentColor" />
                  </svg>
                  <span>圆桌</span>
                </button>
              ) : null}

              {onAutonomyChange ? (
                <div className="composer-pop-anchor">
                  <button
                    type="button"
                    className={`composer-select-pill mode-${autonomyMode} ${openMenu === 'autonomy' ? 'open' : ''}`}
                    title="切换全局自主执行权限"
                    onClick={() => {
                      setPopup(null);
                      setOpenMenu((m) => (m === 'autonomy' ? null : 'autonomy'));
                    }}
                  >
                    <span className={`pill-dot mode-${autonomyMode}`} />
                    <span>
                      {autonomyMode === 'plan' ? '规划只读' : autonomyMode === 'auto' ? '全自动' : '安全自动'}
                    </span>
                    <span className="pill-caret">▾</span>
                  </button>
                  {openMenu === 'autonomy' ? (
                    <div className="composer-popover" role="menu">
                      <div className="cp-head">自主执行权限</div>
                      {(
                        [
                          ['plan', '规划只读', '只做分析与方案，严禁修改文件或执行命令'],
                          ['safe', '安全自动', '常规读写自动放行，高风险操作弹窗确认（推荐）'],
                          ['auto', '全自动', '非破坏性实操自动跑到底，系统禁区仍硬拦截']
                        ] as const
                      ).map(([k, label, desc]) => (
                        <button
                          key={k}
                          type="button"
                          className={`cp-item ${autonomyMode === k ? 'active' : ''}`}
                          onClick={() => {
                            onAutonomyChange(k);
                            setOpenMenu(null);
                          }}
                        >
                          <span className={`pill-dot mode-${k}`} />
                          <div className="cp-meta">
                            <strong>{label}</strong>
                            <span>{desc}</span>
                          </div>
                          {autonomyMode === k ? <span className="cp-check">✓</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {!isGroup ? (
                <>
                  <div className="composer-pop-anchor">
                    {(() => {
                      const singleState = resolveEffectiveSingleModel(bot, currentThread);
                      const dotClass = tierDotClass(singleState.effort);
                      return (
                        <>
                          <button
                            type="button"
                            className={`composer-select-pill ${dotClass} ${openMenu === 'model' ? 'open' : ''}`}
                            title={
                              singleState.baseModel
                                ? `当前基础模型：${singleState.baseModel}（点击切换基础模型或仅本项目生效）`
                                : '当前跟随引擎 / 供应商默认模型（点击切换）'
                            }
                            onClick={() => {
                              setPopup(null);
                              setOpenMenu((m) => (m === 'model' ? null : 'model'));
                            }}
                          >
                            <span className={`pill-dot ${dotClass}`} />
                            <span>{shortModelLabel(singleState.baseModel, engine)}</span>
                            {singleState.isThreadScoped ? <em className="pill-scope-badge">本项目</em> : null}
                            <span className="pill-caret">▾</span>
                          </button>
                          {openMenu === 'model' ? (
                            <SingleBotModelPopover
                              bot={bot}
                              activeThread={currentThread}
                              hasMultipleThreads={threads.length > 1}
                              onSelectModel={handleModelUpdate}
                              onClose={() => setOpenMenu(null)}
                            />
                          ) : null}
                        </>
                      );
                    })()}
                  </div>

                  <div className="composer-pop-anchor">
                    {(() => {
                      const singleState = resolveEffectiveSingleModel(bot, currentThread);
                      const curEffort = singleState.effort;
                      const tiers = getTiersForModel(singleState.baseModel, engine, singleCatalog.catalog);
                      const effortScope = singleState.isThreadScoped && currentThread ? 'thread' : 'bot';
                      const dotClass = tierDotClass(curEffort);
                      return (
                        <>
                          <button
                            type="button"
                            className={`composer-select-pill ${dotClass} ${openMenu === 'effort' ? 'open' : ''}`}
                            title={`切换「${shortModelLabel(singleState.baseModel, engine)}」档位`}
                            onClick={() => {
                              setPopup(null);
                              setOpenMenu((m) => (m === 'effort' ? null : 'effort'));
                            }}
                          >
                            <span className={`pill-dot ${dotClass}`} />
                            <span>
                              档位 · {shortTierLabel(curEffort, singleState.baseModel, engine)}
                            </span>
                            <span className="pill-caret">▾</span>
                          </button>
                          {openMenu === 'effort' ? (
                            <div className="composer-popover" role="menu">
                              <div className="cp-head">
                                {shortModelLabel(singleState.baseModel, engine)} · 选择档位
                              </div>
                              {tiers.map((tier) => (
                                <button
                                  key={tier.id}
                                  type="button"
                                  className={`cp-item ${curEffort === tier.id ? 'active' : ''}`}
                                  onClick={() => {
                                    handleModelUpdate({
                                      botId: bot.id,
                                      threadId: currentThread?.id || null,
                                      scope: effortScope,
                                      model: singleState.baseModel || null,
                                      effort: tier.id
                                    });
                                    setOpenMenu(null);
                                  }}
                                >
                                  <span className={`pill-dot ${tierDotClass(tier.id)}`} />
                                  <div className="cp-meta">
                                    <strong>{tier.label}</strong>
                                    <span>
                                      {tier.id === 'low'
                                        ? '最快响应、直给结论，适合简单问答与查状态'
                                        : tier.id === 'medium'
                                        ? '均衡速度与推理深度，适合日常开发协作'
                                        : tier.id === 'xhigh'
                                        ? '最高推理深度（XHigh），适合复杂架构设计与深度排查'
                                        : tier.rawModelId
                                        ? `对应底层型号：${tier.rawModelId}`
                                        : '充分展开思考、排查上下游与边界条件'}
                                    </span>
                                  </div>
                                  {curEffort === tier.id ? <span className="cp-check">✓</span> : null}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </>
                      );
                    })()}
                  </div>
                </>
              ) : (
                <div className="composer-pop-anchor">
                  {(() => {
                    const preset = (currentThread?.groupPresetMode || bot.groupPresetMode || 'default') as
                      | 'default'
                      | 'speed'
                      | 'balanced'
                      | 'deep'
                      | 'custom';
                    let summaryText = `群模型 · ${presetModeLabel(preset)}`;
                    let dotEffort = preset === 'speed' ? 'low' : preset === 'balanced' ? 'medium' : 'high';
                    if (draftGroupPreview?.mode === 'all') {
                      summaryText = `全员 ${groupMembers.length} 席 · ${presetModeLabel(preset)}`;
                    } else if (draftGroupPreview?.mode === 'mention' && draftGroupPreview.targets.length === 1) {
                      const t = draftGroupPreview.targets[0];
                      const st = resolveEffectiveGroupMember(t, bot, currentThread);
                      summaryText = `@${t.name} · ${shortModelLabel(st.baseModel, t.engine)} (${shortTierLabel(st.effort, st.baseModel, t.engine)})`;
                      dotEffort = st.effort;
                    } else if (draftGroupPreview?.mode === 'mention' && draftGroupPreview.targets.length > 1) {
                      summaryText = `将回复 ${draftGroupPreview.targets.length} 席 · ${presetModeLabel(preset)}`;
                    } else if (groupHostBot) {
                      const st = resolveEffectiveGroupMember(groupHostBot, bot, currentThread);
                      summaryText = `主持 ${groupHostBot.name} · ${shortModelLabel(st.baseModel, groupHostBot.engine)} (${shortTierLabel(st.effort, st.baseModel, groupHostBot.engine)})`;
                      dotEffort = st.effort;
                    }
                    const dotClass = tierDotClass(dotEffort);
                    return (
                      <>
                        <button
                          type="button"
                          className={`composer-select-pill ${dotClass} ${openMenu === 'model' ? 'open' : ''}`}
                          title="按群成员分别配置或一键切换情景模型（每个成员均带独立档位胶囊）"
                          onClick={() => {
                            setPopup(null);
                            setOpenMenu((m) => (m === 'model' ? null : 'model'));
                          }}
                        >
                          <span className={`pill-dot ${dotClass}`} />
                          <span>{summaryText}</span>
                          <span className="pill-caret">▾</span>
                        </button>
                        {openMenu === 'model' ? (
                          <GroupModelMatrixPopover
                            group={bot}
                            activeThread={currentThread}
                            hasMultipleThreads={threads.length > 1}
                            members={groupMembers}
                            hostBot={groupHostBot}
                            highlightedIds={highlightedMemberIds}
                            onUpdateModel={handleModelUpdate}
                            onApplyPreset={handleApplyGroupPreset}
                            onFlash={flashToast}
                            onClose={() => setOpenMenu(null)}
                          />
                        ) : null}
                      </>
                    );
                  })()}
                </div>
              )}

              {estTokens >= 800 && onCompact ? (
                <button
                  type="button"
                  className="context-pill-btn"
                  title="当前估算上下文大小，点击一键 /compact 压缩省 token"
                  onClick={() => {
                    onCompact();
                    flashToast('正在压缩上下文…');
                  }}
                >
                  ~{estTokens >= 1000 ? `${(estTokens / 1000).toFixed(1)}k` : estTokens} tok · 压缩
                </button>
              ) : null}
            </div>
            <div className="composer-submit-group">
              {isRunning ? (
                <button
                  type="button"
                  className="stop-pill-btn"
                  onClick={() => {
                    if (onStopAll) onStopAll();
                    else if (task?.id) onStop(task.id);
                    flashToast('已停止当前任务');
                  }}
                  title="停止当前运行及排队任务 (Esc)"
                >
                  ■ 停止
                </button>
              ) : null}
              <button
                type="button"
                className={`voice-mic-btn ${voicePhase}`}
                onClick={toggleVoice}
                disabled={voicePhase === 'transcribing'}
                title={
                  voicePhase === 'recording'
                    ? '停止录音并转写 (Alt+V)'
                    : voicePhase === 'transcribing'
                    ? '正在离线转写…'
                    : '离线语音输入 (Alt+V)'
                }
                aria-label="语音输入"
              >
                {voicePhase === 'transcribing' ? (
                  <span className="tl-spinner-ring" aria-hidden="true" />
                ) : voicePhase === 'recording' ? (
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <rect x="4" y="4" width="8" height="8" rx="1.8" />
                  </svg>
                ) : (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="3" width="6" height="11" rx="3" />
                    <path d="M5 11a7 7 0 0 0 14 0" />
                    <path d="M12 18v3" />
                    <path d="M9 21h6" />
                  </svg>
                )}
              </button>
              <button
                className="send-btn"
                onClick={send}
                disabled={!text.trim() && attachments.length === 0}
                title="发送 (Enter)"
              >
                ↑
              </button>
            </div>
          </div>
        </div>
        <div className="composer-note">{footerNote}</div>
      </div>

      <FluidModal open={Boolean(diffDrawer)}>
      {diffDrawer ? (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setDiffDrawer(null)}>
          <div className="modal diff-modal">
            <div className="modal-head">
              <h3>
                文件改动审阅 · {diffDrawer.diff.fileCount} 个文件（
                <span className="diff-add">+{diffDrawer.diff.insertions}</span> /{' '}
                <span className="diff-del">-{diffDrawer.diff.deletions}</span>）
              </h3>
              <button className="icon-btn" onClick={() => setDiffDrawer(null)}>
                ×
              </button>
            </div>
            <div className="modal-body diff-modal-body">
              <div className="diff-file-list">
                {diffDrawer.diff.files.map((f) => (
                  <div key={f.file} className="diff-file-row">
                    <code>{f.file}</code>
                    <span>
                      {f.untracked ? (
                        <em className="diff-add">新文件</em>
                      ) : (
                        <>
                          <em className="diff-add">+{f.insertions}</em>{' '}
                          <em className="diff-del">-{f.deletions}</em>
                        </>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <pre className="diff-code-view">
                {(diffDrawer.diff.patch || '（仅包含新增未追踪文件）').split('\n').map((line, idx) => {
                  const cls = line.startsWith('+') && !line.startsWith('+++')
                    ? 'dl-add'
                    : line.startsWith('-') && !line.startsWith('---')
                    ? 'dl-del'
                    : line.startsWith('@@') || line.startsWith('diff --git')
                    ? 'dl-hunk'
                    : '';
                  return (
                    <div key={idx} className={cls}>
                      {line}
                    </div>
                  );
                })}
              </pre>
            </div>
            <div className="modal-foot">
              {!diffDrawer.diff.rolledBack && onRollbackDiff ? (
                <button
                  type="button"
                  className="btn-ghost slim danger"
                  onClick={async () => {
                    const target = diffDrawer;
                    const ok = await silentConfirm({
                      title: '回滚 Git 快照',
                      message: '确认将工作区文件回滚到该次执行前的 Git 快照吗？',
                      confirmLabel: '确认回滚',
                      danger: true
                    });
                    if (ok) {
                      onRollbackDiff(target.messageId, target.diff);
                      setDiffDrawer(null);
                    }
                  }}
                >
                  回滚到执行前
                </button>
              ) : null}
              <button type="button" className="btn-primary slim" onClick={() => setDiffDrawer(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
      </FluidModal>
    </section>
  );
}

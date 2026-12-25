import React, { useEffect, useMemo, useState } from 'react';
import { Bot, Message, RoundtableData, RoundtableSeat } from '../types';
import { BlobAvatar } from './BlobAvatar';
import { Markdown } from './Markdown';

interface Props {
  mainBot: Bot;
  verdictHost?: Bot;
  message: Message;
  onStop: (taskId: string) => void;
  onAddRound: (messageId: string, focus: string) => void;
  onAdopt: (messageId: string, targetName?: string, round?: number) => void;
}

function fmtDur(ms?: number) {
  if (!ms || ms < 100) return '';
  const sec = ms / 1000;
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m${Math.round(sec % 60)}s`;
}

function modeLabel(mode: RoundtableData['mode']) {
  if (mode === 'compare') return '路线比选';
  if (mode === 'debate') return '交叉辩论';
  return '挑刺评审';
}

function dirShortName(dir?: string | null) {
  if (!dir) return '';
  const parts = dir.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

function cleanSeatBody(raw: string) {
  return String(raw || '')
    .replace(/^\s*(?:【\s*立场\s*[：:][^】]+】\s*)*(?:【\s*工作量\s*[：:][^】]+】\s*)*/, '')
    .trim();
}

function buildMinutesMarkdown(mainBot: Bot, rt: RoundtableData) {
  const lines: string[] = [];
  lines.push(`# 圆桌会议纪要：${rt.topic}`);
  lines.push(`- **模式**：${modeLabel(rt.mode)}（共 ${rt.totalRounds} 轮）`);
  lines.push(`- **参会席位**：${rt.participants.map((p) => `${p.name}（${p.role}）`).join('、')}`);
  lines.push(`- **议题问题**：${rt.question}`);
  if (rt.contextMeta?.projectDir) {
    lines.push(`- **事实锚定**：${rt.contextMeta.projectDir}（${rt.contextMeta.fileCount || 0} 个真实文件）`);
  }
  lines.push('');
  const rounds = Array.from(new Set(rt.seats.map((s) => s.round))).sort((a, b) => a - b);
  for (const r of rounds) {
    lines.push(`## 第 ${r} 轮${r === 1 ? ' · 独立盲评' : ' · 交叉交锋'}`);
    if (rt.focusNotes && rt.focusNotes[String(r)]) {
      lines.push(`> 追问焦点：${rt.focusNotes[String(r)]}`);
    }
    for (const s of rt.seats.filter((x) => x.round === r)) {
      const badge = [s.stanceLabel, s.effort ? `工作量 ${s.effort}` : ''].filter(Boolean).join(' · ');
      lines.push(`### ${s.name}（${s.role}）${badge ? ` [${badge}]` : ''}`);
      lines.push(s.content || '（无内容）');
      lines.push('');
    }
  }
  if (rt.verdict && rt.verdict.content) {
    lines.push(`## ${mainBot.name} 最终拍板裁决`);
    lines.push(rt.verdict.content);
  }
  return lines.join('\n');
}

function SeatCard({
  seat,
  meetingIdle,
  startedAt,
  onStop,
  onAdoptSeat
}: {
  seat: RoundtableSeat;
  meetingIdle: boolean;
  startedAt: string;
  onStop: (taskId: string) => void;
  onAdoptSeat: () => void;
}) {
  const running = seat.status === 'running';
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!running) return;
    const t0 = Date.now();
    const base = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
    setElapsed(base > 120 ? 0 : base);
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - t0) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [running, startedAt]);

  const body = cleanSeatBody(seat.content);
  const dur = fmtDur(seat.durationMs);

  return (
    <div className={`rt-seat-card ${seat.status}`}>
      <div className="rt-seat-top" style={{ borderTopColor: seat.color || '#00b3a4' }}>
        <div className="rt-seat-who">
          <BlobAvatar color={seat.color} variant={seat.blob} size={24} />
          <div className="rt-seat-titles">
            <span className="rt-seat-name">{seat.name}</span>
            <span className="rt-seat-role">{seat.role}</span>
          </div>
        </div>
        <div className="rt-seat-badges">
          {seat.stanceLabel ? (
            <span className={`rt-stance ${seat.stance || 'conditional'}`}>{seat.stanceLabel}</span>
          ) : null}
          {seat.effort ? <span className="rt-effort">工作量 {seat.effort}</span> : null}
        </div>
      </div>

      <div className="rt-seat-body">
        {running && !body ? (
          <div className="thinking-row">
            <div className="thinking">
              <span />
              <span />
              <span />
            </div>
            <span className="thinking-label">发言构思中 · {elapsed}s</span>
          </div>
        ) : (
          <div className={`msg-content ${running ? 'streaming' : ''} ${seat.status === 'error' ? 'msg-error' : ''}`}>
            <Markdown text={body || seat.content} />
          </div>
        )}
      </div>

      <div className="rt-seat-foot">
        <div className="rt-seat-meta">
          {seat.model ? <span className="model-badge">{seat.model}</span> : null}
          {dur ? <span className="model-badge">{dur}</span> : null}
        </div>
        <div className="rt-seat-btns">
          {running && seat.taskId ? (
            <button className="stop-link" onClick={() => onStop(seat.taskId!)}>
              停止
            </button>
          ) : null}
          {!running && meetingIdle && seat.status === 'done' ? (
            <button className="rt-adopt-seat-btn" onClick={onAdoptSeat} title={`直接采纳 ${seat.name} 的方案派活落地`}>
              采纳此方案 →
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function RoundtableCard({ mainBot, verdictHost, message, onStop, onAddRound, onAdopt }: Props) {
  const verdictActor = verdictHost || mainBot;
  const rt = message.roundtable!;
  const [collapsed, setCollapsed] = useState(false);
  const [askRoundOpen, setAskRoundOpen] = useState(false);
  const [focusInput, setFocusInput] = useState('');
  const [copied, setCopied] = useState(false);

  const isRunning =
    message.status === 'running' ||
    rt.seats.some((s) => s.status === 'running') ||
    rt.verdict?.status === 'running';

  const rounds = useMemo(() => {
    const nums = Array.from(new Set(rt.seats.map((s) => s.round))).sort((a, b) => a - b);
    return nums.length ? nums : [1];
  }, [rt.seats]);

  const statusText = useMemo(() => {
    if (rt.verdict?.status === 'running') return `${mainBot.name} 正在综合拍板…`;
    if (isRunning) return `第 ${rt.currentRound}/${rt.totalRounds} 轮并行研讨中…`;
    return `共 ${rt.totalRounds} 轮 · 已裁决`;
  }, [rt.verdict?.status, isRunning, rt.currentRound, rt.totalRounds, mainBot.name]);

  const totalDur = fmtDur(message.durationMs);

  const submitAddRound = () => {
    onAddRound(message.id, focusInput.trim());
    setFocusInput('');
    setAskRoundOpen(false);
  };

  const copyMinutes = () => {
    navigator.clipboard?.writeText(buildMinutesMarkdown(mainBot, rt));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="msg-row bot roundtable-row">
      <div className="rt-arena">
        <div className="rt-header">
          <div className="rt-header-left">
            <span className="rt-badge-main">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <circle cx="8" cy="8" r="5.5" />
                <circle cx="8" cy="2.2" r="1.3" fill="currentColor" />
                <circle cx="3" cy="11" r="1.3" fill="currentColor" />
                <circle cx="13" cy="11" r="1.3" fill="currentColor" />
              </svg>
              圆桌会议
            </span>
            <span className="rt-badge-mode">{modeLabel(rt.mode)}</span>
            {rt.contextMeta?.projectDir ? (
              <span
                className="rt-badge-ctx"
                title={`已自动注入真实目录快照：${rt.contextMeta.projectDir}（${rt.contextMeta.fileCount || 0} 个文件）`}
              >
                ⌗ 已锚定 {dirShortName(rt.contextMeta.projectDir)} ({rt.contextMeta.fileCount || 0} 文件)
              </span>
            ) : null}
          </div>

          <div className="rt-header-right">
            <div className="rt-avatars">
              {rt.participants.map((p) => (
                <span key={p.botId} className="rt-avatar-wrap" title={`${p.name} · ${p.role}`}>
                  <BlobAvatar color={p.color} variant={p.blob} size={20} />
                </span>
              ))}
            </div>
            <span className={`rt-progress-pill ${isRunning ? 'running' : ''}`}>{statusText}</span>
            {totalDur ? <span className="model-badge">总耗时 {totalDur}</span> : null}
            <button className="rt-collapse-btn" onClick={() => setCollapsed((v) => !v)}>
              {collapsed ? '展开 ▾' : '收起 ▴'}
            </button>
          </div>
        </div>

        <div className="rt-topic-box">
          <div className="rt-topic-title">{rt.topic}</div>
          {rt.question && rt.question !== rt.topic ? <div className="rt-topic-question">{rt.question}</div> : null}
          {rt.intro ? <div className="rt-intro-note">{rt.intro}</div> : null}
        </div>

        {collapsed ? (
          <div className="rt-collapsed-preview" onClick={() => setCollapsed(false)}>
            {rt.verdict?.content
              ? `裁决摘要：${rt.verdict.content.replace(/\s+/g, ' ').slice(0, 140)}…（点击展开全部 ${rt.seats.length} 席发言）`
              : `已折叠 ${rt.seats.length} 席发言（点击展开查看并排详情）`}
          </div>
        ) : (
          <>
            {rounds.map((r) => {
              const rSeats = rt.seats.filter((s) => s.round === r);
              const focusNote = rt.focusNotes?.[String(r)];
              return (
                <div key={r} className="rt-round-block">
                  <div className="rt-round-title">
                    <span>
                      第 {r} 轮 · {r === 1 ? '独立视角立论' : '交叉质询与交锋'}
                    </span>
                    {focusNote ? <span className="rt-round-focus">焦点：{focusNote}</span> : null}
                  </div>
                  <div className="rt-seats-grid">
                    {rSeats.map((seat) => (
                      <SeatCard
                        key={`${r}-${seat.botId}`}
                        seat={seat}
                        meetingIdle={!isRunning}
                        startedAt={message.createdAt}
                        onStop={onStop}
                        onAdoptSeat={() => onAdopt(message.id, seat.name, seat.round)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

            {rt.verdict ? (
              <div className="rt-verdict">
                <div className="rt-verdict-head">
                  <BlobAvatar color={verdictActor.color} variant={verdictActor.blob} size={22} />
                  <span className="rt-verdict-title">
                    {verdictHost ? `${verdictHost.name}（主持）` : mainBot.name} · 最终拍板裁决
                  </span>
                  {rt.verdict.durationMs ? (
                    <span className="model-badge">{fmtDur(rt.verdict.durationMs)}</span>
                  ) : null}
                  {rt.verdict.tokens ? (
                    <span className="model-badge">{rt.verdict.tokens.toLocaleString()} tok</span>
                  ) : null}
                </div>
                {rt.verdict.status === 'running' ? (
                  <div className="thinking-row" style={{ padding: '6px 0 2px' }}>
                    <div className="thinking">
                      <span />
                      <span />
                      <span />
                    </div>
                    <span className="thinking-label">正在逐席评估分歧并形成最终裁决…</span>
                  </div>
                ) : (
                  <div className={`rt-verdict-body ${rt.verdict.status === 'error' ? 'msg-error' : ''}`}>
                    <Markdown text={rt.verdict.content} />
                  </div>
                )}
              </div>
            ) : null}

            {!isRunning ? (
              <div className="rt-footer">
                {askRoundOpen ? (
                  <div className="rt-add-round-bar">
                    <input
                      autoFocus
                      value={focusInput}
                      placeholder="可选：指定下一轮交锋焦点（如“重点对比实现复杂度”，留空则直接互相辩论上轮分歧）"
                      onChange={(e) => setFocusInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          submitAddRound();
                        } else if (e.key === 'Escape') {
                          setAskRoundOpen(false);
                        }
                      }}
                    />
                    <button className="btn-primary slim" onClick={submitAddRound}>
                      开始第 {rt.totalRounds + 1} 轮
                    </button>
                    <button className="btn-ghost slim" onClick={() => setAskRoundOpen(false)}>
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="rt-action-btns">
                    {rt.verdict?.status === 'done' ? (
                      <button className="btn-primary slim" onClick={() => onAdopt(message.id)}>
                        按主裁决直接派活落地
                      </button>
                    ) : null}
                    {rt.totalRounds < 4 ? (
                      <button className="btn-ghost slim" onClick={() => setAskRoundOpen(true)}>
                        + 加开第 {rt.totalRounds + 1} 轮交锋
                      </button>
                    ) : null}
                    <button className="btn-ghost slim" onClick={copyMinutes}>
                      {copied ? '已复制纪要 ✓' : '复制会议纪要'}
                    </button>
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

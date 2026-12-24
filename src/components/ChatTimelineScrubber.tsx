import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { prefersReducedMotion, stepSpring } from './NotionMotion';

export interface TimelineScrubberEntry {
  key: string;
  entryIndex: number;
  role: 'user' | 'bot' | 'roundtable' | 'error';
  author: string;
  snippet: string;
  timeLabel: string;
  tall: boolean;
  matched?: boolean;
}

interface Props {
  entries: TimelineScrubberEntry[];
  scrollElRef: React.RefObject<HTMLElement | null>;
  searchActive?: boolean;
  onEnsureIndex?: (entryIndex: number) => void;
  onScrubStart?: () => void;
  onJumpBottom?: () => void;
}

function fmtShortTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

export { fmtShortTime };

function calcElementScrollTop(container: HTMLElement, targetEl: HTMLElement): number {
  const cRect = container.getBoundingClientRect();
  const tRect = targetEl.getBoundingClientRect();
  return Math.max(0, container.scrollTop + (tRect.top - cRect.top) - 22);
}

export function ChatTimelineScrubber({
  entries,
  scrollElRef,
  searchActive = false,
  onEnsureIndex,
  onScrubStart,
  onJumpBottom
}: Props) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);
  const dotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const elCacheRef = useRef<Map<string, HTMLElement>>(new Map());
  const scrollRafRef = useRef(0);
  const springScrollRafRef = useRef(0);
  const dragMoveRafRef = useRef(0);
  const pendingDragIdxRef = useRef<number | null>(null);
  const retryMountRafRef = useRef(0);
  const draggingRef = useRef(false);
  const focusTimerRef = useRef(0);
  const hoverIdxRef = useRef<number | null>(null);

  // Condense to <= 44 evenly spaced milestones if conversation is extremely long
  const nodes = useMemo(() => {
    const MAX = 44;
    if (entries.length <= MAX) return entries;
    const out: TimelineScrubberEntry[] = [];
    const step = (entries.length - 1) / (MAX - 1);
    const picked = new Set<number>();
    for (let i = 0; i < MAX; i++) {
      const idx = Math.round(i * step);
      if (!picked.has(idx)) {
        picked.add(idx);
        out.push(entries[idx]);
      }
    }
    return out;
  }, [entries]);

  const [activeIdx, setActiveIdx] = useState<number>(() => Math.max(0, nodes.length - 1));
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [railHover, setRailHover] = useState(false);

  const rebuildElementCache = useCallback(() => {
    const container = scrollElRef.current;
    const map = new Map<string, HTMLElement>();
    if (container) {
      const els = container.querySelectorAll<HTMLElement>('[data-tl-key]');
      for (let i = 0; i < els.length; i++) {
        const k = els[i].getAttribute('data-tl-key');
        if (k) map.set(k, els[i]);
      }
    }
    elCacheRef.current = map;
    return map;
  }, [scrollElRef]);

  const getTargetEl = useCallback(
    (key: string): HTMLElement | null => {
      const container = scrollElRef.current;
      if (!container) return null;
      const cached = elCacheRef.current.get(key);
      if (cached && cached.isConnected) return cached;
      const found = container.querySelector<HTMLElement>(`[data-tl-key="${CSS.escape(key)}"]`);
      if (found) elCacheRef.current.set(key, found);
      return found;
    },
    [scrollElRef]
  );

  // Sync active node based on scroll container's reading zone using cached elements + binary search
  const syncActiveFromScroll = useCallback(() => {
    const container = scrollElRef.current;
    if (!container || nodes.length === 0) return;
    const maxTop = container.scrollHeight - container.clientHeight;
    if (maxTop <= 16 || maxTop - container.scrollTop <= 28) {
      setActiveIdx(nodes.length - 1);
      return;
    }

    if (elCacheRef.current.size === 0) rebuildElementCache();
    const cRect = container.getBoundingClientRect();
    const anchorClientY = cRect.top + cRect.height * 0.42;

    // Collect mounted node indices for O(log N) binary search
    const mounted: { idx: number; midY: number }[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = getTargetEl(nodes[i].key);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      mounted.push({ idx: i, midY: r.top + r.height * 0.35 });
    }
    if (mounted.length === 0) return;

    let lo = 0;
    let hi = mounted.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (mounted[mid].midY < anchorClientY) lo = mid + 1;
      else hi = mid;
    }
    let best = mounted[lo];
    if (lo > 0) {
      const prev = mounted[lo - 1];
      if (Math.abs(prev.midY - anchorClientY) < Math.abs(best.midY - anchorClientY)) {
        best = prev;
      }
    }
    setActiveIdx(best.idx);
  }, [nodes, scrollElRef, rebuildElementCache, getTargetEl]);

  useEffect(() => {
    rebuildElementCache();
  }, [entries, rebuildElementCache]);

  useEffect(() => {
    const container = scrollElRef.current;
    if (!container || nodes.length === 0) return;
    syncActiveFromScroll();

    let lastRun = 0;
    const onScroll = () => {
      if (draggingRef.current) return;
      const now = performance.now();
      if (now - lastRun < 48) {
        if (!scrollRafRef.current) {
          scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = 0;
            lastRun = performance.now();
            syncActiveFromScroll();
          });
        }
        return;
      }
      lastRun = now;
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = 0;
        syncActiveFromScroll();
      });
    };

    container.addEventListener('scroll', onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onScroll);
      ro.observe(container);
    }
    return () => {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = 0;
      container.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [scrollElRef, nodes, syncActiveFromScroll]);

  useEffect(() => () => {
    cancelAnimationFrame(scrollRafRef.current);
    cancelAnimationFrame(springScrollRafRef.current);
    cancelAnimationFrame(dragMoveRafRef.current);
    cancelAnimationFrame(retryMountRafRef.current);
    window.clearTimeout(focusTimerRef.current);
  }, []);

  // Gaussian hover magnification & subtle rightward dock wave on ticks (only touch nearby +/-4 ticks)
  useEffect(() => {
    const reduced = prefersReducedMotion();
    nodes.forEach((_, idx) => {
      const btn = dotRefs.current[idx];
      if (!btn) return;
      if (hoverIdx === null || reduced) {
        if (btn.style.transform) btn.style.transform = '';
        return;
      }
      const d = idx - hoverIdx;
      if (Math.abs(d) > 4) {
        if (btn.style.transform) btn.style.transform = '';
        return;
      }
      const gauss = Math.exp(-(d * d) / 4.2);
      const tx = gauss * 3.5;
      const sc = 1 + gauss * 0.42;
      btn.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale(${sc.toFixed(3)})`;
    });
  }, [hoverIdx, nodes]);

  const springScrollToEl = useCallback(
    (targetEl: HTMLElement) => {
      const container = scrollElRef.current;
      if (!container) return;
      cancelAnimationFrame(springScrollRafRef.current);
      const prevAnchor = container.style.overflowAnchor;
      container.style.overflowAnchor = 'none';
      const initialDest = calcElementScrollTop(container, targetEl);
      if (prefersReducedMotion()) {
        container.scrollTop = initialDest;
        container.style.overflowAnchor = prevAnchor;
        return;
      }
      let vel = 0;
      let cur = container.scrollTop;
      let last = performance.now();
      const tick = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.002, (now - last) / 1000));
        last = now;
        const dest = targetEl.isConnected ? calcElementScrollTop(container, targetEl) : initialDest;
        const max = Math.max(0, container.scrollHeight - container.clientHeight);
        const goal = Math.max(0, Math.min(max, dest));
        const [next, nv, settled] = stepSpring(cur, vel, goal, dt, {
          stiffness: 340,
          damping: 33,
          precision: 0.75
        });
        vel = nv;
        cur = next;
        container.scrollTop = next;
        if (!settled) {
          springScrollRafRef.current = requestAnimationFrame(tick);
        } else {
          container.scrollTop = goal;
          container.style.overflowAnchor = prevAnchor;
          syncActiveFromScroll();
        }
      };
      springScrollRafRef.current = requestAnimationFrame(tick);
    },
    [scrollElRef, syncActiveFromScroll]
  );

  const highlightTarget = useCallback(
    (container: HTMLElement, targetEl: HTMLElement) => {
      container.querySelectorAll('.msg-row.is-tl-focused').forEach((n) => n.classList.remove('is-tl-focused'));
      const row = targetEl.querySelector('.msg-row') || targetEl;
      row.classList.add('is-tl-focused');
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => {
        row.classList.remove('is-tl-focused');
      }, 900);
    },
    []
  );

  const jumpToNode = useCallback(
    (idx: number, instant = false) => {
      const node = nodes[idx];
      const container = scrollElRef.current;
      if (!node || !container) return;

      setActiveIdx(idx);
      if (idx === nodes.length - 1 && onJumpBottom && !instant) {
        onJumpBottom();
        return;
      }

      onScrubStart?.();
      cancelAnimationFrame(retryMountRafRef.current);
      onEnsureIndex?.(node.entryIndex);

      const performScroll = (el: HTMLElement) => {
        elCacheRef.current.set(node.key, el);
        if (instant) {
          cancelAnimationFrame(springScrollRafRef.current);
          const prevAnchor = container.style.overflowAnchor;
          container.style.overflowAnchor = 'none';
          container.scrollTop = calcElementScrollTop(container, el);
          container.style.overflowAnchor = prevAnchor;
        } else {
          springScrollToEl(el);
          highlightTarget(container, el);
        }
      };

      const existing = getTargetEl(node.key);
      if (existing) {
        performScroll(existing);
        return;
      }

      // If history window was just expanded, poll up to 14 frames until React mounts the target node
      let attempts = 0;
      const waitMount = () => {
        const el = container.querySelector<HTMLElement>(`[data-tl-key="${CSS.escape(node.key)}"]`);
        if (el) {
          performScroll(el);
          return;
        }
        attempts += 1;
        if (attempts < 14) {
          retryMountRafRef.current = requestAnimationFrame(waitMount);
        }
      };
      retryMountRafRef.current = requestAnimationFrame(waitMount);
    },
    [nodes, scrollElRef, onEnsureIndex, onScrubStart, onJumpBottom, getTargetEl, springScrollToEl, highlightTarget]
  );

  const idxFromClientY = (clientY: number) => {
    const rail = railRef.current;
    if (!rail || nodes.length === 0) return { idx: 0, localY: 0 };
    const rect = rail.getBoundingClientRect();
    const clampedY = Math.max(rect.top, Math.min(rect.bottom, clientY));
    const ratio = rect.height > 1 ? (clampedY - rect.top) / rect.height : 0;
    const idx = Math.max(0, Math.min(nodes.length - 1, Math.round(ratio * (nodes.length - 1))));
    return { idx, localY: clampedY - rect.top };
  };

  const updateHoverUI = useCallback((idx: number, localY: number) => {
    if (hoverIdxRef.current !== idx) {
      hoverIdxRef.current = idx;
      setHoverIdx(idx);
    }
    if (hoverCardRef.current) {
      hoverCardRef.current.style.top = `${Math.max(12, localY).toFixed(1)}px`;
    }
  }, []);

  if (nodes.length === 0) return null;

  const previewIdx = hoverIdx !== null ? hoverIdx : draggingRef.current ? activeIdx : null;
  const previewNode = previewIdx !== null ? nodes[previewIdx] : null;

  return (
    <div
      className={`nm-tl-wrap ${railHover ? 'is-hovered' : ''} ${draggingRef.current ? 'is-scrubbing' : ''}`}
      data-no-tip="1"
      aria-label="对话消息时间轴导航"
    >
      <div
        ref={railRef}
        className="nm-tl-rail"
        onMouseEnter={() => setRailHover(true)}
        onMouseLeave={() => {
          setRailHover(false);
          if (!draggingRef.current) {
            hoverIdxRef.current = null;
            setHoverIdx(null);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          draggingRef.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          const { idx, localY } = idxFromClientY(e.clientY);
          updateHoverUI(idx, localY);
          jumpToNode(idx, false);
        }}
        onPointerMove={(e) => {
          const { idx, localY } = idxFromClientY(e.clientY);
          updateHoverUI(idx, localY);
          if (draggingRef.current) {
            pendingDragIdxRef.current = idx;
            if (!dragMoveRafRef.current) {
              dragMoveRafRef.current = requestAnimationFrame(() => {
                dragMoveRafRef.current = 0;
                if (pendingDragIdxRef.current !== null && draggingRef.current) {
                  jumpToNode(pendingDragIdxRef.current, true);
                }
              });
            }
          }
        }}
        onPointerUp={(e) => {
          if (!draggingRef.current) return;
          draggingRef.current = false;
          cancelAnimationFrame(dragMoveRafRef.current);
          dragMoveRafRef.current = 0;
          if (pendingDragIdxRef.current !== null) {
            jumpToNode(pendingDragIdxRef.current, false);
            pendingDragIdxRef.current = null;
          }
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {}
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          cancelAnimationFrame(dragMoveRafRef.current);
          dragMoveRafRef.current = 0;
          pendingDragIdxRef.current = null;
          hoverIdxRef.current = null;
          setHoverIdx(null);
        }}
      >
        {nodes.map((node, idx) => {
          const isActive = idx === activeIdx;
          const isNear = hoverIdx !== null && Math.abs(hoverIdx - idx) <= 1;
          return (
            <button
              key={node.key}
              ref={(el) => {
                dotRefs.current[idx] = el;
              }}
              type="button"
              tabIndex={-1}
              aria-label={`跳转到 ${node.author} 的消息`}
              className={[
                'nm-tl-tick',
                node.tall ? 'is-tall' : 'is-dot',
                node.role === 'user' ? 'role-user' : 'role-bot',
                isActive ? 'is-active' : '',
                isNear ? 'is-near' : '',
                searchActive && node.matched ? 'is-match' : ''
              ]
                .filter(Boolean)
                .join(' ')}
            />
          );
        })}
      </div>

      {previewNode ? (
        <div
          ref={hoverCardRef}
          className="nm-tl-hovercard"
          style={{ top: 0 }}
          aria-hidden="true"
        >
          <div className="nm-tl-hc-head">
            <span className={`nm-tl-hc-role role-${previewNode.role}`}>
              {previewNode.role === 'user' ? '提问' : previewNode.role === 'roundtable' ? '圆桌' : previewNode.role === 'error' ? '异常' : '回复'}
            </span>
            <strong>{previewNode.author}</strong>
            {previewNode.timeLabel ? <span className="nm-tl-hc-time">{previewNode.timeLabel}</span> : null}
          </div>
          <div className="nm-tl-hc-body">{previewNode.snippet || '…'}</div>
        </div>
      ) : null}
    </div>
  );
}

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/* ==========================================================================
 * GrokBot Local — Adaptive-Hz Physics Spring & GPU Compositing Motion Engine
 * --------------------------------------------------------------------------
 * • Zero layout-thrashing per frame: animates only GPU transform / opacity /
 *   CSS custom properties inside requestAnimationFrame.
 * • Decoupled dt spring integrator preserves momentum cleanly on interruption
 *   across 60Hz, 120Hz, 165Hz, 240Hz and 360Hz displays.
 * ========================================================================== */

export interface SpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
  precision?: number;
}

const DEFAULT_SPRING: Required<SpringConfig> = {
  stiffness: 340,
  damping: 26,
  mass: 1,
  precision: 0.002
};

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function stepSpring(
  value: number,
  velocity: number,
  target: number,
  dtSec: number,
  cfg: SpringConfig = DEFAULT_SPRING
): [number, number, boolean] {
  const k = cfg.stiffness ?? DEFAULT_SPRING.stiffness;
  const c = cfg.damping ?? DEFAULT_SPRING.damping;
  const m = cfg.mass ?? DEFAULT_SPRING.mass;
  const eps = cfg.precision ?? DEFAULT_SPRING.precision;

  // Sub-step large deltas so 60Hz stays unconditionally stable just like 240Hz
  const subSteps = dtSec > 0.012 ? 2 : 1;
  const stepDt = Math.min(dtSec, 0.032) / subSteps;
  let x = value;
  let v = velocity;

  for (let i = 0; i < subSteps; i++) {
    const force = -k * (x - target);
    const damper = -c * v;
    const accel = (force + damper) / m;
    v += accel * stepDt;
    x += v * stepDt;
  }

  const settled = Math.abs(target - x) < eps && Math.abs(v) < eps * 12;
  if (settled) return [target, 0, true];
  return [x, v, false];
}

/* --------------------------------------------------------------------------
 * 0. AnimatedNumber (实时数据平滑跳变，tabular-nums 零抖动)
 * -------------------------------------------------------------------------- */
export function AnimatedNumber({
  value,
  decimals = 0,
  suffix = '',
  prefix = '',
  className = ''
}: {
  value: number;
  decimals?: number;
  suffix?: string;
  prefix?: string;
  className?: string;
}) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = useState(safeTarget);
  const currRef = useRef(safeTarget);
  const velRef = useRef(0);
  const targetRef = useRef(safeTarget);
  const rafRef = useRef(0);

  useEffect(() => {
    targetRef.current = safeTarget;
    if (prefersReducedMotion()) {
      currRef.current = safeTarget;
      velRef.current = 0;
      setDisplay(safeTarget);
      return;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const [next, nextVel, settled] = stepSpring(currRef.current, velRef.current, targetRef.current, dt, {
        stiffness: 220,
        damping: 26,
        precision: decimals > 0 ? 0.02 : 0.15
      });
      currRef.current = next;
      velRef.current = nextVel;
      setDisplay(next);
      if (!settled) rafRef.current = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [safeTarget, decimals]);

  const formatted = decimals > 0 ? display.toFixed(decimals) : String(Math.round(display));
  return (
    <span className={`nm-tabular ${className}`}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}

/* --------------------------------------------------------------------------
 * 0b. SpringSlidingRail (侧栏共享物理高亮滑块，随选中项无缝弹性滑移)
 * -------------------------------------------------------------------------- */
export function SpringSlidingRail({
  containerRef,
  activeKey,
  watchKey,
  itemSelector = '[data-rail-id]',
  className = ''
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  activeKey: string | null;
  watchKey?: number | string;
  itemSelector?: string;
  className?: string;
}) {
  const pillRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef({ y: 0, vy: 0, h: 44, vh: 0, targetY: 0, targetH: 44, visible: false });
  const rafRef = useRef(0);

  const syncPosition = useCallback((instantIfFirst: boolean) => {
    const container = containerRef.current;
    const pill = pillRef.current;
    if (!container || !pill) return false;

    if (!activeKey) {
      stateRef.current.visible = false;
      pill.style.opacity = '0';
      return true;
    }

    let rect: { y: number; h: number } | null = null;
    const nodes = container.querySelectorAll<HTMLElement>(itemSelector);
    for (const node of nodes) {
      if (node.dataset.railId === activeKey) {
        rect = { y: node.offsetTop, h: node.offsetHeight };
        break;
      }
    }

    if (!rect || rect.h <= 0) {
      stateRef.current.visible = false;
      pill.style.opacity = '0';
      return false;
    }

    const st = stateRef.current;
    const firstShow = instantIfFirst && !st.visible;
    st.visible = true;
    st.targetY = rect.y;
    st.targetH = rect.h;

    if (firstShow || prefersReducedMotion()) {
      st.y = rect.y;
      st.h = rect.h;
      st.vy = 0;
      st.vh = 0;
      pill.style.opacity = '1';
      pill.style.height = `${rect.h}px`;
      pill.style.transform = `translate3d(0, ${rect.y}px, 0) scaleY(1)`;
      return true;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const [ny, nvy, sy] = stepSpring(st.y, st.vy, st.targetY, dt, { stiffness: 420, damping: 30, precision: 0.2 });
      const [nh, nvh, sh] = stepSpring(st.h, st.vh, st.targetH, dt, { stiffness: 380, damping: 30, precision: 0.2 });
      st.y = ny; st.vy = nvy;
      st.h = nh; st.vh = nvh;
      const stretch = 1 + Math.min(0.08, Math.abs(nvy) / 5200);
      pill.style.opacity = '1';
      pill.style.height = `${Math.max(24, nh).toFixed(1)}px`;
      pill.style.transform = `translate3d(0, ${ny.toFixed(2)}px, 0) scaleY(${stretch.toFixed(4)})`;

      if (!sy || !sh) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        pill.style.height = `${st.targetH}px`;
        pill.style.transform = `translate3d(0, ${st.targetY}px, 0) scaleY(1)`;
      }
    };

    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);
    return true;
  }, [activeKey, containerRef, itemSelector]);

  useLayoutEffect(() => {
    const ok = syncPosition(true);
    let postRaf = 0;
    if (!ok) {
      postRaf = requestAnimationFrame(() => syncPosition(true));
    }
    const container = containerRef.current;
    let ro: ResizeObserver | null = null;
    if (container && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncPosition(true));
      ro.observe(container);
    }
    return () => {
      cancelAnimationFrame(postRaf);
      ro?.disconnect();
    };
  }, [syncPosition, watchKey, containerRef]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  return <div ref={pillRef} className={`nm-sliding-rail ${className}`} aria-hidden="true" />;
}

/* --------------------------------------------------------------------------
 * 1. Hover Lift + Adjacent Sibling Displacement (连续物理悬停抬起 + 邻近让位)
 * -------------------------------------------------------------------------- */
export interface HoverDockItem {
  id: string;
  content: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  className?: string;
}

export function HoverDock({
  items,
  className = ''
}: {
  items: HoverDockItem[];
  className?: string;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const physicsRef = useRef<{ x: number; y: number; s: number; vx: number; vy: number; vs: number }[]>([]);
  const rafRef = useRef(0);

  useEffect(() => {
    physicsRef.current = items.map((_, i) => physicsRef.current[i] || { x: 0, y: 0, s: 1, vx: 0, vy: 0, vs: 0 });
  }, [items.length]);

  useEffect(() => {
    if (prefersReducedMotion()) {
      cardRefs.current.forEach((el) => {
        if (el) el.style.transform = 'translate3d(0, 0, 0) scale(1)';
      });
      return;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      let allSettled = true;

      items.forEach((_, idx) => {
        const el = cardRefs.current[idx];
        const st = physicsRef.current[idx] || (physicsRef.current[idx] = { x: 0, y: 0, s: 1, vx: 0, vy: 0, vs: 0 });

        let targetX = 0;
        let targetY = 0;
        let targetS = 1;

        if (hoveredIdx !== null) {
          const dist = idx - hoveredIdx;
          if (dist === 0) {
            targetY = -6;
            targetS = 1.035;
          } else {
            const sign = dist < 0 ? -1 : 1;
            const falloff = Math.exp(-Math.pow(Math.abs(dist) - 1, 2) * 0.75);
            targetX = sign * 8 * falloff;
            targetY = Math.abs(dist) === 1 ? -1.5 : 0;
            targetS = 1 - Math.min(0.035, Math.abs(dist) * 0.015);
          }
        }

        const [nx, nvx, sx] = stepSpring(st.x, st.vx, targetX, dt, { stiffness: 360, damping: 25, precision: 0.08 });
        const [ny, nvy, sy] = stepSpring(st.y, st.vy, targetY, dt, { stiffness: 360, damping: 25, precision: 0.08 });
        const [ns, nvs, ss] = stepSpring(st.s, st.vs, targetS, dt, { stiffness: 380, damping: 26, precision: 0.001 });
        st.x = nx; st.vx = nvx;
        st.y = ny; st.vy = nvy;
        st.s = ns; st.vs = nvs;

        if (!sx || !sy || !ss) allSettled = false;

        if (el) {
          el.style.transform = `translate3d(${nx.toFixed(2)}px, ${ny.toFixed(2)}px, 0) scale(${ns.toFixed(4)})`;
        }
      });

      if (!allSettled) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [hoveredIdx, items]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  return (
    <div
      className={`nm-hover-dock ${className}`}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      {items.map((item, idx) => {
        const isHovered = hoveredIdx === idx;
        return (
          <div
            key={item.id}
            ref={(el) => { cardRefs.current[idx] = el; }}
            role={item.onClick ? 'button' : undefined}
            tabIndex={item.onClick ? 0 : undefined}
            className={`nm-hover-dock-card ${isHovered ? 'is-hovered' : ''} ${item.className || ''}`}
            onMouseEnter={() => setHoveredIdx(idx)}
            onFocus={() => setHoveredIdx(idx)}
            onBlur={() => setHoveredIdx(null)}
            onClick={item.onClick}
            onKeyDown={(e) => {
              if (item.onClick && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                item.onClick(e as unknown as React.MouseEvent<HTMLDivElement>);
              }
            }}
          >
            {item.content}
          </div>
        );
      })}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 2. 3D Coverflow Carousel (连续弹簧 3D 扇形唱片式轮播 + 惯性跟手拖拽)
 * -------------------------------------------------------------------------- */
export interface CoverflowItem {
  id: string;
  content: React.ReactNode;
  onSelect?: () => void;
}

export function CoverflowCarousel({
  items,
  initialIndex = 0,
  className = ''
}: {
  items: CoverflowItem[];
  initialIndex?: number;
  className?: string;
}) {
  const [active, setActive] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1))
  );
  const [visualIdx, setVisualIdx] = useState(active);
  const dragStartX = useRef<number | null>(null);
  const dragStartY = useRef<number | null>(null);
  const draggingActiveRef = useRef(false);
  const dragMovedRef = useRef(false);
  const dragBasePosRef = useRef(active);
  const lastPtrXRef = useRef(0);
  const lastPtrTsRef = useRef(0);
  const ptrVelPxRef = useRef(0);
  const wheelLockUntilRef = useRef(0);
  const springPosRef = useRef(active);
  const springVelRef = useRef(0);
  const targetPosRef = useRef(active);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    if (active >= items.length && items.length > 0) {
      setActive(items.length - 1);
    }
  }, [items.length, active]);

  const applyFrame = useCallback((pos: number) => {
    const nearest = Math.max(0, Math.min(items.length - 1, Math.round(pos)));
    setVisualIdx((prev) => (prev === nearest ? prev : nearest));

    items.forEach((_, idx) => {
      const el = cardRefs.current[idx];
      if (!el) return;
      const offset = idx - pos;
      const abs = Math.abs(offset);
      const sign = offset < 0 ? -1 : offset > 0 ? 1 : 0;

      // Crisp fanned coverflow stack so side wings frame center cleanly without outer tail clutter
      const tx = sign * (Math.min(1, abs) * 148 + Math.max(0, abs - 1) * 44);
      const tz = -Math.min(260, abs * 105);
      const sc = abs < 0.04 ? 1.04 : Math.max(0.7, 0.91 - abs * 0.13);
      const ry = Math.max(-44, Math.min(44, -offset * 30));
      // Keep central + immediate wing cards solid opaque so back cards never ghost through front cards
      const op = abs > 1.75 ? 0 : abs > 1.18 ? Math.max(0, 1 - (abs - 1.18) / 0.57) : 1;

      el.style.transform = `translate3d(${tx.toFixed(1)}px, 0, ${tz.toFixed(1)}px) scale(${sc.toFixed(4)}) rotateY(${ry.toFixed(2)}deg)`;
      el.style.opacity = op.toFixed(3);
      el.style.zIndex = String(Math.round(40 - abs * 10));
      el.style.pointerEvents = abs > 1.7 ? 'none' : 'auto';
      el.style.visibility = op <= 0.01 ? 'hidden' : 'visible';
    });
  }, [items]);

  const startLoop = useCallback((initialVelCardsPerSec?: number) => {
    cancelAnimationFrame(rafRef.current);
    if (typeof initialVelCardsPerSec === 'number' && Number.isFinite(initialVelCardsPerSec)) {
      springVelRef.current = initialVelCardsPerSec;
    }
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      if (draggingActiveRef.current) {
        applyFrame(springPosRef.current);
        return;
      }
      const [np, nv, settled] = stepSpring(springPosRef.current, springVelRef.current, targetPosRef.current, dt, {
        stiffness: 320,
        damping: 29,
        precision: 0.0025
      });
      springPosRef.current = np;
      springVelRef.current = nv;
      applyFrame(np);
      if (!settled) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [applyFrame]);

  useLayoutEffect(() => {
    targetPosRef.current = active;
    if (prefersReducedMotion()) {
      springPosRef.current = active;
      springVelRef.current = 0;
      applyFrame(active);
      return;
    }
    startLoop();
  }, [active, applyFrame, startLoop]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  if (items.length === 0) return null;

  const commitIndex = (nextIdx: number, velCardsPerSec = 0) => {
    const clamped = Math.max(0, Math.min(items.length - 1, nextIdx));
    targetPosRef.current = clamped;
    springVelRef.current = velCardsPerSec;
    if (clamped === active) {
      startLoop(velCardsPerSec);
    } else {
      setActive(clamped);
    }
  };

  return (
    <div className={`nm-coverflow-wrap ${className}`}>
      <div
        className={`nm-coverflow-stage ${draggingActiveRef.current ? 'is-dragging' : ''}`}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          cancelAnimationFrame(rafRef.current);
          dragStartX.current = e.clientX;
          dragStartY.current = e.clientY;
          dragBasePosRef.current = springPosRef.current;
          draggingActiveRef.current = false;
          dragMovedRef.current = false;
          lastPtrXRef.current = e.clientX;
          lastPtrTsRef.current = performance.now();
          ptrVelPxRef.current = 0;
          springVelRef.current = 0;
        }}
        onPointerMove={(e) => {
          if (dragStartX.current === null || dragStartY.current === null) return;
          const totalDx = e.clientX - dragStartX.current;
          const totalDy = e.clientY - dragStartY.current;

          if (!draggingActiveRef.current) {
            if (Math.abs(totalDx) < 5) return;
            if (Math.abs(totalDy) > Math.abs(totalDx) * 1.25) {
              // Yield vertical gesture to page scroll
              dragStartX.current = null;
              dragStartY.current = null;
              return;
            }
            draggingActiveRef.current = true;
            dragMovedRef.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }

          const now = performance.now();
          const dt = Math.max(4, now - lastPtrTsRef.current);
          const instVel = ((e.clientX - lastPtrXRef.current) / dt) * 1000;
          ptrVelPxRef.current = ptrVelPxRef.current * 0.4 + instVel * 0.6;
          lastPtrXRef.current = e.clientX;
          lastPtrTsRef.current = now;

          let nextPos = dragBasePosRef.current - totalDx / 160;
          // Soft rubber-band resistance at carousel edges
          if (nextPos < 0) nextPos = nextPos * 0.35;
          else if (nextPos > items.length - 1) nextPos = (items.length - 1) + (nextPos - (items.length - 1)) * 0.35;

          springPosRef.current = nextPos;
          targetPosRef.current = nextPos;
          cancelAnimationFrame(rafRef.current);
          rafRef.current = requestAnimationFrame(() => applyFrame(nextPos));
        }}
        onPointerUp={(e) => {
          if (dragStartX.current === null) return;
          const wasDragging = draggingActiveRef.current;
          dragStartX.current = null;
          dragStartY.current = null;
          draggingActiveRef.current = false;
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {}

          if (wasDragging) {
            const velCards = -ptrVelPxRef.current / 160;
            const projected = springPosRef.current + velCards * 0.14;
            const nextIdx = Math.max(0, Math.min(items.length - 1, Math.round(projected)));
            commitIndex(nextIdx, velCards * 0.7);
            window.setTimeout(() => {
              dragMovedRef.current = false;
            }, 40);
          } else {
            dragMovedRef.current = false;
          }
        }}
        onPointerCancel={() => {
          dragStartX.current = null;
          dragStartY.current = null;
          draggingActiveRef.current = false;
          window.setTimeout(() => {
            dragMovedRef.current = false;
          }, 40);
          commitIndex(Math.round(springPosRef.current));
        }}
        onWheel={(e) => {
          const primaryDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : (e.shiftKey ? e.deltaY : 0);
          if (Math.abs(primaryDelta) < 8) return;
          e.preventDefault();
          const now = performance.now();
          if (now < wheelLockUntilRef.current) return;
          wheelLockUntilRef.current = now + 180;
          commitIndex(active + (primaryDelta > 0 ? 1 : -1));
        }}
      >
        {items.map((item, idx) => {
          const isCenter = idx === visualIdx;
          return (
            <div
              key={item.id}
              ref={(el) => { cardRefs.current[idx] = el; }}
              className={`nm-coverflow-card ${isCenter ? 'is-center' : ''}`}
              onClick={() => {
                if (dragMovedRef.current) return;
                if (idx !== active) commitIndex(idx);
                else item.onSelect?.();
              }}
            >
              {item.content}
            </div>
          );
        })}
      </div>
      {items.length > 1 ? (
        <div className="nm-coverflow-controls">
          <button
            type="button"
            className="nm-coverflow-nav-btn"
            aria-label="上一张卡片"
            disabled={active === 0}
            onClick={() => commitIndex(active - 1)}
          >
            ‹
          </button>
          {items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              aria-label={`切换到第 ${idx + 1} 项`}
              className={`nm-coverflow-dot ${idx === visualIdx ? 'active' : ''}`}
              onClick={() => commitIndex(idx)}
            />
          ))}
          <button
            type="button"
            className="nm-coverflow-nav-btn"
            aria-label="下一张卡片"
            disabled={active >= items.length - 1}
            onClick={() => commitIndex(active + 1)}
          >
            ›
          </button>
          <span className="nm-coverflow-counter">{visualIdx + 1}/{items.length}</span>
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 3. Shared Layout Expand Modal (真实 FLIP 流体共享布局展开与缩回)
 * -------------------------------------------------------------------------- */
export interface SharedExpandOrigin {
  rect: DOMRect;
}

export function SharedLayoutModal({
  open,
  originRect,
  onClose,
  children
}: {
  open: boolean;
  originRect: DOMRect | null;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    setClosing(false);
    const el = modalRef.current;
    if (!el) return;

    if (prefersReducedMotion()) {
      el.style.transform = 'translate3d(0, 0, 0) scale(1)';
      el.style.opacity = '1';
      return;
    }

    let dx = 0;
    let dy = 14;
    let sx = 0.94;
    let sy = 0.94;

    if (originRect) {
      const target = el.getBoundingClientRect();
      dx = originRect.left + originRect.width / 2 - (target.left + target.width / 2);
      dy = originRect.top + originRect.height / 2 - (target.top + target.height / 2);
      sx = Math.max(0.24, Math.min(1, originRect.width / Math.max(1, target.width)));
      sy = Math.max(0.24, Math.min(1, originRect.height / Math.max(1, target.height)));
    }

    let x = dx; let y = dy; let w = sx; let h = sy;
    let vx = 0; let vy = 0; let vw = 0; let vh = 0;
    let raf = 0;
    let last = performance.now();

    el.style.opacity = '0.65';
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;

    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const cfg = { stiffness: 360, damping: 27, precision: 0.003 };
      const [nx, nvx, s1] = stepSpring(x, vx, 0, dt, { ...cfg, precision: 0.4 });
      const [ny, nvy, s2] = stepSpring(y, vy, 0, dt, { ...cfg, precision: 0.4 });
      const [nw, nvw, s3] = stepSpring(w, vw, 1, dt, cfg);
      const [nh, nvh, s4] = stepSpring(h, vh, 1, dt, cfg);
      x = nx; vx = nvx; y = ny; vy = nvy; w = nw; vw = nvw; h = nh; vh = nvh;

      el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${w.toFixed(4)}, ${h.toFixed(4)})`;
      el.style.opacity = String(Math.min(1, 0.65 + 0.35 * (w - sx) / Math.max(0.01, 1 - sx)));

      if (!s1 || !s2 || !s3 || !s4) {
        raf = requestAnimationFrame(tick);
      } else {
        el.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
        el.style.opacity = '1';
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, originRect]);

  const handleClose = useCallback(() => {
    const el = modalRef.current;
    setClosing(true);
    if (el && originRect && !prefersReducedMotion()) {
      const target = el.getBoundingClientRect();
      const dx = originRect.left + originRect.width / 2 - (target.left + target.width / 2);
      const dy = originRect.top + originRect.height / 2 - (target.top + target.height / 2);
      const sx = Math.max(0.22, originRect.width / Math.max(1, target.width));
      const sy = Math.max(0.22, originRect.height / Math.max(1, target.height));
      el.style.transition = 'transform 220ms var(--nm-ease-out), opacity 180ms ease';
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
      el.style.opacity = '0';
    } else if (el) {
      el.style.transition = 'transform 180ms var(--nm-ease-out), opacity 160ms ease';
      el.style.transform = 'translate3d(0, 10px, 0) scale(0.95)';
      el.style.opacity = '0';
    }
    window.setTimeout(onClose, 210);
  }, [onClose, originRect]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleClose]);

  if (!open) return null;

  return (
    <div
      className={`nm-shared-backdrop ${closing ? 'is-closing' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div ref={modalRef} className="nm-shared-modal">
        {children}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 4. Swipe Dismiss Item (跟手拖拽滑动删除 + 物理弹性回弹)
 * -------------------------------------------------------------------------- */
export function SwipeDismissItem({
  onDismiss,
  dismissLabel = '滑动移除',
  threshold = 92,
  children,
  className = ''
}: {
  onDismiss: () => void;
  dismissLabel?: string;
  threshold?: number;
  children: React.ReactNode;
  className?: string;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const startX = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const lastX = useRef(0);
  const lastTs = useRef(0);
  const pointerVelRef = useRef(0);
  const draggingRef = useRef(false);
  const horizontalLockedRef = useRef(false);
  const offsetXRef = useRef(0);
  const velXRef = useRef(0);
  const rafRef = useRef<number>(0);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const springTo = (targetX: number, initialVel = 0, onDone?: () => void) => {
    cancelAnimationFrame(rafRef.current);
    let last = performance.now();
    velXRef.current = initialVel;
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const [nx, nvx, settled] = stepSpring(offsetXRef.current, velXRef.current, targetX, dt, {
        stiffness: 380,
        damping: 26,
        precision: 0.4
      });
      offsetXRef.current = nx;
      velXRef.current = nvx;
      if (fgRef.current) {
        fgRef.current.style.transform = settled && targetX === 0 ? '' : `translate3d(${nx.toFixed(2)}px, 0, 0)`;
      }
      if (!settled) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        if (targetX === 0) setSwiping(false);
        onDone?.();
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('button, input, textarea, select, a')) return;
    cancelAnimationFrame(rafRef.current);
    startX.current = e.clientX - offsetXRef.current;
    startY.current = e.clientY;
    lastX.current = e.clientX;
    lastTs.current = performance.now();
    pointerVelRef.current = 0;
    draggingRef.current = true;
    horizontalLockedRef.current = false;
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || startX.current === null || startY.current === null) return;
    const rawDx = e.clientX - startX.current;
    const rawDy = e.clientY - startY.current;
    if (!horizontalLockedRef.current) {
      if (Math.abs(rawDx) < 6 && Math.abs(rawDy) < 6) return;
      if (Math.abs(rawDy) > Math.abs(rawDx)) {
        // Yield vertical gesture to scrollable list without promoting GPU layers
        draggingRef.current = false;
        startX.current = null;
        startY.current = null;
        return;
      }
      horizontalLockedRef.current = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }

    const now = performance.now();
    const dt = Math.max(4, now - lastTs.current);
    pointerVelRef.current = ((e.clientX - lastX.current) / dt) * 1000;
    lastX.current = e.clientX;
    lastTs.current = now;

    // Rubber-band resistance when pulling right
    const clamped = rawDx < 0 ? rawDx : rawDx * 0.24;
    offsetXRef.current = clamped;
    if (clamped < -3) setSwiping(true);
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      if (fgRef.current) fgRef.current.style.transform = `translate3d(${clamped.toFixed(1)}px, 0, 0)`;
    });
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const wasLocked = horizontalLockedRef.current;
    draggingRef.current = false;
    horizontalLockedRef.current = false;
    startX.current = null;
    startY.current = null;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    if (!wasLocked) return;

    const projected = offsetXRef.current + pointerVelRef.current * 0.14;
    if (projected <= -threshold) {
      if (shellRef.current) {
        shellRef.current.style.maxHeight = `${shellRef.current.offsetHeight}px`;
      }
      setSwiping(true);
      setDismissed(true);
      springTo(-440, Math.min(-400, pointerVelRef.current));
      window.setTimeout(onDismiss, 250);
    } else {
      springTo(0, pointerVelRef.current * 0.5);
    }
  };

  return (
    <div
      ref={shellRef}
      className={`nm-swipe-shell ${swiping ? 'is-swiping' : ''} ${dismissed ? 'is-dismissed' : ''} ${className}`}
    >
      <div className="nm-swipe-bg">{dismissLabel}</div>
      <div
        ref={fgRef}
        className="nm-swipe-fg"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        {children}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 5. Parallax Magnetic Tilt Card + Specular Glare (磁吸 3D 倾斜 + 镜面高光追踪)
 * -------------------------------------------------------------------------- */
export function ParallaxTiltCard({
  children,
  className = '',
  style,
  maxTilt = 6,
  glare = true,
  onClick
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  maxTilt?: number;
  glare?: boolean;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number>(0);
  const stateRef = useRef({
    rx: 0, ry: 0, mx: 0, my: 0, gx: 50, gy: 50, go: 0,
    vrx: 0, vry: 0, vmx: 0, vmy: 0,
    trx: 0, try: 0, tmx: 0, tmy: 0, tgx: 50, tgy: 50, tgo: 0
  });

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const ensureLoop = useCallback(() => {
    if (prefersReducedMotion()) return;
    cancelAnimationFrame(rafRef.current);
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const st = stateRef.current;
      const cfg = { stiffness: 320, damping: 24, precision: 0.02 };

      const [nrx, nvrx, s1] = stepSpring(st.rx, st.vrx, st.trx, dt, cfg);
      const [nry, nvry, s2] = stepSpring(st.ry, st.vry, st.try, dt, cfg);
      const [nmx, nvmx, s3] = stepSpring(st.mx, st.vmx, st.tmx, dt, cfg);
      const [nmy, nvmy, s4] = stepSpring(st.my, st.vmy, st.tmy, dt, cfg);
      st.rx = nrx; st.vrx = nvrx;
      st.ry = nry; st.vry = nvry;
      st.mx = nmx; st.vmx = nvmx;
      st.my = nmy; st.vmy = nvmy;
      st.gx += (st.tgx - st.gx) * Math.min(1, dt * 16);
      st.gy += (st.tgy - st.gy) * Math.min(1, dt * 16);
      st.go += (st.tgo - st.go) * Math.min(1, dt * 12);

      const el = cardRef.current;
      if (el) {
        el.style.transform = `perspective(900px) rotateX(${nrx.toFixed(2)}deg) rotateY(${nry.toFixed(2)}deg) translate3d(${nmx.toFixed(2)}px, ${nmy.toFixed(2)}px, 0)`;
        if (glare) {
          el.style.setProperty('--glare-x', `${st.gx.toFixed(1)}%`);
          el.style.setProperty('--glare-y', `${st.gy.toFixed(1)}%`);
          el.style.setProperty('--glare-o', st.go.toFixed(3));
        }
      }

      if (!s1 || !s2 || !s3 || !s4 || Math.abs(st.tgo - st.go) > 0.01) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [glare]);

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const px = nx - 0.5;
    const py = ny - 0.5;
    const st = stateRef.current;
    st.trx = -py * maxTilt * 2;
    st.try = px * maxTilt * 2;
    st.tmx = px * 5;
    st.tmy = py * 5;
    st.tgx = nx * 100;
    st.tgy = ny * 100;
    st.tgo = 1;
    ensureLoop();
  };

  const handleLeave = () => {
    const st = stateRef.current;
    st.trx = 0;
    st.try = 0;
    st.tmx = 0;
    st.tmy = 0;
    st.tgo = 0;
    ensureLoop();
  };

  return (
    <div
      ref={cardRef}
      className={`nm-tilt-card ${glare ? 'has-glare' : ''} ${className}`}
      style={{
        ...style,
        transform: 'perspective(900px) rotateX(0deg) rotateY(0deg) translate3d(0, 0, 0)'
      }}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      onClick={onClick}
    >
      {children}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 6. Spring Sliding Tab Indicator (物理弹簧标签滑块 · 支持速度弹性拉伸)
 * -------------------------------------------------------------------------- */
export interface SpringTabOption<T extends string> {
  id: T;
  label: React.ReactNode;
}

export function SpringTabs<T extends string>({
  tabs,
  value,
  onChange,
  className = ''
}: {
  tabs: Array<SpringTabOption<T>>;
  value: T | null;
  onChange: (id: T) => void;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const stateRef = useRef({ x: 0, vx: 0, w: 0, vw: 0, tx: 0, tw: 0, mounted: false });
  const rafRef = useRef(0);

  useLayoutEffect(() => {
    const activeEl = value ? tabRefs.current[value] : null;
    const ind = indicatorRef.current;
    if (!ind) return;

    const st = stateRef.current;
    if (!activeEl) {
      st.mounted = false;
      ind.style.opacity = '0';
      return;
    }

    ind.style.opacity = '1';
    st.tx = activeEl.offsetLeft;
    st.tw = activeEl.offsetWidth;

    if (!st.mounted || prefersReducedMotion()) {
      st.mounted = true;
      st.x = st.tx;
      st.w = st.tw;
      ind.style.width = `${Math.max(1, st.tw)}px`;
      ind.style.transform = `translate3d(${st.tx}px, 0, 0)`;
      return;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const cfg = { stiffness: 460, damping: 29, precision: 0.15 };
      const [nx, nvx, sx] = stepSpring(st.x, st.vx, st.tx, dt, cfg);
      const [nw, nvw, sw] = stepSpring(st.w, st.vw, st.tw, dt, cfg);
      st.x = nx; st.vx = nvx; st.w = nw; st.vw = nvw;

      const stretch = 1 + Math.min(0.12, Math.abs(nvx) / 4800);
      ind.style.width = `${Math.max(1, nw * stretch).toFixed(2)}px`;
      ind.style.transform = `translate3d(${nx.toFixed(2)}px, 0, 0)`;

      if (!sx || !sw) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        ind.style.width = `${Math.max(1, st.tw)}px`;
        ind.style.transform = `translate3d(${st.tx}px, 0, 0)`;
      }
    };

    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [value, tabs]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  return (
    <div ref={containerRef} className={`nm-spring-tabs ${className}`} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          ref={(el) => {
            tabRefs.current[t.id] = el;
          }}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          className={`nm-spring-tab ${value === t.id ? 'active' : ''}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
      <span ref={indicatorRef} className="nm-spring-indicator" aria-hidden="true" />
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 7. Scroll Reveal (滚动渐显入场 · GPU 合成零重排)
 * -------------------------------------------------------------------------- */
export function ScrollReveal({
  children,
  index = 0,
  className = '',
  style
}: {
  children: React.ReactNode;
  index?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { threshold: 0.05, rootMargin: '0px 0px -8px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`nm-reveal ${visible ? 'is-visible' : ''} ${className}`}
      style={{
        transitionDelay: `${Math.min(index, 7) * 45}ms`,
        ...style
      }}
    >
      {children}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 8. Global Button Ripple + Source Anchor Tracker + Background Power Saver
 * -------------------------------------------------------------------------- */
let lastAnchor: { rect: DOMRect; x: number; y: number; ts: number } | null = null;

export function getLastInteractionAnchor(maxAgeMs = 1500): { rect: DOMRect; x: number; y: number } | null {
  if (!lastAnchor) return null;
  if (performance.now() - lastAnchor.ts > maxAgeMs) return null;
  return { rect: lastAnchor.rect, x: lastAnchor.x, y: lastAnchor.y };
}

export function installGlobalButtonRipple(): () => void {
  const onPointerDown = (e: PointerEvent) => {
    const rawTarget = e.target as HTMLElement | null;
    const anchorTarget = rawTarget?.closest(
      'button, [role="button"], .bot-item, .tb-node-pill, .bento-card, .bento-mini-tile, a'
    ) as HTMLElement | null;
    if (anchorTarget) {
      const aRect = anchorTarget.getBoundingClientRect();
      if (aRect.width > 0 && aRect.height > 0) {
        lastAnchor = { rect: aRect, x: e.clientX, y: e.clientY, ts: performance.now() };
      }
    }

    if (prefersReducedMotion()) return;
    const target = rawTarget?.closest(
      'button, .btn-primary, .btn-ghost, .nm-ripple-host'
    ) as HTMLElement | null;
    if (!target || (target as HTMLButtonElement).disabled) return;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    if (window.getComputedStyle(target).position === 'static') {
      target.style.position = 'relative';
    }

    let layer = target.querySelector(':scope > .nm-ripple-clip') as HTMLSpanElement | null;
    if (!layer) {
      layer = document.createElement('span');
      layer.className = 'nm-ripple-clip';
      target.appendChild(layer);
    }

    const size = Math.max(rect.width, rect.height) * 1.95;
    const wave = document.createElement('span');
    wave.className = 'nm-ripple-wave';
    wave.style.width = `${size}px`;
    wave.style.height = `${size}px`;
    wave.style.left = `${e.clientX - rect.left - size / 2}px`;
    wave.style.top = `${e.clientY - rect.top - size / 2}px`;
    layer.appendChild(wave);
    window.setTimeout(() => {
      wave.remove();
      if (layer && layer.childElementCount === 0) layer.remove();
    }, 520);
  };

  const syncVisibility = () => {
    try {
      document.documentElement.classList.toggle('is-win-paused', document.hidden);
    } catch (e) {}
  };
  syncVisibility();

  document.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
  document.addEventListener('visibilitychange', syncVisibility);
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, { capture: true });
    document.removeEventListener('visibilitychange', syncVisibility);
  };
}

/* --------------------------------------------------------------------------
 * 9. ViewTransition Radial Theme Switcher (径向扩散全屏柔和换肤)
 * -------------------------------------------------------------------------- */
export function triggerThemeViewTransition(
  apply: () => void,
  point?: { x?: number; y?: number }
): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void> };
  };
  if (prefersReducedMotion() || typeof doc.startViewTransition !== 'function') {
    apply();
    return;
  }

  const anchor = point?.x !== undefined && point?.y !== undefined
    ? { x: point.x, y: point.y }
    : getLastInteractionAnchor(600) || { x: window.innerWidth / 2, y: 24 };

  const x = anchor.x;
  const y = anchor.y;
  const endRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );

  try {
    const transition = doc.startViewTransition(() => {
      flushSync(() => apply());
    });
    transition.ready.then(() => {
      try {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${endRadius}px at ${x}px ${y}px)`
            ]
          },
          {
            duration: 420,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        );
      } catch (e) {}
    }).catch(() => {});
  } catch (e) {
    apply();
  }
}

/* --------------------------------------------------------------------------
 * 10. FluidPresence (无声进退场存在性容器：先退场动画，后安全卸载 DOM)
 * -------------------------------------------------------------------------- */
export function FluidPresence({
  present,
  exitMs = 200,
  className = '',
  children
}: {
  present: boolean;
  exitMs?: number;
  className?: string;
  children: React.ReactNode;
}) {
  const [rendered, setRendered] = useState(present);
  const [leaving, setLeaving] = useState(false);
  const timerRef = useRef<number>(0);

  useEffect(() => {
    window.clearTimeout(timerRef.current);
    if (present) {
      setRendered(true);
      setLeaving(false);
      return;
    }
    if (!rendered) return;
    if (prefersReducedMotion()) {
      setRendered(false);
      return;
    }
    setLeaving(true);
    timerRef.current = window.setTimeout(() => {
      setRendered(false);
      setLeaving(false);
    }, exitMs);
    return () => window.clearTimeout(timerRef.current);
  }, [present, exitMs, rendered]);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  if (!rendered) return null;

  return (
    <div className={`nm-presence ${leaving ? 'is-leaving' : 'is-entering'} ${className}`}>
      {children}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 11. FluidModal (源锚点 FLIP 物理弹性模态窗口：从点击按钮长出，关闭原路缩回)
 * -------------------------------------------------------------------------- */
export function FluidModal({
  open,
  originRect,
  exitMs = 210,
  children
}: {
  open: boolean;
  originRect?: DOMRect | null;
  exitMs?: number;
  children: React.ReactNode;
}) {
  const [rendered, setRendered] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const savedAnchorRef = useRef<DOMRect | null>(null);
  const rafRef = useRef(0);
  const timerRef = useRef(0);

  // Capture interaction anchor right when opening transitions from false -> true
  useLayoutEffect(() => {
    if (open) {
      savedAnchorRef.current = originRect ?? getLastInteractionAnchor(900)?.rect ?? null;
      window.clearTimeout(timerRef.current);
      setRendered(true);
      setLeaving(false);
    } else if (rendered) {
      if (prefersReducedMotion()) {
        setRendered(false);
        return;
      }
      setLeaving(true);
      const modalEl = (hostRef.current?.querySelector('.modal') as HTMLElement | null) || hostRef.current;
      const anchor = originRect ?? savedAnchorRef.current;
      if (modalEl && modalEl !== hostRef.current) {
        if (anchor) {
          const rect = modalEl.getBoundingClientRect();
          const dx = anchor.left + anchor.width / 2 - (rect.left + rect.width / 2);
          const dy = anchor.top + anchor.height / 2 - (rect.top + rect.height / 2);
          const sx = Math.max(0.24, Math.min(0.92, anchor.width / Math.max(1, rect.width)));
          const sy = Math.max(0.24, Math.min(0.92, anchor.height / Math.max(1, rect.height)));
          modalEl.style.transition = `transform ${exitMs}ms var(--nm-ease-out), opacity ${Math.round(exitMs * 0.85)}ms ease`;
          modalEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
          modalEl.style.opacity = '0';
        } else {
          modalEl.style.transition = `transform ${exitMs}ms var(--nm-ease-out), opacity ${Math.round(exitMs * 0.85)}ms ease`;
          modalEl.style.transform = 'translate3d(0, 12px, 0) scale(0.94)';
          modalEl.style.opacity = '0';
        }
      }
      timerRef.current = window.setTimeout(() => {
        setRendered(false);
        setLeaving(false);
      }, exitMs);
    }
    return () => window.clearTimeout(timerRef.current);
  }, [open, originRect, exitMs, rendered]);

  // Run true adaptive-Hz physics spring on enter
  useLayoutEffect(() => {
    if (!rendered || leaving) return;
    const host = hostRef.current;
    if (!host) return;
    const modalEl = host.querySelector('.modal') as HTMLElement | null;
    if (!modalEl || prefersReducedMotion()) return;

    modalEl.style.transition = 'none';
    const target = modalEl.getBoundingClientRect();
    const anchor = originRect ?? savedAnchorRef.current;

    let x = 0;
    let y = 16;
    let sx = 0.94;
    let sy = 0.94;

    if (anchor && target.width > 0 && target.height > 0) {
      x = anchor.left + anchor.width / 2 - (target.left + target.width / 2);
      y = anchor.top + anchor.height / 2 - (target.top + target.height / 2);
      sx = Math.max(0.24, Math.min(0.95, anchor.width / target.width));
      sy = Math.max(0.24, Math.min(0.95, anchor.height / target.height));
    }

    let vx = 0; let vy = 0; let vsx = 0; let vsy = 0;
    let last = performance.now();
    modalEl.style.opacity = '1';
    modalEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;

    cancelAnimationFrame(rafRef.current);
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const cfg = { stiffness: 370, damping: 28, precision: 0.003 };
      const [nx, nvx, s1] = stepSpring(x, vx, 0, dt, { ...cfg, precision: 0.4 });
      const [ny, nvy, s2] = stepSpring(y, vy, 0, dt, { ...cfg, precision: 0.4 });
      const [nsx, nvsx, s3] = stepSpring(sx, vsx, 1, dt, cfg);
      const [nsy, nvsy, s4] = stepSpring(sy, vsy, 1, dt, cfg);
      x = nx; vx = nvx; y = ny; vy = nvy; sx = nsx; vsx = nvsx; sy = nsy; vsy = nvsy;

      modalEl.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      modalEl.style.opacity = '1';

      if (!s1 || !s2 || !s3 || !s4) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        modalEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [rendered, leaving, originRect]);

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    window.clearTimeout(timerRef.current);
  }, []);

  if (!rendered) return null;

  return (
    <div ref={hostRef} className={`nm-fluid-modal-host ${leaving ? 'is-leaving' : 'is-entering'}`}>
      {children}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 12. FluidDrawer (右侧抽屉弹簧滑入滑出 + 左边缘跟手拖拽关闭)
 * -------------------------------------------------------------------------- */
export function FluidDrawer({
  open,
  activeKey,
  tabOrder = ['details', 'library', 'usage', 'computer'],
  onClose,
  children
}: {
  open: boolean;
  activeKey?: string | null;
  tabOrder?: string[];
  onClose: () => void;
  children: React.ReactNode;
}) {
  const DEFAULT_W = 396;
  const MIN_W = 336;
  const MAX_W = 540;

  const [drawerWidth, setDrawerWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('grokbot:drawerWidth') || DEFAULT_W);
      if (Number.isFinite(saved) && saved >= MIN_W && saved <= MAX_W) return saved;
    } catch {}
    return DEFAULT_W;
  });
  const [rendered, setRendered] = useState(open);
  const lastChildrenRef = useRef<React.ReactNode>(children);
  if (open && children) {
    lastChildrenRef.current = children;
  }

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const targetWidthRef = useRef<number>(drawerWidth);
  targetWidthRef.current = drawerWidth;
  const curWRef = useRef<number>(open ? 0 : 0);
  const velWRef = useRef<number>(0);
  const draggingRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragStartWRef = useRef(drawerWidth);
  const lastXRef = useRef(0);
  const lastTsRef = useRef(0);
  const ptrVelRef = useRef(0);
  const rafRef = useRef(0);

  const animateWidthTo = useCallback((targetW: number, initVel = 0, onSettled?: () => void) => {
    cancelAnimationFrame(rafRef.current);
    velWRef.current = initVel;
    if (prefersReducedMotion()) {
      curWRef.current = targetW;
      if (wrapRef.current) {
        wrapRef.current.style.width = `${targetW}px`;
        wrapRef.current.style.opacity = targetW === 0 ? '0' : '1';
      }
      onSettled?.();
      return;
    }
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const [nw, nvw, settled] = stepSpring(curWRef.current, velWRef.current, targetW, dt, {
        stiffness: 380,
        damping: 33,
        precision: 0.6
      });
      curWRef.current = Math.max(0, nw);
      velWRef.current = nvw;
      if (wrapRef.current) {
        const clamped = Math.max(0, nw);
        wrapRef.current.style.width = `${clamped.toFixed(1)}px`;
        const denom = Math.max(1, targetWidthRef.current);
        wrapRef.current.style.opacity = Math.min(1, Math.max(0, clamped / (denom * 0.45))).toFixed(3);
      }
      if (!settled) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        if (wrapRef.current) {
          wrapRef.current.style.width = `${targetW}px`;
          wrapRef.current.style.opacity = targetW === 0 ? '0' : '1';
        }
        onSettled?.();
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  useLayoutEffect(() => {
    if (open) {
      if (!rendered) {
        curWRef.current = 0;
        setRendered(true);
      }
      requestAnimationFrame(() => animateWidthTo(targetWidthRef.current, 0));
    } else if (rendered) {
      animateWidthTo(0, 0, () => setRendered(false));
    }
  }, [open, rendered, animateWidthTo]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  if (!rendered) return null;

  return (
    <div
      ref={wrapRef}
      className="nm-fluid-drawer-wrap"
      data-drawer-key={activeKey || ''}
      style={{ '--nm-drawer-w': `${drawerWidth}px` } as React.CSSProperties}
    >
      <div
        className="nm-drawer-drag-handle"
        data-tip="左拖加宽 / 右滑收起抽屉"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          cancelAnimationFrame(rafRef.current);
          draggingRef.current = true;
          dragStartXRef.current = e.clientX;
          dragStartWRef.current = curWRef.current || drawerWidth;
          lastXRef.current = e.clientX;
          lastTsRef.current = performance.now();
          ptrVelRef.current = 0;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          document.body.style.cursor = 'ew-resize';
          document.body.style.userSelect = 'none';
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          const now = performance.now();
          const dt = Math.max(4, now - lastTsRef.current);
          ptrVelRef.current = ((e.clientX - lastXRef.current) / dt) * 1000;
          lastXRef.current = e.clientX;
          lastTsRef.current = now;
          const deltaX = dragStartXRef.current - e.clientX; // pulling left increases width
          const rawW = dragStartWRef.current + deltaX;
          const clampedW = Math.max(120, Math.min(MAX_W, rawW));
          curWRef.current = clampedW;
          if (clampedW >= MIN_W) {
            targetWidthRef.current = clampedW;
            if (wrapRef.current) {
              wrapRef.current.style.setProperty('--nm-drawer-w', `${clampedW.toFixed(0)}px`);
              wrapRef.current.style.width = `${clampedW.toFixed(1)}px`;
              wrapRef.current.style.opacity = '1';
            }
          } else if (wrapRef.current) {
            wrapRef.current.style.width = `${clampedW.toFixed(1)}px`;
            wrapRef.current.style.opacity = Math.max(0.25, clampedW / MIN_W).toFixed(3);
          }
        }}
        onPointerUp={(e) => {
          if (!draggingRef.current) return;
          draggingRef.current = false;
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {}

          // Dismiss if swiped right cleanly past threshold or high rightward flick
          const shouldClose = curWRef.current < 245 || (curWRef.current < MIN_W - 24 && ptrVelRef.current > 380);
          if (shouldClose) {
            onClose();
            return;
          }
          const finalW = Math.round(Math.max(MIN_W, Math.min(MAX_W, curWRef.current)));
          setDrawerWidth(finalW);
          targetWidthRef.current = finalW;
          try {
            window.localStorage.setItem('grokbot:drawerWidth', String(finalW));
          } catch {}
          animateWidthTo(finalW, -ptrVelRef.current * 0.3);
        }}
        onPointerCancel={() => {
          if (!draggingRef.current) return;
          draggingRef.current = false;
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          animateWidthTo(targetWidthRef.current, 0);
        }}
      />
      <DirectionalStage
        activeKey={activeKey || 'drawer'}
        order={tabOrder}
        className="nm-fluid-drawer-inner"
      >
        {open ? children : lastChildrenRef.current}
      </DirectionalStage>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 13. DirectionalStage (跨标签/多页方向感知横向无缝切页)
 * -------------------------------------------------------------------------- */
export function DirectionalStage({
  activeKey,
  order,
  className = '',
  style,
  children
}: {
  activeKey: string;
  order?: string[];
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const prevKeyRef = useRef<string>(activeKey);
  const dirRef = useRef<'next' | 'prev' | 'fade'>('fade');

  if (prevKeyRef.current !== activeKey) {
    if (order && order.length > 0) {
      const pi = order.indexOf(prevKeyRef.current);
      const ni = order.indexOf(activeKey);
      if (pi >= 0 && ni >= 0 && pi !== ni) {
        dirRef.current = ni > pi ? 'next' : 'prev';
      } else {
        dirRef.current = 'fade';
      }
    } else {
      dirRef.current = 'next';
    }
    prevKeyRef.current = activeKey;
  }

  return (
    <div key={activeKey} className={`nm-dir-stage is-${dirRef.current} ${className}`} style={style}>
      {children}
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 14. SmoothCollapse (零高度竞争的 CSS Grid 平滑展开/折叠容器)
 * -------------------------------------------------------------------------- */
export function SmoothCollapse({
  open,
  className = '',
  children
}: {
  open: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`nm-collapse ${open ? 'is-open' : ''} ${className}`} aria-hidden={!open}>
      <div className="nm-collapse-inner">{children}</div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * 15. Tactile Status Primitives (SuccessCheck / Spinner / LoadingButton / Skeleton / ErrorShake)
 * -------------------------------------------------------------------------- */
export function SuccessCheck({ size = 14, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={`nm-success-check ${className}`}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.4" />
      <path
        d="M4.8 8.3L7.1 10.5L11.4 5.7"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="nm-check-path"
      />
    </svg>
  );
}

export function BentoSpinner({ size = 13, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={`nm-spinner ${className}`}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.8" />
      <path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function LoadingButton({
  loading = false,
  disabled,
  children,
  className = '',
  type = 'button',
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`nm-loading-btn ${loading ? 'is-loading' : ''} ${className}`}
      {...rest}
    >
      <span className="nm-loading-label">{children}</span>
      {loading ? (
        <span className="nm-loading-spin-slot" aria-hidden="true">
          <BentoSpinner size={13} />
        </span>
      ) : null}
    </button>
  );
}

export function BentoSkeleton({
  variant = 'row',
  className = ''
}: {
  variant?: 'kpi' | 'card' | 'row';
  className?: string;
}) {
  if (variant === 'kpi') {
    return (
      <div className={`nm-skeleton-grid ${className}`} aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="nm-skeleton-tile nm-shimmer" />
        ))}
      </div>
    );
  }
  if (variant === 'card') {
    return (
      <div className={`bento-drawer-card nm-skeleton-card ${className}`} aria-hidden="true">
        <div className="nm-skeleton-line w-40 nm-shimmer" />
        <div className="nm-skeleton-line w-85 nm-shimmer" />
        <div className="nm-skeleton-line w-65 nm-shimmer" />
      </div>
    );
  }
  return <div className={`nm-skeleton-line w-75 nm-shimmer ${className}`} aria-hidden="true" />;
}

export function triggerErrorShake(el: HTMLElement | null): void {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove('nm-error-shake');
  void el.offsetWidth;
  el.classList.add('nm-error-shake');
  window.setTimeout(() => {
    el.classList.remove('nm-error-shake');
  }, 380);
}

/* --------------------------------------------------------------------------
 * 16. Adaptive-Hz Smooth Wheel Scroller (鼠标离散滚轮阻尼柔顺滚动)
 * -------------------------------------------------------------------------- */
export function attachSmoothWheel(el: HTMLElement | null): () => void {
  if (!el) return () => {};
  let targetY = el.scrollTop;
  let running = false;
  let raf = 0;
  let lastTs = 0;

  const stop = () => {
    running = false;
    cancelAnimationFrame(raf);
  };

  const canScrollAxis = (node: HTMLElement, dy: number) => {
    if (node.scrollHeight <= node.clientHeight + 1) return false;
    const st = node.scrollTop;
    const max = node.scrollHeight - node.clientHeight;
    return dy > 0 ? st < max - 0.5 : st > 0.5;
  };

  const findInnerScrollable = (start: HTMLElement | null, dy: number): boolean => {
    let cur = start;
    while (cur && cur !== el) {
      const ov = window.getComputedStyle(cur).overflowY;
      if ((ov === 'auto' || ov === 'scroll') && canScrollAxis(cur, dy)) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const tick = (now: number) => {
    if (!running) return;
    const dt = Math.min(0.05, Math.max(0.002, (now - lastTs) / 1000));
    lastTs = now;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    targetY = Math.max(0, Math.min(max, targetY));
    const diff = targetY - el.scrollTop;
    if (Math.abs(diff) <= 0.45) {
      el.scrollTop = targetY;
      running = false;
      return;
    }
    const factor = 1 - Math.exp(-17 * dt);
    el.scrollTop += diff * factor;
    raf = requestAnimationFrame(tick);
  };

  const onWheel = (e: WheelEvent) => {
    if (prefersReducedMotion() || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

    // Fine-grain trackpad deltas stay 1:1 native for zero perceived latency
    const isDiscreteMouse = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 26;
    if (!isDiscreteMouse) return;

    if (findInnerScrollable(e.target as HTMLElement | null, e.deltaY)) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (max <= 0) return;

    const unitPx = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * el.clientHeight * 0.85 : e.deltaY;
    const base = running ? targetY : el.scrollTop;
    const nextTarget = Math.max(0, Math.min(max, base + unitPx));
    if (Math.abs(nextTarget - el.scrollTop) < 0.5 && (unitPx > 0 ? el.scrollTop >= max - 1 : el.scrollTop <= 1)) {
      return; // allow scroll chaining at boundary
    }

    e.preventDefault();
    targetY = nextTarget;
    if (!running) {
      running = true;
      lastTs = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };

  const onPointerDown = () => stop();
  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('pointerdown', onPointerDown, { passive: true });
  return () => {
    stop();
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('pointerdown', onPointerDown);
  };
}

export function useSmoothWheelScroll(ref: React.RefObject<HTMLElement | null>, active = true): void {
  useEffect(() => {
    if (!active || !ref.current) return;
    return attachSmoothWheel(ref.current);
  }, [ref, active]);
}

/* --------------------------------------------------------------------------
 * 17. SpringAutoScroll (流式输出物理平滑跟滚：用户一滚动立即交还控制权)
 * -------------------------------------------------------------------------- */
export function createSpringScroller(getContainer: () => HTMLElement | null) {
  let raf = 0;
  let active = false;

  const stop = () => {
    active = false;
    cancelAnimationFrame(raf);
  };

  const chaseBottom = () => {
    if (prefersReducedMotion()) {
      const el = getContainer();
      if (el) el.scrollTop = el.scrollHeight;
      return;
    }
    if (active) return;
    active = true;
    let last = performance.now();
    const tick = (now: number) => {
      const el = getContainer();
      if (!el || !active) {
        active = false;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.004, (now - last) / 1000));
      last = now;
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      const diff = target - el.scrollTop;
      if (Math.abs(diff) <= 0.75) {
        el.scrollTop = target;
        active = false;
        return;
      }
      const factor = 1 - Math.exp(-16 * dt);
      el.scrollTop += diff * factor;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  };

  return { chaseBottom, stop };
}
